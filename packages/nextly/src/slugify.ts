/**
 * Core's one slug rule, as a leaf of its own: the auto-slug hook makes slugs
 * by it, the root entry publishes it, and `nextly/slugify` gives it to a
 * browser bundle, so a dialog that shows an address before it is made shows
 * the one the server will make. It imports nothing, so a client reaching it
 * takes nothing more.
 *
 * An address keeps the title's own letters, in whatever script it is written:
 * `ہمارے بارے میں` is `ہمارے-بارے-میں`, `Café & menu` is `café-menu`. The
 * text is put in Unicode's composed form (NFC), lowercased by Unicode's case
 * mapping and composed again, because lowercasing can leave a string that is
 * no longer composed; then the letters, numbers and combining marks of every
 * script are kept, a zero-width joiner or non-joiner only where Unicode's
 * identifier rules give it a meaning (UTS #39's limited contexts), and every
 * other run becomes one hyphen. What nobody sees (direction marks, other
 * default-ignorable characters) is dropped rather than turned into a hyphen.
 * A collection can keep the rule it had before, which keeps only `a` to `z`
 * and `0` to `9` and drops accents (`letters: "latin"`).
 *
 * @module slugify
 */

/** Which letters an address keeps: every script's, or `a` to `z` alone. */
export type SlugLetters = "any" | "latin";

/** How {@link slugify} makes an address from a title. */
export interface SlugifyOptions {
  /**
   * `"any"` (the default) keeps the letters, numbers and marks of every
   * script; `"latin"` keeps `a` to `z` and `0` to `9`, accents dropped, the
   * rule before addresses kept every script.
   */
  readonly letters?: SlugLetters;
  /** What to give where nothing is left, such as `"page"`; `""` by default. */
  readonly fallback?: string;
  /**
   * Bounds other than one segment's (200 characters, 512 bytes, 255 code
   * units), for a caller whose text is several segments or an address typed
   * whole, such as a path a person typed. The Unicode rule only.
   */
  readonly limits?: SlugLimits;
}

/** The most characters, as people see them, in one segment an address makes. */
export const SLUG_SEGMENT_MAX_GRAPHEMES = 200;

/** The most UTF-8 bytes in one segment an address makes. */
export const SLUG_SEGMENT_MAX_BYTES = 512;

/**
 * The most UTF-16 code units in an address: the slug column's 255 characters
 * on MySQL, counted so that a code unit is never fewer than a character.
 */
export const SLUG_SEGMENT_MAX_LENGTH = 255;

const ZWNJ = "‌";
const ZWJ = "‍";

/**
 * A character an address keeps: a letter, a number or a combining mark that
 * spells (non-spacing or spacing: every script's vowel signs and accents).
 * Enclosing marks, such as the keycap that frames a digit, draw a shape
 * around a character rather than spell one, so they are not kept.
 */
const KEPT = /[\p{L}\p{N}\p{Mn}\p{Mc}]/u;

/** A character an address drops outright, never turning it into a hyphen. */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/u;

/** A combining mark, which needs a character before it to sit on. */
const MARK = /\p{M}/u;

/** A non-spacing mark, which a cursive join passes through. */
const TRANSPARENT = /\p{Mn}/u;

const LETTER = /\p{L}/u;

/**
 * The viramas of the scripts that use one (Canonical_Combining_Class 9), the
 * characters after which a joiner selects a half or explicit form. JavaScript
 * has no property for the combining class, so they are listed.
 */
