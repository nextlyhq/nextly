/**
 * Word styles: named looks a designer makes once for a few words, such as
 * "Accent" (a bit bigger, in the brand colour) or "Small print" (smaller,
 * grey), which an author then picks for the words they select.
 *
 * ## A size relative to the text around the words
 *
 * A word style holds no font size of its own. Its size is a percent of the
 * text the words sit in (`112` is 112%), written as `em`, so the words grow
 * and shrink with that text: a heading that is smaller on a phone keeps its
 * accent words a little bigger than the rest of the heading, as on a desktop.
 * A typed size would stay put while the text around it shrank. Beside the
 * size, a style may hold a colour (a site colour, or a colour of its own) and
 * a weight; everything else comes from the text around it.
 *
 * ## Words keep a style by its id
 *
 * The words store the style's `id`, never its look and never its name. The id
 * is made once from the first name the style was given (`accent`,
 * `small-print`) and kept when the style is renamed, so renaming never loses a
 * word its style, and a change to the style's look changes every word that
 * wears it. A word naming a style the site no longer has draws as the text
 * around it.
 *
 * The mark is kept on the text node in Lexical's own per-node state
 * (`"$": { "wordStyle": "accent" }`), the format's place for data that a node
 * carries beside its text, format and style, and read through
 * {@link wordStyleOf} by every surface that draws or keeps rich text.
 *
 * ## Drawn as one class
 *
 * Every surface draws the mark as the class `nx-w-<id>` on the words, and the
 * site's sheet writes one rule per style for that class
 * ({@link wordStylesCss}). The canvas, the published page and the CMS's HTML
 * therefore draw the same words the same way, and a change to a style reaches
 * every page through the sheet alone, with no stored text rewritten.
 *
 * Kept on the site's token set beside the site's text (`SiteTokenSet.wordStyles`),
 * so a style is saved, merged, undone and published with the site colours it
 * points at.
 *
 * @module style/word-styles
 */
import type { TokenRef } from "../document-styles";
import { isTokenRef } from "../document-styles";
import { isPlainRecord } from "../plain-record";
import {
  isWordStyleId,
  MAX_WORD_STYLE_ID_LENGTH,
  wordStyleClassName,
} from "../rich-text-word-style";
import type { ValidationIssue } from "../validation";

import { compileStyleValues } from "./declarations";
import { PAGE_ROOT_SELECTOR } from "./node-class";
import { validateStyleValues } from "./validate-style-value";

/** One word style, as the site keeps it. */
export interface WordStyle {
  /**
   * The style's stable key: what words store, and what its class is made
   * from. Made from the first name ({@link wordStyleIdFor}) and never changed
   * by a rename.
   */
  readonly id: string;
  /** The name a designer gave it and an author picks it by. */
  readonly name: string;
  /**
   * The size, as a percent of the text around the words: `100` is the same
   * size, `112` a bit bigger, `78` smaller.
   */
  readonly size: number;
  /** A colour: a site colour (`{ $token: "color.primary" }`) or a colour value. */
  readonly color?: string | TokenRef;
  /** A weight from 100 to 900, in hundreds. */
  readonly weight?: number;
}

/** The most word styles a site keeps. */
export const MAX_WORD_STYLES = 50;

/** The longest name a word style may have. */
export const MAX_WORD_STYLE_NAME_LENGTH = 60;

/** The smallest and largest size a word style may have, in percent. */
export const WORD_STYLE_SIZE_RANGE = { min: 50, max: 300 } as const;

/** The weights a word style may have. */
export const WORD_STYLE_WEIGHTS: readonly number[] = [
  100, 200, 300, 400, 500, 600, 700, 800, 900,
];

/**
 * The id for a new word style named `name`: the name in lowercase letters and
 * digits with dashes between its words (`Small print` is `small-print`), made
 * different from every id in `taken` by a number (`accent-2`). A name with no
 * such letters (one in another script) gives `style`.
 */
export function wordStyleIdFor(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const lead = /^[a-z]/.test(words)
    ? words
    : words === ""
      ? "style"
      : `style-${words}`;
  // Room for a number after the base, within the id's length.
  const base = lead.slice(0, MAX_WORD_STYLE_ID_LENGTH - 4).replace(/-+$/, "");
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const id = `${base}-${n}`;
    if (!used.has(id)) return id;
  }
}

/** A word style renamed: its id, and so every word wearing it, stays. */
export function renameWordStyle(style: WordStyle, name: string): WordStyle {
  return { ...style, name };
}

