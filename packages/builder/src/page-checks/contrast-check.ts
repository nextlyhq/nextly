/**
 * The contrast check: text whose colour against its background falls below
 * WCAG AA, 4.5:1, or 3:1 for a heading, which is large text.
 *
 * Judged only where both colours are known, and only where the author chose
 * one of them on the block or a container around it: the site's own text on
 * its own background is the site's design, not one block's. A colour a
 * block takes from a shared style or a block style isn't known here, so that
 * block isn't judged. Text over an image or a gradient, or under opacity, a
 * filter or a blend, has no colour to measure, so it is skipped and the list
 * says so, never guessed.
 *
 * Measured with the editor's own reading of colours (`contrastOf`), in light
 * mode and again in dark mode where the site's variables give either colour
 * a different value there.
 *
 * @module page-checks/contrast-check
 */
import {
  parseColor,
  type BlockNode,
  type ContrastResult,
  type NodeStyles,
  type Rgb,
  type SiteTokenSet,
  type StyleValue,
  type TokenMode,
} from "@nextlyhq/blocks-engine";

import {
  colourHexOf,
  contrastObscuringIn,
  contrastOf,
  contrastRatioText,
} from "../styles/style-colour";

import type { PageCheck, PageCheckResult, ResolvedPage } from "./page-checks";
import { eachRichTextNode } from "./rich-text-parts";

/** The blocks that draw text, each judged against its background. */
const TEXT_BLOCKS: ReadonlySet<string> = new Set([
  "core/text",
  "core/heading",
  "core/rich-text",
  "core/button",
  "core/quote",
  "core/list",
]);

/** The block drawn as large text, held to 3:1. */
const LARGE_TEXT = "core/heading";

/** The site's text and background, where nothing on the page sets them. */
const SITE_TEXT: StyleValue = { $token: "color.text" };
const SITE_BACKGROUND: StyleValue = {
  $token: "color.background",
};

/** What a block's text is drawn with, read down from the page. */
interface Painted {
  readonly color?: StyleValue;
  readonly background?: StyleValue;
  /** Whether the author set either colour here or on a container. */
  readonly chosen: boolean;
  /**
   * Whether an image, gradient or shadow is painted behind the text, which
   * an opaque background in front of it covers.
   */
  readonly backdrop: boolean;
  /** Whether opacity, a filter or a blend alters everything inside. */
  readonly subtree: boolean;
  /** Whether a colour comes from somewhere this check can't read. */
  readonly unknown: boolean;
  /** The block that paints the background, where a block on the page does. */
  readonly painter?: string;
}

/** A node's text colour and background at its base state and width. */
interface Colours {
  readonly color?: StyleValue;
  readonly background?: StyleValue;
}

/** The colours set in one node's styles, at its base state and width. */
function coloursIn(styles: NodeStyles | undefined): Colours {
  const values = styles?.base?.base as
    | Readonly<Record<string, StyleValue | undefined>>
    | undefined;
  return {
    ...(values?.color === undefined ? {} : { color: values.color }),
    ...(values?.backgroundColor === undefined
      ? {}
      : { background: values.backgroundColor }),
  };
}

/** The block type's own look (a Button's blue), as the site has edited it. */
function typeColours(
  type: string,
  { blocks, siteLooks }: Pick<ResolvedPage, "blocks" | "siteLooks">
): Colours {
  const site = coloursIn(siteLooks[type]);
  const base = coloursIn(blocks(type)?.baseStyles);
  const color = site.color ?? base.color;
  const background = site.background ?? base.background;
  return {
    ...(color === undefined ? {} : { color }),
    ...(background === undefined ? {} : { background }),
  };
}

/**
 * What stands over the block's colours, from every tier it is drawn with:
 * its own styles, the site's edit of its type's look and the type's own.
 */
