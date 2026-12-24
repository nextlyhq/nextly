/**
 * A barrier for concurrency tests: wait until the database shows another session blocked on a
 * lock.
 *
 * @module plugins/lock-wait
 */
import { NextlyError } from "../errors/nextly-error";

import type { TestNextly } from "./test-nextly";

/** How long the barrier waits for a session to block before it fails, by default. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The query that counts the sessions in this test's database waiting on a lock, per dialect.
 *
 * MySQL's `performance_schema.data_lock_waits` lists every waiting session, joined to its
 * thread for the waiter's database; `information_schema.innodb_trx` does not list them all, so a
 * barrier reading it waits for a block it has already missed.
 */
const LOCK_WAITERS = {
  postgresql:
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  mysql:
    "SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads t ON t.thread_id = w.REQUESTING_THREAD_ID WHERE t.processlist_db = DATABASE()",
} as const;

/**
 * Resolves once another session in this test's database is waiting on a lock: the point at
 * which the work a test races is known to be blocked, rather than assumed to be after a delay. A
 * delay passes vacuously when the blocked side is merely slow to start; this fails instead, by
 * timing out, when nothing ever waits, which is what a missing lock looks like.
 *
 * Release the transaction you hold in a `finally`: a barrier that fails would otherwise leave it
 * open, and the teardown waiting on it would hang and hide the failure. To assert on the barrier
 * after releasing, turn it into a value first:
 * `const waited = await untilSomeoneWaitsOnALock(t).then(() => true, () => false);`.
 *
 * PostgreSQL and MySQL only: SQLite has one writer at a time and no view of a writer waiting, so
 * there it refuses rather than wait for something it cannot see.
 *
 * @experimental
 */
export async function untilSomeoneWaitsOnALock(
  testNextly: Pick<TestNextly, "adapter">,
  options: { timeoutMs?: number } = {}
): Promise<void> {
  const { dialect } = testNextly.adapter.getCapabilities();
  if (dialect !== "postgresql" && dialect !== "mysql") {
    // The guidance is the whole value of this error to the test's author, so it is the public
    // message, as the harness's own refusals are.
    throw NextlyError.invalidInput({
      message: `untilSomeoneWaitsOnALock reads a database's view of sessions waiting on a lock, which ${dialect} does not have; run the test on PostgreSQL or MySQL.`,
    });
  }
  const sql = LOCK_WAITERS[dialect];
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  while (Date.now() < deadline) {
    const rows = await testNextly.adapter.executeQuery<{
      n: number | string;
    }>(sql);
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw NextlyError.invalidInput({
    message: `untilSomeoneWaitsOnALock: no session in this test's database started waiting on a lock within ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms, so the race the test sets up never blocked.`,
  });
}
