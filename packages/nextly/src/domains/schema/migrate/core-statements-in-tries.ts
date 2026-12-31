/**
 * Statements on Nextly's own tables, run as one unit that waits for a table another session holds
 * in tries: each try gives the lock request up at its bound, so the site's own queries never queue
 * behind it for longer, and the run stops with the holder named once the tries are used up.
 *
 * @module domains/schema/migrate/core-statements-in-tries
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { runUnitInTries, type BusyTableRun } from "../busy-table/run-unit";

/** Runs `statements` in one transaction, in tries within `run`'s bounds (`runUnitInTries`). */
export function runCoreStatementsInTries(
  adapter: DrizzleAdapter,
  statements: readonly string[],
  run: Omit<BusyTableRun, "appliedBefore">
): Promise<number> {
  return runUnitInTries(
    adapter,
    statements,
    { source: "Nextly's own tables", transaction: true },
    () => Promise.resolve(),
    { ...run, appliedBefore: () => [] }
  );
}

/**
 * `nextly migrate`'s runner for the statements around the core push, within the bounds its files
 * wait by. None where the run was given no bounds: the reconcile then runs them in a transaction
 * of its own.
 */
export function boundedCoreRunner(
  adapter: DrizzleAdapter,
  busyTable: Omit<BusyTableRun, "appliedBefore"> | undefined
): { runAsUnit?: (statements: readonly string[]) => Promise<number> } {
  if (busyTable === undefined) return {};
  return {
    runAsUnit: statements =>
      runCoreStatementsInTries(adapter, statements, {
        resume: "Run `nextly migrate` again once the table is free.",
        ...busyTable,
      }),
  };
}
