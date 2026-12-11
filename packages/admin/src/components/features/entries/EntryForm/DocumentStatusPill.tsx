"use client";

/**
 * Where the document stands in the language being edited: Draft, Published, or
 * Changed (published, with a working draft waiting to be published).
 *
 * On screen once: beside the title while the title is in view, and at the
 * start of the document bar once it has scrolled away (`title-in-view`), at
 * every width. It reads the status the editor passes for the language being edited, so it never says
 * "Published" beside a Publish button for a translation that lags its default
 * language.
 *
 * Not drawn while a past version is on screen: the status is the live
 * document's, and beside a version it would read as that version's. The
 * version's comparison bar says what it was.
 *
 * @module components/features/entries/EntryForm/DocumentStatusPill
 */

import type { JSX } from "react";

import { useDocumentHistory } from "@admin/components/features/versions/document-history-context";
import { cn } from "@admin/lib/utils";

import { WORDS_IN_NARROW_BAR } from "./narrow-bar";
import {
  PILL_LABEL,
  savedPillState,
  type SavedPillState,
} from "./panels/pill-state";

export interface DocumentStatusPillProps {
  /** The status in the language being edited ("draft", "published", ...). */
  status: string;
  /** Whether a published document has a working draft pending. */
  hasWorkingDraft: boolean;
  className?: string;
}

/*
 * Monochrome, token-only, and told apart by shape as well as by fill so the
 * three read differently in either colour scheme: a draft is dashed (not out
 * yet), a published document is filled with the muted surface, and a changed
 * one is the card surface with a solid edge — live, with more to come.
 */
const PILL_CLASS: Record<SavedPillState, string> = {
  draft: "border-dashed border-border text-muted-foreground",
  published: "border-transparent bg-muted text-foreground",
  changed: "border-border bg-card text-foreground",
};

export function DocumentStatusPill({
  status,
  hasWorkingDraft,
  className,
}: DocumentStatusPillProps): JSX.Element | null {
  const { viewing } = useDocumentHistory();
  // The one answer the panel's Status section draws too (`savedPillState`),
  // so the pill and the sentence cannot disagree.
  const state = savedPillState(status, hasWorkingDraft);
  if (viewing !== null) return null;
  return (
    <span
      data-status={state}
      title={PILL_LABEL[state]}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold",
        // In a narrow bar the dot alone: the pill closes around it.
        "in-data-[state-compact]:@max-lg/toolbar:px-2",
        PILL_CLASS[state],
        className
      )}
    >
      {/* The dot takes the pill's own ink, so it needs no colour of its own. */}
      <span
        className="h-1.5 w-1.5 rounded-full bg-current"
        aria-hidden="true"
      />
      <span className={WORDS_IN_NARROW_BAR}>{PILL_LABEL[state]}</span>
    </span>
  );
}
