"use client";

/**
 * "Inside its parent": how a block takes its place in its parent, in plain
 * words. Width: Fill, Fit or Fixed, with the line that says what it does and
 * the CSS it writes on hover. A Fit or Fixed block also gets Align: where the
 * parent puts its blocks, or this block's own Left, Center or Right.
 *
 * A block's width is set here alone: Fixed draws its number under Width,
 * starting at the width the block is drawn at, and Size draws no Width
 * while this one reads a choice. A Button's Full width is Width's Fill.
 *
 * A line (a Divider) has no content to fit: it offers Fill and Fixed, and
 * reads Fill while its block defaults draw it across its parent.
 *
 * A block's height is set in Size alone, in every parent: under a Row or a
 * Grid, Size's Height offers the same Fill, Fit and Fixed
 * ({@link SizeHeightFields}), its own field drawn under them for Fixed.
 *
 * Read and written through `plain-layout` by the parent's arrangement at the
 * device being edited: a Row stacked here is a column, and offers no Height
 * choice.
 *
 * @module plain-parent-controls
 */
import { findNode } from "@nextlyhq/blocks-engine";
import { TooltipProvider } from "@nextlyhq/ui";
import {
  FoldHorizontal,
  FoldVertical,
  MoveHorizontal,
  MoveVertical,
  RotateCcw,
} from "lucide-react";
import * as React from "react";

import { blockLabel } from "../../panels/add/inserter";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import {
  childAxisRows,
  childPlaceHint,
  offersChildAxis,
  offersChildPlace,
  planChildPlace,
  planChildSize,
  planChildSizeReset,
  readChildPlace,
  readChildSize,
  type ChildAxis,
  type ChildFit,
  type ChildPlace,
  type ChildSize,
  type LayoutTiers,
  type LayoutValues,
  type LayoutWrite,
  type ParentArrangement,
  type ParentItems,
} from "../../styles/plain-layout";
import { useChoiceLine } from "../choice-line";
import { layoutWritesText } from "../code-hints";
import type { BlockFamily } from "../inspector-sections";
import { SegmentChoices } from "../segment-choices";
import { SettingSlot } from "../settings-filter";

