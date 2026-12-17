/**
 * The Visitor words screen's route, the only writer of the saved words
 * (`utils/saved-visitor-words`).
 *
 * - `GET /visitor-words?language=fr`: one of the site's languages, the
 *   default where none is named; each word with what visitors read while
 *   none is saved (the site's `words` option or the plugin's own) and the
 *   word saved, and the version of the stored words read.
 * - `PUT /visitor-words`: one language's words, every one, a blank word
 *   meaning the default. Each word is checked (`utils/word-check`), the
 *   language must be one the site serves and each word one forms show, and
 *   the save is made from the version read: a save someone else made in
 *   between refuses it rather than being overwritten. The other languages are
 *   kept as stored, less words the plugin retired and languages the site no
 *   longer serves.
 *
 * Both ask the plugin's own permission to change visitor words; the Single
 * itself takes no other write.
 *
 * @module routes/visitor-words
 */
import {
  NextlyError,
  respondDoc,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import type { ResolvedFormBuilderConfig } from "../types";
import {
  languageCodeOf,
  savedWordsOf,
  VISITOR_WORDS_WRITE_CONTEXT,
  visitorWordsSlugOf,
} from "../utils/saved-visitor-words";
import {
  BUILT_IN_VISITOR_WORDS,
  type SiteVisitorWords,
  type VisitorWords,
  visitorWordsFor,
} from "../utils/visitor-words";
import { wordProblem } from "../utils/word-check";
import {
  EDIT_FORM_WORDS_PERMISSION,
  VISITOR_WORDS_ROUTE_PATH,
  VISITOR_WORDS_STALE_MESSAGE,
  type VisitorWordsRead,
} from "../visitor-words-contract";

/** The Direct API calls the route makes, stated structurally. */
export interface VisitorWordsDirectApi {
  findSingle(args: {
    slug: string;
    overrideAccess: true;
    depth: 0;
    createIfMissing: boolean;
    context?: Record<string, unknown>;
  }): Promise<unknown>;
  updateSingle(args: {
    slug: string;
    data: Record<string, unknown>;
    overrideAccess: true;
    context: Record<string, unknown>;
    user?: { id: string };
  }): Promise<unknown>;
}

/** What the route reads of its request's context. */
type RouteContext = Pick<
  PluginRouteContext,
  "user" | "self" | "publicAddresses"
>;

/** What the route is handed. */
export interface VisitorWordsRouteDeps {
  readonly config: ResolvedFormBuilderConfig;
  readonly nextly: () => Promise<VisitorWordsDirectApi>;
}

/** Every word forms show, in the order the plugin ships them. */
const WORD_KEYS = Object.keys(
  BUILT_IN_VISITOR_WORDS.en
) as (keyof VisitorWords)[];

/** A save's body, as it arrives. */
const SaveBody = z.object({
  language: z.string().trim().min(1),
  version: z.string().nullable(),
  words: z.record(z.string(), z.string()),
});

/** A plain object, not an array or `null`. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored document's version, as its read gave it. */
function versionOf(document: unknown): string | null {
  const rev = isRecord(document) ? document._rev : undefined;
  return typeof rev === "string" ? rev : null;
}

/** A refusal of one value, named by its path. */
function refused(path: string, message: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path, code: "INVALID_VALUE", message }],
  });
}

/**
 * The document a write answered with: the item of the Direct API's mutation
 * envelope (`{ message, item }`), whose `_rev` is the version it made.
 */
function itemOf(written: unknown): unknown {
  return isRecord(written) && "item" in written ? written.item : written;
}

/** The site's language `asked` names, or its default where it names none. */
async function languageOf(
  ctx: RouteContext,
  asked: string | null
): Promise<{ languages: string[]; language: string }> {
  const languages = (await ctx.publicAddresses.languages()).map(languageCodeOf);
  const fallback = languages[0] ?? "en";
  if (asked === null || asked.trim() === "") {
    return { languages, language: fallback };
  }
  const language = languageCodeOf(asked);
  if (!languages.includes(language)) {
    throw refused("language", "This site isn't served in that language.");
  }
  return { languages, language };
}

/** One language's words as the screen shows them. */
function readOf(
  config: ResolvedFormBuilderConfig,
  languages: string[],
  language: string,
  saved: SiteVisitorWords,
  version: string | null
): VisitorWordsRead {
  // What visitors read with this language's own words left empty: a word
  // saved for its base language still counts, as it does on the page. Where
  // that differs from the same read without the developer's option, the
  // developer set the word in code.
  const { [language]: ownEntry, ...inherited } = saved;
  const fallback = visitorWordsFor(language, config.words, inherited);
  const withoutCode = visitorWordsFor(language, {}, inherited);
  const own = ownEntry ?? {};
  return {
    languages,
    language,
    version,
    words: WORD_KEYS.map(key => ({
      key,
      fallback: fallback[key],
      fromCode: fallback[key] !== withoutCode[key],
      saved: own[key] ?? "",
    })),
  };
}

