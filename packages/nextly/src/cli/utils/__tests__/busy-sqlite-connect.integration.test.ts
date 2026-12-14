/**
 * A command that opens a SQLite file another connection holds says the database is busy, not that
 * it could not be reached, and the open leaves the file's journal mode as it found it.
 *
 * Each case holds a real file from a second connection in this process (SQLite's locks are taken on
 * the file, so a connection here holds them against the CLI's own as another process's would), and
 * checks that the hold is real before the open: a holder that held nothing would let every case
 * pass by never reaching the busy path.
 *
 * - An exclusive holder keeps every connection from reading, so the CLI's open fails whatever it
 *   does at connect, in a real run and in a dry run's read-only open alike. That failure is the
 *   busy database the commands must name, once the adapter's busy timeout has run out, and only
 *   once: the open does not try again.
 * - A reader, or a writer that has not committed yet, keeps no one else from reading. An open that
 *   changes nothing about the file goes through; the only connect step that meets them is a switch
 *   of the file's journal mode, which the CLI has no business making on a file whose mode the app
 *   chose.
 * - The commands are run as a shell runs them, in a process of their own, for the exit status and
 *   what is printed.
 *
 * SQLite only: PostgreSQL and MySQL have no file to hold, and their connect failures keep their
 * code (`adapter-open-failure.test.ts`).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SqliteAdapter } from "@nextlyhq/adapter-sqlite";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetEnvCache } from "../../../shared/lib/env";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";
import { createCliAdapter, openDryRunAdapter } from "../adapter";

/** A table of this file's own, so the database is a real file with a schema before any command. */
const MARKER = "bsc_marker";

/**
 * How long the SQLite adapter's open waits for a file another connection holds: its own default
 * busy timeout, since the CLI sets none of its own.
 */
const BUSY_TIMEOUT_MS = 5_000;

/** No collections, so a real `migrate` has no migration to ask for and still writes its own tables. */
const CONFIG = `export default {
  db: { migrationsDir: "./migrations" },
};
`;

const dirs: string[] = [];
const open: Database.Database[] = [];