function obscuringOf(
  node: BlockNode,
  { blocks, siteLooks }: Pick<ResolvedPage, "blocks" | "siteLooks">
): { readonly local?: string; readonly subtree?: string } {
  const tiers = [
    node.styles,
    siteLooks[node.type],
    blocks(node.type)?.baseStyles,
  ].map(contrastObscuringIn);
  const local = tiers.find(tier => tier.local !== undefined)?.local;
  const subtree = tiers.find(tier => tier.subtree !== undefined)?.subtree;
  return {
    ...(local === undefined ? {} : { local }),
    ...(subtree === undefined ? {} : { subtree }),
  };
}

/**
 * Whether the block draws any words: text it stores, words in its rich text,
 * or text bound to a field, which the entry gives. One with none has no
 * text to read, so nothing to judge.
 */
function drawsWords(node: BlockNode): boolean {
  if (Object.keys(node.bindings ?? {}).length > 0) return true;
  if (WORD_PROPS.some(prop => hasText(node.props[prop]))) return true;
  // A List's items, each its own words.
  const items = node.props.items;
  if (Array.isArray(items) && items.some(hasText)) return true;
  let words = false;
  eachRichTextNode(node, part => {
    if (hasText(part.text)) words = true;
  });
  return words;
}

/** Whether a value is text with something in it. */
function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/** The props a text block keeps its plain words in: a Heading's, a Button's. */
const WORD_PROPS: readonly string[] = ["text", "label"];

/** Whether a block's colours come from somewhere this check can't read. */
function unreadable(node: BlockNode): boolean {
  const look = node.props.look;
  if ((node.classes?.length ?? 0) > 0) return true;
  // Classes the site's own CSS styles, which this check can't read.
  if (typeof node.cssClasses === "string" && node.cssClasses.trim() !== "") {
    return true;
  }
  if (typeof look === "string" && look !== "") return true;
  return colouredInline(node);
}

/** The first colour set, nearest first. */
function nearest(
  ...colours: readonly (StyleValue | undefined)[]
): StyleValue | undefined {
  return colours.find(colour => colour !== undefined);
}

/** What the node's text is drawn with: its own, its type's, its container's. */
function paintedBy(
  node: BlockNode,
  around: Painted,
  page: Pick<ResolvedPage, "blocks" | "siteLooks">
): Painted {
  const own = coloursIn(node.styles);
  const type = typeColours(node.type, page);
  const color = nearest(own.color, type.color, around.color);
  const background = nearest(
    own.background,
    type.background,
    around.background
  );
  const obscuring = obscuringOf(node, page);
  // A background of its own covers what its container paints behind it.
  const covered = nearest(own.background, type.background) !== undefined;
  // The block that paints what lies behind: this one where it covers it.
  const painter = covered ? { painter: node.id } : painterOf(around);
  return {
    ...(color === undefined ? {} : { color }),
    ...(background === undefined ? {} : { background }),
    ...painter,
    chosen:
      around.chosen || own.color !== undefined || own.background !== undefined,
    backdrop: obscuring.local !== undefined || (!covered && around.backdrop),
    subtree: around.subtree || obscuring.subtree !== undefined,
    unknown: around.unknown || unreadable(node),
  };
}

/** The painter a container passes down, as a field to spread, or none. */
function painterOf(around: Painted): { readonly painter?: string } {
  return around.painter === undefined ? {} : { painter: around.painter };
}

/** Inline styles that change what colour a run of text is drawn in. */
const INLINE_COLOUR = /(^|;)\s*(color|background(-color)?|opacity)\s*:/i;

/**
 * Whether the block's rich text gives some of its runs a colour, background
 * or opacity of their own: its text is then not one pair, so it isn't judged
 * as one.
 */
function colouredInline(node: BlockNode): boolean {
  let coloured = false;
  eachRichTextNode(node, part => {
    if (typeof part.style === "string" && INLINE_COLOUR.test(part.style)) {
      coloured = true;
    }
  });
  return coloured;
}

/** Text this many px or more is large, as WCAG counts it (18pt). */
const LARGE_PX = 24;

