/**
 * How much content each language has, as Settings › Languages shows it: the default language its
 * number of documents, every other language how many of those documents it is translated in.
 *
 * Only the sums live here. What is counted, and for whom, is decided by the reads that produce the
 * numbers (`api/language-content`): which collections and Singles the reader may read in each
 * language, and which of their rows. This module never widens that: a collection the reader may
 * not read in a language contributes nothing to that language, neither to what is translated nor
 * to what it is out of. Nor does it draw a number it can tell is untrue: a language whose
 * translated documents outnumber what they are out of is named as not counted.
 *
 * @module domains/i18n/language-content-counts
 */

/** One collection's numbers, as the reader may read them. */
export interface CollectionContentCount {
  slug: string;
  /** Its documents, in every lifecycle state; `null` when the count failed. */
  documents: number | null;
  /**
   * Per language other than the default, how many of its documents are translated in it; `null`
   * when that count failed. A language is absent when the reader may not read the collection in
   * it, so the collection counts for nothing there.
   */
  translated: ReadonlyMap<string, number | null>;
}

/** One Single with a document the reader may read. */
export interface SingleContentCount {
  slug: string;
  /** Its read failed, so nothing is known of it. */
  failed: boolean;
  /**
   * The languages its one document is translated in; `null` when only its default document could
   * be read, so it counts in the default language and in no other, neither in what is translated
   * nor in what it is out of.
   */
  translatedIn: ReadonlySet<string> | null;
}

/** The default language's content. */
export interface DefaultLanguageContent {
  code: string;
  documents: number;
}

/** Another language's content: `translated` of the `of` documents the reader may read in it. */
export interface TranslatedLanguageContent {
  code: string;
  translated: number;
  of: number;
}

export interface LanguageContent {
  languages: (DefaultLanguageContent | TranslatedLanguageContent)[];
  /** Languages a failed read left without a true number, in the order given. */
  notCounted: string[];
}

/**
 * Each of `locales`' content, from the collections' and Singles' numbers.
 *
 * A language any of whose numbers failed is named in `notCounted` and given no number: a sum that
 * left a collection out would be smaller than the truth, and read as fact. A collection's
 * documents are what each language that may read it is out of, so a failed count of them leaves
 * every such language uncounted, the default included.
 */
export function languageContent(input: {
  defaultLocale: string;
  /** Every active language, the default among them, in the order to answer them. */
  locales: readonly string[];
  collections: readonly CollectionContentCount[];
  singles: readonly SingleContentCount[];
}): LanguageContent {
  const { defaultLocale, collections, singles } = input;
  const singlesFailed = singles.some(single => single.failed);
  const languages: LanguageContent["languages"] = [];
  const notCounted: string[] = [];
  for (const code of input.locales) {
    if (code === defaultLocale) {
      if (collections.some(c => c.documents === null) || singlesFailed) {
        notCounted.push(code);
        continue;
      }
      languages.push({
        code,
        documents: sum(collections.map(c => c.documents ?? 0)) + singles.length,
      });
      continue;
    }
    // Only the collections and Singles the reader may read in this language: the rest are not out
    // of it.
    const readable = collections.filter(c => c.translated.has(code));
    const readableSingles = singles.filter(
      single => single.translatedIn !== null
    );
    const translated = readable.map(c => c.translated.get(code) ?? null);
    if (
      readable.some(c => c.documents === null) ||
      singlesFailed ||
      translated.some(n => n === null)
    ) {
      notCounted.push(code);
      continue;
    }
    const counted = {
      code,
      translated:
        sum(translated.map(n => n ?? 0)) +
        readableSingles.filter(single => single.translatedIn?.has(code)).length,
      of: sum(readable.map(c => c.documents ?? 0)) + readableSingles.length,
    };
    // A read rule that answers the documents count and the translated count differently can make
    // the second the larger, which no true count is: name the language rather than draw it.
    if (counted.translated > counted.of) {
      notCounted.push(code);
      continue;
    }
    languages.push(counted);
  }
  return { languages, notCounted };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, n) => total + n, 0);
}
