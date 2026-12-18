"use client";

/**
 * The line under Width while one of the site's widths holds the block: the
 * width picked there is kept in Max width, so Width itself reads Fill or Fit
 * and this says where the picked one went.
 *
 * @module named-width-line
 */
import * as React from "react";

import { heldInMaxWidth } from "../../glossary/words";

/** The site width holding the edited block, by its name; none where none does. */
export const HeldWidthName: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/** "No wider than Reading width, set in Max width." or nothing. */
export function NamedWidthLine(): React.JSX.Element | null {
  const name = React.useContext(HeldWidthName);
  if (name === undefined) return null;
  return (
    <p className="nx-inspector__note" data-named-width="">
      {heldInMaxWidth(name)}
    </p>
  );
}
