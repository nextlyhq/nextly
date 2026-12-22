/**
 * `nextly commands --json`, as a shell runs it, lists a plugin's operations
 * from its declaration while the database the environment names cannot be
 * reached, and drops them once the plugin is turned off or taken out of the
 * configuration: one fixture project, its configuration rewritten between
 * runs, each run a process of its own.
 *
 * What separates a correct listing from a plausible broken one: a listing that
 * starts the site, or opens its database, fails while the database is away; a
 * listing of core's operations alone lacks the plugin's; one that ignores the
 * plugin's `enabled` keeps them once it is turned off.
 */
import { rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { definedConfigProject } from "../../cli/__tests__/helpers/defined-config-project";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../cli/__tests__/helpers/run-nextly";

const SOURCE = fileURLToPath(new URL("../../", import.meta.url));

/** The fixture plugin's name. */
const PLUGIN = "@acme/plugin-archive";

/**
 * The project's configuration, with the fixture plugin listed as `listed`
 * says: on, turned off, or not at all.
 */
function configWith(listed: "on" | "off" | "removed"): string {
  const plugins =
    listed === "removed"
      ? "[]"
      : listed === "off"
        ? "[{ ...archive, enabled: false }]"
        : "[archive]";
  return `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(join(SOURCE, "collections/config/define-config.ts"))};
import { defineCollection, text } from ${JSON.stringify(join(SOURCE, "config.ts"))};
import { definePlugin } from ${JSON.stringify(join(SOURCE, "plugins/define-plugin.ts"))};

const effects = { destroys: false, idempotent: true, outside: false, spendsAi: false };

const archive = definePlugin({
  name: ${JSON.stringify(PLUGIN)},
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [defineCollection({ slug: "archives", fields: [text({ name: "title" })] })],
    operations: [
      {
        id: "archives.export",
        version: 1,
        command: ["archives", "export"],
        aliases: [],
        summary: "Export the archives",
        description: "Lists every archive the person may read. Changes nothing.",
        input: z.object({}),
        output: z.object({ titles: z.array(z.string()) }),
        level: "read",
        effects,
        doors: ["local", "site"],
        permission: { kind: "permission", name: "read-archives" },
        dryRun: false,
        long: false,
        examples: [{ summary: "Every archive", input: {} }],
        exitCodes: [],
        stability: "experimental",
        run: async () => { throw new Error("listing ran the plugin's code"); },
      },
      {
        id: "archives.import",
        version: 1,
        command: ["archives", "import"],
        aliases: [],
        summary: "Import archives",
        description: "Creates one archive for each title given.",
        input: z.object({ titles: z.array(z.string()).min(1) }),
        output: z.object({ created: z.number() }),
        level: "draft",
        effects: { ...effects, idempotent: false },
        doors: ["local", "site"],
        permission: { kind: "permission", name: "create-archives" },
        dryRun: true,
        long: false,
        examples: [{ summary: "One archive", input: { titles: ["2025"] } }],
        exitCodes: [],
        stability: "experimental",
        plan: async () => { throw new Error("listing ran the plugin's code"); },
        run: async () => { throw new Error("listing ran the plugin's code"); },
      },
    ],
  },
});

export default defineConfig({ collections: [], plugins: ${plugins} });
`;
}

/**
 * A PostgreSQL address nothing listens on: port 1 on this machine refuses
 * every connection, so a run that opens it fails.
 */
const UNREACHABLE = {
  DATABASE_URL: "postgres://nextly@127.0.0.1:1/nextly",
  DB_DIALECT: "postgresql",
};

let project: string;

beforeAll(() => {
  project = definedConfigProject("{}");
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "fixture-site", dependencies: { nextly: "*" } })
  );
});

afterAll(() => {
  rmSync(project, { recursive: true, force: true });
});

/** `nextly commands --json` in the project as `listed` configures it: exit status and plugin IDs. */
async function listed(as: "on" | "off" | "removed") {
  writeFileSync(join(project, "nextly.config.ts"), configWith(as));
  const run = await runNextly(["commands", "--json"], project, UNREACHABLE);
  const document = JSON.parse(run.stdout) as {
    ok: boolean;
    errors: unknown[];
    result: {
      commands: { id?: string; source: { kind: string; name?: string } }[];
    } | null;
  };
  return {
    status: run.status,
    // What the run refused with, where it did, for a failing assertion to print.
    stderr: `${run.stderr}${JSON.stringify(document.errors)}`,
    ok: document.ok,
    ids: (document.result?.commands ?? [])
      .filter(each => each.source.name === PLUGIN)
      .map(each => each.id)
      .sort(),
  };
}

/** Whether a connection to the unreachable database's address is refused. */
function refused(): Promise<boolean> {
  return new Promise(settle => {
    const socket = connect({ host: "127.0.0.1", port: 1 });
    socket.once("connect", () => {
      socket.destroy();
      settle(false);
    });
    socket.once("error", () => settle(true));
  });
}

describe("nextly commands with a plugin's operations", () => {
  it("is run against a database address that refuses every connection", async () => {
    // The control: the runs below would fail if they opened the database.
    expect(await refused()).toBe(true);
  });

  it(
    "lists them with the database unreachable, and drops them once the plugin is turned off or removed",
    async () => {
      const on = await listed("on");
      expect(on.status, on.stderr).toBe(0);
      expect(on.ok).toBe(true);
      expect(on.ids).toEqual(["archives.export", "archives.import"]);

      for (const as of ["off", "removed"] as const) {
        const after = await listed(as);
        expect(after.status, `${as}: ${after.stderr}`).toBe(0);
        expect(after.ok, as).toBe(true);
        expect(after.ids, as).toEqual([]);
      }
    },
    3 * NEXTLY_RUN_TIMEOUT
  );
});
