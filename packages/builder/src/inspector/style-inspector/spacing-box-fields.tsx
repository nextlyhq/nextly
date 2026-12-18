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
  BASE_BREAKPOINT,
  defaultSiteTokens,
  findNode,
  getBlock,
  isTokenRef,
  PADDING_PRESET_PROP,
  PADDING_PRESETS,
  type BlockNode,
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
  siteVariables,
  spacingFieldLeaf,
  variableLabel,
  variablesFor,
  type SiteVariable,
} from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";
import { logicalSideGroup, type SideBox } from "../../styles/style-sides";
import { readStyleValue } from "../../styles/style-values";
import { valuesForField } from "../../styles/style-variables";
import { withSectionFold } from "../panel-folds";
import { usePanelFolds } from "../panel-folds-context";

import {
  gapStartingNumber,
  MarginGapLine,
  useMarginGap,
  type MarginGap,
} from "./margin-gap";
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
  lengthWords,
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
  type CommitOutcome,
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

/**
 * CSS a row cannot say as written: a function (`var()`, `calc()`,
 * `clamp()`). A number ("24px") or a keyword ("auto") reads as it is.
 */
const A_FUNCTION = /\(/;

/** What a row reads its values against: the site's variables, and its steps. */
interface RowReading {
  /** The spacing variables a value may read, to name it by. */
  readonly offered: readonly SiteVariable[];
  /**
   * Every variable the site declares: a value may read one no list offers
   * (a Button's padding reads the button's own), still named by its name.
   */
  readonly known: readonly SiteVariable[];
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
  const variable =
    variableOfValue(value, reading.offered, reading.tokenPrefix) ??
    variableOfValue(value, reading.known, reading.tokenPrefix);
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
    // CSS no step or variable names (a calc, a variable the site does not
    // declare) is said in words, never shown as code.
    name: A_FUNCTION.test(text)
      ? SPACING_ROW_WORDS.cssValue
      : lengthWords(text),
    key: CUSTOM,
    custom: true,
    variable: undefined,
  };
}

/** What a row's picker says of what its sides show. */
function rowText(shown: RowShown, named: Named): string {
  if (shown.kind === "mixed") return SPACING_ROW_WORDS.mixed;
  if (!shown.own) {
    return shown.source === undefined
      ? named.name
      : spacingInForce(named.name, shown.source);
  }
  return named.custom ? customSpacing(named.name) : named.name;
}

/**
 * A row's list: None and a Section's steps first, then the site's values for
 * the row's kind of spacing, and apart from them the ones for another.
 */
function stepsFor(
  control: StyleControl,
  reading: RowReading,
  tokens: SiteTokenSet,
  mode: ReturnType<typeof useCanvasTokenMode>,
  /** The variable the row holds, listed whatever it is for. */
  held: string | undefined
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
      // Each variable once: as the step it stands for on this row's axis.
      own.add(step.tokens[axis]);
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
  const stepOf = (variable: SiteVariable): SpacingStep => ({
    key: variableKey(variable.identity),
    label: variableLabel(variable, presets),
    value: { $token: variable.identity },
    size: stepRange(variable),
  });
  const values = valuesForField(presets, control.leaf.cssProperty, held);
  const fitting = values.fitting.map(stepOf);
  const more = values.rest.map(stepOf);
  // Without a Section's steps the site's values are the steps themselves.
  return axis === undefined
    ? { lead: [...lead, ...fitting], rest: undefined, more }
    : { lead, rest: fitting, more };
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
  if (provenance === undefined || provenance.kind === "unset") {
    return {
      own: false,
      value: undefined,
      source: SPACING_ROW_WORDS.siteDefault,
    };
  }
  // A value the cascade can't name a source for: shown, with none named.
  if (provenance.kind !== "inherited") {
    return { own: false, value: provenance.entry.value, source: undefined };
  }
  const { from, entry } = provenance;
  if (from.kind === "blockType" && from.node === context.nodeId) {
    return storedStepShown(control, entry.value, context.preset);
  }
  return inForceShown(provenance, control, context);
}

/** A value in force from another tier, with where it comes from. */
function inForceShown(
  provenance: Extract<
    NonNullable<ReturnType<InForceContext["provenanceOf"]>>["provenance"],
    { kind: "inherited" }
  >,
  control: StyleControl,
  context: InForceContext
): SideShown {
  const described = describeProvenance(
    provenance,
    context.editing,
    control.leaf.descendant,
    context.tokenPrefix
  );
  const inherited = described?.kind === "inherited" ? described : undefined;
  return {
    own: false,
    value: provenance.entry.value,
    source: inherited?.source,
    full: inherited?.full,
  };
}