/** A font size in px, where the stored value says it plainly. */
function fontSizePx(value: unknown): number | undefined {
  if (typeof value === "string") {
    const match = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(value.trim());
    if (match === null) return undefined;
    return Number(match[1]) * (match[2] === "rem" ? 16 : 1);
  }
  if (typeof value === "object" && value !== null) {
    const { value: size, unit } = value as { value?: unknown; unit?: unknown };
    if (typeof size !== "number") return undefined;
    if (unit === "px") return size;
    return unit === "rem" ? size * 16 : undefined;
  }
  return undefined;
}

/**
 * Whether the block's text is large, held to 3:1: a size of its own that
 * reaches 24px, or, with none, a Heading at level 1 or 2, which the site's
 * type sizes draw large. A size it sets that can't be read isn't large.
 */
function isLargeText(node: BlockNode): boolean {
  const values = node.styles?.base?.base as
    | Readonly<Record<string, unknown>>
    | undefined;
  if (values?.fontSize !== undefined) {
    const px = fontSizePx(values.fontSize);
    return px !== undefined && px >= LARGE_PX;
  }
  const level = node.props.level;
  return node.type === LARGE_TEXT && (level === "h1" || level === "h2");
}

/** The ratio a block's text needs. */
function threshold(node: BlockNode): number {
  return isLargeText(node) ? 3 : 4.5;
}

const WHY =
  "People with low vision, or reading in bright light, may not be able to read it.";

/** The block's finding, or none where its text reads or can't be judged. */
function contrastFinding(
  node: BlockNode,
  painted: Painted,
  tokens: SiteTokenSet | undefined
): PageCheckResult | undefined {
  if (painted.unknown) return undefined;
  if (painted.backdrop || painted.subtree) {
    return {
      nodeId: node.id,
      part: "skipped",
      what: "Contrast not checked: text over an image or gradient",
      why: "The colors behind the text can change across the picture, so no one ratio can be measured.",
      todo: "Check the text reads well over the whole picture, or give it a solid background.",
    };
  }
  if (!painted.chosen) return undefined;
  const color = painted.color ?? SITE_TEXT;
  const background = painted.background ?? SITE_BACKGROUND;
  const needs = threshold(node);
  const tooLow = tooLowWords(
    contrastOf(color, background, tokens, "light"),
    contrastOf(color, background, tokens, "dark"),
    needs,
    darkHasOwnColors(color, background, tokens)
  );
  if (tooLow === undefined) return undefined;
  return {
    nodeId: node.id,
    what: tooLow.what,
    why: WHY,
    todo: adviceWords(
      tooLow.modes.map(mode =>
        waysToRead(color, background, tokens, mode, needs)
      ),
      needs
    ),
    fix: { tab: "style", id: "color" },
  };
}

/**
 * The advice for the failing modes, first-named first. A dark-mode pair can
 * need the opposite of the light one (gray text on a pale surface, and on a
 * near-black one): one direction can't fix both, so dark mode then gets its
 * own words rather than advice that makes it worse.
 */
function adviceWords(ways: readonly Ways[], needs: number): string {
  const [first = changeWords(UNREAD_WAYS), ...rest] = ways.map(changeWords);
  const darkOwn = rest.find(words => words !== first);
  const inDark = darkOwn === undefined ? "" : ` In dark mode, use ${darkOwn}.`;
  return `Use ${first}, for at least ${String(needs)}:1.${inDark}`;
}

/**
 * What to change, in words: the text color's way, solid where see-through
 * text is what holds it back, and the background's way where one can reach
 * the ratio.
 */
function changeWords(way: Ways): string {
  const text = `a ${way.text}${way.solid ? ", solid" : ""} text color`;
  return way.background === undefined
    ? text
    : `${text}, or a ${way.background} background`;
}

/** Which way a color should move for the pair to read. */
type Way = "lighter" | "darker";

/** Which way the text and the background should each go. */
interface Ways {
  readonly text: Way;
  /** Whether the text color is see-through, so it should be made solid. */
  readonly solid: boolean;
  /** None where no background can reach the ratio under this text. */
  readonly background: Way | undefined;
}

