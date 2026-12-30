/**
 * A project folder of the Schema Builder's, for the tests that follow its saves to the commands
 * that read what they wrote: a development instance whose definition file and migrations are in a
 * folder of the test's own, databases to deploy that folder to, and `migrate:check`,
 * `migrate:create` and `nextly migrate` run over it as the CLI runs them.
 *
 * The test file stands in for the config loader (a `vi.mock`, which only the file itself can
 * hoist), handing the commands `builderProjectConfig()`.
 */
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { vi } from "vitest";

import { createScratchDatabase } from "../../../../../__tests__/helpers/fresh-database";
import { runMigrate } from "../../../../../cli/commands/migrate";
import { runMigrateCheck } from "../../../../../cli/commands/migrate-check";
import { runMigrateCreate } from "../../../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../../../cli/program";
import { createLogger } from "../../../../../cli/utils/logger";
import { defineConfig } from "../../../../../config";
import { createAdapter } from "../../../../../database/factory";
import { dispatchCollections } from "../../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../../dispatcher/handlers/single-dispatcher";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../../services";
import { _resetBootMigrationsGateForTest } from "../../../../../init/boot-migrations-gate";
import { _resetEnvCache } from "../../../../../shared/lib/env";
import { setNonInteractive } from "../../../migrate/can-prompt";
import { parseSqlSections } from "../../../migrate/sql-sections";

/** The three kinds the Schema Builder saves, as the definition file and the registries hold each. */
export const KINDS = {
  collection: {
    listed: "collections",
    recorded: "collections",
    registry: "dynamic_collections",
  },
  single: {
    listed: "singles",
    recorded: "singles",
    registry: "dynamic_singles",
  },
  fieldGroup: {
    listed: "components",
    recorded: "fieldGroups",
    registry: "dynamic_field_groups",
  },
} as const;
export type Kind = keyof typeof KINDS;

type Json = Record<string, unknown>;

const DB = {
  migrationsDir: "./database/history",
  uiSchemaFile: "./schema/builder.json",
};
/** The site's languages, so an entity may be translated. */
const LOCALIZATION = { locales: ["en", "de"], defaultLocale: "en" };

/** The project's configuration: everything in it was made in the Schema Builder. */
export const builderProjectConfig = () =>
  defineConfig({ collections: [], localization: LOCALIZATION, db: DB });

/** What a command did: the code it ended with, and every line it printed. */
export interface Ran {
  code: number;
  said: string;
}

/** The address every entity of these tests has. */
export const SLUG = "thing";

export class BuilderProject {
  private instance: TestNextly | undefined;
  private drops: Array<() => Promise<void>> = [];
  private files = 0;

  private constructor(
    readonly root: string,
    private readonly dialect: TestDialect,
    private readonly perLanguageStorage: boolean
  ) {}

  /**
   * A project with a development instance running over a database of its own, on the earlier
   * storage layout unless `perLanguageStorage` asks for the one every site has today.
   */
  static async open(
    dialect: TestDialect,
    perLanguageStorage = false
  ): Promise<BuilderProject> {
    const project = new BuilderProject(
      await mkdtemp(join(tmpdir(), "nextly-builder-project-")),
      dialect,
      perLanguageStorage
    );
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DB_DIALECT", dialect);
    await project.develop(await project.database());
    return project;
  }

  /**
   * A project made from the repository's `template` as a visual project is: the template's
   * migrations folder copied in as the scaffold copies it, with its older-format snapshot, and
   * nothing declared in the configuration. `nextly migrate` deploys that folder onto a database
   * that holds nothing, and the development instance then runs over that database, so the Schema
   * Builder starts from the template's entities as a fresh site's does.
   */
  static async fromTemplate(
    dialect: TestDialect,
    template: string
  ): Promise<BuilderProject> {
    const project = new BuilderProject(
      await mkdtemp(join(tmpdir(), "nextly-builder-project-")),
      dialect,
      // The layout the template's migration makes its tables in: translatable values per language.
      true
    );
    cpSync(
      fileURLToPath(
        new URL(
          `../../../../../../../../templates/${template}/migrations`,
          import.meta.url
        )
      ),
      project.migrations(),
      { recursive: true }
    );
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DB_DIALECT", dialect);
    const url = await project.database();
    const deployed = await project.migrate(url);
    if (deployed.code !== 0) {
      throw new Error(`nextly migrate refused the template: ${deployed.said}`);
    }
    await project.develop(url);
    return project;
  }

