/**
 * What erasing a person or an address does to queued email: every queued
 * email that names them, or goes to the address and names nobody, is
 * cancelled and cleared, in the erasure's own transaction.
 *
 * - **Cancelled** when it is waiting, held or has failed: no attempt follows.
 * - **Cleared** whatever its state: the message, and the digests of the
 *   addresses it goes to. One whose attempt is already with the provider
 *   keeps its state; that attempt finishes with the message it already has,
 *   and its delivery records are written erased, as every record naming a
 *   deleted person is.
 * - A person's queued emails name them by their digest from then on, as
 *   their delivery records do.
 *
 * Read by digest only, so an address is never stored to find them: the
 * delivery records' keyed digest of each recipient, under every secret the
 * install still knows (`recipientDigests`).
 *
 * @module domains/email/queued-erasure
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { Column, SQL, Table } from "drizzle-orm";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import {
  loadedDialect,
  loadedDialectHolding,
} from "../../database/dialect-tables";
import { NextlyError } from "../../errors";
import {
  type RowLockStrength,
  rowLockStrength,
} from "../../shared/lib/row-lock";

import { recipientDigests } from "./delivery-record";

/** The queue's two tables, as one dialect defines them, and that dialect. */
export interface EmailQueueTables {
  dialect: SupportedDialect;
  queue: Table & {
    id: Column;
    scope: Column;
    state: Column;
    jobId: Column;
    message: Column;
    principalKind: Column;
    principalId: Column;
    settledAt: Column;
    updatedAt: Column;
  };
  recipients: Table & {
    queuedId: Column;
    recipientHash: Column;
    recipientKind: Column;
  };
}

/** The Drizzle surface an erasure of queued email needs. */
export interface QueuedErasureDb {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): MaybeLockableRead<unknown[]>;
      };
      /** Every Drizzle handle has it; optional so a narrower one can be passed. */
      innerJoin?(
        table: unknown,
        on: unknown
      ): {
        where(condition: unknown): {
          limit(count: number): MaybeLockableRead<unknown[]>;
        };
      };
    };
  };
  update(table: unknown): {
    set(data: unknown): { where(condition: unknown): Promise<unknown> };
  };
  delete(table: unknown): { where(condition: unknown): Promise<unknown> };
}

/**
 * `query` under the lock a deletion takes: an erasure reads the queued emails
 * it cancels as they are committed, not as an older snapshot had them. On
 * MySQL a plain read inside a transaction answers from the snapshot its first
 * read took, which can predate a queued email the deletion's lock just waited
 * for. SQLite's writer holds the database, and takes none.
 */
function locked<R>(
  tables: EmailQueueTables,
  query: MaybeLockableRead<R>
): PromiseLike<R> {
  const strength = rowLockStrength({ dialect: tables.dialect }, "exclusive");
  if (strength === null) return query;
  if (!query.for) {
    // A handle that cannot lock would read the snapshot this guards against.
    throw NextlyError.internal({
      logContext: { reason: "queued-email erasure needs a locking read" },
    });
  }
  return query.for(strength);
}

/**
 * The rows naming `person`, by the exact bytes of their kind and id. MySQL
 * compares a `varchar` under its default collation without regard to case,
 * so `Alice` would match `alice`, another person to the plugin that named
 * them and to their deleted-person digest. The plain comparison stays, so
 * the principal index still narrows the rows the exact one is checked on.
 */
export function namingPerson(
  columns: { principalKind: Column; principalId: Column },
  dialect: SupportedDialect | undefined,
  person: { kind: string; id: string }
): SQL | undefined {
  const { principalKind, principalId } = columns;
  return and(
    eq(principalKind, person.kind),
    eq(principalId, person.id),
    dialect === "mysql"
      ? sql`CAST(${principalKind} AS BINARY) = CAST(${person.kind} AS BINARY) AND CAST(${principalId} AS BINARY) = CAST(${person.id} AS BINARY)`
      : undefined
  );
}

