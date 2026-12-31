"use client";

/**
 * Background Jobs' notice while scheduled work is late or not running: what
 * is wrong, when the queue last ran or that it never has, Run now, the setup
 * guide, and how scheduled work is meant to run.
 *
 * Shown only to someone the read tells everything, which is someone who can
 * fix it. A warning (late) or a problem (a scheduled release missed), each a
 * status region with a heading: it is a standing fact about the site, read
 * on every visit, and an assertive announcement would interrupt each one.
 * Nothing closes it; it goes when a read finds scheduled work running again.
 *
 * @module components/features/background-jobs/ScheduledWorkNotice
 */

import { Alert } from "@nextlyhq/ui";
import { useId, type JSX } from "react";

import { useMinuteClock } from "@admin/components/features/releases/useMinuteClock";
import { Clock, XCircle } from "@admin/components/icons";
import { useScheduledWork } from "@admin/hooks/queries/useScheduledWork";

import { formatJobAge } from "./jobStatus";
import {
  lastRanSentence,
  plural,
  scheduledWorkWarning,
} from "./scheduled-work-words";
import { ScheduledWorkActions } from "./ScheduledWorkActions";

/** How the queue is meant to run, said under the actions. */
const HOW_IT_RUNS =
  "Scheduled work runs when something calls this site’s jobs endpoint on a schedule: Vercel Cron, a cron line on your server, or a worker. The guide shows each.";

/** Why it matters, said once in either level. */
const WHAT_WAITS =
  "Scheduled publishing, releases, email and webhooks wait until it runs.";

/** The notice's first line: what has not run, for how long, and what waits. */
function whatHappened(
  level: "late" | "not-running",
  lastPassStartedAt: string | null,
  missedReleases: number,
  now: number
): string {
  const since =
    lastPassStartedAt === null
      ? "nothing has ever run the queue on this site"
      : `nothing has run the queue for ${formatJobAge(lastPassStartedAt, new Date(now)).replace(/ ago$/, "")}`;
  if (level === "late") {
    const opening = `${since.charAt(0).toUpperCase()}${since.slice(1)}`;
    return `${opening}, and jobs have waited longer than 15 minutes. ${WHAT_WAITS}`;
  }
  const missed =
    missedReleases > 0
      ? `${plural(missedReleases, "scheduled release has", "scheduled releases have")} missed ${missedReleases === 1 ? "its" : "their"} time, and `
      : "A scheduled release has missed its time, and ";
  return `${missed}${since}. ${WHAT_WAITS}`;
}

export function ScheduledWorkNotice(): JSX.Element | null {
  const { data } = useScheduledWork();
  const warning = scheduledWorkWarning(data);
  // Ticks only while there is a time to keep current.
  const now = useMinuteClock(warning !== null);
  const headingId = useId();
  if (warning === null || !warning.canFix) return null;

  const critical = warning.level === "not-running";
  const Icon = critical ? XCircle : Clock;
  return (
    <Alert
      variant={critical ? "destructive" : "warning"}
      role="status"
      aria-labelledby={headingId}
      data-testid="scheduled-work-notice"
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h2
          id={headingId}
          className="text-sm font-semibold leading-5 tracking-tight"
        >
          {critical
            ? "Scheduled work isn’t running: a scheduled release was missed"
            : "Scheduled work is late"}
        </h2>
        <p className="break-words">
          {whatHappened(
            warning.level,
            warning.lastPassStartedAt,
            warning.missedReleases,
            now
          )}
        </p>
        <p className="font-semibold">
          {lastRanSentence(warning.lastPassStartedAt, now)}
        </p>
        <ScheduledWorkActions />
        <p>{HOW_IT_RUNS}</p>
      </div>
    </Alert>
  );
}
