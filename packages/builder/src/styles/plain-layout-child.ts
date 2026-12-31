/**
 * "Inside its parent": how a block takes its place in its parent's
 * arrangement at the edited device. Its Width and Height (Fill, Fit or
 * Fixed) by the role each size plays there, and where a Fit or Fixed block
 * sits across the screen: the parent's place for its blocks, or its own
 * Align. Written and read back by the same tables, so the panel and a test
 * go by one set of rules.
 *
 * Re-exported by `plain-layout.ts`, the layer's entry.
 *
 * @module plain-layout-child
 */
import {
  LTR,
  RESET,
  settled,
  surviving,
  vertical,
  type LayoutProperty,
  type LayoutTiers,
  type LayoutValues,
  type LayoutWrite,
  type PlainFlow,
} from "./plain-layout-base";

// --- Inside its parent: Fill, Fit or Fixed

/** How a block's parent lays it out at the edited device. */
export type ParentArrangement = "flow" | "column" | "row" | "grid";

/** A child's size choice: fill what it's given, fit its content, or set. */
export type ChildFit = "fill" | "fit" | "fixed";

/** A child's size as read back: a choice (Fixed with its size), or Custom. */
export type ChildSize =
  | { readonly choice: "fill" | "fit" }
  | { readonly choice: "fixed"; readonly size: string }
  | { readonly choice: "custom" };

/** One of a block's two sizes on screen. */
export type ChildAxis = "width" | "height";

/**
 * What a size is to the parent's layout: a flex container's main or cross
 * axis, a Grid's inline or block axis, or a width in flow. Lines running down
 * the screen turn a Row's main axis into the height, a Grid's inline axis
 * too, as Align's points turn with them.
 */
type AxisRole = "flow" | "main" | "cross" | "inline" | "block";

/** The role each size plays in each arrangement, lines across or down. */
const ROLES: Readonly<
  Record<
    ParentArrangement,
    Readonly<
      Record<"across" | "down", Readonly<Record<ChildAxis, AxisRole | null>>>
    >
  >
> = {
  flow: {
    across: { width: "flow", height: null },
    down: { width: "flow", height: null },
  },
  column: {
    across: { width: "cross", height: null },
    down: { width: "main", height: null },
  },
  row: {
    across: { width: "main", height: "block" },
    down: { width: "block", height: "main" },
  },
  grid: {
    across: { width: "inline", height: "block" },
    down: { width: "block", height: "inline" },
  },
};

/**
 * What a size is to the parent at the edited device; `null` where the
 * parent offers no choice for it (a height under a Stack, set in Size).
 */
function roleOf(
  parent: ParentArrangement,
  axis: ChildAxis,
  flow: PlainFlow = LTR
): AxisRole | null {
  return ROLES[parent][vertical(flow) ? "down" : "across"][axis];
}

/** Whether the parent offers a choice for a size at the edited device. */
export function offersChildAxis(
  parent: ParentArrangement,
  axis: ChildAxis,
  flow?: PlainFlow
): boolean {
  return roleOf(parent, axis, flow) !== null;
}

/** The size a Fixed choice writes, filled in when it is planned. */
const SIZE = "\u0000size";

/** What a choice writes, by property; `null` leaves it at its default. */
type ChoiceWrites = Readonly<Partial<Record<LayoutProperty, string | null>>>;

/** A size's own property, and its minimum. */
const SIZE_OF: Readonly<
  Record<
    ChildAxis,
    { readonly size: LayoutProperty; readonly min: LayoutProperty }
  >
> = {
  width: { size: "width", min: "minWidth" },
  height: { size: "height", min: "minHeight" },
};

/**
 * What each choice writes, by the role a size plays. Each choice of a role
 * says every property the others write, so switching from one to another
 * leaves nothing of the last behind.
 */
