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

import type { SelectOptions, SqlParam } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../../di/container";
import type { NextlyServiceConfig } from "../../di/register";
import { getPublicOrigin } from "../../shared/lib/get-base-url";
import { storedInstant } from "../auth/api-key-expiry-notice";
import { enqueueInTransaction } from "../jobs/jobs-repository";
import { webhookDisabledAlerts } from "../notices/webhook-disabled-notice";

import { storedUrlPrefix } from "./address";
import type { DeliverTx } from "./deliver";
import { webhookHost, type DeliveryProblem } from "./delivery-failed-notice";
import {
  ENDPOINT_OFF_ERROR,
  failingMark,
  runAfterFailure,
  switchesOff,
  type FailingMark,
  type FailureRun,
} from "./delivery-policy";
import { recordWebhookChange } from "./webhook-activity";

const WEBHOOKS_TABLE = "nextly_webhooks";
const DELIVERIES_TABLE = "nextly_webhook_deliveries";

/** The slug the switch-off's email job is queued under. */
export const WEBHOOK_DISABLED_EMAIL_JOB = "webhooks:disabled-email";

/**
 * What the switch-off's email job is given: the switch-off as the email
 * tells it, taken in the switch-off's transaction, since a person may turn the
 * endpoint back on, clearing its run, before the job runs. The address's host
 * only: the jobs table keeps no path or query, which may be a secret.
 */
export interface SwitchedOffEmailJobInput {
  [key: string]: string | number | boolean | null;
  webhookId: string;
  name: string;
  host: string;
  /** When it was switched off, as an ISO time. */
  at: string;
  /** When the run's first failure was, as an ISO time. */
  failingSince: string;
  failures: number;
  reason: string;
  /**
   * The site's public address and how long events are kept (`false` for
   * kept for good), as they were at the switch-off: the email is made from
   * these alone, so every attempt at it, to every person, says the same.
   */
  origin: string | null;
  keptForMs: number | false;
}

/**
 * How long the site keeps the events a webhook can be sent, as configured:
 * the webhook class's window, or `false` where they are kept for good
 * (retention turned off, or not set up on this install).
 */
function configuredEventsRetention(): number | false {
  if (!container.has("config")) return false;
  const policy = container.get<NextlyServiceConfig>("config").webhookRetention;
  return policy ? policy.eventsMaxAgeMs : false;
}

/** The endpoint's row, as the run reads it under its lock. */
interface RunRow {
  name: string;
  /** Read only for a row written before sealing (`storedUrlPrefix`). */
  url: string;
  urlPrefix: string | null;
  /** Stored as an integer on SQLite. */
  enabled: unknown;
  deletedAt: unknown;
  failureCount: unknown;
  failingSince: unknown;
  /** The start of a window whose resend offer is still unanswered, if any. */
  switchedOffAt: unknown;
}

/** An endpoint the site has just switched off, as its email tells it. */
export interface EndpointSwitchedOff {
  webhookId: string;
  name: string;
  /** The address's scheme, host and start of path; never the address. */
  urlPrefix: string;
  /** When it was switched off: the time of the failure that met the rule. */
  at: Date;
  /** Why, in plain words: the last delivery's error. */
  reason: string;
  /** How many deliveries in a row failed for good, the last included. */
  failures: number;
  /** When the first of them failed. */
  failingSince: Date;
}

/**
 * What kept a request from an answer, in a few fixed kinds: never the
 * transport's own message, which can carry an address or a host's internals.
 */
export type ConnectionProblem = "refused" | "timeout" | "dns" | "tls" | "other";

/** The error codes of each kind, as Node and its fetch report them. */
const CONNECTION_CODES: ReadonlyArray<[ConnectionProblem, RegExp]> = [
  ["refused", /^ECONNREFUSED$/],
  [
    "timeout",
    /^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/,
  ],
  ["dns", /^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL)$/],
  [
    "tls",
    /^(CERT_|ERR_TLS|ERR_SSL|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT)/,
  ],
];

