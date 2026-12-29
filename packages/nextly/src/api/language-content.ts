/**
 * How much content each language has, counted for the person asking: what `GET
 * /api/languages?content=1` answers.
 *
 * Counted over the localized collections and Singles, by reads made as the caller with nothing
 * attested on their behalf: each count is the collection's own count read, which asks its read
 * gate and applies its read rule's filter and its field rules as for any read, and each Single is
 * its own read. So a collection the caller may not read changes no number, and Settings access
 * only opens the door: the page cannot tell how much restricted content exists. "Translated" is
 * the list's `_translated` state, the one the list's language filter and the translation worklist
 * read by.
 *
 * A read refused in a language leaves its collection out of that language, out of what it is
 * translated in and out of what it is out of. A read that asks about translation states is told
 * every language, so a read rule that refuses any language refuses its collection's count in every
 * language but the default. A Single is the same: when the read of its every language's state is
 * refused, its default document is read alone and counts in the default language only. That
 * counts less than the caller may read one language at a time, and never more.
 *
 * The documents count is told the default language and a translated count every language, so a
 * read rule that answers those two differently can count two sets of documents. Telling both the
 * same languages would need an option on the collection's count read; until then a language whose
 * translated documents outnumber what they are out of is answered as not counted.
 *
 * Counts only, never rows: per localized collection one count of its documents and one per other
 * language of those translated in it, a bounded number at a time.
 *
 * @module api/language-content
 */
import { container, getService } from "../di";
import { appLocalization } from "../domains/i18n/configured-locales";
import {
  languageContent,
  type CollectionContentCount,
  type LanguageContent,
  type SingleContentCount,
} from "../domains/i18n/language-content-counts";
import {
  AUTHORIZATION_CONCURRENCY,
  inBoundedBatches,
  translatedFilter,
} from "../domains/i18n/services/translation-worklist-service";
import { resolveSingleDocumentId } from "../domains/singles/services/single-document-access";
import { NEXTLY_ERROR_STATUS } from "../errors/error-codes";
import type { CollectionsHandler } from "../services/collections-handler";
import type { ReadCaller } from "../services/dashboard/readable-resources";

import { localizedCollections, localizedSingles } from "./translations";

/**
 * Whether a read answered that the caller may not read it, or that it is not there for them:
 * the two answers a count leaves out rather than calling it failed.
 */
function isRefusal(statusCode: number | undefined): boolean {
  return (
    statusCode === NEXTLY_ERROR_STATUS.FORBIDDEN ||
    statusCode === NEXTLY_ERROR_STATUS.NOT_FOUND
  );
}

/** The caller's access context, as every read below is judged with it. */
function asCaller(caller: ReadCaller) {
  return {
    user: caller.user,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
  };
}

/** A count's answer: the number, refused to the caller, or failed (never read as zero). */
type Counted = number | "refused" | null;

/**
 * One collection's count of documents as the caller may read them, only those translated into
 * `locale` where it is given.
 */
async function countIn(
  handler: CollectionsHandler,
  caller: ReadCaller,
  slug: string,
  locale: string | undefined
): Promise<Counted> {
  const result = await handler.countEntries({
    collectionName: slug,
    ...asCaller(caller),
    overrideAccess: false,
    // The reserved key is taken off the top level by the read before the clause is typed, as the
    // worklist passes it.
    ...(locale === undefined
      ? {}
      : { where: translatedFilter(locale, "translated") as never }),
    // Every document, drafts included: a draft is content the language has.
    status: "all",
  });
  if (result.success === true && result.data !== null) {
    return result.data.totalDocs;
  }
  return isRefusal(result.statusCode) ? "refused" : null;
}

/**
 * Each localized Single the caller may read that has a document, and the languages it is
 * translated in, from one read of its translation overview as the caller. That read is told
 * every language, so a read rule refusing any one refuses it: the default document is then read
 * alone, and a Single readable there counts in the default language only. A Single the caller
 * may not read, or with no document yet, is left out; one whose read fails is marked failed.
 */
async function singleCounts(
  caller: ReadCaller,
  defaultLocale: string
): Promise<SingleContentCount[]> {
  const singleEntries = getService("singleEntryService");
  const counted = await inBoundedBatches(
    await localizedSingles(),
    AUTHORIZATION_CONCURRENCY,
    async (single): Promise<SingleContentCount | null> => {
      const failed = {
        slug: single.slug,
        failed: true,
        translatedIn: new Set<string>(),
      };
      let id: string | null;
      try {
        id = await resolveSingleDocumentId(single.slug);
      } catch {
        return failed;
      }
      if (id === null) return null;
      const read = (translationStatus: boolean) =>
        singleEntries.get(single.slug, {
          ...asCaller(caller),
          overrideAccess: false,
          routeAuthorized: false,
          locale: defaultLocale,
          // Every language's state tells the read rule every language; without it, the default
          // language alone.
          translationStatus,
          depth: 0,
          status: "all",
        });
      const result = await read(true);
      if (!result.success) {
        if (!isRefusal(result.statusCode)) return failed;
        const inDefault = await read(false);
        if (inDefault.success) {
          return { slug: single.slug, failed: false, translatedIn: null };
        }
        return isRefusal(inDefault.statusCode) ? null : failed;
      }
      const overview = ((result.data ?? {}) as Record<string, unknown>)
        ._translations as Record<string, { translated?: boolean }> | undefined;
      return {
        slug: single.slug,
        failed: false,
        translatedIn: new Set(
          Object.entries(overview ?? {})
            .filter(([, meta]) => meta?.translated === true)
            .map(([code]) => code)
        ),
      };
    }
  );
  return counted.filter((c): c is SingleContentCount => c !== null);
}

/** Each active language's content, as `caller` may read it. */
export async function readLanguageContent(
  caller: ReadCaller
): Promise<LanguageContent> {
  const localization = appLocalization();
  if (localization === undefined) return { languages: [], notCounted: [] };
  const { defaultLocale } = localization;
  const locales = localization.locales.map(locale => locale.code);
  const others = locales.filter(code => code !== defaultLocale);
  const handler = container.get<CollectionsHandler>("collectionsHandler");
  const localized = await localizedCollections();

  // Every count, a bounded number at a time: each collection's documents, and those translated
  // into each other language.
  const asks = localized.flatMap(c =>
    [undefined, ...others].map(locale => ({ slug: c.slug, locale }))
  );
  const answers = await inBoundedBatches(
    asks,
    AUTHORIZATION_CONCURRENCY,
    async ask => ({
      ...ask,
      n: await countIn(handler, caller, ask.slug, ask.locale),
    })
  );
  const collections: CollectionContentCount[] = [];
  for (const c of localized) {
    const own = answers.filter(answer => answer.slug === c.slug);
    const documents = own.find(answer => answer.locale === undefined)?.n;
    // A collection the caller may not read counts in no language.
    if (documents === undefined || documents === "refused") continue;
    collections.push({
      slug: c.slug,
      documents,
      translated: new Map(
        own.flatMap(answer =>
          answer.locale === undefined || answer.n === "refused"
            ? []
            : [[answer.locale, answer.n] as const]
        )
      ),
    });
  }

  return languageContent({
    defaultLocale,
    locales,
    collections,
    singles: await singleCounts(caller, defaultLocale),
  });
}
