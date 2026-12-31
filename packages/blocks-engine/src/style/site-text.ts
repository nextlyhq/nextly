/**
 * Site text: the font, size and line height a site gives its body text, its
 * six heading levels, its links, its buttons and its captions, set once for
 * every page.
 *
 * ## One map, read by every compile
 *
 * A site states its rows on its token set (`SiteTokenSet.siteText`), beside
 * the variables they point at, so a row is saved, merged and undone with the
 * type sizes it uses. This module is the one reading of that map: which rows
 * there are, what a row the site never set holds, and what CSS each row
 * becomes. The block library turns it into the compiler's element tier, so
 * the canvas, a published page, a stored sheet and the style trace all
 * compile the same rules from the same rows.
 *
 * ## What a fresh site writes
 *
 * The heading rows point at the built-in type sizes `font-size.h1` to
 * `font-size.h6`, whose values are the heading sizes the block library drew
 * before this map existed, so a site that never opens Site text renders as it
 * did at a 16px root. Body, Links, Buttons and Captions hold nothing until an
 * author sets them, no row holds a font until an author picks one, and an
 * empty row writes no CSS: a host's own typography keeps working inside
 * builder content until someone chooses otherwise.
 *
 * ## No row moves a block
 *
 * The space between two blocks is the gap of the container holding them. So
 * the elements a block renders text as carry no outer margin of their own,
 * and a row holds typography only: nothing here can write a margin.
 *
 * @module style/site-text
 */
import { STYLE_STATES } from "../document";
import type { NodeStyles, StyleValue, TokenRef } from "../document-styles";
import { isTokenRef, tokenRef } from "../document-styles";
import { isPlainRecord } from "../plain-record";
import type { ValidationIssue } from "../validation";

import type { TypographicElement } from "./compile-page-states";
import { customPropertiesReferenced } from "./css-value-check";
import { isFluidSizes, type FluidSizes } from "./fluid-value";
import {
  MAX_NAMED_CLASS_NAME_LENGTH,
  textStylesOf,
  type NamedClass,
} from "./named-class";
import { validateStyleValues } from "./validate-style-value";

/** The rows of Site text, in the order an author meets them. */
export const SITE_TEXT_ROLES = [
  "body",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "link",
  "button",
  "caption",
] as const;

/** One row of Site text. */
export type SiteTextRole = (typeof SITE_TEXT_ROLES)[number];

/**
 * What each row is called where an author meets it: the Design panel's rows,
 * the style trace's "From Site text: Heading 2", and a refused removal that
 * names the row still using a type size. One table, so the three never name
 * a row two ways.
 */
export const SITE_TEXT_LABELS: Readonly<Record<SiteTextRole, string>> = {
  body: "Body",
  h1: "Heading 1",
  h2: "Heading 2",
  h3: "Heading 3",
  h4: "Heading 4",
  h5: "Heading 5",
  h6: "Heading 6",
  link: "Links",
  button: "Buttons",
  caption: "Captions",
};

/** When a link is underlined. */
export type SiteTextUnderline = "always" | "hover" | "never";

/** The ways a link may be underlined, in the order the row offers them. */
export const SITE_TEXT_UNDERLINES: readonly SiteTextUnderline[] = [
  "always",
  "hover",
  "never",
];

/**
 * One row's values. Each is a variable reference or a plain value, and each
 * is optional: a row says only what the author set.
 */
export interface SiteTextEntry {
  /**
   * The font: a font variable (`{ $token: "font.body" }`) or a font stack.
   * Every row but Links.
   */
  readonly fontFamily?: string | TokenRef;
  /** The text size: a type size (`{ $token: "font-size.h2" }`) or a size. */
  readonly fontSize?: string | TokenRef;
  /** The line height: a type size's partner, or a number or length. */
  readonly lineHeight?: string | number | TokenRef;
  /**
   * The two sizes in px a plain size was made from with "Fluid…", so the
   * row reopens with them and a change of the site's fluid range remakes
   * the size.
   */
  readonly fluid?: FluidSizes;
  /** A link's colour. Links only. */
  readonly color?: string | TokenRef;
  /** A link's colour while the pointer is over it. Links only. */
  readonly hoverColor?: string | TokenRef;
  /** When a link is underlined. Links only. */
  readonly underline?: SiteTextUnderline;
  /**
   * The id of a text style the row follows ("Heading 1 uses Display"). While
   * that text style is there and usable, the row writes the text style's
   * whole look, at every breakpoint, instead of its own values; the row's own
   * values stay stored, and come back if the text style goes. Every row but
   * Links.
   *
   * @experimental
   */
  readonly textStyle?: string;
}

