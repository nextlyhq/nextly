/**
 * `migrate:check` as the gate a CI job reads by its exit code alone: 0 when every check passed and
 * nothing is pending, 2 when it checked and found the project out of step, 1 when it could not run.
 *
 * The command is driven itself over a project directory, the configuration handed to the loader.
 * What would separate a correct gate from a broken one: pending changes ending with the code a
 * failure to run ends with, so a pipeline cannot tell "write a migration" from "the job is
 * misconfigured"; a list cut short, so a reviewer reads only part of what the next deploy changes;
 * a check that stops at its first finding, so each fix in CI uncovers the next; and a folder that
 * cannot be read taken as an empty history, every declared table then reported as pending.
 */
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import { _resetEnvCache } from "../../../shared/lib/env";

import { modeBitsDenyReads } from "../../../__tests__/helpers/unreadable-files";

import { pendingProject } from "./helpers/pending-project";

/**
 * The configuration the loader hands the command. Left undefined, the real loader reads the
 * project directory, so a missing or broken configuration file is met as the CLI meets it.
 */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));

// `../program` imports every command; the command under test is handed its context.
vi.mock("../../program", () => ({
  createContext: () => ({ logger: {} }),
}));

vi.mock("../../utils/config-loader", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../utils/config-loader")>();
  return {
    ...actual,
    // The configuration a test built with `defineConfig`, as the loader returns one; the parts of
    // a loaded result the check does not read are left out, as the other command tests leave them.
    loadConfig: async (...args: Parameters<typeof actual.loadConfig>) =>
      loaded.config === undefined
        ? actual.loadConfig(...args)
        : { config: loaded.config, dependencies: [] },
  };
});

/** What the plan of the pending changes ends with, where a test sets it; the real plan otherwise. */
const planned = vi.hoisted(() => ({ failure: undefined as unknown }));

vi.mock(
  "../../../domains/schema/migrate/unwritten-changes",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../../domains/schema/migrate/unwritten-changes")
      >();
    return {
      ...actual,
      unwrittenChangesOf: (
        ...args: Parameters<typeof actual.unwrittenChangesOf>
      ) =>
        planned.failure === undefined
          ? actual.unwrittenChangesOf(...args)
          : Promise.reject(planned.failure as Error),
    };
  }
);

let dir: string;
const { create, check } = pendingProject(loaded, () => dir);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-check-gate-"));
  vi.stubEnv("CI", "");
  vi.stubEnv("DATABASE_URL", "");
  // The dialect is stated, so no run stops to ask for it.
  vi.stubEnv("DB_DIALECT", "sqlite");
  _resetEnvCache();
});

afterEach(() => {
  planned.failure = undefined;
  vi.unstubAllEnvs();
  _resetEnvCache();
  // A folder made unreadable by a test is made readable again before it is removed.
  try {
    chmodSync(join(dir, "migrations"), 0o755);
  } catch {
    // Not there, or a file: nothing to restore.
  }
  rmSync(dir, { recursive: true, force: true });
});

/** The project with `posts` holding `fields`, its migrations in `./migrations`. */
const project = (...fields: string[]) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: "posts",
        fields: fields.map(name => text({ name })),
      }),
    ],
    db: { migrationsDir: "./migrations" },
  });

/** `count` field names, `extra_01` onwards. */
const extraFields = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `extra_${String(i + 1).padStart(2, "0")}`
  );

describe("pending changes", () => {
  it("15 pending changes: exit 2 and all 15 listed", async () => {
    expect((await create(project("title"))).code).toBeUndefined();

    const extras = extraFields(15);
    const ran = await check(project("title", ...extras));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(2);
    // Every one named, the fifteenth as well as the first: a list cut at ten would miss five.
    for (const name of extras) {
      expect(said).toContain(`dc_posts.${name}`);
    }
    expect(said).toContain("15");
  });

  it("nothing pending: exit 0, said as a pass", async () => {
    expect((await create(project("title"))).code).toBeUndefined();

    const ran = await check(project("title"));

    expect(ran.code).toBeUndefined();
    expect(ran.said.join("\n")).toContain("migrate:check OK");
  });
});

describe("every check runs", () => {
  it("a missing snapshot and pending changes are both reported", async () => {
    expect((await create(project("title"))).code).toBeUndefined();
    expect((await create(project("title", "summary"))).code).toBeUndefined();
    const meta = join(dir, "migrations", "meta");
    const snapshots = readdirSync(meta)
      .filter(name => name.endsWith(".snapshot.json"))
      .sort();
    expect(snapshots).toHaveLength(2);
    // The older one, so the newest is still there to compare the configuration with.
    rmSync(join(meta, snapshots[0]));

    const ran = await check(project("title", "summary", "body"));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(2);
    // The integrity finding, and the pending change the check went on to compare.
    expect(said).toContain("(MISSING_SNAPSHOT)");
    expect(said).toContain("dc_posts.body");
  });

  it("the newest migration with no snapshot: exit 2, and its own changes not listed as pending", async () => {
    expect((await create(project("title"))).code).toBeUndefined();
    expect((await create(project("title", "summary"))).code).toBeUndefined();
    const meta = join(dir, "migrations", "meta");
    const snapshots = readdirSync(meta)
      .filter(name => name.endsWith(".snapshot.json"))
      .sort();
    // The newest, so the only snapshot left to compare with predates `summary`.
    rmSync(join(meta, snapshots[1]));

    const ran = await check(project("title", "summary"));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(2);
    expect(said).toContain("(MISSING_SNAPSHOT)");
    // Compared with the older snapshot, the newest migration's own column would read as pending.
    // (The statement check's warning names that column too, as its DOWN drops it.)
    expect(said).toContain("The changes not yet in a migration are not listed");
    expect(said).not.toContain("(SCHEMA_DRIFT)");
    expect(said).not.toContain("not in a migration yet");
  });

  it("a newest snapshot that cannot be read: exit 2, named once, and no pending list read from nothing", async () => {
    expect((await create(project("title"))).code).toBeUndefined();
    const meta = join(dir, "migrations", "meta");
    const [snapshot] = readdirSync(meta).filter(name =>
      name.endsWith(".snapshot.json")
    );
    writeFileSync(join(meta, snapshot), "{ not json");

    const ran = await check(project("title", "summary"));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(2);
    // Met by the hash check and by the read of the newest, and named once.
    expect(said.match(/\(INVALID_SNAPSHOT\)/g)).toHaveLength(1);
    // Compared with nothing, every table would read as pending: said withheld instead.
    expect(said).toContain("The changes not yet in a migration are not listed");
    expect(said).not.toContain("(SCHEMA_DRIFT)");
    expect(said).not.toContain("dc_posts.title");
  });
});