/** The words a light page needs, for colors this can't read. */
const UNREAD_WAYS: Ways = {
  text: "darker",
  solid: false,
  background: "lighter",
};

/** The two ends a color can move toward. */
const WHITE: StyleValue = "#ffffff";
const BLACK: StyleValue = "#000000";

/** A stored color as channels, in one mode, where this package can read it. */
function channelsOf(
  value: StyleValue,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): Rgb | undefined {
  const hex = colourHexOf(value, tokens, mode);
  return hex === undefined ? undefined : parseColor(hex);
}

/**
 * Which way the text, and which way the background, should go for a failing
 * pair to read, from the colors of the mode that failed.
 *
 * Each goes toward whichever end, white or black, reads better against the
 * other, so the way named is one that can reach the ratio. The text: lighter
 * on a dark section, where no darker text can read, and darker on a light
 * one. The background: lighter under dark text, darker under light or
 * mid-gray text, which reads better on black than on white (a white
 * background can't go lighter, so it is never told to).
 *
 * Every ratio here comes from `contrastOf`, the reading the failing verdict
 * came from, so the advice can't drift from the figure it explains.
 *
 * A see-through text color is measured as drawn over each end, and is asked
 * to be solid: half-black text on white can't go darker as it is. Under such
 * text even the better end may fall short (no background lifts half-black
 * text to 4.5:1), and then no background way is named. Solid text always has
 * one end that reaches 4.5:1, so it always gets one.
 */
function waysToRead(
  color: StyleValue,
  background: StyleValue,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode,
  needs: number
): Ways {
  const ratio = (fore: StyleValue, back: StyleValue): number | undefined =>
    contrastOf(fore, back, tokens, mode)?.ratio;
  const lightText = ratio(WHITE, background);
  const darkText = ratio(BLACK, background);
  const onWhite = ratio(color, WHITE);
  const onBlack = ratio(color, BLACK);
  const ink = channelsOf(color, tokens, mode);
  // Both colors were read to measure the failing ratio, so this never
  // answers here.
  if (
    lightText === undefined ||
    darkText === undefined ||
    onWhite === undefined ||
    onBlack === undefined ||
    ink === undefined
  ) {
    return UNREAD_WAYS;
  }
  const text: Way = lightText > darkText ? "lighter" : "darker";
  const reachable = Math.max(onWhite, onBlack) >= needs;
  return {
    text,
    solid: ink.a < 1,
    background: reachable
      ? onWhite > onBlack
        ? "lighter"
        : "darker"
      : undefined,
  };
}

/**
 * Whether dark mode draws the pair in colors of its own. Asked of the colors,
 * not the ratio: a site whose dark values swap the text and the background
 * has the same ratio in both modes and needs the opposite fix.
 */
function darkHasOwnColors(
  color: StyleValue,
  background: StyleValue,
  tokens: SiteTokenSet | undefined
): boolean {
  return (
    colourHexOf(color, tokens, "dark") !==
      colourHexOf(color, tokens, "light") ||
    colourHexOf(background, tokens, "dark") !==
      colourHexOf(background, tokens, "light")
  );
}

/**
 * What a failing pair says, in light mode and in dark, and the modes that
 * fail, in the order the item names them, or nothing where it reads. Each
 * mode is its own answer where it can be measured, so a pair only dark mode
 * resolves is still judged there; dark mode is reported only where its
 * colors differ from light's (`darkOwn`).
 */
function tooLowWords(
  light: ContrastResult | undefined,
  dark: ContrastResult | undefined,
  needs: number,
  darkOwn: boolean
): { readonly what: string; readonly modes: readonly TokenMode[] } | undefined {
  const darkFails = darkOwn && dark !== undefined && dark.ratio < needs;
  if (light !== undefined && light.ratio < needs) {
    const inDark = darkFails
      ? ` (${contrastRatioText(dark)} in dark mode)`
      : "";
    return {
      what: `Text contrast is too low: ${contrastRatioText(light)}${inDark}`,
      modes: darkFails ? ["light", "dark"] : ["light"],
    };
  }
  return darkFails
    ? {
        what: `Text contrast is too low in dark mode: ${contrastRatioText(dark)}`,
        modes: ["dark"],
      }
    : undefined;
}

