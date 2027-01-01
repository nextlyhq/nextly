/**
 * The identity reads a job's run-as person is resolved with, backed by the
 * database.
 *
 * Its own module, beside the runner rather than inside it, because two
 * callers ask it: the runner, before each attempt, and a person's Retry,
 * which refuses a job whose run-as person the runner would refuse. The runner
 * imports the Direct API; this does not, so the Retry rule (which the Direct
 * API itself calls) can ask the same question without an import cycle.
 *
 * @module domains/jobs/job-run-as
 */

import { listRoleSlugsForUserStrict } from "../../services/lib/permissions";
import type { RunAsDeps, RunAsUser } from "../../shared/lib/resolve-run-as";

/**
 * The users read the identity resolver needs.
 *
 * Non-generic on purpose: the adapter's `select<T>` is assignable to this, and
 * a generic port would force every fake to be generic too, which is friction
 * with no benefit — this reads exactly one shape.
 */
export interface UsersReadDb {
  select(
    table: string,
    options?: { where?: unknown; limit?: number }
  ): Promise<Array<Record<string, unknown>>>;
}

/**
 * The executor a role or permission lookup should run on, when the handle
 * exposes one.
 *
 * `undefined` lets the lookup fall back to the global executor, which is
 * correct for the single-instance case and is what a plain adapter gives.
 */
export function executorOf(db: UsersReadDb): unknown {
  const candidate = db as { getDrizzle?: () => unknown };
  return typeof candidate.getDrizzle === "function"
    ? candidate.getDrizzle()
    : undefined;
}

/**
 * The identity reads, backed by the database.
 *
 * Uses `listRoleSlugsForUserStrict` rather than `listRoleSlugsForUser`. The
 * non-strict one CATCHES its errors and returns an empty array, which here
 * would be the worst possible failure: a job would run with no roles, every
 * role-gated collection would match nothing, and the job would report itself
 * complete having done nothing. Letting the error propagate turns that into an
 * ordinary retryable failure instead — a job that did not run, rather than one
 * that silently did nothing and claimed success.
 */
export function databaseRunAs(
  db: UsersReadDb,
  // Injected so the propagation guarantee above is TESTABLE. A guarantee whose
  // only guard is a comment is a guarantee nobody can prove still holds.
  listRoleSlugs: (id: string) => Promise<string[]> = id =>
    // Bound to the SAME handle `findUser` reads from. `listRoleSlugsForUserStrict`
    // otherwise queries through the process-global executor, so with more than
    // one Nextly instance a context could pair a user from one database with
    // roles from another — and run the handler with an authority that exists in
    // neither.
    listRoleSlugsForUserStrict(id, executorOf(db))
): RunAsDeps {
  return {
    async findUser(id: string): Promise<RunAsUser | null> {
      const rows = await db.select("users", {
        where: { and: [{ column: "id", op: "=", value: id }] },
        limit: 1,
      });
      const row = rows[0];
      if (row === undefined) return null;
      // The row is read back as an open record, so the id is narrowed rather
      // than assumed: a users table that answered without one would otherwise
      // produce a context whose id is `undefined`, and an access rule matching
      // on it would compare against nothing.
      if (typeof row.id !== "string") return null;
      // SQLite stores a boolean as 0/1, so compare by truthiness rather than
      // identity — `row.isActive === true` is false for an active SQLite user.
      // Every attribute `RunAsUser` carries, not just the two the lease needs.
      // `resolveRunAs` puts these on the reconstructed context because access
      // predicates here inspect `user.email` — but it can only carry what this
      // lookup returns, so stopping at id/isActive made that handling unable to
      // do anything.
      const user: RunAsUser = { id: row.id, isActive: Boolean(row.isActive) };
      if (typeof row.name === "string") user.name = row.name;
      if (typeof row.email === "string") user.email = row.email;
      // Stored as nothing until the account's sessions are first ended, which
      // is epoch zero (`readSessionStanding`). Anything else that is no whole
      // number is left out, as a value that could not be read.
      const epoch = row.sessionEpoch === null ? 0 : Number(row.sessionEpoch);
      if (Number.isSafeInteger(epoch)) user.sessionEpoch = epoch;
      return user;
    },
    listRoleSlugs,
  };
}