/** A read that can take a row lock where the dialect has one (not SQLite's). */
type MaybeLockableRead<R> = PromiseLike<R> & {
  for?(strength: RowLockStrength): Promise<R>;
};

/** Queued emails read per statement, inside SQLite's bind-parameter limit. */
const BATCH = 500;

/**
 * The queue's tables beside a dialect's delivery table, for an erasure
 * handed only the latter. Undefined for a table that is neither.
 */
export function queueTablesBeside(
  deliveries: unknown
): EmailQueueTables | undefined {
  // The loaded dialect that holds this delivery table, so only that
  // dialect's files are imported; `createAdapter` loads them.
  const loaded = loadedDialectHolding(deliveries);
  if (!loaded || loaded.tables.emailDeliveries !== deliveries) return undefined;
  return {
    dialect: loaded.dialect,
    queue: loaded.tables.emailQueue,
    recipients: loaded.tables.emailQueueRecipients,
  };
}

/**
 * Cancel and clear the queued emails among `ids`, as the module describes,
 * and set `values` on every one of them.
 */
async function cancelAndClear(
  db: QueuedErasureDb,
  tables: EmailQueueTables,
  ids: string[],
  values: Record<string, unknown>
): Promise<void> {
  const { queue, recipients } = tables;
  const now = Date.now();
  const these = inArray(queue.id, ids);
  await db
    .update(queue)
    .set({ state: "cancelled", settledAt: now })
    // A held email is cancelled as a waiting one is: it was never sent.
    .where(and(these, inArray(queue.state, ["waiting", "held", "failed"])));
  await db
    .update(queue)
    .set({ ...values, message: null, updatedAt: now })
    .where(these);
  await db.delete(recipients).where(inArray(recipients.queuedId, ids));
  await retireJobsOf(db, tables, ids, now);
}

/**
 * Retire the pending job of each email among `ids` that is now cancelled,
 * so a jobs trigger never runs it and nothing counts it as overdue: an
 * email cancelled while waiting has no attempt to come. A job already
 * running is left as it is, as its attempt is with the provider and ends
 * as a cancel during an attempt does.
 */
async function retireJobsOf(
  db: QueuedErasureDb,
  tables: EmailQueueTables,
  ids: string[],
  now: number
): Promise<void> {
  const { queue } = tables;
  const rows = (await db
    .select({ jobId: queue.jobId })
    .from(queue)
    .where(
      and(
        inArray(queue.id, ids),
        eq(queue.state, "cancelled"),
        isNotNull(queue.jobId)
      )
    )
    .limit(ids.length)) as Array<{ jobId: string }>;
  if (rows.length === 0) return;
  const jobs = loadedDialect(tables.dialect).tables.nextlyJobs;
  await db
    .update(jobs)
    .set({
      // Finished as the runner finishes a job with nothing left to do.
      state: "done",
      nextAttemptAt: null,
      lastError: "The queued email was cancelled.",
      lockedBy: null,
      lockedUntil: null,
      dedupeKey: null,
      updatedAt: new Date(now),
    })
    .where(
      and(
        inArray(
          jobs.id,
          rows.map(row => row.jobId)
        ),
        eq(jobs.state, "pending")
      )
    );
}

/**
 * The rows `scope` queued, by the exact bytes of the scope. MySQL compares a
 * column under its collation, which may ignore case and accents, so
 * `plugin:cafe` would match `plugin:café`, another plugin's; the plain
 * comparison stays so an index can still narrow the rows.
 */
function ownedBy(
  queue: EmailQueueTables["queue"],
  tables: EmailQueueTables,
  scope: string
): SQL | undefined {
  return and(
    eq(queue.scope, scope),
    tables.dialect === "mysql"
      ? sql`CAST(${queue.scope} AS BINARY) = CAST(${scope} AS BINARY)`
      : undefined
  );
}

