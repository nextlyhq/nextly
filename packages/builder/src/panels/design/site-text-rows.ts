/**
 * What Design's Site text rows read and write.
 *
 * The rows are the engine's (`SITE_TEXT_ROLES`), their built-in values the
 * engine's (`resolveSiteText`), and the CSS a row writes the compiler's: this
 * module says each in the words the panel shows, and makes the token set an
 * edit produces. A row is held on the site's token set (`siteText`), beside
 * the type sizes it points at, so an edit saves and undoes as a variable
 * edit does.
 *
 * @module site-text-rows
 */
import {
  compileStyleValues,
  isTokenRef,
  resolveSiteText,
  resolveTokenPrefix,
  SITE_TEXT_LABELS,
  SITE_TEXT_ROLES,
  siteTextStyles,
  siteTextUses,
  tokenCustomProperty,
  tokenIdentity,
  tokenRef,
  type SiteTextEntry,
  type SiteTextMap,
  type SiteTextRole,
  type SiteTokenSet,
  type StyleValue,
  type TokenMode,
  type NamedClass,
  textStylesOf,
} from "@nextlyhq/blocks-engine";

import { EDITOR_WORDS, TEXT_PREVIEW_WORDS } from "../../glossary/editor-words";
import { declarationsText } from "../../inspector/code-hints";
import { fluidRange, lengthInPx } from "../../styles/fluid-size";
import { sharedStyleName } from "../../styles/shared-style-library";

import { variableGroups } from "./tokens-studio";

/** What a row says while it writes nothing. */
export const SITE_OWN_WORDS = "Your site's own";

/** One type size a row can point at: a size and the line height it pairs with. */
export interface TypeSizeChoice {
  /** The size variable's identity, to store as `{ $token }`. */
  readonly size: string;
  /** Its line height's identity, where it has one. */
  readonly lineHeight: string | undefined;
  /** Its name, as the Type tab lists it: "H2". */
  readonly name: string;
  /** Its size and line height, as {@link pairWords} says them. */
  readonly pair: string;
  /** Its size, as written, to draw a preview of it at its true size. */
  readonly value: string;
}

/** One row as the panel draws it. */
export interface SiteTextRowView {
  readonly role: SiteTextRole;
  /** "Body", "Heading 2", "Links". */
  readonly label: string;
  /** The row's values, built-in where the site states none. */
  readonly entry: SiteTextEntry | undefined;
  /** "28 / 1.2", or "Your site's own" for a row that writes nothing. */
  readonly pair: string;
  /** The type size the row points at, where it points at one. */
  readonly typeSize: TypeSizeChoice | undefined;
  /** The size the row's text is drawn at, in px, where it reads as one. */
  readonly px: number | undefined;
  /**
   * The size the row writes, as written, where it writes one: a fluid size
   * is measured from it at the canvas's width.
   */
  readonly size: string | undefined;
  /** Whether the site states this row (it is not the built-in one). */
  readonly stated: boolean;
  /**
   * The text style the row follows ("Heading 1 uses Display"), while it
   * follows one the site has: its id and name.
   */
  readonly follows?: { readonly id: string; readonly name: string };
}

