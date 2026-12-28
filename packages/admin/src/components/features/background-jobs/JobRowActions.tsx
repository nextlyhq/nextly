"use client";

/**
 * A job row's "…" menu: Retry on a failed job and "Retry now" on a Stuck
 * one, Discard on a failed or Stuck job and Cancel on one that hasn't
 * finished, and the one-line question Discard and Cancel ask first. A row
 * with nothing to offer, a sweep's that isn't Stuck among them, draws no
 * menu.
 *
 * The menu is named for its job ("Actions for email:send, failed, last
 * activity 25 minutes ago"), so a screen-reader user moving down a list of
 * menus knows which job each one is for. The table's own row menu is named
 * "Row actions" for every row, which is why this one is drawn here.
 *
 * Each outcome, done or refused, is told in a toast, which is read out
 * politely; a refusal's words come from the server's reason code. Every jobs
 * read is asked again before the outcome is told, so the row already shows
 * it. A done action can take the menu away: Cancel always does (the job is
 * cancelled, or its cancel is requested), and either action takes the whole
 * row where the status filter no longer shows the job, as a retried job
 * under Failed. Focus then moves to the next row's menu, or the previous
 * row's where it was the last, or the page's heading where no menu is left,
 * rather than being lost with it.
 *
 * @module components/features/background-jobs/JobRowActions
 */

import { useCallback, useEffect, useRef, useState, type JSX } from "react";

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
  cancelDialogWords,
  cancelLine,
  jobActionLabel,
  jobActionOutcome,
  jobActionRefusal,
  jobActionsOffered,
  jobMenuLabel,
} from "./job-action-words";
import { focusPageHeading } from "./ScheduledWorkActions";

/** A job row's menu button, marked so focus can find the next one. */
const JOB_MENU = "[data-job-menu]";

/**
 * The menus focus may move to once this one goes: those of the rows after
 * it, then those before it, nearest first. Read as the menu is removed,
 * while its row and the rows around it are still on the page; the table and
 * the phone's cards each list every row, so only this menu's own list is
 * read.
 */
function menusAround(menu: HTMLElement): HTMLElement[] {
  const list = menu.closest("[data-row-id]")?.parentElement;
  if (list === null || list === undefined) return [];
  const menus = Array.from(list.querySelectorAll<HTMLElement>(JOB_MENU));
  const at = menus.indexOf(menu);
  if (at === -1) return [];
  return [...menus.slice(at + 1), ...menus.slice(0, at).reverse()];
}

/** Focus the first of `menus` still on the page, or the page's heading. */
function focusNearestMenu(menus: readonly HTMLElement[]): void {
  const menu = menus.find(candidate => candidate.isConnected);
  if (menu === undefined) focusPageHeading();
  else menu.focus();
}

/**
 * A job row's menu, and the one place focus is handed on from once that
 * menu goes, alone (a done Cancel) or with its row (a done Retry or Cancel
 * whose job the status filter no longer shows, or a poll's change).
 *
 * `menuRef` is given to the menu's button. React calls it with nothing
 * before the button leaves the page, while the rows around it are still
 * there, so the menus around it are read then; where the button had focus,
 * focus is handed on once the rows have settled rather than lost with it.
 * React also calls it with nothing each time the button is drawn again:
 * the menu's trigger hands the button a newly composed ref on every draw.
 * So focus is handed on only where the button has really left the page; a
 * button drawn again keeps focus, and the menu it is opening stays open.
 * `handOn` focuses the menu while it is still on the page, otherwise the
 * next row's menu, the previous row's where it was the last, or the page's
 * heading where no menu is left. `handOnIfRowGone` does so only once the
 * row itself has gone, with the dialog that held focus.
 */
function useMenuHandOn(): {
  menuRef: (menu: HTMLButtonElement | null) => void;
  handOn: () => void;
  handOnIfRowGone: () => void;
} {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const shown = useRef<HTMLButtonElement | null>(null);
  const nearest = useRef<HTMLElement[]>([]);
  const handOn = useCallback(() => {
    if (shown.current === null) focusNearestMenu(nearest.current);
    else shown.current.focus();
  }, []);
  const menuRef = useCallback(
    (menu: HTMLButtonElement | null) => {
      const going = shown.current;
      shown.current = menu;
      if (menu !== null || going === null) return;
      nearest.current = menusAround(going);
      if (document.activeElement !== going) return;
      queueMicrotask(() => {
        if (!going.isConnected) handOn();
      });
    },
    [handOn]
  );
  const handOnIfRowGone = () => {
    if (!mounted.current) handOn();
  };
  return { menuRef, handOn, handOnIfRowGone };
}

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
  const { menuRef, handOn, handOnIfRowGone } = useMenuHandOn();
  const title = useRef<HTMLHeadingElement>(null);

  const offered = jobActionsOffered(job);
  // Kept while the dialog is open, so a row that changes under it (a poll
  // that finds the job moved on) does not tear the question away mid-read.
  if (offered.length === 0 && !asking) return null;

  /** Send one action and tell its outcome, done or refused. */
  const send = async (action: JobAction): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    try {
      // Awaited here rather than told through the mutation's callbacks, which
      // are not called once this row's menu has gone with the job's change.
      const { item } = await mutation.mutateAsync({ id: job.id, action });
      const words = jobActionOutcome(action, item, job);
      toast.success(words.title, { description: words.description });
    } catch (error) {
      const words = jobActionRefusal(action, error, job);
      toast.error(words.title, { description: words.description });
    } finally {
      sending.current = false;
    }
  };

  const confirmCancel = async () => {
    await send("cancel");
    setAsking(false);
    // A row the current filter no longer shows has gone with its dialog,
    // which then never hands focus anywhere. Whatever the answer: a Cancel
    // whose answer was lost may still have been done, and the jobs read
    // asked again after it then takes the row away all the same.
    handOnIfRowGone();
  };

  const line = cancelLine(job, now);
  // Discard on a job that already stopped working, Cancel otherwise: the
  // same request, named for what it does to this job.
  const dialog = cancelDialogWords(job);
  return (
    <>
      {offered.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              {...ROW_ACTIONS_TRIGGER}
              ref={menuRef}
              data-job-menu=""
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
                {jobActionLabel("retry", job)}
              </DropdownMenuItem>
            )}
            {offered.includes("retry") && offered.includes("cancel") && (
              <DropdownMenuSeparator />
            )}
            {offered.includes("cancel") && (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setAsking(true)}
              >
                <XCircle className="h-4 w-4" aria-hidden />
                {jobActionLabel("cancel", job)}…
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
          // Back to the menu that opened it, which Keep it and a refused
          // Cancel leave in place. A done Cancel takes the menu away, maybe
          // with its row, and so may one whose answer was lost: focus then
          // goes on to the nearest menu left, or waits on this one until the
          // refetched rows take it away.
          onCloseAutoFocus={event => {
            event.preventDefault();
            handOn();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle
              ref={title}
              tabIndex={-1}
              className="outline-none"
            >
              {dialog.title}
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
              {mutation.isPending ? dialog.sending : dialog.confirm}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
