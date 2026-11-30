/**
 * Shortcuts over a block's Style values: a Section's Full screen, a Button's
 * size and its full width. Each writes the ordinary Style value at the device and
 * state being edited, and reads back from what is stored there, so a value
 * set any other way shows as none of its choices rather than as a wrong one.
 *
 * @module block-shortcuts
 */
import {
  compileStyleValues,
  DEFAULT_TOKEN_PREFIX,
  getBlock,
  getStyleProperty,
  isStyleLeaf,
  isTokenRef,
  scaledTokenText,
  tokenCustomProperty,
  type BlockNode,
  type BreakpointId,
  type StyleState,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import { chainedStyleOp } from "../canvas/columns-layout";
import type { BuilderOp } from "../op-vocabulary";

import type { StyleProvenance } from "./style-provenance";
import { readStyleValue } from "./style-values";

/** The core blocks these shortcuts belong to. */
export const SECTION_BLOCK = "core/section";
export const BUTTON_BLOCK = "core/button";
export const SPACER_BLOCK = "core/spacer";
export const ICON_BLOCK = "core/icon";

/** Where a shortcut writes: the state and the device being edited. */
export interface ShortcutAt {
  readonly state: StyleState;
  readonly breakpoint: BreakpointId;
  /**
   * The prefix the site's tokens are written under, which a value reaching
   * from elsewhere names its tokens with; the default prefix when omitted.
   */
  readonly tokenPrefix?: string;
}

/** The value Medium writes for the text size over one reaching from elsewhere. */
const OWN_TEXT = "inherit";

/**
 * What reaches the edited address from elsewhere (a wider device, a shared
 * style, another state) for a CSS property, as the cascade writes it, beneath
 * any value set here; none where nothing does.
 */
export type Reaching = (cssProperty: string) => string | undefined;

const NOTHING_REACHES: Reaching = () => undefined;

/** One CSS property's answer from the panel's trace: the winner, and beneath. */
export interface ReachingAnswer {
  readonly provenance: StyleProvenance;
  readonly beneath: StyleProvenance;
}

/**
 * What reaches the edited address from elsewhere, read from the trace: the
 * winner when it comes from elsewhere, and, when the winner is set here, the
 * value beneath it, which is what clearing it would leave in force. So Medium
 * over a local Small with a Large beneath writes the button's own size rather
 * than clearing back to Large.
 */
export function reachingBeneath(
  answerOf: (cssProperty: string) => ReachingAnswer | undefined
): Reaching {
  return cssProperty => {
    const answer = answerOf(cssProperty);
    if (answer === undefined) return undefined;
    const under =
      answer.provenance.kind === "authored"
        ? answer.beneath
        : answer.provenance;
    return under.kind === "inherited" ? under.entry.value : undefined;
  };
}

/** A value stored at the edited address, for one top-level property. */
function storedAt(
  node: BlockNode,
  at: ShortcutAt,
  property: string
): StyleValue | undefined {
  return readStyleValue(node.styles, { ...at, property, path: [] });
}

/** One write, or with `null` a clear, of a property at the edited address. */
function written(
  node: BlockNode,
  at: ShortcutAt,
  steps: readonly (readonly [string, StyleValue | null])[]
): BuilderOp | null {
  return chainedStyleOp(
    node,
    steps.map(([property, value]) => ({
      address: { ...at, property, path: [] },
      value,
    }))
  );
}

// --- what a shortcut holds, while it reads none of its choices

/** One CSS declaration a shortcut's values hold. */
export interface HeldDeclaration {
  readonly property: string;
  readonly value: string;
}

/** The CSS properties a catalog property compiles to, each once. */
function cssPropertiesOf(property: string): readonly string[] {
  const shape = getStyleProperty(property)?.shape;
  if (shape === undefined) return [];
  if (isStyleLeaf(shape)) return [shape.cssProperty];
  if (shape.kind === "logicalSides") {
    return Object.values(shape.sides).map(leaf => leaf.cssProperty);
  }
  return [];
}

/**
 * What a shortcut's own values hold at the edited address, as the page's
 * CSS: each property's value set here, compiled as the page writes it, or
 * else the one reaching from elsewhere. Said in the shortcut's tooltip while
 * it reads "Custom", so the author sees what is in force without opening
 * the rows beneath. A side holding nothing either way is left out.
 *
 * @param node - the block
 * @param at - the edited state and device, and the site's token prefix
 * @param properties - the catalog properties the shortcut writes
 * @param reaching - what reaches from elsewhere, by CSS property
 * @returns the declarations, in the catalog's order
 */
export function shortcutHolds(
  node: BlockNode,
  at: ShortcutAt,
  properties: readonly string[],
  reaching: Reaching = NOTHING_REACHES
): readonly HeldDeclaration[] {
  const prefix = at.tokenPrefix ?? DEFAULT_TOKEN_PREFIX;
  return properties.flatMap(property => {
    const stored = storedAt(node, at, property);
    const compiled = new Map(
      stored === undefined
        ? []
        : compileStyleValues(
            { [property]: stored },
            "",
            prefix
          ).declarations.map(each => [each.property, each.value] as const)
    );
    return cssPropertiesOf(property).flatMap(cssProperty => {
      const value = compiled.get(cssProperty) ?? reaching(cssProperty);
      return value === undefined ? [] : [{ property: cssProperty, value }];
    });
  });
}

// --- a Section's Full screen

/** At least the screen's height: `svh`, so a phone's toolbar hides none of it. */
/** What Full screen writes as a Section's min height. */
export const FULL_SCREEN = "100svh";

/**
 * Whether the Section's min height shown here is Full screen: its own at the
 * edited address, else the one reaching it from elsewhere.
 */
export function fullScreenOf(
  node: BlockNode,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): boolean {
  return (
    (storedAt(node, at, "minHeight") ?? reaching("min-height")) === FULL_SCREEN
  );
}

/**
 * Full screen on writes its min height here. Off takes it away: the min
 * height set here is cleared, so whatever lies beneath shows again (none on
 * a plain Section, a Hero's own on a Hero), unless Full screen itself lies
 * beneath (a wider device's, a style's), where a clear would leave it in
 * force, and `auto` is written over it.
 */
export function planFullScreen(
  node: BlockNode,
  on: boolean,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): BuilderOp | null {
  if (on) return written(node, at, [["minHeight", FULL_SCREEN]]);
  const over = reaching("min-height") === FULL_SCREEN ? "auto" : null;
  return written(node, at, [["minHeight", over]]);
}

// --- a Spacer's height

/**
 * A Spacer's height set to one of the site's spacing variables, at the edited
 * state and device, so the space follows the site's scale as it changes.
 */
export function planSpacerHeight(
  node: BlockNode,
  identity: string,
  at: ShortcutAt
): BuilderOp | null {
  return written(node, at, [["height", { $token: identity }]]);
}

// --- a Button's size

export type SizeChoice = "small" | "medium" | "large";

/**
 * How Small and Large differ from the button's own: its padding tokens
 * scaled, so the sizes follow the site's design and keep their order, and
 * its text in em, relative to what it inherits.
 */
export const SIZES = {
  small: { times: 0.75, text: "0.875em" },
  large: { times: 1.25, text: "1.125em" },
} as const;

/** The block's own padding, side by side, as its definition sets it. */
function basePadding(node: BlockNode): Record<string, unknown> | undefined {
  const base = (
    getBlock(node.type)?.baseStyles as
      | { base?: { base?: Record<string, unknown> } }
      | undefined
  )?.base?.base?.padding;
  return typeof base === "object" && base !== null && !Array.isArray(base)
    ? (base as Record<string, unknown>)
    : undefined;
}

/**
 * The block's padding with every side's token scaled, or `undefined` where a
 * side is not a token: a literal has no design to follow.
 */
function scaledPadding(
  node: BlockNode,
  times: number
): Record<string, StyleValue> | undefined {
  const base = basePadding(node);
  if (base === undefined) return undefined;
  const sides: Record<string, StyleValue> = {};
  for (const [side, value] of Object.entries(base)) {
    if (!isTokenRef(value)) return undefined;
    // Unscaled, the token alone: what the button's own padding is.
    sides[side] =
      times === 1 ? { $token: value.$token } : { $token: value.$token, times };
  }
  return sides;
}

/** Whether two paddings say the same, side by side, whatever their order. */
function samePadding(
  stored: StyleValue | undefined,
  expected: Record<string, StyleValue>
): boolean {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored))
    return false;
  const sides = stored as Record<string, StyleValue>;
  const keys = Object.keys(expected);
  return (
    Object.keys(sides).length === keys.length &&
    keys.every(side => sameScaledToken(sides[side], expected[side]))
  );
}

