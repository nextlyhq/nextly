/**
 * A `nextly_meta` stand-in for the usage-data unit tests: rows held as JSON
 * text, as the table holds them, each read and write a mock to assert on, and
 * the executor every call was handed, to show which ran on a transaction.
 *
 * A conditional insert and a compare-and-set behave as the database's do:
 * the first leaves an existing row alone, the second moves a row only from
 * the exact value expected.
 */
import { vi } from "vitest";

export function fakeMeta(seed: Record<string, unknown> = {}) {
  const rows = new Map<string, string>(
    Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)])
  );
  const executors: unknown[] = [];
  return {
    rows,
    executors,
    // `JSON.parse`'s own type keeps the decoded value assignable to whatever
    // a caller asks `getEntry` for, as the real service's decode does.
    getEntry: vi.fn(
      async (
        key: string,
        executor?: unknown,
        _options?: { lock?: boolean }
      ) => {
        executors.push(executor);
        const raw = rows.get(key);
        return raw === undefined
          ? { present: false as const }
          : { present: true as const, value: JSON.parse(raw) };
      }
    ),
    // An unconditional write, as the first administrator's choice is stored.
    set: vi.fn(async (key: string, value: unknown, executor?: unknown) => {
      executors.push(executor);
      rows.set(key, JSON.stringify(value));
    }),
    delete: vi.fn(async (key: string) => {
      rows.delete(key);
    }),
    deleteIfEquals: vi.fn(
      async (key: string, expected: unknown, executor?: unknown) => {
        executors.push(executor);
        if (rows.get(key) !== JSON.stringify(expected)) return false;
        rows.delete(key);
        return true;
      }
    ),
    insertIfAbsent: vi.fn(
      async (key: string, value: unknown, executor?: unknown) => {
        executors.push(executor);
        if (!rows.has(key)) rows.set(key, JSON.stringify(value));
      }
    ),
    compareAndSet: vi.fn(
      async (
        key: string,
        expected: unknown,
        next: unknown,
        executor?: unknown
      ) => {
        executors.push(executor);
        if (rows.get(key) !== JSON.stringify(expected)) return false;
        rows.set(key, JSON.stringify(next));
        return true;
      }
    ),
  };
}

export type FakeMeta = ReturnType<typeof fakeMeta>;
