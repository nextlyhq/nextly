/**
 * The site variable an inherited value reads, so a field shows it by its
 * name and value ("Surface", painted) rather than as the code a block style
 * or a default wrote (`var(--site-color-surface)`).
 *
 * @module inherited-variable
 */
import {
  tokenCustomProperty,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";

import { variablesFor, type SiteVariable } from "../../styles/style-colour";
import type { StyleControl } from "../../styles/style-controls";

import { wholeVariableRead } from "./site-default-source";

/**
 * The variable a value reaching this field reads whole, among those the
 * field offers, or `undefined` for a value that reads none, or one the site
 * does not hold.
 *
 * @param value - the inherited value, as the compiler wrote it
 * @param leaf - the field's leaf, which says which variables fit it
 * @param tokenPrefix - the prefix the compile wrote variables under
 */
export function inheritedVariable(
  value: string | undefined,
  leaf: StyleControl["leaf"],
  tokens: SiteTokenSet | undefined,
  tokenPrefix: string,
  mode: TokenMode
): SiteVariable | undefined {
  const property = value === undefined ? undefined : wholeVariableRead(value);
  if (property === undefined) return undefined;
  return variablesFor(leaf, tokens, mode).find(
    variable => tokenCustomProperty(variable.identity, tokenPrefix) === property
  );
}