/**
 * Whether two token references name the same token at the same scale, read
 * field by field: a reference's keys may arrive in any order.
 */
function sameScaledToken(
  stored: StyleValue | undefined,
  expected: StyleValue | undefined
): boolean {
  return (
    isTokenRef(stored) &&
    isTokenRef(expected) &&
    stored.$token === expected.$token &&
    stored.times === expected.times
  );
}

/** Whether the button can be sized: its padding is its design's tokens. */
export function sizesOffered(node: BlockNode): boolean {
  return scaledPadding(node, 1) !== undefined;
}

/**
 * Medium while neither its padding nor its text size is set here, Small or
 * Large where both are what that size writes, else none of the three.
 */
export function sizeOf(
  node: BlockNode,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): SizeChoice | undefined {
  const padding = storedAt(node, at, "padding");
  const text = storedAt(node, at, "fontSize");
  if (padding === undefined && text === undefined) {
    return reachingSize(node, reaching, at.tokenPrefix ?? DEFAULT_TOKEN_PREFIX);
  }
  // What Medium writes over a size reaching from elsewhere: the button's own
  // padding tokens and its inherited text size.
  const own = scaledPadding(node, 1);
  if (own !== undefined && samePadding(padding, own) && text === OWN_TEXT) {
    return "medium";
  }
  for (const size of ["small", "large"] as const) {
    const scaled = scaledPadding(node, SIZES[size].times);
    if (
      scaled !== undefined &&
      samePadding(padding, scaled) &&
      text === SIZES[size].text
    ) {
      return size;
    }
  }
  return undefined;
}

