/**
 * What the suites over moves of text kept for each language share: a project folder and the
 * databases it is run against, one entity of each kind (`KINDS`) written and read in each language
 * through the Direct API, and the two roads that carry a move: the Schema Builder's dialog and
 * `nextly migrate:create`. Either road's files are replayed the same way, by `nextly migrate` and
 * `nextly migrate:down`, on a database of its own reached through `DATABASE_URL` as an app's is.
 *
 * A suite mocks the configuration loader and hands the commands' configuration over through
 * `loaded`, since a mock is only hoisted in the file that makes it.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { expect, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { runMigrate } from "../../../../cli/commands/migrate";
import { runMigrateCheck } from "../../../../cli/commands/migrate-check";
import { runMigrateCreate } from "../../../../cli/commands/migrate-create";
import { runMigrateDown } from "../../../../cli/commands/migrate-down";
import { runMigrateResolve } from "../../../../cli/commands/migrate-resolve";
import type { CommandContext } from "../../../../cli/program";
import { createLogger } from "../../../../cli/utils/logger";
import { defineConfig } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { container } from "../../../../di/container";
import { clearServices, shutdownServices } from "../../../../di/register";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import { _resetEnvCache } from "../../../../shared/lib/env";
import type { CollectionService } from "../../../collections/services/collection-service";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";
import type { LocaleTranslationMeta } from "../../../i18n/companion-join";
import { setNonInteractive } from "../../migrate/can-prompt";

export type Field = Record<string, unknown>;
export type Values = Record<string, unknown>;
export interface Move {
  from: string[];
  to: string[];
}

export const LOCALES = ["en", "es"] as const;
export type Locale = (typeof LOCALES)[number];
const LOCALIZATION = { locales: [...LOCALES], defaultLocale: "en" };
const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

export const text = (name: string, extra: Field = {}): Field => ({
  name,
  type: "text",
  ...extra,
});
export const number = (name: string): Field => ({ name, type: "number" });
export const group = (
  name: string,
  fields: Field[],
  extra: Field = {}
): Field => ({ name, type: "group", fields, ...extra });

/** The configuration the commands load, which each suite's mocked loader answers. */
export const loaded: { config: unknown } = { config: undefined };

/** What `loadConfig` answers in place of a file read from the project. */
export const loadConfigFromTheSuite = async () => ({
  config: loaded.config,
  dependencies: [],
});

/** One entity whose fields move, of one kind. */
export interface Subject {
  kind: "collection" | "single" | "fieldGroup";
  slug: string;
  /** Its table; its translations are in `<table>_locales`. */
  table: string;
  localized: boolean;
  /** Its other settings, as its declaration states them, such as its working drafts. */
  settings?: Values;
  /** The collection a field group is placed in, where it is not placed directly in one. */
  holder?: { slug: string; fields: Field[] };
}

/** An entity of each kind; an untranslated collection keeps its text for each language too. */
export const COLLECTION: Subject = {
  kind: "collection",
  slug: "tmv_posts",
  table: "dc_tmv_posts",
  localized: true,
};
export const UNTRANSLATED: Subject = {
  ...COLLECTION,
  slug: "tmv_notes",
  table: "dc_tmv_notes",
  localized: false,
};
export const SINGLE: Subject = {
  kind: "single",
  slug: "tmv_home",
  table: "single_tmv_home",
  localized: true,
};
/** A field group placed directly in a collection, so its values are rows of its own table. */
export const FIELD_GROUP: Subject = {
  kind: "fieldGroup",
  slug: "tmv_card",
  table: "fg_tmv_card",
  localized: true,
};
/** The collection placing `FIELD_GROUP`, whose entries hold its values. */
export const HOST = "tmv_pages";
const CARD_FIELD: Field = {
  name: "card",
  type: "component",
  component: FIELD_GROUP.slug,
};

export const KINDS = [
  { named: "a translated collection", subject: COLLECTION },
  { named: "a translated Single", subject: SINGLE },
  { named: "a field group placed directly", subject: FIELD_GROUP },
] as const;