/** A site's rows by role. A role it leaves out keeps its built-in row. */
export type SiteTextMap = Readonly<
  Partial<Record<SiteTextRole, SiteTextEntry>>
>;

/** The heading rows, which are also the elements they style. */
const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/**
 * What a site that states nothing holds: each heading row pointing at the
 * built-in type size of its level, and no other row.
 */
export const DEFAULT_SITE_TEXT: SiteTextMap = Object.freeze(
  Object.fromEntries(
    HEADINGS.map(level => [
      level,
      Object.freeze({
        fontSize: tokenRef(`font-size.${level}`),
        lineHeight: tokenRef(`line-height.${level}`),
      }),
    ])
  )
);

/**
 * Every row the site's text has: the built-in rows, with each row a site
 * states in place of the built-in one. A stated row replaces the whole
 * built-in row rather than one value of it, so a heading pointed at another
 * type size never keeps the built-in line height beside it, and an empty
 * stated row leaves that level to the site's own CSS.
 */
export function resolveSiteText(stated?: SiteTextMap): SiteTextMap {
  if (stated === undefined) return DEFAULT_SITE_TEXT;
  const out: Partial<Record<SiteTextRole, SiteTextEntry>> = {};
  for (const role of SITE_TEXT_ROLES) {
    // Own rows only: a map reached through a polluted prototype must not
    // turn an inherited value into a rule on every page.
    const entry = Object.hasOwn(stated, role)
      ? stated[role]
      : DEFAULT_SITE_TEXT[role];
    if (entry !== undefined) out[role] = entry;
  }
  return out;
}

/** No outer margin on the block axis, as objects of its own. */
function flushMargin(): { blockStart: string; blockEnd: string } {
  return { blockStart: "0", blockEnd: "0" };
}

/** An element whose default is only {@link flushMargin}. */
function flush(): NodeStyles {
  return { base: { base: { margin: flushMargin() } } };
}

/** A heading level's own default: bold, and no outer margin. */
function heading(): NodeStyles {
  return { base: { base: { fontWeight: 700, margin: flushMargin() } } };
}

/**
 * A list's bullets or numbers, with room for them inside its edge: what
 * every list on a page is drawn with, by the List block's own default and by
 * the site's text defaults for every `ul` and `ol` (a list in rich text, or
 * any block's). One definition for both, so the two lists never differ.
 *
 * `revert` rather than a marker, so one rule gives a `ul` its bullets and an
 * `ol` its numbers (and a list inside a list the browser's next marker): a
 * host's reset takes them away (Tailwind's Preflight sets `list-style: none`
 * on both), and a list without them reads as plain lines. The padding is
 * where the marker is drawn: `2.5em`, what a browser reserves, which carries
 * a three-digit number at 16px. A block drawing a list as something else (a
 * menu, a table of contents, a gallery) states its own, which outweighs both.
 *
 * Built per call, as the tier is: a caller adjusting its copy in place moves
 * no one else's.
 */
export function listMarkerStyles(): NodeStyles {
  return {
    base: {
      base: { listStyleType: "revert", padding: { inlineStart: "2.5em" } },
    },
  };
}

/**
 * A quotation's line: a line on the inline start in the site's accent
 * colour, following writing direction, the words indented from it, and no
 * outer margin on any side, since a browser's own 40px either side would add
 * to the indent. The Quote block's own default (its "Line" style), and every
 * `blockquote`'s in the site's text defaults, so a quote in rich text is told
 * from its paragraphs as that block is. One definition for both.
 *
 * Built per call, as {@link listMarkerStyles} is.
 */
