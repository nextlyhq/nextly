/**
 * The development server's report of the changes not yet in a migration (`init/drift-block.ts`):
 * one block naming each entity with each change as `migrate:check` prints it; nothing while
 * nothing is pending, never the same block twice; "fully captured" once a migration captures the
 * last change, and nothing where a change is undone; nothing where no configuration file was
 * found; and nothing outside a development server, which reads no migration file to work it out.
 *
 * Driven over a project directory the commands write migrations into, as a development server's
 * project is. What would separate a correct report from a broken one: a block that names other
 * changes than `migrate:check`, or fewer; a block said on every reload; "fully captured" said for
 * an undone edit, while settings are still to be recorded, or more than once; a report that stops
 * watching because one comparison failed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pendingProject } from "../../cli/commands/__tests__/helpers/pending-project";
import {
  defineCollection,
  defineConfig,
  defineSingle,
  text,
} from "../../config";
import { container } from "../../di/container";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";
import {
  DRIFT_HEADER,
  DRIFT_NEXT,
  type DriftFound,
  type DriftInputs,
  forgetDriftReport,
  FULLY_CAPTURED,
  nextDriftReport,
  reportPendingChanges,
} from "../drift-block";
import { closeDriftWatch } from "../drift-watch";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
const project = vi.hoisted(() => ({ root: "" }));
/** Every path the file system was asked to read or watch, in this test. */
const reads = vi.hoisted(() => ({ paths: [] as string[] }));
/** Whether the comparison fails, as one over a definition the reload has yet to accept does. */
const comparison = vi.hoisted(() => ({ fails: false }));

// `../program` imports every command; the commands under test are handed their context.
vi.mock("../../cli/program", () => ({ createContext: () => ({ logger: {} }) }));

vi.mock("../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "nextly.config.ts",
    dependencies: [],
  }),
}));

vi.mock(
  "../../domains/schema/migrate/unwritten-changes",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("../../domains/schema/migrate/unwritten-changes")
      >();
    return {
      ...real,
      unwrittenChangesOf: (
        ...args: Parameters<typeof real.unwrittenChangesOf>
      ) =>
        comparison.fails
          ? Promise.reject(new Error("a definition the reload refused"))
          : real.unwrittenChangesOf(...args),
    };
  }
);

// The development server's project: where its migrations folder and definition file are.
vi.mock("../boot-apply", async importOriginal => ({
  ...(await importOriginal<typeof import("../boot-apply")>()),
  startProject: async () => ({
    root: project.root,
    migrationsDir: join(project.root, "migrations"),
    database: undefined,
  }),
}));

/** `fn`, noting the path it is asked for. */
function noted<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  return (...args: A) => {
    reads.paths.push(String(args[0]));
    return fn(...args);
  };
}
vi.mock("node:fs/promises", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const spied = {
    readFile: noted(real.readFile),
    readdir: noted(real.readdir),
  };
  return { ...real, ...spied, default: { ...real, ...spied } };
});
vi.mock("node:fs", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs")>();
  const spied = {
    readFileSync: noted(real.readFileSync),
    readdirSync: noted(real.readdirSync),
    watch: noted(real.watch),
  };
  return { ...real, ...spied, default: { ...real, ...spied } };
});

const { create, check } = pendingProject(loaded, () => project.root);

let said: { warn: string[]; info: string[] };

