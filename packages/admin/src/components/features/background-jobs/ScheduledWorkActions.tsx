"use client";

/**
 * Run now and the setup guide: the two things someone who can fix
 * scheduled work is offered wherever it is said not to be running.
 *
 * Run now is one jobs pass, the pass a scheduler would have run. While it
 * is on its way the button says so and stays focusable, marked unavailable,
 * and a second press, on it or on another Run now on the screen, sends
 * nothing. Its outcome is told in a toast, which is read out politely: the
 * warning holding the button goes away when the pass clears it, so the
 * button cannot be where the outcome is said. If the button has focus when
 * it goes, focus moves to the page's heading rather than being lost with it.
 *
 * @module components/features/background-jobs/ScheduledWorkActions
 */

import { useId, useLayoutEffect, useRef, type JSX } from "react";

import { ExternalLink, Play } from "@admin/components/icons";
import { Button, toast } from "@admin/components/ui";
import {
  useRunScheduledWork,
  useScheduledWorkRunning,
} from "@admin/hooks/queries/useScheduledWork";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";

// The setup guide's address from a module that imports nothing: from the
// System health card's model, it brought that model and the held-site
// sentences into every screen these actions are drawn on.
import { SCHEDULED_WORK_DOCS } from "./scheduled-work-docs";
import { runOutcomeWords } from "./scheduled-work-words";

/**
 * Focus the page's own heading, where focus goes once its control is gone.
 * A job row's Retry or Cancel hands focus here too, where its menu goes with
 * its outcome and no other row's menu is left.
 */
export function focusPageHeading(): void {
  const heading = document.querySelector<HTMLElement>("main h1, h1");
  if (heading === null) return;
  // Headings take focus only when told they may; told so only from code.
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}

export interface ScheduledWorkActionsProps {
  /** The buttons' size: the Background Jobs notice's, or a strip's smaller one. */
  compact?: boolean;
}

export function ScheduledWorkActions({
  compact = false,
}: ScheduledWorkActionsProps): JSX.Element {
  const run = useRunScheduledWork();
  const running = useScheduledWorkRunning();
  const button = useRef<HTMLButtonElement>(null);
  // Held as well as read from the cache: two presses in one frame both see
  // "not running" before either has drawn the screen again.
  const sending = useRef(false);
  const toastId = useId();
  const busy = running || run.isPending;
  // Focus that would go with this button is handed to the page's heading:
  // the warning holding it goes once scheduled work runs again, whether by
  // this pass or another. Decided as it is removed, while it is still in the
  // page: only when it has focus then, never when the person has moved on.
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own !== null && document.activeElement === own) {
        queueMicrotask(focusPageHeading);
      }
    };
  }, []);

  const runNow = async () => {
    if (busy || sending.current) return;
    sending.current = true;
    toast.loading("Running scheduled work…", { id: toastId });
    try {
      // Awaited here rather than told through the mutation's callbacks,
      // which are not called once this button has gone with its warning.
      const outcome = await run.mutateAsync();
      const words = runOutcomeWords(outcome);
      toast.success(words.title, {
        id: toastId,
        description: words.description,
      });
    } catch (error) {
      toast.error("Scheduled work could not be run", {
        id: toastId,
        description: apiErrorMessage(error, "Try again in a moment."),
      });
    } finally {
      sending.current = false;
    }
  };

  const size = compact
    ? "h-8 gap-1.5 px-3 text-xs"
    : "h-8 gap-1.5 px-3 text-sm";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="sm"
        className={size}
        aria-disabled={busy ? true : undefined}
        onClick={() => void runNow()}
      >
        {busy ? (
          "Running…"
        ) : (
          <>
            <Play className="size-3.5" aria-hidden />
            Run now
          </>
        )}
      </Button>
      <a
        href={SCHEDULED_WORK_DOCS}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Setup guide for scheduled work (opens the docs in a new tab)"
        className="inline-flex min-h-6 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Setup guide
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </div>
  );
}
