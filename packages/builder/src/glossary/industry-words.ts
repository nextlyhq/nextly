/**
 * The industry words that still find a renamed thing: one rule for "Find a
 * setting", the Add panel search and the command search, read from the
 * glossary's `INDUSTRY_KEYWORDS`.
 *
 * @module glossary/industry-words
 */
import { INDUSTRY_KEYWORDS } from "./words";

/** Text as a search compares it: lower case, letters and digits only. */
function searchForm(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The glossary words an industry word asks for, so a search for "z-index"
 * also looks for "Overlap order": what each search adds to what was typed.
 * Read with or without its hyphens and spaces, singular or plural
 * ("breakpoints", "tokens"); empty for any other query.
 */
export function industryWordsFor(query: string): readonly string[] {
  const asked = searchForm(query);
  if (asked === "") return [];
  return Object.entries(INDUSTRY_KEYWORDS)
    .filter(([, { keywords }]) =>
      keywords.some(keyword => {
        const said = searchForm(keyword);
        return asked === said || asked === `${said}s` || asked === `${said}es`;
      })
    )
    .map(([word]) => word);
}

/** Text as words: lower case, one space between runs of letters and digits. */
function wordsOf(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

/**
 * Whether a text says a plain word as whole words: "Add images" says "Add",
 * and "Padding" and "Address" don't. A plain word an industry word asks for
 * is matched this way, so "insert" never finds whatever holds the letters
 * "add".
 */
export function saysWord(text: string, word: string): boolean {
  return wordsOf(text).includes(wordsOf(word));
}