/**
 * Each padding side's CSS property, as the catalog compiles the side: what
 * the cascade reports reaching, side by side.
 */
const PADDING_SIDES: ReadonlyMap<string, string> = (() => {
  const shape = getStyleProperty("padding")?.shape;
  if (
    shape === undefined ||
    isStyleLeaf(shape) ||
    shape.kind !== "logicalSides"
  ) {
    return new Map();
  }
  return new Map(
    Object.entries(shape.sides).map(
      ([side, leaf]) => [side, leaf.cssProperty] as const
    )
  );
})();

/** Whether a side's padding, or the text size, reaches from elsewhere. */
function sizeReaches(reaching: Reaching): boolean {
  return (
    reaching("font-size") !== undefined ||
    [...PADDING_SIDES.values()].some(
      cssProperty => reaching(cssProperty) !== undefined
    )
  );
}

/**
 * Whether a side's reaching text is its own token scaled by `times`, spelled
 * exactly as the compiler writes it under the site's prefix: a token whose name
 * merely ends the same way (`brand.button.padding-y`) is another token.
 */
function reachesScaled(
  text: string | undefined,
  token: string,
  times: number,
  prefix: string
): boolean {
  return (
    text ===
    scaledTokenText(`var(${tokenCustomProperty(token, prefix)})`, times)
  );
}

/**
 * The size a value reaching from elsewhere draws, as the cascade writes it:
 * Medium where neither the text size nor any padding side reaches, Small or
 * Large where the text size and all four sides are what that size writes,
 * each side its own token at the size's factor, and anything else none.
 */
