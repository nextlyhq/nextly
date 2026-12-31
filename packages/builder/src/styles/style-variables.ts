/**
 * What a style field offers from the site's variables, beyond what a colour
 * needs: matching a typed name, and the sample a list draws.
 *
 * Pure, for the reason `style-colour.ts` is. Which variable a typed word names
 * and how wide a sample is are derivation, and a test of the rendered field
 * cannot tell a right answer from a plausible wrong one.
 *
 * Every answer here reads the ONE projection of the site's variables,
 * {@link variablesFor}, so the list a field offers and the names it accepts
 * as typed cannot disagree.
 *
 * @module style-variables
 */
import type {
  SiteTokenSet,
  StyleLeaf,
  TokenMode,
} from "@nextlyhq/blocks-engine";

import { DESKTOP_PREVIEW_WIDTH } from "../canvas/canvas-width";
import { FLUID_WORDS, STARTER_VALUE_WORDS } from "../glossary/editor-words";
import {
  lengthFamilyOf,
  typeScaleProperty,
} from "../panels/design/tokens-studio";
import { isWidth } from "../panels/design/widths";

import { fluidReading, lengthInPx, pxAtWidth } from "./fluid-size";
import { variableLabel, variablesFor, type SiteVariable } from "./style-colour";

/**
 * The identity of the variable a typed word names at this leaf, or
 * `undefined` when it names none.
 *
 * An author who knows the site has a "Display" size types it, as they would
 * type `16px`. Asked BEFORE the text is read as a value, so the word reaches
 * the document as a reference rather than as a literal the catalog refuses
 * ("Display is not a length").
 *
 * Matched against what the list shows (the label, qualified where two share
 * it) and against the code name and identity, ignoring case and the spaces
 * around it, among the variables this leaf is offered and no others: a colour
 * variable's name typed into a length is still a literal, and is refused in
 * the catalog's own words.
 *
 * A word two different variables answer to names neither. Guessing would store
 * an identity the author could not have predicted, which is the failure the
 * qualified label exists to prevent in the list.
 *
 * The IDENTITY is returned, never the name typed, for the reason
 * {@link SiteVariable} records: a reference holding a name compiles to a custom
 * property nothing declares once the variable has been renamed.
 */
export function tokenForTypedName(
  leaf: StyleLeaf,
  tokens: SiteTokenSet | undefined,
  text: string,
  mode: TokenMode = "light"
): string | undefined {
  const wanted = text.trim().toLowerCase();
  if (wanted === "") return undefined;
  const offered = variablesFor(leaf, tokens, mode);
  const named = new Set(
    offered
      .filter(variable =>
        [
          variable.label,
          variableLabel(variable, offered),
          variable.name,
          variable.identity,
        ].some(spelling => spelling.toLowerCase() === wanted)
      )
      .map(variable => variable.identity)
  );
  if (named.size !== 1) return undefined;
  const [identity] = named;
  return identity;
}

// One reading of a length for every place that measures one; kept beside
// the fluid-size maths, which reads lengths too and imports nothing else.
export { lengthInPx };

/** What a spacing value is for: one kind of spacing, or any of them. */
export type SpacingUse = Exclude<NonNullable<SiteVariable["purpose"]>, "width">;

/** What a spacing value is judged for a field by. */
type SpacingValue = Pick<SiteVariable, "identity" | "name" | "purpose">;

/**
 * Each use by the words its variables' code names carry, for a value that
 * doesn't say what it is for: `space.stack` and `space.columns` are gaps,
 * `space.section-y`, `space.gutter` and `space.card` paddings, and a site's
 * own `gap.*` or `*-padding` names say theirs.
 */
const SPACING_USES: readonly (readonly [RegExp, SpacingUse])[] = [
  [/(^|[.-])(gap|stack|columns)($|[.-])/, "gap"],
  [/(^|[.-])(padding|section-y|gutter|card)($|[.-])/, "padding"],
];

/** The use a field's property is for, by the property it writes. */
function fieldUseOf(cssProperty: string): SpacingUse | undefined {
  if (/(^|-)gap$/.test(cssProperty)) return "gap";
  if (/(^|-)margin(-|$)/.test(cssProperty)) return "margin";
  // A padding wherever the property names one, as the field's offer reads
  // it: a block's own padding written as a custom property is one too.
  return /(^|-)padding(-|$)/.test(cssProperty) ? "padding" : undefined;
}