export function quoteLineStyles(): NodeStyles {
  return {
    base: {
      base: {
        margin: { ...flushMargin(), inlineStart: "0", inlineEnd: "0" },
        padding: { inlineStart: "1.5em" },
        border: {
          width: {
            blockStart: "0",
            blockEnd: "0",
            inlineStart: "4px",
            inlineEnd: "0",
          },
          style: "solid",
          color: { $token: "color.primary" },
        },
      },
    },
  };
}

/** A list's own default: no outer margin on the block axis, and its markers. */
function list(): NodeStyles {
  const markers = listMarkerStyles();
  return {
    base: { base: { ...markers.base?.base, margin: flushMargin() } },
  };
}

/**
 * What the elements a block renders text as carry before any row: no outer
 * margin on the block axis, bold headings, a list's markers and a quote's
 * line.
 *
 * The space between two blocks is the gap of the container holding them,
 * and the space between the paragraphs of rich text is that block's own gap,
 * inside it. A margin on the element would leak out of the block instead, and
 * collapse through any parent with no padding of its own; zeroing it also
 * takes away a browser's defaults where a host has no reset.
 *
 * A paragraph carries no line height. Line height inherits and this tier
 * writes a rule on the `p` itself, so a value here would beat whatever an
 * author set on a block holding the paragraph. Body text takes its size and
 * line height from the Body row, written on the page root and inherited.
 *
 * Built per call: the record is handed to compiles as data, and an entry one
 * caller adjusted in place must not move every other compile.
 */
function elementDefaults(): Partial<Record<ElementBaseKey, NodeStyles>> {
  return {
    h1: heading(),
    h2: heading(),
    h3: heading(),
    h4: heading(),
    h5: heading(),
    h6: heading(),
    p: flush(),
    // Rendered by Quote and rich text, with a browser margin a host without
    // a reset keeps, and no line a reader tells it by once a reset ran.
    blockquote: quoteLineStyles(),
    // Flush on every side: a browser also indents a figure inline, and an
    // image with no caption is a bare `img` with no such inset.
    figure: {
      base: {
        base: {
          margin: { ...flushMargin(), inlineStart: "0", inlineEnd: "0" },
        },
      },
    },
    hr: flush(),
    // Rendered by List and rich text, with the same margin, and no markers
    // once a host's reset ran.
    ol: list(),
    ul: list(),
    // A code block in rich text, with the browser's block margins otherwise.
    pre: flush(),
  };
}

/**
 * The element tier's key for the page root every block of a document sits
 * under, a header's and a footer's included. Body text is written there
 * rather than on `p`, so it is inherited, and a block's own text size still
 * reaches the text inside it.
 */
export const SITE_TEXT_ROOT = "root";

/** A key of the element tier: an element, or the page root. */
export type ElementBaseKey = TypographicElement | typeof SITE_TEXT_ROOT;

/**
 * Where each row is written in the element tier. Buttons are absent: a
 * button has no element of its own to key on (the Button block draws an
 * `a` or a `button`), so the block library lays that row over the blocks
 * that draw one.
 */
const ROW_ELEMENT: Readonly<Partial<Record<SiteTextRole, ElementBaseKey>>> = {
  body: SITE_TEXT_ROOT,
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  link: "a",
  caption: "figcaption",
};

/** The row an element of the tier is written from, by its key. */
const ELEMENT_ROW: ReadonlyMap<string, SiteTextRole> = new Map(
  SITE_TEXT_ROLES.flatMap(role => {
    const key = ROW_ELEMENT[role];
    return key === undefined ? [] : [[key, role] as const];
  })
);

/**
 * The CSS properties a row writes: a link's colours and underline, every
 * other row's font, size and line height. The tier's own defaults write the rest
 * (a margin, a heading's weight).
 */
const LINK_PROPERTIES: ReadonlySet<string> = new Set([
  "color",
  "text-decoration",
]);
const TEXT_PROPERTIES: ReadonlySet<string> = new Set([
  "font-family",
  "font-size",
  "line-height",
]);

