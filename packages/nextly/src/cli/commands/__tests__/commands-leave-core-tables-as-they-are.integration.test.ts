/**
 * A command that starts the site to do its work leaves Nextly's own tables as it finds them.
 *
 * The command line runs in development mode unless it is told otherwise, so `NODE_ENV` cannot tell
 * a development start from a command run against a live database `nextly migrate` has not brought up
 * to date. `trash list`, `media reindex-usage` and `plugins install` each register the whole site,
 * and are run here as a shell runs them, with `NODE_ENV` unset, on a database that is behind.
 *
 * Each does its work, which shows it started the site, and says what the database lacks.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ALL_LATER_ONES,
  coreChangesRecorded,
  laterOnesMissing,
  setBack,
} from "../../../__tests__/helpers/core-tables-behind";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import type { TestNextly } from "../../../plugins/test-nextly";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../__tests__/helpers/local-people";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

// Per-language storage, the layout every installation has, in the runs below too.
perLanguageStorageSuite();

const CONFIG = `export default {
  collections: [{ slug: "posts", fields: [{ name: "title", type: "text" }] }],
  plugins: [PLUGINS],
};
`;
const PLUGIN = `{
  name: "@test/greets", version: "1.0.0", nextly: ">=0.0.0",
  onInstall() { console.log("greeted by the plugin"); },
}`;

describe.each(LOCK_DIALECTS)(
  "a command on a database that is behind (%s)",
  dialect => {
    let world: LockWorld;
    let beside: DrizzleAdapter;
    let project: string;

    const configure = (plugins: string) =>
      writeFileSync(
        join(project, "nextly.config.ts"),
        CONFIG.replace("PLUGINS", plugins)
      );
    const nextly = async (args: string[]) => {
      const run = await runNextly(args, project, {
        NODE_ENV: undefined,
        CI: undefined,
        DB_DIALECT: dialect,
        DATABASE_URL: dialect === "sqlite" ? `file:${world.url}` : world.url,
        NEXTLY_SECRET: randomBytes(32).toString("hex"),
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      });
      return { ...run, all: run.stdout + run.stderr };
    };

    beforeAll(async () => {
      world = await lockWorld(dialect, { fresh: true });
      project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-commands-")));
      configure("");
      const made = await nextly(["db:sync"]);
      expect(made.status, made.all).toBe(0);
      beside = await world.connect();
      // The person the command line acts as.
      const people = { adapter: beside } as unknown as TestNextly;
      await account(people, "owner", "Owner", minute(1));
      await makeSuperAdmin(people, "owner");
    }, 2 * NEXTLY_RUN_TIMEOUT);

    // Behind again for each, whatever the command before it did.
    beforeEach(async () => {
      if ((await laterOnesMissing(beside)).length === 0) await setBack(beside);
      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
    });

    afterAll(async () => {
      await beside?.disconnect();
      if (project !== undefined)
        rmSync(project, { recursive: true, force: true });
      await world?.dispose();
    }, 60_000);

    it.each([
      ["trash list", ["trash", "list"], "", /trash/i],
      ["media reindex-usage", ["media", "reindex-usage"], "", /Read 0 doc/],
      [
        "plugins install",
        ["plugins", "install", "@test/greets"],
        PLUGIN,
        /greeted by the plugin/,
      ],
    ])(
      "nextly %s changes none of Nextly's own tables",
      async (_name, args, plugins, worked) => {
        configure(plugins);

        const recorded = await coreChangesRecorded(beside);
        const run = await nextly(args);

        expect(run.status, run.all).toBe(0);
        expect(run.all).toMatch(worked);
        expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
        expect(await coreChangesRecorded(beside)).toBe(recorded);
        expect(run.all).toContain("missing columns this version of Nextly");
      },
      NEXTLY_RUN_TIMEOUT
    );
  }
);