/** A database of a test's own. */
export interface Database {
  dialect: TestDialect;
  url: string;
}

/** The project folder; none until `openProject`, so nothing is ever written into the package. */
let dir: string | undefined;
let closers: Array<() => Promise<void>> = [];
let databases = 0;
let languagesDeclared = true;

/** The project's config declares no languages from here on: they are a matter of its settings. */
export function declareNoLanguages(): void {
  languagesDeclared = false;
}

/** The languages the config declares, where it does. */
const localization = () =>
  languagesDeclared ? { localization: LOCALIZATION } : {};

/** The open project's folder. */
export function projectDir(): string {
  if (dir === undefined) throw new Error("no project is open");
  return dir;
}

/** Makes the project folder; called before each test. */
export function openProject(): void {
  dir = mkdtempSync(join(tmpdir(), "nextly-translated-moves-"));
  mkdirSync(join(dir, "migrations"));
  languagesDeclared = true;
  // The schema dialogs apply their change, and write its migration, in development only.
  vi.stubEnv("NODE_ENV", "development");
}

/** Closes the running app, drops the test's databases and removes the folder; after each test. */
export async function closeProject(): Promise<void> {
  await shutdownServices().catch(() => {});
  clearServices();
  for (const close of closers.splice(0)) await close();
  loaded.config = undefined;
  setNonInteractive(false);
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(projectDir(), { recursive: true, force: true });
  dir = undefined;
}

/** A new, empty database, which nothing reaches until `start` or a command is given it. */
export async function openDatabase(dialect: TestDialect): Promise<Database> {
  if (dialect === "sqlite") {
    databases += 1;
    return {
      dialect,
      url: `file:${join(projectDir(), `app-${databases}.db`)}`,
    };
  }
  const scratch = await createScratchDatabase(dialect, "nextly_tmv_moves");
  // Last, once every connection to it is closed.
  closers.push(() => scratch.drop());
  return { dialect, url: scratch.url };
}

/** Points the app's environment at `db`, as a deploy's environment does. */
function reach(db: Database): void {
  vi.stubEnv("DB_DIALECT", db.dialect);
  vi.stubEnv("DATABASE_URL", db.url);
  _resetEnvCache();
}

/** The collection a field group's values are entered in, and its fields. */
const holderFields = ({ holder }: Subject): { slug: string; fields: Field[] } =>
  holder ?? { slug: HOST, fields: [CARD_FIELD] };

/** The definitions of a project holding `subject` with `fields`, as its config declares them. */
function definitions(subject: Subject, fields: Field[]): Values {
  const entity = {
    slug: subject.slug,
    localized: subject.localized,
    ...subject.settings,
    fields,
  };
  if (subject.kind === "collection") return { collections: [entity] };
  if (subject.kind === "single") return { singles: [entity] };
  return {
    fieldGroups: [entity],
    collections: [{ localized: true, ...holderFields(subject) }],
  };
}

/**
 * Starts the app over `db`, a process of its own as far as the database can tell: with `declared`,
 * as a project whose config declares those definitions; without, as one the Schema Builder defines.
 */