import { FixedAcross, FixedDown } from "./icon-choice-field";
import { DraftInput, useApply, useLayoutTiers } from "./plain-layout-controls";
import { RenderedLengths } from "./rendered-lengths";
import {
  StyleTargetContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import type { ParentLayout, StyleSection } from "./style-inspector";

/** How the selected block's parent lays it out, lent by the Style panel. */
export const ParentArrangementContext: React.Context<ParentLayout | undefined> =
  React.createContext<ParentLayout | undefined>(undefined);

/**
 * What kind of block is selected ({@link blockFamilyOf}), lent by the Style
 * panel from its inspection; absent where it can't be told.
 */
export const BlockFamilyContext: React.Context<BlockFamily | undefined> =
  React.createContext<BlockFamily | undefined>(undefined);

/** What sizing a block in its parent reads by, where it is offered. */
interface ParentSizing {
  readonly parent: ParentArrangement;
  readonly tiers: LayoutTiers;
  readonly items: ParentItems;
  /** The parent block's name, as the Layers panel and Add panel give it. */
  readonly parentName: string;
  /** Whether the block is a line, which has no content to fit. */
  readonly line: boolean;
}

/**
 * The parent's arrangement, the block's values, and the alignment the parent
 * gives its items. The flow is the canvas's measured one: a writing mode
 * isn't a style a block stores, so a block's runs as its parent's does.
 * None where the parent isn't known or a shared style is edited.
 */
function useParentSizing(
  surroundings: StyleFieldSurroundings
): ParentSizing | undefined {
  const layout = React.useContext(ParentArrangementContext);
  const target = React.useContext(StyleTargetContext);
  const family = React.useContext(BlockFamilyContext);
  const tiers = useLayoutTiers(surroundings);
  if (layout === undefined || target.kind === "shared") return undefined;
  // The block whose box lays this one out: past a `display: contents`
  // parent, the ancestor the parent's place comes from.
  const holder =
    layout.nodeId === undefined
      ? undefined
      : findNode(surroundings.editor.document.nodes, layout.nodeId);
  // Align's Left and Right name the laying-out box's sides, by its own
  // direction, measured on the canvas; the block's stands in where it isn't.
  const parentDirection = surroundings.orientation?.parentDirection;
  return {
    parent: layout.arrangement,
    tiers:
      parentDirection === undefined
        ? tiers
        : { ...tiers, parentRtl: parentDirection === "rtl" },
    items: { alignItems: layout.alignItems, justifyItems: layout.justifyItems },
    // A block at the top of the page sits in the page itself.
    parentName: holder === undefined ? "Page" : blockLabel(holder.type),
    line: family === "line",
  };
}

/**
 * The width a line's block defaults give it: its parent's whole content
 * width, which a width of its own replaces.
 */
const LINE_WIDTH = "100%";

/**
 * A size as "Inside its parent" reads it: the table's answer
 * ({@link readChildSize}), but for a line's width. A line is drawn across
 * its parent by its block defaults' width, which the table would read as a
 * Fixed 100%: while that is the width in force it reads Fill, as it is
 * drawn, unless what else is set is no choice's (a basis of its own), which
 * stays Custom, and so does a Row's shrink of 0 left by a Fixed width,
 * under which the full width would push its neighbours out. Fit, a width
 * of its content, is no choice of a line's: one stored reads Custom, so its
 * row is drawn.
 */
function readSize(
  sizing: ParentSizing,
  editing: string,
  axis: ChildAxis
): ChildSize {
  const { tiers, parent, items } = sizing;
  if (!sizing.line || axis !== "width") {
    return readChildSize(tiers, editing, parent, axis, items);
  }
  if (tiers.inForce(editing).width === LINE_WIDTH) {
    const drawn = readChildSize(
      { ...tiers, inForce: device => widthless(tiers.inForce(device)) },
      editing,
      parent,
      axis,
      items
    );
    const held =
      tiers.inForce(editing).flexShrink === "0" &&
      childAxisRows(parent, axis, tiers.flow).includes("flexShrink");
    return drawn.choice === "custom" || held ? CUSTOM : { choice: "fill" };
  }
  const read = readChildSize(tiers, editing, parent, axis, items);
  return read.choice === "fit" ? CUSTOM : read;
}

const CUSTOM: ChildSize = { choice: "custom" };

/**
 * A size's choice as written for a line: Fill's clear of the width leaves
 * the defaults' full width in force, where the table would spell out an
 * automatic width over it (which draws a line with no content at nothing
 * under a parent that doesn't stretch it, a centered one or a Row). The
 * defaults count as nothing beneath, so the clear is enough; over a wider
 * device's width, Fill spells out the full width instead.
 */
function planLineSize(
  sizing: ParentSizing,
  editing: string,
  choice: ChildFit,
  size: string | undefined
): LayoutWrite[] {
  const { tiers, parent } = sizing;
  const beneath = tiers.beneath;
  const lineTiers: LayoutTiers =
    beneath === undefined
      ? tiers
      : {
          ...tiers,
          beneath: device => {
            const values = beneath(device);
            return values.width === LINE_WIDTH ? widthless(values) : values;
          },
        };
  return planChildSize(lineTiers, editing, parent, "width", choice, size).map(
    write =>
      choice === "fill" && write.property === "width" && write.value !== null
        ? { ...write, value: LINE_WIDTH }
        : write
  );
}

/** Values with no width of their own: what a line's other rows say. */
function widthless(values: LayoutValues): LayoutValues {
  const { width: _width, ...rest } = values;
  return rest;
}

/** The ids the settings search knows Width's and Height's choices by. */
export const CHILD_SIZE_IDS = {
  width: "child:width",
  height: "child:height",
} as const;

const CHOICES = ["fill", "fit", "fixed"] as const;
/** A line's Width choices: it has no content to fit. */
const LINE_CHOICES = ["fill", "fixed"] as const;
const CHOICE_LABELS = { fill: "Fill", fit: "Fit", fixed: "Fixed" } as const;

/**
 * Each choice drawn as a design tool draws a block's sizing, along its axis:
 * Fill reaching out to the edges, Fit drawn in to its content, Fixed a span
 * between two stops. Named by its words.
 */
const CHOICE_ICONS = {
  Width: { fill: MoveHorizontal, fit: FoldHorizontal, fixed: FixedAcross },
  Height: { fill: MoveVertical, fit: FoldVertical, fixed: FixedDown },
} as const;

/** The choices an axis offers a block of a family, as drawn. */
function axisChoices(
  axis: ChildAxis,
  family: BlockFamily | undefined
): readonly ChildFit[] {
  return axis === "width" && family === "line" ? LINE_CHOICES : CHOICES;
}

/**
 * An axis's choices in the words drawn, for a block of a family: what the
 * settings search finds the row by, so it offers what the row draws.
 */
export function axisChoiceWords(
  axis: ChildAxis,
  family: BlockFamily | undefined
): string[] {
  return axisChoices(axis, family).map(choice => CHOICE_LABELS[choice]);
}

/** What each Width choice does, in a line under the row. */
const WIDTH_LINES: Readonly<Record<ChildFit | "custom", string>> = {
  fill: "Takes the space it's given.",
  fit: "As wide as its content.",
  fixed: "A width you set.",
  custom: "Custom: set another way, in the rows below.",
};

/**
 * What each Height choice does. Its choices are drawn in Size, and what
 * makes it Custom beside its own height (an alignment, or a share of a Row
 * whose lines run down) is under "Inside its parent".
 */
const HEIGHT_LINES: Readonly<Record<ChildFit | "custom", string>> = {
  fill: "Takes the height it's given.",
  fit: "As tall as its content.",
  fixed: "A height you set.",
  custom: "Custom: set another way, under Inside its parent.",
};

/**
 * The size a Fixed choice starts from where none is set yet and the canvas
 * hasn't said how wide the block is drawn.
 */
const STARTING_SIZE = { width: "320px", height: "200px" } as const;

/**
 * The width a Fixed choice starts from: the block's width as the canvas
 * draws it, in whole pixels as people say a size, so choosing Fixed keeps
 * the block where it is. The fallback where it isn't drawn, or draws no
 * width of its own (an inline box reads `auto`).
 */
function startingWidth(drawn: string | undefined): string {
  const pixels =
    drawn?.endsWith("px") === true ? Number.parseFloat(drawn) : NaN;
  return Number.isFinite(pixels) && pixels > 0
    ? `${Math.round(pixels)}px`
    : STARTING_SIZE.width;
}

/** What one axis offers: its choices' writes, and how a choice is planned. */
interface Axis {
  readonly name: "Width" | "Height";
  readonly choices: readonly ChildFit[];
  readonly lines: Readonly<Record<ChildFit | "custom", string>>;
  readonly size: ChildSize;
  readonly start: string;
  readonly plan: (choice: ChildFit, size?: string) => LayoutWrite[];
}

/**
 * Width at the top of "Inside its parent", and Align under it. Nothing where
 * the parent isn't known (a shared style is worn wherever its blocks sit):
 * the section's rows say what is set. Height is Size's
 * ({@link SizeHeightFields}).
 */
export function InsideParentFields({
  surroundings,
  widthField,
}: {
  surroundings: StyleFieldSurroundings;
  /**
   * Size's own Width field (units, variables, saved values, its reset),
   * drawn under Width while Width reads Fixed or Custom: the one place a
   * block's width is typed. See {@link widthFieldPlace}.
   */
  widthField?: React.ReactNode;
}): React.JSX.Element | null {
  const sizing = useParentSizing(surroundings);
  const target = React.useContext(StyleTargetContext);
  const apply = useApply(surroundings, target);
  const drawn = React.useContext(RenderedLengths).width;
  if (sizing === undefined) return null;
  const { parent, tiers, items, parentName } = sizing;
  const editing = surroundings.breakpoint;
  const width = axisOf(sizing, editing, "width", drawn);
  // Where a Fit or Fixed block sits: none while it fills, or under a Row,
  // whose Spread places its blocks.
  const sized = width.size.choice === "fit" || width.size.choice === "fixed";
  const place =
    sized && offersChildPlace(parent, tiers.flow)
      ? readChildPlace(tiers, editing, parent, items)
      : undefined;
  return (
    <div className="nx-inside-parent" data-control="inside-parent">
      <SettingSlot tab="style" ids={WIDTH_SLOT_IDS}>
        <AxisRow
          axis={width}
          apply={apply}
          field={widthField}
          reset={axisReset(
            planChildSizeReset(tiers, editing, parent, "width"),
            `Reset Width at ${surroundings.editing.labelOf(editing)}`,
            apply
          )}
        />
        {place === undefined ? null : (
          <PlaceRow
            place={place}
            parentName={parentName}
            hint={choice => childPlaceHint(tiers, editing, parent, choice)}
            onChoose={choice =>
              apply(planChildPlace(tiers, editing, parent, choice))
            }
          />
        )}
      </SettingSlot>
    </div>
  );
}

/**
 * Whether the block's sections can draw Height's Fill / Fit / Fixed: Size
 * has its Height row to draw them in, and "Inside its parent" the rows they
 * write, where a value no choice writes is shown and changed. A block
 * offering only one of the two draws its plain Height, and its rows stay
 * in view. The one answer the Style tab draws by
 * ({@link HeightChoicesOffered}) and the settings search files Height's
 * choices by.
 */
export function offersHeightChoices(
  sections: readonly StyleSection[]
): boolean {
  return (
    sections.some(section => section.key === "inside-parent") &&
    sections.some(
      section =>
        section.key === "size" &&
        section.properties.some(property => property.property === "height")
    )
  );
}

/**
 * {@link offersHeightChoices} for the selected block's sections, lent by the
 * Style tab to Size's Height and to the rows its choices draw.
 */
export const HeightChoicesOffered: React.Context<boolean> =
  React.createContext<boolean>(true);

/**
 * Size's Height: under a Row or a Grid (a Row not stacked at the edited
 * device), Fill, Fit and Fixed, writing round one's mapping for that parent,
 * with Size's own Height field (`field`) drawn under them while Height reads
 * Fixed or Custom; elsewhere the field alone, as a plain value. One row in
 * the settings search ({@link HEIGHT_SLOT_IDS}), drawn by the Style tab's
 * Size section in place of the field.
 */
export function SizeHeightFields({
  surroundings,
  field,
}: {
  surroundings: StyleFieldSurroundings;
  /** Size's own Height field: units, variables, saved values, its reset. */
  field: React.ReactNode;
}): React.JSX.Element {
  const sizing = useParentSizing(surroundings);
  const target = React.useContext(StyleTargetContext);
  const apply = useApply(surroundings, target);
  const offered = React.useContext(HeightChoicesOffered);
  if (
    sizing === undefined ||
    axisFieldPlace(
      undefined,
      offered && offersChildAxis(sizing.parent, "height", sizing.tiers.flow)
    ) === "alone"
  ) {
    return <>{field}</>;
  }
  const { parent, tiers } = sizing;
  const editing = surroundings.breakpoint;
  return (
    <div className="nx-inside-parent" data-control="size-height">
      <AxisRow
        axis={axisOf(sizing, editing, "height")}
        apply={apply}
        field={field}
        reset={axisReset(
          planChildSizeReset(tiers, editing, parent, "height"),
          `Reset Height at ${surroundings.editing.labelOf(editing)}`,
          apply
        )}
      />
    </div>
  );
}

/** One size's axis, by the role it plays in the parent here. */
function axisOf(
  sizing: ParentSizing,
  editing: string,
  axis: ChildAxis,
  drawnWidth?: string
): Axis {
  const { tiers, parent } = sizing;
  const width = axis === "width";
  return {
    name: width ? "Width" : "Height",
    choices: axisChoices(axis, sizing.line ? "line" : undefined),
    lines: width ? WIDTH_LINES : HEIGHT_LINES,
    size: readSize(sizing, editing, axis),
    start: width ? startingWidth(drawnWidth) : STARTING_SIZE.height,
    plan: (choice, size) =>
      width && sizing.line
        ? planLineSize(sizing, editing, choice, size)
        : planChildSize(tiers, editing, parent, axis, choice, size),
  };
}

/** A reset of an axis at the edited device: what it is called, what it does. */
interface AxisReset {
  /** Its accessible name, which says the device it clears. */
  readonly name: string;
  readonly clear: () => void;
}

/**
 * An axis's reset at the edited device, where something beneath would show
 * through once its values here are gone; none otherwise. It stands where a
 * style field's reset does, so the author can make a device follow the
 * wider one again, which no choice does.
 */
function axisReset(
  writes: readonly LayoutWrite[],
  name: string,
  apply: (writes: readonly LayoutWrite[]) => void
): AxisReset | undefined {
  if (writes.length === 0) return undefined;
  return { name, clear: () => apply(writes) };
}

/**
 * Width's slot in the settings search: its choices by their id, and the
 * Width field drawn under them by the width's own, so a search or "Only
 * changed" that keeps either keeps the row.
 */
const WIDTH_SLOT_IDS: readonly string[] = [CHILD_SIZE_IDS.width, "width"];

/**
 * Size's Height row in the settings search: its choices by their id and its
 * field by the height's own, filed in Size by the index, so a search or
 * "Only changed" that keeps either keeps the row, choices or field.
 */
export const HEIGHT_SLOT_IDS: readonly string[] = [
  CHILD_SIZE_IDS.height,
  "height",
];

/**
 * One axis: its three choices, the line under them, and Fixed's size: the
 * axis's own field where one is given (Size's Width or Height), drawn while
 * it reads Fixed or Custom, else a plain size box while it reads Fixed.
 */
function AxisRow({
  axis,
  apply,
  reset,
  field,
}: {
  axis: Axis;
  apply: (writes: readonly LayoutWrite[]) => void;
  reset?: AxisReset | undefined;
  field?: React.ReactNode;
}): React.JSX.Element {
  const labelId = React.useId();
  const { size } = axis;
  const fixed = size.choice === "fixed" ? size.size : undefined;
  // The field stays drawn while it is being typed in: a number on its way
  // to another (100 of 100.5%) can read as Fill and would take the field,
  // and the text being typed, from under the author.
  const [typing, setTyping] = React.useState(false);
  const fieldShown =
    field !== undefined &&
    (typing || axisFieldPlace(size.choice, true) === "under-choices");
  const writes = {
    fill: layoutWritesText(axis.plan("fill")),
    fit: layoutWritesText(axis.plan("fit")),
    fixed: layoutWritesText(axis.plan("fixed", fixed ?? axis.start)),
  };
  // A choice's line shows once the author makes it, until another block is
  // selected; Custom's says what is in force, so it always shows.
  const line = useChoiceLine();
  const explained = size.choice === "custom" || line.shown;
  return (
    <div className="nx-inside-parent__axis">
      <div className="nx-inspector__field">
        <span className="nx-inspector__field-name" id={labelId}>
          {axis.name}
        </span>
        <SegmentChoices
          options={axis.choices}
          on={size.choice === "custom" ? undefined : size.choice}
          labels={CHOICE_LABELS}
          icons={CHOICE_ICONS[axis.name]}
          labelId={labelId}
          writes={writes}
          summaries={axis.lines}
          onChoose={choice => {
            line.chose();
            apply(
              axis.plan(
                choice,
                choice === "fixed" ? (fixed ?? axis.start) : undefined
              )
            );
          }}
        />
        {/* The field carries its own reset while it is drawn: one reset
            per row. */}
        {fieldShown ? null : <AxisResetButton reset={reset} />}
      </div>
      {explained ? (
        <p className="nx-inspector__note" data-choice-line="">
          {axis.lines[size.choice]}
        </p>
      ) : null}
      {fieldShown ? (
        // Size's own field, its label and where its value comes from as it
        // draws them there.
        <div
          className="nx-inside-parent__field"
          onFocus={() => setTyping(true)}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setTyping(false);
            }
          }}
        >
          {field}
        </div>
      ) : (
        <FixedSizeBox axis={axis} fixed={fixed} apply={apply} />
      )}
    </div>
  );
}

