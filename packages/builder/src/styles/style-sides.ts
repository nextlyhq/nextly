/**
 * The four sides of a per-side property, recognised so they can be drawn as a
 * box rather than as four rows.
 *
 * `margin` and `padding` are ONE catalog property each, whose `logicalSides`
 * shape the control walk flattens into four independent controls. That is the
 * right model — each side commits on its own, and undo stays per side — and it
 * is the wrong picture: four stacked rows say nothing about which edge each one
 * is, so an author reads four labels to answer a question a diagram answers at
 * a glance.
 *
 * This groups them for the DRAWING only. Nothing about how a side is stored,
 * committed or undone changes.
 *
 * ## The vocabulary is DERIVED, not restated
 *
 * `LogicalSide` is `keyof LogicalSidesShape["sides"]`, so the engine's catalog
 * decides what the sides are and this module only decides what ORDER to draw
 * them in. `DRAW_ORDER` is a `Record` over that union rather than a list, which
 * is what makes the derivation load-bearing: a side added to the engine leaves
 * a missing key and a side renamed leaves both a missing and an excess one, and
 * either fails `check-types` here. A list would have gone on compiling while
 * quietly dropping the new side out of the box.
 *
 * ## LOGICAL, not physical
 *
 * The sides are block/inline, not top/left, and the difference is not pedantry:
 * in a right-to-left context the inline start is on the RIGHT, and in a
 * vertical writing mode the block axis is horizontal. Which physical edge each
 * one lands on is NOT decided here — it is a property of the element being
 * edited, and `side-orientation.ts` resolves it from that element.
 *
 * @module style-sides
 */
