"use client";

/**
 * The questions a document action asks before it runs: Unpublish, and
 * discarding a working draft.
 *
 * Drawn by the editor that hosts the form, not by the header, because an action
 * can start where there is no header — a plugin's document view replaces the
 * form body without one — and it still has to ask first. One component, so the
 * questions read the same wherever the action started.
 *
 * @module components/features/entries/EntryForm/DocumentActionConfirmations
 */
import type { JSX } from "react";

import { entryTitleValue } from "../entry-title";

import { DiscardDraftConfirmDialog } from "./DiscardDraftConfirmDialog";
import { UnpublishConfirmDialog } from "./UnpublishConfirmDialog";
import type { DocumentActionBindings } from "./useDocumentActionBindings";
import type { EntryData } from "./useEntryForm";

export interface DocumentActionConfirmationsProps {
  confirmations: DocumentActionBindings["confirmations"];
  /** The document the questions are about, for its name in them. */
  entry?: EntryData | null;
  /** Whether the document is published in the language edited. */
  isPublished?: boolean;
  /** Whether a write is in flight, which the questions show as progress. */
  isSubmitting?: boolean;
  /** Unpublish's question in a plugin's words for this document. */
  unpublishQuestion?: { readonly title: string; readonly text: string };
}

export function DocumentActionConfirmations({
  confirmations,
  entry,
  isPublished,
  isSubmitting = false,
  unpublishQuestion,
}: DocumentActionConfirmationsProps): JSX.Element {
  // Named by its title, never its address: an entry saved before it was
  // titled has a generated address that names nothing, and the questions say
  // "this entry" for it instead.
  const entryLabel = (entry ? entryTitleValue(entry) : undefined) ?? null;
  const { unpublish, discardDraft } = confirmations;

  return (
    <>
      {/* Mounted whatever is drawn beside it, so the question survives
          whichever control asked it. The dialog closes on confirm and the
          mutation's toast reports the result; its loading state is short-lived
          since unpublish is a single-field PATCH. */}
      <UnpublishConfirmDialog
        open={unpublish.open}
        onOpenChange={open => {
          if (!open) unpublish.dismiss();
        }}
        entryLabel={entryLabel}
        {...(unpublishQuestion === undefined
          ? {}
          : { question: unpublishQuestion })}
        onConfirm={() => {
          void unpublish.confirm();
        }}
        isLoading={isSubmitting}
      />

      {/* Discarding a working draft deletes saved-but-unpublished edits, so it
          is confirmed like Unpublish. It stays open, with its progress showing,
          while the discard runs, and closes only once it SUCCEEDS: closing on
          failure would drop the retry context, whose error the mutation's own
          toast has already surfaced. */}
      <DiscardDraftConfirmDialog
        open={discardDraft.open}
        onOpenChange={open => {
          if (!open) discardDraft.dismiss();
        }}
        entryLabel={entryLabel}
        isPublished={isPublished}
        onConfirm={discardDraft.confirm}
        isLoading={isSubmitting}
      />
    </>
  );
}
