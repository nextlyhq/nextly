/**
 * A colour's contrast in its editor, as a table: "On background" (the colour
 * drawn on the site's Background) and "With text" (the site's Text drawn on
 * the colour) down the side, "Light" and "Dark" across, each cell a ratio and
 * what it is good for. Drawn in a colour's editor; the Add color form says
 * the same figures as one badge (`colour-contrast-badge.tsx`).
 *
 * @module colour-contrast-table
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import {
  contrastTable,
  type ContrastLine,
  type ModeColours,
} from "./variable-contrast";

/** The site colours a colour is measured against. */
export interface ContrastPartners {
  readonly background?: ModeColours | undefined;
  readonly text?: ModeColours | undefined;
}

/**
 * The site's Background and Text, as stored or else as the site's code
 * supplies them, leaving out the one that is `colour` itself: Background is
 * not measured on Background. `colour` is undefined for one not saved yet,
 * which is measured against both.
 */
export function contrastPartnersOf(
  colour: SiteToken | undefined,
  tokens: SiteTokenSet,
  suppliedOf: (identity: string) => SiteToken | undefined
): ContrastPartners {
  const own = colour === undefined ? undefined : tokenIdentity(colour);
  const read = (identity: string): ModeColours | undefined => {
    if (identity === own) return undefined;
    const found =
      tokens.tokens.find(token => tokenIdentity(token) === identity) ??
      suppliedOf(identity);
    return found?.values;
  };
  const background = read("color.background");
  const text = read("color.text");
  return {
    ...(background === undefined ? {} : { background }),
    ...(text === undefined ? {} : { text }),
  };
}

/** The table, or nothing where the site has no colour to measure against. */
export function ColourContrastTable({
  colour,
  partners,
}: {
  colour: ModeColours;
  partners: ContrastPartners;
}): React.JSX.Element | null {
  const id = React.useId();
  const rows = contrastTable(colour, partners);
  if (rows.length === 0) return null;
  return (
    <table className="nx-colour-contrast" aria-labelledby={id}>
      <caption className="nx-colour-contrast__caption" id={id}>
        Contrast
      </caption>
      <thead>
        <tr>
          <td className="nx-colour-contrast__head" />
          <th scope="col" className="nx-colour-contrast__head">
            Light
          </th>
          <th scope="col" className="nx-colour-contrast__head">
            Dark
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.name}>
            <th scope="row" className="nx-colour-contrast__row-name">
              {row.name}
            </th>
            <ContrastCell line={row.cells.light} />
            <ContrastCell line={row.cells.dark} same={row.sameInDark} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * One cell: the ratio and its verdict, or why there is none, and in the dark
 * column, "Same in dark mode" where the colour keeps its light value.
 */
function ContrastCell({
  line,
  same = false,
}: {
  line: ContrastLine | undefined;
  same?: boolean;
}): React.JSX.Element {
  return (
    <td className="nx-colour-contrast__cell">
      {line === undefined ? (
        "Can't be measured"
      ) : (
        <>
          {/* The band on the ratio itself, which the stylesheet colours. */}
          <span className="nx-colour-contrast__ratio" data-band={line.band}>
            {line.ratio}
          </span>{" "}
          <span className="nx-colour-contrast__band">{line.band}</span>
        </>
      )}
      {same ? (
        <span className="nx-colour-contrast__same"> Same in dark mode</span>
      ) : null}
    </td>
  );
}
