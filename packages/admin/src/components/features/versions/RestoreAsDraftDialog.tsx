"use client";

/**
 * The one question "Restore as draft" asks before anything is written.
 *
 * A restore replaces the document's working draft with an earlier version on
 * the server, so it is never made silently: the dialog says what is kept (the
 * draft it replaces, as "Before restore" in History) and what does not change
 * (the live document, its approvals and its schedules). Unsaved work is the
 * author's to decide about, so with some on screen the dialog asks whether to
 * save it as a draft first, discard it, or stop.
 *
 * @module components/features/versions/RestoreAsDraftDialog
 */

import type { JSX } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@admin/components/ui";

/** What to do with unsaved work before the restore, when there is some. */
export type RestoreAsDraftChoice = "save" | "discard";

export interface RestoreAsDraftDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When the version was saved, as the author reads it. */
  savedAt: string;
  /** Whether the editor holds work not yet saved, which the restore asks about. */
  unsaved: boolean;
  /** Set while the restore runs: the choices wait for it. */
  busy: boolean;
  /** The author chose; `choice` names what happens to unsaved work, if any. */
  onConfirm: (choice: RestoreAsDraftChoice | null) => void;
}

export function RestoreAsDraftDialog({
  open,
  onOpenChange,
  savedAt,
  unsaved,
  busy,
  onConfirm,
}: RestoreAsDraftDialogProps): JSX.Element {
  return (
    <AlertDialog open={open} onOpenChange={next => !busy && onOpenChange(next)}>
      <AlertDialogContent data-testid="restore-as-draft-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Restore this version as the draft?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                The draft goes back to the version saved {savedAt}. History
                keeps your current draft first, as &ldquo;Before restore&rdquo;,
                so you can go back to it.
              </p>
              <p>
                Nothing is published: what is live stays as it is until you
                publish. Approvals and schedules don&apos;t come back with the
                version.
              </p>
              {unsaved ? (
                <p className="font-medium text-foreground">
                  You have unsaved changes. Save them as a draft first?
                  &ldquo;Before restore&rdquo; then keeps a copy of them.
                </p>
              ) : null}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          {unsaved ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onConfirm("discard")}
              >
                Discard and restore
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => onConfirm("save")}
              >
                Save and restore
              </Button>
            </>
          ) : (
            <Button
              type="button"
              disabled={busy}
              onClick={() => onConfirm(null)}
            >
              Restore as draft
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