/** A number as a designer writes a size: no trailing zeros, two places at most. */
function number(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * A size and a line height in the words a designer writes a type scale: the
 * size in px at a 16px root, then the line height ("28 / 1.2"). A size made
 * with Fluid… reads by its two ends ("Fluid 16–24 / 1.3"); one that reads as
 * neither is shown as written.
 */
export function pairWords(
  size: string | undefined,
  line: string | undefined
): string {
  const range = size === undefined ? undefined : fluidRange(size);
  const px = size === undefined ? undefined : lengthInPx(size);
  const sized =
    range !== undefined
      ? `Fluid ${number(range.minPx)}–${number(range.maxPx)}`
      : px !== undefined
        ? number(px)
        : (size ?? "");
  if (line === undefined || line === "") return sized;
  return sized === "" ? line : `${sized} / ${line}`;
}

/**
 * The site's type sizes, each with its line height, by name and pair, in the
 * order the Type tab lists them. Read through the Type tab's own grouping,
 * which pairs a size and a line height by name.
 */
export function typeSizeChoices(
  tokens: SiteTokenSet,
  mode: TokenMode
): TypeSizeChoice[] {
  const type = variableGroups(tokens, mode).find(
    group => group.group === "type"
  );
  return (type?.entries ?? [])
    .filter(entry => entry.row.name.startsWith("font-size."))
    .map(entry => ({
      size: entry.row.identity,
      lineHeight: entry.lineHeight?.identity,
      name: entry.label,
      pair: pairWords(entry.row.value, entry.lineHeight?.value),
      value: entry.row.value,
    }));
}

/**
 * A type size as a row pointing at it says it: its name, its size in px (a
 * fluid size by its smallest and largest), then the line height the row
 * writes: "H1 · 36 / 1.15", "H1 · 32 → 48 / 1.17".
 */
function typeSizeWords(
  name: string,
  size: string,
  line: string | undefined
): string {
  const range = fluidRange(size);
  const px = lengthInPx(size);
  const sized =
    range !== undefined
      ? `${number(range.minPx)} → ${number(range.maxPx)}`
      : px !== undefined
        ? number(px)
        : size;
  return line === undefined || line === ""
    ? `${name} · ${sized}`
    : `${name} · ${sized} / ${line}`;
}

/** What the canvas measures a row's text at: its size, line height and font. */
export interface MeasuredText {
  /** The size in px. */
  readonly px: number;
  /** The line height as a ratio of the size, or none where it is `normal`. */
  readonly line: number | undefined;
  /** The font the page draws it in, as its stack. */
  readonly family: string | undefined;
  /** The weight the page draws it at. */
  readonly weight: string | undefined;
}

/**
 * What a row that writes nothing says: the size and line height the canvas
 * measures, then that the site's own CSS sets them ("16 / 1.5 · site's
 * own"), or only that, while nothing could be measured.
 */
export function measuredWords(measured: MeasuredText | undefined): string {
  if (measured === undefined) return SITE_OWN_WORDS;
  const pair =
    measured.line === undefined
      ? number(measured.px)
      : `${number(measured.px)} / ${number(measured.line)}`;
  return `${pair} · ${TEXT_PREVIEW_WORDS.siteOwn}`;
}

/** The element a probe for each row is, inside a copy of the page's root. */
const PROBE: Readonly<Record<SiteTextRole, string | undefined>> = {
  body: undefined,
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  link: "a",
  button: "a",
  caption: "figcaption",
};

/**
 * What the page draws each row's text at, measured in the canvas's
 * document: the page's root for Body, and for every other row an element of
 * its kind inside an empty copy of the root, so the site's own CSS and the
 * site text rules reach it as they reach the page. The copy is hidden and
 * taken out again at once, and the page's own elements are never touched.
 * `undefined` where the canvas has no page.
 */
export function measureSiteText(
  doc: Document | null
): Partial<Record<SiteTextRole, MeasuredText>> | undefined {
  const root = doc?.querySelector<HTMLElement>(ROW_SELECTOR.body) ?? null;
  const view = doc?.defaultView ?? null;
  if (doc === null || root === null || view === null) return undefined;
  const copy = root.cloneNode(false) as HTMLElement;
  copy.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  // Hidden one property at a time, so the root's own inline style stays.
  copy.style.setProperty("position", "absolute");
  copy.style.setProperty("visibility", "hidden");
  copy.style.setProperty("pointer-events", "none");
  copy.style.setProperty("inset-inline-start", "-10000px");
  (root.parentElement ?? doc.body).append(copy);
  const out: Partial<Record<SiteTextRole, MeasuredText>> = {};
  try {
    for (const role of SITE_TEXT_ROLES) {
      const tag = PROBE[role];
      let probe: HTMLElement = root;
      if (tag !== undefined) {
        probe = doc.createElement(tag);
        if (role === "button") probe.className = "nx-bt-core--button";
        probe.textContent = "Ag";
        copy.append(probe);
      }
      const read = measured(view.getComputedStyle(probe));
      if (read !== undefined) out[role] = read;
    }
  } finally {
    copy.remove();
  }
  return out;
}

/** A computed style's text size, line height and font, where it has a size. */
function measured(style: CSSStyleDeclaration): MeasuredText | undefined {
  const px = Number.parseFloat(style.fontSize);
  if (!Number.isFinite(px) || px <= 0) return undefined;
  const linePx = Number.parseFloat(style.lineHeight);
  const family = style.fontFamily.trim();
  const weight = style.fontWeight.trim();
  return {
    px,
    line: Number.isFinite(linePx) ? linePx / px : undefined,
    family: family === "" ? undefined : family,
    weight: weight === "" ? undefined : weight,
  };
}

/** The heading rows, whose font is the Headings font. */
const HEADING_ROLES: ReadonlySet<SiteTextRole> = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

/** A font value as a stack a preview can draw, or none that only the page resolves. */
function drawableStack(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" || /var\s*\(/i.test(value)
    ? undefined
    : value;
}

/**
 * The font a row itself writes, as a stack, or `undefined` for none: as the
 * engine writes the row, so a row following a text style writes the style's
 * font, not the one it keeps for when it stops following it.
 *
 * @param classes - the site's classes, where its text styles are
 */
export function rowOwnFontStack(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  mode: TokenMode,
  classes?: readonly NamedClass[]
): string | undefined {
  const rows = resolveSiteText(tokens.siteText);
  const written = siteTextStyles(role, rows[role], classes)?.base?.base;
  return drawableStack(valueText(written?.fontFamily, tokens, mode));
}

/**
 * The font a row is drawn in by what the site writes: its own, or for a
 * heading, else the Body row's, as headings take the body text's font.
 * `undefined` for a row that writes none, whose font is the site's own.
 */
export function rowFontStack(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  mode: TokenMode,
  classes?: readonly NamedClass[]
): string | undefined {
  const own = rowOwnFontStack(tokens, role, mode, classes);
  if (own !== undefined || !HEADING_ROLES.has(role)) return own;
  return rowOwnFontStack(tokens, "body", mode, classes);
}

/**
 * The font a type size's preview is drawn in: the Headings font where a
 * heading row points at it (and does not follow a text style), else the
 * Body font, and the site's body font variable while neither writes one.
 */
export function typeSizeFontStack(
  tokens: SiteTokenSet,
  identity: string,
  mode: TokenMode
): string | undefined {
  const rows = resolveSiteText(tokens.siteText);
  // A heading following a text style draws the style's size and font, so
  // the size and font it keeps for later say nothing of this type size.
  const heading = [...HEADING_ROLES].find(role => {
    const entry = rows[role];
    const size = entry?.fontSize;
    return (
      entry?.textStyle === undefined &&
      isTokenRef(size) &&
      size.$token === identity
    );
  });
  const written = rowFontStack(tokens, heading ?? "body", mode);
  if (written !== undefined) return written;
  // By identity, the one a rename leaves alone.
  const body = tokens.tokens.find(
    token => tokenIdentity(token) === "font.body"
  );
  return drawableStack(
    body === undefined
      ? undefined
      : mode === "dark"
        ? (body.values.dark ?? body.values.light)
        : body.values.light
  );
}

/**
 * A row's value as text: a variable's value in this mode, or the value.
 * Shared with the text styles, whose parts are read the same way.
 */
export function valueText(
  value: StyleValue | undefined,
  tokens: SiteTokenSet,
  mode: TokenMode
): string | undefined {
  if (value === undefined) return undefined;
  if (isTokenRef(value)) {
    const token = tokens.tokens.find(
      each => (each.id ?? each.name) === value.$token
    );
    return token === undefined
      ? undefined
      : (token.values[mode] ?? token.values.light);
  }
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;
}

/**
 * Every row, as the panel draws it. A row following one of the site's text
 * styles (`classes`) says so, and is drawn at the text style's size.
 */
export function siteTextRowViews(
  tokens: SiteTokenSet,
  mode: TokenMode,
  classes?: readonly NamedClass[]
): SiteTextRowView[] {
  const rows = resolveSiteText(tokens.siteText);
  const choices = typeSizeChoices(tokens, mode);
  return SITE_TEXT_ROLES.map(role => {
    const entry = rows[role];
    const followed = followedTextStyle(role, entry, classes);
    if (followed !== undefined) {
      const values = followed.styles.base?.base;
      const size = valueText(values?.fontSize, tokens, mode);
      return {
        role,
        label: SITE_TEXT_LABELS[role],
        entry,
        pair: sharedStyleName(followed),
        typeSize: undefined,
        px: size === undefined ? undefined : lengthInPx(size),
        size,
        stated: true,
        follows: { id: followed.id, name: sharedStyleName(followed) },
      };
    }
    const size = valueText(entry?.fontSize, tokens, mode);
    const line = valueText(entry?.lineHeight, tokens, mode);
    const pointed = entry?.fontSize;
    const typeSize = isTokenRef(pointed)
      ? choices.find(choice => choice.size === pointed.$token)
      : undefined;
    return {
      role,
      label: SITE_TEXT_LABELS[role],
      entry,
      // A row pointing at a type size names it, with the values it writes.
      pair:
        typeSize === undefined
          ? rowPair(role, entry, size, line)
          : typeSizeWords(typeSize.name, typeSize.value, line),
      typeSize,
      px: size === undefined ? undefined : lengthInPx(size),
      size,
      stated:
        tokens.siteText !== undefined && Object.hasOwn(tokens.siteText, role),
    };
  });
}

/**
 * The text style a row follows, by the engine's own reading of the list the
 * class tier is written from, or `undefined`; never for Links.
 */
function followedTextStyle(
  role: SiteTextRole,
  entry: SiteTextEntry | undefined,
  classes: readonly NamedClass[] | undefined
): NamedClass | undefined {
  const id = entry?.textStyle;
  if (role === "link" || id === undefined) return undefined;
  return textStylesOf(classes).find(style => style.id === id);
}

/**
 * The set with a row following a text style ("Heading 1 uses Display"),
 * its own values kept, so they come back should it stop following one.
 * Never Links, which has no text style.
 */
export function withRowTextStyle(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  id: string
): SiteTokenSet {
  if (role === "link") return tokens;
  const own = resolveSiteText(tokens.siteText)[role] ?? {};
  return {
    ...tokens,
    siteText: { ...tokens.siteText, [role]: { ...own, textStyle: id } },
  };
}

/**
 * What a row says of its values: "Your site's own" while it writes nothing,
 * "Set" for a link's look (the panel words it from the row), else its pair.
 */
function rowPair(
  role: SiteTextRole,
  entry: SiteTextEntry | undefined,
  size: string | undefined,
  line: string | undefined
): string {
  if (siteTextStyles(role, entry) === undefined) return SITE_OWN_WORDS;
  if (role === "link") return "Set";
  // A row holding only the Body or Headings font says nothing of its size.
  return size === undefined && line === undefined
    ? SITE_OWN_WORDS
    : pairWords(size, line);
}

/**
 * The set with one row as given, or, given `undefined`, with the site's own
 * row left out, so the built-in one stands again.
 *
 * The row keeps its font: the font is the Body and Headings fonts' to set
 * (`site-font-roles-model`), so a change of a row's size, or a Reset, leaves
 * it where it was.
 */
export function withSiteTextRow(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  entry: SiteTextEntry | undefined
): SiteTokenSet {
  const font = resolveSiteText(tokens.siteText)[role]?.fontFamily;
  const rest: Partial<Record<SiteTextRole, SiteTextEntry>> = {
    ...tokens.siteText,
  };
  delete rest[role];
  // The row's size as given, with the font it holds now, never the given one.
  const { fontFamily: _given, ...sized } =
    entry ?? resolveSiteText(undefined)[role] ?? {};
  const next =
    font !== undefined
      ? { ...sized, fontFamily: font }
      : entry === undefined
        ? undefined
        : sized;
  const siteText: SiteTextMap =
    next === undefined ? rest : { ...rest, [role]: next };
  return { ...tokens, siteText };
}

/**
 * The set with a row pointed at a type size: its size and, where the type
 * size has one, its line height, together, as one edit.
 */
export function withTypeSize(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  size: string
): SiteTokenSet {
  const choice = typeSizeChoices(tokens, "light").find(
    each => each.size === size
  );
  return withSiteTextRow(tokens, role, {
    fontSize: tokenRef(size),
    ...(choice?.lineHeight === undefined
      ? {}
      : { lineHeight: tokenRef(choice.lineHeight) }),
  });
}

/** The element a row's CSS is written on, as a developer names it. */
const ROW_SELECTOR: Readonly<Record<SiteTextRole, string>> = {
  body: ".nx-pb-page",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  link: "a",
  button: ".nx-bt-core--button",
  caption: "figcaption",
};

/**
 * The CSS a row writes, as the compiler writes it: the element and its
 * declarations, a link's hover rule after its own, or "Nothing" for a row
 * that writes none.
 */
export function siteTextWrites(
  tokens: SiteTokenSet,
  role: SiteTextRole,
  entry: SiteTextEntry | undefined,
  /** The site's classes: a row following a text style writes the style's. */
  classes?: readonly NamedClass[]
): string {
  const styles = siteTextStyles(role, entry, classes);
  if (styles === undefined) return "Nothing";
  const { prefix } = resolveTokenPrefix(tokens.prefix);
  const selector = ROW_SELECTOR[role];
  const rules: string[] = [];
  for (const [state, pseudo] of [
    ["base", ""],
    ["hover", ":hover"],
  ] as const) {
    const values = styles[state]?.base;
    if (values === undefined) continue;
    const { declarations } = compileStyleValues(values, "", prefix);
    rules.push(`${selector}${pseudo} { ${declarationsText(declarations)} }`);
  }
  return rules.join(" ");
}

/**
 * The Site text rows using any of these variables, as a refusal names them
 * ("Site text: Heading 1"), or `undefined` when none does. The panel's own
 * reading of the rule the server refuses a removal by.
 */
export function siteTextUseWords(
  tokens: SiteTokenSet,
  identities: readonly string[]
): string | undefined {
  const uses = siteTextUses(tokens.siteText);
  const { prefix } = resolveTokenPrefix(tokens.prefix);
  // Pointed at by its identity, or read through `var()` of its property.
  const usedBy = (identity: string, role: SiteTextRole): boolean =>
    uses.get(identity)?.includes(role) === true ||
    uses.get(tokenCustomProperty(identity, prefix))?.includes(role) === true;
  const roles = SITE_TEXT_ROLES.filter(role =>
    identities.some(identity => usedBy(identity, role))
  );
  if (roles.length === 0) return undefined;
  return `${EDITOR_WORDS.siteText}: ${roles.map(role => SITE_TEXT_LABELS[role]).join(", ")}`;
}

/** The type size a value points at, where it points at one. */
export function pickedTypeSize(
  tokens: SiteTokenSet | undefined,
  value: StyleValue | undefined,
  /** The mode its pair is read in: the one the canvas draws. */
  mode: TokenMode = "light"
): TypeSizeChoice | undefined {
  if (tokens === undefined || !isTokenRef(value)) return undefined;
  return typeSizeChoices(tokens, mode).find(
    choice => choice.size === value.$token
  );
}
