/**
 * What every add in the Variables view adds with: the site's variables as
 * they are now, and what becomes of the ones an add form hands back. Held
 * apart from the forms and the panel, which both read it.
 *
 * @module adds-host
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import * as React from "react";

/** The site's variables with a new one in them, and where it landed. */
export interface AddedVariable {
  readonly tokens: SiteTokenSet;
  readonly at: number;
}

/** What an Add color hands back: the colours with the new one, and where. */
export interface PinnedAdd extends AddedVariable {
  readonly group: string | undefined;
  /** The "+ Add color" pressed, where focus goes back when no row takes it. */
  readonly from: HTMLElement | null;
  /** "Add another": the form stays open for the next one. */
  readonly another: boolean;
}

/** What every Add color in the view adds with, handed down by the view. */
export interface ColourAddHost {
  readonly tokens: SiteTokenSet;
  /** The site's variables as they are now, which an add builds on. */
  readonly current: () => SiteTokenSet;
  readonly suppliedOf: (identity: string) => SiteToken | undefined;
  readonly onAdd: (added: PinnedAdd) => void;
}

/** What every add in the view adds with: a group's colours, and the values. */
export interface AddsHost extends ColourAddHost {
  /** Writes a value added to a list, opening the list kept under `fold`. */
  readonly onAddValue: (added: AddedVariable, fold: string) => void;
}

/**
 * The view's add host, for the add rows drawn deep in its lists; absent
 * outside a view that adds.
 */
export const AddsContext: React.Context<AddsHost | undefined> =
  React.createContext<AddsHost | undefined>(undefined);