function roleWrites(
  role: AxisRole,
  axis: ChildAxis,
  placed = true
): Readonly<Record<ChildFit, ChoiceWrites>> {
  const { size, min } = SIZE_OF[axis];
  switch (role) {
    case "flow":
      return {
        fill: { [size]: null },
        fit: { [size]: "fit-content" },
        fixed: { [size]: SIZE },
      };
    case "main":
      return {
        fill: {
          flexGrow: "1",
          flexShrink: "1",
          flexBasis: "0",
          [min]: "0",
          [size]: null,
        },
        fit: {
          flexGrow: null,
          flexShrink: null,
          flexBasis: null,
          [min]: null,
          [size]: null,
        },
        fixed: {
          [size]: SIZE,
          flexShrink: "0",
          flexGrow: null,
          flexBasis: null,
          [min]: null,
        },
      };
    // A flex column's cross axis: an automatic size is what stretching
    // sizes, so Fit is its content's by its own width, under a parent that
    // stretches too. Fit and Fixed leave the block's place to the parent, or
    // to Align (`placeWrites`), never pinning it to the start.
    case "cross":
      return {
        fill: { [size]: null, alignSelf: "stretch" },
        fit: { [size]: "fit-content" },
        fixed: { [size]: SIZE },
      };
    // Stretched itself, so the Grid's own Align can't keep it to its
    // content. Where Align isn't offered (a Height in lines running down),
    // the self-alignment is the choice's own, kept to the start.
    case "inline":
      return placed
        ? {
            fill: { justifySelf: "stretch", [size]: null },
            fit: { [size]: "fit-content" },
            fixed: { [size]: SIZE },
          }
        : {
            fill: { justifySelf: "stretch", [size]: null },
            fit: { justifySelf: "start", [size]: null },
            fixed: { [size]: SIZE, justifySelf: null },
          };
    case "block":
      return {
        fill: { alignSelf: "stretch", [size]: null },
        fit: { alignSelf: "start", [size]: null },
        fixed: { [size]: SIZE, alignSelf: null },
      };
  }
}

/** The properties a size's choices write, beside its own size. */
export function childAxisRows(
  parent: ParentArrangement,
  axis: ChildAxis,
  flow?: PlainFlow
): LayoutProperty[] {
  const role = roleOf(parent, axis, flow);
  if (role === null) return [];
  const { size } = SIZE_OF[axis];
  const written = new Set<LayoutProperty>();
  for (const writes of Object.values(roleWrites(role, axis))) {
    for (const property of Object.keys(writes) as LayoutProperty[]) {
      if (property !== size) written.add(property);
    }
  }
  return [...written];
}

/** A choice's writes at the edited device, its size filled in. */
function childWrites(
  tiers: LayoutTiers,
  editing: string,
  writes: ChoiceWrites,
  size: string | undefined
): LayoutWrite[] {
  return (Object.keys(writes) as LayoutProperty[]).map(property => {
    const value = writes[property] ?? null;
    return settled(
      tiers,
      editing,
      property,
      value === SIZE ? (size ?? null) : value
    );
  });
}

/** Whether the block lays out inline: its display in force is inline-level. */
function inlineLevel(tiers: LayoutTiers, editing: string): boolean {
  return tiers.inForce(editing).display?.startsWith("inline") === true;
}

/**
 * Whether a flowing block's automatic width is its content's: an inline-level
 * box's is, and so is any block's where lines run down the screen, the width
 * being its block size there.
 */
function contentSized(tiers: LayoutTiers, editing: string): boolean {
  return inlineLevel(tiers, editing) || vertical(tiers.flow ?? LTR);
}

/**
 * The writes a size's choice makes at the edited device, by the role it
 * plays in the parent's arrangement there. Defaults are written only where a
 * wider device's value would stay in force under the one chosen.
 */
