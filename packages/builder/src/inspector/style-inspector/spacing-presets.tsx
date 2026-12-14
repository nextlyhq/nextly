/**
 * The site's spacing variables as presets: which a spacing value offers,
 * smallest first, which one a stored value holds, and how each is named. The
 * one reading both the Padding and Margin rows' named steps and a Spacer's
 * Height presets take, so the two offer the same scale the same way.
 *
 * @module spacing-presets
 */
import {
  isTokenRef,
  PADDING_PRESETS,
  tokenCustomProperty,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { useCanvasTokenMode } from "../../canvas/prefers-dark";
import {
  customSpacing,
  scaledSpacing,
  SPACING_ROW_WORDS,
  spacingStepRange,
} from "../../glossary/editor-words";
import { variableGroupOf } from "../../panels/design/tokens-studio";
import { fluidRange, pxAtWidth, readableNumber } from "../../styles/fluid-size";
import {
  spacingFieldLeaf,
  variableFor,
  variableLabel,
  variablesFor,
  type SiteVariable,
} from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";
import {
  lengthInPx,
  suitsField,
  variableValueText,
  variableValueTitle,
} from "../../styles/style-variables";

import { wholeVariableRead } from "./site-default-source";
import { storedText } from "./style-text-field";

/** "None", the preset that writes nothing between the edges. */
export const NONE = "zero";

/**
 * A preset's key in the radio group: a variable's under a prefix, so no
 * variable's identity ("none", "zero") can be taken for the zero preset.
 */
export function presetKey(identity: string): string {
  return `token:${identity}`;
}

/** The variable a preset's key stands for, or none for the zero preset. */
export function identityOfKey(key: string): string | undefined {
  return key.startsWith("token:") ? key.slice("token:".length) : undefined;
}

/** A zero length as it may be stored: "0", "0px", "0rem". */
const ZERO = /^[+-]?0*(?:\.0*)?(?:[a-z%]+)?$/i;

/**
 * The site's spacing variables: those suited to what the field is for first
 * (a padding's presets on a padding), then the rest of the spacing. Each part
 * keeps the order an author put them in in Design, and smallest first, the
 * order a scale is read in, for any the site's order doesn't name (all of
 * them, on a site where no one ordered the spacing). One with no single size
 * (fluid, or through a function) goes last among those.
 */
export function spacingPresets(
  control: StyleControl,
  tokens: SiteTokenSet | undefined,
  mode: ReturnType<typeof useCanvasTokenMode>
): readonly SiteVariable[] {
  const size = (variable: SiteVariable): number =>
    lengthInPx(variable.value) ?? Number.POSITIVE_INFINITY;
  // As Design lists them: `variablesFor` keeps the site's stored order. Read
  // as a spacing field, so a Spacer's height, which writes a height, keeps
  // the spacing values.
  const listed = variablesFor(
    spacingFieldLeaf(control.leaf),
    tokens,
    mode
  ).filter(
    variable =>
      variable.kind === "dimension" && variableGroupOf(variable) === "spacing"
  );
  const named = new Set(tokens?.order ?? []);
  const ordered = listed.filter(variable => named.has(variable.identity));
  const rest = listed
    .filter(variable => !named.has(variable.identity))
    .sort((a, b) => size(a) - size(b));
  // Those suited to the field first; a stable sort keeps each part's order.
  const css = control.leaf.cssProperty;
  const part = (variable: SiteVariable): number =>
    suitsField(variable, css) ? 0 : 1;
  return [...ordered, ...rest].sort((a, b) => part(a) - part(b));
}

/**
 * The preset to mark: the one the side holds, where the popover offers it. A
 * variable that is not a spacing preset (a radius) marks none, so the first
 * preset keeps the group's Tab stop.
 */
export function offeredPreset(
  stored: StyleValue | undefined,
  presets: readonly SiteVariable[]
): string | undefined {
  const held = heldPreset(stored);
  return held === NONE ||
    presets.some(preset => presetKey(preset.identity) === held)
    ? held
    : undefined;
}

/** The preset a side holds: its variable, "None" for a zero, else none. */
function heldPreset(stored: StyleValue | undefined): string | undefined {
  if (isTokenRef(stored)) return presetKey(stored.$token);
  if (stored === undefined) return undefined;
  return ZERO.test(storedText(stored)) && /\d/.test(storedText(stored))
    ? NONE
    : undefined;
}

/** Each preset's name, then its value in a quieter tone; "None" first. */
export function presetLabels(
  presets: readonly SiteVariable[]
): Readonly<Record<string, React.ReactNode>> {
  const labels: Record<string, React.ReactNode> = {
    [NONE]: (
      <>
        None <span className="nx-spacing-popover__preset-value">0</span>
      </>
    ),
  };
  for (const preset of presets) {
    labels[presetKey(preset.identity)] = (
      <>
        {/* Qualified where two presets share a name, as every variable
            list here qualifies it. */}
        {variableLabel(preset, presets)}{" "}
        <span className="nx-spacing-popover__preset-value">
          {variableValueText(preset)}
        </span>
      </>
    );
  }
  return labels;
}

/**
 * What a preset's tooltip says of a value its chip says in brief: a fluid
 * one in full ("48 px on small screens, growing to 80 px on large ones").
 * None for a value the chip says whole.
 */
export function presetSummaries(
  presets: readonly SiteVariable[]
): Readonly<Record<string, string>> {
  const summaries: Record<string, string> = {};
  for (const preset of presets) {
    const full = variableValueTitle(preset);
    if (full !== variableValueText(preset)) {
      summaries[presetKey(preset.identity)] = full;
    }
  }
  return summaries;
}

/** One step a spacing row offers: a named value of the site's, or None. */
export interface SpacingStep {
  /** Its key in the list: {@link NONE}, or {@link presetKey} of a variable. */
  readonly key: string;
  /** What the row and the list call it: "Roomy", "Card padding", "None". */
  readonly name: string;
  /** What choosing it writes. */
  readonly value: StyleValue;
  /** The variable it reads, for every step but None. */
  readonly identity: string | undefined;
  /** Its size in the list, beside its name: "72–120 px". */
  readonly range: string | undefined;
  /**
   * Its smallest and largest size, where it grows with the screen, and the
   * length it grows by, to measure at the canvas's width.
   */
  readonly grows:
    | {
        readonly small: string;
        readonly large: string;
        readonly length: string;
      }
    | undefined;
}

/** The steps a row offers: its named ones first, then the rest of the site's. */
export interface SpacingSteps {
  readonly named: readonly SpacingStep[];
  readonly more: readonly SpacingStep[];
}

/** A page width past any screen size, where a fluid length is at its end. */
const FAR_WIDE = 100_000;

/**
 * A value's smallest and largest size in px, read as `fluidReading` reads a
 * fluid length (from a page of no width and one past any screen), or its one
 * size; `undefined` for a value that is not a length.
 */
function sizesOf(
  value: string
): { readonly small: string; readonly large: string } | undefined {
  const narrow = pxAtWidth(value, 0);
  const wide = pxAtWidth(value, FAR_WIDE);
  if (narrow === undefined || wide === undefined) return undefined;
  return { small: readableNumber(narrow), large: readableNumber(wide) };
}

/** A variable as a step, named as the lists name it or by a name given. */
function variableStep(
  identity: string,
  variable: SiteVariable | undefined,
  name: string
): SpacingStep {
  const sizes = variable === undefined ? undefined : sizesOf(variable.value);
  const fluid =
    variable !== undefined &&
    fluidRange(variable.value) !== undefined &&
    sizes !== undefined &&
    sizes.small !== sizes.large;
  return {
    key: presetKey(identity),
    name,
    value: { $token: identity },
    identity,
    range:
      sizes === undefined
        ? variable?.value
        : spacingStepRange(sizes.small, sizes.large),
    grows: fluid ? { ...sizes, length: variable.value } : undefined,
  };
}

/** "None", which writes no space between the edges. */
const NONE_STEP: SpacingStep = {
  key: NONE,
  name: SPACING_ROW_WORDS.none,
  value: "0",
  identity: undefined,
  range: spacingStepRange("0", "0"),
  grows: undefined,
};

/**
 * A Section's own steps for one side: Compact, Normal and Roomy, each the
 * variable its padding preset pads that side from (`padding-preset.ts` in the
 * engine), above and below the content or beside it.
 */
export function sectionStepIdentities(
  blockSide: boolean
): readonly { readonly name: string; readonly identity: string }[] {
  const pair = blockSide ? "blocks" : "sides";
  return [
    {
      name: SPACING_ROW_WORDS.compact,
      identity: PADDING_PRESETS.compact[pair],
    },
    {
      name: SPACING_ROW_WORDS.normal,
      identity: blockSide ? "space.section-y" : "space.gutter",
    },
    { name: SPACING_ROW_WORDS.roomy, identity: PADDING_PRESETS.roomy[pair] },
  ];
}

/**
 * The steps a spacing row offers for a side: None, then a Section's
 * Compact, Normal and Roomy on its padding, then the site's spacing
 * variables as the presets list them ({@link spacingPresets}), so a row
 * offers every value a side's presets offered.
 */
export function spacingSteps(
  control: StyleControl,
  tokens: SiteTokenSet | undefined,
  mode: ReturnType<typeof useCanvasTokenMode>,
  section: boolean
): SpacingSteps {
  const presets = spacingPresets(control, tokens, mode);
  const blockSide = (control.path[0] ?? "").startsWith("block");
  const own = section ? sectionStepIdentities(blockSide) : [];
  const named = [
    NONE_STEP,
    ...own.map(step =>
      variableStep(
        step.identity,
        variableFor(step.identity, tokens, mode),
        step.name
      )
    ),
  ];
  const taken = new Set(own.map(step => step.identity));
  const more = presets
    .filter(preset => !taken.has(preset.identity))
    .map(preset =>
      variableStep(preset.identity, preset, variableLabel(preset, presets))
    );
  return section ? { named, more } : { named: [...named, ...more], more: [] };
}

/** Every step of a list, named ones first. */
export function allSteps(steps: SpacingSteps): readonly SpacingStep[] {
  return [...steps.named, ...steps.more];
}

/** A number and its unit, as a custom value is written: "24px", "1.5rem". */
const MEASURE = /^([+-]?\d*\.?\d+)([a-z%]*)$/i;

/**
 * What a row shows of a value, stored on the block or reaching it as CSS:
 * the step it is, by name; "None" for a zero; "Custom · 24 px" for any
 * other number, the only words with a unit; else the value as written.
 */
export function stepText(
  value: StyleValue | string,
  steps: SpacingSteps,
  tokenPrefix: string
): { readonly text: string; readonly step: SpacingStep | undefined } {
  const listed = allSteps(steps);
  if (isTokenRef(value)) {
    const step = listed.find(each => each.identity === value.$token);
    const name = step?.name ?? value.$token;
    // A scaled step draws a size of its own, so no step in the list is it.
    if (value.times !== undefined && value.times !== 1) {
      return { text: scaledSpacing(name, value.times), step: undefined };
    }
    return { text: name, step };
  }
  const text = storedText(value).trim();
  const read = wholeVariableRead(text);
  if (read !== undefined) {
    const step = listed.find(
      each =>
        each.identity !== undefined &&
        tokenCustomProperty(each.identity, tokenPrefix) === read
    );
    if (step !== undefined) return { text: step.name, step };
  }
  if (ZERO.test(text) && /\d/.test(text)) {
    return { text: NONE_STEP.name, step: NONE_STEP };
  }
  const measure = MEASURE.exec(text);
  if (measure !== null) {
    return {
      text: customSpacing(measure[1] ?? "", measure[2] || "px"),
      step: undefined,
    };
  }
  return { text, step: undefined };
}
