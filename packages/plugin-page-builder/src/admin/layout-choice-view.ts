/**
 * The shapes the page's Header and Footer rows and the canvas's regions read
 * the header & footer choices by: where the choices read stands, what a page
 * stores of its old set, and one option of a menu with pictures.
 *
 * @module admin/layout-choice-view
 */
import type { LayoutRegion } from "@nextlyhq/blocks-engine";

import type { LayoutChoicesResponse } from "../layout-choices-contract";

/** Where the Layout choices read stands. */
export type LayoutChoicesState =
  | { readonly kind: "pending" }
  | { readonly kind: "ready"; readonly choices: LayoutChoicesResponse }
  /** The author may not read Layouts: the picker is read-only. */
  | { readonly kind: "forbidden" }
  | { readonly kind: "failed" };

/** What the page stores about its Layout, as the form holds it. */
export interface StoredLayoutChoice {
  /** The relationship value: an id, a populated row, or nothing. */
  readonly layout: unknown;
  readonly noHeaderFooter: boolean;
}

/** One option in a menu with pictures. */
export interface PickerOption {
  readonly value: string;
  /** Its name, in bold. */
  readonly label: string;
  /** A short note, muted under the name: what it holds, or why not offered. */
  readonly note?: string;
  /**
   * What its picture draws, header first: the part's PUBLISHED regions. None
   * for "None", or a part the author cannot be told of, which draw the
   * empty-frame icon.
   */
  readonly picture: readonly LayoutRegion[];
  /** The whole reason, as the option's tooltip and accessible description. */
  readonly description?: string;
  /** Shown but not offered. */
  readonly disabled?: boolean;
}
