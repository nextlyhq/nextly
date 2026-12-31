/**
 * The retention windows a site last started with, and the security row a
 * start writes when they changed.
 *
 * Retention is the one way rows leave the two logs, and the windows are set
 * only in configuration. A shorter window is therefore the one change that
 * deletes recorded history, and it arrives as a deploy rather than as anything
 * a person does in the admin. So each start compares the windows it runs with
 * against the ones recorded in `nextly_meta`, and a start whose windows differ
 * writes one `audit-retention-changed` row naming the windows before and
 * after, as the System.
 *
 * A first start that records windows at all writes a row only when they are
 * not the defaults: an existing site on the defaults has nothing to report,
 * and one already running a custom window has its window recorded once, with
 * no `…Before` facts, since nothing says what it ran with earlier.
 *
 * @module domains/audit/retention-window-check
 */
import { NextlyError } from "../../errors/nextly-error";
import { runAdapterTransaction } from "../../shared/lib/run-adapter-transaction";
import type { MetaService } from "../meta/services/meta-service";

import type { AuditLogWriter } from "./audit-log-writer";
import {
  agentReadsMaxAgeMs,
  resolveAuditRetentionConfig,
  type ResolvedAuditRetentionConfig,
} from "./retention-config";

/** The `nextly_meta` key holding the windows the site last started with. */
export const RETENTION_WINDOWS_META_KEY = "audit.retention.windows";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One window as recorded: a number of days, or `"forever"` for a window that
 * keeps every row. Whole for every window set in days, and a fraction of a
 * day for one that is not, so two different windows never read the same.
 */
type RecordedWindow = number | "forever";

/** The three windows, as recorded and as a row's facts give them. */
interface RetentionWindows {
  /** The activity log (`activity_log`). */
  activity: RecordedWindow;
  /** Sign-ins and security (`audit_log`). */
  auth: RecordedWindow;
  /** Agents' read rows, whose own window is built in (`agentReadsMaxAgeMs`). */
  agentReads: RecordedWindow;
}

function recordedWindow(maxAgeMs: number | false): RecordedWindow {
  return maxAgeMs === false ? "forever" : maxAgeMs / DAY_MS;
}

/** The windows a resolved policy runs with. */
function retentionWindowsOf(
  policy: ResolvedAuditRetentionConfig
): RetentionWindows {
  return {
    activity: recordedWindow(policy.activityMaxAgeMs),
    auth: recordedWindow(policy.authMaxAgeMs),
    agentReads: recordedWindow(agentReadsMaxAgeMs(policy)),
  };
}

function isRecordedWindow(value: unknown): value is RecordedWindow {
  return (
    value === "forever" ||
    (typeof value === "number" && Number.isFinite(value) && value > 0)
  );
}

/**
 * A stored value read back as windows, or `undefined` for none: no row, the
 * placeholder a first start makes, or a value nothing here wrote, which is
 * treated as never recorded rather than trusted.
 */
function readRecordedWindows(value: unknown): RetentionWindows | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { activity, auth, agentReads } = value as Record<string, unknown>;
  return isRecordedWindow(activity) &&
    isRecordedWindow(auth) &&
    isRecordedWindow(agentReads)
    ? { activity, auth, agentReads }
    : undefined;
}

function sameWindows(a: RetentionWindows, b: RetentionWindows): boolean {
  return (
    a.activity === b.activity &&
    a.auth === b.auth &&
    a.agentReads === b.agentReads
  );
}

/** What a start found, for the caller's log and for tests. */
export type RetentionWindowOutcome =
  /** The windows are the ones recorded: nothing written. */
  | "unchanged"
  /** No windows were recorded and these are the defaults: recorded, no row. */
  | "first-recorded"
  /** The windows were recorded and a row written. */
  | "recorded"
  /**
   * Another start recorded these same windows first, and wrote any row there
   * was.
   */
  | "taken";

/** What {@link recordRetentionWindowChange} reads and writes through. */
export interface RetentionWindowCheckDeps {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** Runs `work` in one transaction, handing it the transaction's executor. */
  transaction: <T>(work: (executor: unknown) => Promise<T>) => Promise<T>;
  audit: AuditLogWriter;
}