/**
 * The row an element-tier declaration came from, or `undefined` for one the
 * tier writes itself (a margin, a heading's weight): for a style trace that
 * says "From Site text: Heading 2" rather than naming an element.
 *
 * @param key - the element tier's key the declaration was written under
 * @param cssProperty - the property, as the trace records it
 */
export function siteTextRoleOf(
  key: string,
  cssProperty: string
): SiteTextRole | undefined {
  const role = ELEMENT_ROW.get(key);
  if (role === undefined) return undefined;
  const written = role === "link" ? LINK_PROPERTIES : TEXT_PROPERTIES;
  return written.has(cssProperty) ? role : undefined;
}

/**
 * The styles one row writes, or `undefined` for a row that writes nothing.
 *
 * Typography only: a font, a size and a line height, and for links a
 * colour, a colour on hover and the underline. A link writes no size, so it takes the
 * size of the text around it, in a paragraph or a heading alike.
 */
export function siteTextStyles(
  role: SiteTextRole,
  entry: SiteTextEntry | undefined,
  classes?: readonly NamedClass[]
): NodeStyles | undefined {
  if (entry === undefined) return undefined;
  const followed = role === "link" ? undefined : textStyleOf(entry, classes);
  if (followed !== undefined) return followed.styles;
  const { base, hover } =
    role === "link"
      ? linkValues(entry)
      : { base: textValues(entry), hover: {} };
  const styles: NodeStyles = {
    ...(Object.keys(base).length === 0 ? {} : { base: { base } }),
    ...(Object.keys(hover).length === 0 ? {} : { hover: { base: hover } }),
  };
  return Object.keys(styles).length === 0 ? undefined : styles;
}

/**
 * The text style a row follows, when the row names one the compiler writes.
 * Read from `textStylesOf`, the list the class tier is written from, so a row
 * and a block wearing the same id get the same look: a text style past the
 * cap, or dropped for a name or id another class claimed, is followed by
 * neither, and the row keeps its own values.
 */
function textStyleOf(
  entry: SiteTextEntry,
  classes: readonly NamedClass[] | undefined
): NamedClass | undefined {
  const id = entry.textStyle;
  if (typeof id !== "string") return undefined;
  return textStylesOf(classes).find(cls => cls.id === id);
}

/** A text row's font, size and line height, where it states them. */
function textValues(entry: SiteTextEntry): Record<string, StyleValue> {
  return {
    ...(entry.fontFamily === undefined ? {} : { fontFamily: entry.fontFamily }),
    ...(entry.fontSize === undefined ? {} : { fontSize: entry.fontSize }),
    ...(entry.lineHeight === undefined ? {} : { lineHeight: entry.lineHeight }),
  };
}

/** What the Links row writes on a link, and on a link under the pointer. */
function linkValues(entry: SiteTextEntry): {
  base: Record<string, StyleValue>;
  hover: Record<string, StyleValue>;
} {
  const { underline } = entry;
  return {
    base: {
      ...(entry.color === undefined ? {} : { color: entry.color }),
      ...(underline === undefined
        ? {}
        : { textDecoration: underline === "always" ? "underline" : "none" }),
    },
    hover: {
      ...(entry.hoverColor === undefined ? {} : { color: entry.hoverColor }),
      ...(underline === "hover" ? { textDecoration: "underline" } : {}),
    },
  };
}

/**
 * An element's own defaults with a row laid over them, state by state and
 * breakpoint by breakpoint. A row of its own values is written at the widest
 * breakpoint only; a row following a text style carries that style's sizes
 * per breakpoint, and each is kept.
 */
function laidOver(
  under: NodeStyles | undefined,
  over: NodeStyles | undefined
): NodeStyles | undefined {
  if (over === undefined) return under;
  if (under === undefined) return over;
  const out: NodeStyles = {};
  for (const state of STYLE_STATES) {
    const below = under[state] ?? {};
    const above = over[state] ?? {};
    const breakpoints = new Set([...Object.keys(below), ...Object.keys(above)]);
    if (breakpoints.size === 0) continue;
    const merged: Record<string, unknown> = {};
    for (const breakpoint of breakpoints) {
      merged[breakpoint] = {
        ...(below as Record<string, object>)[breakpoint],
        ...(above as Record<string, object>)[breakpoint],
      };
    }
    out[state] = merged as NodeStyles[typeof state];
  }
  return out;
}

