/**
 * Webhook domain — delivery (delivery rows to HTTP requests).
 *
 * The drain's second phase. Fan-out turns events into `nextly_webhook_deliveries`
 * rows; this claims the rows that are due, signs and sends each one over the
 * SSRF-safe transport, and records the outcome — marking the delivery delivered,
 * scheduled for a jittered retry, or permanently failed per {@link decideDelivery}.
 *
 * Concurrency: a delivery is claimed with a short lease (`locked_by`/`locked_until`)
 * taken inside its own transaction, then the HTTP request runs with NO transaction
 * open (a network call must never hold a DB lock). The lease keeps a second drain
 * off the row for the request window; SQLite's single-writer transactions make the
 * claim exclusive, and on Postgres/MySQL the lease makes a concurrent double-send
 * rare and harmless (deliveries carry the Standard Webhooks `webhook-id`, so a
 * conformant receiver dedupes). A stronger `FOR UPDATE SKIP LOCKED` claim is a
 * follow-up gated on the adapter growing a row-locking primitive.
 *
 * @module domains/webhooks/deliver
 */

import type {
  SelectOptions,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";

import { isMissingNamedColumnError } from "../../database/missing-column";
import {
  ExternalUrlError,
  SafeFetchError,
  safeFetch,
} from "../../utils/validate-external-url";
import { HELD_REASON, HELD_STATE } from "../environments/held/gate";
import { errorForLog } from "../media/remove-stored-files";
import { webhookDisabledAlerts } from "../notices/webhook-disabled-notice";

import {
  openWebhookUrl,
  storedUrlPrefix,
  withoutHeaderValues,
  withoutWebhookUrl,
} from "./address";
import {
  deliveryFailureAlerts,
  stillDelivering,
  type DeliveryFailureAlerts,
  type DeliveryProblem,
  type FailedDelivery,
} from "./delivery-failed-notice";
import {
  classifyResponse,
  decideDelivery,
  ENDPOINT_OFF_ERROR,
  NOT_SENT_STATUS,
  nextAttemptDelayMs,
  notSentReason,
  switchedOnAsStored,
  webhookRuleOf,
  type AttemptOutcome,
  type WebhookRule,
  type WebhookRuleSource,
} from "./delivery-policy";
import {
  connectionProblem,
  endFailureRun,
  recordFailureForGood,
  type ConnectionProblem,
  type FinalFailure,
} from "./failure-run";
import { liveSecretEntries, normalizeSecretEntries } from "./secret-entries";
import { buildSignatureHeaders } from "./signing";

/** Default number of due deliveries a single `deliverDueDeliveries` call claims. */
const DEFAULT_DELIVER_BATCH = 50;
/** Default lease held on a claimed row while its request is in flight. */
const DEFAULT_LEASE_MS = 60_000; // 1 min
/** Per-request response body cap; a receiver's body is only sampled for diagnostics. */
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024; // 64 KiB
/** Per-request timeout covering connect + response. */
// Fallback when a trigger passes no `requestTimeoutMs`; the product drain paths
// always pass one (see DRAIN_REQUEST_TIMEOUT_MS and the fast-path scheduler).
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000; // 15s

// The per-request budget the durable drain (cron/manual trigger) gives each
// delivery. Exported so the connectivity probe waits exactly as long as the
// path that actually persists retries — a receiver that answers within this
// window is one deliveries reach, and one that exceeds it is not, so the test
// predicts real deliverability instead of a more lenient library default.
export const DRAIN_REQUEST_TIMEOUT_MS = 10_000; // 10s
/** How much of the response body is retained on the row for debugging. */
const RESPONSE_SNIPPET_LIMIT = 500;
/** The staging switch's column, by its SQL name, as a missing column is named. */
const STAGING_SWITCH_COLUMN = "send_from_staging";
/**
 * The columns delivery reads of an endpoint. Named, never all: a column a
 * later release adds is not read here until delivery needs it, so a database
 * `nextly migrate` has not reached yet still sends what it sent.
 */
const DELIVERY_WEBHOOK_COLUMNS = [
  "id",
  "url",
  "urlPrefix",
  "headers",
  "secretHash",
  "enabled",
];
/** Cap on the retained per-row attempt log so a flapping endpoint can't grow it unbounded. */
const MAX_ATTEMPT_LOG = 20;

/** A `nextly_webhook_deliveries` row as read back (Drizzle camelCases columns). */
interface DeliveryRow {
  id: string;
  webhookId: string;
  eventId: string;
  status: string;
  attemptCount: number;
  nextAttemptAt: Date | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  attempts: unknown;
}

/** The subset of a `nextly_webhooks` row delivery needs (camelCase). */
interface WebhookRow {
  id: string;
  /** Sealed (`address.ts`): opened only to send, never logged or recorded. */
  url: string;
  /** What logs, alerts and records name the address by. */
  urlPrefix?: string | null;
  headers: Record<string, string> | null;
  /**
   * The raw `secret_hash` JSON cell: a list of encrypted signing-secret entries
   * (or the legacy bare-ciphertext form). Normalized and filtered to the live
   * entries at sign time, so an expired overlap secret is never signed with.
   */
  secretHash: unknown;
  /** Stored as an integer on SQLite, so it is coerced before it is trusted. */
  enabled: unknown;
}

/** The subset of a `nextly_events` row delivery needs (camelCase). */
interface EventRow {
  id: string;
  payload: unknown;
}

/** One recorded attempt kept on the delivery row's `attempts` log. */
interface AttemptLogEntry {
  at: string;
  outcome: AttemptOutcome;
  statusCode?: number;
  latencyMs?: number;
  error?: string;
}

/**
 * The transaction surface delivery needs (subset of the adapter tx): the lease
 * claim and finalization, the switch-off's email job queued beside it, and
 * the Drizzle handle the switch-off's activity row is written through.
 */
export interface DeliverTx
  extends Pick<TransactionContext, "insert" | "getDrizzle"> {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: { and: Array<{ column: string; op: string; value: unknown }> }
  ): Promise<T[]>;
}