/** The adapter surface {@link checkTransaction} opens a transaction through. */
interface CheckAdapter {
  readonly dialect: string;
  getDrizzle(): unknown;
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * The transaction the check runs in, opened as a service opens one
 * (`BaseService.withTransaction`): on SQLite the adapter's, handing the work
 * the adapter's Drizzle handle on its one connection; elsewhere the pooled
 * Drizzle handle's, which joins a transaction already open in the flow.
 *
 * Not the adapter's transaction context's own Drizzle handle. The security
 * writer joins the transaction it is handed through that handle's
 * `transaction`, and on Drizzle's own handle that sends a second BEGIN down
 * the connection and COMMITs the check's transaction before the record moves.
 */
export function checkTransaction(
  adapter: CheckAdapter
): RetentionWindowCheckDeps["transaction"] {
  if (adapter.dialect === "sqlite") {
    return work =>
      runAdapterTransaction(
        run => adapter.transaction(() => run()),
        () => work(adapter.getDrizzle())
      );
  }
  const db = adapter.getDrizzle() as {
    transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T>;
  };
  return work => db.transaction(work);
}

/** How many times a start compares again after another start moved the record. */
const ATTEMPTS = 3;

/**
 * Compare the windows `policy` runs with against the ones recorded, record
 * them, and write an `audit-retention-changed` row when they differ.
 *
 * One transaction holds the record and the row, so a start that dies between
 * them, or whose row cannot be stored, leaves neither and the next start
 * tries again. A start with no record makes an empty one first, so even the
 * first start of several has a value to compare against.
 *
 * Several instances starting at once: the record moves by compare-and-set
 * from the exact value each read, so one moves it and writes the row. Each
 * other start reads again, in a transaction of its own. If what it finds is
 * its own windows, it is done (`"taken"`). If it finds others, as an overlap
 * of two deploys with different configurations leaves, its own windows are
 * still unrecorded, and it compares again from what it found, so its change
 * is recorded too, its row naming the windows it found as the ones before.
 * Both changes are then in the log, in the order they took the record.
 *
 * After {@link ATTEMPTS} attempts that each lost the record to another start,
 * this throws rather than return: the windows this start prunes with are
 * then described by no record and no row, and the caller logs it as an
 * error naming both.
 */
export async function recordRetentionWindowChange(
  deps: RetentionWindowCheckDeps,
  policy: ResolvedAuditRetentionConfig
): Promise<RetentionWindowOutcome> {
  const after = retentionWindowsOf(policy);
  let found: unknown = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = await deps.transaction(executor =>
      attemptRecord(deps, executor, after)
    );
    if (result.outcome !== "lost") {
      // Found already recorded on a later attempt: another start recorded
      // these windows while this one was comparing.
      return result.outcome === "unchanged" && attempt > 1
        ? "taken"
        : result.outcome;
    }
    found = result.stored;
  }
  throw NextlyError.internal({
    logContext: {
      reason: "retention-windows-not-recorded",
      attempts: ATTEMPTS,
      windows: after,
      lastRecorded: readRecordedWindows(found) ?? null,
    },
  });
}

/**
 * One attempt, in the transaction `executor` belongs to: what it found, or
 * `"lost"` with the value it read when another start moved the record first.
 */
async function attemptRecord(
  deps: RetentionWindowCheckDeps,
  executor: unknown,
  after: RetentionWindows
): Promise<
  | { outcome: Exclude<RetentionWindowOutcome, "taken"> }
  | { outcome: "lost"; stored: unknown }
> {
  let entry = await deps.meta.getEntry(RETENTION_WINDOWS_META_KEY, executor);
  if (!entry.present) {
    await deps.meta.insertIfAbsent(RETENTION_WINDOWS_META_KEY, null, executor);
    entry = await deps.meta.getEntry(RETENTION_WINDOWS_META_KEY, executor);
  }
  const stored = entry.present ? entry.value : null;
  const before = readRecordedWindows(stored);
  if (before && sameWindows(before, after)) return { outcome: "unchanged" };

  const moved = await deps.meta.compareAndSet(
    RETENTION_WINDOWS_META_KEY,
    stored,
    after,
    executor
  );
  if (!moved) return { outcome: "lost", stored };

  const defaults = retentionWindowsOf(resolveAuditRetentionConfig());
  if (!before && sameWindows(after, defaults)) {
    return { outcome: "first-recorded" };
  }

  await deps.audit.write(
    {
      kind: "audit-retention-changed",
      actorKind: "system",
      metadata: {
        ...(before
          ? {
              activityBefore: before.activity,
              authBefore: before.auth,
              agentReadsBefore: before.agentReads,
            }
          : {}),
        activityAfter: after.activity,
        authAfter: after.auth,
        agentReadsAfter: after.agentReads,
      },
    },
    // Strict: a row that cannot be stored fails the check, and the record
    // moved above rolls back with it, so the next start compares again and
    // writes the row then, rather than finding the windows "unchanged".
    { tx: executor, strict: true }
  );
  return { outcome: "recorded" };
}
