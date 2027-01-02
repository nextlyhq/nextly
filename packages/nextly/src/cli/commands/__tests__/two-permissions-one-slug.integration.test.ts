/**
 * Two declared permissions with one slug between them, met by the commands as
 * processes of their own, reading the project's files from disk.
 * `migrate:create` and `migrate:check` refuse them, naming both and who
 * declares them, with nothing written. `migrate`, on a site whose migrations
 * came before, applies them, and names the two where it adds the permissions.
 */
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { createAdapter } from "../../../database/factory";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

interface Permission {
  action: string;
  resource: string;
}

const FIRST: Permission = { action: "export-data", resource: "reports" };
const SECOND: Permission = { action: "export", resource: "data-reports" };
const RENAMED: Permission = { action: "export", resource: "raw-reports" };
const REFUSAL =
  'Two permissions would both be stored as "export-data-reports": "export-data" on "reports" (declared by the app) and "export" on "data-reports" (declared by the app).';

describe.each(getConfiguredTestDialects())(
  "two permissions with one slug (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-one-slug-"));
      mkdirSync(join(dir, "migrations"));
      if (dialect === "sqlite") {
        url = `file:${join(dir, "app.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_slugs");
        url = scratch.url;
        drop = scratch.drop;
      }
    }, 120_000);

    afterEach(async () => {
      await drop();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    });

    const declare = (...permissions: Permission[]) =>
      writeFileSync(
        join(dir, "nextly.config.ts"),
        `export default ${JSON.stringify({
          collections: [
            { slug: "posts", fields: [{ name: "title", type: "text" }] },
          ],
          permissions,
          db: { migrationsDir: "./migrations" },
        })};\n`
      );

    const run = async (...args: string[]) => {
      const done = await runNextly(args, dir, {
        DB_DIALECT: dialect,
        DATABASE_URL: url,
        NEXTLY_SECRET: "test-secret-must-be-at-least-32-characters-long!!",
        NODE_ENV: "production",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        NO_COLOR: "1",
      });
      return { status: done.status, said: done.stdout + done.stderr };
    };
    const succeeds = async (...args: string[]) => {
      const { status, said } = await run(...args);
      expect(status, said).toBe(0);
    };

    /** The migrations' folder, each file with what it holds. */
    const files = (at = join(dir, "migrations")): Record<string, string> =>
      Object.fromEntries(
        readdirSync(at, { recursive: true, withFileTypes: true })
          .filter(entry => entry.isFile())
          .map(entry => join(entry.parentPath, entry.name))
          .sort()
          .map(file => [file, readFileSync(file, "utf8")])
      );

    const query = async <T>(sql: string): Promise<T[]> => {
      const adapter = (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as DrizzleAdapter;
      try {
        return await adapter.executeQuery<T>(sql);
      } finally {
        await adapter.disconnect();
      }
    };
    const named = (rows: Permission[]) =>
      rows
        .filter(row => row.resource.endsWith("reports"))
        .map(row => `${row.action} ${row.resource}`)
        .sort();

    /** The reports' permissions the database holds, as "action resource". */
    const stored = async () =>
      named(await query("SELECT action, resource FROM permissions"));
    /** Those the site's own role holds: a preset's are set anew by each `migrate`. */
    const held = async () =>
      named(
        await query(
          "SELECT p.action, p.resource FROM permissions p JOIN role_permissions g ON g.permission_id = p.id JOIN roles r ON r.id = g.role_id WHERE r.slug = 'reporters'"
        )
      );
    const NOW = dialect === "sqlite" ? "0" : "CURRENT_TIMESTAMP";
    const makeRole = () =>
      query(
        `INSERT INTO roles (id, name, slug, level, is_system, created_at, updated_at) VALUES ('reporters', 'Reporters', 'reporters', 10, ${dialect === "sqlite" ? "0" : "FALSE"}, ${NOW}, ${NOW})`
      );
    const giveToRole = ({ action, resource }: Permission) =>
      query(
        `INSERT INTO role_permissions (id, role_id, permission_id, created_at) SELECT 'given-${action}', 'reporters', p.id, ${NOW} FROM permissions p WHERE p.action = '${action}' AND p.resource = '${resource}'`
      );

    it(
      "are refused before a migration is written, and planned once one is renamed",
      async () => {
        declare(FIRST);
        await succeeds("migrate:create", "--name", "first");
        await succeeds("migrate");
        const before = files();

        declare(FIRST, SECOND);
        const created = await run("migrate:create", "--name", "second");
        expect(created.status, created.said).toBe(1);
        expect(created.said).toContain(REFUSAL);
        // A finding of the check, not a check that could not run.
        const checked = await run("migrate:check");
        expect(checked.status, checked.said).toBe(2);
        expect(checked.said).toContain(REFUSAL);
        expect(files()).toEqual(before);

        declare(FIRST, RENAMED);
        await succeeds("migrate:create", "--name", "second");
        await succeeds("migrate:check");
        await succeeds("migrate");
        expect(await stored()).toEqual([
          "export raw-reports",
          "export-data reports",
        ]);
      },
      NEXTLY_RUN_TIMEOUT * 8
    );

    it(
      "leave a role the old permission when it is renamed, until it is given the new one",
      async () => {
        const OURS: Permission = { action: "export-raw", resource: "reports" };
        declare(FIRST);
        await succeeds("migrate:create", "--name", "first");
        await succeeds("migrate");
        await makeRole();
        await giveToRole(FIRST);
        expect(await held()).toEqual(["export-data reports"]);

        // As the refusal of the two says: the app's own, under another action.
        declare(OURS, SECOND);
        await succeeds("migrate:create", "--name", "renamed");
        await succeeds("migrate");
        expect(await held()).toEqual(["export-data reports"]);
        // The old one's name is still taken, so the other waits for it.
        expect(await stored()).toEqual([
          "export-data reports",
          "export-raw reports",
        ]);

        await giveToRole(OURS);
        await succeeds("users", "create-admin", "--email", "owner@example.com");
        await succeeds("permissions:cleanup", "--accept-data-loss");
        await succeeds("migrate");
        expect(await held()).toEqual(["export-raw reports"]);
        expect(await stored()).toEqual([
          "export data-reports",
          "export-raw reports",
        ]);
      },
      NEXTLY_RUN_TIMEOUT * 8
    );

    it(
      "are named by migrate where its migrations are written already, once those are applied",
      async () => {
        // The record keeps one owner's permissions by slug, so the pair owes no migration.
        declare(SECOND);
        await succeeds("migrate:create", "--name", "first");
        declare(FIRST, SECOND);
        for (let time = 0; time < 2; time += 1) {
          const { status, said } = await run("migrate");
          expect(status, said).toBe(1);
          expect(said).toContain(
            'its slug, "export-data-reports", is also that of'
          );
          expect(said).not.toContain("did not expect");
          expect(await stored()).toHaveLength(1);
        }
      },
      NEXTLY_RUN_TIMEOUT * 4
    );
  }
);