import {
  sameStyleValue,
  type LogicalSidesShape,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import type { SideOrientation } from "./side-orientation";
import type { StyleControl } from "./style-controls";

/** One of the four sides, as the engine's catalog names them. */
export type LogicalSide = keyof LogicalSidesShape["sides"];

/**
 * The order the sides come in the document, which is the order Tab visits
 * them: the CSS shorthand's, top, then the inline end (right in a
 * left-to-right page), bottom, and the inline start. An author typing a box
 * from the keyboard goes round it as they would write `margin: 1px 2px 3px
 * 4px`.
 *
 * Where each side is DRAWN is not decided here: the stylesheet places every
 * side by which side it is, so this order moves no side on screen.
 *
 * A `Record` over the engine's own union, so this cannot fall out of step with
 * the catalog without failing to compile. The numbers are this module's
 * decision, which the engine has no opinion about.
 */
const DRAW_ORDER: Record<LogicalSide, number> = {
  blockStart: 0,
  inlineEnd: 1,
  blockEnd: 2,
  inlineStart: 3,
};

/**
 * The four sides, in the order they come in the document and Tab visits them.
 *
 * Derived from `DRAW_ORDER` rather than written out a second time: two lists of
 * the same four names is exactly the drift this module exists to avoid.
 */
export const LOGICAL_SIDES: readonly LogicalSide[] = (
  Object.keys(DRAW_ORDER) as LogicalSide[]
).sort((a, b) => DRAW_ORDER[a] - DRAW_ORDER[b]);

/**
 * The controls of a per-side property, in box order, or `undefined`.
 *
 * All four or none. Drawing three sides in a box arrangement would position
 * them as edges while leaving one edge missing and unexplained, which is worse
 * than four honest rows — so a property that does not offer the whole set keeps
 * the ordinary layout.
 *
 * @param controls - every control the property expanded into
 * @returns the four side controls in draw order, or `undefined` if not per-side
 */
export function logicalSideGroup(
  controls: readonly StyleControl[]
): readonly StyleControl[] | undefined {
  if (controls.length !== LOGICAL_SIDES.length) return undefined;

  const bySide = new Map<string, StyleControl>();
  for (const control of controls) {
    // Depth one only. A side reached through a union arm or an object field is
    // a different address, and treating it as a side would place a control in
    // an edge it does not describe.
    if (control.path.length !== 1) return undefined;
    const side = control.path[0];
    if (side === undefined) return undefined;
    bySide.set(side, control);
  }

  const ordered = LOGICAL_SIDES.map(side => bySide.get(side));
  if (ordered.some(control => control === undefined)) return undefined;
  return ordered as readonly StyleControl[];
}

/** How a property's controls should be drawn, once the box question is settled. */
export interface SideBox {
  /** The controls in the order to draw them: box order when boxed. */
  readonly controls: readonly StyleControl[];
  /** Whether to draw a box at all. */
  readonly boxed: boolean;
  /**
   * The axes to put on the box, or `undefined` when it is not one.
   *
   * The EDITED ELEMENT's, so the grid's own placement resolves in them: columns
   * run along the inline axis, so column one is the inline start in either
   * direction and a vertical mode transposes the pair.
   */
  readonly axes: SideOrientation | undefined;
}

/**
 * Settle whether a property is drawn as a box, and in what order.
 *
 * A pure question, lifted out of the panel so the component reads as markup:
 * the four branches it replaces — is this per-side, is the orientation known,
 * which order do the controls go in, which side is this one — are one decision
 * with one answer, and each of them was a place the component could disagree
 * with itself.
 *
 * A box is drawn ONLY when its arrangement can be justified. The picture makes
 * a positional claim — this control is the leading edge — and the mapping from
 * a logical side to a physical one belongs to the element being edited. Unknown
 * orientation therefore keeps the rows, which name their side in words and are
 * true whichever way the element runs.
 *
 * @param controls - every control the property expanded into
 * @param orientation - the edited element's axes, or `undefined` if unreadable
 * @returns what to draw, and what to put on it
 */
export function sideBoxFor(
  controls: readonly StyleControl[],
  orientation: SideOrientation | undefined
): SideBox {
  const sides = logicalSideGroup(controls);
  if (sides === undefined || orientation === undefined) {
    return { controls, boxed: false, axes: undefined };
  }
  return { controls: sides, boxed: true, axes: orientation };
}

/**
 * The side one control draws in a box, or `undefined` outside one.
 *
 * @param box - the settled drawing decision
 * @param control - one of its controls
 * @returns the side name, for the stylesheet to place by
 */
export function sideOf(
  box: SideBox,
  control: StyleControl
): LogicalSide | undefined {
  if (!box.boxed) return undefined;
  const side = control.path[0];
  return side === undefined ? undefined : (side as LogicalSide);
}

/**
 * A side's plain name, "top" or "left", for an element whose axes make it one.
 *
 * Only for a horizontal writing mode, where the block axis runs top to bottom
 * and the inline axis follows the direction, so a right-to-left element's
 * inline start is its right. In a vertical mode the physical edge depends on
 * more than this pair reads, so there is no plain name, and the caller keeps
 * the logical one.
 *
 * @param side - the logical side
 * @param axes - the edited element's writing mode and direction
 * @returns "top", "right", "bottom" or "left", or `undefined`
 */
export function physicalSideName(
  side: LogicalSide,
  axes: SideOrientation
): "top" | "right" | "bottom" | "left" | undefined {
  if (axes.writingMode !== "horizontal-tb") return undefined;
  const rtl = axes.direction === "rtl";
  switch (side) {
    case "blockStart":
      return "top";
    case "blockEnd":
      return "bottom";
    case "inlineStart":
      return rtl ? "right" : "left";
    case "inlineEnd":
      return rtl ? "left" : "right";
    default:
      return undefined;
  }
}

/** Whether a key names one of the four logical sides. */
export function isLogicalSide(key: string): key is LogicalSide {
  return (LOGICAL_SIDES as readonly string[]).includes(key);
}

/**
 * A corner's plain name, "top left" or "bottom right", for an element whose
 * axes make it one: the block side, then the inline side, each named as
 * {@link physicalSideName} names it.
 *
 * @param corner - the logical corner, block side first (`startEnd`)
 * @param axes - the edited element's writing mode and direction
 * @returns the corner in plain words, or `undefined` in a vertical mode
 */
export function physicalCornerName(
  corner: string,
  axes: SideOrientation
): string | undefined {
  const match = /^(start|end)(Start|End)$/.exec(corner);
  if (match === null) return undefined;
  const block = physicalSideName(
    match[1] === "start" ? "blockStart" : "blockEnd",
    axes
  );
  const inline = physicalSideName(
    match[2] === "Start" ? "inlineStart" : "inlineEnd",
    axes
  );
  return block === undefined || inline === undefined
    ? undefined
    : `${block} ${inline}`;
}

/**
 * The properties whose four sides are drawn as ONE value with a "Same on all
 * sides" toggle, by the field holding the sides: a border's width. Not the
 * spacing box's margin and padding, which draw a box of their own, nor a
 * position's offsets, which are the pin's.
 */
const LINKED_SIDES: Readonly<Record<string, string>> = { border: "width" };

/** Four sides drawn as one value, and the field they sit under. */
export interface LinkedSides {
  /** The field holding the four sides (`["width"]`): clearing it clears all four. */
  readonly path: readonly string[];
  /** The four side controls, in the shorthand's order ({@link LOGICAL_SIDES}). */
  readonly sides: readonly StyleControl[];
}

/**
 * A property's four sides drawn as one value, or `undefined`: only for a
 * property that links its sides, and only while all four are drawn. A block
 * drawing fewer (a Divider's top border alone) keeps its own fields.
 *
 * @param property - the catalog key
 * @param controls - the controls the property is drawn with
 * @returns the field and its four sides, or `undefined`
 */
export function linkedSideGroup(
  property: string,
  controls: readonly StyleControl[]
): LinkedSides | undefined {
  const field = LINKED_SIDES[property];
  if (field === undefined) return undefined;
  const sides = LOGICAL_SIDES.map(side =>
    controls.find(
      control =>
        control.path.length === 2 &&
        control.path[0] === field &&
        control.path[1] === side
    )
  );
  if (sides.some(control => control === undefined)) return undefined;
  return { path: [field], sides: sides as readonly StyleControl[] };
}

/**
 * A side's place going round the box as an author names it: Top, Right,
 * Bottom, Left. `undefined` where the side has no plain name.
 */
const ROUND_THE_BOX = ["top", "right", "bottom", "left"] as const;

/**
 * Linked sides in the order they are listed once split: Top, Right, Bottom,
 * Left, as the element's axes name them, so a right-to-left element lists its
 * inline start second. Where no side has a plain name (the canvas has not
 * said which way the element runs, or it runs vertically) the shorthand's
 * order stands, which is the same order on a left-to-right page.
 *
 * @param sides - side controls, each at `[field, side]`
 * @param axes - the edited element's writing mode and direction, or none
 * @returns the same controls, going round the box
 */
export function sidesAroundTheBox(
  sides: readonly StyleControl[],
  axes: SideOrientation | undefined
): readonly StyleControl[] {
  if (axes === undefined) return sides;
  const placeOf = (control: StyleControl): number => {
    const side = control.path[control.path.length - 1] ?? "";
    const name = isLogicalSide(side) ? physicalSideName(side, axes) : undefined;
    return name === undefined ? -1 : ROUND_THE_BOX.indexOf(name);
  };
  if (sides.some(control => placeOf(control) === -1)) return sides;
  return [...sides].sort((a, b) => placeOf(a) - placeOf(b));
}

/**
 * Whether four sides hold one value: each the same as the first, unset ones
 * included, so a border set on one side only reads as sides that differ.
 * Compared as the style compiler reads values, so a variable's keys may come
 * in any order.
 */
export function sidesAgree(
  values: readonly (StyleValue | undefined)[]
): boolean {
  const [first, ...rest] = values;
  return rest.every(value =>
    value === undefined || first === undefined
      ? value === first
      : sameStyleValue(value, first)
  );
}

/**
 * The one value sides take when linked again: the first side's, going round
 * the box, or the first that holds one.
 */
export function linkedValueOf(
  values: readonly (StyleValue | undefined)[]
): StyleValue | undefined {
  return values.find(value => value !== undefined);
}
