/**
 * Migrations written from one migration on different branches, once merged: the migration that
 * records the merge captures none of their changes again, and `nextly migrate` checks each file
 * against everything applied before it, whichever branch wrote it.
 *
 * Two branches that each add a field leave a folder with two migrations from one parent. The
 * record (`migrate:create --name record_merge`) is worked out from what both make together, so it
 * holds no statement for either and says so (`-- Records the merge.`). A branch's file is not read
 * as drift because another branch's changes are there already, also where a branch applied first
 * is named after it. And where the merged configuration keeps one branch's change alone, the
 * migration written drops the other's, behind the data-loss consent.
 *
 * A record an earlier release wrote does repeat the other branch's change, and carries no such
 * line. One already committed goes on being accepted.
 *
 * Shared by the suite on the earlier storage layout and the one on per-language storage. A number
 * is kept once for every language, so its column is on the main table on both. A text's is there
 * on the earlier layout alone: on per-language storage it is in the translations table, which
 * migrations of its own make and change. Each case owns its database, reached by the commands
 * through `DATABASE_URL` as an app's would.
 */
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  group,
  number,
  text,
} from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { setNonInteractive } from "../../../../domains/schema/migrate/can-prompt";
import { introspectLiveSnapshot } from "../../../../domains/schema/pipeline/diff/introspect-live";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { parsedValue } from "../../../../shared/lib/json-column-value";
import type { CommandContext } from "../../../program";
import { createLogger } from "../../../utils/logger";
import { installRegistryResolver } from "../../../utils/registry-resolver";
import { runMigrate } from "../../migrate";
import { runMigrateCheck } from "../../migrate-check";
import { runMigrateCreate } from "../../migrate-create";
import { runMigrateDown } from "../../migrate-down";
import { runMigrateResolve } from "../../migrate-resolve";

/**
 * A merge as an earlier release recorded it, by storage layout and dialect: every migration it
 * wrote, the record that repeats a branch's change among them.
 */
const EARLIER_RECORD = join(
  __dirname,
  "..",
  "__fixtures__",
  "dev-generator-captures",
  "merge-record"
);

/** The same of a merge where one branch drops a collection: the record drops it again. */
const EARLIER_DROP_RECORD = `${EARLIER_RECORD}-drops`;

/** The line a migration that records a merge says so with. */
const RECORDS_THE_MERGE = "-- Records the merge.";

const POSTS = "bm_posts";
const TAGS = "bm_tags";
const HOME = "bm_home";
const CARD = "bm_card";
const POSTS_TABLE = `dc_${POSTS}`;
const TAGS_TABLE = `dc_${TAGS}`;

/** What a project declares: the posts' own fields beside their title, and what else it has. */
interface Project {
  numbers?: string[];
  texts?: string[];
  /** Those of the posts' numbers that must have a value. */
  required?: string[];
  /** The posts' groups, each with its own numbers and texts. */
  groups?: Record<string, { numbers?: string[]; texts?: string[] }>;
  /** A second collection, with a text field. */
  tags?: boolean;
  /** Numbers the second collection has beside its text. */
  tagNumbers?: string[];
  /** A Single and a field group, each with a text field. */
  homeAndCard?: boolean;
  /** Permissions the app declares on the posts, by action. */
  permissions?: string[];
}

const configOf = (project: Project) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [
          text({ name: "title" }),
          ...(project.numbers ?? []).map(name =>
            number({
              name,
              ...(project.required?.includes(name) ? { required: true } : {}),
            })
          ),
          ...(project.texts ?? []).map(name => text({ name })),
          ...Object.entries(project.groups ?? {}).map(([name, inside]) =>
            group({
              name,
              fields: [
                ...(inside.numbers ?? []).map(each => number({ name: each })),
                ...(inside.texts ?? []).map(each => text({ name: each })),
              ],
            })
          ),
        ],
      }),
      ...(project.tags === true
        ? [
            defineCollection({
              slug: TAGS,
              fields: [
                text({ name: "label" }),
                ...(project.tagNumbers ?? []).map(name => number({ name })),
              ],
            }),
          ]
        : []),
    ],
    ...(project.homeAndCard === true
      ? {
          singles: [
            defineSingle({ slug: HOME, fields: [text({ name: "headline" })] }),
          ],
          fieldGroups: [
            defineFieldGroup({
              slug: CARD,
              fields: [text({ name: "caption" })],
            }),
          ],
        }
      : {}),
    permissions: (project.permissions ?? []).map(action => ({
      action,
      resource: POSTS,
    })),
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    db: { migrationsDir: "./migrations" },
  });

/** What a run of `migrate:create` is told to accept. */
interface Consent {
  acceptDataLoss?: true;
  acceptMoves?: true;
}

/** How a command ended: its exit code, none where it returned, and all it said. */
interface Ended {
  code: number | undefined;
  said: string;
}

/** Ended well: returned, or left with 0, as a run with nothing to do does. */
const well = [undefined, 0];

/**
 * The cases for `layout`. `loaded` is the configuration the commands load: the suite file mocks
 * the config loader to return it, since a mock is registered by the file that declares it.
 */
