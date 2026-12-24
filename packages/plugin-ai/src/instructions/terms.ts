/**
 * Which of the owner's protected terms a run's content uses: only those are
 * sent, so a request carries what bears on the content it holds and no
 * more, and adding a term the content doesn't use leaves the request as it
 * was.
 */

/**
 * Every string value in `content`, at any depth, in the order a depth-first
 * reading meets them; never an object's keys. Walked with a list of what is
 * left to read rather than by recursion, so no depth is too deep to reach:
 * a string the run sends is always looked in, however far down it sits.
 */
export function textsOf(content: unknown): string[] {
  const texts: string[] = [];
  const left: unknown[] = [content];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === "string") {
      texts.push(value);
    } else if (Array.isArray(value)) {
      // Pushed last first, so they are read in their own order.
      for (let i = value.length - 1; i >= 0; i -= 1) left.push(value[i]);
    } else if (typeof value === "object" && value !== null) {
      const values = Object.values(value);
      for (let i = values.length - 1; i >= 0; i -= 1) left.push(values[i]);
    }
  }
  return texts;
}

/**
 * Scripts written without spaces between words: a term in one of them is
 * found wherever it appears, since no word edge can be told there.
 */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** A letter, a digit or a mark that belongs to one: part of a word. */
const WORDLIKE = /[\p{L}\p{N}\p{M}]/u;

/** Whether a term's first or last character needs a word edge beside it. */
function needsEdge(character: string | undefined): boolean {
  return (
    character !== undefined &&
    WORDLIKE.test(character) &&
    !UNSPACED.test(character)
  );
}

/**
 * The pattern that finds `term` as a whole word or phrase, in any case:
 * "Harbor Roast" is found in "harbor roast's" and not in "Harbor
 * Roasting". An edge is asked for only where the term itself starts or
 * ends with part of a word, so "C++" and "Node.js" are found too.
 */
function patternOf(term: string): RegExp {
  const characters = [...term];
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = needsEdge(characters[0]) ? "(?<![\\p{L}\\p{N}\\p{M}])" : "";
  const after = needsEdge(characters.at(-1)) ? "(?![\\p{L}\\p{N}\\p{M}])" : "";
  return new RegExp(`${before}${escaped}${after}`, "iu");
}

/**
 * The terms of `terms` that `content` uses, in the owner's order. Both
 * sides are read in one Unicode form (NFC), so a term typed with a
 * combined accent is found in text written with a separate one.
 */
export function termsFoundIn(
  terms: readonly string[],
  content: unknown
): string[] {
  if (terms.length === 0) return [];
  // One line per value, so a match never runs from one value into the next.
  const text = textsOf(content)
    .map(each => each.normalize("NFC"))
    .join("\n");
  if (text === "") return [];
  return terms.filter(term => patternOf(term.normalize("NFC")).test(text));
}
