"use client";

/**
 * A job row's "…" menu: Retry on a failed job, Cancel on one that hasn't
 * finished, and the one-line question Cancel asks first. A row with nothing
 * to offer, a sweep's among them, draws no menu.
 *
 * The menu is named for its job ("Actions for email:send, failed, last
 * activity 25 minutes ago"), so a screen-reader user moving down a list of
 * menus knows which job each one is for. The table's own row menu is named
 * "Row actions" for every row, which is why this one is drawn here.
 *
 * Each outcome, done or refused, is told in a toast, which is read out
 * politely; a refusal's words come from the server's reason code. Every jobs
 * read is asked again before the outcome is told, so the row already shows
 * it. Retry leaves the row with its menu, which keeps focus; Cancel takes
 * the menu away (the job is cancelled, or its cancel is requested), so focus
 * moves to the page's heading rather than being lost with it.
 *
 * @module components/features/background-jobs/JobRowActions
 */

import { useEffect, useRef, useState, type JSX } from "react";

import { useReturnFocusOnClose } from "@admin/components/features/releases/dialog-opener";
import { MoreHorizontal, RotateCcw, XCircle } from "@admin/components/icons";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@admin/components/ui";
import { ROW_ACTIONS_TRIGGER } from "@admin/components/ui/table/data-table/row-actions";
import { useJobAction } from "@admin/hooks/queries/useJobs";
import type { JobAction, JobListItem } from "@admin/types/jobs";

import {
  cancelLine,
  jobActionOutcome,
  jobActionRefusal,
  jobActionsOffered,
  jobMenuLabel,
} from "./job-action-words";
import { focusPageHeading } from "./ScheduledWorkActions";

export interface JobRowActionsProps {
  job: JobListItem;
  /** The instant ages are measured against, as the row's other cells use. */
  now: Date;
}

export function JobRowActions({
  job,
  now,
}: JobRowActionsProps): JSX.Element | null {
  const mutation = useJobAction();
  const [asking, setAsking] = useState(false);
  // Held as well as read from the mutation: two presses in one frame both
  // see "not pending" before either has drawn the screen again.
  const sending = useRef(false);
  // Set once a Cancel has been done: its menu is gone, so the dialog hands
  // focus to the page's heading instead of back to the menu.
  const toHeading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const returnFocus = useReturnFocusOnClose(asking);
  const title = useRef<HTMLHeadingElement>(null);

  const offered = jobActionsOffered(job);
  // Kept while the dialog is open, so a row that changes under it (a poll
  // that finds the job moved on) does not tear the question away mid-read.
  if (offered.length === 0 && !asking) return null;

  /** Send one action and tell its outcome; answers whether it was done. */
  const send = async (action: JobAction): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    try {
      // Awaited here rather than told through the mutation's callbacks, which
      // are not called once this row's menu has gone with the job's change.
      const { item } = await mutation.mutateAsync({ id: job.id, action });
      const words = jobActionOutcome(action, item);
      toast.success(words.title, { description: words.description });
      return true;
    } catch (error) {
      const words = jobActionRefusal(action, error);
      toast.error(words.title, { description: words.description });
      return false;
    } finally {
      sending.current = false;
    }
  };

  const confirmCancel = async () => {
    const done = await send("cancel");
    toHeading.current = done;
    setAsking(false);
    // A row the current filter no longer shows has gone with its dialog,
    // which then never hands focus anywhere.
    if (done && !mounted.current) focusPageHeading();
  };

  const line = cancelLine(job, now);
  return (
    <>
      {offered.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              {...ROW_ACTIONS_TRIGGER}
              type="button"
              aria-label={jobMenuLabel(job, now)}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {offered.includes("retry") && (
              <DropdownMenuItem onSelect={() => void send("retry")}>
                <RotateCcw className="h-4 w-4" aria-hidden />
                Retry
              </DropdownMenuItem>
            )}
            {offered.includes("retry") && offered.includes("cancel") && (
              <DropdownMenuSeparator />
            )}
            {offered.includes("cancel") && (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  toHeading.current = false;
                  setAsking(true);
                }}
              >
                <XCircle className="h-4 w-4" aria-hidden />
                Cancel…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AlertDialog
        open={asking}
        onOpenChange={open => {
          if (!mutation.isPending) setAsking(open);
        }}
      >
        <AlertDialogContent
          // Opened on its title, never on a button: the person reads what
          // Cancel does before choosing.
          onOpenAutoFocus={event => {
            event.preventDefault();
            title.current?.focus();
          }}
          onCloseAutoFocus={event => {
            if (!toHeading.current) {
              returnFocus(event);
              return;
            }
            event.preventDefault();
            focusPageHeading();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle
              ref={title}
              tabIndex={-1}
              className="outline-none"
            >
              Cancel this job?
            </AlertDialogTitle>
            <AlertDialogDescription>{line}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>
              Keep it
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              aria-disabled={mutation.isPending ? true : undefined}
              onClick={() => void confirmCancel()}
            >
              {mutation.isPending ? "Cancelling…" : "Cancel job"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