/** `GET /visitor-words?language=`. */
async function readWords(
  req: Request,
  ctx: RouteContext,
  deps: VisitorWordsRouteDeps
): Promise<Response> {
  const asked = new URL(req.url).searchParams.get("language");
  const { languages, language } = await languageOf(ctx, asked);
  const nextly = await deps.nextly();
  // Nothing is stored by a read: a site that saved nothing has no document.
  const document = await nextly.findSingle({
    slug: visitorWordsSlugOf(ctx),
    overrideAccess: true,
    depth: 0,
    createIfMissing: false,
  });
  const saved = savedWordsOf(
    isRecord(document) ? document.words : undefined,
    languages
  );
  return respondDoc(
    readOf(deps.config, languages, language, saved, versionOf(document))
  );
}

/**
 * The words of a save, checked: each one forms show, each passing its check;
 * blank ones left out, the rest trimmed. Refused before anything is read.
 */
function checkedWords(
  words: Record<string, string>
): Partial<Record<keyof VisitorWords, string>> {
  const kept: Partial<Record<keyof VisitorWords, string>> = {};
  for (const [name, text] of Object.entries(words)) {
    const key = WORD_KEYS.find(each => each === name);
    if (key === undefined) {
      throw refused(`words.${name}`, "Forms don't show a word by that name.");
    }
    const problem = wordProblem(key, text);
    if (problem !== undefined) throw refused(`words.${key}`, problem);
    if (text.trim() !== "") kept[key] = text.trim();
  }
  return kept;
}

/** A save's body, parsed at the boundary, or a refusal naming what is wrong. */
async function saveBodyOf(req: Request): Promise<z.infer<typeof SaveBody>> {
  const parsed = SaveBody.safeParse(await req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw refused(
    issue?.path.join(".") || "body",
    issue?.message ?? "This isn't a save of visitor words."
  );
}

/**
 * The stored words with `language`'s replaced by `words`, its entry gone
 * once every word is back to its default.
 */
function withLanguage(
  stored: SiteVisitorWords,
  language: string,
  words: Partial<Record<keyof VisitorWords, string>>
): SiteVisitorWords {
  const { [language]: _replaced, ...others } = stored;
  return Object.keys(words).length === 0
    ? others
    : { ...others, [language]: words };
}

/**
 * Write `words` from `version`, judged by core against the version stored: a
 * save made in between, whichever language it changed, refuses this one
 * with the screen's own words.
 */
async function writeWords(
  nextly: VisitorWordsDirectApi,
  ctx: RouteContext,
  words: SiteVisitorWords,
  version: string | null
): Promise<unknown> {
  try {
    return await nextly.updateSingle({
      slug: visitorWordsSlugOf(ctx),
      data: { words, ...(version === null ? {} : { _rev: version }) },
      overrideAccess: true,
      context: { ...VISITOR_WORDS_WRITE_CONTEXT },
      ...(ctx.user === null ? {} : { user: { id: ctx.user.id } }),
    });
  } catch (error) {
    if (!NextlyError.isCode(error, "STALE_VERSION")) throw error;
    throw NextlyError.conflict({
      reason: "version",
      message: VISITOR_WORDS_STALE_MESSAGE,
      ...(error instanceof Error ? { cause: error } : {}),
    });
  }
}

/** `PUT /visitor-words`. */
async function saveWords(
  req: Request,
  ctx: RouteContext,
  deps: VisitorWordsRouteDeps
): Promise<Response> {
  // Every precondition first: the body, the language and each word.
  const body = await saveBodyOf(req);
  const { languages, language } = await languageOf(ctx, body.language);
  const words = checkedWords(body.words);

  const nextly = await deps.nextly();
  // The words stored now, for the other languages; the document is made here
  // where none is yet, so the save always names a version it was made from.
  const document = await nextly.findSingle({
    slug: visitorWordsSlugOf(ctx),
    overrideAccess: true,
    depth: 0,
    createIfMissing: true,
    context: { ...VISITOR_WORDS_WRITE_CONTEXT },
  });
  const stored = savedWordsOf(
    isRecord(document) ? document.words : undefined,
    languages
  );
  // A screen that read nothing saved may save only while nothing is.
  if (body.version === null && Object.keys(stored).length > 0) {
    throw NextlyError.conflict({
      reason: "version",
      message: VISITOR_WORDS_STALE_MESSAGE,
    });
  }
  const next = withLanguage(stored, language, words);
  const written = await writeWords(
    nextly,
    ctx,
    next,
    body.version ?? versionOf(document)
  );
  return respondMutation(
    "Visitor words saved.",
    readOf(deps.config, languages, language, next, versionOf(itemOf(written)))
  );
}

/** The Visitor words routes, under the plugin's admin mount. */
export function visitorWordsRoutes(deps: VisitorWordsRouteDeps): PluginRoute[] {
  return [
    {
      method: "GET",
      path: VISITOR_WORDS_ROUTE_PATH,
      requiredPermission: EDIT_FORM_WORDS_PERMISSION,
      handler: (req, ctx) => readWords(req, ctx, deps),
    },
    {
      method: "PUT",
      path: VISITOR_WORDS_ROUTE_PATH,
      requiredPermission: EDIT_FORM_WORDS_PERMISSION,
      handler: (req, ctx) => saveWords(req, ctx, deps),
    },
  ];
}
