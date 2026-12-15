/**
 * The words a style keyword is offered in.
 *
 * The catalog's keywords are CSS spellings ("inline-flex", "no-repeat",
 * "scale-down"), and the panel printed them as they are. An author reads the
 * words here instead, in every menu, segmented choice and icon tooltip, and
 * the CSS spelling is kept for the tooltip of whoever wants it.
 *
 * ONE map, keyed by the CSS property and then the keyword, because a keyword's
 * meaning depends on its property: `none` is "None (hidden)" for `display` and "None"
 * for `border-style`. A keyword this map does not name falls back to the words
 * many properties share (`auto`, `normal`), and then to the keyword itself in
 * words, so a keyword the catalog gains later still reads as words.
 *
 * @module style-keyword-labels
 */
import {
  APPEAR_EFFECT_PROPERTY,
  APPEAR_START_PROPERTY,
  asciiLower,
  decodeIdentifier,
  DISCLOSURE_ICON_PROPERTY,
  DISCLOSURE_POSITION_PROPERTY,
  trimCssWhitespace,
} from "@nextlyhq/blocks-engine";

import {
  CHOICE_WORDS,
  IMAGE_FIT_WORDS,
  POSITION_WORDS,
} from "../../glossary/words";

import { BACKGROUND_SIZE_CHOICES } from "./background-placement";

const SIZE_KEYWORDS: Readonly<Record<string, string>> = {
  auto: "Auto",
  none: "None",
  "min-content": "Shrink to content",
  "max-content": "Widest content",
  "fit-content": "Fit content",
  stretch: "Fill",
  contain: "Contain",
};

