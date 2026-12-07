/**
 * The words a job row's Retry and Cancel say: which actions a row offers, its
 * menu's name, the one line Cancel asks with, the line saying who last acted
 * on the job, and what a result or a refusal tells the person.
 *
 * Worked out from the row and the server's answer alone. Whether an action
 * is allowed is the server's rule; a refusal is told from its stable
 * `error.data.reason`, never by reading the server's words.
 *
 * @module components/features/background-jobs/job-action-words
 */

import { isApiError } from "@admin/lib/api/parseApiError";
import type {
  JobAction,
  JobActionRefusalReason,
  JobListItem,
  JobPersonAction,
} from "@admin/types/jobs";

import {
  dueAt,
  formatJobAge,
  formatJobPastAge,
  jobStatusPresentation,
} from "./jobStatus";

/** A toast's two lines. */
export interface JobActionWords {
  title: string;
  description: string;
}

/** The statuses Cancel is offered on. A succeeded or cancelled job is done. */
const CANCELLABLE: readonly string[] = [
  "waiting",
  "retrying",
  "running",
  "failed",
];

/** Whether a running job's cancel is already waiting for its attempt. */
function cancelRequested(job: JobListItem): boolean {
  return job.status === "running" && job.cancelRequestedAt !== null;
}

/**
 * What a row's menu offers, in order: Retry on a failed job, Cancel on one
 * that hasn't finished. A sweep offers nothing, since every pass queues it
 * again, and nor does a running job whose cancel is already requested.
 */
export function jobActionsOffered(job: JobListItem): JobAction[] {
  if (job.sweep || cancelRequested(job)) return [];
  const offered: JobAction[] = [];
  if (job.status === "failed") offered.push("retry");
  if (CANCELLABLE.includes(job.status)) offered.push("cancel");
  return offered;
}

/** The menu button's name: which job, its status and when it last moved. */
export function jobMenuLabel(job: JobListItem, now: Date): string {
  const status = jobStatusPresentation(job.status).label.toLowerCase();
  return `Actions for ${job.slug}, ${status}, last activity ${formatJobPastAge(job.updatedAt, now)}`;
}

/** When a retrying job tries again, as "in 3 minutes", or "now" once due. */
function nextTry(job: JobListItem, now: Date): string {
  const due = dueAt(job);
  if (due === null || new Date(due).getTime() <= now.getTime()) return "now";
  return formatJobAge(due, now);
}

/** How many attempts a retrying job has failed, in words. */
function failedTimes(attempts: number): string {
  return attempts <= 1 ? "once" : `${attempts} times`;
}

/**
 * The one line Cancel asks with: what Cancel does for this job's status. A
 * status Cancel isn't offered on has no line.
 */
export function cancelLine(job: JobListItem, now: Date): string | null {
  switch (job.status) {
    case "waiting":
      return `${job.slug} hasn’t started yet. Cancelled, it never runs.`;
    case "retrying":
      return `${job.slug} failed ${failedTimes(job.attemptCount)} and is due to try again ${nextTry(job, now)}. Cancelled, it isn’t tried again.`;
    case "running":
      return `${job.slug} is running now. That attempt finishes; if it fails, it isn’t tried again.`;
    case "failed":
      return `${job.slug} failed and won’t be retried. Cancelled, it stays in this list as Cancelled and its alert closes.`;
    default:
      return null;
  }
}

/**
 * Who an action names: "you" when it was the person reading, matched by the
 * account id the job stored; another person by the name they had then; an
 * API key by its label. A deleted person is no longer named, and the site's
 * own code is nobody. `viewerId` is the signed-in person's id, or `null`
 * while it isn't known, when nobody is "you".
 */
export function actorName(
  by: JobPersonAction["by"],
  viewerId: string | null = null
): string {
  if (by === null) return "the site’s own code";
  if (by.type === "user" && by.id !== null && by.id === viewerId) {
    return "you";
  }
  if (by.type === "apiKey") {
    return by.name === null ? "an API key" : `API key “${by.name}”`;
  }
  if (by.erased === true) return "a deleted user";
  return by.name ?? "an unnamed user";
}

/** "by {who} · {when}" for one recorded action. */
function byWhen(
  entry: JobPersonAction,
  now: Date,
  viewerId: string | null
): string {
  return `by ${actorName(entry.by, viewerId)} · ${formatJobPastAge(entry.at, now)}`;
}