describe("could not run", () => {
  // An error with a code of its own is a finding only where the code is one of the project's
  // mistakes: any other says the check could not do its work, whatever its code.
  it("a failure with a code that is no finding's: exit 1, named as itself", async () => {
    expect((await create(project("title"))).code).toBeUndefined();
    planned.failure = new NextlyError({
      code: "NEXTLY_MIGRATE_LOCK_BUSY",
      publicMessage: "Another run holds the schema lock.",
    });

    const ran = await check(project("title"));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(1);
    expect(said).toContain("(NEXTLY_MIGRATE_LOCK_BUSY)");
    expect(said).not.toContain("migrate:check OK");
  });

  it("a declaration the plan refuses is a finding: exit 2", async () => {
    expect((await create(project("title"))).code).toBeUndefined();
    planned.failure = NextlyError.invalidInput({
      message: "A field is declared twice.",
      logContext: { reason: "a declaration the plan refuses" },
    });

    expect((await check(project("title"))).code).toBe(2);
  });

  it("no configuration file: exit 1", async () => {
    loaded.config = undefined;

    const ran = await check(undefined);

    expect(ran.code).toBe(1);
    // Refused for the missing file, not judged against a default project.
    expect(ran.said.join("\n")).toMatch(/config/i);
    expect(ran.said.join("\n")).not.toContain("migrate:check OK");
  });

  it("an invalid configuration file: exit 1", async () => {
    writeFileSync(
      join(dir, "nextly.config.ts"),
      "export default defineConfig({ collections: [ ;\n"
    );

    const ran = await check(undefined);

    expect(ran.code).toBe(1);
    // Refused for what this file holds, not for a file the loader did not find.
    const said = ran.said.join("\n");
    expect(said).toContain("CONFIG_SYNTAX_ERROR");
    expect(said).toContain("nextly.config.ts");
    expect(said).not.toContain("migrate:check OK");
  });

  // Where mode bits refuse no read (Windows, or root), the folder cannot be made unreadable.
  it.skipIf(!modeBitsDenyReads)(
    "a migrations folder that cannot be read: exit 1, nothing reported as pending",
    async () => {
      expect((await create(project("title"))).code).toBeUndefined();
      chmodSync(join(dir, "migrations"), 0o000);

      const ran = await check(project("title"));
      const said = ran.said.join("\n");

      expect(ran.code).toBe(1);
      // Named as unreadable, never taken as an empty history whose every table is pending.
      expect(said).toContain("(MIGRATIONS_FOLDER_UNREADABLE)");
      expect(said).toContain("migrations");
      expect(said).not.toContain("dc_posts.title");
      expect(said).not.toContain("migrate:check OK");
    }
  );

  it.skipIf(!modeBitsDenyReads)(
    "an older snapshot that is there and cannot be read: exit 1, not reported as missing",
    async () => {
      expect((await create(project("title"))).code).toBeUndefined();
      expect((await create(project("title", "summary"))).code).toBeUndefined();
      const meta = join(dir, "migrations", "meta");
      const [older] = readdirSync(meta)
        .filter(name => name.endsWith(".snapshot.json"))
        .sort();
      // Readable, the same project passes (the control), so the 1 below is the unreadable file's.
      expect((await check(project("title", "summary"))).code).toBeUndefined();
      // The older one, so the newest is still read. Both the hash check and the history-line read
      // meet the file; whichever does first, the answer is could-not-run. That the hash check
      // itself rethrows is `snapshot-io.test.ts`'s to show.
      chmodSync(join(meta, older), 0o000);

      const ran = await check(project("title", "summary"));
      const said = ran.said.join("\n");

      expect(ran.code).toBe(1);
      // The read that failed is the snapshot's, refused for its mode.
      expect(said).toContain(older);
      expect(said).toContain("EACCES");
      expect(said).not.toContain("(MISSING_SNAPSHOT)");
    }
  );

  it("a migrations path that is a file, not a folder: exit 1, nothing reported as pending", async () => {
    writeFileSync(join(dir, "migrations"), "");

    const ran = await check(project("title"));
    const said = ran.said.join("\n");

    expect(ran.code).toBe(1);
    expect(said).toContain("(MIGRATIONS_FOLDER_UNREADABLE)");
    expect(said).toContain("migrations");
    expect(said).not.toContain("dc_posts.title");
    expect(said).not.toContain("migrate:check OK");
  });
});