export function planChildSize(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  axis: ChildAxis,
  choice: ChildFit,
  size?: string
): LayoutWrite[] {
  const role = roleOf(parent, axis, tiers.flow);
  if (role === null) return [];
  // In flow an inline-level block (a Button) is as wide as its content at
  // an automatic width: Fill gives it the line's.
  const writes =
    role === "flow" && choice === "fill" && contentSized(tiers, editing)
      ? { [SIZE_OF[axis].size]: "100%" }
      : roleWrites(role, axis, axis === "width" && placeable(role, tiers.flow))[
          choice
        ];
  if (
    axis !== "width" ||
    !placedHere(tiers, editing, role) ||
    placeKept(tiers, editing, parent, choice)
  ) {
    return childWrites(tiers, editing, writes, size);
  }
  // A block coming from Fill or Custom starts at the parent's place; Fill
  // has no place, and takes Align's away.
  return childWrites(
    tiers,
    editing,
    {
      ...placeWrites(role, "parent", tiers.inForce(editing), tiers),
      ...writes,
    },
    size
  );
}

/**
 * Whether a width choice leaves the place as it is: between Fit and Fixed,
 * the place in force stays, the device's own or a wider one's, so a width
 * changed at a smaller device doesn't pin a place there.
 */
function placeKept(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  choice: ChildFit
): boolean {
  return (
    choice !== "fill" && readChildPlace(tiers, editing, parent) !== undefined
  );
}

/**
 * Where a Fit or Fixed block sits across its parent: the parent's own place
 * for its blocks, or the block's own Left, Center or Right. Named for the
 * screen, so Left is left whichever way the line runs.
 */
export type ChildPlace = "parent" | "left" | "center" | "right";

/** A place along the line, as the logical alignment keywords spell it. */
type LineSide = "start" | "center" | "end";

/**
 * Whether a size's role puts the block somewhere across the screen, which
 * Align chooses: a Stack's flow, a flex column's cross axis, a Grid's inline
 * axis, with lines running across. A Row's blocks are placed along it, by
 * its Spread.
 */
function placeable(role: AxisRole | null, flow: PlainFlow = LTR): boolean {
  return (
    (role === "flow" || role === "cross" || role === "inline") &&
    !vertical(flow)
  );
}

/**
 * Whether Align places this block at the edited device: its parent offers
 * it, and in a Stack's flow the block is block-level, since auto margins
 * don't move an inline-level box (a Button) along its line.
 */
function placedHere(
  tiers: LayoutTiers,
  editing: string,
  role: AxisRole | null
): boolean {
  if (!placeable(role, tiers.flow)) return false;
  return role !== "flow" || !inlineLevel(tiers, editing);
}

/**
 * The properties Align places a block by under the parent: its inline
 * margins in a Stack's flow, else its own self-alignment. None where Align
 * isn't offered.
 */
export function childPlaceRows(
  parent: ParentArrangement,
  flow?: PlainFlow
): LayoutProperty[] {
  const role = roleOf(parent, "width", flow);
  if (role === null || !placeable(role, flow)) return [];
  if (role === "flow") return [...INLINE_MARGINS];
  return [role === "inline" ? "justifySelf" : "alignSelf"];
}

/** Whether the parent offers Align for a Fit or Fixed width. */
export function offersChildPlace(
  parent: ParentArrangement,
  flow?: PlainFlow
): boolean {
  return placeable(roleOf(parent, "width", flow), flow);
}

/** A place on screen as a side of the line, which runs right to left in RTL. */
function sideOfPlace(
  place: Exclude<ChildPlace, "parent">,
  rtl: boolean
): LineSide {
  if (place === "center") return "center";
  return (place === "left") !== rtl ? "start" : "end";
}

/** A side of the line as a place on screen, the other way round. */
function placeOfSide(side: LineSide, rtl: boolean): ChildPlace {
  if (side === "center") return "center";
  return (side === "start") !== rtl ? "left" : "right";
}

/** Whether the block's own line, which its inline margins follow, runs right to left. */
function ownRtl(tiers: Pick<LayoutTiers, "flow">): boolean {
  return (tiers.flow ?? LTR).rtl;
}

