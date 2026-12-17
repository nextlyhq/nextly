/**
 * A site colour on a run of words, as rich text stores it.
 *
 * A text node's `style` holds `color: site-color(color.brand)` where the words
 * take one of the site's own colours: the variable's identity (what a style's
 * `$token` names), never its value and never the custom property it is written
 * under. So changing the colour changes every word that uses it, and changing
 * the site's custom-property prefix leaves the stored words alone.
 *
 * The form is this format's own rather than CSS. Whatever draws the words
 * turns it into `var()` under the site's prefix (`siteColourVar`), and
 * anything that does not know it draws the words in the text's own colour.
 *
 * Words may hold a colour that is not the site's as well, in the same two
 * properties, as the colour itself ({@link wordColoursOnly}).
 *
 * This file reads the TEXT of a declaration list and nothing else, because
 * `rich-text.ts` restricts a one-paragraph value through it and is reached by
 * entry points that must not load the CSS parser (`format-boundary.test`).
 * Whether a value is a colour is `css-color`'s question, asked where a style
 * is drawn.
 *
 * @module style/site-colour
 */
import { hasCssInjection } from "./css-injection";

/** The properties a run of words may take a colour in: text and highlight. */
export const SITE_COLOUR_PROPERTIES = ["color", "background-color"] as const;

/** One of {@link SITE_COLOUR_PROPERTIES}. */
export type SiteColourProperty = (typeof SITE_COLOUR_PROPERTIES)[number];

/** Whether a property name is one a site colour may be stored in. */
export function takesSiteColour(
  property: string
): property is SiteColourProperty {
  return (SITE_COLOUR_PROPERTIES as readonly string[]).includes(property);
}

/**
 * A whole value that is one reference, its identity captured.
 *
 * The identity's grammar and its longest length are `isTokenName`'s. They are
 * written again here because that predicate sits beside the style compiler,
 * which this file may not load; `site-colour.test` holds the two to one answer.
 * Nothing in the grammar can close the parenthesis, so a reference cannot
 * carry a second value, a nested function or another declaration.
 */
const REFERENCE = /^site-color\(([a-z0-9]+(?:[-.][a-z0-9]+)*)\)$/;
const MAX_IDENTITY_LENGTH = 256;
const MAX_REFERENCE_LENGTH = "site-color()".length + MAX_IDENTITY_LENGTH;

/**
 * The identity a stored value names, or `undefined` for anything that is not
 * exactly one reference: a value beside it, a space inside it, a fallback.
 */
export function siteColourId(value: unknown): string | undefined {
  // Length first, so the pattern never scans an oversized value.
  if (typeof value !== "string" || value.length > MAX_REFERENCE_LENGTH) {
    return undefined;
  }
  return REFERENCE.exec(value)?.[1];
}

/**
 * A variable's identity as the value stored on words, or `undefined` for an
 * identity no variable can have, which a reader would drop.
 */
export function siteColourReference(identity: string): string | undefined {
  const value = `site-color(${identity})`;
  return siteColourId(value) === undefined ? undefined : value;
}

/** The quote state after reading one character, `""` when outside a string. */
function quoteAfter(character: string, quote: string): string {
  if (quote !== "") return character === quote ? "" : quote;
  return character === '"' || character === "'" ? character : "";
}

/** What one character does to the parenthesis depth a `;` cannot break out of. */
function depthShift(character: string): number {
  if (character === "(") return 1;
  return character === ")" ? -1 : 0;
}

/**
 * A declaration list split on the semicolons that actually separate one.
 *
 * `String.prototype.split` is wrong here: a semicolon inside a QUOTED value is
 * ordinary text, so `font-family: "A;B"; color: red` came apart in the middle of
 * the family name and published `font-family:"A`. Parentheses are tracked for
 * the same reason — nothing in CSS today puts a `;` inside one, but the cost of
 * covering it is a counter and the cost of being wrong is a silently truncated
 * value.
 *
 * Escapes need no handling: `hasCssInjection` refuses a value carrying a
 * backslash outright, so a quote can never be escaped by the time this matters.
 */
