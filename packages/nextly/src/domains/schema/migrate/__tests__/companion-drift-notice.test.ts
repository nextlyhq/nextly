/**
 * What a run says of a migration file with no snapshot as it applies it
 * (`warnOfSnapshotlessFile`), on a database set up before the run and on one
 * the run's own development start found empty and set up moments before.
 *
 * What separates the correct notice from a plausibly broken one: a companion
 * file whose translations table could not be checked is said to be on a
 * database with a history, where the table may have drifted, and is not on a
 * new one, where the start made every table itself; a file written by hand is
 * named on both, since that it has nothing to be checked against is the
 * file's, not the database's; and a checked file is never named. Dropping
 * every notice on a new database, or none, fails one of these.
 *
 * The same notice on an existing migration history, through the real
 * command on every dialect, is `cli/commands/__tests__/companion-drift-check.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import {
  forgetNewDatabaseAtStart,
  recordNewDatabaseAtStart,
} from "../../../../init/new-database-at-start";
import {
  checkCompanionFiles,
  type CompanionCheck,
  warnOfSnapshotlessFile,
} from "../companion-drift";

const UNCHECKED = "20261201_000000_001_create_localization_pages";
const CHECKED = "20261201_000000_002_create_localization_forms";
const BY_HAND = "20261201_000000_003_fix_by_hand";
const WHY =
  "the translations table pages_locales is already there, and no applied migration file records it";

/** Every notice said of `filename`, the check saying the database is new or not, or nothing. */
function said(filename: string, newDatabase?: boolean): string[] {
  const check: CompanionCheck = {
    checked: new Set([CHECKED]),
    unchecked: new Map([[UNCHECKED, WHY]]),
    ...(newDatabase === undefined ? {} : { newDatabase }),
  };
  const warn = vi.fn<(message: string) => void>();
  warnOfSnapshotlessFile(warn, `${filename}.sql`, check);
  return warn.mock.calls.map(([message]) => message);
}

describe("the notice of a file applied with no snapshot", () => {
  it("names a companion file whose table could not be checked, on a database set up before the run", () => {
    expect(said(UNCHECKED, false)).toEqual([
      `${UNCHECKED}.sql is applied without a drift check: ${WHY}.`,
    ]);
    // A check that says nothing of it is one on a database set up before the run, as every check
    // `nextly migrate` makes is.
    expect(said(UNCHECKED)).toEqual([
      `${UNCHECKED}.sql is applied without a drift check: ${WHY}.`,
    ]);
  });

  it("says nothing of it on a database the run's start set up moments before", () => {
    expect(said(UNCHECKED, true)).toEqual([]);
  });

  it("names a file written by hand on either database", () => {
    const notice = `No snapshot for ${BY_HAND}.sql; applying verbatim without drift checks.`;
    expect(said(BY_HAND, false)).toEqual([notice]);
    expect(said(BY_HAND, true)).toEqual([notice]);
  });

  it("never names a companion file whose table was checked", () => {
    expect(said(CHECKED, false)).toEqual([]);
    expect(said(CHECKED, true)).toEqual([]);
  });
});

describe("the check a run's notices read", () => {
  // A run with no companion file to judge reads no table, so the check is
  // made without a database: what is asserted is only what it carries.
  const judgeNothing = (adapter?: object) =>
    checkCompanionFiles({
      db: undefined,
      dialect: "sqlite",
      applied: [],
      pending: [],
      runs: new Set(),
      snapshotOf: async () => null,
      ...(adapter === undefined ? {} : { adapter }),
    });

  it("says the database is new for a run on the adapter of a start that set it up, until that start forgets it", async () => {
    const adapter = {};
    recordNewDatabaseAtStart(adapter, true);
    try {
      expect((await judgeNothing(adapter)).newDatabase).toBe(true);
    } finally {
      forgetNewDatabaseAtStart(adapter);
    }
    expect((await judgeNothing(adapter)).newDatabase).toBeUndefined();
  });

  it("says nothing of it for a start that found its database set up, another adapter, or none", async () => {
    const setUp = {};
    recordNewDatabaseAtStart(setUp, false);
    expect((await judgeNothing(setUp)).newDatabase).toBeUndefined();
    const started = {};
    recordNewDatabaseAtStart(started, true);
    try {
      expect((await judgeNothing({})).newDatabase).toBeUndefined();
      expect((await judgeNothing()).newDatabase).toBeUndefined();
    } finally {
      forgetNewDatabaseAtStart(started);
    }
  });
});