/**
 * Whether the line a self-alignment's start and end name runs right to left:
 * the parent box's, which `align-self` and `justify-self` resolve against,
 * where the canvas measured it; the block's own otherwise.
 */
function selfRtl(tiers: Pick<LayoutTiers, "flow" | "parentRtl">): boolean {
  return tiers.parentRtl ?? ownRtl(tiers);
}

/** What each side of the line is, by the property that places the block. */
const SELF_KEYWORDS: Readonly<
  Record<"alignSelf" | "justifySelf", Record<LineSide, string>>
> = {
  alignSelf: { start: "flex-start", center: "center", end: "flex-end" },
  justifySelf: { start: "start", center: "center", end: "end" },
};

/**
 * What a place writes, by the role the width plays: the block's own
 * self-alignment, or in a Stack's flow its inline auto margins. The parent's
 * place writes none. A margin that isn't auto is the author's spacing, set
 * in Spacing, and is left alone unless a side is now auto.
 */
function placeWrites(
  role: AxisRole,
  place: ChildPlace,
  values: LayoutValues,
  tiers: Pick<LayoutTiers, "flow" | "parentRtl">
): ChoiceWrites {
  // Margins are the block's own sides; a self-alignment's are the parent's.
  const rtl = role === "flow" ? ownRtl(tiers) : selfRtl(tiers);
  const side = place === "parent" ? undefined : sideOfPlace(place, rtl);
  if (role === "flow") return marginWrites(side, values);
  const property = role === "inline" ? "justifySelf" : "alignSelf";
  // Auto margins kept from a Stack's flow outrank the self-alignment here.
  return {
    [property]: side === undefined ? null : SELF_KEYWORDS[property][side],
    ...marginWrites(undefined, values),
  };
}

/** A flowing block's inline margins, by the place they put it. */
const INLINE_MARGINS = ["marginInlineStart", "marginInlineEnd"] as const;

/**
 * The inline margins that put a flowing block at a side of its line: auto on
 * the side it moves away from, both for the center. An auto margin no longer
 * wanted is cleared; any other margin is the author's spacing, kept.
 */
function marginWrites(
  side: LineSide | undefined,
  values: LayoutValues
): ChoiceWrites {
  const auto = {
    marginInlineStart: side === "end" || side === "center",
    marginInlineEnd: side === "start" || side === "center",
  };
  const writes: Partial<Record<LayoutProperty, string | null>> = {};
  for (const property of INLINE_MARGINS) {
    if (auto[property]) writes[property] = "auto";
    else if (values[property] === "auto") writes[property] = null;
  }
  return writes;
}

/**
 * The side of the line each self-alignment Align reads puts a block. A
 * stretched one that keeps to its own width sits at the start.
 */
const SELF_SIDES: ReadonlyMap<string, LineSide | "left" | "right"> = new Map<
  string,
  LineSide | "left" | "right"
>([
  ["start", "start"],
  ["flex-start", "start"],
  ["self-start", "start"],
  ["stretch", "start"],
  // Unlike auto, normal doesn't take the parent's alignment: it stretches,
  // and a block with a width of its own sits at the start.
  ["normal", "start"],
  ["center", "center"],
  ["end", "end"],
  ["flex-end", "end"],
  ["self-end", "end"],
  ["left", "left"],
  ["right", "right"],
]);

/** The side of the line a self-alignment puts a block, if it says one. */
function selfSide(
  value: string | undefined
): LineSide | "left" | "right" | undefined {
  return value === undefined ? undefined : SELF_SIDES.get(value);
}

/** The side of the line a flowing block's inline auto margins put it. */
function marginSide(values: LayoutValues): LineSide | undefined {
  const start = values.marginInlineStart === "auto";
  const end = values.marginInlineEnd === "auto";
  if (start && end) return "center";
  if (end) return "start";
  return start ? "end" : undefined;
}

