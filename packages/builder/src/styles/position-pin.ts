/**
 * "Pin to": the nine points an absolutely placed block can be pinned to in
 * its frame, what each writes, and the point a block's values read back as.
 *
 * A point is said in physical words ("Top left"), as an author sees it, and
 * written to the logical sides the engine stores (`blockStart`, `inlineEnd`…),
 * through the element's own axes, so a right-to-left page pins "Top left" to
 * its top left and not to its inline start.
 *
 * Each axis is pinned on its own. To an edge: that edge's offset 0 and the
 * opposite one `auto`. To the middle: both offsets 0 and both margins on that
 * axis `auto`, which centers a block of definite size between them; a block
 * with no size of its own on that axis is given Fit (`fit-content`) there,
 * since without one it would stretch from offset to offset. A size the author
 * set, Fixed or Custom, is kept: `auto` margins center it as it is.
 * Self-alignment is not used: Firefox 115 and Safari 18 do not center an
 * absolutely placed block by it.
 *
 * An edge pin writes no margin. Its opposite offset is `auto`, and an
 * absolutely placed block with an `auto` offset on an axis takes that axis's
 * `auto` margins as 0, so a centering left by an earlier pin, a wider device
 * or a shared style cannot pull it off the edge.
 * Nothing new is stored: only ordinary offsets, margins and sizes.
 *
 * @module position-pin
 */
import type { StyleValue } from "@nextlyhq/blocks-engine";

import { keywordOf, resetsToInitial } from "./css-keyword";
import type { SideOrientation } from "./side-orientation";
import {
  LOGICAL_SIDES,
  physicalSideName,
  type LogicalSide,
} from "./style-sides";

/** A point's row, top to bottom. */
export type PinRow = "top" | "middle" | "bottom";

/** A point's column, left to right. */
export type PinColumn = "left" | "center" | "right";

/** One of the nine points, as "row-column". */
export type PinPoint = `${PinRow}-${PinColumn}`;

/** The rows and columns in reading order, which the picker draws them in. */
const ROWS: readonly PinRow[] = ["top", "middle", "bottom"];
const COLUMNS: readonly PinColumn[] = ["left", "center", "right"];

/** The nine points, row by row, top left first. */
export const PIN_POINTS: readonly PinPoint[] = ROWS.flatMap(row =>
  COLUMNS.map((column): PinPoint => `${row}-${column}`)
);

/** A physical side of the frame. */
type PhysicalSide = "top" | "right" | "bottom" | "left";

/** The two sides of each axis, and the size the axis measures. */
const AXES = {
  block: { start: "top", end: "bottom", size: "height" },
  inline: { start: "left", end: "right", size: "width" },
} as const satisfies Record<
  string,
  { start: PhysicalSide; end: PhysicalSide; size: string }
>;

/** Which of a block's sizes are its own, set by anything other than a pin. */
export interface PinSizes {
  /** Whether a width (inline size) is in force that isn't `auto`. */
  readonly inline: boolean;
  /** Whether a height (block size) is in force that isn't `auto`. */
  readonly block: boolean;
}

/** Where a point pins each axis: to its start edge, its end edge, or between. */
type AxisPin = "start" | "center" | "end";

function axisPins(point: PinPoint): { block: AxisPin; inline: AxisPin } {
  const [row, column] = point.split("-") as [PinRow, PinColumn];
  return {
    block: row === "top" ? "start" : row === "bottom" ? "end" : "center",
    inline: column === "left" ? "start" : column === "right" ? "end" : "center",
  };
}

/** One value a pin writes. */
export interface PinWrite {
  /** The catalog property: `position`, `margin`, `width` or `height`. */
  readonly property: string;
  /** Where in the property's value: a side, as `["inset", side]` or `[side]`. */
  readonly path: readonly string[];
  readonly value: StyleValue;
}

/**
 * Left to right, lines across: the axes a shared style's points are read in.
 * A style is worn by blocks of either direction, so it has no element's own;
 * its points are stored on the logical sides, which follow each wearer's.
 */
export const LEFT_TO_RIGHT: SideOrientation = {
  writingMode: "horizontal-tb",
  direction: "ltr",
};

/**
 * The logical side drawn on a physical side, for these axes, or `undefined`
 * in a vertical writing mode, where the four plain names don't map.
 */
function logicalSideOn(
  side: PhysicalSide,
  axes: SideOrientation
): LogicalSide | undefined {
  return LOGICAL_SIDES.find(
    logical => physicalSideName(logical, axes) === side
  );
}