const VIRAMAS = new Set(
  [
    0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0b4d, 0x0bcd, 0x0c4d, 0x0ccd, 0x0d3b,
    0x0d3c, 0x0d4d, 0x0dca, 0x0e3a, 0x0eba, 0x0f84, 0x1039, 0x103a, 0x1714,
    0x1715, 0x1734, 0x17d2, 0x1a60, 0x1b44, 0x1baa, 0x1bab, 0x1bf2, 0x1bf3,
    0x2d7f, 0xa806, 0xa82c, 0xa8c4, 0xa953, 0xa9c0, 0xaaf6, 0xabed, 0x10a3f,
    0x11046, 0x11070, 0x1107f, 0x110b9, 0x11133, 0x11134, 0x111c0, 0x11235,
    0x112ea, 0x1134d, 0x11442, 0x114c2, 0x115bf, 0x1163f, 0x116b6, 0x1172b,
    0x11839, 0x1193d, 0x1193e, 0x119e0, 0x11a34, 0x11a47, 0x11a99, 0x11c3f,
    0x11d44, 0x11d45, 0x11d97,
  ].map(code => String.fromCodePoint(code))
);

/** The scripts whose letters join cursively, where a non-joiner can break a join. */
const JOINING_SCRIPTS = [
  /\p{Script=Arabic}/u,
  /\p{Script=Syriac}/u,
  /\p{Script=Nko}/u,
  /\p{Script=Mongolian}/u,
  /\p{Script=Mandaic}/u,
  /\p{Script=Manichaean}/u,
  /\p{Script=Psalter_Pahlavi}/u,
  /\p{Script=Adlam}/u,
  /\p{Script=Hanifi_Rohingya}/u,
  /\p{Script=Sogdian}/u,
];

/** The scripts with a virama, where a joiner after one picks a letter's form. */
const VIRAMA_SCRIPTS = [
  /\p{Script=Devanagari}/u,
  /\p{Script=Bengali}/u,
  /\p{Script=Gurmukhi}/u,
  /\p{Script=Gujarati}/u,
  /\p{Script=Oriya}/u,
  /\p{Script=Tamil}/u,
  /\p{Script=Telugu}/u,
  /\p{Script=Kannada}/u,
  /\p{Script=Malayalam}/u,
  /\p{Script=Sinhala}/u,
  /\p{Script=Thai}/u,
  /\p{Script=Lao}/u,
  /\p{Script=Tibetan}/u,
  /\p{Script=Myanmar}/u,
  /\p{Script=Tagalog}/u,
  /\p{Script=Hanunoo}/u,
  /\p{Script=Khmer}/u,
  /\p{Script=Tai_Tham}/u,
  /\p{Script=Balinese}/u,
  /\p{Script=Sundanese}/u,
  /\p{Script=Batak}/u,
  /\p{Script=Tifinagh}/u,
  /\p{Script=Syloti_Nagri}/u,
  /\p{Script=Saurashtra}/u,
  /\p{Script=Rejang}/u,
  /\p{Script=Javanese}/u,
  /\p{Script=Meetei_Mayek}/u,
];

/**
 * The Arabic letters that join only on their right (Joining_Type R), such as
 * alef, dal, reh and waw, and the ones that join on neither side (U), such as
 * hamza. A non-joiner after one breaks no join, so it is not kept there.
 */
const ARABIC_RIGHT_ONLY = new Set(
  [
    [0x0622, 0x0625],
    [0x0627, 0x0627],
    [0x0629, 0x0629],
    [0x062f, 0x0632],
    [0x0648, 0x0648],
    [0x0671, 0x0673],
    [0x0675, 0x0677],
    [0x0688, 0x0699],
    [0x06c0, 0x06c0],
    [0x06c3, 0x06cb],
    [0x06cd, 0x06cd],
    [0x06cf, 0x06cf],
    [0x06d2, 0x06d3],
    [0x06d5, 0x06d5],
    [0x06ee, 0x06ef],
    [0x0759, 0x075b],
    [0x076b, 0x076c],
    [0x0771, 0x0771],
    [0x0773, 0x0774],
    [0x0778, 0x0779],
    [0x08aa, 0x08ac],
    [0x08ae, 0x08ae],
    [0x08b1, 0x08b2],
    [0x08b9, 0x08b9],
  ].flatMap(([from, to]) =>
    Array.from({ length: to - from + 1 }, (_, i) =>
      String.fromCodePoint(from + i)
    )
  )
);