export function branchMergeCases(args: {
  layout: "earlier" | "per-language";
  loaded: { config: unknown };
}): void {
  const { layout, loaded } = args;
  let dir: string;
  let closers: Array<() => Promise<void>> = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-branch-merge-"));
    mkdirSync(join(dir, "migrations", "meta"), { recursive: true });
    mkdirSync(join(dir, "aside", "meta"), { recursive: true });
    setNonInteractive(true);
  });

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    vi.unstubAllEnvs();
    _resetEnvCache();
    setNonInteractive(false);
    rmSync(dir, { recursive: true, force: true });
  });

  /** An empty database of this case's own, which the commands reach through `DATABASE_URL`. */
  async function openDatabase(dialect: TestDialect): Promise<DrizzleAdapter> {
    let url = `file:${join(dir, "app.db")}`;
    if (dialect !== "sqlite") {
      const scratch = await createScratchDatabase(dialect, "nextly_bm");
      url = scratch.url;
      closers.push(() => scratch.drop());
    }
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
    const adapter = (await createAdapter({ type: dialect, url } as Parameters<
      typeof createAdapter
    >[0])) as unknown as DrizzleAdapter;
    // Before the database it is connected to is dropped.
    closers.unshift(() => adapter.disconnect().catch(() => undefined));
    return adapter;
  }

  /** Runs a command over `project`: its exit code, and all it said, its refusal included. */
  async function run(
    project: Project,
    work: (context: CommandContext) => Promise<void>
  ): Promise<Ended> {
    loaded.config = configOf(project);
    const said: string[] = [];
    const capture = (...parts: unknown[]) => {
      said.push(parts.map(String).join(" "));
    };
    const context = {
      logger: {
        ...createLogger({ quiet: true }),
        info: capture,
        warn: capture,
        success: capture,
        error: capture,
        item: capture,
      },
      options: {},
      cwd: dir,
    } as CommandContext;
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`exit ${String(code)}`);
    });
    const printed = vi.spyOn(console, "error").mockImplementation(capture);
    try {
      await work(context);
      return { code: undefined, said: said.join("\n") };
    } catch (error) {
      const left = /^exit (\d+)$/.exec((error as Error).message);
      if (left === null) said.push(String(error));
      return {
        code: left === null ? -1 : Number(left[1]),
        said: said.join("\n"),
      };
    } finally {
      exit.mockRestore();
      printed.mockRestore();
    }
  }

  const sqlFiles = () =>
    readdirSync(join(dir, "migrations"))
      .filter(file => file.endsWith(".sql"))
      .sort();
  const textOf = (file: string) =>
    readFileSync(join(dir, "migrations", file), "utf-8");
  /** The statements a migration file runs, without its header and its DOWN. */
  const upOf = (file: string) =>
    (/^-- UP$([\s\S]*?)^-- DOWN$/m.exec(textOf(file))?.[1] ?? "no UP").trim();
  const metaOf = (file: string) =>
    join("meta", file.replace(/\.sql$/, ".snapshot.json"));

  /** `migrate:create` over `project`: how it ended, and the migration files it wrote. */
  async function create(
    name: string,
    project: Project,
    consent: Consent = {}
  ): Promise<Ended & { files: string[] }> {
    const before = new Set(sqlFiles());
    // A later file is named for a later millisecond.
    await new Promise(done => setTimeout(done, 5));
    const ended = await run(project, context =>
      runMigrateCreate(name, { cwd: dir, ...consent }, context)
    );
    return { ...ended, files: sqlFiles().filter(file => !before.has(file)) };
  }

  /** `migrate:create` over `project`, which must write; the files it wrote. */
  async function written(
    name: string,
    project: Project,
    consent: Consent = {}
  ): Promise<string[]> {
    const { code, said, files } = await create(name, project, consent);
    expect(well, said).toContain(code);
    expect(files.length, said).toBeGreaterThan(0);
    return files;
  }

  /** Moves migration files, each with its snapshot where it has one, out of the folder or back. */
  function move(files: readonly string[], to: "aside" | "migrations"): void {
    const from = to === "aside" ? "migrations" : "aside";
    for (const file of files) {
      renameSync(join(dir, from, file), join(dir, to, file));
      const meta = metaOf(file);
      if (readdirSync(join(dir, from, "meta")).includes(meta.slice(5))) {
        renameSync(join(dir, from, meta), join(dir, to, meta));
      }
    }
  }

  /**
   * Writes each branch's migration from the folder as it stands, none knowing of the others, and
   * leaves them all in it, as merging the branches does. The files of each, in the order written.
   */
  async function branches(
    ...changes: {
      name: string;
      project: Project;
      consent?: Consent;
    }[]
  ): Promise<string[][]> {
    const files: string[][] = [];
    for (const { name, project, consent } of changes) {
      files.push(await written(name, project, consent));
      move(files.at(-1) ?? [], "aside");
    }
    for (const each of files) move(each, "migrations");
    return files;
  }

  /** `nextly migrate` over `project`, which must succeed; what it said. */
  async function migrated(
    project: Project,
    options: { acceptDataLoss?: true; dryRun?: true; step?: number } = {}
  ): Promise<string> {
    const { code, said } = await run(project, context =>
      runMigrate({ cwd: dir, ...options }, context)
    );
    expect(well, said).toContain(code);
    return said;
  }

  const checked = (project: Project) =>
    run(project, context => runMigrateCheck({ cwd: dir }, context));

  /** `project` as its first migration leaves it, applied. */
  async function begin(
    dialect: TestDialect,
    project: Project = {}
  ): Promise<DrizzleAdapter> {
    const adapter = await openDatabase(dialect);
    await written("base", project);
    await migrated(project);
    return adapter;
  }

  /** The column names of `table`, none where it is not there. */
  async function columnsOf(
    adapter: DrizzleAdapter,
    dialect: TestDialect,
    table: string
  ): Promise<string[]> {
    const { tables } = await introspectLiveSnapshot(
      adapter.getDrizzle(),
      dialect,
      [table]
    );
    return (tables[0]?.columns ?? []).map(column => column.name);
  }

  /** The fields the registry records of each collection, Single and field group, by slug. */
  async function registered(
    adapter: DrizzleAdapter
  ): Promise<Record<string, string[]>> {
    const found: Record<string, string[]> = {};
    for (const table of [
      "dynamic_collections",
      "dynamic_singles",
      "dynamic_field_groups",
    ]) {
      const rows = await adapter.executeQuery<{
        slug: string;
        fields: unknown;
      }>(`SELECT slug, fields FROM ${table}`);
      for (const { slug, fields } of rows) {
        found[slug] = (parsedValue(fields) as { name: string }[]).map(
          each => each.name
        );
      }
    }
    return found;
  }

  /** An autosave, a version pin and a dashboard pin of a document of the second collection. */
  async function seedOutside(adapter: DrizzleAdapter): Promise<void> {
    installRegistryResolver(adapter);
    const now = new Date();
    const scope = {
      scopeKind: "collection",
      scopeSlug: TAGS,
      entryId: "e1",
      createdAt: now,
      updatedAt: now,
    };
    await adapter.insert("nextly_versions", {
      id: randomUUID(),
      ...scope,
      versionNo: null,
      status: "draft",
      isAutosave: true,
      snapshot: JSON.stringify({}),
    });
    await adapter.insert("nextly_version_pins", {
      id: randomUUID(),
      ...scope,
      holder: "release",
      slot: "s",
      versionNo: 1,
      pinKey: `collection:${TAGS}:e1`,
    });
    await adapter.insert("users", {
      id: "bm-reader",
      email: "reader@example.com",
      is_active: true,
    });
    await adapter.insert("nextly_dashboard_pins", {
      id: randomUUID(),
      userId: "bm-reader",
      targetType: "collection",
      targetSlug: TAGS,
      entryId: "e1",
      pinnedAt: now,
    });
  }

  /** What the second collection keeps outside its table: how many of each, and its live permissions. */
  async function outside(adapter: DrizzleAdapter) {
    const rows = (sql: string) =>
      adapter.executeQuery<Record<string, unknown>>(sql);
    const permissions = await rows(
      `SELECT slug, orphaned_at FROM permissions WHERE resource = '${TAGS}'`
    );
    return {
      autosaves: (
        await rows(
          `SELECT id FROM nextly_versions WHERE scope_slug = '${TAGS}'`
        )
      ).length,
      versionPins: (
        await rows(
          `SELECT id FROM nextly_version_pins WHERE scope_slug = '${TAGS}'`
        )
      ).length,
      dashboardPins: (
        await rows(
          `SELECT id FROM nextly_dashboard_pins WHERE target_slug = '${TAGS}'`
        )
      ).length,
      permissions: permissions
        .filter(row => row.orphaned_at === null)
        .map(row => String(row.slug))
        .sort(),
    };
  }

  /** `nextly migrate:down --step <step>` over `project`, which must succeed. */
  async function rolledBack(project: Project, step = 1): Promise<void> {
    const { code, said } = await run(project, context =>
      runMigrateDown({ cwd: dir, step, acceptDataLoss: true }, context)
    );
    expect(well, said).toContain(code);
  }

  /** What `nextly migrate` says as it refuses a database whose posts table is gone, put back after. */
  async function runWithoutPosts(
    adapter: DrizzleAdapter,
    dialect: TestDialect,
    project: Project
  ): Promise<string> {
    const away = "bm_posts_away";
    const rename = (from: string, to: string) =>
      adapter.executeQuery(
        dialect === "mysql"
          ? `RENAME TABLE \`${from}\` TO \`${to}\``
          : `ALTER TABLE "${from}" RENAME TO "${to}"`
      );
    await rename(POSTS_TABLE, away);
    try {
      const { code, said } = await run(project, context =>
        runMigrate({ cwd: dir }, context)
      );
      expect(well, said).not.toContain(code);
      return said;
    } finally {
      await rename(away, POSTS_TABLE);
    }
  }

  /** The migration written to record a merge in `project`: one file. */
  async function recorded(project: Project): Promise<string> {
    const files = await written("record_merge", project);
    expect(files, files.map(upOf).join("\n--\n")).toHaveLength(1);
    return files[0];
  }

  /** The lines of a migration file. */
  const linesOf = (file: string) => textOf(file).split("\n");

  describe.each(getConfiguredTestDialects())(
    `migrations of merged branches are one history (${layout} layout, %s)`,
    dialect => {
      // Broken by comparing the record with the newest snapshot alone: it added the other
      // branch's field a second time.
      it.each([
        {
          of: "a number",
          one: { numbers: ["color"] },
          other: { numbers: ["size"] },
          both: { numbers: ["color", "size"] },
        },
        {
          of: "a text",
          one: { texts: ["color"] },
          other: { texts: ["size"] },
          both: { texts: ["color", "size"] },
        },
      ])(
        "the record captures neither branch's change again, where each adds $of",
        async ({ one, other, both }) => {
          await begin(dialect);
          await branches(
            { name: "add_color", project: one },
            { name: "add_size", project: other }
          );

          const record = await recorded(both);

          expect(upOf(record)).toBe("");
          expect(linesOf(record)).toContain(RECORDS_THE_MERGE);
          const check = await checked(both);
          expect(check.code, check.said).toBeUndefined();
          const again = await create("nothing_more", both);
          expect(well, again.said).toContain(again.code);
          expect(again.files).toEqual([]);
        },
        180_000
      );

      it("the record holds what the merged configuration adds beyond both branches, and nothing else", async () => {
        await begin(dialect);
        await branches(
          { name: "add_color", project: { numbers: ["color"] } },
          { name: "add_size", project: { numbers: ["size"] } }
        );
        const merged = { numbers: ["color", "size", "weight"] };

        const record = await recorded(merged);

        const up = upOf(record);
        expect(up).toMatch(/\bADD\b[^;]*weight/i);
        expect(up).not.toMatch(/\bADD\b[^;]*(?:color|size)/i);
        expect(linesOf(record)).toContain(RECORDS_THE_MERGE);
        const check = await checked(merged);
        expect(check.code, check.said).toBeUndefined();
      }, 180_000);

      it("the record names no setting or permission a branch already recorded", async () => {
        await begin(dialect);
        await branches(
          { name: "add_export", project: { permissions: ["export"] } },
          { name: "add_size", project: { numbers: ["size"] } }
        );

        const record = await recorded({
          numbers: ["size"],
          permissions: ["export"],
        });

        expect(upOf(record)).toBe("");
        // The header line a generated migration names each changed permission or setting on.
        expect(textOf(record)).not.toMatch(/^-- (?:Permissions|Settings):/m);
      }, 180_000);

      // The other branch's file is named after it, so its snapshot, which knows nothing of the
      // collection, was read as saying that the collection was dropped.
      it("the record does not make the tables of a collection one branch added again", async () => {
        const adapter = await begin(dialect);
        await branches(
          { name: "add_tags", project: { tags: true } },
          { name: "add_size", project: { numbers: ["size"] } }
        );
        const both = { tags: true, numbers: ["size"] };

        const record = await recorded(both);

        expect(upOf(record)).toBe("");
        await migrated(both);
        expect(await adapter.tableExists(TAGS_TABLE)).toBe(true);
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toContain(
          "size"
        );
      }, 180_000);

      // Broken by taking the schema before each file from the file named before it: the third
      // branch's file found the first one's column, which neither it nor the second records.
      it("nextly migrate applies three branches that change one table, their record, and a migration after it", async () => {
        const adapter = await begin(dialect);
        const first = sqlFiles().length;
        await branches(
          { name: "add_color", project: { numbers: ["color"] } },
          { name: "add_size", project: { numbers: ["size"] } },
          { name: "add_weight", project: { numbers: ["weight"] } }
        );
        const merged = { numbers: ["color", "size", "weight"] };
        await written("record_merge", merged);
        const later = { numbers: [...merged.numbers, "height"] };
        await written("add_height", later);

        // A dry run judges each file as the run does, and names each it would apply.
        const planned = await migrated(later, { dryRun: true });
        for (const file of sqlFiles().slice(first)) {
          expect(planned).toContain(file);
        }
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).not.toContain(
          "color"
        );
        await migrated(later);

        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toEqual(
          expect.arrayContaining(later.numbers)
        );
        expect(await migrated(later)).toContain("Nothing to migrate");
      }, 240_000);

      it("nextly migrate applies a branch named before one the database already has", async () => {
        const adapter = await begin(dialect);
        const [color] = await branches(
          { name: "add_color", project: { numbers: ["color"] } },
          { name: "add_size", project: { numbers: ["size"] } }
        );
        // The database of the developer whose branch had the later-named file.
        move(color, "aside");
        await migrated({ numbers: ["size"] });
        move(color, "migrations");
        const both = { numbers: ["color", "size"] };
        await written("record_merge", both);

        await migrated(both);

        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toEqual(
          expect.arrayContaining(both.numbers)
        );
        expect(await migrated(both)).toContain("Nothing to migrate");
      }, 240_000);

      // A guard: it holds before the change too. The folder is one that release wrote whole: the
      // first migration, a branch's each, and its record. Checked against everything applied
      // before it, the record's own ADD would run over a column that is there, and fail.
      it("nextly migrate accepts a record that repeats a branch's change, as an earlier release wrote it", async () => {
        const adapter = await openDatabase(dialect);
        cpSync(join(EARLIER_RECORD, layout, dialect), join(dir, "migrations"), {
          recursive: true,
        });
        const both = { numbers: ["color", "size"] };
        const record = sqlFiles().find(file => file.includes("_record_merge"));
        // CONTROL: it does repeat the change, and does not say that it records a merge.
        expect(upOf(record ?? "")).toMatch(/\bADD\b[^;]*color/i);
        expect(textOf(record ?? "")).not.toContain(RECORDS_THE_MERGE);

        await migrated(both);

        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toEqual(
          expect.arrayContaining(both.numbers)
        );
        expect(await migrated(both)).toContain("Nothing to migrate");
        // And the project goes on from it.
        const later = { numbers: [...both.numbers, "height"] };
        await written("add_height", later);
        await migrated(later);
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toContain(
          "height"
        );
      }, 240_000);

      // Broken by comparing the database with what every applied branch made: the record's DOWN
      // drops the column it repeats, which the other branch's migration, still applied, made.
      it("a record an earlier release wrote is rolled back, and applied again", async () => {
        const adapter = await openDatabase(dialect);
        cpSync(join(EARLIER_RECORD, layout, dialect), join(dir, "migrations"), {
          recursive: true,
        });
        const both = { numbers: ["color", "size"] };
        await migrated(both);
        const before = await registered(adapter);

        await rolledBack(both);
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).not.toContain(
          "color"
        );
        expect((await registered(adapter))[POSTS]).not.toContain("color");
        // CONTROL: a table that is really gone is still named and refused, the record waiting.
        const behind = await runWithoutPosts(adapter, dialect, both);
        expect(behind).toContain("DATABASE_BEHIND_MIGRATIONS");
        expect(behind).toContain(`table ${POSTS_TABLE}`);
        await migrated(both);

        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toContain(
          "color"
        );
        expect(await registered(adapter)).toEqual(before);
      }, 240_000);

      // Broken by going back to the newest migration left, the other branch's, whose change the
      // record's DOWN had undone: the registry kept a field whose column was gone.
      it("rolling back a record an earlier release wrote with the branch it follows leaves registered what the database holds", async () => {
        const adapter = await openDatabase(dialect);
        cpSync(join(EARLIER_RECORD, layout, dialect), join(dir, "migrations"), {
          recursive: true,
        });
        const both = { numbers: ["color", "size"] };
        await migrated(both);

        await rolledBack(both, 2);

        const columns = await columnsOf(adapter, dialect, POSTS_TABLE);
        const fields = (await registered(adapter))[POSTS];
        for (const name of both.numbers) {
          expect(columns).not.toContain(name);
          expect(fields).not.toContain(name);
        }
      }, 240_000);

      // The way out for a project an earlier release left stuck, as the docs give it. On
      // per-language storage that record drops the translations table a second time, which its
      // snapshot does not show, so it is refused rather than recorded as applied.
      it("a record that drops a branch's collection again, as an earlier release wrote it, is settled by recording it applied", async () => {
        const adapter = await openDatabase(dialect);
        cpSync(
          join(EARLIER_DROP_RECORD, layout, dialect),
          join(dir, "migrations"),
          { recursive: true }
        );
        const merged = { numbers: ["size"] };
        const record =
          sqlFiles().find(file => file.includes("_record_merge")) ?? "";
        // CONTROL: it drops the collection the other branch's migration dropped.
        expect(upOf(record)).toContain(`DROP TABLE`);
        const migrate = () =>
          run(merged, context =>
            runMigrate({ cwd: dir, acceptDataLoss: true }, context)
          );

        const first = await migrate();
        if (layout === "per-language") {
          expect(first.code, first.said).toBe(2);
          expect(first.said).toContain(
            `nextly migrate:resolve --applied ${record.replace(/\.sql$/, "")}`
          );
          const resolved = await run(merged, context =>
            runMigrateResolve(
              { cwd: dir, applied: record.replace(/\.sql$/, "") },
              context
            )
          );
          expect(well, resolved.said).toContain(resolved.code);
          await migrated(merged);
        } else {
          expect(well, first.said).toContain(first.code);
        }

        expect(await adapter.tableExists(TAGS_TABLE)).toBe(false);
        expect(await adapter.tableExists(`${TAGS_TABLE}_locales`)).toBe(false);
        expect(await migrated(merged)).toContain("Nothing to migrate");
        const check = await checked(merged);
        expect(check.code, check.said).toBeUndefined();
        const later = { numbers: ["size", "height"] };
        await written("add_height", later);
        await migrated(later);
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toContain(
          "height"
        );
      }, 240_000);

      // Broken on per-language storage by the record dropping the collection again: its statement
      // for the translations table proves nothing, so the record was refused. And for the reading
      // that one branch's collection is not dropped by another's file, the other side: one that a
      // branch does drop is, with its translations, and is made whole when it is declared again.
      it("a collection one branch drops is dropped, and is made again where it is declared again", async () => {
        const adapter = await begin(dialect, { tags: true });
        await branches(
          { name: "drop_tags", project: {}, consent: { acceptDataLoss: true } },
          { name: "add_size", project: { tags: true, numbers: ["size"] } }
        );
        const merged = { numbers: ["size"] };
        await written("record_merge", merged, { acceptDataLoss: true });
        const said = await migrated(merged, { acceptDataLoss: true });
        // Its permissions are no longer declared once it is dropped, and not again after that.
        expect(said).not.toContain("is declared again");
        const tables = [
          TAGS_TABLE,
          ...(layout === "per-language" ? [`${TAGS_TABLE}_locales`] : []),
        ];
        for (const table of tables) {
          expect(await adapter.tableExists(table), table).toBe(false);
        }

        const again = { ...merged, tags: true };
        await written("tags_again", again);
        await migrated(again);

        for (const table of tables) {
          expect(await adapter.tableExists(table), table).toBe(true);
        }
      }, 240_000);

      // Broken by comparing the database with the newest snapshot alone: it holds the collection
      // the other branch dropped, so every run that found the branches applied was refused.
      it("a run between the branches and their record goes on, and one that lacks a table is refused", async () => {
        const adapter = await begin(dialect, { tags: true });
        const branchFiles = (
          await branches(
            {
              name: "drop_tags",
              project: {},
              consent: { acceptDataLoss: true },
            },
            { name: "add_size", project: { tags: true, numbers: ["size"] } }
          )
        ).flat();
        const merged = { numbers: ["size"] };
        await written("record_merge", merged);
        await migrated(merged, {
          acceptDataLoss: true,
          step: branchFiles.length,
        });
        expect(await adapter.tableExists(TAGS_TABLE)).toBe(false);

        // CONTROL: a table that is really gone is still named and refused.
        const behind = await runWithoutPosts(adapter, dialect, merged);
        expect(behind).toContain("DATABASE_BEHIND_MIGRATIONS");
        expect(behind).toContain(`table ${POSTS_TABLE}`);
        expect(behind).not.toContain(TAGS_TABLE);

        await migrated(merged);
        expect(await migrated(merged)).toContain("Nothing to migrate");
      }, 240_000);

      it("on a history with no branches, a dropped table is not missed and one that is gone is refused", async () => {
        const adapter = await begin(dialect, { tags: true });
        const later = { numbers: ["size"] };
        await written("drop_tags", {}, { acceptDataLoss: true });
        await written("add_size", later);
        await migrated(later, { acceptDataLoss: true });

        const behind = await runWithoutPosts(adapter, dialect, later);
        expect(behind).toContain("DATABASE_BEHIND_MIGRATIONS");
        expect(behind).toContain(`table ${POSTS_TABLE}`);
        expect(behind).not.toContain(TAGS_TABLE);

        expect(await migrated(later)).toContain("Nothing to migrate");
      }, 240_000);

      // Broken by going back to what the newest branch's snapshot records alone, which never knew
      // what the other branch added: its registry rows were removed, its tables and entries left.
      it("rolling the record back, and then a branch, leaves registered what the migrations left make", async () => {
        const adapter = await begin(dialect);
        await branches(
          {
            name: "add_tags",
            project: { tags: true, homeAndCard: true, numbers: ["color"] },
          },
          { name: "add_size", project: { numbers: ["size"] } }
        );
        const both = {
          tags: true,
          homeAndCard: true,
          numbers: ["color", "size"],
        };
        expect(upOf(await recorded(both))).toBe("");
        await migrated(both);
        const before = await registered(adapter);
        await seedOutside(adapter);
        const kept = await outside(adapter);
        // CONTROL: the registry has both branches' parts once their record is applied.
        expect(kept).toMatchObject({
          autosaves: 1,
          versionPins: 1,
          dashboardPins: 1,
        });
        expect(kept.permissions.length).toBeGreaterThan(0);
        expect(Object.keys(before).sort()).toEqual(
          [CARD, HOME, POSTS, TAGS].sort()
        );
        expect(before[POSTS]).toEqual(
          expect.arrayContaining(["color", "size"])
        );

        await rolledBack(both);
        expect(await adapter.tableExists(TAGS_TABLE)).toBe(true);
        expect(await registered(adapter)).toEqual(before);
        expect(await outside(adapter)).toEqual(kept);

        await rolledBack(both);
        expect(await registered(adapter)).toEqual({
          ...before,
          [POSTS]: before[POSTS].filter(name => name !== "size"),
        });

        await migrated(both);
        expect(await registered(adapter)).toEqual(before);
        expect(await outside(adapter)).toEqual(kept);
      }, 240_000);

      // The other way round: the newest branch still knew the collection, so its row came back.
      it("rolling the record back does not register again a collection a branch dropped", async () => {
        const adapter = await begin(dialect, { tags: true });
        await branches(
          { name: "drop_tags", project: {}, consent: { acceptDataLoss: true } },
          { name: "add_size", project: { tags: true, numbers: ["size"] } }
        );
        const merged = { numbers: ["size"] };
        await written("record_merge", merged);
        await migrated(merged, { acceptDataLoss: true });
        const before = await registered(adapter);
        expect(Object.keys(before)).toEqual([POSTS]);

        await rolledBack(merged);

        expect(await adapter.tableExists(TAGS_TABLE)).toBe(false);
        expect(await registered(adapter)).toEqual(before);
      }, 240_000);

      // The files run as the first branch's, the other's, the first's, the other's, and the record.
      it.each([
        { undone: "one branch's second migration", step: 2, left: ["height"] },
        { undone: "both branches' second migrations", step: 3, left: [] },
      ])(
        "rolling back $undone leaves the first branch's collection whole, and what the others made",
        async ({ step, left }) => {
          const adapter = await begin(dialect);
          const [first, other] = await branches(
            { name: "add_tags", project: { tags: true } },
            { name: "add_size", project: { numbers: ["size"] } }
          );
          move(other, "aside");
          const second = await written("add_height", {
            tags: true,
            numbers: ["height"],
          });
          move([...first, ...second], "aside");
          move(other, "migrations");
          await written("add_color", { numbers: ["size", "color"] });
          move([...first, ...second], "migrations");
          // CONTROL: the branches' files take turns.
          expect(
            sqlFiles()
              .slice(-3)
              .map(file => /_(add_\w+)\.sql$/.exec(file)?.[1])
          ).toEqual(["add_size", "add_height", "add_color"]);
          const both = { tags: true, numbers: ["height", "size", "color"] };
          await recorded(both);
          await migrated(both);
          const before = await registered(adapter);
          await seedOutside(adapter);
          const kept = await outside(adapter);
          expect(kept.autosaves).toBe(1);

          await rolledBack(both, step);

          const columns = await columnsOf(adapter, dialect, POSTS_TABLE);
          const gone = both.numbers.filter(
            name => ![...left, "size"].includes(name)
          );
          for (const name of gone) expect(columns).not.toContain(name);
          expect(await adapter.tableExists(TAGS_TABLE)).toBe(true);
          expect(await registered(adapter)).toEqual({
            ...before,
            [POSTS]: before[POSTS].filter(name => !gone.includes(name)),
          });
          expect(await outside(adapter)).toEqual(kept);
        },
        240_000
      );

      // Broken by naming the one change by its table and the other by its column, which never
      // matched: the merge was recorded, and where the drop runs first the other file then fails.
      it.each([
        { first: "the drop", order: ["drop", "change"] },
        { first: "the change", order: ["change", "drop"] },
      ])(
        "a collection one branch drops and the other changes is no merge to record, $first named first",
        async ({ order }) => {
          await begin(dialect, { tags: true });
          const change = {
            drop: {
              name: "drop_tags",
              project: {},
              consent: { acceptDataLoss: true as const },
            },
            change: {
              name: "rank_tags",
              project: { tags: true, tagNumbers: ["rank"] },
            },
          };
          const files = (
            await branches(
              ...order.map(each => change[each as keyof typeof change])
            )
          ).flat();

          for (const merged of [{}, { tags: true, tagNumbers: ["rank"] }]) {
            const refused = await create("record_merge", merged, {
              acceptDataLoss: true,
            });
            expect(refused.code, refused.said).not.toBeUndefined();
            expect(refused.code, refused.said).not.toBe(0);
            expect(refused.files).toEqual([]);
            expect(refused.said).toContain(TAGS_TABLE);
            for (const file of files.filter(each => !each.includes("_i18n"))) {
              if (/_(drop|rank)_tags\.sql$/.test(file)) {
                expect(refused.said).toContain(file);
              }
            }
          }
        },
        180_000
      );

      it("a collection one branch drops is refused as a merge also where the branch that changes it ran first", async () => {
        const adapter = await begin(dialect, { tags: true });
        const ranked = { tags: true, tagNumbers: ["rank"] };
        const [drop] = await branches(
          {
            name: "drop_tags",
            project: {},
            consent: { acceptDataLoss: true },
          },
          { name: "rank_tags", project: ranked }
        );
        move(drop, "aside");
        await migrated(ranked);
        move(drop, "migrations");

        const refused = await run(ranked, context =>
          runMigrate({ cwd: dir, acceptDataLoss: true }, context)
        );

        expect(well, refused.said).not.toContain(refused.code);
        expect(refused.said).toContain(TAGS_TABLE);
        expect(refused.said).not.toContain("record_merge");
        expect(await adapter.tableExists(TAGS_TABLE)).toBe(true);
      }, 180_000);

      /** `migrate:create` over `project`, which must refuse to record the merge, naming `what`. */
      const refusedToRecord = async (
        project: Project,
        what: string
      ): Promise<string> => {
        const refused = await create("record_merge", project, {
          acceptDataLoss: true,
        });
        expect(refused.files, refused.said).toEqual([]);
        expect(well, refused.said).not.toContain(refused.code);
        expect(refused.said).toContain(`They both change ${what}`);
        expect(refused.said).not.toContain("to record the merge");
        return refused.said;
      };

      it("one text field both branches add is no merge to record", async () => {
        await begin(dialect);
        const same = { texts: ["color"] };
        await branches(
          { name: "add_color", project: same },
          { name: "add_color_too", project: { ...same, numbers: ["size"] } }
        );

        await refusedToRecord({ ...same, numbers: ["size"] }, POSTS_TABLE);
      }, 180_000);

      // Broken by comparing branches only where all of them start from one migration.
      it("one field two branches add, written from different migrations, is no merge to record", async () => {
        await begin(dialect);
        const early = await written("add_color", { numbers: ["color"] });
        move(early, "aside");
        await written("add_height", { numbers: ["height"] });
        const [, late] = await branches(
          {
            name: "add_width",
            project: { numbers: ["height", "width"] },
          },
          {
            name: "add_color_too",
            project: { numbers: ["height", "color"] },
          }
        );
        move(early, "migrations");

        const said = await refusedToRecord(
          { numbers: ["height", "width", "color"] },
          `${POSTS_TABLE}.color`
        );

        for (const file of [...early, ...late]) expect(said).toContain(file);
      }, 180_000);

      // SQLite changes whether a column may be empty by making the table again as the branch knew
      // it, so what the other branch added to the table would go with the old one.
      it.each([{ first: "the field" }, { first: "the rebuild" }])(
        "on SQLite, a table one branch makes again and the other adds a field to is no merge to record, $first named first",
        async ({ first }) => {
          await begin(dialect, { numbers: ["rank"] });
          const field = {
            name: "add_color",
            project: { numbers: ["rank", "color"] },
          };
          const rebuild = {
            name: "require_rank",
            project: { numbers: ["rank"], required: ["rank"] },
            // MySQL asks before it changes the column in place.
            consent: { acceptDataLoss: true as const },
          };
          const inOrder =
            first === "the field" ? [field, rebuild] : [rebuild, field];
          await branches(...inOrder);
          const both = { numbers: ["rank", "color"], required: ["rank"] };

          if (dialect === "sqlite") {
            await refusedToRecord(both, POSTS_TABLE);
          } else {
            // Changed in place there, so both apply.
            expect(upOf(await recorded(both))).toBe("");
            await migrated(both, { acceptDataLoss: true });
          }
        },
        240_000
      );

      const everything = {
        acceptDataLoss: true as const,
        acceptMoves: true as const,
      };

      // Broken by comparing the branches' tables alone, where a group is one column whatever is
      // in it: the second file found nothing to move, and cleared what the first had moved.
      it("one move of a field between two groups made on both branches is no merge to record", async () => {
        const groups = (meta: string[], seo: string[]) => ({
          groups: { meta: { numbers: meta }, seo: { numbers: seo } },
        });
        await begin(dialect, groups(["rank", "price"], ["depth"]));
        const moved = groups(["rank"], ["depth", "price"]);
        await branches(
          { name: "move_price", project: moved, consent: everything },
          {
            name: "move_price_too",
            project: { ...moved, numbers: ["size"] },
            consent: everything,
          }
        );

        await refusedToRecord(
          { ...moved, numbers: ["size"] },
          `${POSTS_TABLE}.meta.price`
        );
      }, 180_000);

      it.each([
        {
          to: "two groups",
          other: {
            groups: {
              meta: { numbers: ["rank"] },
              seo: { numbers: ["depth"] },
              extra: { numbers: ["width", "price"] },
            },
          },
        },
        {
          to: "a group and the top level",
          other: {
            numbers: ["price"],
            groups: {
              meta: { numbers: ["rank"] },
              seo: { numbers: ["depth"] },
              extra: { numbers: ["width"] },
            },
          },
        },
      ])(
        "a field the branches move to different places, $to, is no merge to record",
        async ({ other }) => {
          await begin(dialect, {
            groups: {
              meta: { numbers: ["rank", "price"] },
              seo: { numbers: ["depth"] },
              extra: { numbers: ["width"] },
            },
          });
          const one = {
            groups: {
              meta: { numbers: ["rank"] },
              seo: { numbers: ["depth", "price"] },
              extra: { numbers: ["width"] },
            },
          };
          await branches(
            { name: "price_to_seo", project: one, consent: everything },
            { name: "price_elsewhere", project: other, consent: everything }
          );

          await refusedToRecord(other, `${POSTS_TABLE}.meta.price`);
        },
        180_000
      );

      it.each([
        { first: "the removal", order: ["remove", "add"] },
        { first: "the addition", order: ["add", "remove"] },
      ])(
        "a group one branch removes and the other adds a field to is no merge to record, $first named first",
        async ({ order }) => {
          await begin(dialect, { groups: { meta: { numbers: ["rank"] } } });
          const added = { groups: { meta: { numbers: ["rank", "note"] } } };
          const change = {
            remove: { name: "drop_meta", project: {}, consent: everything },
            add: { name: "add_note", project: added },
          };
          await branches(
            ...order.map(each => change[each as keyof typeof change])
          );

          await refusedToRecord(added, `${POSTS_TABLE}.meta`);
        },
        180_000
      );

      it("branches that change different fields inside one group are recorded, and both changes apply", async () => {
        const inside = (meta: string[], seo: string[]) => ({
          groups: { meta: { numbers: meta }, seo: { numbers: seo } },
        });
        const adapter = await begin(
          dialect,
          inside(["rank", "price"], ["depth"])
        );
        await branches(
          {
            name: "move_price",
            project: inside(["rank"], ["depth", "price"]),
            consent: everything,
          },
          {
            name: "add_note",
            project: inside(["rank", "price", "note"], ["depth", "width"]),
          }
        );
        const both = inside(["rank", "note"], ["depth", "price", "width"]);

        expect(upOf(await recorded(both))).toBe("");
        await migrated(both, { acceptDataLoss: true });
        expect(await columnsOf(adapter, dialect, POSTS_TABLE)).toEqual(
          expect.arrayContaining(["meta", "seo"])
        );
      }, 180_000);

      // Broken by leaving the group out of the columns both make together where one branch removed
      // its only text: the record added the column again, and its DOWN dropped it with the other
      // branch's text in it.
      it("a group one branch leaves with no text and the other adds a text to keeps its texts when the record is rolled back", async () => {
        const meta = (...texts: string[]) => ({
          groups: { meta: { numbers: ["rank"], texts } },
        });
        await begin(dialect, meta("subtitle"));
        await branches(
          {
            name: "drop_subtitle",
            project: meta(),
            consent: everything,
          },
          { name: "add_note", project: meta("subtitle", "note") }
        );

        const files = await written("record_merge", meta("note"), everything);

        for (const file of files) {
          expect(textOf(file), file).not.toMatch(/\bCOLUMN\b[^;]*\bmeta\b/i);
        }
        await migrated(meta("note"), { acceptDataLoss: true });
      }, 180_000);

      it.each([
        { kept: "size", dropped: "color", end: "the newest" },
        { kept: "color", dropped: "size", end: "an older" },
      ])(
        "a merged configuration that keeps only $end branch's change drops the other's, with consent",
        async ({ kept, dropped }) => {
          const adapter = await begin(dialect);
          await branches(
            { name: "add_color", project: { numbers: ["color"] } },
            { name: "add_size", project: { numbers: ["size"] } }
          );
          const merged = { numbers: [kept] };

          const refused = await create("record_merge", merged);
          expect(refused.code, refused.said).toBe(1);
          expect(refused.said).toContain(dropped);
          expect(refused.files).toEqual([]);

          const files = await written("record_merge", merged, {
            acceptDataLoss: true,
          });
          expect(files).toHaveLength(1);
          expect(upOf(files[0])).not.toMatch(
            new RegExp(`\\bADD\\b[^;]*${kept}`, "i")
          );
          await migrated(merged, { acceptDataLoss: true });
          const columns = await columnsOf(adapter, dialect, POSTS_TABLE);
          expect(columns).toContain(kept);
          expect(columns).not.toContain(dropped);
        },
        240_000
      );
    }
  );
}
