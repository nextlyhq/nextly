/**
 * The site's spacing variables as presets: which a spacing value offers,
 * smallest first, which one a stored value holds, and how each is named. The
 * one reading both the spacing rows' lists and a Spacer's Height presets
 * take, so the two offer the same scale the same way. And how a spacing
 * value reads in words: the variable it reads, its range, and its size now.
 *
 * @module spacing-presets
 */
import {
  isTokenRef,
  tokenCustomProperty,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { useCanvasTokenMode } from "../../canvas/prefers-dark";
import { variableGroupOf } from "../../panels/design/tokens-studio";
import { fluidRange, pxAtWidth, readableNumber } from "../../styles/fluid-size";
import {
  spacingFieldLeaf,
  variableLabel,
  variablesFor,
  type SiteVariable,
} from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";
import {
  lengthInPx,
  suitsField,
  variableValueText,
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
 * The site variable a spacing value reads whole: a variable it holds, or one
 * a written value reads (`var(--site-space-card)`, as a block's default
 * writes it). `undefined` for any other value.
 *
 * @param value - a stored value, or a value as the cascade wrote it
 * @param offered - the variables to find it among
 * @param tokenPrefix - the prefix the compile wrote variables under
 */
export function variableOfValue(
  value: StyleValue | undefined,
  offered: readonly SiteVariable[],
  tokenPrefix: string
): SiteVariable | undefined {
  if (isTokenRef(value)) {
    return offered.find(variable => variable.identity === value.$token);
  }
  if (typeof value !== "string") return undefined;
  const property = wholeVariableRead(value);
  if (property === undefined) return undefined;
  return offered.find(
    variable => tokenCustomProperty(variable.identity, tokenPrefix) === property
  );
}

/** A width past any screen, where a fluid length is at its largest. */
const FAR_WIDE = 100_000;

/** A fluid length's sizes, rounded to the px, on a phone and on a desktop. */
interface Growth {
  readonly small: string;
  readonly large: string;
}

/**
 * How a variable grows with the screen: its size at the narrowest screen and
 * the widest, or `undefined` for a size that does not change.
 */
export function growthOf(variable: SiteVariable): Growth | undefined {
  if (fluidRange(variable.value) === undefined) return undefined;
  const narrow = pxAtWidth(variable.value, 0);
  const wide = pxAtWidth(variable.value, FAR_WIDE);
  if (narrow === undefined || wide === undefined || narrow === wide) {
    return undefined;
  }
  return { small: readableNumber(narrow), large: readableNumber(wide) };
}

/** A variable's size at a page width, rounded to the px, if it can be read. */
export function sizeAt(
  variable: SiteVariable,
  width: number
): string | undefined {
  const px = pxAtWidth(variable.value, width);
  return px === undefined ? undefined : readableNumber(px);
}

/**
 * A step's size as its list says it beside its name: "48–80 px" for one that
 * grows with the screen, "16 px" for one size, else its value in words.
 */
export function stepRange(variable: SiteVariable): string {
  const growth = growthOf(variable);
  if (growth !== undefined) return `${growth.small}–${growth.large} px`;
  const px = lengthInPx(variable.value);
  return px === undefined
    ? variableValueText(variable)
    : `${readableNumber(px)} px`;
}
