/**
 * Webhook domain — an endpoint's failure run, and the switch-off it leads to.
 *
 * Each delivery that fails for good on the endpoint's own account adds to its
 * run (how many in a row, and when the first failed), and any delivery that
 * arrives ends the run. Both are written on the endpoint's row inside the
 * transaction that finalizes the delivery, so the run never disagrees with the
 * delivery log, and the switch-off rule never scans that log.
 *
 * When the failure just recorded meets the rule (`switchesOff`), the same
 * transaction switches the endpoint off: it stops delivering, the site's
 * record of the switch-off is kept (when, and why in plain words), and the
 * deliveries still queued for it end as a person's disabling ends them. The
 * row is read under a row lock first, so of two failures finalized at once
 * only one switches it off.
 *
 * Deliveries never sent are never recorded here: one ended because the
 * endpoint is already off or deleted, one whose event is missing or cannot be
 * sent, and a test send, which writes nothing to the delivery log.
 *
 * @module domains/webhooks/failure-run
 */

import { STATUS_CODES } from "node:http";

import type { SelectOptions } from "@nextlyhq/adapter-drizzle/types";

import { storedInstant } from "../auth/api-key-expiry-notice";
import { enqueueInTransaction } from "../jobs/jobs-repository";

import type { DeliverTx } from "./deliver";
import { webhookHost, type DeliveryProblem } from "./delivery-failed-notice";
import {
  failingMark,
  runAfterFailure,
  switchesOff,
  type FailingMark,
  type FailureRun,
} from "./delivery-policy";

const WEBHOOKS_TABLE = "nextly_webhooks";
const DELIVERIES_TABLE = "nextly_webhook_deliveries";

/** The error a delivery queued at the switch-off ends with, as a person's disabling ends it. */
const SWITCHED_OFF_DELIVERY_ERROR = "webhook disabled";

/** The slug the switch-off's email job is queued under. */
export const WEBHOOK_DISABLED_EMAIL_JOB = "webhooks:disabled-email";

/**
 * What the switch-off's email job is given: the switch-off as the email
 * tells it, taken in the switch-off's transaction, since a person may turn the
 * endpoint back on, clearing its run, before the job runs. The address's host
 * only: the jobs table keeps no path or query, which may be a secret.
 */
export interface SwitchedOffEmailJobInput {
  [key: string]: string | number;
  webhookId: string;
  name: string;
  host: string;
  /** When it was switched off, as an ISO time. */
  at: string;
  /** When the run's first failure was, as an ISO time. */
  failingSince: string;
  failures: number;
  reason: string;
}

/** The endpoint's row, as the run reads it under its lock. */
interface RunRow {
  name: string;
  url: string;
  /** Stored as an integer on SQLite. */
  enabled: unknown;
  deletedAt: unknown;
  failureCount: unknown;
  failingSince: unknown;
}

/** An endpoint the site has just switched off, as its email tells it. */
export interface EndpointSwitchedOff {
  webhookId: string;
  name: string;
  url: string;
  /** When it was switched off: the time of the failure that met the rule. */
  at: Date;
  /** Why, in plain words: the last delivery's error. */
  reason: string;
  /** How many deliveries in a row failed for good, the last included. */
  failures: number;
  /** When the first of them failed. */
  failingSince: Date;
}

/** Why a delivery failed for good, as the delivery engine knows it. */
export interface FinalFailure {
  problem: DeliveryProblem;
  /** The status the address last answered with, when it answered. */
  status?: number;
  /** The delivery's recorded error, for a failure with no answer. */
  error?: string | null;
}

/**
 * The switch-off's reason in plain words: the status the address last
 * answered with and its name, or what kept the delivery from an answer.
 */
function switchOffReason(failure: FinalFailure): string {
  if (failure.status !== undefined) {
    const name = STATUS_CODES[failure.status];
    return name ? `${failure.status} ${name}` : `HTTP ${failure.status}`;
  }
  switch (failure.problem) {
    case "blocked-address":
      return "Its address is not one deliveries may be sent to";
    case "no-signing-secret":
      return "The webhook has no signing secret";
    case "unreadable-signing-secret":
      return "The webhook's signing secret could not be read";
    default:
      return failure.error
        ? `No answer from the address (${failure.error.replace(/^transport: /, "")})`
        : "No answer from the address";
  }
}

/** A stored count, read as a whole number; anything else is no run. */
function storedCount(value: unknown): number | null {
  const count = typeof value === "string" ? Number(value) : value;
  return typeof count === "number" && Number.isInteger(count) && count > 0
    ? count
    : null;
}

/**
 * The run as stored: `null` when there is none, or when either half of it
 * cannot be read, which is treated as no run rather than guessed.
 */
function storedRun(row: {
  failureCount: unknown;
  failingSince: unknown;
}): FailureRun | null {
  const count = storedCount(row.failureCount);
  const since = storedInstant(row.failingSince);
  return count === null || since === null ? null : { count, since };
}

/** Whether the endpoint still delivers: present, not deleted, and turned on. */
function delivering(row: Pick<RunRow, "enabled" | "deletedAt">): boolean {
  const deleted = row.deletedAt !== null && row.deletedAt !== undefined;
  return !deleted && (row.enabled === true || row.enabled === 1);
}