/**
 * What a spacing value is for: what it says, else what its name does, else
 * any spacing (a scale step, `space.md`). The one reading every list and
 * Design's own choice take.
 */
export function spacingUseOf(variable: SpacingValue): SpacingUse {
  // A width is no spacing value, so no list asks what spacing it is for.
  if (variable.purpose !== undefined && variable.purpose !== "width") {
    return variable.purpose;
  }
  // By its identity too, which a rename leaves alone: a renamed `space.card`
  // is still the card's padding, unless its new name says another use.
  for (const spelling of [variable.name, variable.identity]) {
    const named = SPACING_USES.find(([words]) => words.test(spelling));
    if (named !== undefined) return named[1];
  }
  return "any";
}

/**
 * Whether a spacing value fits what this field is for: a gap's values and
 * those for any on a gap. Every value fits a field with no use of its own
 * (a width, a Spacer's height).
 */
export function suitsField(
  variable: SpacingValue,
  cssProperty: string
): boolean {
  const use = fieldUseOf(cssProperty);
  if (use === undefined) return true;
  const is = spacingUseOf(variable);
  return is === use || is === "any";
}

/** The values a field's list shows first, and those it leaves out until asked. */
interface FieldValues {
  readonly fitting: readonly SiteVariable[];
  readonly rest: readonly SiteVariable[];
}

/**
 * A field's values as its list offers them: those that fit it, the ones made
 * for its kind before those for any, and the rest. The value the field holds
 * now is among the first whatever it is for, so it stays marked in the list.
 */
export function valuesForField(
  offered: readonly SiteVariable[],
  cssProperty: string,
  held: string | undefined
): FieldValues {
  const use = fieldUseOf(cssProperty);
  if (use === undefined) return { fitting: offered, rest: [] };
  const fits = (variable: SiteVariable): boolean =>
    variable.identity === held || suitsField(variable, cssProperty);
  const part = (variable: SiteVariable): number =>
    spacingUseOf(variable) === use ? 0 : 1;
  return {
    // A stable sort, so each part keeps the order it was given in.
    fitting: offered.filter(fits).sort((a, b) => part(a) - part(b)),
    rest: offered.filter(variable => !fits(variable)),
  };
}

/**
 * Whether a variable is ONE length that changes with the page: `clamp()`,
 * `min()`, `max()` or `calc()` over the viewport, a container or a
 * percentage. A shadow, a fixed `calc(1rem + 2px)` and any value of several
 * parts are not, and read as themselves.
 */