  async close(): Promise<void> {
    await this.stop();
    // A start that refused its migrations refuses every later one in this process.
    _resetBootMigrationsGateForTest();
    vi.unstubAllEnvs();
    _resetEnvCache();
    for (const drop of this.drops) await drop().catch(() => undefined);
    await rm(this.root, { recursive: true, force: true });
  }

  async stop(): Promise<void> {
    await this.instance?.destroy().catch(() => undefined);
    this.instance = undefined;
  }

  /** A new database that holds nothing, by its address. */
  async database(): Promise<string> {
    if (this.dialect === "sqlite") {
      this.files += 1;
      return `file:${join(this.root, `database-${this.files}.db`)}`;
    }
    const scratch = await createScratchDatabase(this.dialect, "nextly_bsr");
    this.drops.push(scratch.drop);
    return scratch.url;
  }

  /** Point the commands at `url`. */
  private use(url: string): void {
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
  }

  private async connect(url: string) {
    this.use(url);
    return createAdapter({ type: this.dialect, url } as Parameters<
      typeof createAdapter
    >[0]);
  }

  private async develop(url: string): Promise<void> {
    this.instance = await createTestNextly({
      adapter: (await this.connect(url)) as never,
      basePath: this.root,
      localization: LOCALIZATION,
      perLanguageStorage: this.perLanguageStorage,
      db: DB,
    });
  }

  /**
   * A production start over `url` that runs its own migrations, from the project's folder, as a
   * deployed site with `db.runMigrationsOnBoot` makes one. Answers what it warned about.
   */
  async productionStart(url: string): Promise<string> {
    await this.stop();
    const warned: string[] = [];
    const from = process.cwd();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    process.chdir(this.root);
    try {
      this.instance = await createTestNextly({
        adapter: (await this.connect(url)) as never,
        basePath: this.root,
        localization: LOCALIZATION,
        perLanguageStorage: this.perLanguageStorage,
        db: { ...DB, runMigrationsOnBoot: true },
        logger: {
          ...createLogger({ quiet: true }),
          warn: (line: string) => {
            warned.push(line);
          },
        } as never,
      });
      return warned.join("\n");
    } finally {
      process.chdir(from);
      vi.stubEnv("NODE_ENV", "development");
      _resetEnvCache();
    }
  }

  // --- What the Schema Builder and the API send ---

