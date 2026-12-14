"use client";

/**
 * The warnings an editor sees while scheduled work is late or not running:
 * on a scheduled document, on Releases and a scheduled release's own page,
 * and in the two schedule dialogs.
 *
 * Each says the same thing, "this won't go out on time", never that a
 * release is invisible: a due release can look applied to readers, but its
 * record, notices, emails and webhooks wait for a pass. Someone who can fix
 * it is told when the queue last ran and offered Run now and the setup
 * guide; anyone else is asked to tell an administrator.
 *
 * None can be closed: each goes when a read finds scheduled work running
 * again, and none shows while the read says nothing is wrong, which is
 * always so under `next dev`.
 *
 * @module components/features/releases/ScheduledWorkWarnings
 */

import { useId, type JSX } from "react";

import {
  ASK_AN_ADMINISTRATOR,
  lastRanSentence,
  missedSentence,
  scheduledWorkWarning,
  WONT_GO_OUT_ON_TIME,
} from "@admin/components/features/background-jobs/scheduled-work-words";
import { ScheduledWorkActions } from "@admin/components/features/background-jobs/ScheduledWorkActions";
import { AlertTriangle } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useScheduledWork } from "@admin/hooks/queries/useScheduledWork";
import type { Release, ReleaseDocumentRef } from "@admin/types/releases";

import { useMinuteClock } from "./useMinuteClock";

/**
 * The strip on a scheduled document, its own and above the document's
 * scheduled banner, which stays as it is.
 *
 * `scheduledHere` says whether a scheduled release holds the document, as
 * the banner's own read finds it; a reader who may not read releases is
 * told that by the warning's read instead, which names the document.
 */
export function ScheduledWorkDocumentStrip({
  document,
  scheduledHere,
}: {
  document: ReleaseDocumentRef | undefined;
  scheduledHere: boolean;
}): JSX.Element | null {
  const { data } = useScheduledWork(document, { siteWide: scheduledHere });
  const warning = scheduledWorkWarning(data, scheduledHere);
  const now = useMinuteClock(warning?.canFix === true);
  if (document === undefined || warning === null) return null;

  return (
    // `status`, as the scheduled banner below it: a standing fact about the
    // document, read on every visit.
    <div
      role="status"
      data-testid="scheduled-work-document-strip"
      className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-warning-border bg-warning-surface px-4 py-3 text-sm text-foreground sm:px-6"
    >
      <AlertTriangle
        className="mt-0.5 size-4 shrink-0 text-warning-text"
        aria-hidden
      />
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
        <p className="font-semibold">{WONT_GO_OUT_ON_TIME}</p>
        <p className={warning.canFix ? "text-muted-foreground" : undefined}>
          {warning.canFix
            ? lastRanSentence(warning.lastPassStartedAt, now, false)
            : ASK_AN_ADMINISTRATOR}
        </p>
      </div>
      {warning.canFix ? <ScheduledWorkActions compact /> : null}
    </div>
  );
}

/**
 * The strip at the top of the Releases page, above the strip of releases
 * needing attention; and, given `release`, the same strip on that release's
 * own page.
 *
 * On a release's page it is drawn only while the release is scheduled: a
 * stopped one says so itself, and a draft or one that ran has no time to
 * miss. There it speaks of the one release, and leaves the count of missed
 * releases to the Releases page.
 */
export function ScheduledWorkReleasesStrip({
  release,
}: {
  release?: Pick<Release, "state">;
} = {}): JSX.Element | null {
  const scheduledHere = release === undefined || release.state === "scheduled";
  const { data } = useScheduledWork(undefined, { siteWide: scheduledHere });
  const warning = scheduledWorkWarning(data, scheduledHere);
  const now = useMinuteClock(warning?.canFix === true);
  const headingId = useId();
  if (warning === null) return null;

  const onePage = release !== undefined;
  return (
    <section
      role="status"
      aria-labelledby={headingId}
      data-testid={
        onePage
          ? "scheduled-work-release-strip"
          : "scheduled-work-releases-strip"
      }
      className={`${onePage ? "" : "mb-6 "}rounded-md border border-warning-border bg-warning-surface px-4 py-3 text-sm text-foreground`}
    >
      <h2 id={headingId} className="flex items-start gap-2 font-semibold">
        <AlertTriangle
          className="mt-0.5 size-4 shrink-0 text-warning-text"
          aria-hidden
        />
        {onePage
          ? "Scheduled publishing isn’t running; this release won’t go out on time"
          : "Scheduled publishing isn’t running; releases won’t go out on time"}
      </h2>
      <div className="mt-1.5 flex flex-col gap-2">
        {warning.canFix ? (
          <>
            <p>
              {!onePage && warning.level === "not-running"
                ? `${missedSentence(warning.missedReleases)} `
                : ""}
              {lastRanSentence(warning.lastPassStartedAt, now)}
            </p>
            <ScheduledWorkActions compact />
          </>
        ) : (
          <p>{ASK_AN_ADMINISTRATOR}</p>
        )}
      </div>
    </section>
  );
}

/**
 * The line in a schedule dialog, before the schedule is confirmed. It
 * blocks nothing: the schedule is kept, and goes out once scheduled work
 * runs again.
 */
export function ScheduledWorkScheduleNote(): JSX.Element | null {
  const { data } = useScheduledWork();
  const warning = scheduledWorkWarning(data);
  const now = useMinuteClock(warning?.canFix === true);
  if (warning === null) return null;

  return (
    <div
      role="note"
      data-testid="scheduled-work-schedule-note"
      className="flex items-start gap-2.5 rounded-md border border-warning-border bg-warning-surface px-3.5 py-3 text-sm text-foreground"
    >
      <AlertTriangle
        className="mt-0.5 size-4 shrink-0 text-warning-text"
        aria-hidden
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p>
          <strong className="font-semibold">
            Scheduled publishing isn’t running right now
          </strong>
          , so this won’t go out on time until it’s fixed. You can still
          schedule it.
        </p>
        <p>
          {warning.canFix ? (
            <>
              {lastRanSentence(warning.lastPassStartedAt, now, false)}{" "}
              <Link
                href={ROUTES.SETTINGS_BACKGROUND_JOBS}
                className="font-medium underline underline-offset-4"
              >
                Open Background Jobs
              </Link>
            </>
          ) : (
            ASK_AN_ADMINISTRATOR
          )}
        </p>
      </div>
    </div>
  );
}
