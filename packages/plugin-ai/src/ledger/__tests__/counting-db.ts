/**
 * A plugin database that counts what it is asked to read: each statement
 * that answers rows (`all`, `first`, `count`), and the rows they answer.
 * Every other call goes through as it came, so the code read through it runs
 * exactly as it does on the site.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

/** What a counted database was asked to read. */
export interface Reads {
  statements: number;
  rows: number;
}

/** `builder`, counting each read it ends with. */
function countingBuilder<T extends object>(builder: T, reads: Reads): T {
  return new Proxy(builder, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        const out: unknown = Reflect.apply(value, target, args);
        if (key === "all" && out instanceof Promise) {
          return out.then((rows: unknown[]) => {
            reads.statements += 1;
            reads.rows += rows.length;
            return rows;
          });
        }
        if ((key === "first" || key === "count") && out instanceof Promise) {
          return out.then((answer: unknown) => {
            reads.statements += 1;
            reads.rows += key === "first" && answer !== null ? 1 : 0;
            return answer;
          });
        }
        return typeof out === "object" && out !== null
          ? countingBuilder(out, reads)
          : out;
      };
    },
  });
}

/** `db`, counting into `reads` every read made through it or a transaction it opens. */
export function countingDb(
  db: PluginContext["db"],
  reads: Reads
): PluginContext["db"] {
  return new Proxy(db, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      if (key === "select") {
        return (...args: unknown[]): unknown => {
          const builder: unknown = Reflect.apply(value, target, args);
          return typeof builder === "object" && builder !== null
            ? countingBuilder(builder, reads)
            : builder;
        };
      }
      if (key === "transaction") {
        return (fn: (tx: unknown) => unknown, options?: unknown): unknown =>
          Reflect.apply(value, target, [
            (tx: object) => fn(countingBuilder(tx, reads)),
            options,
          ]);
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });
}
