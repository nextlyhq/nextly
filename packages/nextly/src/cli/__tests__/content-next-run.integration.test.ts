/**
 * A project's collections have their commands on the next run after its configuration changes, with
 * nothing built in between: `nextly <slug> list` run as a shell runs it, in processes of its own,
 * with a real configuration file and a SQLite database that holds both collections.
 *
 * - `posts` lists and shows its entries, as the JSON document and as text, and the whole run, the
 *   command found and then run, runs the configuration once;
 * - a collection written into the configuration has its command on the next run, one renamed there
 *   answers to its new name alone, and one taken out has none.
 *
 * SQLite alone: which commands there are is read from the configuration, whatever the database.
 *
 * What separates a correct program from a plausible broken one: commands kept from an earlier run,
 * which would leave the renamed collection answering to its old name, and a second load for the
 * run itself, which would run the project's code twice.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { createTestNextly } from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";

import {
  configRuns,
  contentProject,
  writeContentConfig,
} from "./helpers/content-project";
import { account, makeSuperAdmin, minute } from "./helpers/local-people";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const SECRET = "test-secret-must-be-at-least-32-characters-long!!";

/** The configuration of a project with a collection for each of `slugs`. */
const collections = (...slugs: string[]) =>
  `{ collections: [${slugs.map(slug => `defineCollection({ slug: ${JSON.stringify(slug)}, fields })`).join(", ")}] }`;

let project: string;
let home: string;
let url: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  project = contentProject(collections("posts"));
  home = mkdtempSync(join(tmpdir(), "nextly-next-run-home-"));
  mkdirSync(join(project, "data"));
  url = `file:${join(project, "data", "site.db")}`;
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("NEXTLY_SECRET", SECRET);
  _resetEnvCache();
  const fields = [text({ name: "title" })];
  // The site holds both from the start, so a command missing below is the program's to add.
  const n = await createTestNextly({
    collections: [
      defineCollection({ slug: "posts", fields }),
      defineCollection({ slug: "events", fields }),
    ],
    adapter: (await createAdapter({ type: "sqlite", url } as Parameters<
      typeof createAdapter
    >[0])) as never,
  });
  try {
    await account(n, "ada", "Ada", minute(1));
    await makeSuperAdmin(n, "ada");
    for (const [collection, title] of [
      ["posts", "Autumn"],
      ["events", "Opening night"],
    ] as const) {
      const { item } = await n.nextly.create({ collection, data: { title } });
      ids[collection] = String((item as { id: unknown }).id);
    }
  } finally {
    await n.destroy();
  }
}, 180_000);

afterAll(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** `nextly <args>` in the project, on its database, with the machine's settings the test's own. */
const nextly = (...args: string[]) =>
  runNextly(args, project, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    DATABASE_URL: url,
    DB_DIALECT: "sqlite",
    NEXTLY_SECRET: SECRET,
    NEXTLY_SITE: undefined,
    NEXTLY_OUTPUT: undefined,
    CI: undefined,
  });

/** The titles `nextly <words> --json` lists. */
async function titlesOf(...words: string[]): Promise<unknown[]> {
  const run = await nextly(...words, "--json");
  expect(run.status, run.stderr + run.stdout).toBe(0);
  const { result } = JSON.parse(run.stdout) as {
    result: { items: { title?: unknown }[] };
  };
  return result.items.map(item => item.title);
}

/** Expects `slug` to be no command of this run. */
async function expectUnknown(slug: string): Promise<void> {
  const run = await nextly(slug, "list");
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain(`error: unknown command '${slug}'`);
}

describe("a collection's commands on the next run", () => {
  it(
    "list and show its entries, the configuration run once for the whole of a run",
    async () => {
      writeContentConfig(project, collections("posts"));
      const before = configRuns(project);
      expect(await titlesOf("posts", "list")).toEqual(["Autumn"]);
      expect(configRuns(project)).toBe(before + 1);

      expect(await titlesOf("content", "posts", "list")).toEqual(["Autumn"]);
      const shown = await nextly("posts", "get", ids.posts, "--json");
      expect(shown.status, shown.stderr).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({
        operation: "content.get",
        command: "posts get",
        result: { id: ids.posts, title: "Autumn" },
      });
      const listed = await nextly("posts", "list");
      expect(listed.status, listed.stderr).toBe(0);
      // The table alone: neither the load nor the run's own lines are on standard output.
      expect(listed.stdout.split("\n")[0]).toMatch(/^id\s+title\b/);
      expect(listed.stdout).toContain("Autumn");
    },
    5 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "follow the configuration: added, renamed and taken out",
    async () => {
      writeContentConfig(project, collections("posts"));
      await expectUnknown("events");

      writeContentConfig(project, collections("posts", "events"));
      expect(await titlesOf("events", "list")).toEqual(["Opening night"]);

      writeContentConfig(project, collections("posts", "gigs"));
      await expectUnknown("events");
      const renamed = await nextly("gigs", "list", "--help");
      expect(renamed.status, renamed.stderr).toBe(0);
      expect(renamed.stdout).toContain("Usage: nextly gigs list ");

      writeContentConfig(project, collections("posts"));
      await expectUnknown("gigs");
    },
    6 * NEXTLY_RUN_TIMEOUT
  );
});
