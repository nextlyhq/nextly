"use client";

/**
 * Padding and Margin as Style › Spacing draws them: each as two linked rows,
 * "Top & bottom" and "Sides", with "Set each side" to show Top, Right,
 * Bottom and Left on their own rows and "Link sides" to link them again.
 * Each row is drawn by `spacing-side.tsx`; which properties are drawn so
 * lives in `spacing-box.tsx`.
 *
 * Drawing only: each side is stored as it always was, one value each, so a
 * page draws the same whichever way the rows show it.
 *
 * @module spacing-box-fields
 */
import {
  findNode,
  PADDING_PRESET_PROP,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { useCanvasWidth } from "../../canvas/canvas-frame-context";
import { chainedStyleOp } from "../../canvas/columns-layout";
import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import { spacingGrows, SPACING_ROW_WORDS } from "../../glossary/editor-words";
import { pxAtWidth, readableNumber } from "../../styles/fluid-size";
import { sharedStyleChanges } from "../../styles/shared-style-target";
import type { SideOrientation } from "../../styles/side-orientation";
import type { StyleControl } from "../../styles/style-controls";
import {
  logicalSideGroup,
  physicalSideName,
  sidesAgree,
  sidesAroundTheBox,
  type LogicalSide,
  type SideBox,
} from "../../styles/style-sides";
import { readStyleValue } from "../../styles/style-values";
import { fieldLabel, inspectSelection, lockViewOf } from "../inspector";

import { planPresetReset } from "./section-padding";
import { spacingSteps } from "./spacing-presets";
import {
  heldOnBlock,
  rowReading,
  shownValue,
  SpacingRow,
  type SideReading,
} from "./spacing-side";
import {
  StyleTargetContext,
  TokenPrefixContext,
  type CommitOutcome,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import {
  fieldStyles,
  targetReadOnly,
  useFieldTarget,
} from "./style-field-target";
import type { InspectedStyleProperty } from "./style-inspector";

/**
 * The element that carries the box arrangement, wrapping ONLY the four sides.
 *
 * Its own element rather than the property container, and that is the whole
 * point of it. The container also holds the property's heading, the form
 * selectors and the notice for a withdrawn property, and those must go on
 * reading in the PANEL's axes. Putting the edited element's `writing-mode` on
 * the container rotated everything inside it: in a vertical writing mode the
 * row reserved above the diagram becomes a physical column beside it, so the
 * heading ends up next to the box rather than over it, and the narrow fallback
 * — which stacks the sides with `flex-direction: column` — runs sideways.
 *
 * Scoped here, the axes reach exactly what they are about: the grid whose
 * columns and rows ARE the inline and block axes of the element being edited.
 *
 * A plain wrapper when there is no box, so the fields stay direct children of
 * the property in the ordinary case and nothing about the row layout changes.
 *
 * @param props - the settled box decision and the fields to place
 * @returns the sides, framed if they are a box
 */
export function SideBoxFrame({
  box,
  ring,
  children,
}: {
  box: SideBox;
  /** Which ring of the spacing box this is, when it is one. */
  ring?: "margin" | "padding";
  children: React.ReactNode;
}): React.JSX.Element {
  if (!box.boxed || box.axes === undefined) return <>{children}</>;
  return (
    <div
      className="nx-style-inspector__side-box"
      // Read by the stylesheet, which owns the arrangement.
      data-sides="logical"
      data-ring={ring}
      /*
       * The EDITED ELEMENT's axes, so this grid's own placement resolves in
       * them: columns run along the inline axis and rows along the block axis,
       * so column one is the inline start in either direction and a vertical
       * mode transposes the pair — with no table of physical edges written here
       * to keep in step with CSS.
       *
       * Passed as custom PROPERTIES rather than applied as `writing-mode` and
       * `direction` directly. An inline declaration outranks every selector, so
       * the stylesheet could then only take the axes back by shouting; handed
       * over as values, the property that uses them is set by a rule, and the
       * narrow fallback overrides it by ordinary cascade order.
       */
      style={
        {
          "--nx-side-writing-mode": box.axes.writingMode,
          "--nx-side-direction": box.axes.direction,
        } as React.CSSProperties
      }
    >
      {children}
    </div>
  );
}

/**
 * The Spacing section's Padding, then its Margin, each as its rows.
 *
 * Keyed by the block and the property, so "Set each side" pressed on one
 * block does not open the next one's sides.
 */
export function SpacingBox({
  margin,
  padding,
  surroundings,
}: {
  margin: InspectedStyleProperty | undefined;
  padding: InspectedStyleProperty;
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element {
  return (
    <div className="nx-spacing-rows-section">
      {[padding, margin].map(property =>
        property === undefined ? null : (
          <SpacingRows
            key={`${surroundings.nodeId}:${property.property}`}
            property={property}
            surroundings={surroundings}
          />
        )
      )}
    </div>
  );
}

/**
 * How the rows run where the canvas could not say: across, left to right.
 * The rows are drawn only once the axes are known (`spacingRings`), so this
 * stands in for a reading that is always there.
 */
const ACROSS: SideOrientation = {
  writingMode: "horizontal-tb",
  direction: "ltr",
};

/** A row: its name, and the sides it sets as one value. */
interface RowPlan {
  readonly label: string;
  readonly sides: readonly SideReading[];
}

/**
 * The sides going round the box from the top (top, right, bottom, left)
 * where the element's axes name them, else in the logical order.
 */
function roundTheBox(
  readings: readonly SideReading[],
  axes: SideOrientation
): readonly SideReading[] {
  const order = sidesAroundTheBox(
    readings.map(reading => reading.control),
    axes
  );
  return order.flatMap(
    control => readings.find(reading => reading.control === control) ?? []
  );
}

/**
 * A side's own name: "Top" where the element's axes give one, else (in a
 * vertical writing mode) its logical name, "Block start".
 */
function sideName(control: StyleControl, axes: SideOrientation): string {
  const side = (control.path[0] ?? "") as LogicalSide;
  const physical = physicalSideName(side, axes);
  if (physical === undefined) return fieldLabel(side);
  return SPACING_ROW_WORDS[physical];
}

/**
 * The two linked rows, "Top & bottom" then "Sides": the pair across the
 * element's lines is top and bottom where lines run across, and its sides
 * where they run down.
 */
function linkedRows(
  readings: readonly SideReading[],
  axes: SideOrientation
): readonly RowPlan[] {
  // Start before end, so a row writes and names its sides in that order.
  const startFirst = (reading: SideReading): number =>
    (reading.control.path[0] ?? "").endsWith("Start") ? 0 : 1;
  const pair = (prefix: "block" | "inline") =>
    readings
      .filter(reading => (reading.control.path[0] ?? "").startsWith(prefix))
      .sort((a, b) => startFirst(a) - startFirst(b));
  const across = axes.writingMode === "horizontal-tb";
  if (across) {
    // Round the box: top, right, bottom, left. A row reads and writes its
    // pair top first and left first, the sides "Link sides" keeps.
    const [top, right, bottom, left] = readings;
    const both = (
      one: SideReading | undefined,
      other: SideReading | undefined
    ): readonly SideReading[] =>
      one === undefined || other === undefined ? [] : [one, other];
    return [
      { label: SPACING_ROW_WORDS.topAndBottom, sides: both(top, bottom) },
      { label: SPACING_ROW_WORDS.sides, sides: both(left, right) },
    ];
  }
  return [
    {
      label: SPACING_ROW_WORDS.topAndBottom,
      sides: pair(across ? "block" : "inline"),
    },
    {
      label: SPACING_ROW_WORDS.sides,
      sides: pair(across ? "inline" : "block"),
    },
  ];
}

/**
 * Whether a row's sides show the same value, set on the block or not alike;
 * a linked row whose sides do not reads "Mixed".
 */
function pairAgrees(sides: readonly SideReading[]): boolean {
  const values = sides.map(shownValue);
  return (
    sidesAgree(values) &&
    sides.every(side => heldOnBlock(side) === heldOnBlock(sides[0] ?? side))
  );
}

/**
 * Whether a side's value in force is the block's own stored preset: a
 * default the compile writes for this one block (`padding-preset.ts`).
 */
function paddedByPreset(
  reading: Omit<SideReading, "preset">,
  nodeId: string,
  onBlock: boolean
): boolean {
  const provenance = reading.answer?.provenance;
  return (
    onBlock &&
    reading.own === undefined &&
    provenance?.kind === "inherited" &&
    provenance.from.kind === "blockType" &&
    provenance.from.node === nodeId
  );
}

/** Whether the block offers a Section's padding steps: it declares the preset. */
function useSectionSteps(
  property: InspectedStyleProperty,
  surroundings: StyleFieldSurroundings
): boolean {
  if (property.property !== "padding") return false;
  const { editor, nodeId } = surroundings;
  return (
    inspectSelection(editor.document, nodeId, lockViewOf(editor))
      ?.sections.styleProps.find(section => section.key === "spacing")
      ?.rows.some(row => row.name === PADDING_PRESET_PROP) === true
  );
}

/**
 * One property's rows: its name, "Set each side" or "Link sides", the rows,
 * and the line saying how the top's value grows with the screen.
 */
function SpacingRows({
  property,
  surroundings,
}: {
  property: InspectedStyleProperty;
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element | null {
  const target = React.useContext(StyleTargetContext);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  const mode = useCanvasTokenMode();
  const { editor, nodeId, state, breakpoint, policy } = surroundings;
  const axes = surroundings.orientation ?? ACROSS;
  const controls = logicalSideGroup(property.controls) ?? [];
  const [first] = controls;
  const section = useSectionSteps(property, surroundings);
  // The one write path every row here uses, at the edited address.
  const writes = useFieldTarget({
    editor,
    nodeId,
    address: {
      state,
      breakpoint,
      property: property.property,
      path: first?.path ?? [],
    },
    policy,
  });
  const [split, setSplit] = React.useState(false);
  // The width the canvas lays the page out at now, for a growing value's size.
  const width = useCanvasWidth();
  if (first === undefined) return null;
  const { styles } = fieldStyles(target, editor, nodeId);
  const readings = roundTheBox(
    controls.map(control => {
      const reading = {
        control,
        own: readStyleValue(styles, {
          state,
          breakpoint,
          property: control.property,
          path: control.path,
        }),
        answer: surroundings.provenanceOf(control.leaf),
      };
      return {
        ...reading,
        preset: paddedByPreset(reading, nodeId, target.kind === "block"),
      };
    }),
    axes
  );
  const rows = linkedRows(readings, axes);
  // Linked until "Set each side": a pair holding different values still
  // shares a row, which reads "Mixed".
  const linked = !split;
  const readOnly = targetReadOnly(target, editor, nodeId) !== undefined;
  const write = (
    sets: readonly { path: readonly string[]; value: StyleValue | null }[]
  ): CommitOutcome => {
    if (sets.length === 0) return "unchanged";
    const values = sets.flatMap(set =>
      set.value === null ? [] : [{ path: set.path, value: set.value }]
    );
    if (values.length === sets.length) return writes.commitPaths(values);
    const steps = sets.map(set => ({
      address: {
        state,
        breakpoint,
        property: property.property,
        path: set.path,
      },
      value: set.value,
    }));
    // A clear among the writes: one change for a shared style, one op for
    // the block, so one undo takes the whole gesture back.
    if (target.kind === "shared") {
      void target.write(sharedStyleChanges(steps, policy)).then(refused => {
        if (refused !== undefined) writes.setIssue(refused);
      });
      return "applied";
    }
    const node = findNode(editor.document.nodes, nodeId);
    const op = node === undefined ? null : chainedStyleOp(node, steps);
    if (op === null) return "unchanged";
    return editor.applyAll([op]) === null ? "refused" : "applied";
  };
  const resetPreset = (paths: readonly (readonly string[])[]): void => {
    const node = findNode(editor.document.nodes, nodeId);
    if (node === undefined) return;
    const reset = new Set(paths.map(path => path.join(".")));
    const kept = readings
      .filter(reading => reading.preset)
      .map(reading => reading.control.path)
      .filter(path => !reset.has(path.join(".")));
    const op = planPresetReset(node, kept);
    if (op !== null) editor.apply(op);
  };
  const press = (): void => {
    if (linked) {
      setSplit(true);
      return;
    }
    // Linked again, keeping the top and left values: the bottom takes the
    // top's and the right the left's, as one edit.
    const [top, right, bottom, left] = readings;
    const sets =
      top === undefined ||
      right === undefined ||
      bottom === undefined ||
      left === undefined
        ? []
        : [
            { path: bottom.control.path, value: top.own ?? null },
            { path: right.control.path, value: left.own ?? null },
          ];
    if (write(sets) === "refused") return;
    setSplit(false);
  };
  const plans: readonly RowPlan[] = linked
    ? rows
    : readings.map(reading => ({
        label: sideName(reading.control, axes),
        sides: [reading],
      }));
  const steps = (control: StyleControl) =>
    spacingSteps(control, surroundings.tokens, mode, section);
  const [top] = readings;
  const topStep =
    top === undefined
      ? undefined
      : rowReading(top, steps(top.control), surroundings.editing, tokenPrefix)
          .step;
  const grows = topStep?.grows;
  const now = grows === undefined ? undefined : pxAtWidth(grows.length, width);
  return (
    <div
      className="nx-spacing-rows"
      data-spacing-rows={property.property}
      data-property={property.property}
      data-linked={linked ? "" : undefined}
      role="group"
      aria-label={property.label}
    >
      <div className="nx-spacing-rows__head">
        <span className="nx-spacing-rows__name">{property.label}</span>
        <button
          type="button"
          className="nx-spacing-rows__link"
          disabled={readOnly}
          onClick={press}
        >
          {linked ? SPACING_ROW_WORDS.setEachSide : SPACING_ROW_WORDS.linkSides}
        </button>
      </div>
      {plans.map(plan => (
        <SpacingRow
          key={plan.label}
          label={plan.label}
          propertyLabel={property.label}
          summary={property.summary}
          sides={plan.sides}
          mixed={!pairAgrees(plan.sides)}
          steps={steps(plan.sides[0]?.control ?? first)}
          editing={surroundings.editing}
          tokens={surroundings.tokens}
          readOnly={readOnly}
          onWrite={write}
          onResetPreset={resetPreset}
        />
      ))}
      {topStep === undefined ||
      grows === undefined ||
      now === undefined ? null : (
        <p className="nx-spacing-rows__grows">
          {spacingGrows(
            topStep.name,
            grows.small,
            grows.large,
            readableNumber(now)
          )}
        </p>
      )}
      {writes.issue === null ? null : (
        <p className="nx-inspector__error" role="alert">
          {writes.issue}
        </p>
      )}
    </div>
  );
}
