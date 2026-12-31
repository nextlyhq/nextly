/**
 * A `nextly migrate` with nothing pending reads the migration ledger the same number of times
 * however many migrations the project has, and its refusal check reads the translations tables'
 * columns together rather than one table at a time, on PostgreSQL, MySQL and SQLite.
 *
 * A build that runs far from its database pays a round trip for every statement, so a no-op run
 * that read the ledger once per migration file, on every pass, cost minutes on a project with a
 * long history. Counted here at the driver, every statement the command sends:
 *
 * - the reads of the ledger (`nextly_schema_events`) stay the same when more migrations are
 *   applied;
 * - the reads of live columns grow by no more than one for each translated entity added: the
 *   companion reconcile, which may change a companion before it reads the next, still reads each
 *   alone.
 *
 * Both counts are first checked to be above zero, so a counter that saw nothing cannot pass.
 */
import { createRequire } from "node:module";

import { expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import type { TestDialect } from "../../../plugins/test-nextly";

import {
  boot,
  migrate,
  migrateCreate,
  useGeneratedMigrations,
} from "./helpers/generated-migrations";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

useGeneratedMigrations(loaded);

/** The drivers the adapters send statements through, as the adapters load them. */
const requireDriver = createRequire(import.meta.url);

/** An app with `count` translated collections, kept in two languages. */
const appWith = (count: number) =>
  defineConfig({
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    collections: Array.from({ length: count }, (_, at) =>
      defineCollection({
        slug: `rl_items_${at}`,
        localized: true,
        fields: [
          text({ name: "title" }),
          text({ name: "code", localized: false }),
        ],
      })
    ),
    db: { migrationsDir: "./migrations" },
  });

/** The text of a statement, however the driver was handed it. */
function statementText(first: unknown): string {
  if (typeof first === "string") return first;
  if (typeof first === "object" && first !== null) {
    const { sql, text: queryText } = first as { sql?: unknown; text?: unknown };
    if (typeof sql === "string") return sql;
    if (typeof queryText === "string") return queryText;
  }
  return "";
}

/**
 * Where each dialect's driver runs a statement, and its text there: a PostgreSQL client's
 * `query`, a MySQL connection's `query` and `execute`, and a SQLite prepared statement's runs
 * (which drizzle may prepare more than once for one run, so preparing is not what is counted).
 */
function driverEntry(dialect: TestDialect): {
  target: Record<string, unknown>;
  methods: string[];
  textOf: (self: unknown, args: unknown[]) => string;
} {
  if (dialect === "postgresql") {
    const pg = requireDriver("pg") as {
      Client: { prototype: Record<string, unknown> };
    };
    return {
      target: pg.Client.prototype,
      methods: ["query"],
      textOf: (_self, args) => statementText(args[0]),
    };
  }
  if (dialect === "mysql") {
    const mysql = requireDriver("mysql2") as {
      Connection: { prototype: Record<string, unknown> };
    };
    return {
      target: mysql.Connection.prototype,
      methods: ["query", "execute"],
      textOf: (_self, args) => statementText(args[0]),
    };
  }
  const Database = requireDriver("better-sqlite3") as new (path: string) => {
    prepare(sql: string): object;
    close(): void;
  };
  const probe = new Database(":memory:");
  const statement = Object.getPrototypeOf(probe.prepare("SELECT 1")) as Record<
    string,
    unknown
  >;
  probe.close();
  return {
    target: statement,
    methods: ["all", "get", "run", "iterate"],
    textOf: self =>
      statementText({ sql: (self as { source?: unknown }).source }),
  };
}

/** A read of the ledger, as the schema events repository sends one. */
const LEDGER_READ =
  /^\s*select\b[\s\S]*\bfrom\s+[`"]?nextly_schema_events[`"]?/i;

/** A read of live columns (`introspectLiveColumns`), as each dialect spells it. */
const COLUMN_READ =
  /c\.udt_name|COLUMN_NAME, COLUMN_TYPE|pragma_table_info\(m\.name\)/;

/** Every statement a no-op `nextly migrate` over `config` sends, counted by kind. */
async function noOpReads(
  dialect: TestDialect,
  config: unknown
): Promise<{ ledger: number; columns: number }> {
  const seen: string[] = [];
  const { target, methods, textOf } = driverEntry(dialect);
  const originals = methods.map(name => [name, target[name]] as const);
  for (const [name, original] of originals) {
    target[name] = function (this: unknown, ...args: unknown[]) {
      seen.push(textOf(this, args));
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  const said: string[] = [];
  try {
    expect(await migrate(config, said)).toBeUndefined();
  } finally {
    for (const [name, original] of originals) target[name] = original;
  }
  // The premise: nothing was pending, so the run applied nothing.
  expect(said.join("\n")).toMatch(/Nothing to migrate/);
  return {
    ledger: seen.filter(statement => LEDGER_READ.test(statement)).length,
    columns: seen.filter(statement => COLUMN_READ.test(statement)).length,
  };
}

describeEachDialect("a nextly migrate with nothing pending", dialect => {
  it("reads the ledger no more for more migrations, and columns at most once more per added entity", async () => {
    await boot(dialect);
    const step = async (count: number) => {
      const config = appWith(count);
      expect((await migrateCreate(config, `items_${count}`)).refused).toBe(
        undefined
      );
      expect(await migrate(config)).toBeUndefined();
    };
    for (const count of [1, 2]) await step(count);
    const fewer = await noOpReads(dialect, appWith(2));
    for (const count of [3, 4, 5, 6]) await step(count);
    const more = await noOpReads(dialect, appWith(6));

    // The counter saw both kinds of read: a count of nothing proves nothing.
    expect(fewer.ledger).toBeGreaterThan(0);
    expect(fewer.columns).toBeGreaterThan(0);
    // Four more migrations, and not one more read of the ledger.
    expect(more.ledger).toBe(fewer.ledger);
    // Four more translated entities, and at most one more read of columns for each.
    expect(more.columns - fewer.columns).toBeLessThanOrEqual(4);
  }, 300_000);
});