/** The keys a word style may hold. */
const WORD_STYLE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "size",
  "color",
  "weight",
]);

/** A refusal at one place in the list. */
function refusal(path: string, message: string): ValidationIssue {
  return { path, code: "invalid-style-value", severity: "error", message };
}

/** Whether a size is a whole or decimal percent in range. */
function isWordStyleSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= WORD_STYLE_SIZE_RANGE.min &&
    value <= WORD_STYLE_SIZE_RANGE.max
  );
}

/** How many of one style's unknown parts are named; the rest are counted. */
const UNKNOWN_KEYS_NAMED = 5;

/**
 * How many issues a list is reported with at most. A stored list is site
 * data of any size, and a report is read by a person.
 */
const MAX_WORD_STYLE_ISSUES = 100;

/** The issues with one stored entry, named by `label`. */
function entryIssues(
  entry: Record<string, unknown>,
  at: string,
  label: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  // Counted in one pass, never gathered: a stored entry can hold any number
  // of keys, and only the first few are worth naming.
  let unknown = 0;
  for (const key in entry) {
    if (!Object.hasOwn(entry, key) || WORD_STYLE_KEYS.has(key)) continue;
    unknown++;
    if (unknown <= UNKNOWN_KEYS_NAMED) {
      issues.push(
        refusal(`${at}/${key}`, `${label} has no "${key.slice(0, 40)}".`)
      );
    }
  }
  if (unknown > UNKNOWN_KEYS_NAMED) {
    issues.push(
      refusal(
        at,
        `${label} has ${String(unknown - UNKNOWN_KEYS_NAMED)} more parts it has no use for.`
      )
    );
  }
  if (!isWordStyleId(entry.id)) {
    issues.push(
      refusal(
        `${at}/id`,
        `${label}'s id is lowercase letters, digits and dashes, starting with a letter.`
      )
    );
  }
  if (
    typeof entry.name !== "string" ||
    entry.name.trim() === "" ||
    entry.name.length > MAX_WORD_STYLE_NAME_LENGTH
  ) {
    issues.push(
      refusal(
        `${at}/name`,
        `${label} needs a name of 1 to ${MAX_WORD_STYLE_NAME_LENGTH} characters.`
      )
    );
  }
  if (!isWordStyleSize(entry.size)) {
    issues.push(
      refusal(
        `${at}/size`,
        `${label}'s size is a percent of the text around it, from ${WORD_STYLE_SIZE_RANGE.min} to ${WORD_STYLE_SIZE_RANGE.max}.`
      )
    );
  }
  if (
    entry.weight !== undefined &&
    !(WORD_STYLE_WEIGHTS as readonly unknown[]).includes(entry.weight)
  ) {
    issues.push(
      refusal(`${at}/weight`, `${label}'s weight is 100 to 900, in hundreds.`)
    );
  }
  if (entry.color !== undefined) issues.push(...colourIssues(entry, at, label));
  return issues;
}

/** The style compiler's refusals of an entry's colour. */
function colourIssues(
  entry: Record<string, unknown>,
  at: string,
  label: string
): ValidationIssue[] {
  const { color } = entry;
  if (typeof color !== "string" && !isTokenRef(color)) {
    return [
      refusal(`${at}/color`, `${label}'s colour is a site colour or a colour.`),
    ];
  }
  return validateStyleValues({ color }, `${at}/color`, "strict")
    .filter(issue => issue.severity === "error")
    .map(issue => ({
      ...issue,
      path: `${at}/color`,
      message: `${label}'s colour: ${issue.message}`,
    }));
}

/**
 * The issues with a stored list of word styles, each at its entry: not a
 * list, too many, an entry that is not a style, a key no style holds, an id
 * or a name that cannot be used or is used twice, a size out of range, a
 * weight that is not one of the nine, or a colour the style compiler refuses.
 * Empty for a usable list.
 *
 * For the plugin's record reader and for any surface that writes the list,
 * so a style is judged by one rule wherever it is written.
 */
