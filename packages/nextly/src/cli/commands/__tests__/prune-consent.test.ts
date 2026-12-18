/**
 * `nextly prune` drops orphaned tables only as the data-loss consent allows:
 * what it would drop is listed and judged first, and with no consent and no
 * terminal it drops nothing and names the consent that would cover it.
 *
 * The registry and adapter are fakes that record each drop, so what the
 * command dropped is read off them.
 */
import { describe, expect, it, vi } from "vitest";

import {
  resolveDataLossConsent,
  type DataLossConsent,
} from "../../../domains/schema/migrate/data-loss-consent";
import { pruneApproval, pruneConsent, runPrune } from "../prune";

// `../program` imports every command, `migrate` with its whole graph among
// them; the commands under test need only its context factory.
vi.mock("../../context", () => ({
  createContext: () => ({
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      success: () => {},
    },
  }),
}));

/** Two orphaned collections, one of them localized. */
function orphanedDatabase() {
  const executed: string[] = [];
  const deleted: string[] = [];
  const tables = ["dc_a", "dc_b", "dc_b_locales"];
  return {
    executed,
    deleted,
    registry: {
      findOrphanedCollections: async () => [
        { slug: "a", tableName: "dc_a" },
        { slug: "b", tableName: "dc_b" },
      ],
      deleteCollection: async (slug: string) => {
        deleted.push(slug);
      },
      // Nothing depends on these orphans: what a prune refuses when something
      // does is `deleting-a-collection-something-depends-on.integration.test.ts`.
      assertNothingDependsOn: async () => {},
    },
    adapter: {
      dialect: "sqlite" as const,
      getCapabilities: () => ({ dialect: "sqlite" }),
      listTables: async () => tables,
      tableExists: async (name: string) => tables.includes(name),
      executeQuery: async (statement: string) => {
        executed.push(statement);
        return [];
      },
    },
  };
}

function approvalFor(
  consent: DataLossConsent,
  over: { interactive?: boolean; ask?: () => Promise<boolean> } = {}
) {
  const lines: string[] = [];
  const approve = pruneApproval({
    consent,
    interactive: over.interactive ?? false,
    ask: over.ask ?? (async () => false),
    print: line => lines.push(line),
    db: undefined,
    dialect: "sqlite",
  });
  return { approve, lines };
}

async function prune(
  approve: ReturnType<typeof pruneApproval>,
  db = orphanedDatabase()
) {
  const result = await runPrune({
    registry: db.registry as never,
    adapter: db.adapter as never,
    currentSlugs: [],
    // Runs the drop as it is: these fakes have no database to lock, and what
    // is under test here is the consent, not the schema lock.
    lock: work => work(),
    approve,
  });
  return { result, db };
}

