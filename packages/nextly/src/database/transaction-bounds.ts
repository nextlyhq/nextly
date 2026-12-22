/**
 * The bounds every transaction opened through REST, the admin, plugin routes
 * and the Direct API is held to: how long it may sit idle between statements,
 * and how long a statement in it may wait for a lock.
 *
 * A save takes its collection's locks inside its transaction, and every later
 * save of that collection waits for them. When the process doing the save
 * stops part way (a serverless instance paused or ended after its response, a
 * request cut off), its transaction stays open, holding those locks, and the
 * saves queue behind it until its connection ends. No timer in that process
 * can end it, since the process runs nothing, so the database enforces both
 * bounds (`withTransactionBounds`; PostgreSQL's `SET LOCAL`, per transaction):
 *
 * - idle in transaction, 30 s by default: the database ends a transaction no
 *   statement has run on for that long and rolls it back. Only time between
 *   statements counts, so a slow save that keeps working is never cut;
 * - lock wait, 40 s by default: a statement waiting for another save's lock
 *   fails after that long, and the save is answered busy. Longer than the idle
 *   bound on purpose: a save queued behind one whose process stopped goes
 *   through once the database ends that one, instead of failing first.
 *
 * A site changes them with `db.transactionBounds`; 0 turns a bound off. The
 * CLI's `nextly migrate` and `nextly db:sync` keep their own paths and are not
 * held to them.
 *
 * @module database/transaction-bounds
 */
import type { TransactionBounds } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../di/container";
import { isServicesRegistered } from "../di/service-access";
import { NextlyError } from "../errors/nextly-error";

/** The bounds transactions get when the site sets none. */
export const DEFAULT_TRANSACTION_BOUNDS = {
  idleMs: 30_000,
  lockWaitMs: 40_000,
} as const;

/** What a site may set for each bound, in milliseconds; 0 turns it off. */
export interface TransactionBoundsConfig {
  idleMs?: number;
  lockWaitMs?: number;
}

/**
 * The bounds `config` gives transactions: each one the site set, else the
 * default, and none where the site set 0.
 *
 * @throws NextlyError `CONFIGURATION_ERROR` when a bound is not a whole number
 *   of milliseconds, 0 or more
 */
export function transactionBoundsFrom(
  config: TransactionBoundsConfig | undefined
): TransactionBounds {
  const bounds: TransactionBounds = {};
  for (const key of ["idleMs", "lockWaitMs"] as const) {
    const value = config?.[key] ?? DEFAULT_TRANSACTION_BOUNDS[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw NextlyError.configuration({
        logMessage: `db.transactionBounds.${key} must be a whole number of milliseconds, 0 or more (0 turns the bound off).`,
        logContext: { key, value: String(value) },
      });
    }
    if (value > 0) bounds[key] = value;
  }
  return bounds;
}

/** The adapter surface this needs: the scope that bounds a flow's transactions. */
interface BoundingAdapter {
  withTransactionBounds?<T>(
    bounds: TransactionBounds,
    work: () => Promise<T>
  ): Promise<T>;
}

/** The site's own setting, as the running services were registered with it. */
function configuredBounds(): TransactionBoundsConfig | undefined {
  if (!container.has("config")) return undefined;
  const config = container.get<{
    db?: { transactionBounds?: TransactionBoundsConfig };
  }>("config");
  return config.db?.transactionBounds;
}

/**
 * Run `work` with every outermost transaction it opens held to the site's
 * transaction bounds. A transaction joined to an open one keeps that one's
 * bounds, and a scope inside (the start-up passes') replaces what it names.
 * Before services are registered there is no adapter to scope yet, so `work`
 * runs as given; it registers them itself. What `work` returns is returned as
 * it is, promise or not.
 */
export function withTransactionBoundsDefault<T>(work: () => T): T {
  if (!isServicesRegistered() || !container.has("adapter")) return work();
  const adapter = container.get<BoundingAdapter>("adapter");
  if (adapter.withTransactionBounds === undefined) return work();
  const bounds = transactionBoundsFrom(configuredBounds());
  if (bounds.idleMs === undefined && bounds.lockWaitMs === undefined) {
    return work();
  }
  // The scope runs `work` and hands back whatever it returns, a value or a
  // promise, so a synchronous call stays synchronous.
  const run = adapter.withTransactionBounds.bind(adapter) as (
    bounds: TransactionBounds,
    work: () => T
  ) => T;
  return run(bounds, work);
}

/**
 * `target` with every method it has, and every method of each namespace
 * object it holds, run under {@link withTransactionBoundsDefault}: the Direct
 * API's writes, wherever a site calls them from (a route, a server action, a
 * script). Values that are not functions or plain namespace objects pass
 * through unchanged, and so does each name in `skip`.
 */
export function boundedSurface<T extends object>(
  target: T,
  skip: ReadonlySet<PropertyKey> = new Set()
): T {
  const wrapped = new Map<PropertyKey, unknown>();
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (skip.has(key)) return value;
      if (typeof value === "function") {
        const known = wrapped.get(key);
        if (known !== undefined) return known;
        const method = value as (...args: unknown[]) => unknown;
        const bounded = (...args: unknown[]) =>
          withTransactionBoundsDefault(() => method.apply(object, args));
        wrapped.set(key, bounded);
        return bounded;
      }
      // Only a namespace the instance holds itself, as the principal guard
      // reads one: a plain object reached through a getter or the prototype
      // is not one.
      if (isNamespace(value) && Object.hasOwn(object, key)) {
        const known = wrapped.get(key);
        if (known !== undefined) return known;
        const bounded = boundedSurface(value);
        wrapped.set(key, bounded);
        return bounded;
      }
      return value;
    },
  });
}

/** A plain object holding methods, as a Direct API namespace is. */
function isNamespace(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