/**
 * The place a Fit or Fixed block reads as at the edited device, or
 * `undefined` where Align isn't offered: under a Row, while the width is
 * Fill or Custom. A block stored with the left pin Fit and Fixed used to
 * write (`align-self: flex-start`, `justify-self: start`) reads as Left,
 * which is where it is still drawn.
 */
export function readChildPlace(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  items?: ParentItems
): ChildPlace | undefined {
  const role = roleOf(parent, "width", tiers.flow);
  if (!placedHere(tiers, editing, role)) return undefined;
  const width = readChildSize(tiers, editing, parent, "width", items);
  if (width.choice !== "fit" && width.choice !== "fixed") return undefined;
  const values = tiers.inForce(editing);
  // Inline auto margins place a block first, under a flex column or a Grid
  // too, where they outrank its self-alignment. They are the block's own
  // sides, and its self-alignment's are the parent's.
  const margins = marginSide(values);
  if (margins !== undefined) return placeOfSide(margins, ownRtl(tiers));
  const self =
    role === "flow"
      ? undefined
      : role === "inline"
        ? values.justifySelf
        : values.alignSelf;
  const side = selfSide(self);
  if (side === undefined) return "parent";
  if (side === "left" || side === "right") return side;
  // `self-start` and `self-end` name the block's own sides, the rest the
  // parent's.
  const own = self?.startsWith("self-") === true;
  return placeOfSide(side, own ? ownRtl(tiers) : selfRtl(tiers));
}

/**
 * What an Align choice writes, for its hover hint: every property it places
 * by, a cleared one at its default, so the parent's choice reads as the
 * clear it is rather than as nothing. Derived from the same writes the
 * choice makes from the block's values at the edited device.
 */
export function childPlaceHint(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  place: ChildPlace
): LayoutWrite[] {
  const role = roleOf(parent, "width", tiers.flow);
  if (role === null || !placeable(role, tiers.flow)) return [];
  const values = tiers.inForce(editing);
  const writes = {
    ...placeWrites(role, place, values, tiers),
    ...fitKept(tiers, editing, parent, role),
  };
  // In a Stack's flow both margins, as the choice leaves them: a margin it
  // doesn't write is the author's, and stays.
  const shown: readonly LayoutProperty[] =
    role === "flow"
      ? INLINE_MARGINS
      : (Object.keys(writes) as LayoutProperty[]);
  return shown.map(property => ({
    device: "",
    property,
    value:
      (property in writes ? writes[property] : values[property]) ??
      RESET[property],
  }));
}

/** The writes an Align choice makes at the edited device. */
export function planChildPlace(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  place: ChildPlace
): LayoutWrite[] {
  const role = roleOf(parent, "width", tiers.flow);
  if (role === null || !placedHere(tiers, editing, role)) return [];
  const writes = {
    ...placeWrites(role, place, tiers.inForce(editing), tiers),
    ...fitKept(tiers, editing, parent, role),
  };
  return [
    ...childWrites(tiers, editing, writes, undefined),
    ...(role === "flow" ? smallerPlacesKept(tiers, editing, writes) : []),
  ];
}

/**
 * What keeps a Fit block Fit once Align no longer sizes it: a block stored
 * with an automatic width and a self-alignment (the old left pin) is Fit
 * only by that alignment, and would stretch to Fill under a parent that
 * stretches once it's cleared. It gets Fit's own width.
 */
function fitKept(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  role: AxisRole
): ChoiceWrites {
  if (role === "flow" || !automatic(tiers.inForce(editing).width)) return {};
  return readChildSize(tiers, editing, parent, "width").choice === "fit"
    ? roleWrites(role, "width").fit
    : {};
}

/**
 * Whether a device's own values place the block: an auto margin, a
 * self-alignment, or a margin of 0 (in any unit) on a side where an auto would be in force
 * without it (a wider device's, or a shared style's beneath), read as
 * `settled` reads what survives a clear. That 0 is what the parent's choice
 * writes there to undo the auto, and nothing stored tells it from a 0 typed
 * in Spacing; either one already moved the block at this device, so both
 * count. Any other margin is spacing.
 */