/** Arabic letters that join on neither side. */
const ARABIC_NON_JOINING = new Set(["ء", "ٴ"]);

/** Which of `scripts` `char` is written in, or -1 for none of them. */
function scriptIndex(char: string, scripts: readonly RegExp[]): number {
  return scripts.findIndex(script => script.test(char));
}

/** The nearest character before `at` that is not one of `skip`, or undefined. */
function before(
  chars: readonly string[],
  at: number,
  skip: RegExp
): string | undefined {
  for (let i = at - 1; i >= 0; i--) if (!skip.test(chars[i])) return chars[i];
  return undefined;
}

/** The nearest character after `at` that is not one of `skip`, or undefined. */
function after(
  chars: readonly string[],
  at: number,
  skip: RegExp
): string | undefined {
  for (let i = at + 1; i < chars.length; i++) {
    if (!skip.test(chars[i])) return chars[i];
  }
  return undefined;
}

/**
 * Whether a non-joiner at `at` breaks a cursive join between two letters of
 * one joining script (UTS #39's context A1): the letter before can join on
 * its left, and the one after on its right, with only non-spacing marks
 * between. Arabic letters are read by their joining type; the other joining
 * scripts' letters are taken to join both ways.
 */
function breaksJoin(chars: readonly string[], at: number): boolean {
  const left = before(chars, at, TRANSPARENT);
  const right = after(chars, at, TRANSPARENT);
  if (left === undefined || right === undefined) return false;
  if (!LETTER.test(left) || !LETTER.test(right)) return false;
  const script = scriptIndex(left, JOINING_SCRIPTS);
  if (script === -1 || scriptIndex(right, JOINING_SCRIPTS) !== script) {
    return false;
  }
  if (ARABIC_RIGHT_ONLY.has(left) || ARABIC_NON_JOINING.has(left)) return false;
  return !ARABIC_NON_JOINING.has(right);
}

/**
 * The letter a virama just before `at` follows, where there is one: the
 * virama itself (after at most a few non-spacing marks such as a nukta) and
 * a letter before it, or undefined.
 */
function letterBeforeVirama(
  chars: readonly string[],
  at: number
): string | undefined {
  let i = at - 1;
  while (i >= 0 && TRANSPARENT.test(chars[i]) && !VIRAMAS.has(chars[i])) i--;
  if (i < 0 || !VIRAMAS.has(chars[i])) return undefined;
  const letter = before(chars, i, MARK);
  return letter !== undefined && LETTER.test(letter) ? letter : undefined;
}

/**
 * Whether the joiner at `at` is one Unicode's identifier rules allow:
 * a non-joiner that breaks a cursive join (A1) or follows a virama before a
 * letter of the same script (A2), or a joiner that follows a virama and is
 * not followed by a dependent vowel (B).
 */
function allowedJoiner(chars: readonly string[], at: number): boolean {
  const joiner = chars[at];
  const viramaLetter = letterBeforeVirama(chars, at);
  const script =
    viramaLetter === undefined ? -1 : scriptIndex(viramaLetter, VIRAMA_SCRIPTS);
  if (joiner === ZWNJ) {
    if (breaksJoin(chars, at)) return true;
    if (script === -1) return false;
    const next = after(chars, at, TRANSPARENT);
    return (
      next !== undefined &&
      LETTER.test(next) &&
      scriptIndex(next, VIRAMA_SCRIPTS) === script
    );
  }
  if (script === -1) return false;
  const next = chars[at + 1];
  return next === undefined || !MARK.test(next);
}

/**
 * NFC, Unicode lowercase, NFC again: the spelling every address the rule
 * makes is in, and the one a requested address is read in where it is not
 * found as asked. Lowercasing can undo composition, so the second NFC is the
 * one that counts.
 */
export function foldAddress(value: string): string {
  return value.normalize("NFC").toLowerCase().normalize("NFC");
}