export function wordStylesIssues(
  value: unknown,
  path = "wordStyles"
): ValidationIssue[] {
  if (!Array.isArray(value)) {
    return [refusal(path, "Word styles are a list of styles.")];
  }
  if (value.length > MAX_WORD_STYLES) {
    return [
      refusal(path, `A site keeps at most ${MAX_WORD_STYLES} word styles.`),
    ];
  }
  const issues: ValidationIssue[] = [];
  let unreported = 0;
  const report = (issue: ValidationIssue): void => {
    if (issues.length < MAX_WORD_STYLE_ISSUES) issues.push(issue);
    else unreported++;
  };
  const ids = new Set<string>();
  const names = new Set<string>();
  value.forEach((entry: unknown, index) => {
    const at = `${path}/${index}`;
    if (!isPlainRecord(entry)) {
      report(refusal(at, `Word style ${index + 1} is not a style.`));
      return;
    }
    const label =
      typeof entry.name === "string" && entry.name.trim() !== ""
        ? `"${entry.name.slice(0, 40)}"`
        : `Word style ${index + 1}`;
    for (const issue of entryIssues(entry, at, label)) report(issue);
    if (typeof entry.id === "string") {
      if (ids.has(entry.id)) {
        report(
          refusal(`${at}/id`, `Two word styles have the id "${entry.id}".`)
        );
      }
      ids.add(entry.id);
    }
    if (typeof entry.name === "string") {
      const named = entry.name.trim().toLowerCase();
      if (names.has(named)) {
        report(refusal(`${at}/name`, `Two word styles are named ${label}.`));
      }
      names.add(named);
    }
  });
  if (unreported > 0) {
    issues.push(
      refusal(
        path,
        `And ${String(unreported)} more issues with the word styles.`
      )
    );
  }
  return issues;
}

/**
 * The word styles a stored list holds that can be drawn, in order: each
 * entry the rule above finds usable, the first of an id. What every reader
 * that draws or offers them reads, since a stored list is site data and
 * reaches a page whether or not anything validated it.
 */
export function usableWordStyles(value: unknown): WordStyle[] {
  if (!Array.isArray(value)) return [];
  const out: WordStyle[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of value.slice(0, MAX_WORD_STYLES).entries()) {
    if (!isPlainRecord(entry)) continue;
    if (entryIssues(entry, `wordStyles/${index}`, "").length > 0) continue;
    const style = entry as unknown as WordStyle;
    if (ids.has(style.id)) continue;
    ids.add(style.id);
    out.push({
      id: style.id,
      name: style.name,
      size: style.size,
      ...(style.color === undefined ? {} : { color: style.color }),
      ...(style.weight === undefined ? {} : { weight: style.weight }),
    });
  }
  return out;
}

/**
 * A size in percent as the `em` it is written in: `112` is `1.12em`, rounded
 * to four places so a stored `112.000001` writes the same rule as `112`.
 */
export function wordStyleEm(size: number): string {
  return `${Number((size / 100).toFixed(4))}em`;
}

/**
 * The style values one word style writes: its size relative to the text
 * around it, and its colour and weight where it has them.
 */
export function wordStyleValues(style: WordStyle): Record<string, unknown> {
  return {
    fontSize: wordStyleEm(style.size),
    ...(style.color === undefined ? {} : { color: style.color }),
    ...(style.weight === undefined ? {} : { fontWeight: style.weight }),
  };
}

/**
 * The site sheet's rules for its word styles: one per usable style, for its
 * class, written through the style compiler so a site colour reads the
 * site's own custom property (under `tokenPrefix`) as every other value does.
 * Empty when the site has none.
 *
 * Under `anchor`, by default the page root as every builder rule writes it
 * (twice), so a style weighs as a block's own value does in
 * `docs/override-contract.md`: it outranks a host's ordinary CSS such as
 * `.article span`, and custom CSS of the same weight, drawn after, overrides
 * it. A surface away from a page (an editor's preview) names its own. An inline style an author gave the same
 * words still wins, as it outweighs any selector.
 */
export function wordStylesCss(
  value: unknown,
  tokenPrefix?: string,
  anchor: string = PAGE_ROOT_SELECTOR
): string {
  const rules: string[] = [];
  for (const style of usableWordStyles(value)) {
    const { declarations } = compileStyleValues(
      wordStyleValues(style),
      `wordStyles/${style.id}`,
      tokenPrefix
    );
    if (declarations.length === 0) continue;
    const body = declarations
      .map(declaration => `${declaration.property}:${declaration.value}`)
      .join(";");
    const name = wordStyleClassName(style.id);
    rules.push(`${anchor} .${name}{${body}}`);
    // Bold words stay bolder than the style. Their element sits inside the
    // class's, on the page and in the editor alike, so `bolder` reads the
    // class's weight as it is drawn: the style's own, or an override of it.
    if (style.weight !== undefined) {
      rules.push(`${anchor} .${name} :is(strong,b){font-weight:bolder}`);
    }
  }
  return rules.join("\n");
}
