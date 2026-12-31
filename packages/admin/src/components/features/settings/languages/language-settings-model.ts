/**
 * What Settings › Languages says about a language, and the order a move asks
 * for, decided apart from the components that draw them.
 *
 * @module components/features/settings/languages/language-settings-model
 */

import type { LanguageContent } from "@admin/services/languagesApi";
import type { LanguageDirection, LanguageView } from "@admin/types/languages";

/** A language's writing direction, in words. */
export function directionLabel(direction: LanguageDirection): string {
  return direction === "rtl" ? "Right to left" : "Left to right";
}

/** The name of the language `code` names, or the code when the site has no such language. */
export function languageName(
  languages: readonly LanguageView[],
  code: string
): string {
  return languages.find(language => language.code === code)?.label ?? code;
}

/**
 * A fallback list in words: "None", "English" or "Spanish, then English". A
 * language whose name another language shares is named with its code too,
 * "English (en-US)", as the fallback picker names it.
 */
export function fallbackPhrase(
  languages: readonly LanguageView[],
  fallback: readonly string[]
): string {
  if (fallback.length === 0) return "None";
  return fallback
    .map(code => {
      const name = languageName(languages, code);
      const shared =
        languages.filter(language => language.label === name).length > 1;
      return shared ? `${name} (${code})` : name;
    })
    .join(", then ");
}

/** A count of stored items, in words. */
export function itemsPhrase(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

/**
 * How many items `code` holds, by the server's counts, which leave out a
 * language holding none. Undefined until the counts are read.
 */
export function contentCount(
  counts: Readonly<Record<string, number>> | undefined,
  code: string
): number | undefined {
  return counts === undefined ? undefined : (counts[code] ?? 0);
}

/**
 * What a language's Content cell says: "3 documents" for the default, "2 of 3
 * translated" for another ("Nothing to translate yet" where it is out of no
 * documents), or that it could not be counted, where a read
 * behind it failed (`counted: false`, drawn muted and in words, never by color
 * alone). Undefined while the counts are being read, and for a language the
 * answer does not name, so nothing is drawn rather than a number from another
 * list.
 */
export function contentPhrase(
  content: LanguageContent | undefined,
  failed: boolean,
  code: string
): { text: string; counted: boolean } | undefined {
  if (failed || content?.notCounted.includes(code)) {
    return { text: "Not counted", counted: false };
  }
  const counts = content?.languages.find(language => language.code === code);
  if (counts === undefined) return undefined;
  if ("documents" in counts) {
    return {
      text: `${counts.documents} ${counts.documents === 1 ? "document" : "documents"}`,
      counted: true,
    };
  }
  // A language with no documents to be out of has nothing to translate: "0 of 0 translated" says
  // the same thing less plainly. A language that could not be counted is answered above.
  if (counts.of === 0) {
    return { text: "Nothing to translate yet", counted: true };
  }
  return {
    text: `${counts.translated} of ${counts.of} translated`,
    counted: true,
  };
}

/** The languages in use, in the site's order. */
export function activeLanguages(
  languages: readonly LanguageView[]
): LanguageView[] {
  return languages
    .filter(language => language.active)
    .sort((a, b) => a.position - b.position);
}

/** The removed languages, kept with their content. */
export function removedLanguages(
  languages: readonly LanguageView[]
): LanguageView[] {
  return languages.filter(language => !language.active);
}

/**
 * Every active language's code, in order, with `code` moved one place by
 * `step` (-1 up, +1 down): a reorder names every active language. Undefined
 * when it cannot move that way.
 */
export function movedOrder(
  active: readonly LanguageView[],
  code: string,
  step: -1 | 1
): string[] | undefined {
  const codes = active.map(language => language.code);
  const from = codes.indexOf(code);
  const to = from + step;
  if (from < 0 || to < 0 || to >= codes.length) return undefined;
  codes.splice(from, 1);
  codes.splice(to, 0, code);
  return codes;
}