/**
 * The compiler's element tier for a site's text: each element's own
 * defaults, each row written over the element it styles, and Body on the
 * page root.
 *
 * @param stated - the rows the site states; the built-in rows stand for the rest
 */
export function siteTextElementBases(
  stated?: SiteTextMap,
  classes?: readonly NamedClass[]
): Readonly<Partial<Record<ElementBaseKey, NodeStyles>>> {
  // Derived from the split tiers rather than read again, so the two exports
  // cannot drift: the rows laid over the baseline, element by element.
  const { bases, rows } = siteTextElementTiers(stated, classes);
  const out: Partial<Record<ElementBaseKey, NodeStyles>> = { ...bases };
  for (const key of Object.keys(rows) as ElementBaseKey[]) {
    const laid = laidOver(out[key], rows[key]);
    if (laid !== undefined) out[key] = laid;
  }
  return out;
}

/**
 * The elements whose row a text style replaces: the heading levels, whose
 * rows are typography a text style also holds. A block wearing a text style
 * takes that text style's look whole, never laid over its level's row, so
 * two text styles are never mixed on one element.
 *
 * Body is written on the page root and inherited, so any rule on the element
 * beats it already; Links write a colour and an underline, which no text
 * style holds; and no caption element wears a text style (a block's style is
 * on its figure or its root), so the Captions row stays with the baseline.
 */
const TEXT_STYLE_REPLACES: ReadonlySet<ElementBaseKey> = new Set(HEADINGS);

/**
 * The element tier in two parts: `bases`, for every element (its own
 * defaults, Body on the page root, the Links and Captions rows), and `rows`,
 * the heading rows, which the compiler writes only on an element that wears
 * no text style (`StyleCompileContext.elementRows`).
 *
 * {@link siteTextElementBases} is the two laid together, for a caller that
 * compiles without that split.
 *
 * @param stated - the rows the site states; the built-in rows stand for the rest
 * @experimental
 */
export function siteTextElementTiers(
  stated?: SiteTextMap,
  classes?: readonly NamedClass[]
): {
  readonly bases: Readonly<Partial<Record<ElementBaseKey, NodeStyles>>>;
  readonly rows: Readonly<Partial<Record<ElementBaseKey, NodeStyles>>>;
} {
  const resolved = resolveSiteText(stated);
  const bases = elementDefaults();
  const rows: Partial<Record<ElementBaseKey, NodeStyles>> = {};
  for (const role of SITE_TEXT_ROLES) {
    const key = ROW_ELEMENT[role];
    if (key === undefined) continue;
    const styles = siteTextStyles(role, resolved[role], classes);
    if (styles === undefined) continue;
    if (TEXT_STYLE_REPLACES.has(key)) {
      rows[key] = styles;
      continue;
    }
    const laid = laidOver(bases[key], styles);
    if (laid !== undefined) bases[key] = laid;
  }
  return { bases, rows };
}

/** The keys a link row may hold, and the keys every other row may. */
const LINK_KEYS: ReadonlySet<string> = new Set([
  "color",
  "hoverColor",
  "underline",
]);
const TEXT_KEYS: ReadonlySet<string> = new Set([
  "fontFamily",
  "fontSize",
  "lineHeight",
  "fluid",
  "textStyle",
]);

/** The style key each value of a row is judged as. */
const JUDGED_AS: readonly (readonly [string, string])[] = [
  ["fontFamily", "fontFamily"],
  ["fontSize", "fontSize"],
  ["lineHeight", "lineHeight"],
  ["color", "color"],
  // A colour on hover is a colour.
  ["hoverColor", "color"],
];

/**
 * A text style named by a row is a text style's id: a short string. Whether
 * the site holds it is not asked here, since a row naming one that has gone
 * keeps its own values rather than breaking the map.
 */
