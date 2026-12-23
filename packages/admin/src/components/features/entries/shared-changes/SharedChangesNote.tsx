/**
 * The status-line note a language's editor shows while its pending change
 * holds shared changes, which go live only with a publish that includes
 * Shared, and the "Discard shared changes" action with its confirmation.
 *
 * It renders only: the discard itself, its request and the read that
 * follows, is the form's (`onDiscard`), and its words are in
 * `shared-changes-copy`.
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
import { useEffect, useRef, useState, type JSX } from "react";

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
  /** The language being edited, by its name. */
  language: string;
  /**
   * Discard them. Resolves once the discard is done and the document is read
   * again; rejects, keeping the confirmation open, when it was not.
   */
  onDiscard?: () => Promise<void>;
  /**
   * Why the action is not offered now, said in its place: unsaved edits,
   * which a discard would start the form again over. Absent when it is.
   */
  unavailable?: string;
  /**
   * Asks for the confirmation from elsewhere, such as a publish refused over
   * these changes: each new number opens it, where the action is offered.
   */
  askedToConfirm?: number;
  className?: string;
}

export function SharedChangesNote({
  kept,
  language,
  onDiscard,
  unavailable,
  askedToConfirm,
  className,
}: SharedChangesNoteProps): JSX.Element | null {
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const offered = kept !== null && onDiscard !== undefined && !unavailable;
  // Opened by a request from elsewhere only where the button itself would be,
  // and only by a new request: the action becoming available opens nothing.
  const handled = useRef(askedToConfirm ?? 0);
  useEffect(() => {
    const asked = askedToConfirm ?? 0;
    if (asked === handled.current) return;
    handled.current = asked;
    if (offered) setConfirming(true);
  }, [askedToConfirm, offered]);
  if (kept === null) return null;

  const discard = async (): Promise<void> => {
    if (onDiscard === undefined) return;
    setRunning(true);
    try {
      await onDiscard();
      setConfirming(false);
    } catch {
      // The form has said what went wrong; the confirmation stays open so the
      // author can try again or cancel.
    } finally {
      setRunning(false);
    }
  };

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
      {onDiscard === undefined ? null : unavailable ? (
        <span className="text-muted-foreground">{unavailable}</span>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setConfirming(true)}
        >
          {DISCARD_SHARED_CHANGES}
        </Button>
      )}
      <AlertDialog
        open={confirming}
        // Held open while the discard runs, so its outcome is seen.
        onOpenChange={open => {
          if (!running) setConfirming(open);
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
    </div>
  );
}
