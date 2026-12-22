/**
 * What picking one of the site's widths writes: Max width, so the block is no
 * wider than it, and the block's place in the middle of its parent, so a
 * narrower block doesn't sit at one side. Picked in the Width field, it sets
 * Max width and takes the block's own width away, since a width of its own
 * would win over it.
 *
 * The place is Align's Center, written as Align writes it for the parent's
 * arrangement: auto side margins in a Stack's flow, a self-alignment in a
 * flex column or a Grid, nothing in a Row, whose Spread places its blocks. It
 * is written only where the block has no place of its own, and taken away
 * again with the width while it is still exactly what the pick wrote.
 *
 * Nothing stored says a place came from a pick, so a block centered by hand
 * before its width was picked loses that place with the width too; the edit
 * is one step, and one Undo brings both back.
 *
 * Pure: it plans, and the field writes the plan as one edit.
 *
 * @module named-width
 */
import { isTokenRef, type StyleValue } from "@nextlyhq/blocks-engine";

import {
  childPlaceRows,
  planChildPlace,
  type LayoutProperty,
  type LayoutTiers,
  type LayoutValues,
  type LayoutWrite,
  type ParentArrangement,
} from "../../styles/plain-layout";
import { settled, surviving } from "../../styles/plain-layout-base";
import { ownPlace } from "../../styles/plain-layout-child";

/** Where a width is edited, and what it is judged by. */
export interface WidthPlaceReading {
  readonly tiers: LayoutTiers;
  /** The device being edited. */
  readonly editing: string;
  /**
   * How the parent lays the block out. A style edited on its own is worn
   * under any parent: it is read as a Stack's flow, where most blocks sit.
   */
  readonly parent: ParentArrangement;
  /** The Max width the edited target stores at a device itself. */
  readonly maxWidthAt: (device: string) => StyleValue | undefined;
  /** Whether a variable is one of the site's widths. */
  readonly isWidth: (identity: string) => boolean;
}

/** One value the edit writes at one device; `null` clears it there. */
export interface NamedWidthWrite {
  readonly device: string;
  readonly property: LayoutProperty | "maxWidth";
  readonly value: StyleValue | null;
}

/**
 * Every write a value set in Width or Max width makes, as one edit, or
 * `undefined` where it is the field's own value alone: anything but a site
 * width coming or going.
 */
export function planNamedWidth(
  field: "width" | "maxWidth",
  value: StyleValue | null,
  reading: WidthPlaceReading
): readonly NamedWidthWrite[] | undefined {
  const { editing } = reading;
  const named = isNamedWidth(value, reading);
  if (field === "width") {
    if (!named) return undefined;
    return [
      { device: editing, property: "maxWidth", value },
      ...ownWidthTaken(reading),
      ...centered(reading),
    ];
  }
  // From one site width to another the block keeps its place.
  if (named === isNamedWidth(reading.maxWidthAt(editing), reading)) {
    return undefined;
  }
  const place = named ? centered(reading) : uncentered(reading);
  return place.length === 0
    ? undefined
    : [{ device: editing, property: "maxWidth", value }, ...place];
}

/** Whether a value is a reference to one of the site's widths. */
function isNamedWidth(
  value: StyleValue | null | undefined,
  { isWidth }: Pick<WidthPlaceReading, "isWidth">
): boolean {
  return isTokenRef(value) && isWidth(value.$token);
}

/**
 * The site width a block is no wider than, where nothing else sizes it at
 * the edited device: what Width says under its choices, since the width it
 * was given there is kept in Max width. `undefined` where the block has a
 * width of its own in force, which its own field says.
 */
export function widthHeldInMax({
  tiers,
  editing,
  maxWidthAt,
  isWidth,
}: WidthPlaceReading): string | undefined {
  const { width } = tiers.inForce(editing);
  if (width !== undefined && width !== "auto" && width !== FULL) {
    return undefined;
  }
  // The device's own, else the nearest wider one's that reaches it.
  const order = tiers.cascadeOrder ?? tiers.order;
  const held = order
    .slice(0, order.indexOf(editing) + 1)
    .map(maxWidthAt)
    .findLast(value => value !== undefined);
  return isTokenRef(held) && isWidth(held.$token) ? held.$token : undefined;
}

/** The whole of the parent's width, which a Max width narrows as it should. */
const FULL = "100%";