/** The database surface `deliverDueDeliveries` needs (satisfied by the adapter). */
export interface DeliverDatabase {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: { and: Array<Record<string, unknown>> },
    options?: { returning?: boolean }
  ): Promise<T[]>;
  transaction<T>(fn: (tx: DeliverTx) => Promise<T>): Promise<T>;
}

/** Minimal logger surface; delivery warns on undeliverable rows. */
export interface DeliverLogger {
  warn(message: string, context?: unknown): void;
}

/**
 * The HTTP transport. Defaults to the SSRF-safe {@link safeFetch}; injectable so
 * tests can drive outcomes without real network access.
 */
export type DeliverTransport = (
  url: string,
  options: {
    method: string;
    headers: Record<string, string>;
    body: string;
    maxResponseBytes: number;
    timeoutMs: number;
  }
) => Promise<Response>;

export interface DeliverDeps {
  db: DeliverDatabase;
  /**
   * Decrypt one stored signing secret (the `secret_hash` column holds AES-GCM
   * ciphertext, not a hash). Injected so the engine never reads `env` directly
   * and stays unit-testable; the route wiring passes
   * `ct => decrypt(ct, env.NEXTLY_SECRET)`.
   */
  decryptSecret: (ciphertext: string) => string;
  /**
   * Open a stored address to send to. Defaults to `openWebhookUrl`, which
   * reads the main secret only for a sealed address, so an engine handed
   * addresses written before sealing needs no key.
   */
  openUrl?: (stored: string) => string;
  /** HTTP transport. Defaults to {@link safeFetch}. */
  transport?: DeliverTransport;
  /** Max deliveries to claim this pass. Defaults to 50. */
  batchSize?: number;
  /** Lease duration held on a claimed row while its request is in flight (ms). */
  leaseMs?: number;
  /** Per-request timeout in ms. Defaults to 15s. */
  requestTimeoutMs?: number;
  /**
   * Wall-clock cutoff for this pass. Once reached, no further due delivery is
   * claimed or attempted; an already in-flight attempt still completes (bounded
   * by `requestTimeoutMs`). Lets a latency-bounded trigger — a serverless cron
   * tick — stop cleanly instead of running a full batch of hung receivers to
   * completion; the leftover rows are picked up on the next pass. Unbounded when
   * unset.
   */
  deadline?: Date;
  /** Clock; injectable for deterministic tests. */
  now?: () => Date;
  /** Unique id for this drain runner, recorded as the lease owner. */
  runnerId?: string;
  logger?: DeliverLogger;
  /**
   * Told of a delivery that failed for good on its own account and of one
   * that succeeded, after the write recording it landed: the failure alert's
   * writer and closer. Defaults to the installed notices service's.
   */
  failureAlerts?: DeliveryFailureAlerts;
  /**
   * The webhook rule of the site's environment, asked once a pass before
   * the first delivery is claimed: which deliveries are sent, and which are
   * recorded as not sent. A failure to decide fails the pass, so nothing is
   * sent. Absent, every delivery is sent as addressed, as a production site
   * sends: an engine a test drives. The site's own drain always passes it
   * (`drain-runner`).
   */
  rule?: WebhookRuleSource;
}

export interface DeliverResult {
  /**
   * Deliveries claimed and attempted this pass: each delivered, retried,
   * failed, abandoned or not sent.
   */
  attempted: number;
  /** Deliveries that succeeded (2xx). */
  delivered: number;
  /** Deliveries rescheduled for a later retry. */
  retried: number;
  /** Deliveries marked permanently failed. */
  failed: number;
  /**
   * Attempts whose outcome was NOT recorded because the lease had been handed
   * off before finalization — a redelivery re-armed the row, or another worker
   * reclaimed the expired lease. The write is fenced to the lease owner, so this
   * worker's outcome is dropped and whoever holds the row now owns the result.
   * Counted separately so it is never conflated with a committed delivered/
   * retried/failed, which would over-report progress the ledger never received.
   */
  abandoned: number;
  /**
   * Deliveries the site's environment kept from being sent, recorded as not
   * sent with the reason. Every delivery pass gives it; absent only from a
   * round that ran none, as a held site's.
   */
  notSent?: number;
}

/** Which per-outcome counter a single attempt should increment. */
type OutcomeBucket =
  | "delivered"
  | "retried"
  | "failed"
  | "abandoned"
  | "notSent";

/**
 * Turn a stored event payload into the request body. The payload is the durable
 * envelope `recordEvent` wrote; a corrupt (non-object / unstringifiable) payload
 * is undeliverable and surfaces as `null` so the caller fails the row.
 */