export function splitDeclarations(list: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let at = 0; at < list.length; at += 1) {
    const character = list[at] ?? "";
    const next = quoteAfter(character, quote);
    // Inside a string EITHER side of this character: the quote that opens one
    // and the quote that closes it are both part of it.
    const quoted = quote !== "" || next !== "";
    quote = next;
    if (quoted) continue;
    depth = Math.max(0, depth + depthShift(character));
    if (character === ";" && depth === 0) {
      out.push(list.slice(start, at));
      start = at + 1;
    }
  }
  out.push(list.slice(start));
  return out;
}

/**
 * Whitespace flattened everywhere EXCEPT inside a quoted string.
 *
 * A font family may be written `"A  B"`, and those two spaces are part of the
 * name a browser looks up — collapse them and the page asks for a different
 * family and silently falls back. The list used to be normalized whole, before
 * anything knew where its strings were, so the collapse happened first and the
 * quote-aware splitter never saw the original.
 *
 * Outside a string the same flattening is wanted, for the reason it always was:
 * a stored declaration carries whatever wrote it, and `Font-Size :  16px` is
 * the same declaration as `font-size:16px`.
 */
function normalizeOutsideStrings(value: string): string {
  let out = "";
  let run = "";
  let quote = "";
  for (const character of value) {
    const next = quoteAfter(character, quote);
    const quoted = quote !== "" || next !== "";
    quote = next;
    if (quoted) {
      out += run === "" ? "" : " ";
      run = "";
      out += character;
      continue;
    }
    if (/\s/.test(character)) {
      run += character;
      continue;
    }
    out += run === "" ? "" : " ";
    run = "";
    out += character;
  }
  return out.trim();
}

/**
 * A declaration with any `!important` taken off it.
 *
 * STRIPPED rather than refused, and it has to be one or the other. React sets a
 * style property through `CSSStyleDeclaration`, which rejects a value carrying
 * an embedded priority and leaves the property UNSET — while server rendering
 * writes the string out and it applies. So the same document renders one way
 * from the server and another once the client mounts, which is exactly the
 * divergence one reading of a style exists to remove.
 *
 * Stripping keeps the author's declaration and costs only the priority, which
 * an inline style barely needs: it already outranks every stylesheet rule that
 * is not itself `!important`. Refusing would drop the colour entirely.
 */
const PRIORITY = /\s*!\s*important\s*$/i;

/** U+0000, built rather than written, so this file stays plain text. */
const NUL = String.fromCharCode(0);

/** One declaration's text, taken apart. */
export interface DeclarationText {
  /** The property's name, lowercase, with no space around it. */
  readonly property: string;
  /** What it declares, with any `!important` taken off. */
  readonly value: string;
  /** Whether it was written `!important`. */
  readonly important: boolean;
}

/**
 * One declaration's text as its property and value, or `undefined` for text
 * that declares nothing. Says nothing about whether either may reach a page.
 */
