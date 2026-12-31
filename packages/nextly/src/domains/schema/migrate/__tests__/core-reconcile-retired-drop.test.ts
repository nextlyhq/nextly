/**
 * Whether a requested retired-table drop actually reaches the database.
 *
 * Most assertions here are about REACHABILITY rather than about the SQL. The
 * planner in `init/retired-auth-tables` was already tested and already
 * correct; what nothing covered was whether `reconcileCore` ever calls it. It
 * did not — the guard returned on operations the CLI never supplied, and the
 * no-diff path returned before the cleanup — so the documented
 * `NEXTLY_ALLOW_CORE_DESTRUCTIVE` flow dropped nothing and reported nothing.
 * The schema-ledger cases check what each drop leaves on record.
 */
import { beforeEach, describe, expect, it, vi, beforeAll } from "vitest";

import { getCoreSchema } from "../../../../schemas";
import { reconcileCore } from "../core-reconcile";
import { loadDialectTables } from "../../../../database/dialect-tables";

// The postgresql tables this file reads; the unit setup loads only
// the run's own dialect, as an app's adapter would.
beforeAll(async () => {
  await Promise.all(["postgresql"].map(d => loadDialectTables(d)));
});

// The schema ledger, written after a successful apply and after each drop.
// Spies rather than a database, so the rows a drop records can be read back.
const ledger = vi.hoisted(() => ({
  recordStart: vi.fn<(event: Record<string, unknown>) => Promise<string>>(),
  markApplied:
    vi.fn<(id: string, result: Record<string, unknown>) => Promise<void>>(),
}));
vi.mock("../../events/schema-events-repository", () => ({
  SchemaEventsRepository: class {
    recordStart = ledger.recordStart;
    markApplied = ledger.markApplied;
  },
}));

beforeEach(() => {
  ledger.recordStart.mockReset().mockResolvedValue("event-1");
  ledger.markApplied.mockReset().mockResolvedValue(undefined);
});

/** The retired names, as the production planner knows them. */
const RETIRED = ["accounts", "sessions"];

function deps(over: Record<string, unknown> = {}) {
  const executed: string[] = [];
  // `needsApply`: the live database lacks the core tables until the core apply has run, and has
  // them once it has, as a real apply leaves it. The apply then checks the core schema is complete
  // by introspecting again, so a live snapshot that stays empty would read as an apply that did
  // nothing.
  const { needsApply, ...rest } = over;
  let applied = false;
  const applyCore = (rest.applyCore ??
    (() => Promise.resolve({ statementsExecuted: [] as string[] }))) as (
    ...args: unknown[]
  ) => Promise<unknown>;
  return {
    executed,
    args: {
      db: {},
      dialect: "postgresql" as const,
      dropRetiredAuthTables: true,
      tableExists: (table: string) => Promise.resolve(RETIRED.includes(table)),
      // Both in the shape Nextly created them, so they are ours to drop.
      columnsOf: (table: string) =>
        Promise.resolve(
          table === "accounts"
            ? ["id", "user_id", "provider", "provider_account_id"]
            : ["session_token", "user_id", "expires"]
        ),
      countRows: () => Promise.resolve(0),
      executeSql: (sql: string) => {
        executed.push(sql);
        return Promise.resolve(undefined);
      },
      // The live snapshot IS the desired one, so the diff is empty and the
      // function takes its "up to date" path — the ordinary upgrade, and the
      // one where the cleanup used to be skipped. Returning an empty snapshot
      // instead would diff as "create every core table" and run the apply
      // path, which is a different branch and would not test this at all.
      introspect: () =>
        Promise.resolve(
          needsApply === true && !applied
            ? { tables: [] }
            : getCoreSchema("postgresql", {})
        ),
      // No database behind `db` here, and no row to fill in: the drop is the
      // only thing these cases change.
      markUnrecordedVerifications: () => Promise.resolve(0),
      bindIssuedTokens: () => Promise.resolve({ bound: 0, removed: 0 }),
      fillExistingNotices: () => Promise.resolve(0),
      sealStoredWebhookUrls: () => Promise.resolve(0),
      ...rest,
      applyCore: async (...args: unknown[]) => {
        const result = await applyCore(...args);
        applied = true;
        return result;
      },
    },
  };
}

