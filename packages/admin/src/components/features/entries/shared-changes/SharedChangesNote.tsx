/**
 * The status-line note a language's editor shows while its pending change
 * holds shared changes, which go live only with a publish that includes
 * Shared, with its "Discard shared changes" action; and that action's
 * confirmation.
 *
 * Two components, because they are mounted in different places: the note on
 * the status line, inside the field column, which a document view draws only
 * once its Details is shown; the confirmation where the editor's other
 * dialogs are, always mounted, so a publish refused over these changes can
 * open it whatever the page draws. `useSharedChangesNote` holds what joins
 * them.
 *
 * They render only: the discard itself, its request and the read that
 * follows, is the form's (`onDiscard`), and their words are in
 * `shared-changes-copy`.
 *
 * The note shows where the editor's read says shared changes wait, which it
 * says even when the only shared field changed is one the author may not
 * read: the read names no field, and the publish would otherwise be refused
 * with no word of why. A discard then keeps that field, counted and unnamed.
 *
 * @module components/features/entries/shared-changes/SharedChangesNote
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
import { useState, type JSX } from "react";

import { Loader2 } from "@admin/components/icons";
import { Button } from "@admin/components/ui";

import { STATUS_LINE_NOTE } from "../review/ReviewStatusLine";

import {
  DISCARD_SHARED_CHANGES,
  SHARED_CHANGES_NOTICE,
  discardSharedChangesDescription,
  type SharedChangesKept,
} from "./shared-changes-copy";

export interface SharedChangesNoteProps {
  /** Where the shared changes wait, as the editor's read says; null for none. */
  kept: SharedChangesKept | null;
  /** Asks for the confirmation. Absent where the discard is not offered. */
  onAsk?: () => void;
  /**
   * Why the action is not offered now, said in its place: unsaved edits,
   * which a discard would start the form again over. Absent when it is.
   */
  unavailable?: string;
  className?: string;
}

export function SharedChangesNote({
  kept,
  onAsk,
  unavailable,
  className,
}: SharedChangesNoteProps): JSX.Element | null {
  if (kept === null) return null;
  return (
    <div
      role="note"
      className={[
        STATUS_LINE_NOTE,
        "flex flex-wrap items-center gap-2",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="min-w-0 flex-1">{SHARED_CHANGES_NOTICE}</span>
      {onAsk === undefined ? null : unavailable ? (
        <span className="text-muted-foreground">{unavailable}</span>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={onAsk}>
          {DISCARD_SHARED_CHANGES}
        </Button>
      )}
    </div>
  );
}

export interface SharedChangesConfirmProps {
  /** Where the shared changes wait, which decides what the discard promises. */
  kept: SharedChangesKept | null;
  /** The language being edited, by its name. */
  language: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Discard them. Resolves once the discard is done and the document is read
   * again; rejects, keeping the confirmation open, when it was not.
   */
  onDiscard: () => Promise<void>;
}

export function SharedChangesConfirm({
  kept,
  language,
  open,
  onOpenChange,
  onDiscard,
}: SharedChangesConfirmProps): JSX.Element | null {
  const [running, setRunning] = useState(false);
  if (kept === null) return null;

  const discard = async (): Promise<void> => {
    setRunning(true);
    try {
      await onDiscard();
      onOpenChange(false);
    } catch {
      // The form has said what went wrong; the confirmation stays open so the
      // author can try again or cancel.
    } finally {
      setRunning(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      // Held open while the discard runs, so its outcome is seen.
      onOpenChange={next => {
        if (!running) onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Discard shared changes in {language}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {discardSharedChangesDescription(kept, language)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={running}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            // Kept open by hand until the discard settles, as the draft
            // discard is, so the spinner and the disabled buttons show.
            onClick={event => {
              event.preventDefault();
              void discard();
            }}
            disabled={running}
            variant="destructive"
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Discarding...
              </>
            ) : (
              DISCARD_SHARED_CHANGES
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