/**
 * What takes the block's own width away, so Max width alone decides. A wider
 * device's width, or one beneath the block's own, is undone rather than left
 * to show through, but for the full width a Divider's defaults give it. The
 * shrink of 0 a Fixed width writes in a Row goes with the width it held, one
 * reaching the block from a wider device or a style as well: left in force,
 * it would hold long content at the site width on a narrower screen.
 */
function ownWidthTaken({
  tiers,
  editing,
  parent,
}: WidthPlaceReading): NamedWidthWrite[] {
  const width: LayoutWrite =
    surviving(tiers, editing).width === FULL
      ? { device: editing, property: "width", value: null }
      : settled(tiers, editing, "width", null);
  if (parent !== "row" || tiers.inForce(editing).flexShrink !== "0") {
    return [width];
  }
  const shrink = settled(tiers, editing, "flexShrink", null);
  // A share of a Row is stored as a number.
  return [
    width,
    { ...shrink, value: shrink.value === null ? null : Number(shrink.value) },
  ];
}

/** A flowing block's side margins, which Center sets to auto. */
const SIDES = ["marginInlineStart", "marginInlineEnd"] as const;

/** Align's Center for the block, where it has no place of its own. */
function centered({
  tiers,
  editing,
  parent,
}: WidthPlaceReading): LayoutWrite[] {
  if (hasPlace(tiers.own(editing), tiers.inForce(editing), tiers, parent)) {
    return [];
  }
  // The width is this plan's own to write.
  return planChildPlace(tiers, editing, parent, "center").filter(
    write => write.property !== "width"
  );
}

/**
 * Whether the block already has a place: any side margin or self-alignment
 * it stores here, or one reaching it that moves it. A margin of nothing
 * reaching it moves nothing.
 */
function hasPlace(
  own: LayoutValues,
  inForce: LayoutValues,
  tiers: LayoutTiers,
  parent: ParentArrangement
): boolean {
  const margin = SIDES.some(
    side => own[side] !== undefined || !noMargin(inForce[side])
  );
  return (
    margin ||
    childPlaceRows(parent, tiers.flow)
      .filter(row => !isSide(row))
      .some(
        row => own[row] !== undefined || (inForce[row] ?? "auto") !== "auto"
      )
  );
}

/** Whether a property is one of the side margins. */
function isSide(property: LayoutProperty): boolean {
  return (SIDES as readonly LayoutProperty[]).includes(property);
}

/** Whether a margin in force is none: unset, or zero in any unit. */
function noMargin(value: string | undefined): boolean {
  return value === undefined || /^[+-]?(0+\.?0*|\.0+)([a-z]+|%)?$/i.test(value);
}

/**
 * What takes Center away: the side margins while both are auto, else the
 * self-alignment while it is centered. Cleared, so what reaches the block
 * from a wider device or a style it wears places it again.
 */
function uncentered(reading: WidthPlaceReading): LayoutWrite[] {
  const { tiers, editing, parent } = reading;
  const rows = childPlaceRows(parent, tiers.flow);
  if (rows.length === 0) return [];
  const own = tiers.own(editing);
  const taken: readonly LayoutProperty[] = SIDES.every(
    side => own[side] === "auto"
  )
    ? SIDES
    : rows.filter(row => !isSide(row) && own[row] === "center");
  return [
    ...taken.map(property => ({ device: editing, property, value: null })),
    ...narrowerKept(reading, taken),
  ];
}

/**
 * What keeps a smaller device's block where it is when the wider one loses
 * its place: one holding a site width of its own was centered by the wider
 * device's place, and one placed by its own margins may rely on an auto side
 * of it, as Align reads a place (`ownPlace`). It stores that itself from now
 * on.
 */
function narrowerKept(
  { tiers, editing, maxWidthAt, isWidth }: WidthPlaceReading,
  taken: readonly LayoutProperty[]
): LayoutWrite[] {
  return tiers.order
    .slice(tiers.order.indexOf(editing) + 1)
    .filter(
      device =>
        isNamedWidth(maxWidthAt(device), { isWidth }) ||
        (taken.some(isSide) && ownPlace(tiers, device))
    )
    .flatMap(device => {
      const own = tiers.own(device);
      const inForce = tiers.inForce(device);
      return taken.flatMap(property => {
        const value = inForce[property];
        return own[property] !== undefined || value === undefined
          ? []
          : [{ device, property, value }];
      });
    });
}
