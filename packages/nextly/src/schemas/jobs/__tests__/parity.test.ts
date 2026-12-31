/**
 * The three dialect tables are hand-mirrored from `./postgres.ts`, so a column
 * added to one and forgotten in another is the failure to catch. Comparing
 * NAME SETS rather than counts means a rename plus an addition cannot cancel
 * out and read as agreement.
 *
 * @module schemas/jobs/__tests__/parity.test
 */
import { Column, is, type Table } from "drizzle-orm";
import { describe, it, expect, beforeAll } from "vitest";

import { CORE_TABLE_NAMES, getCoreSchema } from "../../index";
import { users as mysqlUsers } from "../../users/mysql";
import * as my from "../mysql";
import * as pg from "../postgres";
import * as sl from "../sqlite";
import { JOB_STATES } from "../types";
import { loadDialectTables } from "../../../database/dialect-tables";

// The postgresql and mysql tables this file reads; the unit setup loads only
// the run's own dialect, as an app's adapter would.
beforeAll(async () => {
  await Promise.all(["postgresql", "mysql"].map(d => loadDialectTables(d)));
});

/**
 * Read the columns by asking Drizzle what each property IS, rather than by
 * enumerating the object.
 *
 * A table object also carries dialect-specific METHODS as own enumerable
 * properties — `enableRLS` exists on the pg builder and on neither of the
 * others — so a bare `Object.keys` reports a difference that is not a column
 * and never could be. `is(value, Column)` keeps exactly the columns, and it is
 * not the deprecated whole-table column helper the drizzle-legacy gate
 * rejects: that helper still compiles on v1, so the compiler cannot catch its
 * use and the gate is what does. Naming it here is not possible either — the
 * gate greps source text, so a comment mentioning it fails the same check.
 *
 * Both the property name and the database column name are compared, for the
 * reason the releases mirror gives: keeping the property while mistyping the
 * snake_case name passes a property-only comparison and produces a table the
 * others cannot be read alongside.
 */
const columnNames = (table: Table): string[] =>
  Object.entries(table)
    .filter((entry): entry is [string, Column] => is(entry[1], Column))
    .map(([property, column]) => `${property}:${column.name}`)
    .sort();

describe("the job table is identical across dialects", () => {
  it("nextly_jobs has the same columns everywhere", () => {
    const canonical = columnNames(pg.nextlyJobsPg);
    // The control: if this ever reads as empty, the comparisons below are
    // satisfied by absence and prove nothing about either dialect.
    expect(canonical.length).toBeGreaterThan(0);
    expect(columnNames(my.nextlyJobsMysql)).toEqual(canonical);
    expect(columnNames(sl.nextlyJobsSqlite)).toEqual(canonical);
  });

  it("carries the lease pair, without which two runners can run one job", () => {
    // Named rather than left to the set comparison above: that comparison is
    // satisfied by three dialects agreeing, INCLUDING three dialects that all
    // dropped the lease together. The claim in `jobs-repository` is built on
    // exactly these two columns.
    for (const table of [
      pg.nextlyJobsPg,
      my.nextlyJobsMysql,
      sl.nextlyJobsSqlite,
    ]) {
      expect(columnNames(table)).toContain("lockedBy:locked_by");
      expect(columnNames(table)).toContain("lockedUntil:locked_until");
    }
  });

  it("carries run_as_user_id, which the fail-closed identity rule reads", () => {
    // Also named: a job that loses this column does not fail, it runs as
    // NOBODY — which applies no field rules at all. Losing it would keep every
    // dialect in agreement while removing the access boundary.
    for (const table of [
      pg.nextlyJobsPg,
      my.nextlyJobsMysql,
      sl.nextlyJobsSqlite,
    ]) {
      expect(columnNames(table)).toContain("runAsUserId:run_as_user_id");
    }
  });

  it("stores a run-as id as wide as MySQL stores a user id", () => {
    // MySQL is the only dialect that bounds these; PostgreSQL and SQLite use
    // unbounded text. A narrower column here refuses a job queued by a
    // legitimate user whose id is longer, and truncates it otherwise — and a
    // truncated id resolves to no user, which `resolveRunAs` reports as a
    // DELETED ACCOUNT. The job then fails terminally with a reason naming the
    // wrong cause.
    //
    // Compared against the users table rather than a literal, so widening
    // `users.id` later cannot silently re-open the gap this closes.
    const columnNamed = (table: object, name: string): Column | undefined =>
      Object.entries(table).find(
        (entry): entry is [string, Column] =>
          is(entry[1], Column) && entry[1].name === name
      )?.[1];

    const usersId = columnNamed(mysqlUsers, "id");
    const runAs = columnNamed(my.nextlyJobsMysql, "run_as_user_id");
    // The control: a lookup that found nothing would make both reads
    // `undefined` and the comparison below trivially true. An earlier version
    // of this test compared a property neither column has and passed against a
    // deliberately narrowed column for exactly that reason.
    expect(usersId).toBeDefined();
    expect(runAs).toBeDefined();

    // Compared as the RENDERED type rather than an internal field: that string
    // is what reaches the database, so it cannot agree while the DDL differs.
    expect(runAs?.getSQLType()).toBe(usersId?.getSQLType());
  });
});