function reachingSize(
  node: BlockNode,
  reaching: Reaching,
  prefix: string
): SizeChoice | undefined {
  if (!sizeReaches(reaching)) return "medium";
  const own = scaledPadding(node, 1);
  if (own === undefined) return undefined;
  for (const size of ["small", "large"] as const) {
    const { times, text } = SIZES[size];
    if (
      reaching("font-size") === text &&
      [...PADDING_SIDES].every(([side, cssProperty]) => {
        const token = own[side];
        return (
          isTokenRef(token) &&
          reachesScaled(reaching(cssProperty), token.$token, times, prefix)
        );
      })
    ) {
      return size;
    }
  }
  return undefined;
}

/**
 * Small or Large writes its padding and text size here. Medium clears both,
 * or, where a size reaches from elsewhere, writes the button's own padding
 * and text size over it, since a clear would leave that one in force.
 */
export function planSize(
  node: BlockNode,
  size: SizeChoice,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): BuilderOp | null {
  if (size === "medium") {
    const over = sizeReaches(reaching);
    return written(node, at, [
      ["padding", over ? (scaledPadding(node, 1) ?? null) : null],
      ["fontSize", over ? OWN_TEXT : null],
    ]);
  }
  const padding = scaledPadding(node, SIZES[size].times);
  if (padding === undefined) return null;
  return written(node, at, [
    ["padding", padding],
    ["fontSize", SIZES[size].text],
  ]);
}

// --- an Icon's size

/**
 * What Small and Large set an Icon's font size to, since the glyph is drawn
 * at the font size: a step below and above its own 1.5rem, in rem so an icon
 * keeps its size wherever it is placed.
 */
export const ICON_SIZES = {
  small: "1rem",
  large: "2rem",
} as const;

/** The font size the block's definition draws it at, when it sets one. */
function baseFontSize(node: BlockNode): string | undefined {
  const size = (
    getBlock(node.type)?.baseStyles as
      | { base?: { base?: Record<string, unknown> } }
      | undefined
  )?.base?.base?.fontSize;
  return typeof size === "string" ? size : undefined;
}

/**
 * Medium while no font size is set here or reaches, or the icon's own is
 * what shows; Small or Large where its size is shown; else none of the three.
 */
export function iconSizeOf(
  node: BlockNode,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): SizeChoice | undefined {
  const shown = storedAt(node, at, "fontSize") ?? reaching("font-size");
  if (shown === undefined || shown === baseFontSize(node)) return "medium";
  if (shown === ICON_SIZES.small) return "small";
  if (shown === ICON_SIZES.large) return "large";
  return undefined;
}

/**
 * Small or Large writes its font size here. Medium clears it, or, where a
 * size reaches from elsewhere, writes the icon's own over it, since a clear
 * would leave that one in force.
 */
export function planIconSize(
  node: BlockNode,
  size: SizeChoice,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): BuilderOp | null {
  if (size !== "medium") {
    return written(node, at, [["fontSize", ICON_SIZES[size]]]);
  }
  const over =
    reaching("font-size") === undefined ? null : (baseFontSize(node) ?? null);
  return written(node, at, [["fontSize", over]]);
}

// --- a Button's full width

/** Whether the button is as wide as its container here, set or reaching. */
export function fullWidthOf(
  node: BlockNode,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): boolean {
  return (storedAt(node, at, "width") ?? reaching("width")) === "100%";
}

/**
 * On writes a width of 100% here. Off clears it, or, where a width reaches
 * from elsewhere, writes `auto` over it.
 */
export function planFullWidth(
  node: BlockNode,
  on: boolean,
  at: ShortcutAt,
  reaching: Reaching = NOTHING_REACHES
): BuilderOp | null {
  if (on) return written(node, at, [["width", "100%"]]);
  const over = reaching("width") === undefined ? null : "auto";
  return written(node, at, [["width", over]]);
}