function textStyleIssues(
  entry: Record<string, unknown>,
  held: ReadonlySet<string>,
  label: string,
  at: string
): ValidationIssue[] {
  const id = entry.textStyle;
  if (id === undefined || !held.has("textStyle")) return [];
  return typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_NAMED_CLASS_NAME_LENGTH
    ? []
    : [
        refusal(
          `${at}/textStyle`,
          `${label} names no text style it can follow.`
        ),
      ];
}

/** How many of a map's unknown rows, or a row's unknown parts, are named. */
const UNKNOWN_NAMES_NAMED = 5;

/**
 * How many issues a map is reported with at most, besides each refused
 * row's first. A stated map is site data of any size, and a report is read
 * by a person.
 */
const MAX_SITE_TEXT_ISSUES = 50;

/** A refusal at one place in the map. */
function refusal(path: string, message: string): ValidationIssue {
  return { path, code: "invalid-style-value", severity: "error", message };
}

/**
 * The issues with a stated site text map, each at its row: an unknown row,
 * a key no such row holds, a fluid size held beside a variable, an underline
 * that is none of the three, or a value the style compiler refuses. Empty for
 * a usable map.
 *
 * For the plugin's record reader and for any surface that writes rows, so a
 * row is judged by one rule wherever it is written.
 */
export function siteTextIssues(
  value: unknown,
  path = "siteText"
): ValidationIssue[] {
  if (!isPlainRecord(value)) {
    return [refusal(path, "Site text is a set of rows, one per kind of text.")];
  }
  const issues: ValidationIssue[] = [];
  let unreported = 0;
  // A row's first issue is always kept, past the bound too: a reader takes
  // off each row an issue names, so a refused row is never left unnamed.
  const report = (issue: ValidationIssue, first: boolean): void => {
    if (first || issues.length < MAX_SITE_TEXT_ISSUES) issues.push(issue);
    else unreported++;
  };
  // Counted in one pass, never gathered: a stated map can hold any number
  // of names, and only the first few are worth naming.
  let unknownRows = 0;
  for (const role in value) {
    if (!Object.hasOwn(value, role)) continue;
    const at = `${path}/${role}`;
    if (!(SITE_TEXT_ROLES as readonly string[]).includes(role)) {
      unknownRows++;
      if (unknownRows <= UNKNOWN_NAMES_NAMED) {
        report(
          refusal(at, `"${role.slice(0, 40)}" is not a row of Site text.`),
          false
        );
      }
      continue;
    }
    // One at a time: a row's report is site data's, and a spread of a long
    // one overflows the call stack.
    let first = true;
    for (const issue of entryIssues(role as SiteTextRole, value[role], at)) {
      report(issue, first);
      first = false;
    }
  }
  if (unknownRows > UNKNOWN_NAMES_NAMED) {
    issues.push(
      refusal(
        path,
        `And ${String(unknownRows - UNKNOWN_NAMES_NAMED)} more names that are not rows of Site text.`
      )
    );
  }
  if (unreported > 0) {
    issues.push(
      refusal(path, `And ${String(unreported)} more issues with Site text.`)
    );
  }
  return issues;
}

/** The issues with one row. */
function entryIssues(
  role: SiteTextRole,
  entry: unknown,
  at: string
): ValidationIssue[] {
  const label = SITE_TEXT_LABELS[role];
  if (!isPlainRecord(entry)) {
    return [refusal(at, `${label} is not a row of values.`)];
  }
  const held = role === "link" ? LINK_KEYS : TEXT_KEYS;
  const issues: ValidationIssue[] = [];
  let unknown = 0;
  for (const key in entry) {
    if (!Object.hasOwn(entry, key) || held.has(key)) continue;
    unknown++;
    if (unknown <= UNKNOWN_NAMES_NAMED) {
      issues.push(
        refusal(`${at}/${key}`, `${label} has no "${key.slice(0, 40)}".`)
      );
    }
  }
  if (unknown > UNKNOWN_NAMES_NAMED) {
    issues.push(
      refusal(
        at,
        `${label} has ${String(unknown - UNKNOWN_NAMES_NAMED)} more parts it has no use for.`
      )
    );
  }
  // The rest are few: one or two for each key a row holds.
  return issues.concat(
    fluidIssues(entry, label, at),
    underlineIssues(entry, label, at),
    textStyleIssues(entry, held, label, at),
    JUDGED_AS.filter(
      ([key]) => entry[key] !== undefined && held.has(key)
    ).flatMap(([key, judged]) =>
      valueIssues(
        entry[key],
        judged,
        `${at}/${key}`,
        `${label}'s ${VALUE_WORDS[key] ?? key}`
      )
    )
  );
}

