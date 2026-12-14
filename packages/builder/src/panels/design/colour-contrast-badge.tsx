/**
 * A new colour's contrast as one badge, for the Add color form: "AA ✓" where
 * the colour is readable as text in light and in dark in at least one of its
 * two uses, drawn on the site's Background or under the site's Text; else
 * what its better use is good for. The ratios and verdicts of both uses, in
 * both modes, are in its tooltip, on hover, keyboard focus or a tap.
 *
 * The figures are the contrast table's own (`contrastTable`), so the badge
 * and a colour's editor say one pair one way.
 *
 * @module colour-contrast-badge
 */
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";

import { ChromeTooltip } from "../../shared/chrome-tooltip";

import type { ContrastPartners } from "./colour-contrast-table";
import {
  contrastTable,
  type ContrastBand,
  type ContrastLine,
  type ContrastRow,
  type ModeColours,
} from "./variable-contrast";

/** What the badge says: a band's verdict, or that none could be measured. */
type BadgeVerdict = ContrastBand | "Can't be measured";

/** The bands from weakest to strongest, so two can be compared. */
const BAND_ORDER: readonly ContrastBand[] = [
  "Low contrast",
  "Large text only",
  "Readable as text",
];

/** The badge's words for each verdict: a pass is short, as the form is. */
const BADGE_WORDS: Readonly<Record<BadgeVerdict, string>> = {
  "Readable as text": "AA ✓",
  "Large text only": "Large text only",
  "Low contrast": "Low contrast",
  "Can't be measured": "Can't be measured",
};

/** The weaker of two bands. */
function weaker(a: ContrastBand, b: ContrastBand): ContrastBand {
  return BAND_ORDER.indexOf(a) <= BAND_ORDER.indexOf(b) ? a : b;
}

/**
 * What one use of the colour is good for across both modes: its weaker
 * mode's band, since a colour is used in both; `undefined` where either
 * mode can't be measured.
 */
function bandOfUse(row: ContrastRow): ContrastBand | undefined {
  const { light, dark } = row.cells;
  if (light === undefined || dark === undefined) return undefined;
  return weaker(light.band, dark.band);
}

/**
 * The colour's verdict: the better of its uses, as a colour is good where
 * any one use of it reads well (dark blue as text, pale yellow as a fill
 * under text). Nothing where there is no use to measure.
 */
function contrastVerdict(
  rows: readonly ContrastRow[]
): BadgeVerdict | undefined {
  if (rows.length === 0) return undefined;
  const bands = rows
    .map(bandOfUse)
    .filter((band): band is ContrastBand => band !== undefined);
  if (bands.length === 0) return "Can't be measured";
  return bands.reduce((best, band) =>
    BAND_ORDER.indexOf(band) > BAND_ORDER.indexOf(best) ? band : best
  );
}

/** One mode's line in the tooltip: "Light 6.70:1, Readable as text". */
function modeLine(
  mode: "Light" | "Dark",
  line: ContrastLine | undefined,
  same: boolean
): string {
  const words =
    line === undefined
      ? `${mode} Can't be measured`
      : `${mode} ${line.ratio}, ${line.band}`;
  return same ? `${words} (Same in dark mode)` : words;
}

/** The badge, or nothing where the site has no colour to measure against. */
export function ColourContrastBadge({
  colour,
  partners,
}: {
  colour: ModeColours;
  partners: ContrastPartners;
}): React.JSX.Element | null {
  const rows = contrastTable(colour, partners);
  const verdict = contrastVerdict(rows);
  if (verdict === undefined) return null;
  const details = (
    <span className="nx-colour-badge__details">
      {rows.map(row => (
        <span key={row.name} className="nx-colour-badge__use">
          <span className="nx-colour-badge__use-name">{row.name}</span>
          <span className="nx-colour-badge__line">
            {modeLine("Light", row.cells.light, false)}
          </span>
          <span className="nx-colour-badge__line">
            {modeLine("Dark", row.cells.dark, row.sameInDark)}
          </span>
        </span>
      ))}
    </span>
  );
  return (
    <TooltipProvider delayDuration={300}>
      {/* The editor's own tooltip: the details live only there, so a tap
          opens it too, where there is no hover. */}
      <ChromeTooltip side="top" align="end" content={details} opensOnTap>
        {/* A button, so keyboard focus reaches the details; its name is
            what it shows, after the word that says what it is about. */}
        <button
          type="button"
          className="nx-colour-badge"
          data-verdict={verdict}
        >
          <span className="nx-sr-only">Contrast </span>
          {BADGE_WORDS[verdict]}
        </button>
      </ChromeTooltip>
    </TooltipProvider>
  );
}