/** The error codes on a thrown error and the causes it wraps. */
function errorCodes(err: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== null; depth += 1) {
    if (typeof current !== "object" || current === undefined) break;
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") codes.push(code);
    current = (current as { cause?: unknown }).cause ?? null;
  }
  return codes;
}

/** What kept a thrown request from an answer, read from its error codes. */
export function connectionProblem(err: unknown): ConnectionProblem {
  for (const code of errorCodes(err)) {
    for (const [kind, pattern] of CONNECTION_CODES) {
      if (pattern.test(code)) return kind;
    }
  }
  return "other";
}

/** Why a delivery failed for good, as the delivery engine knows it. */
export interface FinalFailure {
  problem: DeliveryProblem;
  /** The status the address last answered with, when it answered. */
  status?: number;
  /** What kept the last request from an answer, when none came. */
  connection?: ConnectionProblem;
}

/** Each connection problem in the fixed words the switch-off records. */
const CONNECTION_WORDS: Record<ConnectionProblem, string> = {
  refused: "The connection was refused",
  timeout: "The request timed out",
  dns: "The address's host name could not be found",
  tls: "The secure connection failed",
  other: "The connection failed",
};

/**
 * The switch-off's reason in fixed words: the status the address last
 * answered with and its standard reason phrase, or what kept the delivery
 * from an answer. Never a receiver's or transport's own text, so the stored
 * reason, the email and its job carry nothing they did not choose.
 */
export function switchOffReason(failure: FinalFailure): string {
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
    case "unreadable-address":
      return "The webhook's address could not be read on this server";
    default:
      return CONNECTION_WORDS[failure.connection ?? "other"];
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
      "urlPrefix",
      "enabled",
      "deletedAt",
      "failureCount",
      "failingSince",
      "switchedOffAt",
    ],
    where: { and: [{ column: "id", op: "=", value: webhookId }] },
    limit: 1,
    forUpdate: true,
  });
  if (row === undefined || !delivering(row)) return null;

  // A run is broken by any delivery that arrived since it began. The
  // delivery engine ends the run when it sees one, but it reads without a
  // lock, so a failure committed between its read and its write leaves a run
  // the success never ended; asked here, under the lock, it is never carried.
  const stored = storedRun(row);
  const unbroken =
    stored !== null && !(await deliveredSince(tx, webhookId, stored.since))
      ? stored
      : null;
  const run = runAfterFailure(unbroken, at);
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
      // A window whose resend offer is still unanswered keeps its start: the
      // events missed then are still missed, and those delivered in between
      // are left out by their own deliveries. Otherwise the window opens now.
      switched_off_at: storedInstant(row.switchedOffAt) ?? at,
      switched_off_reason: reason,
      switched_off_until: null,
      updated_at: at,
    },
    where
  );
  const switchedOff: EndpointSwitchedOff = {
    webhookId,
    name: row.name,
    urlPrefix: storedUrlPrefix(row),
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
    host: webhookHost(storedUrlPrefix(row)),
    at: at.toISOString(),
    failingSince: run.since.toISOString(),
    failures: run.count,
    reason,
    origin: getPublicOrigin(),
    keptForMs: configuredEventsRetention(),
  };
  await enqueueInTransaction(tx, {
    slug: WEBHOOK_DISABLED_EMAIL_JOB,
    input,
    runAt: null,
    // The email names its people itself; the job acts as nobody.
    runAsUserId: null,
    now: at,
  });
  // Ended as a person's disabling ends them: with the endpoint off they
  // would fail at their next attempt anyway, and turning it back on must not
  // release a burst of them. They count among its missed events.
  await endQueuedDeliveries(tx, webhookId, at);
  // Recorded as the System, in this transaction, beside the email: the row
  // exists exactly when the switch-off does. The failures and the last
  // status say why; the reason's words are not kept, since a connection
  // error can name a host.
  await recordWebhookChange(tx, {
    action: "update",
    webhookId,
    name: row.name,
    changedFields: ["enabled"],
    operation: "switched-off",
    failures: run.count,
    ...(failure.status === undefined ? {} : { status: failure.status }),
    bySite: true,
  });
  // In this transaction, the endpoint's "delivery failed" alerts are fixed,
  // and its "Webhook disabled" alert is recorded once this commits: neither
  // for a switch-off rolled back.
  await webhookDisabledAlerts().switchedOff(tx, switchedOff);
  return switchedOff;
}