function payloadToBody(payload: unknown): string | null {
  const value =
    typeof payload === "string" ? safeParse(payload) : (payload ?? null);
  if (value === null || typeof value !== "object") return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Append one attempt to the row's capped log, tolerating a non-array stored value. */
function appendAttempt(
  existing: unknown,
  entry: AttemptLogEntry
): AttemptLogEntry[] {
  const log = Array.isArray(existing) ? (existing as AttemptLogEntry[]) : [];
  const next = [...log, entry];
  // Keep only the most recent entries so a permanently-flapping endpoint cannot
  // grow the JSON column without bound.
  return next.slice(-MAX_ATTEMPT_LOG);
}

/**
 * Classify a transport failure (safeFetch threw, so no HTTP status was seen). A
 * blocked/invalid URL is the receiver's misconfiguration and never self-heals, so
 * it fails permanently; a timeout or network error is transient and retries.
 */
function classifyTransportError(err: unknown): {
  outcome: AttemptOutcome;
  message: string;
  connection: ConnectionProblem;
} {
  if (err instanceof ExternalUrlError) {
    return {
      outcome: "failed",
      message: `blocked url: ${err.message}`,
      connection: "other",
    };
  }
  if (err instanceof SafeFetchError) {
    // timeout / response-too-large / decode-failed are all transient from the
    // producer's side (the receiver may recover), so retry.
    return {
      outcome: "retry",
      message: `transport: ${err.reason}`,
      connection: err.reason === "timeout" ? "timeout" : "other",
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    outcome: "retry",
    message: `transport: ${message}`,
    connection: connectionProblem(err),
  };
}

/**
 * Claim one due delivery by taking a lease inside a transaction. Returns the row
 * if this runner won the claim, else null (another runner holds it, it is no
 * longer due, or it vanished). The read-check-write runs in one transaction under
 * a `FOR UPDATE` row lock (a no-op on SQLite, whose transactions already
 * serialize writers), so a concurrent claim or a redelivery re-arm cannot slip
 * between the read and the lease write: the claimed row's state — including its
 * `attemptCount` — is the committed state this runner then acts on, never a stale
 * copy a re-arm has since reset.
 */
async function claimDelivery(
  deps: DeliverDeps,
  id: string,
  runnerId: string,
  now: Date,
  leaseMs: number
): Promise<DeliveryRow | null> {
  return deps.db.transaction(async tx => {
    const rows = await tx.select<DeliveryRow>("nextly_webhook_deliveries", {
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
      forUpdate: true,
    });
    const row = rows[0];
    if (!row) return null;
    const isDue =
      (row.status === "pending" || row.status === "retrying") &&
      row.nextAttemptAt != null &&
      row.nextAttemptAt.getTime() <= now.getTime();
    const leaseFree =
      row.lockedUntil == null || row.lockedUntil.getTime() <= now.getTime();
    if (!isDue || !leaseFree) return null;
    const lockedUntil = new Date(now.getTime() + leaseMs);
    await tx.update(
      "nextly_webhook_deliveries",
      {
        locked_by: runnerId,
        locked_until: lockedUntil,
        updated_at: now,
      },
      { and: [{ column: "id", op: "=", value: id }] }
    );
    // Reflect the lease just taken onto the returned row so the finalize can
    // fence on ownership: `row.lockedBy` now identifies this runner, letting
    // finalizeDelivery refuse to write if the lease has since been handed off.
    row.lockedBy = runnerId;
    row.lockedUntil = lockedUntil;
    return row;
  });
}

/**
 * Finalize a claimed delivery: write the outcome and release the lease, but only
 * while this runner still owns the lease it took at claim time. Returns whether
 * the write landed — `false` means the lease had been handed off and the outcome
 * was intentionally dropped.
 *
 * The ownership fence matters when a worker overruns its lease: once
 * `locked_until` passes, a redelivery re-arm (which clears `locked_by`) or
 * another drain can take the row over. Without the fence this worker's late write
 * would clobber that fresh state — silently replacing a re-armed `pending` with
 * the stale attempt's outcome. The read-check-write runs in one transaction under
 * `FOR UPDATE` (a no-op on SQLite, whose transactions already serialize writers)
 * so the ownership check and the write cannot interleave, and the boolean lets
 * the caller avoid counting a dropped outcome as committed progress.
 */
async function finalizeDelivery(
  deps: DeliverDeps,
  row: DeliveryRow,
  now: Date,
  update: Record<string, unknown>
): Promise<boolean> {
  return (
    await finalizeDeliveryWith(deps, row, now, update, () =>
      Promise.resolve(undefined)
    )
  ).landed;
}

/**
 * {@link finalizeDelivery}, with `alsoInTx` run in the same transaction once
 * the delivery's write is in, and its answer returned when the write landed.
 * What the outcome means for the endpoint (its failure run, a switch-off) is
 * written there, so it commits or rolls back with the delivery it follows.
 */
async function finalizeDeliveryWith<T>(
  deps: DeliverDeps,
  row: DeliveryRow,
  now: Date,
  update: Record<string, unknown>,
  alsoInTx: (tx: DeliverTx) => Promise<T>,
  /**
   * Lock the delivery's webhook row before the delivery's own, where
   * `alsoInTx` writes the webhook. Deleting a webhook locks its row and then
   * its deliveries; taking the two in the same order here means the two can
   * never wait on each other.
   */
  lockWebhookFirst = false
): Promise<{ landed: false } | { landed: true; result: T }> {
  return deps.db.transaction(async tx => {
    if (lockWebhookFirst) {
      await tx.select("nextly_webhooks", {
        columns: ["id"],
        where: { and: [{ column: "id", op: "=", value: row.webhookId }] },
        limit: 1,
        forUpdate: true,
      });
    }
    const rows = await tx.select<{ lockedBy: string | null }>(
      "nextly_webhook_deliveries",
      {
        where: { and: [{ column: "id", op: "=", value: row.id }] },
        limit: 1,
        forUpdate: true,
      }
    );
    const current = rows[0];
    // The lease was handed off (re-arm cleared it, or another worker reclaimed
    // the expired lease): drop this outcome rather than overwrite the new owner.
    if (!current || current.lockedBy !== row.lockedBy) {
      return { landed: false as const };
    }
    await tx.update(
      "nextly_webhook_deliveries",
      { ...update, locked_by: null, locked_until: null, updated_at: now },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );
    return { landed: true as const, result: await alsoInTx(tx) };
  });
}

/**
 * The counter a finalized attempt increments: the committed outcome when the
 * write landed, else `abandoned` because the lease had been handed off and the
 * outcome was dropped rather than recorded.
 */
function finalized(landed: boolean, committed: OutcomeBucket): OutcomeBucket {
  return landed ? committed : "abandoned";
}

/**
 * Attempt one already-claimed delivery: load its endpoint and event, sign and
 * send the request, and finalize the row with the outcome, returning which
 * counter to increment. Every undeliverable precondition (deleted webhook,
 * missing/unusable payload, missing or undecryptable secret) finalizes the row
 * as a permanent failure. Throwing is reserved for the genuinely unexpected; the
 * caller wraps this in a per-candidate boundary so one bad row cannot abort the
 * batch or strand its lease.
 */
async function attemptDelivery(
  deps: DeliverDeps,
  row: DeliveryRow,
  attemptCount: number,
  claimedAt: Date,
  rule: WebhookRule | undefined
): Promise<OutcomeBucket> {
  const now = deps.now ?? (() => new Date());
  const transport = deps.transport ?? safeFetch;
  const timeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // Load the endpoint and the event. A delivery for a deleted webhook, a
  // disabled one, or a missing event can never be sent, so mark it failed and
  // move on.
  const webhookRows = await deps.db.select<WebhookRow>("nextly_webhooks", {
    columns: DELIVERY_WEBHOOK_COLUMNS,
    where: { and: [{ column: "id", op: "=", value: row.webhookId }] },
    limit: 1,
  });
  const webhook = webhookRows[0];
  const eventRows = await deps.db.select<EventRow>("nextly_events", {
    where: { and: [{ column: "id", op: "=", value: row.eventId }] },
    limit: 1,
  });
  const event = eventRows[0];

  // Disabling is checked here and not only at fan-out because rows can already
  // be queued when it happens: a retry scheduled by an earlier failure, or an
  // event that fanned out moments before. Without this, disabling stops new
  // deliveries but the existing ones keep POSTing until they succeed or
  // exhaust their attempts, which is the opposite of what disabling means.
  //
  // The row is failed rather than held, so re-enabling does not later release a
  // burst of events the receiver has long since stopped expecting. Replaying
  // them is a separate, deliberate act.
  // Truthiness rather than a strict comparison: SQLite stores the flag as 0/1
  // and the other dialects as a boolean.
  const disabled = webhook !== undefined && !webhook.enabled;
  if (!webhook || !event || disabled) {
    const reason = !webhook
      ? "webhook deleted"
      : disabled
        ? ENDPOINT_OFF_ERROR
        : "event missing";
    deps.logger?.warn(
      `webhook delivery ${row.id} undeliverable (${reason}); marking failed`
    );
    return finalized(
      await finalizeDelivery(deps, row, now(), {
        status: "failed",
        attempt_count: attemptCount,
        next_attempt_at: null,
        last_error: reason,
        attempts: appendAttempt(row.attempts, {
          at: claimedAt.toISOString(),
          outcome: "failed",
          error: reason,
        }),
      }),
      "failed"
    );
  }

  // The site's environment decides whether this delivery is sent at all,
  // before anything is opened or signed: a local site sends none, a staging
  // site only those switched on for it. An endpoint turned off is judged
  // first, above, so its deliveries end as missed events read them.
  const kept = await keptByEnvironment(deps, row, rule);
  if (kept !== null) return kept;

  const body = payloadToBody(event.payload);
  if (body === null) {
    deps.logger?.warn(
      `webhook delivery ${row.id} undeliverable (unusable event payload); marking failed`
    );
    return finalized(
      await finalizeDelivery(deps, row, now(), {
        status: "failed",
        attempt_count: attemptCount,
        next_attempt_at: null,
        last_error: "unusable event payload",
        attempts: appendAttempt(row.attempts, {
          at: claimedAt.toISOString(),
          outcome: "failed",
          error: "unusable event payload",
        }),
      }),
      "failed"
    );
  }

  // What every failure below names the address by.
  const urlPrefix = storedUrlPrefix(webhook);

  // Resolve the live signing secrets: normalize the stored cell (tolerating the
  // legacy bare-string form) and drop any overlap secret whose window has
  // closed, so a rotated-away key stops signing exactly when it expires. The
  // prefix/createdAt fallbacks are immaterial here — only the ciphertext of a
  // live entry is used.
  const liveEntries = liveSecretEntries(
    normalizeSecretEntries(webhook.secretHash, {
      prefix: "",
      createdAt: claimedAt.toISOString(),
    }),
    now()
  );

  // A webhook with no live secret can never be signed (buildSignatureHeaders
  // rejects an empty secret list, which every conformant receiver would too).
  // That is a permanent misconfiguration, so fail rather than throw uncaught
  // and strand the leased row.
  if (liveEntries.length === 0) {
    deps.logger?.warn(
      `webhook delivery ${row.id} undeliverable (webhook has no signing secret); marking failed`
    );
    return finalizeFailedForGood(
      deps,
      row,
      now(),
      {
        attempt_count: attemptCount,
        next_attempt_at: null,
        last_error: "no signing secret",
        attempts: appendAttempt(row.attempts, {
          at: claimedAt.toISOString(),
          outcome: "failed",
          error: "no signing secret",
        }),
      },
      { urlPrefix, problem: "no-signing-secret" },
      { problem: "no-signing-secret" }
    );
  }

  // Decrypt the active signing secrets (primary first) and build the Standard
  // Webhooks headers. The delivery id is the stable per-(webhook,event) message
  // id, so a retried delivery reuses it and the receiver can dedupe.
  const timestamp = Math.floor(claimedAt.getTime() / 1000).toString();
  let secrets: string[];
  try {
    secrets = liveEntries.map(entry => deps.decryptSecret(entry.ciphertext));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.logger?.warn(
      `webhook delivery ${row.id} could not decrypt signing secret; marking failed`,
      err
    );
    return finalizeFailedForGood(
      deps,
      row,
      now(),
      {
        attempt_count: attemptCount,
        next_attempt_at: null,
        last_error: `secret decrypt failed: ${message}`,
        attempts: appendAttempt(row.attempts, {
          at: claimedAt.toISOString(),
          outcome: "failed",
          error: "secret decrypt failed",
        }),
      },
      { urlPrefix, problem: "unreadable-signing-secret" },
      { problem: "unreadable-signing-secret" }
    );
  }

  // The address is opened only here, to send. One sealed with a main secret
  // this server does not have can never be sent to, as a signing secret that
  // cannot be read cannot sign: the delivery fails for good and says why.
  let url: string;
  try {
    url = (deps.openUrl ?? openWebhookUrl)(webhook.url);
  } catch {
    deps.logger?.warn(
      `webhook delivery ${row.id} could not open its webhook's address; marking failed`
    );
    return finalizeFailedForGood(
      deps,
      row,
      now(),
      {
        attempt_count: attemptCount,
        next_attempt_at: null,
        last_error: "address could not be read",
        attempts: appendAttempt(row.attempts, {
          at: claimedAt.toISOString(),
          outcome: "failed",
          error: "address could not be read",
        }),
      },
      { urlPrefix, problem: "unreadable-address" },
      { problem: "unreadable-address" }
    );
  }

  const signatureHeaders = buildSignatureHeaders({
    id: row.id,
    timestamp,
    body,
    secrets,
  });
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(webhook.headers ?? {}),
    ...signatureHeaders,
  };

  // Send with NO transaction open. Determine the attempt outcome from the HTTP
  // status, or from the transport error if safeFetch threw.
  let outcome: AttemptOutcome;
  let statusCode: number | undefined;
  let latencyMs: number | undefined;
  let responseSnippet: string | undefined;
  let errorMessage: string | undefined;
  let connection: ConnectionProblem | undefined;

  const sentAt = now();
  try {
    const response = await transport(url, {
      method: "POST",
      headers,
      body,
      maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
      timeoutMs,
    });
    latencyMs = now().getTime() - sentAt.getTime();
    statusCode = response.status;
    outcome = classifyResponse(response.status);
    try {
      // A receiver can echo the request back; the address and the stored
      // header values come out before the reply is recorded, and before it is
      // cut to its snippet, so no value is left half in it.
      const text = withoutHeaderValues(
        withoutWebhookUrl(await response.text(), url),
        webhook.headers
      );
      responseSnippet = text.slice(0, RESPONSE_SNIPPET_LIMIT);
    } catch {
      // The status is what decides the outcome; a body we cannot read is not
      // fatal and is simply not recorded.
    }
    if (outcome !== "delivered") {
      errorMessage = `http ${response.status}`;
    }
  } catch (err) {
    latencyMs = now().getTime() - sentAt.getTime();
    const classified = classifyTransportError(err);
    outcome = classified.outcome;
    // A transport's message can quote the address it was given, and the
    // headers with it.
    errorMessage = withoutHeaderValues(
      withoutWebhookUrl(classified.message, url),
      webhook.headers
    );
    connection = classified.connection;
  }

  const decision = decideDelivery({
    outcome,
    attemptCount,
    reason: errorMessage,
  });
  const attempts = appendAttempt(row.attempts, {
    at: sentAt.toISOString(),
    outcome,
    statusCode,
    latencyMs,
    error: errorMessage,
  });
  const common = {
    attempt_count: attemptCount,
    last_status_code: statusCode ?? null,
    last_latency_ms: latencyMs ?? null,
    last_error: errorMessage ?? null,
    last_response_snippet: responseSnippet ?? null,
    attempts,
  };

  if (decision.status === "delivered") {
    return finalizeDelivered(deps, row, now(), common);
  }
  if (decision.status === "retrying") {
    return finalized(
      await finalizeDelivery(deps, row, now(), {
        ...common,
        status: "retrying",
        next_attempt_at: new Date(now().getTime() + decision.delayMs),
      }),
      "retried"
    );
  }
  return finalizeFailedForGood(
    deps,
    row,
    now(),
    { ...common, next_attempt_at: null, last_error: decision.reason },
    { urlPrefix, ...finalProblem(outcome, statusCode) },
    // The switch-off's reason names the last answer, or the transport's
    // error when there was none.
    { ...finalProblem(outcome, statusCode), status: statusCode, connection }
  );
}

/**
 * What the site's environment does with a claimed delivery before anything
 * is sent: `null` to send it; else the counter it went to, its row written.
 *
 * - Not sent: final, with no attempt made or due; the attempt log and count
 *   stay as they were, and nothing counts against the endpoint.
 * - The staging switch could not be read: due again later, its attempts as
 *   they were, since no request was made. Retried that way until the switch
 *   can be read, so a database that is briefly unreachable never ends a
 *   delivery it might have sent.
 */
async function keptByEnvironment(
  deps: DeliverDeps,
  row: DeliveryRow,
  rule: WebhookRule | undefined
): Promise<OutcomeBucket | null> {
  const now = deps.now ?? (() => new Date());
  let notSent: string | null;
  try {
    notSent = await notSentFor(deps.db, rule, row.webhookId);
  } catch (err) {
    deps.logger?.warn(
      `webhook delivery ${row.id} could not read its webhook's staging switch; trying again later`,
      { error: errorForLog(err) }
    );
    const at = now();
    return finalized(
      await finalizeDelivery(deps, row, at, {
        next_attempt_at: new Date(
          at.getTime() + nextAttemptDelayMs(Math.max(1, row.attemptCount))
        ),
      }),
      "retried"
    );
  }
  if (notSent === null) return null;
  return finalized(
    await finalizeDelivery(deps, row, now(), {
      status: NOT_SENT_STATUS,
      next_attempt_at: null,
      last_error: notSent,
    }),
    "notSent"
  );
}

/**
 * Why the site's environment keeps this endpoint's delivery, or its test
 * send, from being sent, or null when it is sent: no rule sends as
 * addressed. The staging switch is read fresh, and only where the rule has
 * one. The one check every way a webhook leaves the site asks.
 *
 * @experimental
 */
export async function notSentFor(
  db: Pick<DeliverDatabase, "select">,
  rule: WebhookRule | undefined,
  webhookId: string
): Promise<string | null> {
  if (rule === undefined || rule.route === "normal") return null;
  const switchedOn =
    rule.route === "one-by-one" ? await stagingSwitchOf(db, webhookId) : false;
  return notSentReason(rule, switchedOn);
}

/**
 * Whether a person switched this endpoint on for this staging site. Off
 * where the column is not there yet, on a database `nextly migrate` has not
 * reached: a staging site sends no webhook until it has. Any other failure
 * reaches the caller, which tries the delivery again later, its attempts as
 * they were, rather than send it.
 */
async function stagingSwitchOf(
  db: Pick<DeliverDatabase, "select">,
  webhookId: string
): Promise<boolean> {
  try {
    const [row] = await db.select<{ sendFromStaging: unknown }>(
      "nextly_webhooks",
      {
        columns: ["sendFromStaging"],
        where: { and: [{ column: "id", op: "=", value: webhookId }] },
        limit: 1,
      }
    );
    return switchedOnAsStored(row?.sendFromStaging);
  } catch (err) {
    if (isMissingNamedColumnError(err, STAGING_SWITCH_COLUMN)) return false;
    throw err;
  }
}

/**
 * The running site's webhook rule, from the environment service's one
 * answer, as the site's own drain is given it.
 *
 * @experimental
 */
export const siteWebhookRule: WebhookRuleSource = Object.freeze({
  async now(): Promise<WebhookRule> {
    // Loaded on the first ask, as every reader of the environment service
    // loads it, so a module that imports this one does not load the start.
    const { currentSiteEnvironment } = await import("../environments/current");
    return webhookRuleOf(await currentSiteEnvironment());
  },
});

/**
 * Record a delivery that failed for good on its webhook's account, adding it
 * to the webhook's failure run in the same transaction, and once that landed,
 * raise its alert. A write the fence refused is not reported: the row is
 * another runner's now, and it reports what it records.
 *
 * When this failure switched the webhook off, no alert is raised for it, and
 * the webhook's open failure alerts are closed, as when a person turns a
 * webhook off: the alert counts a webhook that is off as fixed. The one email
 * about the switch-off was queued in the same transaction instead.
 */
async function finalizeFailedForGood(
  deps: DeliverDeps,
  row: DeliveryRow,
  at: Date,
  update: Record<string, unknown>,
  failure: Pick<FailedDelivery, "urlPrefix" | "problem" | "status">,
  reason: FinalFailure
): Promise<OutcomeBucket> {
  // Asked before the transaction opens, on the pool: a failure here may
  // switch the webhook off, which fixes its open "delivery failed" alerts in
  // that transaction, and inside it the notices table is only taken as
  // present once a probe found it. Without this, the first switch-off after
  // a restart would leave them to the fixing done after the commit.
  await webhookDisabledAlerts().ready();
  const outcome = await finalizeDeliveryWith(
    deps,
    row,
    at,
    { ...update, status: "failed" },
    tx => recordFailureForGood(tx, row.webhookId, at, reason),
    true
  );
  if (!outcome.landed) return "abandoned";
  if (outcome.result !== null) {
    await alertsOf(deps).fixed(row.webhookId);
  } else {
    await alertsOf(deps).failed({
      id: row.id,
      webhookId: row.webhookId,
      ...failure,
      failedAt: at,
    });
  }
  return "failed";
}

/**
 * Record a delivery that arrived and, once that write landed, fix its
 * webhook's earlier failures: the webhook works again.
 */
async function finalizeDelivered(
  deps: DeliverDeps,
  row: DeliveryRow,
  at: Date,
  update: Record<string, unknown>
): Promise<OutcomeBucket> {
  // Most deliveries arrive at a webhook with no failure run, and leave its
  // row alone; only one with a run to end takes the webhook's lock.
  const [webhook] = await deps.db.select<{ failureCount: unknown }>(
    "nextly_webhooks",
    {
      columns: ["failureCount"],
      where: { and: [{ column: "id", op: "=", value: row.webhookId }] },
      limit: 1,
    }
  );
  const hasRun =
    webhook?.failureCount !== null && webhook?.failureCount !== undefined;
  const { landed } = await finalizeDeliveryWith(
    deps,
    row,
    at,
    { ...update, status: "delivered", next_attempt_at: null },
    // A delivery that arrived ends the webhook's failure run, with it; with
    // no run there is nothing to end, and the webhook's row is not touched.
    tx => (hasRun ? endFailureRun(tx, row.webhookId) : Promise.resolve()),
    hasRun
  );
  // Only failures recorded by this delivery's time are fixed: one another
  // delivery recorded after it is a failure the webhook still has.
  if (landed) await alertsOf(deps).fixed(row.webhookId, at);
  return finalized(landed, "delivered");
}

/**
 * Why an attempt that failed for good did, as the alert says it: the address
 * answered with a status that is never retried, or transport refused the
 * address before sending; any other failure for good ran out of retries.
 */
function finalProblem(
  outcome: AttemptOutcome,
  statusCode: number | undefined
): { problem: DeliveryProblem; status?: number } {
  if (outcome !== "failed") return { problem: "exhausted" };
  return statusCode === undefined
    ? { problem: "blocked-address" }
    : { problem: "rejected", status: statusCode };
}

/** The failure alert this drain tells: the one it was given, or the installed one. */
function alertsOf(deps: DeliverDeps): DeliveryFailureAlerts {
  return deps.failureAlerts ?? deliveryFailureAlerts(deps.logger);
}

/**
 * Recover a claimed delivery whose attempt threw unexpectedly. Records the throw
 * as a transient failure so `attempt_count` advances (and the row eventually
 * exhausts to `failed` rather than poison-looping) and releases the lease. A
 * failure to even write this recovery is swallowed and logged: the lease will
 * expire and the row is retried, which is strictly better than letting the throw
 * escape and abort the whole drain.
 */
async function recoverUnexpectedFailure(
  deps: DeliverDeps,
  row: DeliveryRow,
  attemptCount: number,
  message: string
): Promise<OutcomeBucket> {
  const now = deps.now ?? (() => new Date());
  const at = now();
  const decision = decideDelivery({
    outcome: "retry",
    attemptCount,
    reason: message,
  });
  const update =
    decision.status === "retrying"
      ? {
          status: "retrying",
          attempt_count: attemptCount,
          next_attempt_at: new Date(at.getTime() + decision.delayMs),
          last_error: message,
          attempts: appendAttempt(row.attempts, {
            at: at.toISOString(),
            outcome: "retry",
            error: message,
          }),
        }
      : {
          status: "failed",
          attempt_count: attemptCount,
          next_attempt_at: null,
          last_error: decision.status === "failed" ? decision.reason : message,
          attempts: appendAttempt(row.attempts, {
            at: at.toISOString(),
            outcome: "failed",
            error: message,
          }),
        };
  let landed = false;
  try {
    landed = await finalizeDelivery(deps, row, at, update);
  } catch (err) {
    deps.logger?.warn(
      `webhook delivery ${row.id} could not be finalized after an unexpected error; lease will expire and it will be retried`,
      err
    );
  }
  // A dropped or failed write is not a committed outcome: count it as abandoned
  // so the recovery is never reported as a retry/failure that never landed.
  if (!landed) return "abandoned";
  if (decision.status === "retrying") return "retried";
  await alertExhausted(deps, row, at);
  return "failed";
}

/**
 * Raise the alert for a delivery whose unexpected failures used every retry.
 * Its webhook's address is read here, since the attempt that threw may not
 * have reached it; a webhook deleted since, or turned off, is not alerted,
 * as delivery does not alert for one. A failed read is logged and dropped.
 */
async function alertExhausted(
  deps: DeliverDeps,
  row: DeliveryRow,
  failedAt: Date
): Promise<void> {
  type Webhook = Pick<WebhookRow, "url" | "urlPrefix" | "enabled"> & {
    deletedAt: unknown;
  };
  let webhook: Webhook | undefined;
  try {
    webhook = (
      await deps.db.select<Webhook>("nextly_webhooks", {
        // The address is read only for a row written before sealing, whose
        // prefix is worked out from it.
        columns: ["url", "urlPrefix", "enabled", "deletedAt"],
        where: { and: [{ column: "id", op: "=", value: row.webhookId }] },
        limit: 1,
      })
    )[0];
  } catch (err) {
    // Through the log redaction every alert path uses: a driver's error can
    // carry its connection address, credentials included.
    deps.logger?.warn(
      `webhook delivery ${row.id} failed for good; its alert could not read the webhook`,
      { webhookId: row.webhookId, error: errorForLog(err) }
    );
    return;
  }
  // A webhook turned off or deleted is not failing on its own account; the
  // same answer the alert's own check gives.
  if (webhook === undefined || !stillDelivering(webhook)) return;
  await alertsOf(deps).failed({
    id: row.id,
    webhookId: row.webhookId,
    urlPrefix: storedUrlPrefix(webhook),
    problem: "exhausted",
    failedAt,
  });
}

/**
 * Hold every delivery still waiting to be sent (`pending` or `retrying`, due
 * or not): kept unsent, with "held" as its reason, no attempt due and no
 * lease, as a held site on a copy of a database does. Its attempts so far and
 * their log are kept. Nothing sends a held delivery until a person chooses
 * what happens to it.
 *
 * A lease is cleared with it: on a copy, a lease was taken by a process of the
 * site the database was copied from, and no process of a held site claims one.
 *
 * @returns Once the write is in.
 */
export async function holdWaitingDeliveries(
  db: Pick<DeliverDatabase, "update">,
  at: Date
): Promise<void> {
  await db.update(
    "nextly_webhook_deliveries",
    {
      status: HELD_STATE,
      last_error: HELD_REASON,
      next_attempt_at: null,
      locked_by: null,
      locked_until: null,
      updated_at: at,
    },
    {
      and: [{ column: "status", op: "IN", value: ["pending", "retrying"] }],
    }
  );
}

/**
 * Claim a batch of due deliveries and attempt each one. Returns per-outcome
 * counts. Bounded work per call (one batch); the caller loops until a pass
 * attempts nothing.
 */
export async function deliverDueDeliveries(
  deps: DeliverDeps
): Promise<DeliverResult> {
  const batchSize = deps.batchSize ?? DEFAULT_DELIVER_BATCH;
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
  const now = deps.now ?? (() => new Date());
  const runnerId = deps.runnerId ?? crypto.randomUUID();

  const result: Required<DeliverResult> = {
    attempted: 0,
    delivered: 0,
    retried: 0,
    failed: 0,
    abandoned: 0,
    notSent: 0,
  };

  const claimTime = now();
  // Candidate due rows: pending/retrying, past their next-attempt time, and not
  // currently leased. WHERE/orderBy columns are Drizzle JS property names
  // (camelCase); the adapter resolves them via getColumns.
  const candidates = await deps.db.select<{ id: string }>(
    "nextly_webhook_deliveries",
    {
      where: {
        and: [
          { column: "status", op: "IN", value: ["pending", "retrying"] },
          { column: "nextAttemptAt", op: "<=", value: claimTime },
          {
            or: [
              { column: "lockedUntil", op: "IS NULL", value: null },
              { column: "lockedUntil", op: "<=", value: claimTime },
            ],
          },
        ],
      },
      orderBy: [{ column: "nextAttemptAt", direction: "asc" }],
      limit: batchSize,
    }
  );
  // Asked once, before the first claim and only when there is one: the
  // answer is the site's for as long as it runs. A failure to decide
  // throws here, with nothing claimed, so nothing is sent.
  const rule = candidates.length > 0 ? await deps.rule?.now() : undefined;

  for (const candidate of candidates) {
    // Stop before claiming the next row once the wall-clock budget is spent, so
    // a hung/slow receiver can extend this pass by at most one in-flight request
    // rather than the whole batch. No row is left claimed-but-unattempted: the
    // claim and attempt happen together below.
    if (deps.deadline && now() >= deps.deadline) break;
    const claimedAt = now();
    const row = await claimDelivery(
      deps,
      candidate.id,
      runnerId,
      claimedAt,
      leaseMs
    );
    if (!row) continue; // lost the claim race, no longer due, or gone.
    result.attempted += 1;
    const attemptCount = row.attemptCount + 1;

    // Per-candidate boundary: a row that throws unexpectedly (a DB hiccup,
    // malformed stored headers) is recorded as a transient failure and its lease
    // released, so one bad row can neither abort the batch nor poison-loop by
    // never advancing its attempt count toward the max-attempts cutoff.
    let bucket: OutcomeBucket;
    try {
      bucket = await attemptDelivery(deps, row, attemptCount, claimedAt, rule);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.logger?.warn(
        `webhook delivery ${row.id} threw unexpectedly; recording as a transient failure`,
        err
      );
      bucket = await recoverUnexpectedFailure(deps, row, attemptCount, message);
    }
    result[bucket] += 1;
  }

  return result;
}
