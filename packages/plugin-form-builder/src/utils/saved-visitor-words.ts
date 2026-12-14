/**
 * Where the words an author saves in the admin are kept: the plugin's hidden
 * `form-visitor-words` Single, one document per site, its `words` field one
 * shared value keyed by language code (`{ fr: { choose: "…" } }`).
 *
 * One shared value rather than a translated Single: a translated Single needs
 * the site to configure languages, and a plugin cannot switch that per site,
 * so a site with one language would have nowhere to keep its words. Keyed by
 * language, every site keeps them the same way, and a language's words are
 * never read for another. A word the plugin adds later needs no new column.
 *
 * ## Only one writer
 *
 * The words route is the only writer: it checks each word
 * (`utils/word-check`), the languages and the version read. Each write it
 * makes carries a context marker, and a hook refuses any write without it on
 * both pre-write phases, so a REST save, an admin form or a restored version
 * cannot store a word that drops a placeholder. Hook context is set by the
 * server-side caller, never read from a request.
 *
 * ## Reading never stops a form
 *
 * A page reads the words while it draws a form. A read that fails, or a
 * database not yet migrated for the Single, answers no saved words: the
 * site's `words` option and the plugin's own words stand in, and the log says
 * why once per process.
 *
 * @module utils/saved-visitor-words
 */
