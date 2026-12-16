"use client";

/**
 * The page editor's "Page | Details" switch, at the end of the top bar's
 * start: Page shows the canvas with its tools, Details the page's fields,
 * and the rest of the bar stays where it is in both.
 *
 * A pair of toggle buttons in a named group, the pressed one the view on
 * screen. Each press is a move in the address (`?view=details`), so Back
 * returns to the other view; nothing is saved and nothing is asked, since
 * both views edit the same unsaved page. Drawn only where the editor shows
 * the page's fields as its second view.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/top-bar/view-switch
 */
import { EDITOR_WORDS } from "@nextlyhq/builder/shell";
import { useDocumentDetails } from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

/** Why Details waits, said on its button while a header is edited in place. */
const DETAILS_HELD = "Finish editing the header or footer first";

export function ViewSwitch({
  detailsHeld = false,
}: {
  /** Whether Details waits for a header or footer edited in place. */
  detailsHeld?: boolean;
}): JSX.Element | null {
  const details = useDocumentDetails();
  if (details === null) return null;
  const { shown, show } = details;
  return (
    <div
      role="group"
      aria-label={EDITOR_WORDS.editorView}
      className="nx-pb-view-switch"
      data-testid="editor-view-switch"
    >
      <button
        type="button"
        aria-pressed={!shown}
        className="nx-pb-view-switch__option"
        // A press on the view already shown adds no history entry.
        onClick={() => {
          if (shown) show(false);
        }}
      >
        {EDITOR_WORDS.page}
      </button>
      <button
        type="button"
        aria-pressed={shown}
        // Held, not removed, so the pair keeps its place, and it says why.
        aria-disabled={detailsHeld || undefined}
        title={detailsHeld ? DETAILS_HELD : undefined}
        className="nx-pb-view-switch__option"
        onClick={() => {
          if (!shown && !detailsHeld) show(true);
        }}
      >
        {EDITOR_WORDS.details}
      </button>
    </div>
  );
}