export function ownPlace(tiers: LayoutTiers, device: string): boolean {
  const own = tiers.own(device);
  return (
    INLINE_MARGINS.some(
      side =>
        own[side] === "auto" ||
        (zeroLength(own[side]) && surviving(tiers, device)[side] === "auto")
    ) ||
    own.alignSelf !== undefined ||
    own.justifySelf !== undefined
  );
}

/** A zero length in any unit, as Spacing may store one: `0`, `0px`, `0.0rem`. */
function zeroLength(value: string | undefined): boolean {
  return value !== undefined && /^[+-]?(0+\.?0*|\.0+)([a-z]+|%)?$/i.test(value);
}

/**
 * What keeps a smaller device's own place in a Stack's flow when a wider
 * one's changes. An auto margin set at the wider device reaches every
 * smaller one, and a cleared one stops reaching it; where one holds its
 * own place (an auto margin, or a self-alignment where it lays out as a
 * flex column or a Grid, which an auto margin outranks, or a 0 undoing a
 * wider auto), either would move the block there. That device keeps each
 * side as it had it.
 */
function smallerPlacesKept(
  tiers: LayoutTiers,
  editing: string,
  writes: ChoiceWrites
): LayoutWrite[] {
  const kept: LayoutWrite[] = [];
  for (const device of tiers.order.slice(tiers.order.indexOf(editing) + 1)) {
    if (!ownPlace(tiers, device)) continue;
    const own = tiers.own(device);
    const before = tiers.inForce(device);
    for (const side of INLINE_MARGINS) {
      // A side the wider device changes and this one doesn't store: it
      // keeps what it had, an auto it relied on as well as a margin.
      if (!(side in writes) || own[side] !== undefined) continue;
      if (writes[side] === before[side]) continue;
      kept.push({ device, property: side, value: before[side] ?? RESET[side] });
    }
  }
  return kept;
}

/** Whether a length is the automatic one, which no choice sets. */
function automatic(value: string | undefined): boolean {
  return value === undefined || value === "auto";
}

/** Whether a self-alignment leaves the block stretched, as by default. */
function stretched(value: string | undefined): boolean {
  return (
    value === undefined ||
    value === "auto" ||
    value === "normal" ||
    value === "stretch"
  );
}

/** Whether a self-alignment puts the block at its start. */
function atStart(value: string | undefined): boolean {
  return value === "start" || value === "flex-start" || value === "self-start";
}

/**
 * A size across the parent's axis: set, at the start, or stretched. An
 * automatic self-alignment takes the parent's for its items: under one that
 * doesn't stretch (centred, at the end) an automatic size is neither filled
 * nor at its start, so it reads as Custom. A size of its own is Fixed there
 * still: Fixed leaves the alignment to the parent.
 */
function crossSize(
  size: string | undefined,
  ownSelf: string | undefined,
  items?: string,
  placed = false
): ChildSize {
  // Fit's own width, which keeps it to its content under a parent that
  // stretches; Align says where it sits.
  if (size === "fit-content") return fitContentSize(ownSelf, placed);
  const deferred = automaticSelf(ownSelf);
  const self = selfInForce(ownSelf, items);
  const chosen = choiceSelf(self, placed);
  if (!automatic(size) && (chosen || deferred)) return fixedOf(size);
  // A self-alignment no choice writes (centred, at the end) is Custom, so
  // its row stays drawn to say it.
  if (!chosen) return { choice: "custom" };
  return stretched(self) ? { choice: "fill" } : { choice: "fit" };
}

/**
 * A Fit width's own `fit-content`: Fit, unless its
 * self-alignment is one Align has no word for (a baseline), which stays
 * Custom so its row is drawn and the next choice doesn't clear it unseen.
 */
