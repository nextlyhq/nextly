/**
 * Work on the database a development start does not wait for without end: each of its statements is
 * ended by the database itself once it has waited too long, so the connection it ran on is free
 * again for the start's next query, on a pool of one as well.
 *
 * SQLite has one connection, whose busy timeout bounds each wait: its work runs on it as it is.
 *
 * @module domains/schema/migrate/bounded-database-work
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { isDatabaseBusy, toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors/nextly-error";
import { boundMysqlLockWaits } from "../busy-table/mysql-wait-bounds";

/** How much longer than the database's own bound its answer is waited for: a lost connection's. */
const ANSWER_MARGIN_MS = 1_000;

/**
 * Runs `work` in one transaction whose waits for a lock, a row's or a whole table's, end after
 * `lockWaitMs`; with `readOnly`, no statement runs longer than that either (PostgreSQL).
 */
export function inBoundedTransaction<T>(
  adapter: DrizzleAdapter,
  lockWaitMs: number,
  work: (db: unknown) => Promise<T>,
  { readOnly = false }: { readOnly?: boolean } = {}
): Promise<T> {
  if (adapter.dialect === "sqlite") return work(adapter.getDrizzle());
  return adapter.withTransactionBounds({ lockWaitMs }, () =>
    adapter.transaction(
      async tx => {
        if (adapter.dialect !== "mysql") return work(tx.getDrizzle());
        // The adapter bounds a row's lock alone there, never a table's.
        const putBack = await boundMysqlLockWaits(
          {
            read: text => tx.execute<Record<string, unknown>>(text),
            run: async text => {
              await tx.execute(text);
            },
          },
          lockWaitMs / 1000
        );
        try {
          return await work(tx.getDrizzle());
        } finally {
          await putBack();
        }
      },
      readOnly ? { readOnly, timeoutMs: lockWaitMs } : {}
    )
  );
}

/**
 * What `read` answers, or a failure once the database has kept it waiting for `ms`, naming `what`
 * was asked. A read that failed so has let its connection go, and changes nothing.
 */
export async function readWithin<T>(
  adapter: DrizzleAdapter,
  ms: number,
  what: string,
  read: (db: unknown) => Promise<T>
): Promise<T> {
  try {
    return await answerWithin(
      ms + ANSWER_MARGIN_MS,
      inBoundedTransaction(adapter, ms, read, { readOnly: true }),
      () => notSaid(ms, what)
    );
  } catch (error) {
    throw isDatabaseBusy(error) ||
      toDbError(adapter.dialect, error).kind === "timeout"
      ? notSaid(ms, what, error)
      : error;
  }
}

/** As `readWithin`, for a read that takes its own connection and only gives up waiting for it. */
export function answeredWithin<T>(
  ms: number,
  what: string,
  answer: Promise<T>
): Promise<T> {
  return answerWithin(ms + ANSWER_MARGIN_MS, answer, () => notSaid(ms, what));
}

function notSaid(ms: number, what: string, cause?: unknown): NextlyError {
  return new NextlyError({
    code: "NEXTLY_TABLE_BUSY",
    publicMessage: `The database did not say ${what} within ${Math.round(ms / 1000)} seconds. Another session may hold one of its tables.`,
    ...(cause instanceof Error ? { cause } : {}),
  });
}

/** `answer`, or `late`'s error once `ms` have passed: for a connection that answers no more. */
async function answerWithin<T>(
  ms: number,
  answer: Promise<T>,
  late: () => Error
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(late()), ms);
  });
  try {
    return await Promise.race([answer, passed]);
  } finally {
    clearTimeout(timer);
  }
}
