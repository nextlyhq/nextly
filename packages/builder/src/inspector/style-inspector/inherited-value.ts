/**
 * The value a style control shows while nothing is set here.
 *
 * @module inherited-value
 */
import * as React from "react";

import { SIZE_WORDS } from "../../glossary/words";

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
 * What an unset control says: the inherited value where one reaches it, so
 * the field shows what the canvas draws, and otherwise the control's own hint.
 * Shown as a placeholder, greyed, so it never reads as set here.
 */
export function useUnsetHint(fallback: string): string {
  return React.useContext(InheritedValue) ?? fallback;
}

/**
 * A shrink at least this large gives way before anything beside it in a
 * Row: shown in words, since the number (a Divider's default is a million)
 * says nothing to an author.
 */
const GIVES_WAY_FIRST = 1000;

/** An inherited value as a field shows it, with the CSS it stands for. */
export interface PlainInherited {
  /** What the field shows, greyed. */
  readonly shown: string;
  /** The declaration, where the words stand in for it. */
  readonly written?: string;
}

/**
 * An inherited value in the words a field shows it in: a shrink that gives
 * way first by name, every other value as written. The number stays in the
 * field's tooltip and its CSS names. `undefined` while nothing is inherited.
 */
export function plainInherited(
  cssProperty: string,
  value: string | undefined
): PlainInherited | undefined {
  if (value === undefined) return undefined;
  const number = Number(value.trim());
  if (cssProperty === "flex-shrink" && number >= GIVES_WAY_FIRST) {
    return {
      shown: SIZE_WORDS.givesWayFirst,
      written: `${cssProperty}: ${value.trim()}`,
    };
  }
  return { shown: value };
}