const KEYWORD_LABELS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  display: {
    block: "Block",
    flex: "Flex",
    grid: "Grid",
    inline: "Inline",
    "inline-block": "Inline block",
    "inline-flex": "Inline flex",
    "inline-grid": "Inline grid",
    "flow-root": "Contain floats",
    contents: "Contents only",
    none: CHOICE_WORDS.noneHidden,
    "list-item": "List item",
    table: "Table",
  },
  // The standard names, each with its line under the field
  // (`position-controls.tsx`).
  position: {
    static: POSITION_WORDS.default,
    relative: POSITION_WORDS.relative,
    absolute: POSITION_WORDS.absolute,
    fixed: POSITION_WORDS.fixed,
    sticky: POSITION_WORDS.sticky,
  },
  "box-sizing": {
    "content-box": "Content only",
    "border-box": "Include padding and border",
  },
  "flex-direction": {
    row: "Row",
    "row-reverse": "Row, reversed",
    column: "Column",
    "column-reverse": "Column, reversed",
  },
  "flex-wrap": {
    nowrap: "No wrap",
    wrap: "Wrap",
    "wrap-reverse": "Wrap, reversed",
  },
  "grid-auto-flow": {
    row: "Row",
    column: "Column",
    dense: "Fill gaps",
    "row dense": "Row, fill gaps",
    "dense row": "Row, fill gaps",
    "column dense": "Column, fill gaps",
    "dense column": "Column, fill gaps",
  },
  width: SIZE_KEYWORDS,
  height: SIZE_KEYWORDS,
  "min-width": SIZE_KEYWORDS,
  "min-height": SIZE_KEYWORDS,
  "max-width": SIZE_KEYWORDS,
  "max-height": SIZE_KEYWORDS,
  // Strikethrough is what an author calls a line through text.
  "text-decoration-line": {
    none: "None",
    underline: "Underline",
    "line-through": "Strikethrough",
    overline: "Overline",
  },
  // A picture's fit, in the panel's words for it (Image fit).
  "object-fit": {
    fill: IMAGE_FIT_WORDS.stretch,
    contain: IMAGE_FIT_WORDS.contain,
    cover: IMAGE_FIT_WORDS.cover,
    none: IMAGE_FIT_WORDS.originalSize,
    "scale-down": IMAGE_FIT_WORDS.shrinkIfTooBig,
  },
  overflow: {
    visible: "Visible",
    hidden: CHOICE_WORDS.cutOff,
    clip: "Clip",
    scroll: "Scroll",
    auto: "Scroll when needed",
  },
  "font-size": {
    "xx-small": "XX small",
    "x-small": "X small",
    small: "Small",
    medium: "Medium",
    large: "Large",
    "x-large": "X large",
    "xx-large": "XX large",
    "xxx-large": "XXX large",
    smaller: "Smaller",
    larger: "Larger",
    math: "Math",
  },
  "font-weight": {
    normal: "Normal",
    bold: "Bold",
    lighter: "Lighter",
    bolder: "Bolder",
  },
  "font-style": { normal: "Normal", italic: "Italic", oblique: "Oblique" },
  "text-align": {
    start: "Start",
    center: "Center",
    end: "End",
    justify: "Justify",
    "justify-all": "Justify every line",
    "match-parent": "Match the parent",
  },
  "text-transform": {
    none: "None",
    uppercase: "Uppercase",
    lowercase: "Lowercase",
    capitalize: "Capitalize words",
  },
  // An Accordion's icon choices, traced on their own custom properties, as
  // the Content tab names them. A stored Browser default draws the plus.
  [DISCLOSURE_ICON_PROPERTY]: {
    plus: "+ / −",
    chevron: "Chevron",
    none: "None",
    browser: "+ / −",
  },
  [DISCLOSURE_POSITION_PROPERTY]: {
    before: "Before",
    after: "After",
  },
  "list-style-type": {
    none: "None",
    revert: "Default",
    disc: "Bullet",
    circle: "Circle",
    square: "Square",
    decimal: "1, 2, 3",
    "decimal-leading-zero": "01, 02, 03",
    "lower-alpha": "a, b, c",
    "upper-alpha": "A, B, C",
    "lower-roman": "i, ii, iii",
    "upper-roman": "I, II, III",
  },
  "background-repeat": {
    repeat: "Tile",
    "repeat-x": "Tile across",
    "repeat-y": "Tile down",
    "no-repeat": "Don't repeat",
    space: "Tile with space",
    round: "Tile and stretch",
  },
  // A pointer's shape, named for what it looks like or says where the CSS
  // name doesn't ("default" is the arrow); the rest read as spelled.
  cursor: {
    default: "Arrow",
    pointer: "Pointing hand",
    wait: "Busy",
    progress: "Busy, still usable",
    alias: "Shortcut",
    "no-drop": "Can't drop here",
    "all-scroll": "Scroll any way",
    "col-resize": "Resize columns",
    "row-resize": "Resize rows",
  },
  "background-attachment": {
    scroll: "Scroll with the page",
    fixed: CHOICE_WORDS.staysPutWhileScrolling,
    local: "Scroll with the content",
  },
  "border-style": {
    none: "None",
    hidden: "Hidden",
    solid: "Solid",
    dashed: "Dashed",
    dotted: "Dotted",
    double: "Double",
    groove: "Groove",
    ridge: "Ridge",
    inset: "Inset",
    outset: "Outset",
  },
  "outline-style": {
    auto: "Browser's focus ring",
    none: "None",
    solid: "Solid",
    dashed: "Dashed",
    dotted: "Dotted",
    double: "Double",
    groove: "Groove",
    ridge: "Ridge",
    inset: "Inset",
    outset: "Outset",
  },
  "container-type": {
    normal: "None",
    "inline-size": "Width",
    size: "Width and height",
    "scroll-state": "Scroll state",
  },
  // "Animation when it appears", traced on its own custom properties.
  [APPEAR_EFFECT_PROPERTY]: {
    none: "None",
    "fade-in": "Fade in",
    rise: "Rise",
    "slide-in-left": "Slide in from the left",
    "slide-in-right": "Slide in from the right",
    "zoom-in": "Zoom in",
  },
  [APPEAR_START_PROPERTY]: {
    scroll: "When scrolled into view",
    load: "When the page loads",
  },
};

/** Words many properties share for the same keyword. */
const SHARED_LABELS: Readonly<Record<string, string>> = {
  auto: "Auto",
  normal: "Default",
  none: "None",
};

/**
 * The words for one keyword of one CSS property: this property's own, else
 * the shared ones, else the keyword in words ("space-between" reads "Space
 * between"), so no keyword is ever shown in its CSS spelling.
 */
export function keywordLabel(cssProperty: string, keyword: string): string {
  // Looked up as CSS reads a keyword; only the lookup is folded, and the
  // stored value and its tooltip keep the spelling they were given.
  const folded = foldKeyword(keyword);
  return (
    KEYWORD_LABELS[cssProperty]?.[folded] ??
    SHARED_LABELS[folded] ??
    inWords(folded)
  );
}

