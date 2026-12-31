/**
 * `nextly.fields.check`: what a change of an entry, or a new one, would be refused for, and the
 * whole of what to save where it would not be. It reads the entry as the caller, its waiting draft
 * where they may see it, and looks up the links they gave as the caller too, so nothing in an
 * answer tells more than their own reads and their own save do. It writes nothing. A link to a
 * person, of the site's users, is judged by its shape alone, as the save judges it.
 *
 * The save's own gates are asked, in its order: the language, who may create or change this entry,
 * the names, the field rules, and the values, required ones as this save asks for them. Left to
 * the save alone are the revision, an address or another unique value that is taken, a hook, a
 * field's own `validate`, a workflow's steps, and whether a value every language shares can wait
 * while another language is published.
 *
 * @module domains/schema/describe/check-input
 * @experimental
 */
import { callerMayPerform } from "../../../auth/access/route-gate-adapters";
import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import { runWithCallerScope } from "../../../auth/caller-scope";
import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors/nextly-error";
import { getCachedNextly } from "../../../init";
import { isPublicState } from "../../../lib/content-states";
import type { SourceEntity } from "../../../runtime/routing/declared-fields";
import { isMissOrDenied } from "../../../runtime/routing/miss-or-denied";
import {
  inReadLanguage,
  visitorMay,
  type FieldsCaller,
} from "../../../runtime/routing/visitor-fields";
import { registeredContentSnapshot } from "../../../services/lib/registered-content-slugs";
import { sameStoredValue } from "../../../shared/lib/same-stored-value";
import { appLocalization } from "../../i18n/configured-locales";
import {
  documentIdOf,
  readDocumentIn,
  type TranslatedDocument,
} from "../../i18n/pipeline/document-access";
import {
  isValidLocale,
  resolveRequestedLocale,
} from "../../i18n/resolve-locale";
import { singleEditable } from "../../singles/services/single-document-access";

import { checkedAgainst } from "./checked-entry";
import { openedSource } from "./describe-source";
import {
  readTexts,
  type ChangedText,
  type RichTextToChange,
} from "./given-texts";
import type { EntryChanged, LinkGiven } from "./input-judging";
import { MEDIA } from "./input-links";
import type { InputProblem } from "./input-places";
import { judgeInput } from "./judge-input";

/** What `fields.check` answers. */
export type CheckedInput =
  | {
      readonly kind: "checked";
      /**
       * What to save: the fields given, their groups and lists completed from the entry as the
       * caller reads it. Only whole without problems. It is for saving: it can hold fields marked
       * hidden, and values as they are stored, before a read hook changes them or leaves them out,
       * so don't show it or hand it to an app.
       */
      readonly data: Record<string, unknown>;
      readonly problems: readonly InputProblem[];
      /** What became of each rich text that was given as Markdown or changed in part. */
      readonly texts: readonly ChangedText[];
      /** Whether saving it changes anything: `data` holds else than the entry, or none is stored. */
      readonly isChanged: boolean;
      /**
       * The fields given as saving them leaves them, with a new entry's defaults, its address and
       * its title: of those the caller is told of, and only without problems. What is in a group
       * is as `data` holds it, so it is no more for showing than that.
       */
      readonly foreseen?: Record<string, unknown>;
      /**
       * What the entry still needs before it can be published, once this is saved: the paths of
       * the required values that are empty, at any depth, of the fields the caller is told of.
       * Only without problems.
       */
      readonly needed?: readonly string[];
    }
  /** No such source, or one the caller may read nothing of. */
  | { readonly kind: "no-such-source" }
  /** No such entry, or one the caller may not read. */
  | { readonly kind: "no-such-entry" }
  /** The caller may read it, and not change it, or not make a new one. */
  | { readonly kind: "not-allowed" };

/** What is to be checked. */
export interface InputToCheck {
  readonly source: SourceEntity;
  readonly caller: FieldsCaller | undefined;
  readonly data: Record<string, unknown>;
  /** The entry that is changed; absent for a new one. A Single is always changed. */
  readonly id?: string;
  readonly locale?: string;
  readonly removeRows?: readonly string[];
  /** Whether the type a plugin brings is told who writes and what, as the save tells it. */
  readonly typesToldOfSave?: boolean;
  /** Changes of rich texts, by the path of each. */
  readonly richText?: Readonly<Record<string, RichTextToChange>>;
}