/**
 * What pinning to a point writes: the four offsets (each `0` or `auto`), and
 * on a centered axis its two margins `auto` and, where the block has no size
 * of its own there (`sized`), Fit. `undefined` while the element's axes are
 * unknown, or where they have no plain top and left (a vertical writing
 * mode).
 */
export function pinWrites(
  point: PinPoint,
  orientation: SideOrientation | undefined,
  sized: PinSizes
): readonly PinWrite[] | undefined {
  // Not yet measured is not left to right: a right-to-left block's "Top
  // left" is its inline end, so nothing is written until the axes are known.
  if (orientation === undefined) return undefined;
  const axes = orientation;
  const pins = axisPins(point);
  const writes: PinWrite[] = [];
  for (const axis of ["block", "inline"] as const) {
    const { start, end, size } = AXES[axis];
    const pin = pins[axis];
    for (const [physical, at] of [
      [start, "start"],
      [end, "end"],
    ] as const) {
      const side = logicalSideOn(physical, axes);
      if (side === undefined) return undefined;
      const touches = pin === "center" || pin === at;
      writes.push({
        property: "position",
        path: ["inset", side],
        value: touches ? "0" : "auto",
      });
      if (pin === "center") {
        writes.push({ property: "margin", path: [side], value: "auto" });
      }
    }
    if (pin === "center" && !sized[axis]) {
      writes.push({ property: size, path: [], value: "fit-content" });
    }
  }
  return writes;
}

/** What a block holds that a pin reads back from. */
export interface PinnedValues {
  /** The four offsets as in force, a side with nothing set left out. */
  readonly inset: Readonly<Partial<Record<LogicalSide, unknown>>> | undefined;
  /** The four margins as in force, a side with nothing set left out. */
  readonly margin: Readonly<Partial<Record<LogicalSide, unknown>>> | undefined;
  readonly width: unknown;
  readonly height: unknown;
}

/**
 * Whether a size is one: anything in force that does not compute to `auto`.
 * Read as the browser reads a keyword (case, space and escapes), and
 * `initial`, `unset` and `revert` put a width or height back to `auto`.
 * `inherit` takes the parent's, which is most often `auto` itself and can't
 * be told here, so it is not claimed as a size: Fit is given, and a block
 * that inherits `auto` is centered rather than stretched. A value that is
 * not text, a variable, is one.
 */
function isSize(value: unknown): boolean {
  if (value === undefined) return false;
  const keyword = keywordOf(value);
  if (keyword === undefined) return true;
  return (
    keyword !== "auto" && keyword !== "inherit" && !resetsToInitial(keyword)
  );
}

/** The sizes a block has, from its width and height in force. */
export function pinSizesOf(
  values: Partial<Pick<PinnedValues, "width" | "height">>
): PinSizes {
  return { inline: isSize(values.width), block: isSize(values.height) };
}

/**
 * The point a block's values read back as: the point whose writes they are
 * exactly, `"custom"` for any other values, or `undefined` while no offset is
 * set at all or the element's axes are unknown.
 *
 * Exactly: an offset with nothing set counts as `auto`, which is what it
 * draws as; a centered axis needs both its margins `auto` and a size in
 * force there, Fit or the author's own, as the pin leaves it. An edge axis's
 * margins are not the pin's, so any margin there is the author's and kept.
 */
export function pinPointOf(
  values: PinnedValues,
  orientation: SideOrientation | undefined
): PinPoint | "custom" | undefined {
  const { inset, margin } = values;
  // Unknown axes say nothing about which physical point the sides make.
  if (
    orientation === undefined ||
    LOGICAL_SIDES.every(side => inset?.[side] === undefined)
  ) {
    return undefined;
  }
  const sized = pinSizesOf(values);
  const holds = (point: PinPoint): boolean => {
    // Read as if the block has its sizes: a centered axis without one is
    // stretched across, which no point writes.
    const writes = pinWrites(point, orientation, { inline: true, block: true });
    if (writes === undefined) return false;
    const pins = axisPins(point);
    for (const axis of ["block", "inline"] as const) {
      if (pins[axis] === "center" && !sized[axis]) return false;
    }
    return writes.every(write =>
      write.property === "position"
        ? (inset?.[write.path[1] as LogicalSide] ?? "auto") === write.value
        : margin?.[write.path[0] as LogicalSide] === write.value
    );
  };
  return PIN_POINTS.find(holds) ?? "custom";
}