function isFluidLength(variable: ValueOfKind): boolean {
  if (variable.kind !== "dimension") return false;
  const value = variable.value.trim();
  return (
    /^(clamp|min|max|calc)\(/i.test(value) &&
    /\d(?:[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)|%)/i.test(value)
  );
}

/**
 * What reading a value's words needs: its kind and the value. Narrower than
 * {@link SiteVariable}, so the Variables tab, which lists the site's tokens
 * rather than picker records, words its rows through the same rule.
 */
export type ValueOfKind = Pick<SiteVariable, "kind" | "value" | "purpose"> & {
  /** The code name, which says a radius or a width from another length. */
  readonly name?: string;
};

/**
 * The px one of the site's widths comes to on the desktop preview's screen,
 * or `undefined` for any other value and for a width that can't be read
 * there (`100%`). Read at that one screen, so a width is said and drawn the
 * same in the Design panel and in every list.
 */
function desktopWidthPx(variable: ValueOfKind): number | undefined {
  const { name } = variable;
  if (name === undefined || !isWidth({ ...variable, name })) return undefined;
  return pxAtWidth(variable.value, DESKTOP_PREVIEW_WIDTH);
}

/**
 * The smallest corner that rounds any block into a pill, as the starter
 * "Round" is stored.
 */
const PILL_RADIUS_PX = 9999;

/** Whether a variable is a radius large enough to round any block. */
function isPillRadius(variable: ValueOfKind): boolean {
  if (variable.name === undefined || variable.kind !== "dimension") {
    return false;
  }
  if (
    lengthFamilyOf({
      name: variable.name,
      kind: variable.kind,
      purpose: variable.purpose,
    }) !== "radius"
  ) {
    return false;
  }
  return (lengthInPx(variable.value) ?? 0) >= PILL_RADIUS_PX;
}

/**
 * A variable's value in words short enough for a row: the value itself; a
 * length that changes with the page by its two ends ("32 → 48 px"), whose
 * whole text crowded the name out of a list row, or "Fluid" where its ends
 * can't be read; one of the site's widths in px, whatever unit it is written
 * in; or "pill" for a radius large enough to round any block.
 * The whole value stays in the row's tooltip ({@link variableValueTitle}).
 */
export function variableValueText(variable: ValueOfKind): string {
  if (isPillRadius(variable)) return STARTER_VALUE_WORDS.pill;
  const fluid = isFluidLength(variable);
  const ends = fluid ? fluidReading(variable.value) : undefined;
  if (ends !== undefined) return ends.short;
  const width = desktopWidthPx(variable);
  if (width !== undefined) return `${String(Math.round(width))}px`;
  return fluid ? FLUID_WORDS.fluid : variable.value;
}

/**
 * A variable's value in full, for the tooltip of a row showing it in brief:
 * a fluid length as the sentence ("32 px on small screens, growing to 48 px
 * on large ones"), anything else as written.
 */
export function variableValueTitle(variable: ValueOfKind): string {
  const fluid = isFluidLength(variable)
    ? fluidReading(variable.value)
    : undefined;
  return fluid?.full ?? variable.value;
}

/** What a list draws beside a variable's name to show its value. */
export type VariableSample =
  /** The name itself, drawn at the type size, within {@link TYPE_SAMPLE_PX}. */
  | { readonly kind: "type"; readonly px: number }
  /**
   * A bar as wide as the length, up to {@link BAR_SAMPLE_MAX_PX}; for a
   * width, that much of the longest bar as it takes of the screen.
   */
  | { readonly kind: "bar"; readonly px: number }
  /** A small box casting the shadow. */
  | { readonly kind: "shadow"; readonly value: string }
  /** A length through a function, such as `clamp()`, with no one size here. */
  | { readonly kind: "fluid" }
  /** Nothing drawn; the value beside the name says it in words. */
  | { readonly kind: "none" };

/**
 * The smallest and largest a type size's name is drawn at in a list.
 *
 * Bounded so a display size does not push the row past the popover and a tiny
 * caption size is still legible; the order between sizes survives inside the
 * bounds, which is what an author compares.
 */
const TYPE_SAMPLE_PX = { min: 10, max: 28 } as const;

/**
 * The widest a length's bar is drawn, in CSS pixels: wide enough to tell the
 * steps of a spacing scale apart, narrow enough to leave the name its room.
 */
const BAR_SAMPLE_MAX_PX = 64;

/**
 * The sample for one variable: a type size as its name at that size, a width
 * as its share of the desktop preview's screen, any other length as a bar
 * scaled to it, a shadow as itself, and nothing for a value that cannot be
 * drawn faithfully here.
 */
export function variableSample(variable: SiteVariable): VariableSample {
  if (variable.kind === "shadow") {
    return { kind: "shadow", value: variable.value };
  }
  if (variable.kind !== "dimension") return { kind: "none" };
  if (isFluidLength(variable)) return { kind: "fluid" };
  // Drawn as long as it is, every width would fill the bar and look alike.
  const width = desktopWidthPx(variable);
  if (width !== undefined) {
    const share = Math.min(1, Math.max(0, width / DESKTOP_PREVIEW_WIDTH));
    return { kind: "bar", px: Math.round(share * BAR_SAMPLE_MAX_PX) };
  }
  // Through any other function (`calc(1rem + 2px)`) it has no length here
  // to draw, though it is fixed: drawn as nothing rather than as fluid.
  if (variable.value.includes("(")) return { kind: "none" };
  const px = lengthInPx(variable.value);
  if (px === undefined) return { kind: "none" };
  if (typeScaleProperty(variable) === "font-size") {
    return {
      kind: "type",
      px: Math.min(TYPE_SAMPLE_PX.max, Math.max(TYPE_SAMPLE_PX.min, px)),
    };
  }
  // The magnitude: a negative letter spacing is as long as its positive.
  return { kind: "bar", px: Math.min(BAR_SAMPLE_MAX_PX, Math.abs(px)) };
}
