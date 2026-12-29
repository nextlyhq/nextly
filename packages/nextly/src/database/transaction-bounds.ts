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
 * A site changes them with `db.transactionBounds`; 0 turns a bound off. Work
 * that keeps a transaction open on purpose (a hook that waits on a network
 * call, a script) runs inside {@link withTransactionBounds} with its own
 * bounds, which win over the site's. The CLI's `nextly migrate` and
 * `nextly db:sync` keep their own paths and are not held to them.
 *
 * @module database/transaction-bounds
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionBounds } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../di/container";
import { isServicesRegistered } from "../di/service-access";
import { NextlyError } from "../errors/nextly-error";

/** The bounds transactions get when the site sets none. */
export const DEFAULT_TRANSACTION_BOUNDS = {
  idleMs: 30_000,
  lockWaitMs: 40_000,
} as const;

/**
 * The largest bound, in milliseconds: PostgreSQL keeps both timeouts as a
 * 32-bit integer and refuses a larger one when the transaction opens.
 */
export const MAX_TRANSACTION_BOUND_MS = 2_147_483_647;

/** Whether `value` is a usable bound: a whole number of ms, 0 to the maximum. */
function isBoundValue(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_TRANSACTION_BOUND_MS
  );
}

/**
 * A refused value as the log names it, never failing itself: a value no
 * formatter can write (a BigInt for `JSON.stringify`, a circular object)
 * must not replace the refusal it is part of.
 */
function describedValue(value: unknown): string {
  if (value === null || typeof value === "object") {
    return Object.prototype.toString.call(value);
  }
  if (typeof value === "function") return "a function";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return typeof value === "symbol" ? value.toString() : "undefined";
}

/** What a site may set for each bound, in milliseconds; 0 turns it off. */
export interface TransactionBoundsConfig {
  idleMs?: number;
  lockWaitMs?: number;
}

/**
 * The bounds `config` gives transactions: each one the site set, else the
 * default. 0 is kept: the transaction is opened with that timeout off, which
 * on PostgreSQL also lifts one the database role sets.
 *
 * Called when the services start, so a site whose setting is not usable
 * fails its start saying so, not each transaction as it opens.
 *
 * @throws NextlyError `CONFIGURATION_ERROR` when a bound is not a whole number
 *   of milliseconds from 0 to {@link MAX_TRANSACTION_BOUND_MS}
 */
export function transactionBoundsFrom(
  config: TransactionBoundsConfig | undefined
): TransactionBounds {
  const bounds: TransactionBounds = {};
  for (const key of ["idleMs", "lockWaitMs"] as const) {
    const value: unknown = config?.[key] ?? DEFAULT_TRANSACTION_BOUNDS[key];
    if (!isBoundValue(value)) {
      throw NextlyError.configuration({
        logMessage: `db.transactionBounds.${key} must be a whole number of milliseconds from 0 to ${MAX_TRANSACTION_BOUND_MS} (0 turns the bound off).`,
        logContext: { key, value: describedValue(value) },
      });
    }
    bounds[key] = value;
  }
  return bounds;
}

/**
 * The bounds the caller named with `withTransactionBounds`, for the calling
 * flow: kept here rather than only in the adapter's scope, so the defaults a
 * route or a Direct API call opens inside fill only the names the caller left
 * out. 0 is kept: it is the caller turning a bound off.
 */
const explicitScope = new AsyncLocalStorage<TransactionBounds>();

/** `bounds`' named values, each checked to be a whole number of ms, 0 or more. */
function checkedBounds(bounds: TransactionBoundsConfig): TransactionBounds {
  const checked: TransactionBounds = {};
  for (const key of ["idleMs", "lockWaitMs"] as const) {
    const value: unknown = bounds[key];
    if (value === undefined) continue;
    if (!isBoundValue(value)) {
      throw NextlyError.invalidInput({
        message: `withTransactionBounds: ${key} must be a whole number of milliseconds from 0 to ${MAX_TRANSACTION_BOUND_MS} (0 turns the bound off).`,
        logContext: { key, value: describedValue(value) },
      });
    }
    checked[key] = value;
  }
  return checked;
}

/**
 * @experimental Run `work` with every transaction it opens held to `bounds`
 * instead of the site's `db.transactionBounds`, wherever it opens them: a
 * Direct API call, a service, a hook the save runs.
 *
 * For work that keeps a transaction open on purpose for longer than the
 * site's bounds allow: an in-transaction hook that waits on a network call,
 * or a script that holds one open while it works. Name only what changes;
 * 0 turns a bound off, and a bound left out keeps the site's value. A scope
 * inside another replaces what it names and keeps the rest.
 *
 * ```ts
 * import { getNextly, withTransactionBounds } from "nextly";
 *
 * const nextly = await getNextly();
 * // One call: its hook may wait on a slow service between statements.
 * await withTransactionBounds({ idleMs: 0 }, () =>
 *   nextly.update({ collection: "orders", id, data })
 * );
 * ```
 *
 * The bounds are enforced by the database: on PostgreSQL both, on MySQL the
 * lock wait (in whole seconds), on SQLite neither.
 *
 * @param bounds - `idleMs` and `lockWaitMs`, whole milliseconds; 0 is off
 * @param work - The work whose transactions take the bounds
 * @returns What `work` resolves to
 * @throws NextlyError `INVALID_INPUT` when a bound is not a whole number of
 *   milliseconds, 0 or more
 */