export function readDeclaration(text: string): DeclarationText | undefined {
  // `indexOf` rather than `split`, because a value may contain a colon of its
  // own — `background-color: rgb(0 0 0 / 50%)` does not, but a `font-family`
  // naming a source with one would, and splitting would truncate it.
  const colon = text.indexOf(":");
  if (colon === -1) return undefined;
  const property = text
    .slice(0, colon)
    .replaceAll(NUL, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  // Normalized OUTSIDE its strings: a quoted family name may carry whitespace
  // that is part of the name. See {@link normalizeOutsideStrings}.
  const written = normalizeOutsideStrings(text.slice(colon + 1));
  const value = written.replace(PRIORITY, "").trim();
  if (value === "") return undefined;
  return { property, value, important: PRIORITY.test(written) };
}

/** What a stored style says in colours alone. */
export interface ColoursOnly {
  /**
   * The style holding only its colours, text before highlight, written as the
   * editor writes a style; `""` when it has none.
   */
  readonly style: string;
  /** Whether that is the whole style, with nothing else left out. */
  readonly whole: boolean;
}

/**
 * The declaration each property ends up with, the later one winning unless an
 * earlier one is `!important`, as a style sheet decides it.
 */
function winners(declared: readonly DeclarationText[]): Map<string, string> {
  const won = new Map<string, DeclarationText>();
  for (const declaration of declared) {
    const held = won.get(declaration.property);
    if (held?.important === true && !declaration.important) continue;
    won.set(declaration.property, declaration);
  }
  return new Map([...won].map(([property, { value }]) => [property, value]));
}

/**
 * A stored style with everything but its site colours left out: what a paste
 * keeps where words may take no other.
 *
 * Written one way whatever order and spacing it was stored in, so two runs in
 * the same colours have the same style and join into one. A fixed colour
 * written over a reference in the same style is the colour the words had, so
 * the reference under it is left out with it.
 */
export function siteColoursOnly(style: unknown): ColoursOnly {
  if (typeof style !== "string") return { style: "", whole: true };
  let whole = true;
  const declared: DeclarationText[] = [];
  for (const text of splitDeclarations(style)) {
    if (text.trim() === "") continue;
    const declaration = readDeclaration(text);
    const reference =
      declaration !== undefined &&
      takesSiteColour(declaration.property) &&
      siteColourId(declaration.value) !== undefined;
    if (!reference) whole = false;
    if (declaration !== undefined) declared.push(declaration);
  }
  const won = winners(declared);
  let kept = "";
  for (const property of SITE_COLOUR_PROPERTIES) {
    const value = won.get(property);
    if (siteColourId(value) !== undefined) kept += `${property}: ${value};`;
  }
  return { style: kept, whole };
}

/**
 * Whether a value can be written back into a style and read as itself: its
 * quotes and parentheses close, so it takes in nothing written after it, and
 * it holds no priority to be read off it a second time.
 */
function standsAlone(value: string): boolean {
  return !value.includes("!") && splitDeclarations(`${value};`).length === 2;
}

/**
 * A stored style with everything but the words' colours left out, the site's
 * and any other: what words that hold no fonts or sizes keep of it.
 *
 * A value carrying what no style may (`hasCssInjection`) is left out with the
 * rest. Whether a kept one is a colour is asked where the words are drawn
 * (`readInlineStyle`), since answering it takes the CSS parser. So every value
 * a property has is kept, not only the last, for that reader to fall back
 * from one that is none; they are written weakest first, an `!important` one
 * after the plain ones it outranks, and so mean the same without the priority.
 *
 * Written one way whatever spacing it was stored in, so two runs in the same
 * colours have the same style and join into one.
 */
export function wordColoursOnly(style: unknown): ColoursOnly {
  if (typeof style !== "string") return { style: "", whole: true };
  let whole = true;
  const kept: DeclarationText[] = [];
  for (const text of splitDeclarations(style)) {
    if (text.trim() === "") continue;
    const declaration = readDeclaration(text);
    if (
      declaration === undefined ||
      !takesSiteColour(declaration.property) ||
      hasCssInjection(declaration.value) ||
      !standsAlone(declaration.value)
    ) {
      whole = false;
      continue;
    }
    kept.push(declaration);
  }
  const weakestFirst = [
    ...kept.filter(declaration => !declaration.important),
    ...kept.filter(declaration => declaration.important),
  ];
  let out = "";
  for (const property of SITE_COLOUR_PROPERTIES) {
    for (const declaration of weakestFirst) {
      if (declaration.property !== property) continue;
      out += `${property}: ${declaration.value};`;
    }
  }
  return { style: out, whole };
}

/**
 * Every text color and highlight a stored style declares, in its order. One
 * with another value written over it is here too: words are drawn in it where
 * that value turns out to be no colour (`readInlineStyle`).
 */
export function styleColours(style: unknown): DeclarationText[] {
  if (typeof style !== "string") return [];
  return splitDeclarations(style)
    .map(readDeclaration)
    .filter(
      (declaration): declaration is DeclarationText =>
        declaration !== undefined && takesSiteColour(declaration.property)
    );
}

/**
 * Every site colour a stored style names, text and highlight, one written over
 * included: a colour counted as unused is one a removal takes.
 */
export function siteColourIdsIn(style: unknown): string[] {
  return styleColours(style)
    .map(({ value }) => siteColourId(value))
    .filter(id => id !== undefined);
}