/** An axis's reset at the edited device, drawn as a style field's is. */
function AxisResetButton({
  reset,
}: {
  reset: AxisReset | undefined;
}): React.JSX.Element | null {
  if (reset === undefined) return null;
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content="Reset">
        <button
          type="button"
          className="nx-style-inspector__breakpoint-action"
          data-action="reset"
          onClick={reset.clear}
          aria-label={reset.name}
        >
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}

/** A plain box for a Fixed size, where the axis has no field of its own. */
function FixedSizeBox({
  axis,
  fixed,
  apply,
}: {
  axis: Axis;
  fixed: string | undefined;
  apply: (writes: readonly LayoutWrite[]) => void;
}): React.JSX.Element | null {
  const sizeId = React.useId();
  if (fixed === undefined) return null;
  return (
    <div className="nx-inspector__field">
      <label className="nx-inspector__field-name" htmlFor={sizeId}>
        {`${axis.name} set`}
      </label>
      <DraftInput
        id={sizeId}
        value={fixed}
        placeholder={axis.start}
        onCommit={text => {
          const typed = text.trim();
          if (typed !== "") apply(axis.plan("fixed", typed));
        }}
      />
    </div>
  );
}

const PLACES = ["parent", "left", "center", "right"] as const;

/** Align's name and its own choices, as the row and the settings search say them. */
export const ALIGN_WORDS = {
  name: "Align",
  choices: { left: "Left", center: "Center", right: "Right" },
} as const;