import {
  getCachedNextly,
  NextlyError,
  pluginCacheTag,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import { defineSingle, json, type SingleConfig } from "nextly/config";

import {
  BUILT_IN_VISITOR_WORDS,
  type SiteVisitorWords,
  type VisitorWords,
} from "./visitor-words";

/** The Single the saved words are kept in. */
export const VISITOR_WORDS_SLUG = "form-visitor-words";

/** The plugin's name, which its cache tags are filed under. */
const PLUGIN_NAME = "@nextlyhq/plugin-form-builder";

/** The part of the plugin's cache tags a change to the saved words expires. */
const VISITOR_WORDS_CACHE_PART = "visitor-words";

/**
 * The hook-context key a sanctioned write sets to `true`, namespaced by
 * plugin so no other caller's key collides with it.
 */
const VISITOR_WORDS_WRITE = "formBuilder.visitorWordsWrite";

/** The context every write the words route makes is made with. */
export const VISITOR_WORDS_WRITE_CONTEXT: Readonly<Record<string, unknown>> = {
  [VISITOR_WORDS_WRITE]: true,
};

/** What an unsanctioned write is told: where the words are changed. */
const VISITOR_WORDS_WRITE_REFUSAL =
  "Visitor words are changed in Forms, under Visitor words, where each word is checked before it is saved.";

/**
 * The tags a write to the saved words expires. A page keeps each form it
 * draws under them too (the provider's `cacheTags`), so a save reaches the
 * next view of every page that draws a form, with no redeploy.
 */
export function visitorWordsCacheTags(): string[] {
  return [pluginCacheTag(PLUGIN_NAME, VISITOR_WORDS_CACHE_PART)];
}

/** Refuses a write without the words route's marker, on either phase. */
function refuseUnmarkedWrite(hook: {
  context?: Record<string, unknown>;
}): void {
  if (hook.context?.[VISITOR_WORDS_WRITE] === true) return;
  // A conflict rather than `forbidden`: the refusal is about where the words
  // are written, not who asks, and says where to go instead.
  throw NextlyError.conflict({
    reason: "state",
    message: VISITOR_WORDS_WRITE_REFUSAL,
    logContext: { reason: "form-visitor-words-unmarked-write" },
  });
}

/**
 * The Single, as the plugin contributes it. No code-defined `access`: reads
 * fall to the permissions seeded with it, the plugin's own readers read as
 * the system, and every write is refused by the hook unless the route makes
 * it. `versions: true`, so each save can be told apart.
 */
export function visitorWordsSingle(): SingleConfig {
  return defineSingle({
    slug: VISITOR_WORDS_SLUG,
    label: { singular: "Visitor words" },
    versions: true,
    // Edited on the Forms section's Visitor words screen, which checks each
    // word; a generic form here would offer a save the hook refuses.
    admin: {
      hidden: true,
      description:
        "The words forms show visitors that no form's author wrote, per language. Changed in Forms, under Visitor words.",
    },
    hooks: {
      beforeValidate: [refuseUnmarkedWrite],
      beforeChange: [refuseUnmarkedWrite],
    },
    revalidate: { tags: visitorWordsCacheTags() },
    fields: [
      // Every language's words in one value, keyed by language code: shared,
      // never translated, so it is kept the same way on every site.
      json({
        name: "words",
        localized: false,
        label: "Words by language",
        admin: { readOnly: true },
      }),
    ],
  });
}

/** The names of every word the plugin ships. */
const WORD_KEYS = new Set(Object.keys(BUILT_IN_VISITOR_WORDS.en));

/** A plain object, not an array or `null`. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A language code as it is compared: lower case, `-` between parts. */
export function languageCodeOf(code: string): string {
  return code.trim().toLowerCase().replace(/_/g, "-");
}

/**
 * The saved words in a stored `words` value: each language's words the
 * plugin still ships, as non-blank text, and, where `languages` is given, only
 * those languages. Anything else (a word the plugin retired, a language the
 * site no longer serves, a value edited by hand) is left out.
 */
export function savedWordsOf(
  value: unknown,
  languages?: readonly string[]
): SiteVisitorWords {
  if (!isRecord(value)) return {};
  const served =
    languages === undefined
      ? undefined
      : new Set(languages.map(languageCodeOf));
  const kept: Record<string, Partial<Record<keyof VisitorWords, string>>> = {};
  for (const [code, words] of Object.entries(value)) {
    const language = languageCodeOf(code);
    if (language === "" || !isRecord(words)) continue;
    if (served !== undefined && !served.has(language)) continue;
    const known = Object.entries(words).filter(
      (entry): entry is [keyof VisitorWords, string] =>
        WORD_KEYS.has(entry[0]) &&
        typeof entry[1] === "string" &&
        entry[1].trim() !== ""
    );
    if (known.length > 0) kept[language] = Object.fromEntries(known);
  }
  return kept;
}

/** The causes already said in the log, once each for the process. */
const told = new Set<"unmigrated" | "failed">();

/**
 * The saved words, from `find`, a read of the Single as the system. Never
 * throws: a failed read, or a database not migrated for the Single yet,
 * answers none, said once in the log.
 */
export async function readSavedWords(
  find: () => Promise<unknown>,
  logger: { warn: (message: string) => void }
): Promise<SiteVisitorWords> {
  try {
    const document = await find();
    return savedWordsOf(isRecord(document) ? document.words : undefined);
  } catch (error) {
    const cause = NextlyError.isCode(error, "ENTITY_NOT_MIGRATED")
      ? "unmigrated"
      : "failed";
    if (!told.has(cause)) {
      told.add(cause);
      logger.warn(
        cause === "unmigrated"
          ? "Forms show their built-in visitor words until the database is migrated for the saved ones. Run `nextly migrate`."
          : `Forms show their built-in visitor words: the saved ones could not be read (${error instanceof Error ? error.message : String(error)}).`
      );
    }
    return {};
  }
}

/** The Single's name as this site registered it, a host's rename included. */
export function visitorWordsSlugOf(
  context: Pick<PluginContext, "self">
): string {
  return context.self.singles[VISITOR_WORDS_SLUG] ?? VISITOR_WORDS_SLUG;
}

/**
 * The saved words as a form reads them while a page draws it: as the system,
 * its `words` only, and without storing an empty document where none was
 * saved yet. Never throws (`readSavedWords`).
 */
export function savedWordsReader(
  context: Pick<PluginContext, "self" | "logger">
): () => Promise<SiteVisitorWords> {
  return () =>
    readSavedWords(async () => {
      const nextly = await getCachedNextly();
      return await nextly.findSingle({
        slug: visitorWordsSlugOf(context),
        overrideAccess: true,
        depth: 0,
        createIfMissing: false,
        select: { words: true },
      });
    }, context.logger);
}