  async create(kind: Kind, body: Json): Promise<void> {
    if (kind === "collection") {
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: SLUG, ...body }
      );
    } else if (kind === "single") {
      await dispatchSingles("createSingle", {}, { slug: SLUG, ...body });
    } else {
      await dispatchComponents("createComponent", {}, { slug: SLUG, ...body });
    }
  }

  async update(kind: Kind, body: Json): Promise<void> {
    if (kind === "collection") {
      await dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: SLUG },
        body
      );
    } else if (kind === "single") {
      await dispatchSingles("updateSingleSchema", { slug: SLUG }, body);
    } else {
      await dispatchComponents("updateComponent", { slug: SLUG }, body);
    }
  }

  /** Deletes collections in one request, as the Builder's list does for one and for several. */
  async deleteCollections(slugs: readonly string[]): Promise<void> {
    const [first = "", ...rest] = slugs;
    await dispatchCollections(
      {} as ServiceContainer,
      "deleteCollection",
      {
        collectionName: first,
        ...(rest.length === 0 ? {} : { together: rest.join(",") }),
      },
      undefined
    );
  }

  /** A save of changed fields, as the Builder previews and then applies one, with its `answers`. */
  async saveFields(
    kind: Kind,
    fields: readonly Json[],
    answers: Json = {}
  ): Promise<void> {
    await this.saveFieldsAt(kind, SLUG, fields, answers);
  }

  /** {@link saveFields} of the entity at `slug`: one the test did not create, a template's say. */
  async saveFieldsAt(
    kind: Kind,
    slug: string,
    fields: readonly Json[],
    answers: Json = {}
  ): Promise<void> {
    const send = (preview: boolean, body: Json): Promise<unknown> => {
      if (kind === "collection") {
        return dispatchCollections(
          {} as ServiceContainer,
          preview ? "previewSchemaChanges" : "applySchemaChanges",
          { collectionName: slug },
          body
        );
      }
      return kind === "single"
        ? dispatchSingles(
            preview ? "previewSingleSchemaChanges" : "applySingleSchemaChanges",
            { slug },
            body
          )
        : dispatchComponents(
            preview
              ? "previewComponentSchemaChanges"
              : "applyComponentSchemaChanges",
            { slug },
            body
          );
    };
    const shown = (await (
      (await send(true, { fields })) as Response
    ).json()) as {
      schemaVersion: number;
    };
    await send(false, {
      fields,
      confirmed: true,
      schemaVersion: shown.schemaVersion,
      ...answers,
    });
  }

  // --- The files ---

  private readonly definitionPath = () => join(this.root, DB.uiSchemaFile);
  private readonly migrations = () => join(this.root, DB.migrationsDir);

  /** The addresses the definition file lists of a kind, in order. */
  listed(kind: Kind): unknown[] {
    const file = JSON.parse(readFileSync(this.definitionPath(), "utf-8")) as {
      [list: string]: Json[];
    };
    return (file[KINDS[kind].listed] ?? []).map(entry => entry.slug);
  }

  /** The entity's entry in the definition file. */
  entry(kind: Kind): Json {
    const file = JSON.parse(readFileSync(this.definitionPath(), "utf-8")) as {
      [list: string]: Json[];
    };
    const found = file[KINDS[kind].listed]?.find(e => e.slug === SLUG);
    if (found === undefined) throw new Error(`${kind} is not in the file`);
    return found;
  }

  /** Edits the entity's entry in the definition file, as a person or an earlier admin wrote it. */
  editEntry(kind: Kind, edit: (entry: Json) => Json): void {
    const file = JSON.parse(readFileSync(this.definitionPath(), "utf-8")) as {
      [list: string]: Json[];
    };
    const { listed } = KINDS[kind];
    file[listed] = (file[listed] ?? []).map(entry =>
      entry.slug === SLUG ? edit(entry) : entry
    );
    writeFileSync(this.definitionPath(), JSON.stringify(file, null, 2));
  }

  /** The migration files, oldest first. */
  migrationFiles(): string[] {
    return readdirSync(this.migrations())
      .filter(name => name.endsWith(".sql"))
      .sort();
  }

  /** The statements a migration file runs forward, as the runner reads them. */
  upSql(name: string): string {
    return parseSqlSections(
      readFileSync(join(this.migrations(), name), "utf-8")
    ).upSql;
  }

  /** What the newest migration says it changes of the entities' settings. */
  newestSettingsChanges(): string {
    const name = this.migrationFiles().at(-1) ?? "";
    return readFileSync(join(this.migrations(), name), "utf-8")
      .split("\n")
      .filter(line => line.startsWith("-- Settings:"))
      .join("\n");
  }

  /** The newest migration's snapshot, where it is, and what it records of the entity. */
  private newestRecord(kind: Kind) {
    const meta = join(this.migrations(), "meta");
    const newest = readdirSync(meta)
      .filter(name => name.endsWith(".snapshot.json"))
      .sort()
      .at(-1);
    const path = join(meta, newest ?? "");
    const snapshot = JSON.parse(readFileSync(path, "utf-8")) as {
      entities: Record<string, Record<string, { settings: Json }>>;
    };
    const record = snapshot.entities[KINDS[kind].recorded]?.[SLUG];
    if (record === undefined) throw new Error(`${kind} is not recorded`);
    return { path, snapshot, record };
  }

  /** The settings the newest migration records of the entity. */
  recorded(kind: Kind): Json {
    return this.newestRecord(kind).record.settings;
  }

  /** Edits the settings the newest migration records of the entity. */
  editRecord(kind: Kind, edit: (settings: Json) => Json): void {
    const { path, snapshot, record } = this.newestRecord(kind);
    record.settings = edit(record.settings);
    writeFileSync(path, JSON.stringify(snapshot, null, 2));
  }

  // --- The commands ---

  private async command(
    run: (context: CommandContext) => Promise<void>
  ): Promise<Ran> {
    const said: string[] = [];
    const capture = (line: string) => {
      said.push(line);
    };
    const context = {
      logger: {
        ...createLogger({ quiet: true }),
        error: capture,
        info: capture,
        success: capture,
        warn: capture,
      },
      options: {},
      cwd: this.root,
    } as CommandContext;
    const printed = vi.spyOn(console, "error").mockImplementation(line => {
      said.push(String(line));
    });
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`exit ${String(code)}`);
    });
    setNonInteractive(true);
    try {
      await run(context);
      return { code: 0, said: said.join("\n") };
    } catch (error) {
      const ended = /^exit (\d+)$/.exec((error as Error).message);
      if (ended === null) throw error;
      return { code: Number(ended[1]), said: said.join("\n") };
    } finally {
      setNonInteractive(false);
      exit.mockRestore();
      printed.mockRestore();
    }
  }

  check(): Promise<Ran> {
    return this.command(context =>
      runMigrateCheck({ cwd: this.root, dialect: this.dialect }, context)
    );
  }

  migrateCreate(name: string): Promise<Ran> {
    return this.command(context =>
      runMigrateCreate(name, { cwd: this.root, dialect: this.dialect }, context)
    );
  }

  migrate(url: string): Promise<Ran> {
    this.use(url);
    return this.command(context => runMigrate({ cwd: this.root }, context));
  }

  /** The entity's registry row in `url`, or in the instance's own database: its settings, parsed. */
  async row(kind: Kind, url?: string): Promise<Json> {
    const found = await this.registryRow(kind, SLUG, url);
    const settings = [
      "admin",
      "description",
      "status",
      "localized",
      "versions",
      "revalidate",
      "webhooks",
      "workflow",
      "hooks",
    ];
    return Object.fromEntries(
      settings
        .filter(name => name in found)
        .map(name => [name, parsed(found[name])])
    );
  }

  /** The fields the instance's registry row of the entity at `slug` holds, as the Builder reads them. */
  async registeredFields(kind: Kind, slug: string): Promise<Json[]> {
    const fields = parsed((await this.registryRow(kind, slug)).fields);
    if (!Array.isArray(fields)) throw new Error(`${slug} has no fields`);
    return fields as Json[];
  }

  /** The registry row of the entity at `slug` in `url`, or in the instance's own database. */
  private async registryRow(
    kind: Kind,
    slug: string,
    url?: string
  ): Promise<Json> {
    const own = url === undefined ? this.instance?.adapter : undefined;
    const adapter = own ?? (await this.connect(url ?? ""));
    const quote = this.dialect === "mysql" ? "`" : '"';
    const q = (name: string) => `${quote}${name}${quote}`;
    try {
      const [found] = await adapter.executeQuery<Json>(
        `SELECT * FROM ${q(KINDS[kind].registry)} WHERE ${q("slug")} = '${slug}'`
      );
      if (found === undefined) throw new Error(`${slug} is not registered`);
      return found;
    } finally {
      if (own === undefined) await adapter.disconnect();
    }
  }
}

/** A stored value as the runtime reads it, whichever way the dialect hands it back. */
function parsed(value: unknown): unknown {
  if (typeof value === "boolean") return Number(value);
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
