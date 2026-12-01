/**
 * What the inspector's host knows about the site's fonts, kept apart from
 * the Font control so the previews' font loading can read it without
 * reading the control that draws with it.
 *
 * @module font-choices
 */
import type { FontFaceDef } from "@nextlyhq/blocks-engine";
import * as React from "react";

/**
 * What the inspector's host knows about the site's fonts: the faces the page
 * loads, the ones the site's code supplies, and a way to Design's fonts.
 */
export interface FontChoices {
  /** The faces the page loads, or `undefined` while they are being read. */
  readonly faces: readonly FontFaceDef[] | undefined;
  /** The faces the site's code supplies. */
  readonly fromCode: readonly FontFaceDef[];
  /** Open Design's fonts. */
  readonly onManageFonts?: () => void;
}

/**
 * The site's fonts, for the Font control wherever the inspector draws it.
 *
 * A context rather than a prop threaded through each section and field: only
 * one control reads it, and every layer between the panel and that control
 * would otherwise carry a value it never uses.
 */
export const FontChoicesContext: React.Context<FontChoices | undefined> =
  React.createContext<FontChoices | undefined>(undefined);
