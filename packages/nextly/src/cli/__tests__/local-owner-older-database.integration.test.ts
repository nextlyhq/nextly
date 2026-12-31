/**
 * A database on this machine from before `users.deactivated_at` can be brought up to date.
 *
 * Every command first looks up the person it acts as, `nextly migrate` too, and so before it has
 * added a column that person's row has gained since. The look-up reads what the table has: where
 * it lacks that column, nobody can have been deactivated through it. Any other fault of the read
 * still ends the command, before it changes anything.
 *
 * The real commands, in a project folder, on every configured database.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { createAdapter } from "../../database/factory";
import { liveColumnNames } from "../../domains/schema/pipeline/diff/introspect-live";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";

import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

describe.each(getConfiguredTestDialects())(
  "a database from before an account's deactivation was dated (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-older-people-"));
      mkdirSync(join(dir, "migrations"));
      writeFileSync(
        join(dir, "nextly.config.ts"),
        `export default ${JSON.stringify({
          collections: [
            { slug: "posts", fields: [{ name: "title", type: "text" }] },
          ],
          db: { migrationsDir: "./migrations" },
        })};\n`
      );
      if (dialect === "sqlite") {
        url = `file:${join(dir, "app.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_older");
        url = scratch.url;
        drop = scratch.drop;
      }
    }, 120_000);

    afterEach(async () => {
      await drop();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    });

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
      expect(status, `${args.join(" ")}: ${said}`).toBe(0);
      return said;
    };

    /** Runs `work` on a connection of its own. */
    const connected = async <T>(
      work: (adapter: DrizzleAdapter) => Promise<T>
    ): Promise<T> => {
      const adapter = (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as DrizzleAdapter;
      try {
        return await work(adapter);
      } finally {
        await adapter.disconnect();
      }
    };
    const hasDeactivation = () =>
      connected(async adapter =>
        (await liveColumnNames(adapter.getDrizzle(), dialect, ["users"]))
          .get("users")
          ?.has("deactivated_at")
      );

    /** A site with an administrator, its `users` table then without `column`. */
    const siteWithout = async (column: string) => {
      await succeeds("migrate:create", "--name", "first");
      await succeeds("migrate");
      await succeeds(
        "users",
        "create-admin",
        "--email",
        "owner@example.com",
        "--name",
        "Olive Owner"
      );
      await connected(adapter =>
        adapter.executeQuery(`ALTER TABLE users DROP COLUMN ${column}`)
      );
    };

    it(
      "is read, planned and migrated as its administrator, and has the column then",
      async () => {
        await siteWithout("deactivated_at");
        expect(await hasDeactivation()).toBe(false);

        const status = await run("migrate:status");
        expect(status.said).not.toContain("deactivated_at");
        expect(status.said).not.toContain("UNEXPECTED_ERROR");
        await succeeds("migrate", "--dry-run");
        expect(await hasDeactivation()).toBe(false);
        // Someone it acts as, not no one: the rule still finds the administrator.
        expect(await succeeds("whoami")).toContain("Olive Owner");

        await succeeds("migrate");
        expect(await hasDeactivation()).toBe(true);
        expect(await succeeds("whoami")).toContain("Olive Owner");
      },
      NEXTLY_RUN_TIMEOUT * 9
    );

    it(
      "still ends the command where the person can't be read for another reason",
      async () => {
        await siteWithout("name");
        for (const words of [["migrate"], ["migrate", "--dry-run"]]) {
          const { status, said } = await run(...words);
          expect(status, said).not.toBe(0);
          expect(said).toMatch(/users.{0,3}name/);
        }
      },
      NEXTLY_RUN_TIMEOUT * 6
    );
  }
);