/** The latest Cancel the job records, if any. */
function latestCancel(job: JobListItem): JobPersonAction | undefined {
  return job.personActions.findLast(entry => entry.action === "cancel");
}

/**
 * The line under a job's name: who last retried or cancelled it and when, a
 * running job's requested cancel, or a sweep's "Runs automatically, every
 * round". `null` for a job nobody acted on. The signed-in person's own
 * actions say "by you" (`viewerId`, see {@link actorName}).
 */
export function jobRowNote(
  job: JobListItem,
  now: Date,
  viewerId: string | null = null
): string | null {
  if (cancelRequested(job)) {
    const cancel = latestCancel(job);
    const who =
      cancel === undefined
        ? `· ${formatJobPastAge(job.cancelRequestedAt ?? job.updatedAt, now)}`
        : byWhen(cancel, now, viewerId);
    return `Cancel requested ${who} · no further attempts`;
  }
  const latest = job.personActions.at(-1);
  if (latest !== undefined) {
    if (latest.action === "retry")
      return `Retried ${byWhen(latest, now, viewerId)}`;
    // A cancel asked of a running attempt that then succeeded is still
    // told, as asked rather than as done.
    return job.status === "cancelled"
      ? `Cancelled ${byWhen(latest, now, viewerId)}`
      : `Cancel requested ${byWhen(latest, now, viewerId)}`;
  }
  return job.sweep ? "Runs automatically, every round" : null;
}

/** What a Retry or a Cancel that the server took tells the person. */
export function jobActionOutcome(
  action: JobAction,
  job: JobListItem
): JobActionWords {
  if (action === "retry") {
    return {
      title: "Job queued again",
      description: `${job.slug} runs on the next pass, with fresh attempts.`,
    };
  }
  if (job.status === "cancelled") {
    return {
      title: "Job cancelled",
      description: `${job.slug} is kept as Cancelled until it is pruned.`,
    };
  }
  return {
    title: "Cancel requested",
    description: "The attempt running now finishes; it won’t be tried again.",
  };
}

/**
 * Why a refused action was refused, keyed by the server's reason. Keyed by
 * the core's own list, so a reason added there fails to compile here rather
 * than reaching a person as a bare code.
 */
const REFUSAL: Record<JobActionRefusalReason, string> = {
  sweep: "It runs automatically on every pass.",
  "not-failed": "It isn’t failed any more. The list now shows where it is.",
  "run-as-inactive":
    "It runs as a person whose account is deactivated, so it would only fail again. Reactivate that account, or cancel the job.",
  "run-as-missing":
    "It runs as a person whose account no longer exists, so it would only fail again. Cancel it instead.",
  finished: "It has already finished.",
  "not-cancellable": "It can’t be cancelled in the state it’s in now.",
  superseded: "A newer run of the same work is already queued.",
  changed: "It kept changing while this was tried. Try again in a moment.",
};

/** The refusal's reason, when the error carries one this build knows. */
function refusalReason(error: unknown): JobActionRefusalReason | null {
  if (!isApiError(error)) return null;
  const reason = error.data?.reason;
  return typeof reason === "string" && Object.hasOwn(REFUSAL, reason)
    ? (reason as JobActionRefusalReason)
    : null;
}

/** Why the action didn't happen, for anything that isn't a coded refusal. */
function otherFailure(error: unknown): string {
  // No answer at all: the request may have landed, so nothing is claimed
  // about the job beyond what the list, read again, now shows.
  if (!isApiError(error)) {
    return "The server’s answer didn’t arrive, so it may have been done. The list now shows the job as it is.";
  }
  if (error.code === "NOT_FOUND") {
    return "It’s no longer in the list. Finished and cancelled jobs are pruned.";
  }
  if (error.code === "FORBIDDEN" || error.code === "AUTH_REQUIRED") {
    return "You may no longer manage background jobs.";
  }
  return error.message || "Try again in a moment.";
}

/** What a refused or failed Retry or Cancel tells the person. */
export function jobActionRefusal(
  action: JobAction,
  error: unknown
): JobActionWords {
  const reason = refusalReason(error);
  return {
    title:
      action === "retry" ? "Can’t retry this job" : "Can’t cancel this job",
    description: reason === null ? otherFailure(error) : REFUSAL[reason],
  };
}