export async function withTransactionBounds<T>(
  bounds: TransactionBoundsConfig,
  work: () => Promise<T>
): Promise<T> {
  // Async, so a refused bound rejects the promise as the work's own failure
  // would, rather than throwing at the call.
  const named = checkedBounds(bounds);
  // Called inside a transaction already open (a save's in-transaction hook),
  // that transaction is held to what is named from now until it ends: the
  // bounds it opened with would otherwise stand for the work below.
  await openTransactionAdapter()?.boundOpenTransaction(named);
  return explicitScope.run({ ...explicitScope.getStore(), ...named }, () =>
    withTransactionBoundsDefault(work)
  );
}

/**
 * Run `work` with no caller's transaction bounds: none named with
 * `withTransactionBounds`, and no request's defaults, for it and for every
 * flow it starts. For the services' start, which one caller's call may
 * trigger but which belongs to none, and whose plugins schedule work (timers,
 * catch-up passes) that would otherwise keep that caller's bounds for good.
 * The transactions such work opens take the bounds of whatever scope it
 * enters itself, as a request's or a plugin's own.
 */
export function outsideTransactionBounds<T>(work: () => T): T {
  return explicitScope.exit(() =>
    DrizzleAdapter.withoutFlowTransactionBounds(work)
  );
}

/** The adapter surface an opt-out inside an open transaction needs. */
interface OpenTransactionBounding {
  transactionOpenInFlow?(): boolean;
  boundOpenTransaction(bounds: TransactionBounds): Promise<boolean>;
}

/**
 * The running services' adapter where the calling flow is inside one of its
 * transactions, so the bounds can be sent on it; none otherwise.
 */
function openTransactionAdapter(): OpenTransactionBounding | undefined {
  if (!isServicesRegistered() || !container.has("adapter")) return undefined;
  const adapter = container.get<Partial<OpenTransactionBounding>>("adapter");
  if (
    adapter.boundOpenTransaction === undefined ||
    adapter.transactionOpenInFlow?.() !== true
  ) {
    return undefined;
  }
  return adapter as OpenTransactionBounding;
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
 * transaction bounds, with what the caller named in `withTransactionBounds`
 * in place of the site's. A transaction joined to an open one keeps that
 * one's bounds, and a scope entered on the adapter inside replaces what it
 * names. What `work` returns is returned as it is, promise or not.
 *
 * The bounds are read when each transaction opens, not here, so work entered
 * before the services are registered (a request that starts them itself)
 * still has the transactions it opens once they are registered bounded. The
 * transactions the start opens on its way are not held to the site's bounds,
 * as the CLI's are not: only to what a caller named.
 */
export function withTransactionBoundsDefault<T>(work: () => T): T {
  return DrizzleAdapter.withFlowTransactionBounds(boundsOpeningNow, work);
}

/**
 * The bounds a transaction opening now takes: what the caller named, and,
 * once the services are registered, the site's for the rest. None where
 * neither names a bound.
 */
function boundsOpeningNow(): TransactionBounds | undefined {
  const named = explicitScope.getStore();
  if (!isServicesRegistered()) return named;
  const bounds: TransactionBounds = {
    ...transactionBoundsFrom(configuredBounds()),
    ...named,
  };
  return bounds.idleMs === undefined && bounds.lockWaitMs === undefined
    ? undefined
    : bounds;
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
  // Each wrapper kept by the function it wraps, not by the name it was read
  // under: the same method read twice is the same function, and a method
  // replaced on the instance afterwards (a test's `vi.spyOn`, a site's own
  // reassignment) is the one called from then on, through a wrapper of its
  // own. Namespaces are kept by the object they wrap, for the same reason.
  const wrappedFunctions = new WeakMap<object, unknown>();
  const wrappedNamespaces = new WeakMap<object, unknown>();
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      // `constructor` and the names given are read as they are, so the
      // instance still names its own class.
      if (skip.has(key) || key === "constructor") return value;
      if (typeof value === "function") {
        const known = wrappedFunctions.get(value);
        if (known !== undefined) return known;
        const method = value as (...args: unknown[]) => unknown;
        const bounded = (...args: unknown[]) =>
          withTransactionBoundsDefault(() => method.apply(object, args));
        wrappedFunctions.set(value, bounded);
        return bounded;
      }
      // Only a namespace the instance holds itself, as the principal guard
      // reads one: a plain object reached through a getter or the prototype
      // is not one.
      if (isNamespace(value) && Object.hasOwn(object, key)) {
        const known = wrappedNamespaces.get(value);
        if (known !== undefined) return known;
        const bounded = boundedSurface(value);
        wrappedNamespaces.set(value, bounded);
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