/**
 * The write surface ending or re-arming delivery rows needs: the delivery
 * engine's transaction and the adapter's both satisfy it.
 */
export interface DeliveryRowsWriter {
  update(
    table: string,
    data: Record<string, unknown>,
    where: {
      and: Array<{
        column: string;
        op: "=" | "IN";
        value: SqlParam | SqlParam[];
      }>;
    }
  ): Promise<unknown>;
}

/**
 * End the deliveries still queued for an endpoint just turned off, by the
 * site or a person, in `tx`: failed with the endpoint-off error, which is how
 * missed events find them.
 */
export async function endQueuedDeliveries(
  tx: DeliveryRowsWriter,
  webhookId: string,
  at: Date
): Promise<void> {
  await tx.update(
    DELIVERIES_TABLE,
    {
      status: "failed",
      next_attempt_at: null,
      locked_by: null,
      locked_until: null,
      last_error: ENDPOINT_OFF_ERROR,
      updated_at: at,
    },
    {
      and: [
        { column: "webhookId", op: "=" as const, value: webhookId },
        { column: "status", op: "IN" as const, value: ["pending", "retrying"] },
      ],
    }
  );
}

/**
 * Whether a delivery to this endpoint arrived at or after `since`, the start
 * of its run: one indexed read of its delivered rows. A delivery in the same
 * stored second as the run's start counts as after it, since SQLite and MySQL
 * keep whole seconds and one that may have come after must not be left to
 * carry the run into a switch-off.
 */
async function deliveredSince(
  tx: Pick<DeliverTx, "select">,
  webhookId: string,
  since: Date
): Promise<boolean> {
  const rows = await tx.select<{ id: unknown }>(DELIVERIES_TABLE, {
    columns: ["id"],
    where: {
      and: [
        { column: "webhookId", op: "=", value: webhookId },
        { column: "status", op: "=", value: "delivered" },
        {
          column: "updatedAt",
          op: ">=",
          value: new Date(Math.floor(since.getTime() / 1000) * 1000),
        },
      ],
    },
    limit: 1,
  });
  return rows.length > 0;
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
 * An endpoint's failing mark, with `count`, how many of its deliveries in a
 * row have failed for good so far.
 */
export interface StoredFailingMark extends FailingMark {
  count: number;
}

/**
 * The failing mark of an endpoint as stored, read at `now`: only for one
 * still turned on, since one that is off is never switched off by the site.
 * The mark itself is the pure {@link failingMark}; the count is the run's.
 */
export function storedFailingMark(
  row: { enabled: unknown; failureCount: unknown; failingSince: unknown },
  now: Date
): StoredFailingMark | null {
  if (!(row.enabled === true || row.enabled === 1)) return null;
  const run = storedRun(row);
  const mark = failingMark(run, now);
  return run === null || mark === null ? null : { ...mark, count: run.count };
}

/**
 * The failure run that ended in the site's switch-off, as stored while the
 * endpoint is still off: the switch-off keeps it, and turning the endpoint
 * back on clears it. `null` once it was turned back on (a run read then
 * would be a later one), and for an endpoint the site never switched off.
 */
export function storedSwitchOffRun(row: {
  failureCount: unknown;
  failingSince: unknown;
  switchedOffAt: unknown;
  switchedOffUntil: unknown;
}): FailureRun | null {
  const off = storedInstant(row.switchedOffAt) !== null;
  const stillOff = storedInstant(row.switchedOffUntil) === null;
  return off && stillOff ? storedRun(row) : null;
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