function fitContentSize(
  ownSelf: string | undefined,
  placed: boolean
): ChildSize {
  return choiceSelf(ownSelf, placed) || automaticSelf(ownSelf)
    ? { choice: "fit" }
    : { choice: "custom" };
}

/**
 * Whether a self-alignment is one a choice writes or Align reads: at the
 * start, stretched, or where Align is offered, centred or at the end (its
 * own or the parent's), a place Align reads back rather than a size no
 * choice writes.
 */
function choiceSelf(self: string | undefined, placed: boolean): boolean {
  return (
    atStart(self) || stretched(self) || (placed && selfSide(self) !== undefined)
  );
}

/** The self-alignment in force: the block's own, or the parent's it defers to. */
function selfInForce(
  ownSelf: string | undefined,
  items: string | undefined
): string | undefined {
  return automaticSelf(ownSelf) ? itemsSelf(items) : ownSelf;
}

/** A Fixed size, read back from a size that isn't automatic. */
function fixedOf(size: string | undefined): ChildSize {
  return { choice: "fixed", size: size ?? "" };
}

/** Whether a self-alignment defers to the parent's for its items. */
function automaticSelf(value: string | undefined): boolean {
  return value === undefined || value === "auto";
}

/** The parent's alignment for its items, as a self-alignment reads it. */
function itemsSelf(items: string | undefined): string | undefined {
  return items === undefined || items === "normal" || items === "legacy"
    ? undefined
    : items;
}

/** A basis of nothing, as Fill writes it and as it may be spelled. */
const ZERO_BASES: ReadonlySet<string> = new Set(["0", "0%", "0px"]);

/**
 * A size along a flex container's main axis: grown from nothing, its
 * content's, or set. Anything a choice doesn't write (a basis of its own, a
 * grow of 2) is Custom, so its rows stay drawn to say it.
 */
function mainSize(size: string | undefined, values: LayoutValues): ChildSize {
  if (grownFromNothing(values) && automatic(size)) return { choice: "fill" };
  if (!naturalOnMain(values)) return { choice: "custom" };
  // A Fit width set under a Stack (`fit-content`) is its content's here too.
  return automatic(size) || size === "fit-content"
    ? { choice: "fit" }
    : fixedOf(size);
}

/** Whether a block grows from nothing along the main axis, as Fill writes. */
function grownFromNothing(values: LayoutValues): boolean {
  return values.flexGrow === "1" && ZERO_BASES.has(values.flexBasis ?? "auto");
}

/** Whether a block takes its own size along the main axis: no grow, no basis. */
function naturalOnMain(values: LayoutValues): boolean {
  return (
    (values.flexGrow ?? "0") === "0" && (values.flexBasis ?? "auto") === "auto"
  );
}

/**
 * A flowing block's width: an automatic one fills the line for a block-level
 * box and fits the content of an inline-level one; 100% fills either.
 */
function flowSize(size: string | undefined, inline: boolean): ChildSize {
  if (size === "100%") return { choice: "fill" };
  if (automatic(size)) return { choice: inline ? "fit" : "fill" };
  return size === "fit-content" ? { choice: "fit" } : fixedOf(size);
}

/**
 * The choice a size reads as at the edited device, by the role it plays in
 * the parent's arrangement there. Under a Row stacked here, values a wider
 * device's Row choice wrote on the main axis (grow, shrink, a minimum) act
 * on the column's height and change nothing shown.
 */
export function readChildSize(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  axis: ChildAxis,
  items?: ParentItems
): ChildSize {
  const role = roleOf(parent, axis, tiers.flow);
  const values = tiers.inForce(editing);
  const size = values[SIZE_OF[axis].size];
  switch (role) {
    case null:
      return { choice: "custom" };
    case "flow":
      return flowSize(size, contentSized(tiers, editing));
    case "main":
      return mainSize(size, values);
    case "cross":
    case "block":
      return placedSize(
        size,
        values,
        values.alignSelf,
        items?.alignItems,
        axis === "width" && placeable(role, tiers.flow)
      );
    case "inline":
      return placedSize(
        size,
        values,
        values.justifySelf,
        items?.justifyItems,
        placeable(role, tiers.flow)
      );
  }
}