/**
 * Align, under a Fit or Fixed Width: the parent's place first, named after
 * the parent ("Section's"), then this block's own Left, Center and Right,
 * each with the CSS it writes on hover.
 */
function PlaceRow({
  place,
  parentName,
  hint,
  onChoose,
}: {
  place: ChildPlace;
  parentName: string;
  hint: (choice: ChildPlace) => LayoutWrite[];
  onChoose: (choice: ChildPlace) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  const labels = { parent: `${parentName}'s`, ...ALIGN_WORDS.choices };
  const writes = {
    parent: layoutWritesText(hint("parent")),
    left: layoutWritesText(hint("left")),
    center: layoutWritesText(hint("center")),
    right: layoutWritesText(hint("right")),
  };
  // Its name above its four choices, which take the panel's whole width: the
  // parent's name ("Section's") beside the label column squeezed the label.
  return (
    <div className="nx-inspector__field nx-inspector__field--stacked">
      <span className="nx-inspector__field-name" id={labelId}>
        {ALIGN_WORDS.name}
      </span>
      <SegmentChoices
        options={PLACES}
        on={place}
        labels={labels}
        labelId={labelId}
        writes={writes}
        onChoose={onChoose}
      />
    </div>
  );
}

/**
 * The rows a block's share of a flex line is set by. The choices of the
 * size along the line write them in a Row (Width's, or Height's where lines
 * run down the screen), and they stay in view under "Inside its parent" all
 * the same: Grow, Shrink and Starting size say how the share is made, and a
 * value typed there that no choice writes reads that size as Custom.
 */
const SHARE_ROWS: ReadonlySet<string> = new Set([
  "flexGrow",
  "flexShrink",
  "flexBasis",
]);

/**
 * The rows Width and Height draw in plain words while each reads as a
 * choice: they leave the raw rows, as Arrange's do, and come back while that
 * axis reads Custom. A block's share of a Row stays in view whichever size
 * runs along it ({@link SHARE_ROWS}). None where neither is drawn, as in a
 * style edited on its own. Where the width itself is drawn is
 * {@link widthFieldPlace}'s.
 */
export function useDrawnChildRows(
  surroundings: StyleFieldSurroundings
): ReadonlySet<string> {
  const sizing = useParentSizing(surroundings);
  // Height's choices are drawn only where the block can draw them; else its
  // rows stay raw rows.
  const heightOffered = React.useContext(HeightChoicesOffered);
  if (sizing === undefined) return NONE;
  const { parent, tiers } = sizing;
  const editing = surroundings.breakpoint;
  const drawn = new Set<string>();
  const axes = heightOffered
    ? (["width", "height"] as const)
    : (["width"] as const);
  for (const axis of axes) {
    if (!offersChildAxis(parent, axis, tiers.flow)) continue;
    if (readSize(sizing, editing, axis).choice === "custom") continue;
    for (const row of childAxisRows(parent, axis, tiers.flow)) {
      if (!SHARE_ROWS.has(row)) drawn.add(row);
    }
  }
  return drawn;
}

/**
 * Where an axis's own field (Size's Width or Height) is drawn beside its
 * Fill / Fit / Fixed choices:
 *
 * - `alone`, as a plain value field, where no choices are drawn for the
 *   axis: no parent is known, or the parent offers none (a Height under a
 *   Stack);
 * - `under-choices` while the axis reads Fixed or Custom, or before it has
 *   been read: the one place its size is typed;
 * - `none` while it reads Fill or Fit, whose choice is the size.
 *
 * The one answer both axes draw by, and Width's place in the settings
 * search ({@link widthFieldPlace}) is derived from.
 */
export function axisFieldPlace(
  choice: ChildSize["choice"] | undefined,
  drawsChoices: boolean
): FieldPlace {
  if (!drawsChoices) return "alone";
  return choice === "fill" || choice === "fit" ? "none" : "under-choices";
}

/** Where an axis's own field is drawn: see {@link axisFieldPlace}. */
export type FieldPlace = "alone" | "under-choices" | "none";

/**
 * Where a block's Width field (Size's `width` row) is drawn, in sections:
 * {@link axisFieldPlace} for the width, whose choices are drawn under
 * "Inside its parent":
 *
 * - `size`, in Size, where "Inside its parent" draws no Width: no parent is
 *   known (a style edited on its own, a component's top block) or the block
 *   has no "Inside its parent" section;
 * - `inside-parent`, under Width there;
 * - `none` while Width reads Fill or Fit.
 *
 * The one answer the Style tab draws by and the settings search keeps by,
 * so a search finds the field where it is drawn.
 */
export function widthFieldPlace(
  choice: ChildSize["choice"] | undefined,
  drawsWidth: boolean
): WidthPlace {
  return WIDTH_PLACES[axisFieldPlace(choice, drawsWidth)];
}

const WIDTH_PLACES: Readonly<Record<FieldPlace, WidthPlace>> = {
  alone: "size",
  "under-choices": "inside-parent",
  none: "none",
};

/** Where a block's Width field is drawn: see {@link widthFieldPlace}. */
export type WidthPlace = "size" | "inside-parent" | "none";

/**
 * Where the selected block's Width field is drawn, read as "Inside its
 * parent" reads its Width; `hasSection` says whether the block has that
 * section to draw it in.
 */
export function useWidthPlace(
  surroundings: StyleFieldSurroundings,
  hasSection: boolean
): WidthPlace {
  const sizing = useParentSizing(surroundings);
  if (sizing === undefined) return widthFieldPlace(undefined, false);
  return widthFieldPlace(
    readSize(sizing, surroundings.breakpoint, "width").choice,
    hasSection
  );
}

/**
 * A Button's Full width as Width's Fill: on while Width reads Fill, turned
 * on by choosing Fill and off by choosing Fit, the block's own width, so the
 * switch and Width always agree. `undefined` where Width isn't drawn (a
 * style edited on its own), whose Full width sets the width itself.
 */
export function useFullWidth(
  surroundings: StyleFieldSurroundings
): FullWidth | undefined {
  const sizing = useParentSizing(surroundings);
  const target = React.useContext(StyleTargetContext);
  const apply = useApply(surroundings, target);
  if (sizing === undefined) return undefined;
  const width = axisOf(sizing, surroundings.breakpoint, "width");
  return {
    on: width.size.choice === "fill",
    writes: layoutWritesText(width.plan("fill")),
    turn: on => apply(width.plan(on ? "fill" : "fit")),
  };
}

/** Full width, read and written as Width's Fill. */
export interface FullWidth {
  /** Whether Width reads Fill. */
  readonly on: boolean;
  /** The CSS Fill writes in this parent, for the switch's hover hint. */
  readonly writes: string;
  /** Fill when turned on, Fit when off. */
  readonly turn: (on: boolean) => void;
}

const NONE: ReadonlySet<string> = new Set();
