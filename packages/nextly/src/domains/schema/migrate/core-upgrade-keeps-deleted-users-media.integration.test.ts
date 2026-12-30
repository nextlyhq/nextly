/**
 * An existing site's upgrade stops a user's deletion from deleting their
 * media and media folders, keeping every row and value, on every dialect.
 *
 * The database is one an earlier release made: the 0.45 fixture's exact
 * statements, replayed, so `media.uploaded_by` and `media_folders.created_by`
 * both cascade and the creator refuses an empty value. It holds two users'
 * media and folders, one user's folder holding the other's subfolder. Then
 * the core upgrade `nextly migrate` runs (and a development start and
 * `db:sync` run) changes the two delete rules to empty the column, and lets
 * the creator be empty:
 *
 * - every folder and file is still there, with every value it had;
 * - deleting a user row straight through SQL then keeps everything they
 *   made, the uploader and creator emptied;
 * - a second run has nothing left to change.
 *
 * And on SQLite, an upgrade stopped after its first statement changes
 * nothing (it runs in one transaction), and the next run finishes it. The
 * same stop on PostgreSQL leaves nothing either, and on MySQL each statement
 * commits as it runs and the next run finishes the rest; both are shown for
 * the core upgrade as a whole in `core-upgrade-finishes-after-a-stop`.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { createPool } from "mysql2";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  availableDialects,
  createScratchDatabase,
} from "../../../__tests__/helpers/fresh-database";
import { introspectLiveSnapshot } from "../pipeline/diff/introspect-live";

import { reconcileCore } from "./core-reconcile";
import { resolveDataLossConsent } from "./data-loss-consent";

/** What runs when the push checks the lock before a statement; set per test. */
const beforeStatement = vi.hoisted(() => ({
  hook: undefined as undefined | (() => Promise<void>),
}));

vi.mock("../pipeline/schema-lock", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../pipeline/schema-lock")>();
  return {
    ...actual,
    assertSchemaLockHeld: async () => {
      await beforeStatement.hook?.();
      await actual.assertSchemaLockHeld();
    },
  };
});

afterEach(() => {
  beforeStatement.hook = undefined;
});

/** The 0.45 upgrade also drops the retired access rules, which needs this. */
const CONSENT = resolveDataLossConsent({
  flag: "dynamic_collections.access_rules,dynamic_singles.access_rules",
});

/** The statements a 0.45 release made its core tables with, on `dialect`. */
function release045Statements(dialect: SupportedDialect): string[] {
  const file = dialect === "postgresql" ? "postgres" : dialect;
  const fixture = JSON.parse(
    readFileSync(
      join(
        __dirname,
        "../pipeline/__tests__/v1-golden/fixtures-045",
        `${file}.json`
      ),
      "utf-8"
    )
  ) as { statements: string[] };
  return fixture.statements;
}

/** One connection to a database the test made. */
interface Connection {
  db: unknown;
  /** Runs one statement; a SELECT answers its rows. */
  run(sql: string): Promise<Array<Record<string, unknown>>>;
  close(): Promise<void>;
}

/**
 * A 0.45 database on `dialect`, reached through `connect`, which opens a new
 * connection each time it is called (SQLite: a file, so a closed handle can be
 * reopened).
 */