/**
 * A keyword as CSS reads it: its escapes decoded, case-folded the ASCII way,
 * with its CSS whitespace trimmed and collapsed, since the validator stores
 * `INLINE-FLEX`, `inline\2d flex` and `row  dense` as the keywords they
 * spell. For comparing a stored value with the keywords a control offers.
 */
export function foldKeyword(keyword: string): string {
  return asciiLower(decodeIdentifier(trimCssWhitespace(keyword))).replace(
    /[ \t\n\r\f]+/g,
    " "
  );
}

/**
 * The keywords a menu offers, one item per choice.
 *
 * Two spellings of one value read the same in words (`row dense` and `dense
 * row`), and a menu holding both shows two items an author cannot tell apart,
 * the second recording an edit that changes nothing. So a menu keeps the
 * first spelling of each, or the stored one in its place. A stored keyword the
 * list lacks (`inherit`) is offered first, so the menu never shows empty over
 * a value that is doing something.
 */
export function menuKeywords(
  cssProperty: string,
  values: readonly string[],
  stored: string
): readonly string[] {
  const words = (keyword: string): string => keywordLabel(cssProperty, keyword);
  const storedWords = stored === "" ? undefined : words(stored);
  const placed = values.map(value =>
    storedWords !== undefined && words(value) === storedWords ? stored : value
  );
  const all =
    stored !== "" && !placed.includes(stored) ? [stored, ...placed] : placed;
  const seen = new Set<string>();
  return all.filter(keyword => {
    const said = words(keyword);
    if (seen.has(said)) return false;
    seen.add(said);
    return true;
  });
}

/** The line styles an author reaches for, first, in this order. */
const COMMON_LINE_STYLES = ["solid", "dashed", "dotted", "double", "none"];

/** The older 3D and table styles, offered under "More". */
const MORE_LINE_STYLES = ["groove", "ridge", "inset", "outset", "hidden"];

/**
 * Menus whose rarer choices sit under "More": each one's common keywords in
 * the order an author reaches for them, then the rest. An outline's
 * "Browser's focus ring" is common, after the line styles.
 */
const MENU_FOLDS: Readonly<
  Record<
    string,
    { readonly first: readonly string[]; readonly more: readonly string[] }
  >
> = {
  "border-style": { first: COMMON_LINE_STYLES, more: MORE_LINE_STYLES },
  "outline-style": {
    first: [...COMMON_LINE_STYLES, "auto"],
    more: MORE_LINE_STYLES,
  },
};

/**
 * A menu's keywords (as {@link menuKeywords} offers them) split into those
 * shown first, in their order, and those under "More". A keyword neither
 * names, such as a stored `inherit`, leads the first ones, as it leads the
 * menu; a menu with no fold keeps every keyword first, in its order.
 */
export function menuGroups(
  cssProperty: string,
  offered: readonly string[]
): { readonly first: readonly string[]; readonly more: readonly string[] } {
  const fold = MENU_FOLDS[cssProperty];
  if (fold === undefined) return { first: offered, more: [] };
  const rank = (list: readonly string[], keyword: string) =>
    list.indexOf(foldKeyword(keyword));
  const inOrder = (list: readonly string[]) =>
    offered
      .filter(keyword => rank(list, keyword) >= 0)
      .sort((a, b) => rank(list, a) - rank(list, b));
  const unnamed = offered.filter(
    keyword => rank(fold.first, keyword) < 0 && rank(fold.more, keyword) < 0
  );
  return {
    first: [...unnamed, ...inOrder(fold.first)],
    more: inOrder(fold.more),
  };
}

/** A CSS keyword as words: its hyphens as spaces, its first letter capital. */
function inWords(keyword: string): string {
  const words = keyword.replace(/-/g, " ").replace(/\s+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The words a control draws its choices in where its value is not a keyword
 * list: a background's size (Cover, Fit, Tile) and a text decoration's line
 * (None, Underline, Strikethrough, Overline). Each icon is named by these, so
 * "Find a setting" finds the row by the same words its icons are named by.
 */
export function drawnChoiceWords(cssProperty: string): readonly string[] {
  if (cssProperty === "background-size") {
    return BACKGROUND_SIZE_CHOICES.map(choice => choice.label);
  }
  if (cssProperty === "text-decoration") {
    return Object.values(KEYWORD_LABELS["text-decoration-line"] ?? {});
  }
  return [];
}
