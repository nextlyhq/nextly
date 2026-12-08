/**
 * A locked baseline is read under the lock its constructors take, and only
 * there: an adapter read always asks for `forUpdate`, whatever its caller's
 * options say, and a Drizzle read takes the exclusive strength the server
 * gives it, `FOR UPDATE` on PostgreSQL and on every MySQL server.
 */
import { describe, expect, it } from "vitest";

import { LockedBaseline } from "./locked-baseline";
import type { RowLockServer } from "./row-lock";

/** A select that records the lock it was asked for, if any. */
function lockableSelect(rows: unknown[]) {
  const asked: string[] = [];
  const query = Object.assign(Promise.resolve(rows), {
    for: (strength: string) => {
      asked.push(strength);
      return Promise.resolve(rows);
    },
  });
  return { query, asked };
}

describe("LockedBaseline.select", () => {
  it("asks the adapter for a FOR UPDATE read of the rows", async () => {
    const options: unknown[] = [];
    const tx = {
      select: <R>(table: string, given?: unknown) => {
        options.push({ table, ...(given as object) });
        return Promise.resolve([{ id: "w1" }] as R[]);
      },
    };
    const where = { and: [{ column: "id", op: "=" as const, value: "w1" }] };
    const read = await LockedBaseline.select<{ id: string }>(
      tx,
      "nextly_webhooks",
      { where, limit: 1 }
    );
    expect(options).toEqual([
      { table: "nextly_webhooks", where, limit: 1, forUpdate: true },
    ]);
    expect(read.value).toEqual([{ id: "w1" }]);
  });
});

describe("LockedBaseline.read", () => {
  const servers: Array<[string, RowLockServer, string | undefined]> = [
    ["PostgreSQL", { dialect: "postgresql" }, "update"],
    ["MySQL 8", { dialect: "mysql", sharedRowLock: true }, "update"],
    ["MariaDB or TiDB", { dialect: "mysql", sharedRowLock: false }, "update"],
    ["a MySQL server not yet known", { dialect: "mysql" }, "update"],
    ["SQLite", { dialect: "sqlite" }, undefined],
  ];

  it.each(servers)(
    "takes the exclusive lock on %s",
    async (_name, server, strength) => {
      const { query, asked } = lockableSelect([{ id: "u1" }]);
      const read = await LockedBaseline.read(query, server);
      expect(asked).toEqual(strength === undefined ? [] : [strength]);
      expect(read.value).toEqual([{ id: "u1" }]);
    }
  );

  it("keeps what it derives a locked baseline", async () => {
    const { query } = lockableSelect([{ id: "u1" }, { id: "u2" }]);
    const read = await LockedBaseline.read(query, { dialect: "postgresql" });
    const count = LockedBaseline.derive(read, rows => rows.length);
    expect(count).toBeInstanceOf(LockedBaseline);
    expect(count.value).toBe(2);
  });
});
