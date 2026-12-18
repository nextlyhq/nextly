/**
 * `nextly migrate:status` reads the schema lock twice: before it reads the ledger and after. A run
 * that takes the lock between the two may have written part of its record, so the check says a
 * migration is in progress, naming the holder, and with `--check` exits 1, never 2 from the
 * part-written ledger.
 *
 * The integration suite holds the lock with a real second process from before the check starts;
 * the moment between the two reads is too short to aim a process at, so here the lock's reader
 * answers free and then held, over a real SQLite database. What would separate a correct check
 * from a broken one: a lock read only once, before the ledger, so a run that starts while the
 * ledger is read goes unseen and its half-written record is reported as the database's state.
 *
 * A lock that cannot be read is the same question unanswered: with `--check` it ends 1 at
 * whichever read meets it, since a check that cannot tell must not pass; the listing warns once
 * and goes on.
 *
 * With `--schema` the tables are compared with the declared schema between the ledger and the
 * second lock read, so a run that takes the lock while they are read ends the check 1, not 2 from
 * tables it was changing; and a comparison that cannot read the database ends it 1 too.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import type { SchemaLockReading } from "../../../domains/schema/pipeline/schema-lock";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrateStatus } from "../migrate-status";

/**
 * What each read of the lock answers, in turn, and the order of the lock reads and the ledger
 * read, so the second lock read is shown to come after the ledger.
 */
const readings = vi.hoisted(() => ({
  queue: [] as unknown[],
  calls: 0,
  order: [] as string[],
  /** Set, the schema comparison fails as a database it cannot read would make it. */
  schemaFails: false,
}));

// The real comparison, its call marked in the order; failing where the test asks it to.
vi.mock("../migrate-status-schema", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../migrate-status-schema")>();
  return {
    ...actual,
    compareWithDeclaredSchema: async (
      ...args: Parameters<typeof actual.compareWithDeclaredSchema>
    ) => {
      readings.order.push("schema");
      if (readings.schemaFails) {
        throw new Error("the catalog could not be read");
      }
      return actual.compareWithDeclaredSchema(...args);
    },
  };
});

vi.mock(
  "../../../domains/schema/pipeline/schema-lock",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../domains/schema/pipeline/schema-lock")
    >()),
    readSchemaLockState: async () => {
      readings.calls += 1;
      readings.order.push("lock");
      return readings.queue.shift() ?? { state: "free" };
    },
  })
);

// The ledger read starts by asking whether the ledger table is there; that question, asked from
// `readStatusLedger`, marks it. Other readers ask it too, earlier, so the caller decides.
vi.mock("../../utils/adapter", async importOriginal => {
  const actual = await importOriginal<typeof import("../../utils/adapter")>();
  return {
    ...actual,
    openDryRunAdapter: async (
      ...args: Parameters<typeof actual.openDryRunAdapter>
    ) => {
      const result = await actual.openDryRunAdapter(...args);
      if ("missing" in result) return result;
      // The CLI's adapter type names only what every caller uses; the object is the dialect's
      // full adapter, whose `tableExists` the ledger read calls. Absent, the order below could
      // not be recorded, so the test stops rather than pass on a read it never saw.
      const opened: typeof result &
        Partial<Pick<DrizzleAdapter, "tableExists">> = result;
      if (typeof opened.tableExists !== "function") {
        throw new TypeError("the read-only adapter has no tableExists");
      }
      const tableExists = opened.tableExists.bind(opened);
      opened.tableExists = async (name: string) => {
        if (
          name === "nextly_schema_events" &&
          new Error().stack?.includes("readStatusLedger")
        ) {
          readings.order.push("ledger");
        }
        return tableExists(name);
      };
      return opened;
    },
  };
});

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: defineConfig({ db: { migrationsDir: "./migrations" } }),
    dependencies: [],
  }),
}));

const FREE: SchemaLockReading = { state: "free" };
const HELD: SchemaLockReading = {
  state: "held",
  holder: {
    kind: "schema",
    owner: "pid 4242 on build-host",
    command: "nextly migrate",
    heldForSeconds: 2,
    lapsesInSeconds: 28,
  },
};