async function with045Database(
  dialect: SupportedDialect,
  body: (connect: () => Promise<Connection>) => Promise<void>
): Promise<void> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "nextly-media-rules-"));
    const file = join(dir, "core.db");
    const connect = async (): Promise<Connection> => {
      const sqlite = new Database(file);
      // The rules under test are foreign keys, which SQLite enforces only
      // where a connection switches them on, as the product's adapter does.
      sqlite.pragma("foreign_keys = ON");
      return {
        db: drizzleSqlite({ client: sqlite }),
        run: async sql =>
          /^\s*(SELECT|PRAGMA)/i.test(sql)
            ? (sqlite.prepare(sql).all() as Array<Record<string, unknown>>)
            : (sqlite.prepare(sql).run(), []),
        close: async () => {
          if (sqlite.open) sqlite.close();
        },
      };
    };
    try {
      const setup = new Database(file);
      for (const statement of release045Statements(dialect)) {
        setup.exec(statement);
      }
      setup.close();
      await body(connect);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return;
  }

  const scratch = await createScratchDatabase(dialect, "nextly_media_rules");
  try {
    const connect = async (): Promise<Connection> => {
      if (dialect === "postgresql") {
        const pool = new Pool({ connectionString: scratch.url, max: 1 });
        return {
          db: drizzlePg({ client: pool }),
          run: async sql =>
            (await pool.query(sql)).rows as Array<Record<string, unknown>>,
          close: () => pool.end(),
        };
      }
      const pool = createPool({ uri: scratch.url, connectionLimit: 1 });
      return {
        db: drizzleMysql({ client: pool }),
        run: async sql => {
          const [rows] = (await pool.promise().query(sql)) as unknown as [
            unknown,
          ];
          return Array.isArray(rows)
            ? (rows as Array<Record<string, unknown>>)
            : [];
        },
        close: () => new Promise<void>(res => pool.end(() => res())),
      };
    };
    const setup = await connect();
    try {
      for (const statement of release045Statements(dialect)) {
        await setup.run(statement);
      }
    } finally {
      await setup.close();
    }
    await body(connect);
  } finally {
    await scratch.drop();
  }
}

/** Two users' folders and files, one user's folder holding the other's. */
async function storeTwoUsersLibraries(
  connection: Connection,
  dialect: SupportedDialect
): Promise<void> {
  // SQLite's 0.45 tables have no timestamp defaults; the others do.
  const stamps = dialect === "sqlite";
  const at = stamps ? ", 1700000000, 1700000000" : "";
  const userStamps = stamps ? ", created_at, updated_at" : "";
  for (const id of ["u-leaving", "u-staying"]) {
    await connection.run(
      `INSERT INTO users (id, email${userStamps}) VALUES ('${id}', '${id}@example.com'${at})`
    );
  }
  const folderStamps = stamps ? ", created_at, updated_at" : "";
  for (const [id, parent, creator] of [
    ["f-theirs", null, "u-leaving"],
    ["f-theirs-inner", "f-theirs", "u-leaving"],
    ["f-others-inside", "f-theirs", "u-staying"],
  ] as const) {
    await connection.run(
      `INSERT INTO media_folders (id, name, parent_id, created_by${folderStamps}) VALUES ('${id}', '${id} name', ${parent === null ? "NULL" : `'${parent}'`}, '${creator}'${at})`
    );
  }
  const mediaStamps = stamps ? ", uploaded_at, updated_at" : "";
  for (const [id, folder, uploader] of [
    ["m-theirs", "f-theirs", "u-leaving"],
    ["m-theirs-inner", "f-theirs-inner", "u-leaving"],
    ["m-others", "f-others-inside", "u-staying"],
    ["m-loose", null, "u-leaving"],
  ] as const) {
    await connection.run(
      `INSERT INTO media (id, filename, original_filename, mime_type, size, url, folder_id, uploaded_by${mediaStamps}) VALUES ('${id}', '${id}.pdf', '${id}.pdf', 'application/pdf', 7, '/uploads/${id}.pdf', ${folder === null ? "NULL" : `'${folder}'`}, '${uploader}'${at})`
    );
  }
}

/** Every folder and file, with every value the upgrade must keep. */
async function libraryOf(
  connection: Connection
): Promise<{ folders: unknown[]; media: unknown[] }> {
  return {
    folders: await connection.run(
      "SELECT id, name, parent_id, created_by FROM media_folders ORDER BY id"
    ),
    media: await connection.run(
      "SELECT id, filename, size, url, folder_id, uploaded_by FROM media ORDER BY id"
    ),
  };
}

/**
 * The two rules as the database holds them: each column's foreign-key delete
 * rule, and whether the creator may be empty.
 */
