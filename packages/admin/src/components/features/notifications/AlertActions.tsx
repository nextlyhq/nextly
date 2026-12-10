"use client";

/**
 * What an open alert about a webhook endpoint the site is giving up on, or
 * about scheduled work that has stopped, offers beside its text: the way to
 * fix it, and how it ends.
 *
 * - "Scheduled work isn't running": Run now and the setup guide, the same
 *   two Background Jobs offers, with Run now shown only to people who may
 *   run background jobs. Once a pass has run, the Inbox is read again, so
 *   the alert goes as soon as the server finds nothing left over.
 * - "Webhook disabled": Enable, which opens the endpoint, where turning it
 *   back on offers to resend what it missed; while it is only failing, a
 *   link to the endpoint.
 *
 * Each says it can't be dismissed and how it clears itself, since neither
 * can be marked Done while it is open. Drawn below the row's opening
 * control, never inside it, so each control is its own tab stop. Nothing is
 * drawn for any other alert; the rows draw it only while one is open.
 *
 * @module components/features/notifications/AlertActions
 */
import { ArrowRight } from "lucide-react";
import type { JSX } from "react";
import { lazy, Suspense } from "react";

import { Link } from "@admin/components/ui/link";
import { cn } from "@admin/lib/utils";

import type { Notice } from "./notices-api";

/**
 * Run now, loaded only when an alert about scheduled work is drawn: the
 * Inbox sits in the admin's shell, which should not carry the jobs screen's
 * actions for everyone.
 */
const ScheduledWorkFix = lazy(() => import("./ScheduledWorkFix"));

/** The kind of the alert scheduled work raises. */
const SCHEDULED_WORK_KIND = "jobs.not-running";

/** The kind of the alert a disabled or failing webhook endpoint raises. */
const WEBHOOK_DISABLED_KIND = "webhooks.disabled";

/**
 * The words the server titles a disabled endpoint's alert with; a failing
 * one's title differs, and is offered the endpoint rather than Enable.
 */
const DISABLED_TITLE = "Webhook disabled:";

/** How each kind's alert ends, said where it can't be dismissed. */
const CLEARS: Record<string, string> = {
  scheduled: "Can't be dismissed. Clears itself when scheduled work runs.",
  disabled:
    "Can't be dismissed. Clears itself when the endpoint is enabled or deleted.",
  failing: "In the app only. Clears itself when a delivery succeeds.",
};

const LINK_CLASS =
  "inline-flex min-h-6 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * What an open alert offers beside its text; give it only an alert still
 * open, as a fixed one has nothing left to do.
 */
export function AlertActions({
  notice,
  className,
  onOpened,
  onFollowLink,
}: {
  notice: Notice;
  /** Where the block sits under the row's text. */
  className?: string;
  /**
   * The row's own opening, which marks the item read: following the
   * endpoint is opening the alert, so it is read as its title would be.
   */
  onOpened: () => void;
  /** Called as a link is followed, so the Inbox can close. */
  onFollowLink?: () => void;
}): JSX.Element | null {
  if (
    notice.kind !== SCHEDULED_WORK_KIND &&
    notice.kind !== WEBHOOK_DISABLED_KIND
  ) {
    return null;
  }
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {notice.kind === SCHEDULED_WORK_KIND ? (
        <Suspense fallback={null}>
          <ScheduledWorkFix />
        </Suspense>
      ) : (
        <EndpointFix
          notice={notice}
          onOpened={onOpened}
          onFollowLink={onFollowLink}
        />
      )}
      <p className="text-xs text-muted-foreground">
        {notice.kind === SCHEDULED_WORK_KIND
          ? CLEARS.scheduled
          : notice.title.startsWith(DISABLED_TITLE)
            ? CLEARS.disabled
            : CLEARS.failing}
      </p>
    </div>
  );
}

/** Enable, for a disabled endpoint; the endpoint itself, while failing. */
function EndpointFix({
  notice,
  onOpened,
  onFollowLink,
}: {
  notice: Notice;
  onOpened: () => void;
  onFollowLink?: () => void;
}): JSX.Element | null {
  const link = notice.subject.gone ? null : notice.subject.link;
  if (link === null) return null;
  const disabled = notice.title.startsWith(DISABLED_TITLE);
  const name = notice.title.replace(/^Webhook (disabled|failing): /, "");
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Link
        href={link}
        className={LINK_CLASS}
        aria-label={
          disabled ? `Enable: open ${name}` : `Open the endpoint ${name}`
        }
        // Following it opens the alert, so it is read, through the row's
        // own opening: the same mark its title makes.
        onClick={() => {
          onOpened();
          onFollowLink?.();
        }}
        // A middle click opens the endpoint in a new browser tab: it is
        // opened, so it is read, though the Inbox stays open.
        onAuxClick={event => {
          if (event.button === 1) onOpened();
        }}
      >
        {disabled ? "Enable" : "Open the endpoint"}
        <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