/** Why a row's fluid sizes cannot be kept, if they cannot. */
function fluidIssues(
  entry: Record<string, unknown>,
  label: string,
  at: string
): ValidationIssue[] {
  if (entry.fluid === undefined) return [];
  if (!isFluidSizes(entry.fluid)) {
    return [
      refusal(`${at}/fluid`, `${label}'s fluid size needs two sizes in px.`),
    ];
  }
  // The sizes describe a value the row holds itself, never a variable's.
  return typeof entry.fontSize === "string"
    ? []
    : [
        refusal(
          `${at}/fluid`,
          `${label}'s fluid sizes are kept only with a size of its own.`
        ),
      ];
}

/** Why a row's underline cannot be used, if it cannot. */
function underlineIssues(
  entry: Record<string, unknown>,
  label: string,
  at: string
): ValidationIssue[] {
  if (
    entry.underline === undefined ||
    (SITE_TEXT_UNDERLINES as readonly unknown[]).includes(entry.underline)
  ) {
    return [];
  }
  return [
    refusal(
      `${at}/underline`,
      `${label} are underlined always, on hover or never.`
    ),
  ];
}

/** What each value of a row is called, for a refusal naming it. */
const VALUE_WORDS: Readonly<Record<string, string>> = {
  fontFamily: "font",
  fontSize: "size",
  lineHeight: "line height",
  color: "colour",
  hoverColor: "colour on hover",
};

/**
 * The style compiler's refusals of one value, judged as `judged`, each
 * saying which row's value it is (`Heading 1's size: …`).
 */
function valueIssues(
  value: unknown,
  judged: string,
  at: string,
  named: string
): ValidationIssue[] {
  return validateStyleValues({ [judged]: value }, at, "strict")
    .filter(issue => issue.severity === "error")
    .map(issue => ({
      ...issue,
      path: at,
      message: `${named}: ${issue.message}`,
    }));
}

/**
 * The rows using each variable: by the variable's identity for a `$token`,
 * and by the custom property for a value reading one through `var()`, which
 * the site's prefix ties to a variable (`tokenCustomProperty`). The two kinds
 * of key never meet: an identity never starts with `--`. For a removal that
 * refuses a variable a row still uses, naming the row.
 */
export function siteTextUses(
  stated: SiteTextMap | undefined
): ReadonlyMap<string, readonly SiteTextRole[]> {
  const uses = new Map<string, SiteTextRole[]>();
  if (stated === undefined) return uses;
  for (const role of SITE_TEXT_ROLES) {
    if (!Object.hasOwn(stated, role)) continue;
    // Read whether or not anything validated it: a stored map is site data.
    const entry: unknown = stated[role];
    if (!isPlainRecord(entry)) continue;
    const values = [
      entry.fontFamily,
      entry.fontSize,
      entry.lineHeight,
      entry.color,
      entry.hoverColor,
    ];
    for (const key of values.flatMap(usageKeysOf)) {
      const roles = uses.get(key) ?? [];
      if (!roles.includes(role)) roles.push(role);
      uses.set(key, roles);
    }
  }
  return uses;
}

/** What one row value uses: a `$token`'s identity, or each `var()` it reads. */
function usageKeysOf(value: unknown): readonly string[] {
  if (isTokenRef(value)) return [value.$token];
  if (typeof value !== "string" || !value.includes("(")) return [];
  return customPropertiesReferenced(value) ?? [];
}
