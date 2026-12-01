/**
 * A colour's contrast in the Design panel's words: the WCAG 2 ratio to two
 * decimals ("4.83:1"), and what it is good for. "Readable as text" from
 * 4.5:1, the threshold for body text; "Large text only" from 3:1, the one
 * for large text and for controls; "Low contrast" below. The ratio is the
 * engine's own, so a figure here agrees with every other contrast check.
 *
 * @module variable-contrast
 */
import {
  checkContrast,
  type ContrastLevel,
  type ContrastResult,
} from "@nextlyhq/blocks-engine";

/** What a ratio is good for, in words. */
export type ContrastBand =
  | "Readable as text"
  | "Large text only"
  | "Low contrast";

/**
 * What each of the engine's levels means here, read from its verdict so the
 * thresholds have one home: AAA and AA are body text, AA-large is large
 * text, and below that is low.
 */
const BANDS: Readonly<Record<ContrastLevel, ContrastBand>> = {
  AAA: "Readable as text",
  AA: "Readable as text",
  "AA-large": "Large text only",
  fail: "Low contrast",
};

/** One pair's contrast, as the colour's editor says it. */
export interface ContrastLine {
  /** The ratio to two decimals: "4.83:1". */
  readonly ratio: string;
  readonly band: ContrastBand;
}

/**
 * The contrast of `foreground` on `background`, or `undefined` when either
 * cannot be read as a colour (a `var()`, say): no figure is better than a
 * wrong one.
 */
export function contrastLine(
  foreground: string,
  background: string
): ContrastLine | undefined {
  const result = checkContrast(foreground, background);
  return result === undefined ? undefined : contrastWords(result);
}

/** A colour's two values; with no dark value, dark mode keeps the light. */
export interface ModeColours {
  readonly light: string;
  readonly dark?: string | undefined;
}

/** One row of a colour's contrast table: its name, and a cell per mode. */
export interface ContrastRow {
  readonly name: "On background" | "With text";
  /** Each mode's pair; `undefined` where a value can't be read as a colour. */
  readonly cells: {
    readonly light: ContrastLine | undefined;
    readonly dark: ContrastLine | undefined;
  };
  /**
   * Whether the dark cell measures the colour's light value against a
   * partner that changes in dark mode: the colour has no dark value of its
   * own, so it is "Same in dark mode" while the site around it changes.
   */
  readonly sameInDark: boolean;
}

/**
 * A colour's contrast as the editor's table shows it: "On background", the
 * colour drawn on the site's Background, and "With text", the site's Text
 * drawn on the colour, each in light and in dark. Each mode pairs that
 * mode's values, dark falling back to light where a colour has none. A row
 * whose partner is not given is left out, as for Background itself.
 */
export function contrastTable(
  colour: ModeColours,
  partners: {
    readonly background?: ModeColours | undefined;
    readonly text?: ModeColours | undefined;
  }
): ContrastRow[] {
  const rows: ContrastRow[] = [];
  const { background, text } = partners;
  if (background !== undefined) {
    rows.push({
      name: "On background",
      cells: {
        light: contrastLine(colour.light, background.light),
        dark: contrastLine(darkOf(colour), darkOf(background)),
      },
      sameInDark: keepsLight(colour, background),
    });
  }
  if (text !== undefined) {
    rows.push({
      name: "With text",
      cells: {
        light: contrastLine(text.light, colour.light),
        dark: contrastLine(darkOf(text), darkOf(colour)),
      },
      sameInDark: keepsLight(colour, text),
    });
  }
  return rows;
}

/** Whether the colour keeps its light value while its partner changes. */
function keepsLight(colour: ModeColours, partner: ModeColours): boolean {
  return colour.dark === undefined && partner.dark !== undefined;
}

/** A colour's value in dark mode: its dark value, else its light one. */
function darkOf(colour: ModeColours): string {
  return colour.dark ?? colour.light;
}

/**
 * The ratio to two places, rounded, except where rounding would carry it
 * over a threshold it does not meet: 4.497 shows as "4.49", not "4.50" beside
 * "Large text only".
 */
function shownRatio(ratio: number): string {
  const rounded = Math.round(ratio * 100) / 100;
  const crosses = [4.5, 3].some(edge => ratio < edge && rounded >= edge);
  return (crosses ? Math.floor(ratio * 100) / 100 : rounded).toFixed(2);
}

/**
 * A verdict the engine already made, in these words: what a block's colour
 * field reads, holding the verdict rather than the two colours, so the block
 * and the Design panel say one pair one way.
 */
export function contrastWords(result: ContrastResult): ContrastLine {
  return {
    ratio: `${shownRatio(result.ratio)}:1`,
    band: BANDS[result.level],
  };
}
