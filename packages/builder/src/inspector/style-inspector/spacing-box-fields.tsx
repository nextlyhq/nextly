"use client";

/**
 * Padding and Margin as the Style tab draws them: each a group of rows, two
 * linked ("Top & bottom" and "Sides") or four once split with "Set each
 * side", and, under the rows, how a step that grows with the screen grows.
 * How the sides pair into rows and what a row reads live in
 * `spacing-box.tsx`; a row's picker in `spacing-side.tsx`. Also the frame a
 * property drawn as a box of sides is placed in (`SideBoxFrame`).
 *
 * @module spacing-box-fields
 */
import {
  defaultSiteTokens,
  findNode,
  getBlock,
  isTokenRef,
  PADDING_PRESET_PROP,
  PADDING_PRESETS,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { useCanvasWidth } from "../../canvas/canvas-frame-context";
import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import {
  customSpacing,
  SPACING_ROW_WORDS,
  spacingGrows,
  spacingInForce,
} from "../../glossary/editor-words";
import {
  spacingFieldLeaf,
  variableLabel,
  variablesFor,
  type SiteVariable,
} from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";
import { logicalSideGroup, type SideBox } from "../../styles/style-sides";
import { readStyleValue } from "../../styles/style-values";

import { SectionHeld } from "./section-held";
import {
  heldPreset,
  planPresetRelease,
  SECTION_STEPS,
  sectionAxisOf,
  sectionStepOf,
  type SectionAxis,
} from "./section-padding";
import {
  linkingKeeps,
  rowShown,
  sideOfControl,
  spacingRows,
  type RowShown,
  type SideShown,
  type SpacingRow as SpacingRowSpec,
} from "./spacing-box";
import {
  growthOf,
  sizeAt,
  spacingPresets,
  stepRange,
  variableOfValue,
} from "./spacing-presets";
import {
  CUSTOM,
  SpacingRow,
  type SpacingStep,
  type SpacingSteps,
} from "./spacing-side";
import {
  StyleTargetContext,
  TokenPrefixContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import {
  targetKey,
  targetReadOnly,
  useFieldTarget,
} from "./style-field-target";
import type { InspectedStyleProperty } from "./style-inspector";
import { describeProvenance } from "./style-provenance-indicators";
import { storedText } from "./style-text-field";

/**
 * Padding, then Margin where the block offers it, each as its rows.
 */
export function SpacingRows({
  margin,
  padding,
  surroundings,
}: {
  margin: InspectedStyleProperty | undefined;
  padding: InspectedStyleProperty;
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element {
  return (
    <div className="nx-spacing-rows">
      <SpacingGroup property={padding} surroundings={surroundings} />
      {margin === undefined ? null : (
        <SpacingGroup property={margin} surroundings={surroundings} />
      )}
    </div>
  );
}

/** A record a walk may read keys from. */
function isRecord(value: unknown): value is Record<string, StyleValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A zero length as it may be stored or written: "0", "0px", "0rem". */
const ZERO = /^[+-]?0*(?:\.0*)?(?:[a-z%]+)?$/i;

/** A length as a row says it: "24 px", "1.5 rem", "10%". */
function lengthWords(text: string): string {
  const match = /^(-?[\d.]+)([a-z]+)$/i.exec(text.trim());
  return match === null ? text.trim() : `${match[1]} ${match[2]}`;
}

/** What a row reads its values against: the site's variables, and its steps. */
interface RowReading {
  /** The spacing variables a value may read, to name it by. */
  readonly offered: readonly SiteVariable[];
  /** The axis a Section's steps are read on, for a Section's padding. */
  readonly sectionAxis: SectionAxis | undefined;
  /** The prefix the compile wrote variables under. */
  readonly tokenPrefix: string;
}

/** A value, named: a step or variable by its name, a number as written. */
interface Named {
  readonly name: string;
  /** The list item it is, where it is one. */
  readonly key: string | undefined;
  /** A number of its own, said with "Custom" when set here. */
  readonly custom: boolean;
  /** The site variable it reads, for how it grows. */
  readonly variable: SiteVariable | undefined;
}

/** The list key of a site variable, under a prefix so none is taken for None. */
function variableKey(identity: string): string {
  return `token:${identity}`;
}

/** The list key of one of a Section's steps. */
function stepKey(step: string): string {
  return `step:${step}`;
}

/** None: a side holding no space, or nothing set at all. */
const NONE_NAMED: Named = {
  name: SPACING_ROW_WORDS.none,
  key: "none",
  custom: false,
  variable: undefined,
};

/**
 * A site variable a value reads, named: one of a Section's steps by the
 * step's name ("Roomy"), any other by its own ("Card padding").
 */
function variableNamed(
  identity: string,
  variable: SiteVariable | undefined,
  reading: RowReading
): Named {
  const step =
    reading.sectionAxis === undefined
      ? undefined
      : sectionStepOf(identity, reading.sectionAxis);
  const name =
    step?.label ??
    (variable === undefined
      ? identity
      : variableLabel(variable, reading.offered));
  return {
    name,
    key: step === undefined ? variableKey(identity) : stepKey(step.key),
    custom: false,
    variable,
  };
}

/** How a value is named in a row, from what the row reads against. */
function nameOf(value: StyleValue | undefined, reading: RowReading): Named {
  if (value === undefined) return NONE_NAMED;
  const variable = variableOfValue(value, reading.offered, reading.tokenPrefix);
  if (isTokenRef(value)) {
    const named = variableNamed(value.$token, variable, reading);
    // A multiple of a variable is no step of the list.
    return value.times === undefined
      ? named
      : {
          ...named,
          name: `${named.name} × ${String(value.times)}`,
          key: undefined,
          variable: undefined,
        };
  }
  if (variable !== undefined) {
    return variableNamed(variable.identity, variable, reading);
  }
  const text = storedText(value);
  if (ZERO.test(text) && /\d/.test(text)) return NONE_NAMED;
  return {
    name: lengthWords(text),
    key: CUSTOM,
    custom: true,
    variable: undefined,
  };
}

/** What a row's picker says of what its sides show. */
function rowText(shown: RowShown, named: Named): string {
  if (shown.kind === "mixed") return SPACING_ROW_WORDS.mixed;
  if (!shown.own) {
    return spacingInForce(
      named.name,
      shown.source ?? SPACING_ROW_WORDS.siteDefault
    );
  }
  return named.custom ? customSpacing(named.name) : named.name;
}

/** A row's list: None and a Section's steps first, then the site's values. */
function stepsFor(
  control: StyleControl,
  reading: RowReading,
  tokens: SiteTokenSet,
  mode: ReturnType<typeof useCanvasTokenMode>
): SpacingSteps {
  const none: SpacingStep = {
    key: "none",
    label: SPACING_ROW_WORDS.none,
    value: "0",
    size: undefined,
  };
  const axis = reading.sectionAxis;
  const own = new Set<string>();
  const lead: SpacingStep[] = [none];
  if (axis !== undefined) {
    for (const step of SECTION_STEPS) {
      if (step.tokens === undefined) continue;
      own.add(step.tokens.blocks);
      own.add(step.tokens.sides);
      const variable = reading.offered.find(
        each => each.identity === step.tokens?.[axis]
      );
      lead.push({
        key: stepKey(step.key),
        label: step.label,
        value: { $token: step.tokens[axis] },
        size: variable === undefined ? undefined : stepRange(variable),
      });
    }
  }
  const presets = spacingPresets(control, tokens, mode).filter(
    variable => !own.has(variable.identity)
  );
  const rest = presets.map(
    (variable): SpacingStep => ({
      key: variableKey(variable.identity),
      label: variableLabel(variable, presets),
      value: { $token: variable.identity },
      size: stepRange(variable),
    })
  );
  // Without a Section's steps the site's values are the steps themselves.
  return axis === undefined
    ? { lead: [...lead, ...rest], rest: [] }
    : { lead, rest };
}

/** What a side's value in force is read with. */
interface InForceContext {
  readonly provenanceOf: StyleFieldSurroundings["provenanceOf"];
  readonly editing: StyleFieldSurroundings["editing"];
  readonly nodeId: string;
  /** A Section's own stored step, where the block itself is edited. */
  readonly preset: keyof typeof PADDING_PRESETS | undefined;
  readonly tokenPrefix: string;
}

/**
 * What a side shows: its own value where it holds one here; a Section's own
 * stored step, as set on it; else the value in force and where it comes
 * from; and where nothing sets it, CSS's own none.
 */
function sideShownOf(
  control: StyleControl,
  own: StyleValue | undefined,
  context: InForceContext
): SideShown {
  if (own !== undefined) return { own: true, value: own, source: undefined };
  const provenance = context.provenanceOf(control.leaf)?.provenance;
  if (provenance?.kind !== "inherited") {
    return {
      own: false,
      value: undefined,
      source: SPACING_ROW_WORDS.siteDefault,
    };
  }
  const { from, entry } = provenance;
  if (
    context.preset !== undefined &&
    from.kind === "blockType" &&
    from.node === context.nodeId
  ) {
    const axis = sectionAxisOf(sideOfControl(control));
    return {
      own: true,
      value: { $token: PADDING_PRESETS[context.preset][axis] },
      source: undefined,
    };
  }
  const described = describeProvenance(
    provenance,
    context.editing,
    control.leaf.descendant,
    context.tokenPrefix
  );
  const inherited = described?.kind === "inherited" ? described : undefined;
  return {
    own: false,
    value: entry.value,
    source: inherited?.source,
    full: inherited?.full,
  };
}

/**
 * One property's rows, with the button that splits or links them and the
 * line under them for a step that grows with the screen.
 */
function SpacingGroup({
  property,
  surroundings,
}: {
  property: InspectedStyleProperty;
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element {
  const id = React.useId();
  const { editor, nodeId, state, breakpoint, policy, orientation } =
    surroundings;
  const target = React.useContext(StyleTargetContext);
  const sectionHeld = React.useContext(SectionHeld);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  const mode = useCanvasTokenMode();
  const width = useCanvasWidth();
  // Split by the author, for the block, target, device and state it was
  // split on: another block opens linked.
  const at = [targetKey(target), nodeId, state, breakpoint].join(" ");
  const [splitAt, setSplitAt] = React.useState<string | undefined>();
  const linked = splitAt !== at;
  // The whole property, so a row's sides are written, and cleared, as one.
  const writes = useFieldTarget({
    editor,
    nodeId,
    address: { state, breakpoint, property: property.property, path: [] },
    policy,
  });
  const node = findNode(editor.document.nodes, nodeId);
  const sides = logicalSideGroup(property.controls) ?? property.controls;
  const readOnly =
    sectionHeld || targetReadOnly(target, editor, nodeId) !== undefined;
  const tokens = surroundings.tokens ?? { tokens: defaultSiteTokens() };
  const first = sides[0];
  const offered =
    first === undefined
      ? []
      : variablesFor(spacingFieldLeaf(first.leaf), tokens, mode);
  // A Section's padding reads its own steps; its stored step, where the
  // block itself is edited, reads as set on it.
  const section =
    property.property === "padding" &&
    node !== undefined &&
    getBlock(node.type)?.props?.[PADDING_PRESET_PROP] !== undefined;
  const preset =
    section && node !== undefined && target.kind === "block"
      ? heldPreset(node)
      : undefined;
  const ownAt = (control: StyleControl) =>
    readStyleValue(writes.styles, {
      state,
      breakpoint,
      property: property.property,
      path: control.path,
    });
  const sideShown = (control: StyleControl): SideShown =>
    sideShownOf(control, ownAt(control), {
      provenanceOf: surroundings.provenanceOf,
      editing: surroundings.editing,
      nodeId,
      preset,
      tokenPrefix,
    });
  const readingOf = (row: SpacingRowSpec): RowReading => ({
    offered,
    tokenPrefix,
    sectionAxis:
      section && row.controls[0] !== undefined
        ? sectionAxisOf(sideOfControl(row.controls[0]))
        : undefined,
  });
  // The whole property written in one edit: a record of its sides, or
  // nothing once none is left.
  const writeWhole = (next: Record<string, StyleValue>) =>
    Object.keys(next).length === 0 ? writes.commit(null) : writes.commit(next);
  const stored = isRecord(writes.stored) ? writes.stored : {};
  const reset = (row: SpacingRowSpec) => {
    if (readOnly) return;
    const set = row.controls.filter(control => ownAt(control) !== undefined);
    if (set.length > 0) {
      const next = { ...stored };
      for (const control of set) delete next[sideOfControl(control)];
      writeWhole(next);
      return;
    }
    // The Section's own step: released, the other sides kept as they look.
    if (node === undefined || preset === undefined) return;
    const resetSides = new Set(row.controls.map(sideOfControl));
    const kept = sides.map(sideOfControl).filter(side => !resetSides.has(side));
    const op = planPresetRelease(node, kept);
    if (op !== null) editor.apply(op);
  };
  const toggle = () => {
    if (linked) {
      setSplitAt(at);
      return;
    }
    // Linked again: the top's value to the bottom, the left's to the right.
    const next = { ...stored };
    for (const pair of linkingKeeps(sides, orientation)) {
      const kept = next[pair.keep];
      if (kept === undefined) delete next[pair.across];
      else next[pair.across] = kept;
    }
    const changed = JSON.stringify(next) !== JSON.stringify(stored);
    if (changed && writeWhole(next) === "refused") return;
    setSplitAt(undefined);
  };
  const rows = spacingRows(sides, orientation, linked).map(row => {
    const reading = readingOf(row);
    const each = row.controls.map(sideShown);
    const shown = rowShown(each);
    const named =
      shown.kind === "one"
        ? nameOf(shown.value, reading)
        : nameOf(undefined, reading);
    return { row, reading, shown, named };
  });
  const growing = rows.find(
    ({ shown, named }) =>
      shown.kind === "one" &&
      named.variable !== undefined &&
      growthOf(named.variable) !== undefined
  );
  const headingId = `${id}-heading`;
  return (
    <div
      className="nx-spacing-group"
      role="group"
      aria-labelledby={headingId}
      data-property={property.property}
      data-linked={linked ? "" : "false"}
    >
      <div className="nx-spacing-group__head">
        <span className="nx-spacing-group__title" id={headingId}>
          {property.label}
        </span>
        <button
          type="button"
          className="nx-spacing-group__link"
          disabled={readOnly}
          onClick={toggle}
          aria-label={`${
            linked ? SPACING_ROW_WORDS.setEachSide : SPACING_ROW_WORDS.linkSides
          }: ${property.label}`}
        >
          {linked ? SPACING_ROW_WORDS.setEachSide : SPACING_ROW_WORDS.linkSides}
        </button>
      </div>
      {rows.map(({ row, reading, shown, named }) => {
        const [control] = row.controls;
        if (control === undefined) return null;
        const own = shown.own;
        return (
          <SpacingRow
            key={row.key}
            id={`${id}-${row.key}`}
            label={row.label}
            sides={row.controls.map(sideOfControl).join(" ")}
            actionName={`${row.label} ${property.label.toLowerCase()}`}
            text={rowText(shown, named)}
            own={own}
            chosen={shown.kind === "one" && own ? named.key : undefined}
            steps={stepsFor(control, reading, tokens, mode)}
            control={control}
            custom={
              shown.kind === "one" && own && named.custom
                ? shown.value
                : undefined
            }
            inForce={inForceHint(shown, named, width)}
            tokens={surroundings.tokens}
            readOnly={readOnly}
            resetWords={SPACING_ROW_WORDS.backToDefault}
            cssNames={row.controls.map(each => each.leaf.cssProperty)}
            summary={property.summary}
            source={shown.kind === "one" && !own ? shown.full : undefined}
            onPick={value =>
              writes.commitSides(
                row.controls.map(each => each.path),
                value
              )
            }
            onReset={() => reset(row)}
          />
        );
      })}
      <GrowthLine named={growing?.named} width={width} />
      {writes.issue === null ? null : (
        <p className="nx-inspector__error" role="alert">
          {writes.issue}
        </p>
      )}
    </div>
  );
}

/** The value in force as a custom number's hint: its size now, in px. */
function inForceHint(
  shown: RowShown,
  named: Named,
  width: number
): string | undefined {
  if (shown.kind !== "one") return undefined;
  if (named.variable !== undefined) {
    const now = sizeAt(named.variable, width);
    return now === undefined ? undefined : `${now}px`;
  }
  return typeof shown.value === "string" ? shown.value : undefined;
}

/**
 * Under the rows, for the first that shows a step growing with the screen:
 * how it grows, and its size at the width the canvas shows now.
 */
function GrowthLine({
  named,
  width,
}: {
  named: Named | undefined;
  width: number;
}): React.JSX.Element | null {
  const variable = named?.variable;
  if (named === undefined || variable === undefined) return null;
  const growth = growthOf(variable);
  const now = sizeAt(variable, width);
  if (growth === undefined || now === undefined) return null;
  return (
    <p className="nx-spacing-group__growth">
      {spacingGrows(named.name, growth.small, growth.large, now)}
    </p>
  );
}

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
  children,
}: {
  box: SideBox;
  children: React.ReactNode;
}): React.JSX.Element {
  if (!box.boxed || box.axes === undefined) return <>{children}</>;
  return (
    <div
      className="nx-style-inspector__side-box"
      // Read by the stylesheet, which owns the arrangement.
      data-sides="logical"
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