/**
 * Record one delivery that failed for good at `at` on its endpoint's run, in
 * the delivery's own transaction, and switch the endpoint off when the rule
 * is met. Returns the switch-off, or `null` when the endpoint stays on. An
 * endpoint already off or deleted is left as it is: its failures are not its
 * own.
 */
export async function recordFailureForGood(
  tx: DeliverTx,
  webhookId: string,
  at: Date,
  failure: FinalFailure
): Promise<EndpointSwitchedOff | null> {
  const [row] = await tx.select<RunRow>(WEBHOOKS_TABLE, {
    columns: [
      "name",
      "url",
      "enabled",
      "deletedAt",
      "failureCount",
      "failingSince",
    ],
    where: { and: [{ column: "id", op: "=", value: webhookId }] },
    limit: 1,
    forUpdate: true,
  });
  if (row === undefined || !delivering(row)) return null;

  const run = runAfterFailure(storedRun(row), at);
  const where = { and: [{ column: "id", op: "=", value: webhookId }] };
  if (!switchesOff(run, at)) {
    await tx.update(
      WEBHOOKS_TABLE,
      { failure_count: run.count, failing_since: run.since },
      where
    );
    return null;
  }

  const reason = switchOffReason(failure);
  await tx.update(
    WEBHOOKS_TABLE,
    {
      enabled: false,
      failure_count: run.count,
      failing_since: run.since,
      switched_off_at: at,
      switched_off_reason: reason,
      // A new switch-off opens a new window; an older one still offered is
      // replaced by it.
      switched_off_until: null,
      updated_at: at,
    },
    where
  );
  // Ended as a person's disabling ends them: with the endpoint off they
  // would fail at their next attempt anyway, and turning it back on must not
  // release a burst of them.
  const switchedOff: EndpointSwitchedOff = {
    webhookId,
    name: row.name,
    url: row.url,
    at,
    reason,
    failures: run.count,
    failingSince: run.since,
  };
  // The one email, handed to the job queue in this transaction: it exists
  // exactly when the switch-off does.
  const input: SwitchedOffEmailJobInput = {
    webhookId,
    name: row.name,
    host: webhookHost(row.url),
    at: at.toISOString(),
    failingSince: run.since.toISOString(),
    failures: run.count,
    reason,
  };
  await enqueueInTransaction(tx, {
    slug: WEBHOOK_DISABLED_EMAIL_JOB,
    input,
    runAt: null,
    // The email names its people itself; the job acts as nobody.
    runAsUserId: null,
    now: at,
  });
  await tx.update(
    DELIVERIES_TABLE,
    {
      status: "failed",
      next_attempt_at: null,
      locked_by: null,
      locked_until: null,
      last_error: SWITCHED_OFF_DELIVERY_ERROR,
      updated_at: at,
    },
    {
      and: [
        { column: "webhookId", op: "=", value: webhookId },
        { column: "status", op: "IN", value: ["pending", "retrying"] },
      ],
    }
  );
  return switchedOff;
}

/**
 * End the endpoint's failure run: a delivery to it arrived. Written only
 * where there is a run to end, on an endpoint still delivering, so an
 * ordinary success costs no write to the endpoint's row.
 */
export async function endFailureRun(
  tx: DeliverTx,
  webhookId: string
): Promise<void> {
  await tx.update(
    WEBHOOKS_TABLE,
    { failure_count: null, failing_since: null },
    {
      and: [
        { column: "id", op: "=", value: webhookId },
        { column: "failureCount", op: "IS NOT NULL", value: null },
        { column: "enabled", op: "=", value: true },
      ],
    }
  );
}

/**
 * The failing mark of an endpoint as stored, read at `now`: only for one
 * still turned on, since one that is off is never switched off by the site.
 */
export function storedFailingMark(
  row: { enabled: unknown; failureCount: unknown; failingSince: unknown },
  now: Date
): FailingMark | null {
  if (!(row.enabled === true || row.enabled === 1)) return null;
  return failingMark(storedRun(row), now);
}

/** An endpoint marked failing, as a read of every endpoint reports it. */
export interface EndpointFailingMark {
  webhookId: string;
  name: string;
  failing: FailingMark;
}

/** The read surface {@link readFailingMarks} needs (satisfied by the adapter). */
export interface FailingMarksReader {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
}

/**
 * Every live endpoint marked failing at `now`, through the same pure mark the
 * endpoint reads give: for a read that reports on all of them at once, such
 * as a site health check or an alert's regular pass. Only endpoints with a
 * run are read.
 */
export async function readFailingMarks(
  db: FailingMarksReader,
  now: Date = new Date()
): Promise<EndpointFailingMark[]> {
  const rows = await db.select<{
    id: unknown;
    name: unknown;
    enabled: unknown;
    failureCount: unknown;
    failingSince: unknown;
  }>(WEBHOOKS_TABLE, {
    columns: ["id", "name", "enabled", "failureCount", "failingSince"],
    where: {
      and: [
        { column: "failingSince", op: "IS NOT NULL", value: null },
        { column: "deletedAt", op: "IS NULL", value: null },
      ],
    },
  });
  const marks: EndpointFailingMark[] = [];
  for (const row of rows) {
    const failing = storedFailingMark(row, now);
    if (failing !== null) {
      marks.push({
        webhookId: String(row.id),
        name: String(row.name),
        failing,
      });
    }
  }
  return marks;
}