afterEach(() => {
  _resetEnvCache();
  for (const db of open.splice(0)) {
    try {
      if (db.inTransaction) db.exec("rollback");
    } finally {
      db.close();
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nextly-busy-sqlite-"));
  dirs.push(dir);
  return dir;
}

/** A SQLite file in `mode` (SQLite's own journal mode names), holding one table. */
function databaseFile(mode: "delete" | "wal"): string {
  const file = join(tempDir(), "app.db");
  const db = new Database(file);
  try {
    db.pragma(`journal_mode = ${mode}`);
    db.exec(`create table ${MARKER} (id integer primary key)`);
  } finally {
    db.close();
  }
  return file;
}

/** The journal mode the file is in, read by a connection of its own. */
function journalMode(file: string): string {
  const db = new Database(file, { readonly: true });
  try {
    return String(db.pragma("journal_mode", { simple: true }));
  } finally {
    db.close();
  }
}

/** How many tables the file has, read by a connection of its own. */
function tableCount(file: string): number {
  const db = new Database(file, { readonly: true });
  try {
    const row = db
      .prepare("select count(*) as n from sqlite_master where type = 'table'")
      .get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

type Hold = "exclusive" | "immediate" | "read";

/**
 * A second connection holding `file` as `hold` says, until the test ends: an exclusive
 * transaction, a write transaction that has not committed, or a read transaction with its
 * snapshot taken.
 */
function holdFile(file: string, hold: Hold): Database.Database {
  const holder = new Database(file, { timeout: 0 });
  open.push(holder);
  if (hold === "exclusive") holder.exec("begin exclusive");
  if (hold === "immediate") holder.exec("begin immediate");
  if (hold === "read") {
    holder.exec("begin");
    holder.prepare(`select count(*) from ${MARKER}`).get();
  }
  return holder;
}

/**
 * Whether a connection that waits for nothing can do `what` on `file` now: the check that a hold
 * is real, made the way SQLite reports a busy file.
 */
function blocked(file: string, what: "read" | "write"): boolean {
  const probe = new Database(file, { timeout: 0 });
  try {
    if (what === "read") probe.prepare(`select count(*) from ${MARKER}`).get();
    else probe.exec(`begin immediate; rollback`);
    return false;
  } catch (error) {
    if ((error as { code?: unknown }).code === "SQLITE_BUSY") return true;
    throw error;
  } finally {
    probe.close();
  }
}

/** What an open of `file` ended with: the error it was refused with, or undefined. */
async function openFailure(
  file: string,
  how: "real" | "dry run"
): Promise<unknown> {
  const options = { dialect: "sqlite" as const, databaseUrl: `file:${file}` };
  try {
    const opened =
      how === "real"
        ? await createCliAdapter(options)
        : await openDryRunAdapter(options);
    if (!("missing" in opened)) await opened.disconnect();
    return undefined;
  } catch (error) {
    return error;
  }
}

/** The parts of a busy refusal a person reads, and the advice that would be wrong for it. */
function expectBusy(error: unknown): void {
  expect(error).toMatchObject({ code: "DATABASE_FILE_BUSY" });
  const { next } = error as { next?: unknown };
  expect(typeof next).toBe("string");
  // Nothing about the database's address is wrong: it answered, and was busy.
  expect(String(next)).not.toMatch(/host, port/);
  expect(String(next)).toMatch(/again/i);
}

describe("an open of a SQLite file another connection holds exclusively", () => {
  it.each(["real", "dry run"] as const)(
    "is refused as busy in a %s, not as unreachable, after one wait of the busy timeout",
    async how => {
      // An open of a file nobody holds first, so the time below is the busy open's alone, not the
      // first load of the adapter's code.
      expect(await openFailure(databaseFile("delete"), how)).toBeUndefined();
      const file = databaseFile("delete");
      holdFile(file, "exclusive");
      expect(blocked(file, "read")).toBe(true);

      // Every connect of a SQLite adapter, counted from here on: the busy open's alone.
      const connects = vi.spyOn(SqliteAdapter.prototype, "connect");
      try {
        const started = performance.now();
        expectBusy(await openFailure(file, how));
        const waited = performance.now() - started;

        // It waited for the holder, as the adapter's busy timeout says to. A clock bounds only
        // that much: load makes a wait longer, never shorter.
        expect(waited).toBeGreaterThanOrEqual(BUSY_TIMEOUT_MS * 0.9);
        // And it connected once: an open that tried the file again before refusing would have
        // connected a second time.
        expect(connects).toHaveBeenCalledTimes(1);
      } finally {
        connects.mockRestore();
      }
    },
    30_000
  );
});

describe.each(["read", "immediate"] as const)(
  "a real open of a SQLite file not in WAL, with a %s transaction held on it",
  hold => {
    it("opens, and leaves the file's journal mode as it was", async () => {
      const file = databaseFile("delete");
      holdFile(file, hold);
      // A reader still reads past this hold; a writer would wait for it.
      expect(blocked(file, "read")).toBe(false);
      if (hold === "immediate") expect(blocked(file, "write")).toBe(true);

      expect(await openFailure(file, "real")).toBeUndefined();
      expect(journalMode(file)).toBe("delete");
    }, 30_000);
  }
);

describe("a real open with nobody else on the file", () => {
  /** Opens a file in `mode` with nobody else on it, and checks the mode it is left in. */
  async function opensLeaving(mode: "delete" | "wal"): Promise<void> {
    const file = databaseFile(mode);
    expect(journalMode(file)).toBe(mode);

    expect(await openFailure(file, "real")).toBeUndefined();
    expect(journalMode(file)).toBe(mode);
  }

  it(
    "leaves a file in wal mode in that mode",
    () => opensLeaving("wal"),
    30_000
  );

  it(
    "leaves a file in delete mode in that mode",
    () => opensLeaving("delete"),
    30_000
  );
});

describe("the commands, run as a shell runs them, on a SQLite file", () => {
  /** A project with a configuration and an empty migrations folder. */
  function project(): string {
    const dir = tempDir();
    writeFileSync(join(dir, "nextly.config.ts"), CONFIG);
    mkdirSync(join(dir, "migrations"));
    return dir;
  }

  /** `nextly <args>` in a project of its own, against `file`. */
  function nextly(file: string, args: string[]) {
    return runNextly(args, project(), {
      NODE_ENV: undefined,
      CI: undefined,
      DB_DIALECT: "sqlite",
      DATABASE_URL: `file:${file}`,
      NEXTLY_SECRET: randomBytes(32).toString("hex"),
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
  }

  it.each([["migrate"], ["migrate --dry-run"], ["db:sync --dry-run"]])(
    "`nextly %s` exits 1 naming a busy database while another connection holds it exclusively",
    async command => {
      const file = databaseFile("delete");
      holdFile(file, "exclusive");
      expect(blocked(file, "read")).toBe(true);

      const run = await nextly(file, command.split(" "));

      expect(run.status, run.stderr).toBe(1);
      expect(run.stderr).toContain("DATABASE_FILE_BUSY");
      expect(run.stderr).not.toContain("DATABASE_UNREACHABLE");
    },
    NEXTLY_RUN_TIMEOUT + 30_000
  );

  it(
    "`nextly migrate` leaves a file not in WAL out of WAL, having written to it",
    async () => {
      const file = databaseFile("delete");
      const before = tableCount(file);

      const run = await nextly(file, ["migrate"]);

      // The run reached the file and wrote to it, so the mode below is the run's doing.
      expect(run.status, run.stderr).toBe(0);
      expect(tableCount(file)).toBeGreaterThan(before);
      expect(journalMode(file)).toBe("delete");
    },
    NEXTLY_RUN_TIMEOUT + 30_000
  );
});
