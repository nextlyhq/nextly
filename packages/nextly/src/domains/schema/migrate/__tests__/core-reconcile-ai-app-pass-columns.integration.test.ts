/**
 * What a person allowed an AI app and the plugin that issued its pass reach
 * an existing database through `migrateCore`, the core of `nextly migrate`
 * and of both boot paths.
 *
 * The existing database is the current core schema without the two columns,
 * holding a CLI sign-in and an AI-app pass written before they existed. The
 * migrate adds them and rewrites no row: both read as they did, with nothing
 * in the new columns, and a second run changes nothing. An issuer is then
 * compared byte for byte, letter case and trailing spaces included, since on
 * MySQL the column's type decides that and the migrate is what gives an
 * existing database that type.
 *
 * Runs on every dialect with a database in this run, since the push that adds
 * the columns is a different implementation per dialect.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import {
  availableDialects,
  withFreshDatabase,
  type FreshDatabase,
} from "../../../../__tests__/helpers/fresh-database";
import {
  migrateFresh,
  noMigrationsDir,
} from "../../../../__tests__/helpers/migrate-core";
import { CLI_CREDENTIALS_TABLE } from "../../../../schemas/cli-credentials";

const ADDED_COLUMNS = ["ceiling", "issued_by"];
const PERSON_ID = "pass-columns-person";
const PLUGIN = "@acme/ai-door";

interface Db {
  select: () => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
  insert: (table: unknown) => {
    values: (row: Record<string, unknown>) => Promise<unknown>;
  };
  update: (table: unknown) => {
    set: (row: Record<string, unknown>) => {
      where: (cond: unknown) => Promise<unknown>;
    };
  };
}

/** A credential as the release before wrote it, naming only its columns. */
async function insertEarlierRow(
  fresh: FreshDatabase,
  row: Record<string, string | number>
): Promise<void> {
  const values = Object.values(row).map(value =>
    typeof value === "number" ? String(value) : `'${value}'`
  );
  await fresh.exec(
    `INSERT INTO ${CLI_CREDENTIALS_TABLE} (${Object.keys(row).join(", ")}) VALUES (${values.join(", ")})`
  );
}

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-apc-");
afterAll(remove);

describe.each(availableDialects())(
  "the AI-app pass's ceiling and issuer through nextly migrate (%s)",
  dialect => {
    it("adds both to a table without them, keeps its rows with neither, and plans nothing on a second run", async () => {
      await withFreshDatabase(dialect, "nextly_apc_existing", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        // The premise: a fresh database has both, so their absence below is
        // the earlier shape and not a name this test misspells.
        expect(await fresh.columnsOf(CLI_CREDENTIALS_TABLE)).toEqual(
          expect.arrayContaining(ADDED_COLUMNS)
        );
        for (const column of ADDED_COLUMNS) {
          await fresh.exec(
            `ALTER TABLE ${CLI_CREDENTIALS_TABLE} DROP COLUMN ${column}`
          );
        }
        const earlier = await fresh.columnsOf(CLI_CREDENTIALS_TABLE);
        for (const column of ADDED_COLUMNS) {
          expect(earlier).not.toContain(column);
        }

        const db = fresh.db as unknown as Db;
        const { users, nextlyCliCredentials: credentials } =
          fresh.tables as unknown as {
            users: unknown;
            nextlyCliCredentials: { id: unknown; issuedBy: unknown };
          };
        await db.insert(users).values({
          id: PERSON_ID,
          email: "pass-columns@example.com",
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        await insertEarlierRow(fresh, {
          id: "earlier-sign-in",
          purpose: "cli-sign-in",
          user_id: PERSON_ID,
          family_id: "earlier-sign-in",
          door: "command",
          created_at: 1,
          ends_at: 2,
        });
        await insertEarlierRow(fresh, {
          id: "earlier-pass",
          purpose: "ai-app-pass",
          user_id: PERSON_ID,
          family_id: "earlier-pass",
          door: "ai-app",
          created_at: 1,
          ends_at: 2,
          connection_id: "earlier-connection",
          allowed_by_roles: "[]",
          audience: "https://site.example/admin/api/mcp",
          client_id: "https://app.example/oauth/client.json",
          scope: "content:read",
        });

        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);

        expect(await fresh.columnsOf(CLI_CREDENTIALS_TABLE)).toEqual(
          expect.arrayContaining(ADDED_COLUMNS)
        );
        const rowOf = async (id: string) =>
          (
            await db
              .select()
              .from(credentials)
              .where(eq(credentials.id as never, id))
          )[0];
        expect(await rowOf("earlier-sign-in")).toMatchObject({
          purpose: "cli-sign-in",
          userId: PERSON_ID,
          ceiling: null,
          issuedBy: null,
        });
        expect(await rowOf("earlier-pass")).toMatchObject({
          purpose: "ai-app-pass",
          clientId: "https://app.example/oauth/client.json",
          scope: "content:read",
          ceiling: null,
          issuedBy: null,
        });

        await db
          .update(credentials)
          .set({ issuedBy: PLUGIN })
          .where(eq(credentials.id as never, "earlier-pass"));
        const issuedBy = async (plugin: string) =>
          (
            await db
              .select()
              .from(credentials)
              .where(eq(credentials.issuedBy as never, plugin))
          ).map(row => row.id);
        expect(await issuedBy(PLUGIN.toUpperCase())).toEqual([]);
        expect(await issuedBy(`${PLUGIN} `)).toEqual([]);
        // The control: its exact name finds the pass.
        expect(await issuedBy(PLUGIN)).toEqual(["earlier-pass"]);

        // Nothing left to add.
        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
      });
    }, 180_000);
  }
);