async function rulesOf(
  connection: Connection,
  dialect: SupportedDialect
): Promise<{
  uploader: string | undefined;
  creator: string | undefined;
  creatorMayBeEmpty: boolean | undefined;
}> {
  const live = await introspectLiveSnapshot(connection.db, dialect, [
    "media",
    "media_folders",
  ]);
  const table = (name: string) => live.tables.find(t => t.name === name);
  const ruleOf = (name: string, column: string) =>
    table(name)?.foreignKeys?.find(key => key.columns.includes(column))
      ?.onDelete;
  return {
    uploader: ruleOf("media", "uploaded_by"),
    creator: ruleOf("media_folders", "created_by"),
    creatorMayBeEmpty: table("media_folders")?.columns.find(
      column => column.name === "created_by"
    )?.nullable,
  };
}

const RULES_BEFORE = {
  uploader: "cascade",
  creator: "cascade",
  creatorMayBeEmpty: false,
};
const RULES_AFTER = {
  uploader: "set null",
  creator: "set null",
  creatorMayBeEmpty: true,
};

describe.each(availableDialects())(
  "a database an earlier release made, through the core upgrade (%s)",
  dialect => {
    it("changes both delete rules, keeps every folder and file, and a user's deletion then keeps theirs", async () => {
      await with045Database(dialect, async connect => {
        const connection = await connect();
        try {
          await storeTwoUsersLibraries(connection, dialect);
          // The control: the database really holds the old rules, so the
          // rules read afterwards were changed by the upgrade.
          expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
          const before = await libraryOf(connection);
          expect(before.folders).toHaveLength(3);
          expect(before.media).toHaveLength(4);

          await reconcileCore({
            db: connection.db,
            dialect,
            consent: CONSENT,
          });

          expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
          expect(await libraryOf(connection)).toEqual(before);

          // Deleted beneath every service, as a raw statement would.
          await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
          expect(
            await connection.run("SELECT id FROM users ORDER BY id")
          ).toEqual([{ id: "u-staying" }]);
          const emptied = (rows: unknown[], key: string) =>
            (rows as Array<Record<string, unknown>>).map(row => ({
              ...row,
              [key]: row[key] === "u-leaving" ? null : row[key],
            }));
          expect(await libraryOf(connection)).toEqual({
            folders: emptied(before.folders, "created_by"),
            media: emptied(before.media, "uploaded_by"),
          });

          // Nothing left to change.
          await expect(
            reconcileCore({ db: connection.db, dialect })
          ).resolves.toEqual({ changed: false });
        } finally {
          await connection.close();
        }
      });
    });
  }
);

describe("the same upgrade stopped after its first statement (sqlite)", () => {
  it("changes nothing, and the next run finishes it", async () => {
    await with045Database("sqlite", async connect => {
      const setup = await connect();
      await storeTwoUsersLibraries(setup, "sqlite");
      const before = await libraryOf(setup);
      await setup.close();

      // The first run: its database handle closed once the first statement
      // has run, as a killed process leaves it.
      const first = await connect();
      let checks = 0;
      beforeStatement.hook = async () => {
        checks += 1;
        if (checks === 2) await first.close();
      };
      await expect(
        reconcileCore({ db: first.db, dialect: "sqlite", consent: CONSENT })
      ).rejects.toThrow();
      beforeStatement.hook = undefined;
      expect(checks).toBeGreaterThanOrEqual(2);

      // Nothing changed: the old rules, and every folder and file.
      const between = await connect();
      try {
        expect(await rulesOf(between, "sqlite")).toEqual(RULES_BEFORE);
        expect(await libraryOf(between)).toEqual(before);
      } finally {
        await between.close();
      }

      // The next run finishes it, keeping every row.
      const second = await connect();
      try {
        await reconcileCore({
          db: second.db,
          dialect: "sqlite",
          consent: CONSENT,
        });
        expect(await rulesOf(second, "sqlite")).toEqual(RULES_AFTER);
        expect(await libraryOf(second)).toEqual(before);
      } finally {
        await second.close();
      }
    });
  });
});
