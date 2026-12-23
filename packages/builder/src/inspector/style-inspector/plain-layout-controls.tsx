"use client";

/**
 * A container's Arrange in Style › Layout: Stack, Row or Grid in plain words,
 * the CSS each writes shown small under it, and the rows each offers.
 *
 * Read back and written through `plain-layout`, by the arrangement in force
 * at the device being edited, at the edited target and state, through the
 * same write path as every Style control: one undoable step per change.
 *
 * @module plain-layout-controls
 */
import {
  BASE_BREAKPOINT,
  findNode,
  getBlock,
  isTokenRef,
  tokenCustomProperty,
  type BreakpointSet,
  type NodeStyles,
  type StyleState,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { Input, Switch } from "@nextlyhq/ui";
import { Columns3, Grid2x2, Rows3 } from "lucide-react";
import * as React from "react";

import { offeredTiers } from "../../canvas/canvas-width";
import { chainedStyleOp, COLUMNS_ROW } from "../../canvas/columns-layout";
import { GAP_WORDS } from "../../glossary/words";
import type { EditorState } from "../../store/editor-state";
import { compiledViewportOrder } from "../../styles/breakpoints";
import {
  LAYOUT_CSS_NAMES,
  LAYOUT_PROPERTIES,
  layoutAddress,
  normalBeneath,
  ownCascade,
  planAlign,
  planArrange,
  planColumns,
  planPlain,
  planReverse,
  planRows,
  mainStartPoint,
  planSpread,
  planStackOn,
  planWrap,
  readArrange,
  readSpace,
  spreadAxis,
  unusedSettings,
  type AlignPoint,
  type AlignX,
  type AlignY,
  type LayoutProperty,
  type LayoutTiers,
  type LayoutValues,
  type GridColumns,
  type LayoutWrite,
  type PlainFlow,
  type PlainArrange,
  type Spread,
} from "../../styles/plain-layout";
import {
  sharedStyleChange,
  type SharedStyleChange,
} from "../../styles/shared-style-target";
import type { SideOrientation } from "../../styles/side-orientation";
import { readStyleValue, type StyleAddress } from "../../styles/style-values";
import { useChoiceLine } from "../choice-line";
import { layoutWritesText } from "../code-hints";
import { CssHint } from "../css-hint";
import { useCssNames } from "../css-names-context";
import { FieldRow } from "../field-row";
import { SegmentChoices } from "../segment-choices";

import { alignGridKey } from "./align-grid-key";
import { GapOverridesLine } from "./gap-overrides";
import { IconChoices } from "./icon-choice-field";
import { spreadIcon } from "./style-alignment-icons";
import {
  AppliedAtTier,
  BeneathAtTier,
  StyleTargetContext,
  TokenPrefixContext,
  TypesLiveContext,
  type CascadeAt,
  type ProvenanceOf,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import type { InspectedStyleProperty } from "./style-inspector";
import { StylePropertyFields } from "./style-property-fields";
import type { StyleTarget } from "./style-target";

/**
 * The devices the switcher offers, widest (the base) first: of two at one
 * width the one the browser lets win, so a write lands where it applies.
 */
function deviceOrder(breakpoints: BreakpointSet | undefined): string[] {
  return [BASE_BREAKPOINT, ...offeredTiers(breakpoints).map(tier => tier.id)];
}

/** The edited target's styles: the block's, or the shared style's. */
function stylesOf(
  target: StyleTarget,
  surroundings: StyleFieldSurroundings
): NodeStyles | undefined {
  if (target.kind === "shared") return target.style.styles;
  return findNode(surroundings.editor.document.nodes, surroundings.nodeId)
    ?.styles;
}

/** What the target stores at one device, as text. */
function ownAt(
  styles: NodeStyles | undefined,
  state: StyleState,
  device: string
): LayoutValues {
  const values: Partial<Record<LayoutProperty, string>> = {};
  for (const property of LAYOUT_PROPERTIES) {
    // Stored where `layoutAddress` says: a margin side within `margin`.
    const value = readStyleValue(styles, {
      state,
      breakpoint: device,
      ...layoutAddress(property),
    });
    if (typeof value === "string") values[property] = value;
    // A variable or token set here is a value too: kept as written, so a
    // control knows the property holds one.
    else if (value !== undefined) values[property] = JSON.stringify(value);
  }
  return values;
}

/** What the cascade applies to the block at a device, property by property. */
function appliedInForce(applied: CascadeAt): (device: string) => LayoutValues {
  return device => {
    const values: Partial<Record<LayoutProperty, string>> = {};
    for (const property of LAYOUT_PROPERTIES) {
      const answer = applied(device, LAYOUT_CSS_NAMES[property] ?? property);
      if (answer !== undefined) values[property] = answer.value;
    }
    return values;
  };
}

/**
 * What is in force and stored at each device. A block reads what the cascade
 * applies to it there (its own values over a shared style it wears and its
 * block's defaults); a shared style reads its own values, which are what its
 * Arrange writes.
 */
function layoutTiers(
  surroundings: StyleFieldSurroundings,
  target: StyleTarget,
  cascade: { applied: CascadeAt | undefined; beneath: CascadeAt | undefined }
): LayoutTiers {
  const order = deviceOrder(surroundings.breakpoints);
  const styles = stylesOf(target, surroundings);
  const own = (device: string) => ownAt(styles, surroundings.state, device);
  const normal = (device: string) => ownAt(styles, "base", device);
  const block = target.kind === "block";
  const inForce =
    block && cascade.applied !== undefined
      ? appliedInForce(cascade.applied)
      : ownCascade(
          compiledViewportOrder(surroundings.breakpoints),
          own,
          normal
        );
  const beneath = beneathOf({
    order: compiledViewportOrder(surroundings.breakpoints),
    normal,
    atState: surroundings.state !== "base",
    cascade: block ? cascade.beneath : undefined,
  });
  return {
    order,
    cascadeOrder: compiledViewportOrder(surroundings.breakpoints),
    own,
    inForce,
    ...(beneath === undefined ? {} : { beneath }),
    flow: flowOf(surroundings.orientation),
  };
}

/**
 * What lies beneath the target's own values at a device: for a block, what
 * the cascade applies without its declarations; at an interaction state, the
 * target's own Normal values too, which a value cleared at the state leaves.
 */
function beneathOf({
  order,
  normal,
  atState,
  cascade,
}: {
  order: readonly string[];
  normal: (device: string) => LayoutValues;
  atState: boolean;
  cascade: CascadeAt | undefined;
}): ((device: string) => LayoutValues) | undefined {
  const others = cascade === undefined ? undefined : appliedInForce(cascade);
  const ownNormal = atState ? normalBeneath(order, normal) : undefined;
  if (others === undefined) return ownNormal;
  if (ownNormal === undefined) return others;
  return device => ({ ...others(device), ...ownNormal(device) });
}

/** The container's flow, as the canvas measured it; left to right if not. */
function flowOf(orientation: SideOrientation | undefined): PlainFlow {
  return {
    writingMode: orientation?.writingMode ?? "horizontal-tb",
    rtl: orientation?.direction === "rtl",
  };
}

/** The properties each arrangement draws in plain words. */
const DRAWN_BY: Readonly<
  Record<"stack" | "row" | "grid", ReadonlySet<string>>
> = {
  stack: new Set([
    "display",
    "flexDirection",
    "justifyContent",
    "alignItems",
    "gap",
    "rowGap",
    "columnGap",
  ]),
  row: new Set([
    "display",
    "flexDirection",
    "flexWrap",
    "justifyContent",
    "alignItems",
    "gap",
    "rowGap",
    "columnGap",
  ]),
  grid: new Set([
    "display",
    "gridTemplateColumns",
    "gridTemplateRows",
    "justifyItems",
    "alignItems",
    "gap",
    "rowGap",
    "columnGap",
  ]),
};

/**
 * Whether a layout property's raw row is left out under the arrangement in
 * force: drawn there in plain words, or holding nothing. One it doesn't draw
 * that holds a value still in effect (a Grid's `justify-content`) stays a raw
 * row, so no value in force is out of reach; one that no longer applies is
 * said in the "aren't used" line instead.
 */
export function arrangedAway(
  property: {
    readonly property: string;
    readonly set: boolean;
    readonly applies: boolean;
  },
  mode: "stack" | "row" | "grid"
): boolean {
  if (!ARRANGED_PROPERTIES.has(property.property)) return false;
  if (DRAWN_BY[mode].has(property.property)) return true;
  return !(property.set && property.applies);
}

/**
 * The properties Arrange draws in plain words, out of the raw rows: what it
 * writes, which "Find a setting" finds it by and counts it set by.
 */
export const ARRANGED_PROPERTIES: ReadonlySet<string> = new Set([
  "display",
  "flexDirection",
  "flexWrap",
  "justifyContent",
  "alignItems",
  "justifyItems",
  "gap",
  "rowGap",
  "columnGap",
  "gridTemplateColumns",
  "gridTemplateRows",
]);

/** Whether a block's Layout is drawn by Arrange: a container, not Columns. */
export function arrangesLayout(blockType: string | undefined): boolean {
  return blockType !== COLUMNS_ROW;
}

/**
 * The writes made, as one step: an op through the block's write path, or
 * one change to the shared style being edited.
 */
/** The layout properties the catalog stores as numbers: a flex share. */
const NUMBER_PROPERTIES: ReadonlySet<string> = new Set([
  "flexGrow",
  "flexShrink",
]);

/** A planned value as the catalog stores it: a number where it is one. */
function storedForm(
  property: string,
  value: string | null
): string | number | null {
  if (value === null || !NUMBER_PROPERTIES.has(property)) return value;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}

export function useApply(
  surroundings: StyleFieldSurroundings,
  target: StyleTarget
): (writes: readonly LayoutWrite[]) => void {
  const { editor, nodeId, state, policy } = surroundings;
  return writes => {
    if (writes.length === 0) return;
    const steps = writes.map(write => ({
      // Written where it is read (`layoutAddress`): a margin side within
      // `margin`, any other property as its own.
      address: {
        state,
        breakpoint: write.device,
        ...layoutAddress(write.property),
      },
      value: storedForm(write.property, write.value),
    }));
    if (target.kind === "shared") {
      if (target.readOnly !== undefined) return;
      void target.write(
        combined(
          steps.map(step => sharedStyleChange(step.address, step.value, policy))
        )
      );
      return;
    }
    const node = findNode(editor.document.nodes, nodeId);
    if (node === undefined) return;
    const op = chainedStyleOp(node, steps);
    if (op !== null) editor.apply(op);
  };
}

/** Several changes to a shared style as one, undone as one. */
function combined(changes: readonly SharedStyleChange[]): SharedStyleChange {
  return Object.assign(
    (styles: NodeStyles) => {
      let current = styles;
      let wrote = false;
      for (const change of changes) {
        const write = change(current);
        if (write.kind === "refused") return write;
        if (write.kind === "write") {
          current = write.styles;
          wrote = true;
        }
      }
      return wrote
        ? { kind: "write" as const, styles: current }
        : { kind: "unchanged" as const };
    },
    {
      invert: (before: NodeStyles) => {
        // Each change undone in reverse, each from the styles it was applied to.
        const states: NodeStyles[] = [];
        let current = before;
        for (const change of changes) {
          states.push(current);
          const write = change(current);
          if (write.kind === "write") current = write.styles;
        }
        return combined(
          changes
            .map((change, index) => change.invert(states[index] ?? before))
            .reverse()
        );
      },
    }
  );
}

const MODES = ["stack", "row", "grid"] as const;

/** What each mode writes at the edited device, from the writes it plans. */
function modeWrites(
  tiers: LayoutTiers,
  editing: string
): Record<(typeof MODES)[number], string> {
  return {
    stack: layoutWritesText(planArrange(tiers, editing, "stack")),
    row: layoutWritesText(planArrange(tiers, editing, "row")),
    grid: layoutWritesText(planArrange(tiers, editing, "grid")),
  };
}
const MODE_LABELS = { stack: "Stack", row: "Row", grid: "Grid" } as const;

/**
 * Each way drawn as the blocks it lays out, named by its words: one under
 * another, side by side, in columns and rows. The same pictures the panel's
 * Display draws for a block, a flex row and a grid.
 */
const MODE_ICONS = { stack: Rows3, row: Columns3, grid: Grid2x2 } as const;

/**
 * What each way of arranging does, in its tooltip, and under Arrange right
 * after the author chooses it.
 */
const MODE_LINES = {
  stack: "Blocks one under another.",
  row: "Blocks side by side.",
  grid: "Blocks in columns and rows.",
} as const;

/** What a mode writes, small, as a developer reads it. */
function modeLine(arrange: PlainArrange): string {
  if (arrange.mode === "grid") return "display: grid";
  if (arrange.mode === "custom") return "Set in CSS: the rows below hold it.";
  if (arrange.mode === "stack" && !arrange.flex) return "display: block";
  const column = arrange.mode === "stack" || arrange.stacked;
  const direction = column ? "column" : "row";
  return `display: flex · flex-direction: ${direction}${arrange.reverse ? "-reverse" : ""}`;
}

/** What Arrange reads at the edited device, shared by its rows and the section. */
export interface ArrangeReading {
  readonly tiers: LayoutTiers;
  readonly editing: string;
  readonly arrange: PlainArrange;
}

/**
 * Arrange's reading for a Layout section, or `undefined` where Arrange isn't
 * drawn: a block with no layout (its section offers no Display) and Columns,
 * whose tiles are its own.
 */
/**
 * What is in force and stored at each device for the edited target, read
 * through the cascade the panel lends: Arrange's reading, and the one
 * "Inside its parent" sizes the block by.
 */
export function useLayoutTiers(
  surroundings: StyleFieldSurroundings
): LayoutTiers {
  const target = React.useContext(StyleTargetContext);
  const applied = React.useContext(AppliedAtTier);
  const beneath = React.useContext(BeneathAtTier);
  return layoutTiers(surroundings, target, { applied, beneath });
}

export function useArrangeReading(
  surroundings: StyleFieldSurroundings,
  offersDisplay: boolean
): ArrangeReading | undefined {
  const target = React.useContext(StyleTargetContext);
  const applied = React.useContext(AppliedAtTier);
  const beneath = React.useContext(BeneathAtTier);
  if (!offersDisplay || !arrangesLayout(surroundings.editing.blockType)) {
    return undefined;
  }
  const tiers = layoutTiers(surroundings, target, { applied, beneath });
  const editing = surroundings.breakpoint;
  return { tiers, editing, arrange: readArrange(tiers, editing) };
}

/**
 * Arrange and its rows, at the top of a container's Layout section, from the
 * section's reading. `spacing` is the section's own Gap fields,
 * drawn in the mode's order.
 */
export function ArrangeFields({
  surroundings,
  reading,
  spacing,
}: {
  surroundings: StyleFieldSurroundings;
  reading: ArrangeReading;
  spacing: readonly InspectedStyleProperty[];
}): React.JSX.Element {
  const target = React.useContext(StyleTargetContext);
  const labelId = React.useId();
  const apply = useApply(surroundings, target);
  const cssNamesShown = useCssNames().shown;
  const { tiers, editing, arrange } = reading;
  const unused = unusedSettings(tiers, editing);
  // A way's line shows once the author chooses it, until another block is
  // selected.
  const line = useChoiceLine();
  const space = (
    <GapFields
      surroundings={surroundings}
      reading={reading}
      properties={spacing}
      apartOffered={arrange.mode === "grid"}
    />
  );
  return (
    <div className="nx-arrange" data-control="arrange">
      <FieldRow label={ARRANGE_WORDS.name} labelId={labelId}>
        <SegmentChoices
          options={MODES}
          on={arrange.mode === "custom" ? undefined : arrange.mode}
          labels={MODE_LABELS}
          icons={MODE_ICONS}
          labelId={labelId}
          writes={modeWrites(tiers, editing)}
          summaries={MODE_LINES}
          onChoose={mode => {
            line.chose();
            apply(planArrange(tiers, editing, mode));
          }}
        />
      </FieldRow>
      {line.shown && arrange.mode !== "custom" ? (
        <p className="nx-inspector__note" data-choice-line="">
          {MODE_LINES[arrange.mode]}
        </p>
      ) : null}
      {/* What the mode writes, as a developer reads it: only with "Show CSS
          names", as every code name in the panel. Hover says it either way.
          Custom's line is words, not code, so it stays. */}
      {cssNamesShown || arrange.mode === "custom" ? (
        <p className="nx-arrange__css">{modeLine(arrange)}</p>
      ) : null}
      {arrange.mode === "custom" ? (
        <p className="nx-arrange__custom">
          Arrange: Custom{" · "}
          <button
            type="button"
            className="nx-arrange__link"
            onClick={() => apply(planPlain(tiers, editing))}
          >
            Use plain controls
          </button>
        </p>
      ) : null}
      <ModeRows
        arrange={arrange}
        tiers={tiers}
        editing={editing}
        editedAs={alignGridKey(
          surroundings.nodeId,
          target,
          surroundings.state,
          editing
        )}
        breakpoints={surroundings.breakpoints}
        apply={apply}
        space={space}
      />
      {unused.length === 0 ? null : (
        <UnusedLine
          unused={unused}
          onClear={() =>
            apply(
              unused.map(property => ({
                device: editing,
                property,
                value: null,
              }))
            )
          }
        />
      )}
    </div>
  );
}

/** The rows the arrangement in force offers. */
function ModeRows({
  arrange,
  tiers,
  editing,
  editedAs,
  breakpoints,
  apply,
  space,
}: {
  arrange: PlainArrange;
  tiers: LayoutTiers;
  editing: string;
  /** What is edited: the block or shared style, its state and device. */
  editedAs: string;
  breakpoints: BreakpointSet | undefined;
  apply: (writes: readonly LayoutWrite[]) => void;
  /** The gap, drawn in the mode's order. */
  space: React.JSX.Element;
}): React.JSX.Element | null {
  if (arrange.mode === "custom") return null;
  const align = (
    <AlignGrid
      // Its own for each block or shared style, state and device: what was
      // said after a press elsewhere is not said here.
      key={editedAs}
      point={arrange.align}
      onChoose={point => apply(planAlign(tiers, editing, point))}
      movesNothing={point => alignMovesNothing(tiers, editing, point)}
      spread={arrange.mode === "row" ? arrange.spread : undefined}
      held={
        arrange.mode === "row" && arrange.spread !== "packed"
          ? spreadAxis(arrange.stacked, tiers.flow)
          : undefined
      }
    />
  );
  if (arrange.mode === "stack") {
    return (
      <>
        {align}
        {space}
        <SwitchRow
          label="Reverse order"
          on={arrange.reverse}
          onChange={on => apply(planReverse(tiers, editing, on))}
        />
      </>
    );
  }
  if (arrange.mode === "grid") {
    return (
      <GridRows
        arrange={arrange}
        tiers={tiers}
        editing={editing}
        apply={apply}
        align={align}
        space={space}
      />
    );
  }
  return (
    <>
      <StackOnRow
        tiers={tiers}
        stackOn={arrange.stackOn}
        breakpoints={breakpoints}
        onChoose={device => apply(planStackOn(tiers, device))}
      />
      {align}
      <SpreadRow
        spread={arrange.spread}
        axis={spreadAxis(arrange.stacked, tiers.flow)}
        packedAt={packedSide(
          arrange,
          spreadAxis(arrange.stacked, tiers.flow),
          tiers.flow
        )}
        writes={
          Object.fromEntries(
            SPREADS.map(each => [
              each,
              spreadWritesText(planSpread(tiers, editing, each)),
            ])
          ) as Record<Spread, string>
        }
        onChoose={spread => apply(planSpread(tiers, editing, spread))}
      />
      {space}
      {arrange.stacked ? null : (
        <SwitchRow
          label="Wrap onto new lines"
          on={arrange.wrap}
          writes="flex-wrap: wrap"
          onChange={on => apply(planWrap(tiers, editing, on))}
        />
      )}
      <SwitchRow
        label="Reverse order"
        on={arrange.reverse}
        onChange={on => apply(planReverse(tiers, editing, on))}
      />
    </>
  );
}

const X_POINTS = ["left", "center", "right"] as const;
const Y_POINTS = ["top", "middle", "bottom"] as const;
const POINT_NAMES: Readonly<Record<AlignY, Readonly<Record<AlignX, string>>>> =
  {
    top: { left: "Top left", center: "Top center", right: "Top right" },
    middle: { left: "Middle left", center: "Center", right: "Middle right" },
    bottom: {
      left: "Bottom left",
      center: "Bottom center",
      right: "Bottom right",
    },
  };

/**
 * Whether choosing a point would leave every value Align writes as it is in
 * force at the edited device: read from the writes themselves, so a stretch
 * ended by a top is a change, and a value lent by a wider device or the
 * Normal state counts as in force.
 */
function alignMovesNothing(
  tiers: LayoutTiers,
  editing: string,
  point: AlignPoint
): boolean {
  const now = tiers.inForce(editing);
  return planAlign(tiers, editing, point).every(write =>
    samePlace(write.value ?? undefined, now[write.property])
  );
}

/** Two values of a place, with no value, `normal` and `stretch` one. */
function samePlace(a: string | undefined, b: string | undefined): boolean {
  const plain = (value: string | undefined) =>
    value === "normal" || value === "stretch" ? undefined : value;
  return plain(a) === plain(b);
}

/** A point's name: "Top left", "Centre", "Bottom right". */
function pointName(point: AlignPoint): string {
  return POINT_NAMES[point.y][point.x];
}

/**
 * The 3×3 Align: a radio group moved with the arrows in two dimensions, each
 * point named. No point chosen is the default stretch, said under it. While
 * Spread is on, the axis it takes is held.
 */
function AlignGrid({
  point,
  onChoose,
  movesNothing,
  spread,
  held,
}: {
  point: AlignPoint | undefined;
  onChoose: (point: AlignPoint | null) => void;
  /** Whether choosing a point would change nothing in force. */
  movesNothing: (point: AlignPoint) => boolean;
  /** The Spread choice, for a Row. */
  spread: Spread | undefined;
  /** The axis Spread holds, while it is on. */
  held: "x" | "y" | undefined;
}): React.JSX.Element {
  const labelId = React.useId();
  const noteId = React.useId();
  const points = Y_POINTS.flatMap(y => X_POINTS.map(x => ({ x, y })));
  const index =
    point === undefined
      ? -1
      : points.findIndex(each => each.x === point.x && each.y === point.y);
  const stop = index === -1 ? 0 : index;
  // A press that tried another place only along the axis Spread holds: CSS
  // keeps one value there, Spread's, so it moves nothing and stores nothing
  // new, and the panel says why. Kept with the point it was pressed over,
  // so it is said only while that point and Spread still hold.
  const [unmoved, setUnmoved] = React.useState<{
    readonly over: AlignPoint;
    readonly held: "x" | "y";
  } | null>(null);
  // Another Spread choice, or Spread turned off or on, starts afresh: the
  // line was about a press under the Spread chosen then.
  const spreadNow = `${held ?? ""} ${spread ?? ""}`;
  const [spreadBefore, setSpreadBefore] = React.useState(spreadNow);
  if (spreadBefore !== spreadNow) {
    setSpreadBefore(spreadNow);
    setUnmoved(null);
  }
  const press = (to: AlignPoint | null) => {
    const onlyHeldAxis =
      to !== null &&
      held !== undefined &&
      point !== undefined &&
      (held === "x" ? to.x !== point.x : to.y !== point.y) &&
      movesNothing(to);
    if (onlyHeldAxis && point !== undefined && held !== undefined) {
      // Written, it would store nothing new here but could pin a value a
      // wider device or the Normal state lends: so nothing is written.
      setUnmoved({ over: point, held });
      return;
    }
    setUnmoved(null);
    onChoose(to);
  };
  const saysUnmoved =
    unmoved !== null &&
    unmoved.held === held &&
    point !== undefined &&
    unmoved.over.x === point.x &&
    unmoved.over.y === point.y;
  const choose = (next: number) => {
    const to = points[next];
    if (to !== undefined) press(to);
  };
  const onKey = (event: React.KeyboardEvent<HTMLButtonElement>, at: number) => {
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -3,
      ArrowDown: 3,
    };
    const step = moves[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = Math.min(8, Math.max(0, at + step));
    choose(next);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLElement>('[role="radio"]')
      [next]?.focus();
  };
  return (
    <FieldRow label={ARRANGE_WORDS.align} labelId={labelId}>
      <div className="nx-align-grid__wrap">
        <div
          role="radiogroup"
          aria-labelledby={labelId}
          // While Spread is on, the note says which of a point's two places
          // is not in use, and why.
          aria-describedby={held === undefined ? undefined : noteId}
          className="nx-align-grid"
        >
          {points.map((each, at) => (
            <button
              key={`${each.y}-${each.x}`}
              type="button"
              role="radio"
              aria-checked={at === index}
              aria-label={pointName(each)}
              tabIndex={at === stop ? 0 : -1}
              className="nx-align-grid__point"
              // The place along the axis Spread holds is not used while it is
              // on: each point is marked so, and still chooses its other place.
              data-not-in-use={held}
              onKeyDown={event => onKey(event, at)}
              onClick={() => press(at === index ? null : each)}
            />
          ))}
        </div>
        <p className="nx-inspector__note" id={noteId}>
          {held === "x"
            ? GAP_WORDS.spreadHoldsAcross
            : held === "y"
              ? GAP_WORDS.spreadHoldsDown
              : point === undefined
                ? "Fills the width."
                : pointName(point)}
        </p>
        {saysUnmoved ? (
          <p className="nx-inspector__note" role="status">
            {unmoved?.held === "x"
              ? GAP_WORDS.nothingMovesAcross
              : GAP_WORDS.nothingMovesDown}
          </p>
        ) : null}
      </div>
    </FieldRow>
  );
}

const SPREADS = ["packed", "between", "around", "even"] as const;

/** Packed writes no spread: the main axis is left to Align. */
function spreadWritesText(writes: readonly LayoutWrite[]): string {
  return writes.some(write => write.value !== null)
    ? layoutWritesText(writes)
    : "justify-content (from Align)";
}
/** Spread's choices in words, said on hover and to assistive technology. */
const SPREAD_LABELS = {
  packed: "Packed",
  between: GAP_WORDS.spreadOut,
  around: "Space around",
  even: "Even",
} as const;

/**
 * Arrange's words as its rows say them, and as "Find a setting" finds it
 * (`settings-entries`): its name, its three ways, and the names and choices
 * of the rows it draws, so a search for any of them keeps Layout, where
 * Arrange is drawn, in view. One spelling for the rows and the search.
 */
export const ARRANGE_WORDS: {
  readonly name: string;
  readonly modes: Readonly<Record<(typeof MODES)[number], string>>;
  readonly align: string;
  readonly spread: string;
  readonly spreads: Readonly<Record<Spread, string>>;
} = {
  name: "Arrange",
  modes: MODE_LABELS,
  align: "Align",
  spread: "Spread",
  spreads: SPREAD_LABELS,
};

/**
 * Where Packed puts a Row's blocks on screen along `axis`: at Align's place
 * there, else at the row's own start (`mainStartPoint`), which the line's
 * direction, the writing mode and Reverse order decide. `start` is the left
 * or top.
 */
function packedSide(
  arrange: {
    readonly align: AlignPoint | undefined;
    readonly stacked: boolean;
    readonly reverse: boolean;
  },
  axis: "x" | "y",
  flow: PlainFlow | undefined
): "start" | "center" | "end" {
  const point =
    arrange.align ?? mainStartPoint(arrange.stacked, arrange.reverse, flow);
  const at = axis === "x" ? point.x : point.y;
  if (at === "center" || at === "middle") return "center";
  return at === "left" || at === "top" ? "start" : "end";
}

/**
 * A Row's Spread along its main axis: four icons, each named and hinted by
 * what it writes, so the row's label reads in full at the panel's narrowest,
 * where four choices in words squeezed it to a letter.
 */
function SpreadRow({
  spread,
  axis,
  packedAt,
  writes,
  onChoose,
}: {
  spread: Spread;
  /** The axis Spread takes on screen, which way its icons point. */
  axis: "x" | "y";
  /** Where Packed puts the blocks on screen, which its icon shows. */
  packedAt: "start" | "center" | "end";
  writes: Readonly<Record<Spread, string>>;
  onChoose: (spread: Spread) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  return (
    <FieldRow label={ARRANGE_WORDS.spread} labelId={labelId}>
      <IconChoices
        options={SPREADS.map(each => ({
          value: each,
          label: SPREAD_LABELS[each],
          icon: spreadIcon(each, axis, packedAt),
        }))}
        on={spread}
        labelledBy={labelId}
        writes={writes}
        onChoose={onChoose}
      />
    </FieldRow>
  );
}

/** A plain on and off row, with what it writes on hover. */
function SwitchRow({
  label,
  on,
  writes,
  onChange,
}: {
  label: string;
  on: boolean;
  writes?: string;
  onChange: (on: boolean) => void;
}): React.JSX.Element {
  return (
    <FieldRow data-display="switch" label={label}>
      <CssHint writes={writes}>
        <Switch aria-label={label} checked={on} onCheckedChange={onChange} />
      </CssHint>
    </FieldRow>
  );
}

/** Whether a device's name reads well as "and smaller". */
function deviceLabel(
  breakpoints: BreakpointSet | undefined,
  device: string
): string {
  return (
    breakpoints?.viewport.find(each => each.id === device)?.label ?? device
  );
}

/** A Row's Stack on: Never, or a device and the smaller ones. */
function StackOnRow({
  tiers,
  stackOn,
  breakpoints,
  onChoose,
}: {
  tiers: LayoutTiers;
  stackOn: string | undefined;
  breakpoints: BreakpointSet | undefined;
  onChoose: (device: string | null) => void;
}): React.JSX.Element {
  const id = React.useId();
  const devices = tiers.order.slice(1);
  return (
    <FieldRow label="Stack on" htmlFor={id}>
      <CssHint writes="flex-direction: column">
        <select
          id={id}
          className="nx-arrange__select"
          value={stackOn ?? ""}
          onChange={event =>
            onChoose(event.target.value === "" ? null : event.target.value)
          }
        >
          <option value="">Never</option>
          {devices.map((device, index) => (
            <option key={device} value={device}>
              {index === devices.length - 1
                ? deviceLabel(breakpoints, device)
                : `${deviceLabel(breakpoints, device)} and smaller`}
            </option>
          ))}
        </select>
      </CssHint>
    </FieldRow>
  );
}

/** A Grid's columns, rows and Align. */
function GridRows({
  arrange,
  tiers,
  editing,
  apply,
  align,
  space,
}: {
  arrange: Extract<PlainArrange, { mode: "grid" }>;
  tiers: LayoutTiers;
  editing: string;
  apply: (writes: readonly LayoutWrite[]) => void;
  align: React.JSX.Element;
  space: React.JSX.Element;
}): React.JSX.Element {
  const columnsId = React.useId();
  const fit = arrange.columns?.kind === "fit";
  const labelId = React.useId();
  return (
    <>
      <FieldRow label="Columns" labelId={labelId}>
        <SegmentChoices
          options={["count", "fit"] as const}
          on={fit ? "fit" : "count"}
          labels={{ count: "Number", fit: "As many as fit" }}
          labelId={labelId}
          writes={{
            count: "grid-template-columns: repeat(N, minmax(0, 1fr))",
            fit: "grid-template-columns: repeat(auto-fill, minmax(W, 1fr))",
          }}
          onChoose={kind =>
            apply(
              planColumns(
                tiers,
                editing,
                kind === "fit"
                  ? { kind: "fit", min: "12rem" }
                  : { kind: "count", count: 2 }
              )
            )
          }
        />
      </FieldRow>
      <FieldRow label={fit ? "Minimum width" : "How many"} htmlFor={columnsId}>
        <DraftInput
          id={columnsId}
          value={
            arrange.columns === undefined
              ? ""
              : arrange.columns.kind === "fit"
                ? arrange.columns.min
                : String(arrange.columns.count)
          }
          // Emptied, either way it reads Auto: no made-up width.
          placeholder="Auto"
          onCommit={text => {
            const columns = columnsTyped(text, fit);
            if (columns !== "refused") {
              apply(planColumns(tiers, editing, columns));
            }
          }}
        />
      </FieldRow>
      <GridRowsCount
        rows={arrange.rows}
        onCommit={rows => apply(planRows(tiers, editing, rows))}
      />
      {align}
      {space}
    </>
  );
}

/**
 * The columns a typed value asks for: a minimum width or a count, nothing
 * (Auto) when emptied, or `"refused"` for a count that isn't a whole number.
 */
function columnsTyped(
  text: string,
  fit: boolean
): GridColumns | undefined | "refused" {
  const typed = text.trim();
  if (typed === "") return undefined;
  if (fit) return { kind: "fit", min: typed };
  const count = Number.parseInt(typed, 10);
  return Number.isInteger(count) && count > 0
    ? { kind: "count", count }
    : "refused";
}

/** A Grid's rows: a number, or empty for Auto. */
function GridRowsCount({
  rows,
  onCommit,
}: {
  rows: number | undefined;
  onCommit: (rows: number | undefined) => void;
}): React.JSX.Element {
  const id = React.useId();
  return (
    <FieldRow label="Rows" htmlFor={id}>
      <DraftInput
        id={id}
        value={rows === undefined ? "" : String(rows)}
        placeholder="Auto"
        onCommit={text => {
          if (text.trim() === "") return onCommit(undefined);
          const count = Number.parseInt(text, 10);
          if (Number.isInteger(count) && count > 0) onCommit(count);
        }}
      />
    </FieldRow>
  );
}

/** A text field committed on blur and on Enter, as every field here is. */
export function DraftInput({
  id,
  value,
  placeholder,
  onCommit,
}: {
  id: string;
  value: string;
  placeholder: string;
  onCommit: (text: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <Input
      id={id}
      value={draft}
      placeholder={placeholder}
      autoComplete="off"
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        commit();
      }}
    />
  );
}

/** Which choice a set of unused values came from, for the line. */
function unusedFrom(unused: readonly LayoutProperty[]): string {
  const grid = unused.some(
    property => property.startsWith("grid") || property === "justifyItems"
  );
  const flex = unused.some(property => property.startsWith("flex"));
  if (grid && flex) return "Row and Grid";
  // What's left without a grid property (alignment, space) is a Row's or a
  // flex Stack's, and only a Row writes it outside a flex column.
  return grid ? "Grid" : "Row";
}

/** "2 settings from Row aren't used · Clear". */
function UnusedLine({
  unused,
  onClear,
}: {
  unused: readonly LayoutProperty[];
  onClear: () => void;
}): React.JSX.Element {
  const count = unused.length;
  return (
    <p className="nx-arrange__unused" role="status">
      {count === 1
        ? `1 setting from ${unusedFrom(unused)} isn't used`
        : `${String(count)} settings from ${unusedFrom(unused)} aren't used`}
      {" · "}
      <button type="button" className="nx-arrange__clear" onClick={onClear}>
        Clear
      </button>
    </p>
  );
}

/** The space properties, in the order the rows draw them. */
const SPACE_ORDER = ["gap", "rowGap", "columnGap"] as const;

/** The properties the gap draws, out of the section's own fields. */
export const SPACE_PROPERTIES: ReadonlySet<string> = new Set(SPACE_ORDER);

/** Whether styles set any space at the edited address. */
function setsSpace(
  styles: NodeStyles | undefined,
  state: StyleState,
  breakpoint: string
): boolean {
  return SPACE_ORDER.some(
    property =>
      readStyleValue(styles, { state, breakpoint, property, path: [] }) !==
      undefined
  );
}

/** The flex column a Stack that spaces nothing in flow becomes for its gap. */
function columnSteps(
  state: StyleState,
  breakpoint: string
): { address: StyleAddress; value: StyleValue }[] {
  return [
    {
      address: { state, breakpoint, property: "display", path: [] },
      value: "flex",
    },
    {
      address: { state, breakpoint, property: "flexDirection", path: [] },
      value: "column",
    },
  ];
}

/**
 * The editor such a Stack writes its space through: a space set there also
 * writes the flex column, in the same op, so it applies and one undo takes
 * both back. A style op holds the node's whole styles, so the last one for
 * the node is extended.
 */
function columnOnSpace(
  editor: EditorState,
  nodeId: string,
  state: StyleState,
  breakpoint: string
): EditorState {
  return {
    ...editor,
    applyAll: ops => {
      const node = findNode(editor.document.nodes, nodeId);
      const at = ops.findLastIndex(
        op =>
          op.kind === "update" &&
          op.id === nodeId &&
          op.patch?.styles !== undefined
      );
      const last = at === -1 ? undefined : ops[at];
      const styles =
        last?.kind === "update"
          ? (last.patch?.styles as NodeStyles)
          : undefined;
      if (
        node === undefined ||
        last === undefined ||
        !setsSpace(styles, state, breakpoint)
      ) {
        return editor.applyAll(ops);
      }
      const flexed = chainedStyleOp(
        { ...node, styles },
        columnSteps(state, breakpoint)
      );
      return editor.applyAll(
        ops.map((op, index) => (index === at ? (flexed ?? op) : op))
      );
    },
  };
}

/** The shared style such a Stack writes its space through, likewise. */
function sharedColumnOnSpace(
  target: Extract<StyleTarget, { kind: "shared" }>,
  state: StyleState,
  breakpoint: string,
  policy: StyleFieldSurroundings["policy"]
): StyleTarget {
  return {
    ...target,
    write: change => {
      const write = change(target.style.styles);
      if (
        write.kind !== "write" ||
        !setsSpace(write.styles, state, breakpoint)
      ) {
        return target.write(change);
      }
      return target.write(
        combined([
          change,
          ...columnSteps(state, breakpoint).map(step =>
            sharedStyleChange(step.address, step.value, policy)
          ),
        ])
      );
    },
  };
}

/**
 * Whether a block type spaces its blocks in block flow: it declares a
 * default gap (`childGap`), which the page writes as the top margin of each
 * block after the first, and which a gap set on the block replaces there.
 * The same definition the page's stylesheet is compiled from.
 */
function spacesFlow(blockType: string | undefined): boolean {
  return blockType !== undefined && getBlock(blockType)?.childGap !== undefined;
}

/**
 * The editor and target the gap writes through: the panel's own, so a gap
 * leaves the layout as it is. Only a Stack in block flow of a type that
 * spaces nothing in flow (one laid out as a grid by default, such as the
 * Accordion and the Form) still writes its flex column beside the gap, since
 * a gap there would otherwise reach no block.
 */
function spaceWriters(
  surroundings: StyleFieldSurroundings,
  reading: ArrangeReading,
  target: StyleTarget,
  blockType: string | undefined
): { editor: EditorState; written: StyleTarget } {
  const { arrange } = reading;
  if (arrange.mode !== "stack" || arrange.flex || spacesFlow(blockType)) {
    return { editor: surroundings.editor, written: target };
  }
  const { state, breakpoint, nodeId, policy } = surroundings;
  return {
    editor: columnOnSpace(surroundings.editor, nodeId, state, breakpoint),
    written:
      target.kind === "shared"
        ? sharedColumnOnSpace(target, state, breakpoint, policy)
        : target,
  };
}

/**
 * What the gap fields read of where their value comes from, with the space
 * a container puts between its blocks where nothing else sets the gap.
 *
 * A container's type spaces its blocks by a site variable of its own
 * (`childGap`, the Default gap), written as a top margin on each block after
 * the first in plain block flow and as the gap once the blocks are laid out
 * flex or grid. Neither is a gap the cascade records for the container, so
 * an empty gap field would show nothing at all, though that space is in
 * force: here it reads as the container type's default, the site variable
 * it reads, so the field shows it greyed, with where it comes from.
 */
function withChildGap(
  provenanceOf: ProvenanceOf,
  blockType: string | undefined,
  tokenPrefix: string,
  /** Whether a gap, a row gap or a column gap is in force here already. */
  spaced: boolean
): ProvenanceOf {
  const childGap =
    blockType === undefined ? undefined : getBlock(blockType)?.childGap;
  // A gap set anywhere is the space in force, which the row and column gaps
  // read through the shorthand: the type's default is not.
  if (spaced || blockType === undefined || !isTokenRef(childGap)) {
    return provenanceOf;
  }
  const origin = { kind: "blockType", type: blockType } as const;
  return leaf => {
    const answer = provenanceOf(leaf);
    if (answer !== undefined && answer.provenance.kind !== "unset") {
      return answer;
    }
    const provenance = {
      kind: "inherited",
      from: origin,
      entry: {
        origin,
        property: leaf.cssProperty,
        value: `var(${tokenCustomProperty(childGap.$token, tokenPrefix)})`,
        state: "base",
        breakpoint: BASE_BREAKPOINT,
      },
    } as const;
    // Nothing of the block's own beneath it either: the same default shows.
    return { provenance, badge: { kind: "none" }, beneath: provenance };
  };
}

/**
 * Gap: the section's own gap field, so a variable or a token works
 * as on any spacing field, named in plain words. A Grid can set rows and
 * columns apart, which writes `row-gap` and `column-gap`.
 */
function GapFields({
  surroundings,
  reading,
  properties,
  apartOffered,
}: {
  surroundings: StyleFieldSurroundings;
  reading: ArrangeReading;
  properties: readonly InspectedStyleProperty[];
  apartOffered: boolean;
}): React.JSX.Element | null {
  const target = React.useContext(StyleTargetContext);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  const space = readSpace(reading.tiers, reading.editing);
  const setApart = space.rowGap !== undefined || space.columnGap !== undefined;
  const [apartAsked, setApartAsked] = React.useState(false);
  // Rows and columns set apart stay drawn wherever they apply, a Row's
  // included; only a Grid offers to set them apart.
  const apart = setApart || (apartOffered && apartAsked);
  const drawn = properties.filter(property =>
    apart ? property.property !== "gap" : property.property === "gap"
  );
  const blockType = findNode(
    surroundings.editor.document.nodes,
    surroundings.nodeId
  )?.type;
  const { editor, written } = spaceWriters(
    surroundings,
    reading,
    target,
    blockType
  );
  // One reading for as long as what it reads is the same, so the fields
  // drawn with it keep theirs.
  const spaced = Object.keys(space).length > 0;
  const provenanceOf = React.useMemo(
    () =>
      withChildGap(surroundings.provenanceOf, blockType, tokenPrefix, spaced),
    [surroundings.provenanceOf, blockType, tokenPrefix, spaced]
  );
  if (drawn.length === 0) return null;
  return (
    <StyleTargetContext.Provider value={written}>
      {/* A block's own fields: the canvas follows what is typed in them. */}
      <TypesLiveContext.Provider value={true}>
        {drawn.map(property => (
          <StylePropertyFields
            key={property.property}
            property={property}
            namesSection={false}
            {...surroundings}
            editor={editor}
            provenanceOf={provenanceOf}
          />
        ))}
        {/* The gap in force, the container's own or its default, is the top
            margin of each block after the first in block flow, which a
            block's own margin overrides. Only a block's: a shared style has
            no blocks inside it. */}
        <GapOverridesLine
          surroundings={surroundings}
          asked={target.kind === "block"}
        />
        {apartOffered && !apart ? (
          <button
            type="button"
            className="nx-arrange__link"
            onClick={() => setApartAsked(true)}
          >
            Set rows and columns apart
          </button>
        ) : null}
      </TypesLiveContext.Provider>
    </StyleTargetContext.Provider>
  );
}
