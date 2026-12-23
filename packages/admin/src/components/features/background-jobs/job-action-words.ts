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
import {
  DEFAULT_JOB_RETENTION_DAYS,
  type JobAction,
  type JobActionRefusalReason,
  type JobListItem,
  type JobPersonAction,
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

/**
 * The statuses Cancel (or Discard) is offered on. A succeeded or cancelled
 * job is done.
 */
const CANCELLABLE: readonly string[] = [
  "waiting",
  "retrying",
  "running",
  "stuck",
  "failed",
];

/** Whether a running job's cancel is already waiting for its attempt. */
function cancelRequested(job: JobListItem): boolean {
  return job.status === "running" && job.cancelRequestedAt !== null;
}

/**
 * What a row's menu offers, in order: Retry on a failed job and "Retry now"
 * on a Stuck one; Discard on a failed or Stuck job and Cancel on one that
 * hasn't finished (both are the server's `cancel`). A sweep offers only
 * "Retry now", and only while it is Stuck: every pass queues it again, so
 * discarding it would mean nothing. A running job whose cancel is already
 * requested offers nothing.
 */
export function jobActionsOffered(job: JobListItem): JobAction[] {
  if (cancelRequested(job)) return [];
  if (job.sweep) return job.status === "stuck" ? ["retry"] : [];
  const offered: JobAction[] = [];
  if (job.status === "failed" || job.status === "stuck") offered.push("retry");
  if (CANCELLABLE.includes(job.status)) offered.push("cancel");
  return offered;
}

/**
 * Whether the server's `cancel` is offered as Discard: on a job that already
 * stopped working (failed, or Stuck), where it drops the job rather than
 * stopping work in progress.
 */
function isDiscard(job: JobListItem): boolean {
  return job.status === "failed" || job.status === "stuck";
}

/**
 * An action's name on this job's row, in plain words: "Retry now" for a
 * Stuck job, which is tried right away rather than with fresh attempts, and
 * "Discard" for the cancel of a job that already stopped working.
 */
export function jobActionLabel(action: JobAction, job: JobListItem): string {
  if (action === "retry") return job.status === "stuck" ? "Retry now" : "Retry";
  return isDiscard(job) ? "Discard" : "Cancel";
}

/** The question the cancel's dialog asks, and its button's words. */
export function cancelDialogWords(job: JobListItem): {
  title: string;
  confirm: string;
  sending: string;
} {
  return isDiscard(job)
    ? {
        title: "Discard this job?",
        confirm: "Discard job",
        sending: "Discarding…",
      }
    : {
        title: "Cancel this job?",
        confirm: "Cancel job",
        sending: "Cancelling…",
      };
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
 * How long a discarded job stays listed. The retention is a site setting
 * (`retentionMs`, and pruning can be off), so the seven days are named as
 * the default, not promised.
 */
const STAYS_UNTIL_CLEANED_UP = `It stays in the list until finished jobs are cleaned up, after ${DEFAULT_JOB_RETENTION_DAYS} days unless this installation keeps them for a different time.`;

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
    case "stuck":
      return `${job.slug} keeps failing and is tried on a slow schedule. Discarded, it won’t run again and its alert closes. ${STAYS_UNTIL_CLEANED_UP}`;
    case "failed":
      return `It won’t run again, and its alert closes. ${STAYS_UNTIL_CLEANED_UP}`;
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
 * running job's requested cancel, when a Stuck job is tried next, or a
 * sweep's "Runs automatically, every round". `null` for a job nobody acted on. The signed-in person's own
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
    // A job a person discarded (it had stopped working) and one they
    // cancelled read the same in the history: Cancelled.
    // A cancel asked of a running attempt that then succeeded is still
    // told, as asked rather than as done.
    return job.status === "cancelled"
      ? `Cancelled ${byWhen(latest, now, viewerId)}`
      : `Cancel requested ${byWhen(latest, now, viewerId)}`;
  }
  // A Stuck job says it keeps failing; when it is tried next is its Due (the
  // column, or the line under its name where the table has none), so the
  // time is not said twice in one row.
  if (job.status === "stuck") return "Keeps failing";
  return job.sweep ? "Runs automatically, every round" : null;
}

/**
 * What a Retry or a Cancel that the server took tells the person: `job` is
 * the job as the server's answer left it, `before` as the row showed it when
 * the action was chosen (whether its cancel was a Discard).
 */
export function jobActionOutcome(
  action: JobAction,
  job: JobListItem,
  before?: JobListItem
): JobActionWords {
  if (action === "retry") {
    // A Stuck job keeps its attempts and its mark: tried now, and told of
    // again should this try fail.
    if (job.status === "stuck" || before?.status === "stuck") {
      return {
        title: "Trying again now",
        description: `${job.slug} runs on the next pass. If it fails again, you’ll get an alert.`,
      };
    }
    return {
      title: "Job queued again",
      description: `${job.slug} runs on the next pass, with fresh attempts.`,
    };
  }
  if (job.status === "cancelled") {
    if (before !== undefined && isDiscard(before)) {
      return {
        title: "Job discarded",
        description: `${job.slug} won’t run again. It stays in the list until it’s cleaned up.`,
      };
    }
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
  running: "It’s being tried right now. Wait for this try to finish.",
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

/**
 * What a refused or failed Retry or Cancel tells the person, naming the
 * action as the row offered it (`job`): Discard where its cancel was one.
 */
export function jobActionRefusal(
  action: JobAction,
  error: unknown,
  job?: JobListItem
): JobActionWords {
  const reason = refusalReason(error);
  const discard = job !== undefined && isDiscard(job);
  return {
    title:
      action === "retry"
        ? "Can’t retry this job"
        : discard
          ? "Can’t discard this job"
          : "Can’t cancel this job",
    description: reason === null ? otherFailure(error) : REFUSAL[reason],
  };
}