/** How many links one lookup asks about. */
const LINKS_ASKED = 100;

/** `value` as JSON holds it, a time as text, as a change of it is given. */
const asJson = (value: object): Record<string, unknown> =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

/** Runs `operation` as `caller`, whose key it is made with where they hold one. */
const actingAs = <T>(
  caller: FieldsCaller | undefined,
  operation: () => Promise<T>
): Promise<T> =>
  runWithCallerScope(caller?.authenticatedScope, operation, caller?.user.id);

const isLive = ({ status }: Record<string, unknown>): boolean =>
  typeof status === "string" && isPublicState(status);

/**
 * The entry a change is made to: as the caller reads it, and as it is stored. The words the next
 * save builds on, its waiting draft among them, and no other language's, which would be saved as if
 * they were this one's. No read hook runs: what one makes of a value is not what is stored, and
 * would be saved in its place.
 */
async function entryOf(
  { source: { kind, slug }, caller, id, locale }: InputToCheck,
  /** Whether a change of a live one waits beside it. */
  keepsDrafts: boolean
): Promise<EntryChanged | undefined> {
  const document: TranslatedDocument =
    kind === "single" ? { kind, slug } : { kind, slug, id: id ?? "" };
  const storedId = await documentIdOf(document);
  // A Single nobody has saved is changed from its defaults, as its first save changes it.
  const asStored = { hooksWaived: true, draft: true, orItsDefaults: true };
  const seen = await readDocumentIn(document, { ...caller }, locale, asStored);
  if (seen === null) return undefined;
  const trusted = { overrideAccess: true };
  const stored =
    (await readDocumentIn(document, trusted, locale, asStored)) ?? seen;
  const live =
    keepsDrafts && isLive(stored)
      ? // Read anew only where a change waits already.
        stored._isWorkingDraft === true
        ? await readDocumentIn(document, trusted, locale, { hooksWaived: true })
        : stored
      : null;
  return {
    // The one it is stored under, however it was named.
    id:
      storedId !== null && typeof seen.id === "string"
        ? seen.id
        : (storedId ?? undefined),
    seen: asJson(seen),
    stored,
    ...(live === null ? {} : { live }),
  };
}

/** Those of `links` that lead to nothing the caller may read, in the language of the change. */
async function deadLinks(
  links: readonly LinkGiven[],
  { caller, locale }: InputToCheck
): Promise<LinkGiven[]> {
  const nextly = await getCachedNextly();
  const { kinds } = await registeredContentSnapshot();
  const as = { user: caller?.user, overrideAccess: false };
  const foundIn = async (
    collection: string,
    ids: readonly string[]
  ): Promise<readonly { id?: unknown }[]> => {
    try {
      return collection === MEDIA && !kinds.has(MEDIA)
        ? await nextly.media.findByIDs({ ids: [...ids], ...as })
        : (
            await nextly.find({
              collection,
              where: { id: { in: [...ids] } },
              status: "all",
              limit: ids.length,
              depth: 0,
              select: { id: true },
              // As the entry is read: a read rule can ask about a translated word.
              ...(locale === undefined ? {} : { locale }),
              fallbackLocale: false,
              ...as,
            })
          ).items;
    } catch (error) {
      if (isMissOrDenied(error)) return [];
      throw error;
    }
  };
  const dead: LinkGiven[] = [];
  for (const collection of new Set(links.map(link => link.collection))) {
    // People are no content: a link to one is not looked up, here or by the save.
    if (collection !== MEDIA && !kinds.has(collection)) continue;
    const mine = links.filter(link => link.collection === collection);
    const ids = [...new Set(mine.map(({ id }) => id))];
    const found = new Set<string>();
    for (let from = 0; from < ids.length; from += LINKS_ASKED) {
      const items = await actingAs(caller, () =>
        foundIn(collection, ids.slice(from, from + LINKS_ASKED))
      );
      for (const { id } of items) found.add(String(id));
    }
    dead.push(...mine.filter(({ id }) => !found.has(id)));
  }
  return dead;
}

/**
 * Whether the caller may make this change, or a new entry, as the save asks it: with the rules told
 * the one language that is written, the site's own where none is named.
 */
const mayBeSaved = (input: InputToCheck): Promise<boolean> =>
  withRuleLanguage(registeredWriteLanguagesFor(input.locale), () =>
    allowedByItsGate(input)
  );