describe("nextly prune and the data-loss consent", () => {
  it("stops without consent or a terminal, dropping nothing and naming the consent", async () => {
    const { approve } = approvalFor(resolveDataLossConsent({ env: {} }));
    const db = orphanedDatabase();
    // A stop, not a listing that ends well: the command exits 1 on it.
    await expect(prune(approve, db)).rejects.toMatchObject({
      code: "DATA_LOSS_CONSENT_REQUIRED",
      next: expect.stringContaining(
        "--accept-data-loss=dc_a,dc_b,dc_b_locales"
      ),
    });
    expect(db.executed).toEqual([]);
    expect(db.deleted).toEqual([]);
  });

  it("drops every orphan with the consent without targets, listing each first", async () => {
    const { approve, lines } = approvalFor(
      resolveDataLossConsent({ flag: true, env: {} })
    );
    const { result } = await prune(approve);
    expect(result.dropped).toEqual(["a", "b"]);
    expect(lines).toEqual([
      "Deleting 3 items, with consent:",
      "  - table dc_a",
      "  - table dc_b",
      "  - table dc_b_locales",
    ]);
  });

  it("lists the archived translations each orphan's teardown removes with its table", async () => {
    const { approve, lines } = approvalFor(
      resolveDataLossConsent({ flag: true, env: {} })
    );
    const db = orphanedDatabase();
    await runPrune({
      registry: db.registry as never,
      adapter: db.adapter as never,
      currentSlugs: [],
      // Runs the drop as it is, as above: no database to lock.
      lock: work => work(),
      approve,
      countArchived: async slug => (slug === "a" ? 3 : 0),
    });
    expect(lines).toContain(
      "  - table dc_a, with the collection's 3 archived translations"
    );
    expect(lines).toContain("  - table dc_b");
  });

  it("drops nothing when the consent names one orphan of two, naming the other", async () => {
    const { approve } = approvalFor(
      resolveDataLossConsent({ flag: "dc_a", env: {} })
    );
    const db = orphanedDatabase();
    await expect(prune(approve, db)).rejects.toMatchObject({
      code: "DATA_LOSS_CONSENT_NOT_COVERED",
      what: expect.stringContaining("does not cover 2 deletions"),
      why: expect.stringContaining("- table dc_b\n- table dc_b_locales"),
    });
    expect(db.executed).toEqual([]);
    expect(db.deleted).toEqual([]);
  });

  it("asks a terminal, and stops dropping nothing when it says no, naming the consent", async () => {
    const ask = vi.fn(async () => false);
    const { approve } = approvalFor(resolveDataLossConsent({ env: {} }), {
      interactive: true,
      ask,
    });
    const db = orphanedDatabase();
    await expect(prune(approve, db)).rejects.toMatchObject({
      what: expect.stringContaining("the deletion was not confirmed"),
      next: expect.stringContaining("--accept-data-loss"),
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(db.executed).toEqual([]);
    expect(db.deleted).toEqual([]);
  });

  it("reads --accept-data-loss and NEXTLY_ACCEPT_DATA_LOSS, and honours --force as deprecated", () => {
    const warn = vi.fn();
    expect(pruneConsent({ acceptDataLoss: "dc_a" }, warn).given).toEqual({
      from: "flag",
      targets: { tables: new Set(["dc_a"]), columns: new Set() },
    });
    const saved = process.env.NEXTLY_ACCEPT_DATA_LOSS;
    process.env.NEXTLY_ACCEPT_DATA_LOSS = "dc_b";
    try {
      expect(pruneConsent({}, warn).given?.from).toBe("env");
    } finally {
      if (saved === undefined) delete process.env.NEXTLY_ACCEPT_DATA_LOSS;
      else process.env.NEXTLY_ACCEPT_DATA_LOSS = saved;
    }
    expect(warn).not.toHaveBeenCalled();
    expect(pruneConsent({ force: true }, warn).earlier).toEqual([
      "prune --force",
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/prune's --force is deprecated/)
    );
  });
});

describe("nextly prune and the collections the migration history carries for a plugin", () => {
  it("keeps one the history carries, whatever the departed plugins say, and drops the rest", async () => {
    const { approve } = approvalFor(
      resolveDataLossConsent({ flag: true, env: {} })
    );
    const db = orphanedDatabase();
    const result = await runPrune({
      registry: db.registry as never,
      adapter: db.adapter as never,
      currentSlugs: [],
      lock: work => work(),
      approve,
      // The plugin is not among the departed, as once its uninstall is recorded.
      departedPlugins: async () => new Set<string>(),
      carriedForPlugins: async () => new Map([["a", "@acme/gone"]]),
      uninstalledPlugins: async () => new Set(["@acme/gone"]),
    });

    expect(result.keptForPlugins).toEqual([
      { slug: "a", plugin: "@acme/gone", uninstalled: true },
    ]);
    expect(result.dropped).toEqual(["b"]);
    expect(db.executed.join("\n")).not.toContain("dc_a");
  });

  it("drops every orphan where the site keeps no migration files", async () => {
    const { approve } = approvalFor(
      resolveDataLossConsent({ flag: true, env: {} })
    );
    const db = orphanedDatabase();
    const result = await runPrune({
      registry: db.registry as never,
      adapter: db.adapter as never,
      currentSlugs: [],
      lock: work => work(),
      approve,
      departedPlugins: async () => new Set<string>(),
      carriedForPlugins: async () => undefined,
    });

    expect(result.keptForPlugins).toEqual([]);
    expect(result.dropped).toEqual(["a", "b"]);
  });
});
