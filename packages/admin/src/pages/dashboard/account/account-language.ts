/**
 * Which interface-language choices the account page offers, from the
 * languages the admin has a catalog for and the one the person has stored.
 *
 * @module pages/dashboard/account/account-language
 */

/**
 * The list's value standing for "no choice stored": follow the browser. Not
 * empty, which the list refuses, and not a language tag: a tag's first part
 * is two or three letters, never six.
 */
export const FOLLOW_BROWSER = "follow-browser";

/** What the Language section draws, or that it draws nothing. */
export interface InterfaceLanguageChoices {
  /**
   * Whether the section is drawn. Not while the admin offers one language
   * and the person has stored no other: there is nothing to choose between.
   */
  shown: boolean;
  /**
   * A stored language the admin has no catalog for (its plugin removed, say).
   * It is still offered, chosen and marked, so the person sees what is stored
   * while the admin falls back, and that it returns with its catalog.
   */
  unavailable: string | null;
}

/**
 * @param languages - Every interface language the admin has a catalog for.
 * @param stored - The person's stored language: a tag, `null` to follow the
 *   browser, or `undefined` while it is not yet known.
 */
export function interfaceLanguageChoices(
  languages: readonly string[],
  stored: string | null | undefined
): InterfaceLanguageChoices {
  const unavailable =
    stored != null && !languages.includes(stored) ? stored : null;
  return { shown: languages.length > 1 || unavailable !== null, unavailable };
}