/**
 * A size across a flex column or a Grid, where Align places the block
 * (`placed`) or not. An inline auto margin, set in Spacing or kept from a
 * Stack's flow, keeps an automatic width from stretching under a parent that
 * stretches: the block is as wide as its content, and reads Fit, its place
 * read from that margin.
 */
function placedSize(
  size: string | undefined,
  values: LayoutValues,
  ownSelf: string | undefined,
  items: string | undefined,
  placed: boolean
): ChildSize {
  // Fit, as Fit's own width reads, unless its self-alignment is one Align has
  // no word for: that stays Custom, whatever the width.
  if (placed && automatic(size) && marginSide(values) !== undefined) {
    return fitContentSize(ownSelf, placed);
  }
  return crossSize(size, ownSelf, items, placed);
}

/** The alignment a parent gives its items, which its children defer to. */
export interface ParentItems {
  readonly alignItems?: string | undefined;
  readonly justifyItems?: string | undefined;
}

/**
 * What resets a size at the edited device, so it follows what lies beneath
 * again (a wider device's size, a shared style's): a clear of each property
 * the size's choices write that the target stores here, and, for the
 * width, of an inline margin Align or a choice put here: an auto one, or a
 * 0 undoing an auto beneath (as `ownPlace` reads it). Any other margin is
 * the author's spacing, and stays. Empty where nothing beneath would show
 * through, as at the widest device of a block wearing nothing: there a
 * choice is the block's own, changed by choosing another.
 */
export function planChildSizeReset(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  axis: ChildAxis
): LayoutWrite[] {
  if (roleOf(parent, axis, tiers.flow) === null) return [];
  const own = tiers.own(editing);
  const rows = new Set<LayoutProperty>([
    SIZE_OF[axis].size,
    ...childAxisRows(parent, axis, tiers.flow),
    // Align is drawn under Width, so its place is the width's to reset.
    ...(axis === "width" ? childPlaceRows(parent, tiers.flow) : []),
  ]);
  const beneath = surviving(tiers, editing);
  const held = [...rows].filter(
    property =>
      own[property] !== undefined &&
      (!(INLINE_MARGINS as readonly string[]).includes(property) ||
        own[property] === "auto" ||
        (zeroLength(own[property]) && beneath[property] === "auto"))
  );
  if (!held.some(property => beneath[property] !== undefined)) return [];
  return held.map(property => ({ device: editing, property, value: null }));
}

/** What resets Width at the edited device: {@link planChildSizeReset}. */
export function planChildWidthReset(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement
): LayoutWrite[] {
  return planChildSizeReset(tiers, editing, parent, "width");
}

/** The writes a Width choice makes: {@link planChildSize} for the width. */
export function planChildWidth(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement,
  choice: ChildFit,
  size?: string
): LayoutWrite[] {
  return planChildSize(tiers, editing, parent, "width", choice, size);
}

/** The writes a Height choice makes, under a Row or a Grid. */
export function planChildHeight(
  tiers: LayoutTiers,
  editing: string,
  choice: ChildFit,
  size?: string,
  parent: ParentArrangement = "row"
): LayoutWrite[] {
  return planChildSize(tiers, editing, parent, "height", choice, size);
}

/** The Width choice the block's values read as at the edited device. */
export function readChildWidth(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement
): ChildSize {
  return readChildSize(tiers, editing, parent, "width");
}

/** The Height choice the block's values read as, under a Row or a Grid. */
export function readChildHeight(
  tiers: LayoutTiers,
  editing: string,
  parent: ParentArrangement = "row"
): ChildSize {
  return readChildSize(tiers, editing, parent, "height");
}
