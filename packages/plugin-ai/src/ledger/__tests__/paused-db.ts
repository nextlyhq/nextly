/**
 * A plugin database whose transactions stop before the second spend counter
 * add made through them, until let go: a run's ledger write, held with its
 * first counter locked, as a run is between two of its adds. Only the first
 * second add stops, so a write tried again goes straight through. Every other
 * call goes through as it came, so the write runs exactly as it does on a
 * site.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { spendTable } from "../tables";

/** A database that stops a write at its second add, and the means to see it there and let it go. */
export interface PausedDb {
  readonly db: PluginContext["db"];
  /** Settles once a write has stopped before its second add. */
  readonly stopped: Promise<void>;
  /** Lets the stopped write go on. */
  go(): void;
}

/** `db`, stopping before the second counter add any transaction it opens makes. */
export function pausedAtSecondAdd(db: PluginContext["db"]): PausedDb {
  let adds = 0;
  let stop = (): void => undefined;
  const stopped = new Promise<void>(resolve => {
    stop = resolve;
  });
  let go = (): void => undefined;
  const going = new Promise<void>(resolve => {
    go = resolve;
  });

  // A transaction's handle, whose second `update` of the counters waits for
  // `going` before its statement is sent.
  const pausing = <T extends object>(tx: T): T =>
    new Proxy(tx, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          const out: unknown = Reflect.apply(value, target, args);
          if (key !== "update" || args[0] !== spendTable) return out;
          adds += 1;
          if (adds !== 2 || typeof out !== "object" || out === null) return out;
          const where: unknown = Reflect.get(out, "where");
          if (typeof where !== "function") return out;
          stop();
          return {
            where: (...condition: unknown[]) =>
              going.then(() => Reflect.apply(where, out, condition)),
          };
        };
      },
    });

  const paused = new Proxy(db, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      if (key === "transaction") {
        return (fn: (tx: unknown) => unknown, options?: unknown): unknown =>
          Reflect.apply(value, target, [
            (tx: object) => fn(pausing(tx)),
            options,
          ]);
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });
  return { db: paused, stopped, go };
}