describe("job states", () => {
  it("lists every state exactly once", () => {
    expect([...JOB_STATES]).toEqual([
      "pending",
      "running",
      "done",
      "failed",
      "cancelled",
    ]);
  });
});

describe("a person's marks on a job", () => {
  it("carry the cancel mark and the person actions on every dialect", () => {
    // Named rather than left to the set comparison: the runner reads the cancel
    // mark when it records an attempt, and three dialects that all dropped it
    // together would still agree.
    for (const table of [
      pg.nextlyJobsPg,
      my.nextlyJobsMysql,
      sl.nextlyJobsSqlite,
    ]) {
      expect(columnNames(table)).toContain(
        "cancelRequestedAt:cancel_requested_at"
      );
      expect(columnNames(table)).toContain("personActions:person_actions");
      expect(columnNames(table)).toContain(
        "releasedDedupeKey:released_dedupe_key"
      );
    }
  });
});

describe("a stuck recurring job's marks", () => {
  it("carry the four nullable columns on every dialect", () => {
    // Named rather than left to the set comparison: the runner keeps a stuck
    // job's report-once record in exactly these, and three dialects that all
    // dropped one together would still agree.
    for (const table of [
      pg.nextlyJobsPg,
      my.nextlyJobsMysql,
      sl.nextlyJobsSqlite,
    ]) {
      const names = columnNames(table);
      expect(names).toContain("errorFingerprint:error_fingerprint");
      expect(names).toContain("stuckSince:stuck_since");
      expect(names).toContain("alertedFingerprint:alerted_fingerprint");
      expect(names).toContain("alertedAt:alerted_at");
      // Nullable, so an older instance's insert, which names none of them,
      // still writes a row during a rolling deploy.
      for (const column of Object.values(table)) {
        if (!is(column, Column)) continue;
        if (
          [
            "error_fingerprint",
            "stuck_since",
            "alerted_fingerprint",
            "alerted_at",
          ].includes(column.name)
        ) {
          expect(column.notNull, column.name).toBe(false);
        }
      }
    }
  });
});

/**
 * Declaring the Drizzle tables does not create them. A core table reaches a
 * real database only if it is ALSO in the core schema snapshot and in
 * `CORE_TABLE_NAMES`, which is what db:sync and boot-apply read. Missing that
 * step fails in the least visible way available: the SQLite bootstrap DDL
 * still creates the table, so the feature works on one dialect and is absent
 * on the other two.
 */
describe("nextly_jobs is registered as a core table", () => {
  it("is named in CORE_TABLE_NAMES", () => {
    expect(CORE_TABLE_NAMES).toContain("nextly_jobs");
  });

  it.each(["postgresql", "mysql", "sqlite"] as const)(
    "appears in the %s core schema snapshot",
    dialect => {
      const names = getCoreSchema(dialect).tables.map(t => t.name);
      // The control: an empty snapshot would satisfy the assertion below by
      // absence and prove nothing about registration.
      expect(names.length).toBeGreaterThan(0);
      expect(names).toContain("nextly_jobs");
    }
  );
});
