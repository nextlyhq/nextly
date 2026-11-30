/**
 * The value a style control shows while nothing is set here.
 *
 * @module inherited-value
 */
import * as React from "react";

/**
 * The value reaching a style control from another tier, as it was written
 * there, or `undefined` when nothing does or a value is set here.
 *
 * Carried by context rather than as a prop because every control draws its
 * own empty state, the list, the icon group, the swatch and the font picker
 * among them, and a prop would thread through each for the one line that
 * draws the hint.
 */
export const InheritedValue: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * Where that inherited value comes from, in full, as the source tag's
 * tooltip says it ("Comes from Site text: Heading 2"), or `undefined` when
 * nothing reaches the control. For a control that names the source inside
 * itself too: the colour picker's "Not set" row.
 */
export const InheritedSource: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * The name of the site variable that inherited value reads, for a control
 * that names a value rather than showing it: a colour field says "Primary",
 * grayed, with its swatch painted, where the variable reaches it. `undefined`
 * where the value reads no variable of the site's, or nothing reaches it.
 */
export const InheritedName: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/**
 * What an unset control says: the inherited value where one reaches it, so
 * the field shows what the canvas draws, and otherwise the control's own hint.
 * Shown as a placeholder, greyed, so it never reads as set here.
 */
export function useUnsetHint(fallback: string): string {
  return React.useContext(InheritedValue) ?? fallback;
}
