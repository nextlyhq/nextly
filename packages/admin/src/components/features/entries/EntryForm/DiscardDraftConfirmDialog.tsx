/**
 * Discard Draft Confirm Dialog
 *
 * Two-step confirm before throwing away an entry's pending working draft (the
 * draft/published split), published or taken offline since. Unlike "Discard
 * changes", which only drops unsaved edits from the current session, this
 * deletes edits already saved as a working draft, so the confirm guards a
 * genuinely destructive, irreversible action. The live published row is
 * untouched either way. Built on the same AlertDialog primitives as
 * UnpublishConfirmDialog.
 *
 * @module components/features/entries/EntryForm/DiscardDraftConfirmDialog
 */

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@nextlyhq/ui";
import type { JSX } from "react";

import { Loader2 } from "@admin/components/icons";

export interface DiscardDraftConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Open-state change handler — fires on ESC, click-outside, Cancel. */
  onOpenChange: (open: boolean) => void;
  /** Display name for the entry. Falls back to "this entry" when empty. */
  entryLabel?: string | null;
  /** Whether the document is published in the language edited, which decides
   *  what a discard leaves. Read as published where the caller does not say. */
  isPublished?: boolean;
  /** Confirm callback. The dialog does not close itself on confirm — the caller
   *  closes it once the discard settles so the loading state stays visible
   *  meanwhile. May be async; its promise is awaited by the caller. */
  onConfirm: () => void | Promise<void>;
  /** Whether the discard mutation is in flight. */
  isLoading?: boolean;
}

export function DiscardDraftConfirmDialog({
  open,
  onOpenChange,
  entryLabel,
  isPublished = true,
  onConfirm,
  isLoading = false,
}: DiscardDraftConfirmDialogProps): JSX.Element {
  const label = entryLabel?.trim() || "this entry";

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard draft for {label}?</AlertDialogTitle>
          <AlertDialogDescription>
            {isPublished
              ? "This permanently deletes the unpublished changes and restores the editor to the published version. The published version stays live."
              : `Discarding deletes the waiting change. ${entryLabel?.trim() || "This entry"} goes back to what was saved without it.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isLoading}>Cancel</AlertDialogCancel>
          {/* Hover darkens the fill to `destructive-hover`, one step deeper than
              the resting fill: the label holds 5.92:1 light and 5.67:1 dark,
              where a deeper step would drop it under the 4.5:1 text minimum. */}
          <AlertDialogAction
            // Prevent Radix from auto-closing on click: the caller keeps the
            // dialog open until the discard settles so this button's in-flight
            // spinner and the disabled controls are actually visible meanwhile.
            onClick={event => {
              event.preventDefault();
              void onConfirm();
            }}
            disabled={isLoading}
            variant="destructive"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Discarding...
              </>
            ) : (
              "Discard draft"
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