const UNKNOWN: SchemaLockReading = {
  state: "unknown",
  reason: "the lock table could not be read",
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-status-lock-taken-"));
  const path = join(dir, "site.db");
  // An empty database, as one no migrate has run on yet: in step, with nothing to apply.
  new Database(path).close();
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${path}`);
  _resetEnvCache();
  readings.queue = [];
  readings.calls = 0;
  readings.order = [];
  readings.schemaFails = false;
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * `nextly migrate:status`, with `--check` where asked and `--schema` where asked: its exit code and
 * what it said.
 */
async function status(
  check: boolean,
  schema = false
): Promise<{ code: number; said: string }> {
  const said: string[] = [];
  const capture = (message: unknown) => {
    said.push(String(message));
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      error: capture,
      info: capture,
      success: capture,
      warn: capture,
      item: capture,
      keyValue: (key: string, value: unknown) => {
        said.push(`${key}: ${String(value)}`);
      },
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  const printed = vi.spyOn(console, "error").mockImplementation(capture);
  const logged = vi.spyOn(console, "log").mockImplementation(capture);
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await runMigrateStatus({ check, schema, cwd: dir }, context);
    return { code: Number(process.exitCode ?? 0), said: said.join("\n") };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said: said.join("\n") };
    throw error;
  } finally {
    process.exitCode = undefined;
    exit.mockRestore();
    logged.mockRestore();
    printed.mockRestore();
  }
}

describe("a lock taken while migrate:status reads the ledger", () => {
  it("with --check: exit 1, naming the holder", async () => {
    readings.queue = [FREE, HELD];

    const ran = await status(true);

    // Both reads made, the second after the ledger: that one is what saw the run.
    expect(readings.calls).toBe(2);
    expect(readings.order).toEqual(["lock", "ledger", "lock"]);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain("A migration is in progress");
    expect(ran.said).toContain("nextly migrate");
    expect(ran.said).toContain("(NEXTLY_MIGRATE_LOCK_BUSY)");
  });

  it("without --check: listed, under a warning naming the holder", async () => {
    readings.queue = [FREE, HELD];

    const ran = await status(false);

    expect(ran.code).toBe(0);
    expect(ran.said).toContain("A migration is in progress");
    expect(ran.said).toContain("nextly migrate");
  });

  it("without --check, unreadable at both reads: warned about once, and listed", async () => {
    readings.queue = [UNKNOWN, UNKNOWN];

    const ran = await status(false);

    expect(readings.order).toEqual(["lock", "ledger", "lock"]);
    expect(
      ran.said.split("Could not tell whether a migration is in progress")
    ).toHaveLength(2);
    expect(ran.code).toBe(0);
  });

  it("with --check, unreadable before the ledger: exit 1, and the ledger is not judged", async () => {
    readings.queue = [UNKNOWN];

    const ran = await status(true);

    expect(readings.order).toEqual(["lock"]);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(
      "Could not tell whether a migration is in progress"
    );
    expect(ran.said).toContain("the lock table could not be read");
    expect(ran.said).toContain("(SCHEMA_LOCK_UNAVAILABLE)");
  });

  it("with --check, unreadable after the ledger: exit 1, not the ledger's 0", async () => {
    readings.queue = [FREE, UNKNOWN];

    const ran = await status(true);

    expect(readings.order).toEqual(["lock", "ledger", "lock"]);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain("(SCHEMA_LOCK_UNAVAILABLE)");
    expect(ran.said).not.toContain(
      "Every migration in the folder is applied here"
    );
  });

  it("free at both reads: in step, exit 0 (the control)", async () => {
    readings.queue = [FREE, FREE];

    const ran = await status(true);

    expect(readings.calls).toBe(2);
    expect(readings.order).toEqual(["lock", "ledger", "lock"]);
    expect(ran.code).toBe(0);
    expect(ran.said).toContain(
      "Every migration in the folder is applied here, and none changed since."
    );
  });
});

describe("a lock taken while migrate:status --schema reads the tables", () => {
  it("with --check: exit 1 naming the holder, not 2 for the tables it was changing", async () => {
    readings.queue = [FREE, HELD];

    const ran = await status(true, true);

    // The tables are read after the ledger and before the second lock read, which saw the run.
    expect(readings.order).toEqual(["lock", "ledger", "schema", "lock"]);
    expect(ran.code).toBe(1);
    expect(ran.said).toContain("A migration is in progress");
    expect(ran.said).toContain("(NEXTLY_MIGRATE_LOCK_BUSY)");
  });

  it("free at both reads, on a database with none of Nextly's tables: exit 2 (the control)", async () => {
    readings.queue = [FREE, FREE];

    const ran = await status(true, true);

    expect(readings.order).toEqual(["lock", "ledger", "schema", "lock"]);
    expect(ran.code).toBe(2);
    expect(ran.said).toContain("Tables and Declared Schema");
  });

  it("with --check, the tables cannot be read: exit 1, could not tell", async () => {
    readings.queue = [FREE, FREE];
    readings.schemaFails = true;

    const ran = await status(true, true);

    expect(ran.code).toBe(1);
    expect(ran.said).toContain(
      "Could not compare the database's tables with the declared schema."
    );
    expect(ran.said).toContain("the catalog could not be read");
    expect(ran.said).toContain("(SCHEMA_COMPARISON_FAILED)");
  });
});