export async function start(
  db: Database,
  declared?: { subject: Subject; fields: Field[] }
): Promise<TestNextly> {
  await shutdownServices().catch(() => {});
  clearServices();
  clearRegistryRowCache();
  reach(db);
  const adapter = (await createAdapter({
    type: db.dialect,
    url: db.url,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
  closers.unshift(() => adapter.disconnect().catch(() => {}));
  return createTestNextly({
    adapter: adapter as never,
    basePath: projectDir(),
    db: DB,
    ...localization(),
    ...(declared === undefined
      ? {}
      : definitions(declared.subject, declared.fields)),
  } as never);
}

/** The names of the migration files written so far, oldest first. */
export const files = (): string[] =>
  readdirSync(join(projectDir(), "migrations"))
    .filter(name => name.endsWith(".sql"))
    .sort();

/** The project's folder of migrations. */
export const migrationsDir = (): string => join(projectDir(), "migrations");

/** How a command ended, and everything it said. */
export interface Said {
  ok: boolean;
  said: string;
}

/** Runs one command over the project, its answer and its exit read back rather than thrown. */
async function running(
  db: Database,
  config: Values,
  run: (context: CommandContext) => Promise<void>
): Promise<Said> {
  reach(db);
  loaded.config = defineConfig({
    ...config,
    db: DB,
    ...localization(),
  } as never);
  setNonInteractive(true);
  const said: string[] = [];
  const capture = (message: unknown) => {
    said.push(String(message));
    return true;
  };
  const exits: number[] = [];
  const spies = [
    vi.spyOn(process.stderr, "write").mockImplementation(capture),
    vi.spyOn(console, "error").mockImplementation(capture),
    vi.spyOn(process, "exit").mockImplementation(code => {
      exits.push(Number(code ?? 0));
      throw new Error(`exit ${String(code)}`);
    }),
  ];
  const logger = createLogger({ quiet: true });
  try {
    await run({
      logger: new Proxy(logger, {
        get: (target, name) =>
          typeof Reflect.get(target, name) === "function"
            ? capture
            : Reflect.get(target, name),
      }),
      options: {},
      cwd: projectDir(),
    } as unknown as CommandContext);
    return { ok: true, said: said.join("\n") };
  } catch (error) {
    said.push(
      String(error),
      JSON.stringify((error as { publicData?: unknown }).publicData ?? null)
    );
    // A command that ends its process with 0 ended well.
    return { ok: exits[0] === 0, said: said.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
    await shutdownServices().catch(() => {});
    clearServices();
    clearRegistryRowCache();
  }
}

/** The declarations a command reads: a config's, or none where the Schema Builder defines all. */
export type Declared = { subject: Subject; fields: Field[] } | undefined;

const configOf = (declared: Declared): Values =>
  declared === undefined ? {} : definitions(declared.subject, declared.fields);

/** `nextly migrate:create <name>`, every move it finds accepted, and every rename on request. */
export const migrateCreate = (
  db: Database,
  name: string,
  declared: Declared,
  options: { acceptRenames?: boolean } = {}
): Promise<Said> =>
  running(db, configOf(declared), context =>
    runMigrateCreate(
      name,
      {
        cwd: projectDir(),
        acceptDataLoss: true,
        acceptMoves: true,
        ...options,
      },
      context
    )
  );

/** `nextly migrate`, for the next `step` files or all of them, its deletions agreed to. */
export const migrate = (
  db: Database,
  declared: Declared,
  { step, consents = true }: { step?: number; consents?: boolean } = {}
): Promise<Said> =>
  running(db, configOf(declared), context =>
    runMigrate(
      {
        cwd: projectDir(),
        backupConfirmed: true,
        ...(consents ? { acceptDataLoss: true } : {}),
        ...(step === undefined ? {} : { step }),
      } as Parameters<typeof runMigrate>[0],
      context
    )
  );

/** `nextly migrate:down` of the newest `step` files. */
export const migrateDown = (
  db: Database,
  declared: Declared,
  step = 1
): Promise<Said> =>
  running(db, configOf(declared), context =>
    runMigrateDown(
      { cwd: projectDir(), step, allowDataLoss: true, yes: true } as Parameters<
        typeof runMigrateDown
      >[0],
      context
    )
  );

/** `nextly migrate:resolve --applied <file>`, or `--failed-cleanup <file>`. */
export const migrateResolve = (
  db: Database,
  declared: Declared,
  options: { applied: string } | { failedCleanup: string }
): Promise<Said> =>
  running(db, configOf(declared), context =>
    runMigrateResolve({ cwd: projectDir(), ...options }, context)
  );

/** `nextly migrate:check` over the project. */
export const migrateCheck = (db: Database, declared: Declared): Promise<Said> =>
  running(db, configOf(declared), context =>
    runMigrateCheck({ cwd: projectDir() }, context)
  );

/** Creates `subject` with `fields` in the Schema Builder, and what holds it for a field group. */
export async function createInBuilder(
  t: TestNextly,
  subject: Subject,
  fields: Field[]
): Promise<void> {
  const { slug, localized, settings = {} } = subject;
  const createCollection = (name: string, own: Field[], translated: boolean) =>
    t.getService("collectionService").createCollection(
      {
        name,
        label: name,
        localized: translated,
        ...(name === slug ? settings : {}),
        fields: own,
      } as Parameters<CollectionService["createCollection"]>[0],
      {}
    );
  if (subject.kind === "collection") {
    await createCollection(slug, fields, localized);
  } else if (subject.kind === "single") {
    await dispatchSingles(
      "createSingle",
      {},
      { slug, label: slug, localized, ...settings, fields }
    );
  } else {
    await dispatchComponents(
      "createComponent",
      {},
      { slug, label: slug, localized, ...settings, fields }
    );
    const holder = holderFields(subject);
    await createCollection(holder.slug, holder.fields, true);
  }
  clearRegistryRowCache();
}

/** The version of `subject` the dialog sends back with its save. */
async function versionOf(t: TestNextly, subject: Subject): Promise<number> {
  const table = {
    collection: "dynamic_collections",
    single: "dynamic_singles",
    fieldGroup: "dynamic_field_groups",
  }[subject.kind];
  const [row] = await (t.adapter as unknown as DrizzleAdapter).select<{
    schemaVersion: unknown;
  }>(table, {
    where: { and: [{ column: "slug", op: "=", value: subject.slug }] },
  });
  return Number(row?.schemaVersion ?? 1);
}

/** A request to the Schema Builder's dispatcher over `subject`: its review, or its save. */
async function dispatch(
  subject: Subject,
  operation: "preview" | "apply",
  body: object
): Promise<unknown> {
  const { slug } = subject;
  const preview = operation === "preview";
  if (subject.kind === "collection") {
    return dispatchCollections(
      {} as ServiceContainer,
      preview ? "previewSchemaChanges" : "applySchemaChanges",
      { collectionName: slug },
      body
    );
  }
  if (subject.kind === "single") {
    return dispatchSingles(
      preview ? "previewSingleSchemaChanges" : "applySingleSchemaChanges",
      { slug },
      body
    );
  }
  return dispatchComponents(
    preview ? "previewComponentSchemaChanges" : "applyComponentSchemaChanges",
    { slug },
    body
  );
}

/** What a refusal tells the person: each field's code and message, or its own. */
function refusalOf(error: unknown): string {
  if (!NextlyError.is(error)) throw error;
  const { errors } = (error.publicData ?? {}) as {
    errors?: { code: string; message: string }[];
  };
  return errors === undefined
    ? `${error.code}: ${error.publicMessage}`
    : errors.map(each => `${each.code}: ${each.message}`).join("\n");
}

/** The dialog's save of `fields` with `moves`: undefined where it saved, or what it refused with. */
export async function saveInBuilder(
  t: TestNextly,
  subject: Subject,
  fields: Field[],
  moves: Move[],
  /** The dialog's other answers, and its translation switch. */
  answers: Values = {}
): Promise<string | undefined> {
  const schemaVersion = await versionOf(t, subject);
  try {
    await dispatch(subject, "apply", {
      fields,
      confirmed: true,
      schemaVersion,
      hints: { moves },
      ...answers,
    });
    return undefined;
  } catch (error) {
    return refusalOf(error);
  } finally {
    clearRegistryRowCache();
  }
}

/**
 * The dialog's review of the same save: the lines it shows the person and the fields it counts
 * among the removed, or its refusal.
 */
export async function reviewInBuilder(
  subject: Subject,
  fields: Field[],
  moves: Move[]
): Promise<{
  notices: string[];
  removed: { name: string; rowCount: number }[];
  refused?: string;
}> {
  try {
    const response = await dispatch(subject, "preview", {
      fields,
      hints: { moves },
    });
    const body =
      response instanceof Response
        ? ((await response.json()) as Values)
        : ((response as { data?: Values }).data ?? (response as Values));
    const { notices = [], changes } = body as {
      notices?: string[];
      changes?: { removed?: { name: string; rowCount: number }[] };
    };
    return { notices, removed: changes?.removed ?? [] };
  } catch (error) {
    return { notices: [], removed: [], refused: refusalOf(error) };
  } finally {
    clearRegistryRowCache();
  }
}

/** Rows of one statement on the app's database. */
export const query = <T = Values>(
  t: TestNextly,
  statement: string
): Promise<T[]> =>
  (t.adapter as unknown as DrizzleAdapter).executeQuery(
    statement
  ) as unknown as Promise<T[]>;

/** A name quoted for the app's database. */
export const quoted =
  (dialect: TestDialect) =>
  (name: string): string =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

/** The columns `table` has in the database, sorted; none where it has no such table. */
export async function columnsOf(
  t: TestNextly,
  dialect: TestDialect,
  table: string
): Promise<string[]> {
  const rows = await query<{ name: string }>(
    t,
    dialect === "mysql"
      ? `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`
      : dialect === "sqlite"
        ? `SELECT name FROM pragma_table_info('${table}')`
        : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`
  );
  return rows.map(row => row.name).sort();
}

/** A stored JSON value, which SQLite and MySQL may hand over as text. */
export const parsed = (value: unknown): unknown =>
  typeof value === "string" ? (JSON.parse(value) as unknown) : value;

/** Which collection holds `subject`'s values, and how an entry's own values are laid in its data. */
const holderOf = (subject: Subject) => ({
  collection: subject.kind === "fieldGroup" ? HOST : subject.slug,
  wrapped: (values: Values): Values =>
    subject.kind === "fieldGroup" ? { card: values } : values,
  unwrapped: (entry: Values): Values =>
    subject.kind === "fieldGroup" ? ((entry.card ?? {}) as Values) : entry,
});

/** The id of the entry whose slug is `entry`, or undefined where there is none. */
export async function idOf(
  t: TestNextly,
  subject: Subject,
  entry: string
): Promise<string | undefined> {
  const { items } = await t.nextly.find({
    collection: holderOf(subject).collection as never,
    limit: 50,
    overrideAccess: true,
  } as never);
  const found = (items as Values[]).find(item => item.slug === entry);
  return found === undefined ? undefined : String(found.id);
}

/** Saves `values` as `entry`'s in `locale`, the entry made where it is not there yet. */
export async function write(
  t: TestNextly,
  subject: Subject,
  entry: string,
  locale: Locale,
  values: Values
): Promise<void> {
  if (subject.kind === "single") {
    await t.nextly.updateSingle({
      slug: subject.slug as never,
      data: { ...values, _overwrite: true },
      locale,
      overrideAccess: true,
    } as never);
    return;
  }
  const { collection, wrapped } = holderOf(subject);
  const id = await idOf(t, subject, entry);
  if (id === undefined) {
    await t.nextly.create({
      collection: collection as never,
      locale,
      data: { title: entry, slug: entry, ...wrapped(values) } as never,
      overrideAccess: true,
    } as never);
    return;
  }
  await t.nextly.update({
    collection: collection as never,
    id: id as never,
    locale,
    data: { ...wrapped(values), _overwrite: true } as never,
    overrideAccess: true,
  } as never);
}

/** `entry`'s values as `locale` reads them; `alone` leaves out the default language's behind it. */
export async function read(
  t: TestNextly,
  subject: Subject,
  entry: string,
  locale: Locale,
  alone = false
): Promise<Values> {
  const language = {
    locale,
    ...(alone ? { fallbackLocale: false } : {}),
    overrideAccess: true,
  };
  if (subject.kind === "single") {
    return (await t.nextly.findSingle({
      slug: subject.slug as never,
      ...language,
    } as never)) as Values;
  }
  const { collection, unwrapped } = holderOf(subject);
  const { items } = await t.nextly.find({
    collection: collection as never,
    limit: 50,
    ...language,
  } as never);
  const found = (items as Values[]).find(item => item.slug === entry);
  if (found === undefined) throw new Error(`no entry ${entry}`);
  return unwrapped(found);
}

/** The value at `path`, or null where it, or a group on the way, is not there. */
export function valueAt(values: unknown, path: readonly string[]): unknown {
  let at = values;
  for (const key of path) {
    if (at === null || typeof at !== "object") return null;
    at = (at as Values)[key];
  }
  return at ?? null;
}

/** `value` at `path`, as the values a save sends. */
export function at(path: readonly string[], value: unknown): Values {
  const [key = "", ...rest] = path;
  return { [key]: rest.length === 0 ? value : at(rest, value) };
}

/** One of the two ways a move is made and its files written. */
export type Road = "the Schema Builder" | "migrate:create";
export const ROADS: readonly Road[] = ["the Schema Builder", "migrate:create"];

/**
 * A project whose entity moves a field: its database, the app running over it, and the files its
 * road has written. Every change is followed by a fresh start of the app, so what is read next
 * comes from the database and the definition, never from what the process still held.
 */
export class Project {
  /** The files that made the entity, before any move. */
  private made = 0;

  private constructor(
    readonly road: Road,
    readonly subject: Subject,
    readonly db: Database,
    private fields: Field[],
    private app: TestNextly
  ) {}

  /** `subject` made with `fields` on a new database, by `road`, and the app started over it. */
  static async create(
    road: Road,
    dialect: TestDialect,
    subject: Subject,
    fields: Field[]
  ): Promise<Project> {
    const db = await openDatabase(dialect);
    if (road === "migrate:create") {
      const declared = { subject, fields };
      wentWell(await migrateCreate(db, "init", declared));
      wentWell(await migrate(db, declared));
    }
    const project = new Project(
      road,
      subject,
      db,
      fields,
      await start(db, declaredOn(road, subject, fields))
    );
    if (road === "the Schema Builder") {
      await createInBuilder(project.app, subject, fields);
      // Another entity's file is the last of them, one with a snapshot of its own: a rollback to a
      // translations-table file, which has none, leaves the definitions as they are.
      await createInBuilder(
        project.app,
        { ...UNTRANSLATED, slug: "tmv_last", table: "dc_tmv_last" },
        [number("k")]
      );
    }
    project.made = files().length;
    return project;
  }

  /** The app as it last started. */
  get t(): TestNextly {
    return this.app;
  }

  get dialect(): TestDialect {
    return this.db.dialect;
  }

  /** What a command run over the project now reads as its config. */
  get declared(): Declared {
    return declaredOn(this.road, this.subject, this.fields);
  }

  /** The table each language's text is in. */
  get translations(): string {
    return `${this.subject.table}_locales`;
  }

  /**
   * Moves fields, as the dialog's save or as `migrate:create` and `nextly migrate` do: undefined
   * where the change was made, or what it was refused with.
   */
  async move(
    fields: Field[],
    moves: Move[],
    {
      localized,
      ...options
    }: {
      /** Turns the entity's translation on or off in the same change. */
      localized?: boolean;
      /** Whether `migrate:create` takes every rename it sees as one. */
      acceptRenames?: boolean;
    } = {}
  ): Promise<string | undefined> {
    if (this.road === "the Schema Builder") {
      const refused = await saveInBuilder(
        this.app,
        this.subject,
        fields,
        moves,
        localized === undefined ? {} : { localized }
      );
      if (refused !== undefined) return refused;
    } else {
      const subject =
        localized === undefined ? this.subject : { ...this.subject, localized };
      const declared = { subject, fields };
      const created = await migrateCreate(this.db, "move", declared, options);
      if (!created.ok) return refusalSaid(created.said);
      wentWell(await migrate(this.db, declared));
    }
    await this.restart(fields);
    return undefined;
  }

  /** Moves fields as `move` does, the test failing with the refusal where there is one. */
  async moved(
    fields: Field[],
    moves: Move[],
    options: { acceptRenames?: boolean } = {}
  ): Promise<void> {
    const refused = await this.move(fields, moves, options);
    expect(refused, refused).toBeUndefined();
  }

  /** Starts the app again, over `fields` where the definition has changed. */
  async restart(fields: Field[] = this.fields): Promise<void> {
    this.fields = fields;
    this.app = await start(this.db, this.declared);
  }

  /**
   * A second database the same files are deployed to, with only the ones that made the entity run:
   * what a site holds just before it deploys the move.
   */
  async deployed(before: Field[]): Promise<Project> {
    const db = await openDatabase(this.dialect);
    // The project as it stands, its newer files not run here yet: `nextly migrate` refuses a config
    // its files do not describe.
    wentWell(await migrate(db, this.declared, { step: this.made }));
    const second = new Project(
      this.road,
      this.subject,
      db,
      before,
      await start(db, declaredOn(this.road, this.subject, before))
    );
    second.made = this.made;
    return second;
  }

  /** `nextly migrate` over every file not yet run here, the definition being `fields` after it. */
  async migrateTo(fields: Field[]): Promise<Said> {
    const ran = await migrate(
      this.db,
      declaredOn(this.road, this.subject, fields)
    );
    await this.restart(ran.ok ? fields : this.fields);
    return ran;
  }

  /** `nextly migrate:down` of the newest `step` files, the definition being `fields` after it. */
  async rollBackTo(fields: Field[], step: number): Promise<Said> {
    const ran = await migrateDown(this.db, this.declared, step);
    await this.restart(ran.ok ? fields : this.fields);
    return ran;
  }

  /** How many files the changes since the entity was made have written. */
  changes(): number {
    return files().length - this.made;
  }

  write(entry: string, locale: Locale, values: Values): Promise<void> {
    return write(this.app, this.subject, entry, locale, values);
  }

  read(entry: string, locale: Locale, alone = false): Promise<Values> {
    return read(this.app, this.subject, entry, locale, alone);
  }

  /** The columns of the entity's table, and of its translations table, as the database has them. */
  async columns(): Promise<{ main: string[]; translations: string[] }> {
    return {
      main: await columnsOf(this.app, this.dialect, this.subject.table),
      translations: await columnsOf(this.app, this.dialect, this.translations),
    };
  }
}

/** The refusal in what a command said: from its mark on, where it printed one. */
const refusalSaid = (said: string): string =>
  said.slice(Math.max(0, said.indexOf("\u2717")));

/** What a project's config declares: the entity in code, or nothing where the Builder made it. */
const declaredOn = (road: Road, subject: Subject, fields: Field[]): Declared =>
  road === "migrate:create" ? { subject, fields } : undefined;

/**
 * What a refused move must leave as it was: the entity's rows and each language's, their columns,
 * its definition as registered, and the files written.
 */
export async function untouched(project: Project): Promise<unknown> {
  const q = quoted(project.dialect);
  const { kind, slug, table } = project.subject;
  const registry = {
    collection: "dynamic_collections",
    single: "dynamic_singles",
    fieldGroup: "dynamic_field_groups",
  }[kind];
  const rows = async (of: string, by: string[]) =>
    (await query(project.t, `SELECT * FROM ${q(of)}`)).sort((a, b) =>
      by
        .map(key => String(a[key]).localeCompare(String(b[key])))
        .reduce((first, next) => first || next, 0)
    );
  const [definition] = await query<{ fields: unknown }>(
    project.t,
    `SELECT ${q("fields")} FROM ${q(registry)} WHERE ${q("slug")} = '${slug}'`
  );
  return {
    columns: await project.columns(),
    rows: await rows(table, ["id"]),
    texts: await rows(project.translations, ["_parent", "_locale"]),
    fields: parsed(definition?.fields ?? null),
    files: files(),
  };
}

/** The languages an entry's overview says are translated, and those it says are out of date. */
export async function overviewOf(
  project: Project,
  entry: string
): Promise<Record<string, LocaleTranslationMeta>> {
  const answer = await container
    .get<CollectionsHandler>("collectionsHandler")
    .getEntry({
      collectionName: project.subject.slug,
      entryId: (await idOf(project.t, project.subject, entry)) ?? "",
      translationStatus: true,
      overrideAccess: true,
    });
  return (answer.data as Values)._translations as Record<
    string,
    LocaleTranslationMeta
  >;
}

/** Throws with everything a command said where it did not end well. */
export function wentWell({ ok, said }: Said): void {
  if (!ok) throw new Error(`the command failed: ${said}`);
}