/**
 * A queued email a cancel reached, as it stood just before: which caller
 * queued it, its state, and the job that makes its attempts.
 */
export interface ReachedQueuedEmail {
  id: string;
  scope: string;
  state: string;
  jobId: string | null;
}

/**
 * Cancel and clear the queued emails among `ids` that `scope` queued (a
 * plugin's own, `plugin:<name>`), or that anyone did when `scope` is
 * undefined: an id another caller queued, or none at all, is passed over.
 * Read under the lock a deletion takes, so one being claimed for an attempt
 * is read as it stands. Answers each email reached, as it stood before.
 */
export async function cancelQueuedEmailsAmong(
  db: QueuedErasureDb,
  tables: EmailQueueTables,
  scope: string | undefined,
  ids: readonly string[]
): Promise<ReachedQueuedEmail[]> {
  const { queue } = tables;
  const reached: ReachedQueuedEmail[] = [];
  for (let start = 0; start < ids.length; start += BATCH) {
    const batch = ids.slice(start, start + BATCH);
    const rows = (await locked(
      tables,
      db
        .select({
          id: queue.id,
          scope: queue.scope,
          state: queue.state,
          jobId: queue.jobId,
        })
        .from(queue)
        .where(
          and(
            inArray(queue.id, batch),
            scope === undefined ? undefined : ownedBy(queue, tables, scope)
          )
        )
        .limit(BATCH)
    )) as ReachedQueuedEmail[];
    if (rows.length > 0) {
      await cancelAndClear(
        db,
        tables,
        rows.map(row => row.id),
        {}
      );
      reached.push(...rows);
    }
  }
  return reached;
}

/**
 * Cancel and clear every queued email naming `person`, and name them on it
 * by `digest`. Runs in the person's deletion, under the deleted-people lock.
 */
export async function cancelQueuedEmailsOf(
  db: QueuedErasureDb,
  tables: EmailQueueTables,
  person: { kind: string; id: string },
  digest: string
): Promise<void> {
  const { queue } = tables;
  const naming = namingPerson(queue, tables.dialect, person);
  // Each batch renames what it read, so the next reads the rest.
  for (;;) {
    const rows = (await locked(
      tables,
      db.select({ id: queue.id }).from(queue).where(naming).limit(BATCH)
    )) as Array<{ id: string }>;
    if (rows.length === 0) return;
    await cancelAndClear(
      db,
      tables,
      rows.map(row => row.id),
      { principalId: digest }
    );
  }
}

/**
 * Cancel and clear every queued email to `address`, unless it is the `to`
 * of one that names a person: that address is the person's, whoever else
 * holds it, and goes with their own deletion instead. A copy (`cc`, `bcc`)
 * is someone else, so erasing it cancels the email even when it names a
 * person, as the delivery records name the person on the `to` row only.
 */
export async function cancelQueuedEmailsTo(
  db: QueuedErasureDb,
  tables: EmailQueueTables,
  address: string
): Promise<void> {
  const { queue, recipients } = tables;
  const reaches = and(
    inArray(recipients.recipientHash, recipientDigests(address)),
    or(isNull(queue.principalKind), ne(recipients.recipientKind, "to"))
  );
  // Decided in the database, a batch at a time: each removes the digests of
  // the emails it cancels, so the next reads only those left.
  for (;;) {
    const from = db.select({ queuedId: recipients.queuedId }).from(recipients);
    if (!from.innerJoin) {
      throw NextlyError.internal({
        logContext: { reason: "queued-email erasure needs a joining handle" },
      });
    }
    const rows = (await locked(
      tables,
      from
        .innerJoin(queue, eq(queue.id, recipients.queuedId))
        .where(reaches)
        .limit(BATCH)
    )) as Array<{ queuedId: string }>;
    if (rows.length === 0) return;
    await cancelAndClear(
      db,
      tables,
      [...new Set(rows.map(row => row.queuedId))],
      {}
    );
  }
}