/** The gate of a Single, of a stored entry or of a new one, asked in the language already set. */
async function allowedByItsGate({
  source: { kind, slug },
  caller,
  id,
  locale,
}: InputToCheck): Promise<boolean> {
  const user = caller?.user;
  const scope = caller?.authenticatedScope;
  if (kind === "single") {
    return singleEditable(slug, {
      user,
      actor: scope,
      routeAuthorized: false,
      ...(locale === undefined ? {} : { locale }),
    });
  }
  if (id !== undefined) {
    return getService("collectionsHandler").canUpdateEntry({
      collectionName: slug,
      entryId: id,
      ...(user === undefined ? {} : { user }),
      ...(scope === undefined ? {} : { authenticatedScope: scope }),
      ...(locale === undefined ? {} : { locale }),
    });
  }
  return user === undefined
    ? visitorMay("create", slug)
    : callerMayPerform(scope, "create", slug, { id: user.id });
}

/** Refuses a language the site doesn't have, which a read would take for the site's own. */
function assertLanguage(locale: string | undefined): void {
  const languages = appLocalization();
  if (locale === undefined || languages === undefined) return;
  if (isValidLocale(languages, locale)) return;
  throw NextlyError.invalidInput({
    message: `The language asked for is not one of this site's: ${languages.locales.map(({ code }) => code).join(", ")}.`,
    logContext: { reason: "fields-check-language-unknown" },
  });
}

/** Checks what is to be saved, for the caller it is saved as. */
export async function checkInput(input: InputToCheck): Promise<CheckedInput> {
  const { source, caller, locale } = input;
  assertLanguage(locale);
  const opened = await inReadLanguage(undefined, () =>
    openedSource(source, caller)
  );
  if (opened === undefined) return { kind: "no-such-source" };
  const changes = source.kind === "single" || input.id !== undefined;
  const entry = changes ? await entryOf(input, opened.keepsDrafts) : undefined;
  if (changes && entry === undefined) return { kind: "no-such-entry" };
  if (!(await mayBeSaved(input))) return { kind: "not-allowed" };
  const { slug } = source;
  const languages = appLocalization();
  // A Single's save holds what it is given to `required` whether it is live or not.
  const keepsDraft =
    source.kind === "collection" &&
    (await getService("collectionsHandler").saveKeepsDraft({
      collectionName: slug,
      ...(input.id === undefined ? {} : { entryId: input.id }),
    }));
  // Judged against the fields the caller is told of, which are those shown in every language.
  const read = await inReadLanguage(undefined, () =>
    readTexts({
      fields: input.data,
      richText: input.richText ?? {},
      entry: entry?.seen ?? {},
      top: opened.top,
      readable: opened.asked.readable,
    })
  );
  const { data, links, problems, foreseen } = await inReadLanguage(
    undefined,
    () =>
      judgeInput({
        ...source,
        top: opened.top,
        asked: opened.asked,
        given: read.fields,
        locale,
        removeRows: input.removeRows ?? [],
        ...(input.typesToldOfSave === true ? { typesToldOfSave: true } : {}),
        keepsDraft,
        inOwnLanguage:
          languages === undefined ||
          resolveRequestedLocale(languages, locale) === languages.defaultLocale,
        ...(entry === undefined ? {} : { entry }),
      })
  );
  const dead = await deadLinks(links, input);
  // A text that can't be used was left out, and is not missing besides.
  const unread = new Set(read.problems.map(({ path }) => path));
  const answer: CheckedInput = {
    kind: "checked",
    data,
    texts: read.texts,
    // A Single nobody has saved is read as its defaults, and is made by saving those too.
    isChanged:
      entry?.id === undefined ||
      Object.entries(data).some(
        ([name, value]) => !sameStoredValue(entry.seen[name], value, "json")
      ),
    ...(foreseen === undefined
      ? {}
      : { foreseen: foreseen.fields, needed: foreseen.needed }),
    problems: [
      ...read.problems,
      ...read.placesGiven(problems.filter(({ path }) => !unread.has(path))),
      ...dead.map(({ path, id, needs }) => ({
        path,
        code: "LINK_NOT_FOUND",
        message: `There is no entry with the ID ${id} that you may read.`,
        needs,
      })),
    ],
  };
  return entry === undefined ? answer : checkedAgainst(answer, entry.seen);
}