/**
 * What the character at `at` becomes in an address made `from` a title or a
 * typed address: itself where it is kept (a letter, number or mark, or a
 * joiner where one is allowed); for a title, one hyphen for anything else
 * seen; for a typed address, `_` and `-` kept, a space a hyphen, anything
 * else dropped. What nobody sees is dropped either way.
 */
function charInAddress(
  chars: readonly string[],
  at: number,
  from: "title" | "typed"
): string {
  const char = chars[at];
  if (char === ZWNJ || char === ZWJ) {
    return allowedJoiner(chars, at) ? char : "";
  }
  // Before the kept test: a few invisible characters count as letters or
  // marks (the Hangul fillers, the combining grapheme joiner, variation
  // selectors), and an address must not hold what nobody can see.
  if (UNSEEN.test(char)) return "";
  if (KEPT.test(char)) return char;
  if (from === "title") return "-";
  if (char === "_") return "_";
  return char === "-" || /\s/u.test(char) ? "-" : "";
}

/**
 * `made` with each joiner judged again by the characters it now stands
 * between, until none changes: dropping one joiner (or a character beside
 * it) can leave another out of the context that kept it.
 */
function settledJoiners(made: string): string {
  let current = made;
  for (;;) {
    const chars = Array.from(current);
    const next = chars
      .filter(
        (char, at) =>
          (char !== ZWNJ && char !== ZWJ) || allowedJoiner(chars, at)
      )
      .join("");
    if (next === current) return current;
    current = next;
  }
}

/**
 * The Unicode rule over `value`, unbounded: kept characters and allowed
 * joiners, what nobody sees dropped. A title (`"title"`) has every other run
 * made one hyphen. A typed address (`"typed"`) reads as typed addresses
 * always have: `_` and `-` kept, a run of spaces made one hyphen and any
 * other character dropped, so `docs/install` stays `docsinstall`.
 */
function unicodeSlug(value: string, from: "title" | "typed"): string {
  // What nobody sees is gone before any joiner's context is read, so a
  // joiner is judged by the letters it ends up between.
  const chars = Array.from(foldAddress(value)).filter(
    char => char === ZWNJ || char === ZWJ || !UNSEEN.test(char)
  );
  return (
    settledJoiners(
      chars.map((_, at) => charInAddress(chars, at, from)).join("")
    )
      // Composed again: a dropped invisible character can leave a letter
      // and its mark side by side, uncomposed.
      .normalize("NFC")
      // A mark that begins a word has no letter to sit on. Removed before
      // the hyphens are joined, so `a-\u0301-b` is `a-b`, not `a--b`.
      .replace(/(^|[-_])\p{M}+/gu, "$1")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "")
  );
}

/** The rule before addresses kept every script: `a` to `z`, `0` to `9`, accents dropped. */
function latinSlug(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD") // Decompose unicode characters
    .replace(/[̀-ͯ]/g, "") // Remove diacritics
    .replace(/[^a-z0-9]+/g, "-") // Replace non-alphanumeric with hyphens
    .replace(/^-+|-+$/g, "") // Remove leading/trailing hyphens
    .replace(/-{2,}/g, "-"); // Collapse multiple hyphens
}

/** `value` split into the characters people see. */
function graphemesOf(value: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    return Array.from(segmenter.segment(value), part => part.segment);
  }
  return Array.from(value);
}

const encoder = new TextEncoder();

/** The most an address may hold: characters as people see them, UTF-8 bytes and code units. */
export interface SlugLimits {
  readonly graphemes?: number;
  readonly bytes?: number;
  readonly length?: number;
}

/**
 * `value` cut at a whole character so that it and `room` more (a suffix to
 * come) fit `limits`, by default one segment's bounds, with no hyphen left
 * at the cut.
 */
