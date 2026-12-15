"use client";

/**
 * History in the page editor's top bar, in both views: opens and closes the
 * list of the page's saved versions in the right panel, pressed while it is
 * open. Drawn only where the admin offers the page's history (a saved page
 * that keeps versions, for a person who may read them).
 *
 * Not Undo and Redo, which walk the editor's own steps (`history-buttons`):
 * this is the page's saved versions.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/top-bar/history-toggle
 */
import { useShowInspector } from "@nextlyhq/builder/shell";
import {
  useDocumentDetails,
  useDocumentViewHistory,
} from "@nextlyhq/plugin-sdk/admin";
import { Button } from "@nextlyhq/ui";
import { History } from "lucide-react";
import type { JSX } from "react";

import { PAGE_HISTORY_WORDS } from "../mount/page-history-words";

export function HistoryToggle(): JSX.Element | null {
  const history = useDocumentViewHistory();
  // In Page the list opens in the right panel, so a hidden one is shown
  // first; Details draws the list beside its fields and leaves it be.
  const showInspector = useShowInspector();
  const inDetails = useDocumentDetails()?.shown === true;
  if (history === null || !history.offered) return null;
  const { open, setOpen } = history;
  return (
    <Button
      type="button"
      size="sm"
      variant={open ? "secondary" : "outline"}
      className="nx-pb-top-bar__icon-button"
      aria-pressed={open}
      aria-label={PAGE_HISTORY_WORDS.history}
      title={PAGE_HISTORY_WORDS.history}
      data-testid="page-history-toggle"
      onClick={() => {
        if (!open && !inDetails) showInspector?.();
        setOpen(!open);
      }}
    >
      <History className="nx-pb-setting__icon" aria-hidden="true" />
    </Button>
  );
}
