/**
 * Where `runLockedWrite` writes a row, without a database: contained in the
 * plugin transaction the calling flow is in, for every row naming a person
 * that is not joined to a caller's transaction, on every dialect and whether
 * or not that transaction holds the deleted-people lock yet; and as before
 * for every other row. The dialect suites show what the order means
 * (principal-delivery-erasure.integration.test).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

const state = vi.hoisted(() => ({
  flow: undefined as object | undefined,
  lockHeld: false,
  contained: [] as string[],
  serialized: 0,
}));

vi.mock("../../../plugins/database/plugin-transaction-in-flow", () => ({
  pluginTransactionInFlow: () => state.flow,
}));

vi.mock("../../../plugins/database/plugin-transaction-link", () => ({
  linkedTransaction: (_handle: object, operation: string) => ({
    runContained: async (
      work: (tx: { getDrizzle(): unknown }) => Promise<unknown>
    ) => {
      state.contained.push(operation);
      return work({ getDrizzle: () => "the plugin's transaction" });
    },
  }),
}));

vi.mock("../principal-digest", () => ({
  holdsDeletionLock: () => state.lockHeld,
}));

vi.mock("../../../shared/lib/run-adapter-transaction", () => ({
  serializeOnSqlite: async (
    _adapter: unknown,
    work: () => Promise<unknown>
  ) => {
    state.serialized += 1;
    return work();
  },
}));

import { runLockedWrite } from "../person-write";

/** The handle the caller passed: it answers its own transaction's executor. */
const db = {
  transaction: async (work: (tx: unknown) => Promise<unknown>) =>
    work("a transaction of its own"),
};

/** Where the row was written: the executor the write was handed. */
function written(
  dialect: SupportedDialect,
  needs: { namesPerson: boolean; needsLock: boolean; joinsCaller?: boolean }
): Promise<unknown> {
  return runLockedWrite<unknown, unknown>(
    {} as never,
    db,
    dialect,
    async executor => executor,
    needs,
    "email delivery record"
  );
}

const DIALECTS: SupportedDialect[] = ["postgresql", "mysql", "sqlite"];

beforeEach(() => {
  state.flow = undefined;
  state.lockHeld = false;
  state.contained = [];
  state.serialized = 0;
});

describe("runLockedWrite", () => {
  it.each(DIALECTS)(
    "writes a row naming a person contained in the plugin transaction its flow is in, before the lock is held (%s)",
    async dialect => {
      state.flow = {};

      await expect(
        written(dialect, { namesPerson: true, needsLock: false })
      ).resolves.toBe("the plugin's transaction");
      expect(state.contained).toEqual(["email delivery record"]);
      expect(state.serialized).toBe(0);
    }
  );

  it("keeps a row joined to its caller's transaction there while the plugin's transaction does not hold the lock", async () => {
    state.flow = {};

    await expect(
      written("postgresql", {
        namesPerson: true,
        needsLock: true,
        joinsCaller: true,
      })
    ).resolves.toBe("a transaction of its own");
    await expect(
      written("sqlite", {
        namesPerson: true,
        needsLock: true,
        joinsCaller: true,
      })
    ).resolves.toBe(db);
    expect(state.contained).toEqual([]);
    expect(state.serialized).toBe(1);
  });

  it("contains a joined row once the plugin's transaction holds the lock, as before, except on SQLite", async () => {
    state.flow = {};
    state.lockHeld = true;

    await expect(
      written("mysql", {
        namesPerson: true,
        needsLock: true,
        joinsCaller: true,
      })
    ).resolves.toBe("the plugin's transaction");
    await expect(
      written("sqlite", {
        namesPerson: true,
        needsLock: true,
        joinsCaller: true,
      })
    ).resolves.toBe(db);
    expect(state.contained).toEqual(["email delivery record"]);
    expect(state.serialized).toBe(1);
  });

  it("writes a row naming no person as before, in a plugin transaction's flow too", async () => {
    state.flow = {};

    await expect(
      written("postgresql", { namesPerson: false, needsLock: false })
    ).resolves.toBe(db);
    await expect(
      written("postgresql", { namesPerson: false, needsLock: true })
    ).resolves.toBe("a transaction of its own");
    expect(state.contained).toEqual([]);
  });

  it("writes a row naming a person in a transaction of its own outside any plugin transaction", async () => {
    await expect(
      written("postgresql", { namesPerson: true, needsLock: false })
    ).resolves.toBe("a transaction of its own");
    await expect(
      written("sqlite", { namesPerson: true, needsLock: false })
    ).resolves.toBe(db);
    expect(state.contained).toEqual([]);
    expect(state.serialized).toBe(1);
  });
});
