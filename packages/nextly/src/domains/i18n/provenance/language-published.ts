/**
 * Whether one language of a document is live for readers, as the translation overview gives the
 * document: the one rule the translators' notices judge a change by.
 *
 * @module domains/i18n/provenance/language-published
 */

/** A document as the translation overview gives it: each language's state, and its own status. */
export interface PublishedState {
  /** Each language's state, by code: its own status where languages keep one. */
  languages: ReadonlyMap<string, { status?: unknown }>;
  /**
   * The main row's `status`: the document's Draft/Published state where it keeps one, and
   * otherwise only a field of its own that happens to be named so.
   */
  status: unknown;
  /**
   * Whether the document keeps a Draft/Published status, by the collection's or Single's setting:
   * only then is `status` its state.
   */
  keepsStatus: boolean;
  /**
   * Whether each language keeps its own status, by the collection's or Single's setting
   * (`publishesPerLanguage`): never guessed from the values, which may all be empty.
   */
  perLanguage: boolean;
}

/**
 * Whether `locale` of the document is live for readers. A document that keeps a Draft/Published
 * status (its entity's setting, never a value that looks like one) is live only while its main row
 * is published: a language marked published stays hidden behind a draft main row, as
 * `languagesGoingLiveFrom` holds. Where languages keep their own status (again the entity's
 * setting), the language's own then decides, and one that is empty is not published. Where they
 * keep none, the document's status decides; and where it keeps no status at all, each save is its
 * publish.
 *
 * A language the document has no state for is not live.
 */
export function languagePublished(
  locale: string,
  document: PublishedState
): boolean {
  const language = document.languages.get(locale);
  if (language === undefined) return false;
  if (document.keepsStatus && document.status !== "published") return false;
  return document.perLanguage ? language.status === "published" : true;
}