/** A stored entry read as a block, or none where it can't be. */
function asBlock(entry: unknown): BlockNode | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const block = entry as BlockNode;
  return typeof block.type === "string" && typeof block.props === "object"
    ? block
    : undefined;
}

/** A block's children in drawing order, across its slots. */
function childrenOf(block: BlockNode): unknown[] {
  return Object.values(block.slots ?? {}).flatMap(slot =>
    Array.isArray(slot) ? slot : []
  );
}

/** What this check reads of a page: its blocks, their kinds, the site. */
export type ContrastPage = Pick<
  ResolvedPage,
  "drawn" | "blocks" | "siteLooks" | "tokens"
>;

/**
 * The block's finding, where it is a text block that draws words, or, asked
 * `wordless`, one that will: a block that has just landed empty is judged by
 * the colors its words will be drawn in.
 */
function judged(
  block: BlockNode,
  painted: Painted,
  page: ContrastPage,
  wordless = false
): PageCheckResult | undefined {
  if (!TEXT_BLOCKS.has(block.type)) return undefined;
  if (!wordless && !drawsWords(block)) return undefined;
  return contrastFinding(block, painted, page.tokens);
}

/** Every block on the page, in drawing order, with what it is drawn with. */
function* paintedBlocks(
  page: ContrastPage
): Generator<{ readonly block: BlockNode; readonly painted: Painted }> {
  const start: Painted = {
    chosen: false,
    backdrop: false,
    subtree: false,
    unknown: false,
  };
  const stack: { node: unknown; around: Painted }[] = [...page.drawn]
    .reverse()
    .map(node => ({ node, around: start }));
  const seen = new Set<unknown>();
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const block = seen.has(next.node) ? undefined : asBlock(next.node);
    if (block === undefined) continue;
    seen.add(block);
    const painted = paintedBy(block, next.around, page);
    yield { block, painted };
    const children = childrenOf(block);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], around: painted });
    }
  }
}

/** Every text block whose contrast is too low, or which couldn't be judged. */
function contrastFindings(page: ResolvedPage): PageCheckResult[] {
  const found: PageCheckResult[] = [];
  for (const { block, painted } of paintedBlocks(page)) {
    const finding = judged(block, painted, page);
    if (finding !== undefined) found.push(finding);
  }
  return found;
}

/**
 * One block as this check judges it, by the same walk and rule, so an
 * editor's warning beside the block and Page checks can't disagree: the
 * finding Page checks gives it (none where it reads or isn't judged), and
 * the block that paints the background behind it, where one on the page
 * does. `wordless` judges a block that has just landed empty by the colors
 * its words will have; Page checks never asks it. Nothing for a block that
 * isn't on the page.
 * @experimental
 */
export function contrastAt(
  page: ContrastPage,
  nodeId: string,
  options: { readonly wordless?: boolean } = {}
):
  | {
      readonly finding?: PageCheckResult;
      readonly painter?: string;
      readonly background?: StyleValue;
      /**
       * Whether the rule could read the block's colors at all: false under
       * a class or look the site styles, where no finding means "not
       * known", not "reads".
       */
      readonly judged: boolean;
    }
  | undefined {
  for (const { block, painted } of paintedBlocks(page)) {
    if (block.id !== nodeId) continue;
    const finding = judged(block, painted, page, options.wordless === true);
    return {
      ...(finding === undefined ? {} : { finding }),
      ...(painted.painter === undefined ? {} : { painter: painted.painter }),
      // The background the block was judged on, wherever it was set: its
      // own, its type's, a container's or the site's.
      background: painted.background ?? SITE_BACKGROUND,
      judged: !painted.unknown,
    };
  }
  return undefined;
}

/** Text that is hard to read against its background, in light and dark. */
export const CONTRAST_CHECK: PageCheck = {
  id: "contrast",
  group: "accessibility",
  run: contrastFindings,
};
