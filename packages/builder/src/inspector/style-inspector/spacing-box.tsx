/**
 * Padding and Margin as the Style tab's Spacing draws them: which properties
 * are drawn as rows, how their four sides pair into the rows, and what each
 * row reads. The rows themselves are drawn in `spacing-box-fields.tsx`, and
 * each row's picker in `spacing-side.tsx`.
 *
 * Linked, a property is two rows, "Top & bottom" and "Sides", each writing
 * its pair of sides as one; split, it is four, Top, Right, Bottom and Left.
 * Linking again keeps the top and left values. Drawing only: the sides are
 * stored as they always were, one value each, so a page draws the same
 * whichever way the panel shows them.
 *
 * @module spacing-box
 */

import {
  isTokenRef,
  sameStyleValue,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import { logicalSideFor } from "../../canvas/spacing-drag";
import { SPACING_ROW_WORDS } from "../../glossary/editor-words";
import type { SideOrientation } from "../../styles/side-orientation";
import type { StyleControl } from "../../styles/style-controls";
import { logicalSideGroup, type LogicalSide } from "../../styles/style-sides";

import type { InspectedStyleProperty } from "./style-inspector";

/** Margin and padding drawn as rows, and what the section shows besides. */
interface SpacingRings {
  readonly margin: InspectedStyleProperty | undefined;
  readonly padding: InspectedStyleProperty;
  readonly rest: readonly InspectedStyleProperty[];
}

/**
 * Whether the spacing section draws its rows, and from which properties.
 *
 * Drawn when padding is shown, offered, and set side by side; margin joins
 * under the same conditions. Anything else the section shows is drawn as
 * before, beneath the rows. A property the block no longer offers keeps its
 * own fields, which can only clear what it holds.
 */
export function spacingRings(
  shown: readonly InspectedStyleProperty[]
): SpacingRings | undefined {
  const rows = (key: string) =>
    shown.find(
      property =>
        property.property === key &&
        property.offered &&
        logicalSideGroup(property.controls) !== undefined
    );
  const padding = rows("padding");
  if (padding === undefined) return undefined;
  const margin = rows("margin");
  return {
    margin,
    padding,
    rest: shown.filter(property => property !== padding && property !== margin),
  };
}

/**
 * The axes rows are named by while the canvas has not said which way the
 * element runs: a page of horizontal lines read left to right, as most are.
 */
const READ_LEFT_TO_RIGHT: SideOrientation = {
  writingMode: "horizontal-tb",
  direction: "ltr",
};

/** One row: its name, and the sides it sets as one. */
export interface SpacingRow {
  /** A key that stays the same while the row is drawn. */
  readonly key: string;
  readonly label: string;
  readonly controls: readonly StyleControl[];
}

/** A length as a row says it: "24 px", "1.5 rem", "10%". */
export function lengthWords(text: string): string {
  const match = /^(-?[\d.]+)([a-z]+)$/i.exec(text.trim());
  return match === null ? text.trim() : `${match[1]} ${match[2]}`;
}

/** The side a control sets. */
export function sideOfControl(control: StyleControl): LogicalSide {
  return control.path[0] as LogicalSide;
}

/** Going round the box as an author names the edges. */
const ROUND = ["top", "right", "bottom", "left"] as const;

/** Words for a side on its own row: "Top", or its logical name. */
const SIDE_WORDS = {
  top: SPACING_ROW_WORDS.top,
  right: SPACING_ROW_WORDS.right,
  bottom: SPACING_ROW_WORDS.bottom,
  left: SPACING_ROW_WORDS.left,
} as const;

/**
 * A property's rows: linked, the block sides then the inline sides, named
 * by the edges they are on ("Top & bottom", "Sides"); split, each side on
 * its own row, Top, Right, Bottom, Left.
 *
 * @param controls - the property's four sides
 * @param orientation - the edited element's axes, or none while unknown
 * @param linked - whether the sides are drawn as linked pairs
 */
export function spacingRows(
  controls: readonly StyleControl[],
  orientation: SideOrientation | undefined,
  linked: boolean
): readonly SpacingRow[] {
  const axes = orientation ?? READ_LEFT_TO_RIGHT;
  const sides = logicalSideGroup(controls) ?? controls;
  if (!linked) {
    const edge = (control: StyleControl) =>
      edgeOf(sideOfControl(control), axes);
    const round = [...sides].sort(
      (a, b) => ROUND.indexOf(edge(a)) - ROUND.indexOf(edge(b))
    );
    return round.map(control => ({
      key: control.path.join("."),
      label: SIDE_WORDS[edge(control)],
      controls: [control],
    }));
  }
  // Each pair start first, as the sides are read: top then bottom.
  const onAxis = (axis: "block" | "inline") =>
    sides
      .filter(control => sideOfControl(control).startsWith(axis))
      .sort(
        (a, b) =>
          Number(sideOfControl(a).endsWith("End")) -
          Number(sideOfControl(b).endsWith("End"))
      );
  // The block sides are top and bottom where lines run across, and the
  // sides where they run down; "Top & bottom" is listed first either way.
  const across = ["top", "bottom"].includes(edgeOf("blockStart", axes));
  const pairs = [
    { key: "block", controls: onAxis("block"), upright: across },
    { key: "inline", controls: onAxis("inline"), upright: !across },
  ].sort((a, b) => Number(b.upright) - Number(a.upright));
  return pairs.map(pair => ({
    key: pair.key,
    label: pair.upright
      ? SPACING_ROW_WORDS.topAndBottom
      : SPACING_ROW_WORDS.sides,
    controls: pair.controls,
  }));
}

/**
 * The physical edge a logical side lands on, read from the canvas's own
 * mapping of an edge to its side (`logicalSideFor`), so the rows and the
 * canvas's handles name each edge the same way in every writing mode.
 */
function edgeOf(
  side: LogicalSide,
  axes: SideOrientation
): (typeof ROUND)[number] {
  return ROUND.find(edge => logicalSideFor(edge, axes) === side) ?? "top";
}

/**
 * The side of each pair whose value linking keeps, the top and the left as
 * the element's axes place them, with the side across from it.
 */
export function linkingKeeps(
  controls: readonly StyleControl[],
  orientation: SideOrientation | undefined
): readonly { readonly keep: LogicalSide; readonly across: LogicalSide }[] {
  const axes = orientation ?? READ_LEFT_TO_RIGHT;
  const kept = (start: LogicalSide, end: LogicalSide) => {
    const edge = edgeOf(end, axes);
    return edge === "top" || edge === "left"
      ? { keep: end, across: start }
      : { keep: start, across: end };
  };
  const has = (side: LogicalSide) =>
    controls.some(control => sideOfControl(control) === side);
  return [
    kept("blockStart", "blockEnd"),
    kept("inlineStart", "inlineEnd"),
  ].filter(pair => has(pair.keep) && has(pair.across));
}

/** What a side shows: a value set where it is edited, or the one in force. */
export interface SideShown {
  /** Set where it is edited, so it is marked and can be reset. */
  readonly own: boolean;
  readonly value: StyleValue | undefined;
  /** Where a value in force comes from, in a few words; none for one set here. */
  readonly source: string | undefined;
  /** The same in full, as a tooltip says it, where the cascade names it. */
  readonly full?: string | undefined;
}

/** What a row shows: one value, or "Mixed" where its sides differ. */
export type RowShown =
  | ({ readonly kind: "one" } & SideShown)
  | { readonly kind: "mixed"; readonly own: boolean };

/** Whether two values a side shows are the same value. */
function sameShown(
  a: StyleValue | undefined,
  b: StyleValue | undefined,
  normalize: (value: StyleValue | undefined) => StyleValue
) {
  // Each as a side would store it, so a variable held here and the same
  // variable in force as the CSS reading it are one value.
  const [x, y] = [normalize(a), normalize(b)];
  if (isTokenRef(x) !== isTokenRef(y)) return false;
  return sameStyleValue(x, y);
}

/**
 * What a row shows from its sides: their one value where every side shows the
 * same, marked as set here where any side holds it here, else "Mixed",
 * marked likewise.
 */
export function rowShown(
  sides: readonly SideShown[],
  /** A value as a side would store it, for comparing two sides. */
  normalize: (value: StyleValue | undefined) => StyleValue
): RowShown {
  const [first, ...rest] = sides;
  if (first === undefined) {
    return { kind: "one", own: false, value: undefined, source: undefined };
  }
  const own = sides.some(side => side.own);
  if (!rest.every(side => sameShown(side.value, first.value, normalize))) {
    return { kind: "mixed", own };
  }
  // Set here on one side and in force on the other, the same value reads
  // as set here: the row is what the author chose.
  return own
    ? { kind: "one", own, value: first.value, source: undefined }
    : { kind: "one", ...first };
}