function bounded(
  value: string,
  room: string = "",
  limits: SlugLimits = {}
): string {
  const maxGraphemes =
    (limits.graphemes ?? SLUG_SEGMENT_MAX_GRAPHEMES) - graphemesOf(room).length;
  const maxBytes =
    (limits.bytes ?? SLUG_SEGMENT_MAX_BYTES) - encoder.encode(room).length;
  const maxLength = (limits.length ?? SLUG_SEGMENT_MAX_LENGTH) - room.length;
  let graphemes = 0;
  let bytes = 0;
  let out = "";
  for (const grapheme of graphemesOf(value)) {
    const nextBytes = bytes + encoder.encode(grapheme).length;
    if (
      graphemes + 1 > maxGraphemes ||
      nextBytes > maxBytes ||
      out.length + grapheme.length > maxLength
    ) {
      break;
    }
    out += grapheme;
    graphemes += 1;
    bytes = nextBytes;
  }
  return out.length === value.length ? out : withoutStrandedJoiners(out);
}

/**
 * `cut` with no hyphen at its end and no joiner the rule would not keep
 * there: a cut can part a non-joiner from the letter after it, and a joiner
 * left without its context would be dropped the next time the address is
 * read, so the address made and the address stored would differ.
 */
function withoutStrandedJoiners(cut: string): string {
  return settledJoiners(cut).replace(/-+$/, "");
}

/**
 * `slug` cut at a whole character to tighter `limits` than one segment's
 * bounds, such as a product's own shorter cap, with no hyphen left at the
 * cut. Never splits a letter from its marks, as cutting by code units would.
 */
export function slugWithin(slug: string, limits: SlugLimits): string {
  return bounded(slug, "", limits);
}

/**
 * Make an address from a title by core's rule.
 *
 * Keeps the letters, numbers and marks of every script, lowercased where the
 * script has case, with one hyphen between words; cut at a whole character
 * within {@link SLUG_SEGMENT_MAX_GRAPHEMES} characters,
 * {@link SLUG_SEGMENT_MAX_BYTES} bytes and {@link SLUG_SEGMENT_MAX_LENGTH}
 * code units; `options.fallback` where nothing is left. With
 * `letters: "latin"` it is the rule before addresses kept every script,
 * unchanged.
 *
 * @example
 * ```typescript
 * slugify('Hello World!'); // 'hello-world'
 * slugify('Café & menu'); // 'café-menu'
 * slugify('ہمارے بارے میں'); // 'ہمارے-بارے-میں'
 * slugify('Café & menu', { letters: 'latin' }); // 'cafe-menu'
 * slugify('🚀🎉', { fallback: 'page' }); // 'page'
 * ```
 */
export function slugify(value: string, options: SlugifyOptions = {}): string {
  const made =
    options.letters === "latin"
      ? latinSlug(value)
      : bounded(unicodeSlug(value, "title"), "", options.limits);
  return made === "" ? (options.fallback ?? "") : made;
}

/**
 * `base` numbered `n`, as a taken address is made free: `about-2`. The base
 * is cut at a whole character first, so the numbered address keeps within
 * the same bounds as the address {@link slugify} makes, its suffix included.
 */
export function slugWithSuffix(base: string, n: number): string {
  const suffix = `-${String(n)}`;
  return `${bounded(base, suffix)}${suffix}`;
}

/**
 * One part of an address a person typed, as it is stored: the letters,
 * numbers and marks of every script, composed and lowercased as a title's
 * are, with `_` and `-` kept, a run of spaces made one hyphen and any other
 * character dropped, as typed addresses always have been; unbounded, since a
 * typed address is refused, never cut, past the column. `"latin"` is the
 * rule a typed address had before: `a` to `z`, `0` to `9` and `_`, other
 * characters dropped and spaces made hyphens. Every address stored under the
 * earlier rules passes through either reading unchanged.
 */
export function slugPart(value: string, letters: SlugLetters = "any"): string {
  if (letters === "latin") {
    return value
      .toString()
      .toLowerCase()
      .trim()
      .replace(/\s+/g, "-")
      .replace(/[^\w-]+/g, "")
      .replace(/--+/g, "-")
      .replace(/^-+/, "")
      .replace(/-+$/, "");
  }
  return unicodeSlug(value, "typed");
}
