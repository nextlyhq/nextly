/**
 * The Builders panel's frame, and the panel as it stands while its lists, or
 * the panel itself, are still loading. Kept apart from the panel, which is
 * loaded only when the Builders rail is opened, so the admin's shell carries
 * this and not the panel; the panel draws the same frame, so nothing moves
 * when it arrives.
 *
 * @module components/layout/sidebar/BuildersPanelLoading
 */
import type { JSX } from "react";

import { SidebarSearch } from "./SidebarSearch";

/** The panel's own box: its spacing, as the panel lays it out. */
export const BUILDERS_PANEL_CLASS = "flex flex-col gap-3.5 px-2 py-3.5";

/** The panel's find box: its words, which name what it finds. */
export const BUILDERS_FIND = {
  placeholder: "Find…",
  label: "Find a collection, Single or field group",
};

/** What the panel says while its lists are on their way. */
export function BuildersLoadingLine(): JSX.Element {
  return (
    <p role="status" className="px-2.5 text-xs text-muted-foreground">
      Loading…
    </p>
  );
}

/** The panel before it has loaded: its frame, its find box, and the line. */
export function BuildersPanelLoading(): JSX.Element {
  return (
    <nav aria-label="Builders" className={BUILDERS_PANEL_CLASS}>
      <SidebarSearch
        placeholder={BUILDERS_FIND.placeholder}
        label={BUILDERS_FIND.label}
        value=""
        onChange={() => undefined}
        disabled
      />
      <BuildersLoadingLine />
    </nav>
  );
}