/**
 * A side the Section's own stored step pads: set here where the step can be
 * released, on the block's Normal state on Desktop; elsewhere in force from
 * the block.
 */
function storedStepShown(
  control: StyleControl,
  written: string,
  preset: keyof typeof PADDING_PRESETS | undefined
): SideShown {
  if (preset === undefined) {
    return { own: false, value: written, source: SPACING_ROW_WORDS.thisBlock };
  }
  const axis = sectionAxisOf(sideOfControl(control));
  return {
    own: true,
    value: { $token: PADDING_PRESETS[preset][axis] },
    source: undefined,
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
  const width = useCanvasWidth();
  const group = useGroupReading(property, surroundings);
  const edits = useGroupEdits(group, surroundings);
  // The gap of the container holding the block, which its top margin meets:
  // read for the Margin alone.
  const gap = useMarginGap(surroundings, property.property === "margin");
  const rows = spacingRows(group.sides, surroundings.orientation, edits.linked)
    .map(row => readRow(row, group))
    .filter(each => each.control !== undefined);
  const growing = rows.find(
    ({ shown, named }) =>
      shown.kind === "one" &&
      named.variable !== undefined &&
      growthOf(named.variable) !== undefined
  );
  const headingId = `${id}-heading`;
  const issueId = `${id}-issue`;
  const toggleWords = edits.linked
    ? SPACING_ROW_WORDS.setEachSide
    : SPACING_ROW_WORDS.linkSides;
  return (
    <div
      className="nx-spacing-group"
      role="group"
      aria-labelledby={headingId}
      data-property={property.property}
      data-linked={edits.linked ? "" : "false"}
    >
      <div className="nx-spacing-group__head">
        <span className="nx-spacing-group__title" id={headingId}>
          {property.label}
        </span>
        <button
          type="button"
          className="nx-spacing-group__link"
          // Splitting writes nothing, so it is offered on a block held
          // from changes too; linking again writes.
          disabled={group.readOnly && !edits.linked}
          onClick={edits.toggle}
          aria-label={`${toggleWords}: ${property.label}`}
        >
          {toggleWords}
        </button>
      </div>
      {rows.map(each => (
        <GroupRow
          key={each.row.key}
          id={`${id}-${each.row.key}`}
          // A refused write's reason, which a number being typed is marked
          // invalid by and described by.
          refusedBy={group.writes.issue === null ? undefined : issueId}
          read={each}
          property={property}
          group={group}
          width={width}
          tokens={surroundings.tokens}
          gap={gap}
          onPick={value => edits.pick(each.row, value)}
          onReset={() => edits.reset(each.row)}
        />
      ))}
      <MarginGapLine gap={gap} />
      <GrowthLine named={growing?.named} width={width} />
      {group.writes.issue === null ? null : (
        <p className="nx-inspector__error" role="alert" id={issueId}>
          {group.writes.issue}
        </p>
      )}
    </div>
  );
}

/** The Style section the rows are drawn in, by the label its fold is kept under. */
const SPACING_SECTION = "Spacing";

/** What a property's rows read, written through one field of the property. */
interface GroupReading {
  readonly writes: ReturnType<typeof useFieldTarget>;
  readonly node: BlockNode | undefined;
  readonly sides: readonly StyleControl[];
  readonly readOnly: boolean;
  readonly tokens: SiteTokenSet;
  readonly mode: ReturnType<typeof useCanvasTokenMode>;
  /** The Section's own stored step, where it can be released here. */
  readonly preset: keyof typeof PADDING_PRESETS | undefined;
  /** What a side holds at the address edited. */
  readonly ownAt: (control: StyleControl) => StyleValue | undefined;
  readonly sideShown: (control: StyleControl) => SideShown;
  readonly readingOf: (row: SpacingRowSpec) => RowReading;
  /** What a side would show without a value of its own here. */
  readonly beneathOf: (control: StyleControl) => StyleValue | undefined;
  /**
   * A value a side shows, as a side would store it: a site variable it
   * reads by its reference, nothing at all as a zero.
   */
  readonly storable: (value: StyleValue | undefined) => StyleValue;
}

/** Whether two stored values are the same value. */
function sameStored(a: StyleValue, b: StyleValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether a property's rows read a Section's steps: a Section's padding. */
function readsSectionSteps(
  property: InspectedStyleProperty,
  node: BlockNode | undefined
): boolean {
  return (
    property.property === "padding" &&
    getBlock(node?.type ?? "")?.props?.[PADDING_PRESET_PROP] !== undefined
  );
}

/**
 * The Section's stored step, where it can be released: one setting of the
 * block for every device and state, so on the block itself, on its Normal
 * state on Desktop.
 */
function releasablePreset(
  section: boolean,
  node: BlockNode | undefined,
  target: React.ContextType<typeof StyleTargetContext>,
  state: StyleFieldSurroundings["state"],
  breakpoint: StyleFieldSurroundings["breakpoint"]
): keyof typeof PADDING_PRESETS | undefined {
  const here =
    section &&
    target.kind === "block" &&
    state === "base" &&
    breakpoint === BASE_BREAKPOINT;
  return here && node !== undefined ? heldPreset(node) : undefined;
}

function useGroupReading(
  property: InspectedStyleProperty,
  surroundings: StyleFieldSurroundings
): GroupReading {
  const { editor, nodeId, state, breakpoint, policy } = surroundings;
  const target = React.useContext(StyleTargetContext);
  const sectionHeld = React.useContext(SectionHeld);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  const mode = useCanvasTokenMode();
  // The whole property, so a row's sides are written, and cleared, as one.
  const writes = useFieldTarget({
    editor,
    nodeId,
    address: { state, breakpoint, property: property.property, path: [] },
    policy,
  });
  const node = findNode(editor.document.nodes, nodeId);
  const sides = logicalSideGroup(property.controls) ?? property.controls;
  const tokens = surroundings.tokens ?? { tokens: defaultSiteTokens() };
  const first = sides[0];
  const offered =
    first === undefined
      ? []
      : variablesFor(spacingFieldLeaf(first.leaf), tokens, mode);
  const known = siteVariables(tokens, mode);
  const section = readsSectionSteps(property, node);
  const preset = releasablePreset(section, node, target, state, breakpoint);
  const ownAt = (control: StyleControl) =>
    readStyleValue(writes.styles, {
      state,
      breakpoint,
      property: property.property,
      path: control.path,
    });
  return {
    writes,
    node,
    sides,
    readOnly:
      sectionHeld || targetReadOnly(target, editor, nodeId) !== undefined,
    tokens,
    mode,
    preset,
    ownAt,
    sideShown: control =>
      sideShownOf(control, ownAt(control), {
        provenanceOf: surroundings.provenanceOf,
        editing: surroundings.editing,
        nodeId,
        preset,
        tokenPrefix,
      }),
    beneathOf: control => {
      if (ownAt(control) === undefined) {
        return sideShownOf(control, undefined, {
          provenanceOf: surroundings.provenanceOf,
          editing: surroundings.editing,
          nodeId,
          preset,
          tokenPrefix,
        }).value;
      }
      const beneath = surroundings.provenanceOf(control.leaf)?.beneath;
      return beneath === undefined || beneath.kind === "unset"
        ? undefined
        : beneath.entry.value;
    },
    storable: value => {
      if (value === undefined) return "0";
      if (isTokenRef(value) || typeof value !== "string") return value;
      const variable = variableOfValue(value, offered, tokenPrefix);
      return variable === undefined ? value : { $token: variable.identity };
    },
    readingOf: row => ({
      offered,
      known,
      tokenPrefix,
      sectionAxis:
        section && row.controls[0] !== undefined
          ? sectionAxisOf(sideOfControl(row.controls[0]))
          : undefined,
    }),
  };
}

/**
 * A property's edits: a step picked for a row, a row reset, and the sides
 * split or linked again. Each is one edit, and each keeps the Spacing
 * section open, which would otherwise close under the row as the last value
 * it holds goes.
 */
function useGroupEdits(
  group: GroupReading,
  surroundings: StyleFieldSurroundings
): {
  readonly linked: boolean;
  readonly toggle: () => void;
  readonly pick: (row: SpacingRowSpec, value: StyleValue) => CommitOutcome;
  readonly reset: (row: SpacingRowSpec) => void;
} {
  const { nodeId, state, breakpoint, editor, orientation } = surroundings;
  const target = React.useContext(StyleTargetContext);
  const { change } = usePanelFolds();
  // Split by the author, for the block, target, device and state it was
  // split on: another block opens linked.
  const at = [targetKey(target), nodeId, state, breakpoint].join(" ");
  const [splitAt, setSplitAt] = React.useState<string | undefined>();
  const linked = splitAt !== at;
  const keepOpen = () =>
    change(folds => withSectionFold(folds, "style", SPACING_SECTION, true));
  const stored = isRecord(group.writes.stored) ? group.writes.stored : {};
  // The whole property written in one edit: a record of its sides, or
  // nothing once none is left.
  const writeWhole = (next: Record<string, StyleValue>) => {
    keepOpen();
    return Object.keys(next).length === 0
      ? group.writes.commit(null)
      : group.writes.commit(next);
  };
  const reset = (row: SpacingRowSpec) => {
    if (group.readOnly) return;
    const set = row.controls.filter(
      control => group.ownAt(control) !== undefined
    );
    if (set.length > 0) {
      const next = { ...stored };
      for (const control of set) delete next[sideOfControl(control)];
      writeWhole(next);
      return;
    }
    // The Section's own step: one setting for both rows, released.
    if (group.node === undefined || group.preset === undefined) return;
    const op = planPresetRelease(group.node);
    if (op === null) return;
    keepOpen();
    editor.apply(op);
  };
  const toggle = () => {
    if (linked) {
      setSplitAt(at);
      return;
    }
    // Linked again: the bottom shows what the top shows, the right what
    // the left shows, whether the kept side holds its value here or not.
    const next = { ...stored };
    const bySide = new Map(
      group.sides.map(control => [sideOfControl(control), control])
    );
    for (const pair of linkingKeeps(group.sides, orientation)) {
      const keep = bySide.get(pair.keep);
      const across = bySide.get(pair.across);
      if (keep === undefined || across === undefined) continue;
      const shown = group.storable(group.sideShown(keep).value);
      // Where the side across shows it once its own value goes, it needs
      // none; else it takes the kept side's value as its own.
      if (sameStored(group.storable(group.beneathOf(across)), shown)) {
        delete next[pair.across];
      } else {
        next[pair.across] = shown;
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(stored);
    if (changed && writeWhole(next) === "refused") return;
    setSplitAt(undefined);
  };
  return {
    linked,
    toggle,
    pick: (row, value) => {
      keepOpen();
      return group.writes.commitSides(
        row.controls.map(each => each.path),
        value
      );
    },
    reset,
  };
}

/** One row as it reads: its sides, what they show, and how it is named. */
interface RowRead {
  readonly row: SpacingRowSpec;
  readonly control: StyleControl | undefined;
  readonly reading: RowReading;
  readonly shown: RowShown;
  readonly named: Named;
}

function readRow(row: SpacingRowSpec, group: GroupReading): RowRead {
  const reading = group.readingOf(row);
  const shown = rowShown(row.controls.map(group.sideShown), group.storable);
  return {
    row,
    control: row.controls[0],
    reading,
    shown,
    named: nameOf(shown.kind === "one" ? shown.value : undefined, reading),
  };
}

/**
 * What a row's picker is given of what it shows: whether it is set here, the
 * list item it holds, a number of its own, and where a value in force comes
 * from, in full.
 */
function rowState(
  shown: RowShown,
  named: Named
): {
  own: boolean;
  chosen: string | undefined;
  custom: StyleValue | undefined;
  source: string | undefined;
} {
  if (shown.kind === "mixed") {
    return {
      own: shown.own,
      chosen: undefined,
      custom: undefined,
      source: undefined,
    };
  }
  return shown.own
    ? {
        own: true,
        chosen: named.key,
        custom: named.custom ? shown.value : undefined,
        source: undefined,
      }
    : { own: false, chosen: undefined, custom: undefined, source: shown.full };
}

/** A row of a property's group, as its picker draws it. */
function GroupRow({
  id,
  refusedBy,
  read,
  property,
  group,
  width,
  tokens,
  gap,
  onPick,
  onReset,
}: {
  id: string;
  /** The id of why the group's last write was refused, while one was. */
  refusedBy: string | undefined;
  read: RowRead;
  property: InspectedStyleProperty;
  group: GroupReading;
  width: number;
  tokens: SiteTokenSet | undefined;
  /** The gap the block's top margin meets, for a Margin row writing it. */
  gap: MarginGap | undefined;
  onPick: (value: StyleValue) => CommitOutcome;
  onReset: () => void;
}): React.JSX.Element | null {
  const { row, control, reading, shown, named } = read;
  if (control === undefined) return null;
  const { own, chosen, custom, source } = rowState(shown, named);
  return (
    <SpacingRow
      id={id}
      refusedBy={refusedBy}
      label={row.label}
      sides={row.controls.map(sideOfControl).join(" ")}
      actionName={`${row.label} ${property.label.toLowerCase()}`}
      text={rowText(shown, named)}
      own={own}
      chosen={chosen}
      steps={stepsFor(
        control,
        reading,
        group.tokens,
        group.mode,
        chosen === undefined ? undefined : named.variable?.identity
      )}
      control={control}
      custom={custom}
      // Where nothing else is in force on a row writing the block's top, the
      // container's gap is: "Custom…" starts from it.
      inForce={
        inForceHint(shown, named, width) ??
        (row.controls.some(each => sideOfControl(each) === "blockStart")
          ? gapStartingNumber(gap)
          : undefined)
      }
      tokens={tokens}
      readOnly={group.readOnly}
      resetWords={SPACING_ROW_WORDS.backToDefault}
      cssNames={row.controls.map(each => each.leaf.cssProperty)}
      summary={property.summary}
      source={source}
      onPick={onPick}
      onReset={onReset}
    />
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
