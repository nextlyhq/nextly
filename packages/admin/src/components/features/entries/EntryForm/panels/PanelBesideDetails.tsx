"use client";

/**
 * A document view's Details: the form's field column with the document panel
 * beside it, as the edit screen draws the two.
 *
 * The panel is the form's own, sections and order included, so a section a
 * plugin adds to the edit screen is in Details without the plugin doing
 * anything. It has no toggle here: Details is where the document's facts are
 * read, so the panel stays whatever the author chose for the edit screen.
 * Where Details is too narrow for two columns the panel follows the fields.
 *
 * Details scrolls as one, and the panel with it: the view decides how tall
 * Details is, so nothing here sticks to a height it would have to guess.
 *
 * @module components/features/entries/EntryForm/panels/PanelBesideDetails
 */

import type { JSX, ReactNode } from "react";

/** The panel's accessible name, as on the edit screen. */
const DOCUMENT_PANEL_LABEL = "Document panel";

export function PanelBesideDetails({
  panel,
  children,
}: {
  /** The document panel's sections, or null where the document has none. */
  panel: ReactNode;
  /** The field column. */
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="@container/details">
      {/* The widths the edit screen docks its panel at, by Details' own width
          (`PANEL_FLOATS_BELOW`); written out, as Tailwind reads class names
          from the source text. */}
      <div className="flex flex-col items-stretch @[1000px]/details:flex-row">
        {children}
        {panel === null ? null : (
          <aside
            aria-label={DOCUMENT_PANEL_LABEL}
            data-document-panel="details"
            className="flex shrink-0 flex-col border-t border-border bg-background @[1000px]/details:w-[320px] @[1000px]/details:border-l @[1000px]/details:border-t-0"
          >
            {panel}
          </aside>
        )}
      </div>
    </div>
  );
}
