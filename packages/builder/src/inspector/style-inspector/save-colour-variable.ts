/**
 * "Save as color" in a block's colour picker: the colour searched for kept
 * as one of the site's colours, which the field is then connected to.
 *
 * The builder works out the variable to add; the host stores it, since the
 * site's colours live in its site style and not in the page. A host that
 * offers no way to store one (an author without the right to change the
 * site's design, say) provides nothing, and the picker offers no "Save as
 * color".
 *
 * @module save-colour-variable
 */
import {
  tokenDisplayLabel,
  tokenIdentity,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import {
  addVariable,
  labelNewVariable,
} from "../../panels/design/tokens-studio";

/** A colour to keep as one of the site's colours: its name and its value. */
export interface ColourToSave {
  /** What it is called: "White", or the colour in capital hex. */
  readonly name: string;
  /** The colour it holds, as the picker would write it: "#FFFFFF". */
  readonly value: string;
}

/**
 * Store a new site colour holding `colour`, answering the identity a field
 * stores to stay connected to it, or `undefined` when it was not stored.
 * @experimental
 */
export type SaveColourVariable = (
  colour: ColourToSave
) => Promise<string | undefined>;

/**
 * Where the host stores a colour saved from a block's picker. Absent, no
 * picker offers "Save as color".
 * @experimental
 */
export const SaveColourVariableContext: React.Context<
  SaveColourVariable | undefined
> = React.createContext<SaveColourVariable | undefined>(undefined);

/**
 * `name`, or `name 2`, `name 3`… where a colour the set has is called that
 * already, so two of the site's colours never read the same in a list.
 */
function freeColourName(tokens: SiteTokenSet, name: string): string {
  const taken = new Set(
    tokens.tokens
      .filter(token => token.kind === "color")
      .map(token => tokenDisplayLabel(token).toLowerCase())
  );
  if (!taken.has(name.toLowerCase())) return name;
  let count = 2;
  while (taken.has(`${name} ${count}`.toLowerCase())) count += 1;
  return `${name} ${count}`;
}

/**
 * The set with a new colour holding `colour`, named by it (" 2" on when the
 * name is taken), with its code name made from that name, as a colour added
 * in the Design panel and named there gets one; and the identity it has.
 * Its light value only: like any colour written as a value, it keeps that
 * one in dark mode until a dark value is given in the Design panel.
 */
export function withSavedColour(
  tokens: SiteTokenSet | undefined,
  colour: ColourToSave
): { tokens: SiteTokenSet; identity: string } {
  const { tokens: added, at } = addVariable(tokens, "colour");
  const token = added.tokens[at];
  const valued: SiteTokenSet =
    token === undefined
      ? added
      : {
          ...added,
          tokens: added.tokens.map((each, index) =>
            index === at ? { ...each, values: { light: colour.value } } : each
          ),
        };
  const named = labelNewVariable(
    valued,
    at,
    freeColourName(tokens ?? { tokens: [] }, colour.name)
  );
  const saved = named.tokens[at];
  return {
    tokens: named,
    identity: saved === undefined ? "" : tokenIdentity(saved),
  };
}