beforeEach(() => {
  project.root = mkdtempSync(join(tmpdir(), "nextly-drift-block-"));
  reads.paths = [];
  comparison.fails = false;
  vi.stubEnv("CI", "");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${join(project.root, "unused.db")}`);
  _resetEnvCache();
  // A development server's database is registered; the report reads only its dialect.
  vi.spyOn(container, "has").mockImplementation(name => name === "adapter");
  vi.spyOn(container, "get").mockImplementation(() => ({ dialect: "sqlite" }));
  said = { warn: [], info: [] };
  vi.spyOn(consoleLogger, "warn").mockImplementation(line => {
    said.warn.push(String(line));
  });
  vi.spyOn(consoleLogger, "info").mockImplementation(line => {
    said.info.push(String(line));
  });
  // Each test starts as a fresh development server: nothing said yet, nothing watched.
  forgetDriftReport();
  closeDriftWatch();
});

afterEach(() => {
  closeDriftWatch();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  _resetEnvCache();
  rmSync(project.root, { recursive: true, force: true });
});

/** The project with `posts` (described as `description`, holding `fields`) and `extra` entities. */
const site = (
  description: string,
  fields: string[],
  extra: { single?: string } = {}
) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: "posts",
        description,
        fields: fields.map(name => text({ name })),
      }),
    ],
    singles:
      extra.single === undefined
        ? []
        : [
            defineSingle({
              slug: extra.single,
              fields: [text({ name: "note" })],
            }),
          ],
    db: { migrationsDir: "./migrations" },
  });

/**
 * A report over `config`, as a reload that read it hands one over: from `nextly.config.ts`, or,
 * given `{ configPath: undefined }`, from no file at all.
 */
const report = (
  config: unknown,
  from: { configPath: string | undefined } = { configPath: "nextly.config.ts" }
) => {
  loaded.config = config;
  return reportPendingChanges({
    config,
    configPath: from.configPath,
  } as DriftInputs);
};

const blocks = () => said.warn.filter(line => line.startsWith(DRIFT_HEADER));

/** The change lines `migrate:check` prints for `config`: those its findings list (exit 2). */
async function checkedLines(config: unknown): Promise<string[]> {
  const checked = await check(config);
  expect(checked.code, checked.said.join("\n")).toBe(2);
  // Each change is a line of the finding's "Why:", indented beneath its label.
  return checked.said
    .join("\n")
    .split("\n")
    .map(line => line.replace(/^\s*(Why:)?\s*/, ""))
    .filter(line => /^[~+-] /.test(line));
}

describe("the block", () => {
  it("names each entity with its changes as migrate:check prints them, and the command that captures them", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();

    const edited = site("Articles", ["title", "summary"], { single: "about" });
    await report(edited);

    expect(blocks()).toHaveLength(1);
    const block = blocks()[0].split("\n");
    expect(block[0]).toBe(DRIFT_HEADER);
    expect(block.at(-1)).toBe(DRIFT_NEXT);
    // Each entity as a heading, its changes indented beneath it: a table's change under the entity
    // that owns the table, not under the table's name.
    expect(blocks()[0]).toContain(
      "  posts\n    + add_column dc_posts.summary (text)"
    );
    expect(blocks()[0]).toContain(
      "  about (single)\n    + add_table single_about"
    );
    // The same changes migrate:check reports for the same project: none left out, none reworded.
    const listed = await checkedLines(edited);
    expect(listed.length).toBeGreaterThan(1);
    const shown = block
      .filter(line => line.startsWith("    "))
      .map(line => line.trim());
    expect([...shown].sort()).toEqual([...new Set(listed)].sort());
  });

  it("is silent when in step", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();

    await report(site("Blog posts", ["title"]));

    expect(said.warn).toEqual([]);
    expect(said.info).toEqual([]);
  });

  it("is not said again after a reload with no change", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();

    await report(site("Blog posts", ["title", "summary"]));
    await report(site("Blog posts", ["title", "summary"]));

    expect(blocks()).toHaveLength(1);
  });

  it("is said again when what is pending changes", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();

    await report(site("Blog posts", ["title", "summary"]));
    await report(site("Blog posts", ["title", "summary", "body"]));

    expect(blocks()).toHaveLength(2);
    expect(blocks()[1]).toContain("fields.body (added)");
  });

  it("is not said where no configuration file was found, though the defaults differ", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();

    // Against the defaults, which declare nothing, every recorded entity would read as removed.
    await report(defineConfig({ db: { migrationsDir: "./migrations" } }), {
      configPath: undefined,
    });
    expect(said.warn).toEqual([]);
    // The control: the same comparison over a configuration file is reported.
    await report(defineConfig({ db: { migrationsDir: "./migrations" } }));
    expect(blocks()).toHaveLength(1);
  });
});

describe("once the list empties", () => {
  it("says the schema is fully captured once, after migrate:create wrote the migration", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();
    await report(site("Blog posts", ["title", "summary"]));

    expect(
      (await create(site("Blog posts", ["title", "summary"]))).code
    ).toBeUndefined();
    await report(site("Blog posts", ["title", "summary"]));
    await report(site("Blog posts", ["title", "summary"]));

    expect(said.info.filter(line => line === FULLY_CAPTURED)).toHaveLength(1);
  });

  it("says nothing where the change was undone, since no migration captured it", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();
    await report(site("Blog posts", ["title", "summary"]));

    await report(site("Blog posts", ["title"]));

    expect(said.info).toEqual([]);
    expect(blocks()).toHaveLength(1);
  });
});

describe("what to say next", () => {
  const found = (part: Partial<DriftFound>): DriftFound => ({
    block: null,
    newest: "0001",
    settingsNotRecorded: false,
    ...part,
  });

  it("says fully captured only where a block was said and a migration was written since", () => {
    const before = found({ block: "a block" });
    expect(nextDriftReport(before, found({ newest: "0002" }))).toBe(
      FULLY_CAPTURED
    );
    expect(nextDriftReport(before, found({}))).toBeUndefined();
    expect(
      nextDriftReport(found({}), found({ newest: "0002" }))
    ).toBeUndefined();
  });

  it("never says fully captured while migrate:create would still record settings", () => {
    expect(
      nextDriftReport(
        found({ block: "a block" }),
        found({ newest: "0002", settingsNotRecorded: true })
      )
    ).toBeUndefined();
  });
});

describe("watching", () => {
  it("watches the migrations folder though the comparison failed, so a migration written later is read", async () => {
    expect((await create(site("Blog posts", ["title"]))).code).toBeUndefined();
    comparison.fails = true;
    reads.paths = [];

    await report(site("Blog posts", ["title", "summary"]));

    expect(said.warn).toEqual([]);
    expect(reads.paths).toContain(join(project.root, "migrations"));
  });
});

describe("outside a development server", () => {
  it.each(["production", "test"])(
    "with NODE_ENV %s, says nothing and reads no migration file",
    async mode => {
      expect(
        (await create(site("Blog posts", ["title"]))).code
      ).toBeUndefined();
      vi.stubEnv("NODE_ENV", mode);
      reads.paths = [];

      await report(site("Articles", ["title", "summary"]));

      expect(blocks()).toEqual([]);
      expect(
        reads.paths.filter(path =>
          path.startsWith(join(project.root, "migrations"))
        )
      ).toEqual([]);
    }
  );
});
