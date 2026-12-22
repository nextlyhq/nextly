/**
 * When a start runs the passes over the address store, how long they may
 * hold the database, and what a build does when they cannot settle.
 *
 * The passes reconcile claims in a transaction per page or collection, with
 * the rows they reconcile locked. Every start of the site runs them, so a
 * deploy's builds and the site's own starts can reach them at once, on one
 * database. Three rules keep that from ever holding a deploy:
 *
 * - **Only a start that goes on running runs them.** A command that boots
 *   the site for a plugin hook (`nextly migrate`, `nextly plugins install`)
 *   tears it down as soon as the hook returns, so passes it began could only
 *   hold its teardown. The next start that serves runs them, since no start
 *   that stopped part way leaves its mark.
 * - **Each pass transaction is bounded** (`passTransactionBounds`): one left
 *   idle is ended by the server after `idleMs`, releasing its locks, and in a
 *   start that serves a statement also waits for a lock at most `lockWaitMs`.
 *   A pass that meets a bound warns and leaves its page or collection to the
 *   next run, as any failure it meets does. PostgreSQL keeps the bounds;
 *   MySQL and SQLite run the work as given.
 * - **A build never prerenders from claims it could not settle.** `next
 *   build` lists the addresses it prerenders once the passes end. Where they
 *   did not settle, it runs them once more; settling neither time, the build
 *   fails with words naming what was held, so it can be run again rather than
 *   ship addresses that answer not found.
 *
 * @module address-claims/start-run
 */

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

/** What a start began for, as core says it (`ctx.startPurpose`). */
export type StartPurpose = NonNullable<PluginContext["startPurpose"]>;

/**
 * The bounds a start-up pass transaction may be opened with, on PostgreSQL.
 * A pass runs its statements back to back, so five seconds with none running
 * is a pass waiting on something it will not get, or one whose process was
 * paused; ten seconds for a lock covers a save holding the same claims.
 */
export const PASS_TRANSACTION_BOUNDS = {
  lockWaitMs: 10_000,
  idleMs: 5_000,
} as const;

/**
 * The bounds a pass transaction of a start that began for `purpose` is opened
 * with. A build waits for a lock as long as its holder works: several build
 * workers run the passes over the same claims, and against a distant
 * database one worker's pass may work for minutes, so a waiter bounded at ten
 * seconds would fail a build that only had to wait. A holder that stops
 * working is still ended by its own idle bound, and two passes waiting on
 * each other are ended by PostgreSQL's deadlock check, so a build never
 * waits for good. The lock wait is named 0, off, rather than left out: one
 * left out would take the site's `db.transactionBounds` value. A start that
 * serves keeps both bounds: its passes hold no boot, and a request finding
 * claims unsettled is answered by the next start.
 */
export function passTransactionBounds(purpose: StartPurpose | undefined): {
  readonly lockWaitMs: number;
  readonly idleMs: number;
} {
  return purpose === "build"
    ? { lockWaitMs: 0, idleMs: PASS_TRANSACTION_BOUNDS.idleMs }
    : PASS_TRANSACTION_BOUNDS;
}

/**
 * How long a teardown waits for the passes before it goes on without them.
 * Longer than a pass transaction may stay idle, so a pass stuck inside one
 * has been ended by the server, its locks released, by the time the teardown
 * closes the database under it.
 */
export const PASS_TEARDOWN_WAIT_MS = 10_000;

/**
 * Whether `error`, or one it was made over (`cause`, a few deep), is a pass
 * transaction meeting its bound: a statement that waited for a lock past
 * `lockWaitMs` (55P03), or a session the server ended after `idleMs` idle
 * inside a transaction (25P03; 57P05 for one idle outside any). Read by the
 * database's own codes, which survive every wrapping core adds.
 */
function metPassBound(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (code === "55P03" || code === "25P03" || code === "57P05") return true;
    current = cause;
  }
  return false;
}

/**
 * `withTransaction` for one run of the passes: once a transaction of the run
 * met its bound, every later one is refused at once, so the run ends quickly
 * and unsettled rather than waiting the bound again for each page or
 * collection left. The run's `reset` clears it for the next run.
 */
export function boundedRun<Tx>(
  withTransaction: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>
): {
  readonly withTransaction: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly reset: () => void;
} {
  let met = false;
  return {
    reset: () => {
      met = false;
    },
    withTransaction: async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
      if (met) {
        throw NextlyError.internal({
          logContext: { reason: "address-claims-pass-bound-met" },
        });
      }
      try {
        return await withTransaction(work);
      } catch (error) {
        if (metPassBound(error)) met = true;
        throw error;
      }
    },
  };
}

/** Whether a start that began for `purpose` runs the passes at all. */
export function runsStartPasses(purpose: StartPurpose | undefined): boolean {
  return purpose !== "plugin-hooks";
}

/** One run of the passes, as the start hands it over. */
export interface StartPassRun {
  /** Runs every pass once, bounded; whether the store is settled after. */
  readonly run: () => Promise<boolean>;
  /** Where the last run could not settle, in words a log line can carry. */
  readonly unsettled: () => readonly string[];
}

/**
 * Run the passes for a start that began for `purpose`, answering why a build
 * may not go on, or null. A start that serves runs them once and goes on
 * whatever they settled, as before: the next start runs them again. A build
 * runs them a second time where the first did not settle, and answers the
 * build's refusal where the second did not either. Never throws.
 */
export async function settleAtStart(
  purpose: StartPurpose | undefined,
  passes: StartPassRun
): Promise<string | null> {
  if (await passes.run()) return null;
  if (purpose !== "build") return null;
  if (await passes.run()) return null;
  return unsettledBuildMessage(passes.unsettled());
}

/** What a build that could not settle the claims says, naming where. */
export function unsettledBuildMessage(places: readonly string[]): string {
  const where =
    places.length === 0 ? "the address store" : [...new Set(places)].join(", ");
  return (
    `The page builder could not settle the address claims of ${where} during this build, ` +
    `in two tries: a pass stopped working inside its transaction, another build or start ` +
    `of this site held the same claims in a way the database had to refuse, or the database ` +
    `could not answer. Nothing was prerendered from them, since an address not settled would ` +
    `answer not found. Try the build again once any other build or start has finished.`
  );
}

/**
 * Where a pass's warning says it could not settle: the collection it names,
 * the pages for a page, else the store as a whole.
 */
export function unsettledPlace(
  meta: Readonly<Record<string, unknown>>
): string {
  if (typeof meta.collection === "string") {
    return `the collection "${meta.collection}"`;
  }
  if (meta.page !== undefined) return "the pages";
  return "the address store";
}

/**
 * Wait for `running` at most {@link PASS_TEARDOWN_WAIT_MS}: a teardown goes
 * on without passes that do not end by then.
 */
export async function waitForPassesAtTeardown(
  running: Promise<unknown>
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    running.catch(() => undefined),
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, PASS_TEARDOWN_WAIT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}
