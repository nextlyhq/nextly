/**
 * The parts of a text style as Design's Text → "Text styles" editor reads
 * and writes them: its size for each device (Desktop, then the site's own
 * devices) and the size a device with none of its own follows, its case
 * as its buttons draw and name it, and its letter spacing with a unit
 * (`em` unless another is typed).
 *
 * Pure, so the rules are testable without a DOM.
 *
 * @module text-style-parts
 */
import {
  authoredBreakpoints,
  BASE_BREAKPOINT,
  breakpointContexts,
  type BreakpointId,
  type BreakpointSet,
  type NodeStyles,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import { TEXT_STYLE_EDITOR_WORDS } from "../../glossary/editor-words";
import { deviceOptions } from "../../shell/breakpoint-switcher";
import { BASE_DEVICE_LABEL } from "../../styles/breakpoints";

/** One device a text style's size is set for. */
export interface TextStyleDevice {
  readonly id: BreakpointId;
  /** "Desktop", "Tablet", "Mobile": the site's own words for it. */
  readonly label: string;
  /** The width the canvas lays the device out at, which its sample is drawn at. */
  readonly preview: number | undefined;
}

/**
 * The devices a size is set for, as the top bar offers them: Desktop, then
 * each device the site defines, widest first.
 */
export function textStyleDevices(
  breakpoints: BreakpointSet | undefined
): TextStyleDevice[] {
  return deviceOptions(breakpoints).map(option => ({
    id: option.id,
    label: option.label,
    preview: option.preview,
  }));
}

/**
 * One width tier the page's styles are written for, as the site's sheet
 * emits it: every viewport tier, in the order its rules cascade, those the
 * device switch doesn't offer included (a tier sharing its width with a
 * later one is drawn too, under the later one's rules).
 */
export interface TextStyleTier {
  readonly id: BreakpointId;
  /** The site's name for it: "Tablet", or its id where it gives none. */
  readonly label: string;
  /** The widest screen it applies to; `undefined` for Desktop, every width. */
  readonly maxWidth: number | undefined;
}

/** The site's viewport tiers, Desktop first, in the order they cascade. */
export function textStyleTiers(
  breakpoints: BreakpointSet | undefined
): TextStyleTier[] {
  const set = breakpoints ?? { viewport: [], container: [] };
  const authored = authoredBreakpoints(set).viewport;
  return breakpointContexts(set)
    .filter(
      context => context.id === BASE_BREAKPOINT || context.axis === "viewport"
    )
    .map(context => ({
      id: context.id,
      label:
        context.id === BASE_BREAKPOINT
          ? BASE_DEVICE_LABEL
          : (authored.find(
              def => def.id === context.id && def.maxWidth === context.maxWidth
            )?.label ?? context.id),
      maxWidth: context.id === BASE_BREAKPOINT ? undefined : context.maxWidth,
    }));
}

/** The size a device with none of its own draws, and the tier it is from. */
export interface FollowedSize {
  readonly from: TextStyleTier;
  /** That tier's size, or `undefined` where Desktop sets none either. */
  readonly value: StyleValue | undefined;
}

/**
 * The size a device with no size of its own draws: the size of the last
 * tier, in the order the page's rules cascade, that reaches the device's
 * width and sets one (a phone gets the tablet's size where the tablet has
 * one, and a tier the switcher doesn't offer counts as the page counts
 * it), else Desktop's. `undefined` for Desktop, and for a device holding a
 * size of its own.
 */
export function followedSize(
  styles: NodeStyles,
  tiers: readonly TextStyleTier[],
  id: BreakpointId
): FollowedSize | undefined {
  const own = tiers.find(tier => tier.id === id);
  if (
    own === undefined ||
    own.maxWidth === undefined ||
    partAt(styles, id, "fontSize") !== undefined
  ) {
    return undefined;
  }
  const bound = own.maxWidth;
  const reaching = tiers.filter(
    tier =>
      tier.id !== id && (tier.maxWidth === undefined || tier.maxWidth >= bound)
  );
  for (let at = reaching.length - 1; at >= 0; at--) {
    const tier = reaching[at];
    const value =
      tier === undefined ? undefined : partAt(styles, tier.id, "fontSize");
    if (tier !== undefined && value !== undefined) return { from: tier, value };
  }
  const desktop = tiers.find(tier => tier.maxWidth === undefined);
  return desktop === undefined
    ? undefined
    : { from: desktop, value: partAt(styles, desktop.id, "fontSize") };
}

/** A part's value at one device in the normal state, or `undefined`. */
export function partAt(
  styles: NodeStyles,
  breakpoint: BreakpointId,
  property: string
): StyleValue | undefined {
  const values: unknown = styles.base?.[breakpoint];
  if (typeof values !== "object" || values === null) return undefined;
  return Object.hasOwn(values, property)
    ? (values as Record<string, StyleValue>)[property]
    : undefined;
}

/**
 * The text style's cases: what each stores, the letters its button draws,
 * and what it is called on hover and to assistive technology.
 */
export const TEXT_STYLE_CASES: ReadonlyArray<
  readonly [stored: string, drawn: string, name: string]
> = [
  ["none", "Aa", TEXT_STYLE_EDITOR_WORDS.asTyped],
  ["uppercase", "AA", TEXT_STYLE_EDITOR_WORDS.uppercase],
  ["lowercase", "aa", TEXT_STYLE_EDITOR_WORDS.lowercase],
  ["capitalize", "Aa Bb", TEXT_STYLE_EDITOR_WORDS.capitalize],
];

/** The units a letter spacing is offered in, its default first. */
export const LETTER_SPACING_UNITS: readonly string[] = ["em", "px"];

/** A number as typed, with an optional sign and unit. */
const SPACING_RE = /^([+-]?)(\d*\.?\d+)\s*(em|px|rem)?$/i;

/**
 * The letter spacing a typed amount writes: a bare number takes `unit`, a
 * number typed with a unit keeps it; `null` clears it, and `undefined` is
 * not a spacing at all.
 */
export function letterSpacingValue(
  typed: string,
  unit: string
): string | null | undefined {
  const text = typed.trim();
  if (text === "") return null;
  const match = SPACING_RE.exec(text);
  if (match === null) return undefined;
  const [, sign = "", amount = "", typedUnit] = match;
  return `${sign === "-" ? "-" : ""}${amount}${(typedUnit ?? unit).toLowerCase()}`;
}

/** A stored letter spacing as its number and unit, `em` when it holds none. */
export function letterSpacingParts(value: StyleValue | undefined): {
  amount: string;
  unit: string;
} {
  if (typeof value !== "string" && typeof value !== "number") {
    return { amount: "", unit: LETTER_SPACING_UNITS[0] ?? "em" };
  }
  const match = SPACING_RE.exec(String(value).trim());
  if (match === null) return { amount: String(value), unit: "em" };
  const [, sign = "", amount = "", unit = "em"] = match;
  return {
    amount: `${sign === "-" ? "-" : ""}${amount}`,
    unit: unit.toLowerCase(),
  };
}

/** The address a part is written at: the normal state, at one device. */
export function partAddress(
  breakpoint: BreakpointId,
  property: string
): { state: "base"; breakpoint: BreakpointId; property: string; path: [] } {
  return { state: "base", breakpoint, property, path: [] };
}

/** The widest device, where every part but the size is set. */
export const TEXT_STYLE_BASE: BreakpointId = BASE_BREAKPOINT;
