/**
 * Writing several of a reader's preferences at once, over a stand-in database
 * whose transaction keeps its writes until the work resolves and drops them
 * if it throws, as a database's does. The same is tried against each dialect
 * in `dashboard-repositories.integration.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { DashboardPreferences } from "../dashboard-preferences";

/**
 * A database whose `failing` key refuses its write, inside a transaction or
 * not. Handed to the repository as `never`: its writes answer nothing, where
 * the adapter's are generic over a result the repository never reads.
 */
function database(failing?: string) {
  const committed = new Map<string, string>();
  let transactions = 0;
  const write = (into: Map<string, string>, data: Record<string, unknown>) => {
    const { userId, key, value } = data;
    if (key === failing) {
      return Promise.reject(new Error("connection reset"));
    }
    into.set(`${String(userId)}:${String(key)}`, String(value));
    return Promise.resolve();
  };
  const into =
    (rows: Map<string, string>) =>
    (_table: string, data: Record<string, unknown>) =>
      write(rows, data);
  const select = () => Promise.resolve([]);
  interface Transaction {
    upsert: ReturnType<typeof into>;
    select: typeof select;
    lockRow: () => Promise<void>;
  }
  const db = {
    tableExists: () => Promise.resolve(true),
    select,
    upsert: into(committed),
    async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
      transactions += 1;
      const pending = new Map<string, string>();
      const result = await work({
        upsert: into(pending),
        select,
        lockRow: () => Promise.resolve(),
      });
      for (const [at, value] of pending) committed.set(at, value);
      return result;
    },
  };
  return { db, committed, transactions: () => transactions };
}

describe("setting several of a reader's preferences at once", () => {
  it("writes every value", async () => {
    const { db, committed } = database();
    await new DashboardPreferences(db as never).setMany(
      "ana",
      new Map([
        ["setup-skipped-invite", "false"],
        ["setup-retired", ""],
      ] as const)
    );
    expect(committed).toEqual(
      new Map([
        ["ana:setup-skipped-invite", "false"],
        ["ana:setup-retired", ""],
      ])
    );
  });

  it("writes none when one of them fails, so the reader keeps the state they had", async () => {
    const { db, committed } = database("setup-retired");
    await expect(
      new DashboardPreferences(db as never).setMany(
        "ana",
        new Map([
          ["setup-skipped-invite", "false"],
          ["setup-retired", ""],
        ] as const)
      )
    ).rejects.toThrow("connection reset");
    expect(committed.size).toBe(0);
  });

  it("refuses a value too long before anything is written", async () => {
    const { db, committed, transactions } = database();
    await expect(
      new DashboardPreferences(db as never).setMany(
        "ana",
        new Map([
          ["setup-skipped-invite", "false"],
          ["new-type", "x".repeat(256)],
        ] as const)
      )
    ).rejects.toThrow(/at most 255 characters/);
    expect(committed.size).toBe(0);
    expect(transactions()).toBe(0);
  });
});
