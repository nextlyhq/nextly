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
 * opposite one `auto`. To the middle: both offsets 0, and the block centered
 * between them by its own alignment (`align-self` down the block axis,
 * `justify-self` across the inline one), which an absolutely placed block
 * follows inside its offsets, so a block with no size of its own sits truly
 * centered rather than stretched across. An axis pinned to an edge clears a
 * centering left by an earlier pin, which would otherwise pull it back.
 * Nothing new is stored: only ordinary offsets and self-alignment.
 *
 * @module position-pin
 */
import type { StyleValue } from "@nextlyhq/blocks-engine";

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

/** The two sides of each axis, and the self-alignment that centers on it. */
const AXES = {
  block: { start: "top", end: "bottom", centers: "alignSelf" },
  inline: { start: "left", end: "right", centers: "justifySelf" },
} as const satisfies Record<
  string,
  { start: PhysicalSide; end: PhysicalSide; centers: string }
>;

/** Where a point pins each axis: to its start edge, its end edge, or between. */
type AxisPin = "start" | "center" | "end";

function axisPins(point: PinPoint): { block: AxisPin; inline: AxisPin } {
  const [row, column] = point.split("-") as [PinRow, PinColumn];
  return {
    block: row === "top" ? "start" : row === "bottom" ? "end" : "center",
    inline: column === "left" ? "start" : column === "right" ? "end" : "center",
  };
}

/** One value a pin writes, or clears with `null`. */
export interface PinWrite {
  /** The catalog property: `position`, `alignSelf` or `justifySelf`. */
  readonly property: string;
  /** Where in the property's value: an offset's `["inset", side]`, or none. */
  readonly path: readonly string[];
  readonly value: StyleValue | null;
}

/** The axes a block is read in until the canvas has measured it. */
const UNMEASURED: SideOrientation = {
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
 * What pinning to a point writes: the four offsets (each `0` or `auto`) and
 * the two self-alignments (`center`, or cleared), or `undefined` where the
 * element's axes have no plain top and left (a vertical writing mode).
 */
export function pinWrites(
  point: PinPoint,
  orientation: SideOrientation | undefined
): readonly PinWrite[] | undefined {
  const axes = orientation ?? UNMEASURED;
  const pins = axisPins(point);
  const writes: PinWrite[] = [];
  for (const axis of ["block", "inline"] as const) {
    const { start, end, centers } = AXES[axis];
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
    }
    writes.push({
      property: centers,
      path: [],
      value: pin === "center" ? "center" : null,
    });
  }
  return writes;
}

/** What a block holds that a pin reads back from. */
export interface PinnedValues {
  /** The four offsets as stored, a side with nothing set left out. */
  readonly inset: Readonly<Partial<Record<LogicalSide, unknown>>> | undefined;
  readonly alignSelf: unknown;
  readonly justifySelf: unknown;
}

/**
 * The point a block's values read back as: the point whose writes they are
 * exactly (an offset with nothing set counts as `auto`, a self-alignment
 * with nothing set as not centered, which is what each draws as), `"custom"`
 * for any other offsets, or `undefined` while no offset is set at all.
 */
export function pinPointOf(
  values: PinnedValues,
  orientation: SideOrientation | undefined
): PinPoint | "custom" | undefined {
  const { inset } = values;
  if (LOGICAL_SIDES.every(side => inset?.[side] === undefined)) {
    return undefined;
  }
  const held = (write: PinWrite): boolean => {
    if (write.property === "position") {
      const side = write.path[1] as LogicalSide;
      return (inset?.[side] ?? "auto") === write.value;
    }
    const stored =
      write.property === "alignSelf" ? values.alignSelf : values.justifySelf;
    return write.value === "center" ? stored === "center" : stored !== "center";
  };
  return (
    PIN_POINTS.find(point => pinWrites(point, orientation)?.every(held)) ??
    "custom"
  );
}