describe("a retired-table drop the operator asked for", () => {
  it("runs even when the core schema needs no other change", async () => {
    // The separating property. The retired tables are not in the core schema,
    // so the diff can never mention them: "up to date" says nothing about
    // them, and returning there skipped the drop on exactly the databases
    // that still had the tables.
    const { args, executed } = deps();
    await reconcileCore(args as never);

    expect(executed).toHaveLength(2);
    expect(executed.join(" ")).toContain("accounts");
    expect(executed.join(" ")).toContain("sessions");
  });

  it("emits each DROP through the dialect's own generator", async () => {
    // PostgreSQL appends CASCADE and the others do not. Asserting the
    // dialect's spelling is what shows the shared emitter was used rather
    // than a string composed here — the two disagree on exactly this.
    const { args, executed } = deps();
    await reconcileCore(args as never);

    for (const sql of executed) {
      expect(sql).toMatch(/^DROP TABLE "(accounts|sessions)" CASCADE$/);
    }
  });

  it("says so, and changes nothing, when the caller cannot run one", async () => {
    // A caller without these operations cannot do this work, and must not be
    // refused for it. It is noted instead, because the silent version is
    // indistinguishable from a database with no retired tables left.
    const { args, executed } = deps();
    const said: string[] = [];
    const crippled = {
      ...args,
      tableExists: undefined,
      logger: { info: (m: string) => said.push(m) },
    };

    await reconcileCore(crippled as never);
    expect(executed).toEqual([]);
    expect(said.join(" ")).toMatch(/Retired-table cleanup skipped/);
  });

  it("does nothing at all when the operator did not ask", async () => {
    // The control: a cleanup that ran unconditionally would pass every test
    // above while dropping tables nobody consented to lose.
    const { args, executed } = deps({ dropRetiredAuthTables: false });
    await reconcileCore(args as never);

    expect(executed).toEqual([]);
  });

  it("is not asked for by accepting destructive core changes", async () => {
    // That flag accepts changes to the core schema; dropping these tables is
    // a different decision with a flag of its own.
    const { args, executed } = deps({
      dropRetiredAuthTables: false,
      allowDestructive: true,
    });
    await reconcileCore(args as never);

    expect(executed).toEqual([]);
  });

  it("keeps a table that still holds rows unless that is allowed too, and says so", async () => {
    const warned: string[] = [];
    const { args, executed } = deps({
      countRows: () => Promise.resolve(3),
      logger: { info: () => {}, warn: (m: string) => warned.push(m) },
    });
    await expect(reconcileCore(args as never)).resolves.toEqual({
      changed: false,
    });
    expect(executed).toEqual([]);
    expect(warned.join(" ")).toMatch(/still hold rows/);
  });

  it("drops the empty table even when the other one holds rows", async () => {
    const { args, executed } = deps({
      countRows: (_db: unknown, _dialect: unknown, table: string) =>
        Promise.resolve(table === "accounts" ? 3 : 0),
    });
    await reconcileCore(args as never);

    expect(executed).toHaveLength(1);
    expect(executed[0]).toContain("sessions");
  });

  it("does not report the schema up to date without saying what it dropped", async () => {
    const said: string[] = [];
    const { args } = deps({
      logger: { info: (m: string) => said.push(m), warn: () => {} },
    });
    await reconcileCore(args as never);

    expect(said.join(" ")).toMatch(
      /dropped retired auth tables: accounts, sessions/
    );
  });

  it("drops a non-empty table once the second flag is set", async () => {
    const { args, executed } = deps({
      countRows: () => Promise.resolve(3),
      allowDropNonEmptyRetired: true,
    });
    await reconcileCore(args as never);
    expect(executed).toHaveLength(2);
  });

  describe("the schema ledger", () => {
    it("records each drop as a core change to that table", async () => {
      // The ledger is the record of what changed the schema; a drop missing
      // from it is a table that vanished with nothing saying when or how.
      const { args } = deps();
      await reconcileCore(args as never);

      expect(ledger.recordStart.mock.calls.map(([event]) => event)).toEqual([
        {
          eventType: "core_apply",
          source: "cli-migrate",
          scopeKind: "core",
          scopeSlug: "accounts",
        },
        {
          eventType: "core_apply",
          source: "cli-migrate",
          scopeKind: "core",
          scopeSlug: "sessions",
        },
      ]);
      expect(ledger.markApplied.mock.calls).toEqual([
        ["event-1", { statementsExecuted: 1 }],
        ["event-1", { statementsExecuted: 1 }],
      ]);
    });

    it("warns, and still drops the rest, when a row cannot be written", async () => {
      // The table is already gone by then; failing the command would report a
      // run that did what it was asked as failed.
      ledger.recordStart.mockRejectedValue(new Error("ledger unavailable"));
      const warned: string[] = [];
      const { args, executed } = deps({
        logger: { info: () => {}, warn: (m: string) => warned.push(m) },
      });

      await expect(reconcileCore(args as never)).resolves.toEqual({
        changed: true,
      });
      expect(executed).toHaveLength(2);
      expect(ledger.markApplied).not.toHaveBeenCalled();
      expect(warned.join(" ")).toMatch(
        /Dropped retired accounts, but could not record it in the schema ledger: ledger unavailable/
      );
    });
  });

  describe("when the core schema also needs changing", () => {
    // An empty live snapshot diffs as "create every core table", so these take
    // the apply path rather than the "up to date" one above (`deps`' `needsApply`).
    const needsApply = { needsApply: true };

    it("drops only after the core apply has run", async () => {
      const order: string[] = [];
      const { args } = deps({
        ...needsApply,
        applyCore: () => {
          order.push("apply");
          return Promise.resolve({ statementsExecuted: [] as string[] });
        },
        executeSql: (sql: string) => {
          order.push(sql.startsWith("DROP") ? "drop" : sql);
          return Promise.resolve(undefined);
        },
      });

      await expect(reconcileCore(args as never)).resolves.toEqual({
        changed: true,
      });
      expect(order).toEqual(["apply", "drop", "drop"]);
    });

    it("applies the core change even when a retired table holds rows", async () => {
      // The cleanup is opt-in housekeeping; a table it may not drop must not
      // hold back a core change that has nothing to do with it.
      let applied = false;
      const { args, executed } = deps({
        ...needsApply,
        countRows: () => Promise.resolve(3),
        applyCore: () => {
          applied = true;
          return Promise.resolve({ statementsExecuted: [] as string[] });
        },
      });

      await expect(reconcileCore(args as never)).resolves.toEqual({
        changed: true,
      });
      expect(applied).toBe(true);
      expect(executed).toEqual([]);
    });

    it("counts the rows after the apply, not before", async () => {
      // Empty before the apply, holding rows by the drop: the operator agreed
      // to lose an empty table, not this one.
      let applied = false;
      const { args, executed } = deps({
        ...needsApply,
        countRows: () => Promise.resolve(applied ? 3 : 0),
        applyCore: () => {
          applied = true;
          return Promise.resolve({ statementsExecuted: [] as string[] });
        },
      });

      await reconcileCore(args as never);
      expect(executed).toEqual([]);
    });

    it("leaves the retired tables in place when the core apply fails", async () => {
      // The drop cannot be undone and the apply can fail. Dropping first, a
      // failed apply leaves the database without those rows and without the
      // core update.
      const { args, executed } = deps({
        ...needsApply,
        applyCore: () => Promise.reject(new Error("push failed")),
      });

      await expect(reconcileCore(args as never)).rejects.toMatchObject({
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
      });
      expect(executed).toEqual([]);
    });
  });
});
