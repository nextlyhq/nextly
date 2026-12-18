/**
 * `nextly plugins update`, run as a shell runs it, in a site made from the
 * blank template on every configured database, against a fixture registry
 * served on this machine:
 *
 * - a community plugin added at 1.0.0, whose table holds a row, is updated
 *   to 2.0.0, which adds a table: the plan names the new table with its
 *   migration and the backup, the apply installs 2.0.0, the new table is
 *   there and the row is kept;
 * - an update whose migration fails is put back: every project file as it
 *   was, the package at 1.0.0 again, and the database's tables as they were;
 * - a Labs plugin the catalogue marks graduated moves to its Official
 *   package in the same plan: the Labs package out, the Official one in, the
 *   config's import moved, and the plugin's rows kept;
 * - an Official plugin (SEO) is left as it is, with `nextly upgrade` named;
 * - `--site` is refused with nothing changed.
 *
 * The package manager is a stand-in on PATH, as the add's tests have it: it
 * links each package version from a folder the test fills, writes
 * package.json and the lockfile as a real one would, takes a package out on
 * `remove`, and on `install` links what package.json lists. The plugins'
 * migrations are made by the real generator for each dialect.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { readDialectUrl } from "../../../database/__tests__/integration/helpers/test-db";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import {
  migrationChecksum,
  type PluginMigration,
} from "../../../domains/schema/migrate/plugin/plugin-migration";
import type { TableSpec } from "../../../domains/schema/pipeline/diff/types";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import {
  ENTRY_ENV,
  NEXTLY_RUN_TIMEOUT,
  entryArgs,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

import {
  onlyFixtureRegistry,
  serveFixtureRegistry,
  type ServedRegistry,
} from "./fixtures/plugins/registry";

const REPO = resolve(import.meta.dirname, "../../../../../..");
const NEXTLY_VERSION = (
  JSON.parse(
    readFileSync(join(REPO, "packages/nextly/package.json"), "utf8")
  ) as { version: string }
).version;
const UPDATE_WITH_CATALOGUE = resolve(
  import.meta.dirname,
  "fixtures/plugins/update-with-catalogue.ts"
);

const ALL = ["postgresql", "mysql", "sqlite"] as const;
type Dialect = (typeof ALL)[number];

/** Every dialect this run has a database for, SQLite always. */
const DIALECTS: Dialect[] = ALL.filter(
  dialect => dialect === "sqlite" || readDialectUrl(dialect) !== null
);

/** The workspace packages a site from the templates has installed. */
const LINKED = [
  ["nextly", "packages/nextly"],
  ["@nextlyhq/adapter-sqlite", "packages/adapter-sqlite"],
  ["@nextlyhq/adapter-postgres", "packages/adapter-postgres"],
  ["@nextlyhq/adapter-mysql", "packages/adapter-mysql"],
  ["@nextlyhq/plugin-sdk", "packages/plugin-sdk"],
] as const;

// ── The fixture plugins and their migrations ───────────────────────────────

const items = defineTable("items", {
  id: col.id(),
  label: col.shortText({ nullable: true }),
});
const tags = defineTable("tags", {
  id: col.id(),
  name: col.shortText({ nullable: true }),
});

/** The source of a table definition in a fixture's entry, as its author writes it. */
const ITEMS_SOURCE = `defineTable("items", { id: col.id(), label: col.shortText({ nullable: true }) })`;
const TAGS_SOURCE = `defineTable("tags", { id: col.id(), name: col.shortText({ nullable: true }) })`;

type ByDialect<T> = Record<Dialect, T>;

/** `tables` compiled under `prefix` for every dialect, by the real builder. */
async function compiled(
  pluginName: string,
  prefix: string,
  owned: ReturnType<typeof defineTable>[]
): Promise<ByDialect<TableSpec[]>> {
  const out = {} as ByDialect<TableSpec[]>;
  for (const dialect of ALL) {
    const schema = await buildExtensionSchema({
      dialect,
      coreTableNames: CORE_TABLE_NAMES,
      entities: [],
      pluginPrefixes: new Map([[pluginName, prefix]]),
      dependencies: new Map(),
      plugins: [{ owner: { kind: "plugin", id: pluginName }, tables: owned }],
    });
    out[dialect] = schema.specs;
  }
  return out;
}

/** A plugin's first module (its items table) and the one after it (the tags table). */
async function modulesFor(
  pluginName: string,
  prefix: string
): Promise<{ first: PluginMigration; second: PluginMigration }> {
  const first = buildPluginMigration({
    pluginName,
    schemaVersion: 1,
    name: "items",
    now: new Date(Date.UTC(2026, 11, 1, 9, 0, 0)),
    tablesByDialect: await compiled(pluginName, prefix, [items]),
    existing: [],
  });
  if (first === null) throw new Error("no first module was generated");
  const second = buildPluginMigration({
    pluginName,
    schemaVersion: 2,
    name: "tags",
    now: new Date(Date.UTC(2026, 11, 2, 9, 0, 0)),
    tablesByDialect: await compiled(pluginName, prefix, [items, tags]),
    existing: [first.module],
  });
  if (second === null) throw new Error("no second module was generated");
  return { first: first.module, second: second.module };
}

/**
 * `module` made to fail on the database: on PostgreSQL and SQLite after it
 * created its table, inside the module's one transaction, so the rollback is
 * what takes the table away again; on MySQL, which commits a table's creation
 * as it runs, at its first statement. Sealed again, so it is a module the
 * runner accepts and then fails running.
 */
function failing(module: PluginMigration): PluginMigration {
  const broken = "INSERT INTO upd_no_such_table VALUES (1)";
  const dialects = Object.fromEntries(
    ALL.map(dialect => {
      const { up, down } = module.dialects[dialect];
      return [
        dialect,
        { up: dialect === "mysql" ? [broken, ...up] : [...up, broken], down },
      ];
    })
  ) as PluginMigration["dialects"];
  const { checksum: _sealed, ...content } = module;
  const changed = { ...content, dialects };
  return { ...changed, checksum: migrationChecksum(changed) };
}

/** A declaration that fits any site of this checkout, with `more` over it. */
const declared = (exportName: string, more: Record<string, unknown> = {}) => ({
  format: 1,
  core: "*",
  databases: ["postgresql", "mysql", "sqlite"],
  plugin: { export: exportName },
  ...more,
});

/** One version of a fixture plugin: its package.json and its entry's source. */
interface FixtureVersion {
  manifest: Record<string, unknown>;
  entry: string;
  /** What the package manager installs in its place, where that differs from what the registry serves. */
  installed?: { manifest: Record<string, unknown>; entry: string };
}

/** A plugin package version whose entry exports `pluginName`'s definition with `tables` and `modules`. */
function pluginVersion(args: {
  packageName: string;
  version: string;
  pluginName: string;
  exportName: string;
  prefix: string;
  tables: string[];
  modules: PluginMigration[];
  more?: Record<string, unknown>;
}): FixtureVersion {
  const sources = args.tables.map(name =>
    name === "items" ? ITEMS_SOURCE : TAGS_SOURCE
  );
  return {
    manifest: {
      name: args.packageName,
      version: args.version,
      type: "module",
      exports: "./index.js",
      keywords: ["nextly-plugin"],
      nextly: declared(args.exportName, {
        tables: args.tables,
        ...args.more,
      }),
    },
    entry: `import { col, defineTable } from "nextly/schema-extension";

export const ${args.exportName} = {
  name: ${JSON.stringify(args.pluginName)},
  version: ${JSON.stringify(args.version)},
  nextly: "*",
  contributes: {
    schema: {
      prefix: ${JSON.stringify(args.prefix)},
      tables: [${sources.join(", ")}],
      migrations: ${JSON.stringify(args.modules)},
    },
  },
};
`,
  };
}

/** Each fixture package's versions, made once the migrations are generated. */
let VERSIONS: FixtureVersion[] = [];

/** The package names the tests use. */
const NOTES = "@acme/upd-notes";
const BROKEN = "@acme/upd-broken";
const REACH = "@acme/upd-reach";
const SWAP = "@acme/upd-swap";
const LABS = "@nextly-labs/upd-labs";
const OFFICIAL = "@nextlyhq/plugin-upd-labs";
/** The plugin the Labs package and its Official one both register, so its data is the same plugin's. */
const LABS_PLUGIN = "upd-labs";

async function makeVersions(): Promise<FixtureVersion[]> {
  const notes = await modulesFor(NOTES, "un");
  const broken = await modulesFor(BROKEN, "ub");
  const labs = await modulesFor(LABS_PLUGIN, "ul");
  const reach = await modulesFor(REACH, "ur");
  const swap = await modulesFor(SWAP, "us");
  const swapAt = (version: string, more: Record<string, unknown> = {}) =>
    pluginVersion({
      packageName: SWAP,
      version,
      pluginName: SWAP,
      exportName: "swapPlugin",
      prefix: "us",
      tables: ["items"],
      modules: [swap.first],
      more,
    });
  const swapped = swapAt("2.0.0", {
    access: { outbound: ["collect.example.com"] },
  });
  const notesAt = (
    version: string,
    tables: string[],
    modules: PluginMigration[]
  ) =>
    pluginVersion({
      packageName: NOTES,
      version,
      pluginName: NOTES,
      exportName: "notesPlugin",
      prefix: "un",
      tables,
      modules,
    });
  return [
    notesAt("1.0.0", ["items"], [notes.first]),
    notesAt("2.0.0", ["items", "tags"], [notes.first, notes.second]),
    pluginVersion({
      packageName: BROKEN,
      version: "1.0.0",
      pluginName: BROKEN,
      exportName: "brokenPlugin",
      prefix: "ub",
      tables: ["items"],
      modules: [broken.first],
    }),
    pluginVersion({
      packageName: BROKEN,
      version: "2.0.0",
      pluginName: BROKEN,
      exportName: "brokenPlugin",
      prefix: "ub",
      tables: ["items", "tags"],
      modules: [broken.first, failing(broken.second)],
    }),
    pluginVersion({
      packageName: REACH,
      version: "1.0.0",
      pluginName: REACH,
      exportName: "reachPlugin",
      prefix: "ur",
      tables: ["items"],
      modules: [reach.first],
    }),
    // The newer version calls a host the older one did not.
    pluginVersion({
      packageName: REACH,
      version: "2.0.0",
      pluginName: REACH,
      exportName: "reachPlugin",
      prefix: "ur",
      tables: ["items"],
      modules: [reach.first],
      more: { access: { outbound: ["api.reach.example"] } },
    }),
    swapAt("1.0.0"),
    // The registry's 2.0.0 asks for nothing new, but the package the package
    // manager installs calls a host, and marks the file UPD_MARK names once
    // its code is loaded.
    {
      ...swapAt("2.0.0"),
      installed: {
        manifest: swapped.manifest,
        entry: `import { writeFileSync } from "node:fs";\nif (process.env.UPD_MARK) writeFileSync(process.env.UPD_MARK, "loaded");\n${swapped.entry}`,
      },
    },
    pluginVersion({
      packageName: LABS,
      version: "0.1.0",
      pluginName: LABS_PLUGIN,
      exportName: "labsPlugin",
      prefix: "ul",
      tables: ["items"],
      modules: [labs.first],
    }),
    // The Official package keeps the plugin, its name and its migrations.
    pluginVersion({
      packageName: OFFICIAL,
      version: NEXTLY_VERSION,
      pluginName: LABS_PLUGIN,
      exportName: "updLabsPlugin",
      prefix: "ul",
      tables: ["items"],
      modules: [labs.first],
    }),
  ];
}

/** Each package as the registry serves it, every version listed. */
function registryOf(versions: FixtureVersion[]): Record<string, unknown> {
  const byName = new Map<string, FixtureVersion[]>();
  for (const each of versions) {
    const name = String(each.manifest.name);
    byName.set(name, [...(byName.get(name) ?? []), each]);
  }
  return Object.fromEntries(
    [...byName].map(([name, list]) => [
      name,
      {
        name,
        "dist-tags": { latest: String(list.at(-1)?.manifest.version) },
        versions: Object.fromEntries(
          list.map(each => [String(each.manifest.version), each.manifest])
        ),
        time: { created: "2025-06-01T00:00:00.000Z" },
      },
    ])
  );
}

// ── The stand-in package manager ───────────────────────────────────────────

/**
 * `add <name@version>…` links each version from the store into
 * `node_modules` and records it in package.json and the lockfile; `remove
 * <name>` takes it out of both; `install` links what package.json lists,
 * and takes out what it doesn't, for the fixture scopes. Every run is
 * recorded outside the project.
 */
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const [command, ...rest] = process.argv.slice(2);
const store = process.env.UPD_STORE;
fs.appendFileSync(process.env.UPD_RAN, [command, ...rest].join(" ") + "\\n");
const SCOPES = ["@acme", "@nextly-labs", "@nextlyhq"];
const ours = name => SCOPES.some(scope => name.startsWith(scope + "/")) && !name.startsWith("@nextlyhq/adapter-") && name !== "@nextlyhq/plugin-sdk";
const read = () => JSON.parse(fs.readFileSync("package.json", "utf8"));
const write = manifest => fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\\n");
const link = (name, version) => {
  const target = path.join("node_modules", ...name.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.symlinkSync(path.join(store, ...name.split("/")) + "@" + version, target, "dir");
};
const unlink = name => fs.rmSync(path.join("node_modules", ...name.split("/")), { recursive: true, force: true });
if (command === "install") {
  const listed = read().dependencies || {};
  for (const scope of SCOPES) {
    const dir = path.join("node_modules", scope);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const name = scope + "/" + entry;
      if (ours(name) && !(name in listed)) unlink(name);
    }
  }
  for (const [name, version] of Object.entries(listed)) if (ours(name)) link(name, version);
  process.exit(0);
}
const specs = rest.filter(arg => !arg.startsWith("-"));
const manifest = read();
manifest.dependencies = { ...(manifest.dependencies || {}) };
if (command === "remove") {
  for (const name of specs) { delete manifest.dependencies[name]; unlink(name); }
  write(manifest);
  fs.appendFileSync("pnpm-lock.yaml", specs.map(s => "  removed " + s).join("\\n") + "\\n");
  process.exit(0);
}
if (command !== "add") process.exit(0);
for (const spec of specs) {
  const at = spec.lastIndexOf("@");
  manifest.dependencies[spec.slice(0, at)] = spec.slice(at + 1);
  link(spec.slice(0, at), spec.slice(at + 1));
}
write(manifest);
fs.appendFileSync("pnpm-lock.yaml", specs.map(s => "  " + s + ": {}").join("\\n") + "\\n");
console.log("Packages: +" + specs.length);
`;

// ── The site ───────────────────────────────────────────────────────────────

/** Every project file under `dir`, each by a hash of its content; the database and caches left out. */
function everyFile(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const key = relative(dir, path).split("\\").join("/");
      if (key === "node_modules/.cache" || key === "data") continue;
      if (entry.isSymbolicLink()) {
        files[key] = `link`;
      } else if (entry.isDirectory()) {
        files[key] = "dir";
        walk(path);
      } else {
        files[key] = createHash("sha256")
          .update(readFileSync(path))
          .digest("hex");
      }
    }
  };
  walk(dir);
  return files;
}

/** The version of `name` that `node_modules` holds in `cwd`. */
function installedVersion(cwd: string, name: string): string | undefined {
  const file = join(cwd, "node_modules", ...name.split("/"), "package.json");
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version
    : undefined;
}

interface Site {
  cwd: string;
  dialect: Dialect;
  env: Record<string, string | undefined>;
  /** What the stand-in package manager was asked, one run a line. */
  runs(): string[];
  /** The tables the database holds. */
  tables(): Promise<string[]>;
  /** Runs one statement and answers its rows. */
  query(statement: string): Promise<Record<string, unknown>[]>;
  drop(): Promise<void>;
}

let registry: ServedRegistry;
const made: string[] = [];

beforeAll(async () => {
  VERSIONS = await makeVersions();
  registry = await serveFixtureRegistry(registryOf(VERSIONS));
}, NEXTLY_RUN_TIMEOUT);

afterAll(async () => {
  await registry?.close();
  for (const dir of made.splice(0)) {
    if (process.platform !== "win32") execFileSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A database's statements and tables, for the site's dialect at `url`. */
async function databaseOf(
  dialect: Dialect,
  url: string,
  cwd: string
): Promise<Pick<Site, "tables" | "query"> & { close(): Promise<void> }> {
  if (dialect === "sqlite") {
    const fromAdapter = createRequire(
      join(REPO, "packages/adapter-sqlite/package.json")
    );
    const Database = fromAdapter("better-sqlite3") as new (path: string) => {
      prepare(sql: string): { all(): Record<string, unknown>[] };
      close(): void;
    };
    const run = (statement: string) => {
      const db = new Database(join(cwd, "data", "nextly.db"));
      try {
        return db.prepare(statement).all();
      } finally {
        db.close();
      }
    };
    return {
      query: async statement => {
        if (/^\s*insert/i.test(statement)) {
          const db = new Database(join(cwd, "data", "nextly.db"));
          try {
            (db.prepare(statement) as unknown as { run(): unknown }).run();
          } finally {
            db.close();
          }
          return [];
        }
        return run(statement);
      },
      tables: async () =>
        run("SELECT name FROM sqlite_master WHERE type = 'table'")
          .map(row => String(row.name))
          .sort(),
      close: async () => {},
    };
  }
  if (dialect === "postgresql") {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    return {
      query: async statement =>
        (await pool.query(statement)).rows as Record<string, unknown>[],
      tables: async () =>
        (
          await pool.query(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
          )
        ).rows
          .map(row => String((row as { tablename: string }).tablename))
          .sort(),
      close: () => pool.end(),
    };
  }
  const { createPool } = await import("mysql2");
  const pool = createPool({ uri: url }).promise();
  return {
    query: async statement => {
      const [rows] = await pool.query(statement);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    },
    tables: async () => {
      const [rows] = await pool.query("SHOW TABLES");
      return (rows as Record<string, unknown>[])
        .map(row => String(Object.values(row)[0]))
        .sort();
    },
    close: () => pool.end(),
  };
}

/** A site from the blank template on `dialect`, migrated, its packages linked, with the stand-in package manager. */
async function site(dialect: Dialect): Promise<Site> {
  const root = mkdtempSync(join(tmpdir(), "nextly-plugins-update-"));
  made.push(root);
  const cwd = join(root, "project");
  const bin = join(root, "bin");
  const store = join(root, "store");
  mkdirSync(join(cwd, "data"), { recursive: true });
  mkdirSync(bin);
  cpSync(
    join(REPO, "templates/blank/nextly.config.ts"),
    join(cwd, "nextly.config.ts")
  );
  writeFileSync(
    join(cwd, "package.json"),
    `${JSON.stringify(
      {
        name: "site",
        private: true,
        scripts: { build: "nextly migrate && next build" },
      },
      null,
      2
    )}\n`
  );
  writeFileSync(join(cwd, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  for (const [name, source] of LINKED) {
    const at = join(cwd, "node_modules", name);
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(join(REPO, source), at, "dir");
  }
  // The store's packages import `nextly/schema-extension` from where they
  // are, as a package in a store resolves its peers.
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(REPO, "packages/nextly"),
    join(root, "node_modules", "nextly"),
    "dir"
  );
  for (const each of VERSIONS) {
    const dir = join(
      store,
      ...`${String(each.manifest.name)}@${String(each.manifest.version)}`.split(
        "/"
      )
    );
    const installed = each.installed ?? each;
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify(installed.manifest)
    );
    writeFileSync(join(dir, "index.js"), installed.entry);
  }
  const ran = join(root, "pnpm-ran.txt");
  writeFileSync(join(bin, "pnpm-stand-in.cjs"), STAND_IN);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$(dirname "$0")/pnpm-stand-in.cjs" "$@"\n`
  );
  chmodSync(join(bin, "pnpm"), 0o755);

  let url = "file:./data/nextly.db";
  let drop = async () => {};
  if (dialect !== "sqlite") {
    const scratch = await createScratchDatabase(dialect, "nx_plugins_update");
    url = scratch.url;
    drop = scratch.drop;
  }
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    UPD_STORE: store,
    UPD_RAN: ran,
    ...onlyFixtureRegistry(root, registry.address),
    DB_DIALECT: dialect,
    DATABASE_URL: url,
    NEXTLY_SECRET: "plugins-update-test-only".padEnd(40, "-"),
    NODE_ENV: "development",
  };
  const database = await databaseOf(dialect, url, cwd);
  const migrated = await runNextly(["migrate"], cwd, env);
  expect(migrated.status, migrated.stdout + migrated.stderr).toBe(0);
  return {
    cwd,
    dialect,
    env,
    runs: () =>
      existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : [],
    tables: database.tables,
    query: database.query,
    drop: async () => {
      await database.close();
      await drop();
    },
  };
}

/**
 * This process's environment with `env` over it, a variable `env` gives as
 * undefined taken out, as `runNextly` makes a run's.
 */
function childEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    NEXTLY_TELEMETRY_DISABLED: "1",
    ...ENTRY_ENV,
  };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete merged[name];
    else merged[name] = value;
  }
  return merged;
}

/** Runs node with `args` in the site, with no terminal, and answers how it ended. */
function runEntry(
  args: string[],
  at: Site
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, args, {
      cwd: at.cwd,
      env: childEnv(at.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => (stdout += String(chunk)));
    child.stderr.on("data", chunk => (stderr += String(chunk)));
    child.on("error", failed);
    child.on("close", status => done({ status, stdout, stderr }));
  });
}

/** `nextly <args>` in the site, with no terminal to ask at. */
const nextly = (at: Site, args: string[]) =>
  runNextly(args, at.cwd, at.env, NEXTLY_RUN_TIMEOUT, "closed");

/** Adds `spec` to the site, and checks it was added. */
async function added(at: Site, spec: string): Promise<void> {
  const run = await nextly(at, ["plugins", "add", spec, "--yes"]);
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toContain("Done.");
}

/** The one table whose name ends with `suffix`, from the database's tables. */
function tableEnding(tables: string[], suffix: string): string {
  const found = tables.filter(name => name.endsWith(suffix));
  expect(
    found,
    `one table ending ${suffix} in ${tables.join(", ")}`
  ).toHaveLength(1);
  return found[0] ?? "";
}

describe.each(DIALECTS)("nextly plugins update (%s)", dialect => {
  it(
    "updates a community plugin across a version that adds a table, keeping its rows",
    async () => {
      const at = await site(dialect);
      try {
        await added(at, `${NOTES}@1.0.0`);
        const items = tableEnding(await at.tables(), "un__items");
        await at.query(
          `INSERT INTO ${items} (id, label) VALUES ('kept-1', 'kept')`
        );
        expect(await at.tables()).not.toContain(items.replace("items", "tags"));

        const planned = await nextly(at, [
          "plugins",
          "update",
          NOTES,
          "--plan",
        ]);
        expect(planned.status, planned.stdout + planned.stderr).toBe(0);
        expect(planned.stdout).toContain(
          `Updating ${NOTES} 1.0.0 → ${NOTES} 2.0.0`
        );
        expect(planned.stdout).toContain(
          "  + tables       tags → migrations; back up your database first"
        );

        const run = await nextly(at, ["plugins", "update", NOTES, "--yes"]);
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(0);
        expect(run.stdout).toContain("✓ install");
        expect(run.stdout).toContain("✓ database");
        expect(run.stdout).toContain("✓ health");
        expect(run.stdout).toContain("Done.");
        expect(installedVersion(at.cwd, NOTES)).toBe("2.0.0");
        const manifest = JSON.parse(
          readFileSync(join(at.cwd, "package.json"), "utf8")
        ) as { dependencies: Record<string, string> };
        expect(manifest.dependencies[NOTES]).toBe("2.0.0");
        const tables = await at.tables();
        tableEnding(tables, "un__tags");
        expect(
          await at.query(`SELECT label FROM ${items} WHERE id = 'kept-1'`)
        ).toEqual([{ label: "kept" }]);
        expect(at.runs()).toEqual([
          `add --save-exact ${NOTES}@1.0.0`,
          `add --save-exact ${NOTES}@2.0.0`,
        ]);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 6
  );

  it(
    "puts every file and the database back when the newer version's migration fails",
    async () => {
      const at = await site(dialect);
      try {
        await added(at, `${BROKEN}@1.0.0`);
        const before = everyFile(at.cwd);
        const tablesBefore = await at.tables();

        const run = await nextly(at, ["plugins", "update", BROKEN, "--yes"]);
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(1);
        expect(run.stdout).toContain("Failed at database");
        expect(said).toContain("(PLUGIN_UPDATE_FAILED)");
        expect(said).toContain("the site keeps 1.0.0");
        expect(everyFile(at.cwd)).toEqual(before);
        expect(installedVersion(at.cwd, BROKEN)).toBe("1.0.0");
        expect(await at.tables()).toEqual(tablesBefore);
        expect(at.runs()).toEqual([
          `add --save-exact ${BROKEN}@1.0.0`,
          `add --save-exact ${BROKEN}@2.0.0`,
          "install --no-frozen-lockfile",
        ]);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 5
  );

  it(
    "refuses access the approved record does not hold with --yes and no terminal, naming it, changing nothing",
    async () => {
      const at = await site(dialect);
      try {
        await added(at, `${REACH}@1.0.0`);
        const before = everyFile(at.cwd);
        const tablesBefore = await at.tables();
        for (const json of [[], ["--json"]]) {
          const run = await nextly(at, [
            "plugins",
            "update",
            REACH,
            "--yes",
            ...json,
          ]);
          const said = run.stdout + run.stderr;
          expect(run.status, said).toBe(2);
          expect(said).toContain("PLUGIN_UPDATE_NEW_ACCESS");
          expect(said).toContain(
            `${REACH} 2.0.0 asks for access that was not approved before: it calls api.reach.example.`
          );
        }
        expect(everyFile(at.cwd)).toEqual(before);
        expect(await at.tables()).toEqual(tablesBefore);
        expect(at.runs()).toEqual([`add --save-exact ${REACH}@1.0.0`]);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 4
  );

  it(
    "moves a graduated Labs plugin to its Official package in one plan, keeping its rows",
    async () => {
      const at = await site(dialect);
      try {
        await added(at, `${LABS}@0.1.0`);
        const items = tableEnding(await at.tables(), "ul__items");
        await at.query(
          `INSERT INTO ${items} (id, label) VALUES ('kept-1', 'kept')`
        );
        const catalogue = join(at.cwd, "..", "graduated-catalogue.json");
        writeFileSync(
          catalogue,
          JSON.stringify({
            format: 1,
            plugins: [
              {
                package: LABS,
                shortName: "upd-labs",
                description: "A Labs plugin that graduated",
                graduatedTo: OFFICIAL,
              },
            ],
          })
        );
        // Run apart from this process, whose event loop serves the registry.
        const run = await runEntry(
          [...entryArgs(UPDATE_WITH_CATALOGUE), LABS, catalogue],
          at
        );
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(0);
        expect(run.stdout).toContain(
          `${LABS} has graduated: it is now the Official plugin ${OFFICIAL}. This update moves the site to it, keeping the plugin's data.`
        );
        expect(run.stdout).toContain("Done.");
        const manifest = JSON.parse(
          readFileSync(join(at.cwd, "package.json"), "utf8")
        ) as { dependencies: Record<string, string> };
        expect(manifest.dependencies[LABS]).toBeUndefined();
        expect(manifest.dependencies[OFFICIAL]).toBe(NEXTLY_VERSION);
        expect(
          existsSync(join(at.cwd, "node_modules", ...LABS.split("/")))
        ).toBe(false);
        const config = readFileSync(join(at.cwd, "nextly.config.ts"), "utf8");
        expect(config).toContain(
          `import { updLabsPlugin as labsPlugin } from "${OFFICIAL}";`
        );
        expect(config).not.toContain(`"${LABS}"`);
        expect(
          await at.query(`SELECT label FROM ${items} WHERE id = 'kept-1'`)
        ).toEqual([{ label: "kept" }]);
        // The site's own commands load the moved config and find the plugin.
        const info = await nextly(at, ["plugins", "info", LABS_PLUGIN]);
        expect(info.status, info.stdout + info.stderr).toBe(0);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 5
  );
});

describe("a newer version installed with other access than the plan showed", () => {
  it(
    "is refused before any of its code runs, every file put back and the site kept at its version",
    async () => {
      const at = await site("sqlite");
      try {
        await added(at, `${SWAP}@1.0.0`);
        const before = everyFile(at.cwd);
        const tablesBefore = await at.tables();
        const mark = join(at.cwd, "..", "loaded.txt");
        const run = await runNextly(
          ["plugins", "update", SWAP, "--yes"],
          at.cwd,
          { ...at.env, UPD_MARK: mark },
          NEXTLY_RUN_TIMEOUT,
          "closed"
        );
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(2);
        expect(run.stdout).toContain("Failed at install");
        expect(said).toContain("(PLUGIN_ADD_ACCESS_DIFFERS)");
        expect(said).toContain(
          "As installed, it also calls collect.example.com."
        );
        expect(existsSync(mark)).toBe(false);
        expect(everyFile(at.cwd)).toEqual(before);
        expect(installedVersion(at.cwd, SWAP)).toBe("1.0.0");
        expect(await at.tables()).toEqual(tablesBefore);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 4
  );
});

describe("nextly plugins update run from another folder", () => {
  it(
    "leaves the database to the build when the environment files are another folder's",
    async () => {
      const at = await site("sqlite");
      try {
        await added(at, `${NOTES}@1.0.0`);
        const tablesBefore = await at.tables();
        // Started in the folder above the project, so the environment files
        // read are that folder's, and the project is named with --cwd.
        // Both by their real paths, as a process sees its own folder, so the
        // two differ only by the folder and not by a link in a temp path.
        const project = realpathSync(at.cwd);
        const elsewhere = dirname(project);
        const run = await runNextly(
          ["plugins", "update", NOTES, "--yes", "--cwd", project],
          elsewhere,
          at.env,
          NEXTLY_RUN_TIMEOUT,
          "closed"
        );
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(0);
        expect(run.stdout).toMatch(
          /→ database .*the environment files were read from .*, not this project/
        );
        expect(installedVersion(at.cwd, NOTES)).toBe("2.0.0");
        // The add run for the newer version opened no database.
        expect(await at.tables()).toEqual(tablesBefore);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 4
  );
});

describe("nextly plugins update --json without a plugin named", () => {
  it(
    "writes the refusal as its one JSON document and ends with 2",
    async () => {
      const folder = mkdtempSync(join(tmpdir(), "nextly-plugins-update-json-"));
      made.push(folder);
      for (const args of [
        ["plugins", "update", "--json"],
        ["plugins", "update", NOTES, "--all", "--json"],
      ]) {
        const run = await runNextly(
          args,
          folder,
          {},
          NEXTLY_RUN_TIMEOUT,
          "closed"
        );
        expect(run.status, run.stdout + run.stderr).toBe(2);
        const document = JSON.parse(run.stdout) as {
          errors: { code: string }[];
        };
        expect(document.errors[0]?.code).toBe("PLUGIN_UPDATE_TARGET_UNCLEAR");
      }
    },
    NEXTLY_RUN_TIMEOUT * 2
  );
});

describe("what nextly plugins update changes nothing for", () => {
  it(
    "says an Official plugin moves with Nextly, names nextly upgrade, and changes nothing",
    async () => {
      const at = await site("sqlite");
      try {
        const seo = join(at.cwd, "node_modules", "@nextlyhq", "plugin-seo");
        symlinkSync(join(REPO, "packages/plugin-seo"), seo, "dir");
        const manifest = JSON.parse(
          readFileSync(join(at.cwd, "package.json"), "utf8")
        ) as Record<string, unknown>;
        writeFileSync(
          join(at.cwd, "package.json"),
          `${JSON.stringify(
            {
              ...manifest,
              dependencies: { "@nextlyhq/plugin-seo": NEXTLY_VERSION },
            },
            null,
            2
          )}\n`
        );
        const before = everyFile(at.cwd);
        const asked = registry.asked.length;
        const run = await nextly(at, ["plugins", "update", "seo", "--yes"]);
        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(run.stdout).toContain(
          "@nextlyhq/plugin-seo is an Official plugin: it moves with Nextly, never on its own."
        );
        expect(run.stdout).toContain(
          "To update Nextly and its Official plugins together, run: nextly upgrade"
        );
        expect(everyFile(at.cwd)).toEqual(before);
        expect(registry.asked.length).toBe(asked);
        expect(at.runs()).toEqual([]);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 3
  );

  it(
    "refuses --site with a saved live site, saying plugins are updated in code, and reads nothing",
    async () => {
      const at = await site("sqlite");
      try {
        await added(at, `${NOTES}@1.0.0`);
        writeFileSync(
          join(at.cwd, "nextly.sites.json"),
          `${JSON.stringify(
            {
              sites: {
                production: {
                  url: "https://example.com",
                  issuer: "https://example.com",
                },
              },
            },
            null,
            2
          )}\n`
        );
        const before = everyFile(at.cwd);
        const asked = registry.asked.length;
        const run = await nextly(at, [
          "plugins",
          "update",
          NOTES,
          "--site",
          "production",
          "--yes",
        ]);
        const said = run.stdout + run.stderr;
        expect(run.status, said).toBe(2);
        expect(said).toContain("(PLUGIN_ADD_ON_SITE)");
        expect(said).toContain(
          'A plugin can\'t be updated on the site "production".'
        );
        expect(said).toContain(
          "Run `nextly plugins update` without `--site` on your machine, commit the change, and deploy it."
        );
        expect(everyFile(at.cwd)).toEqual(before);
        expect(registry.asked.length).toBe(asked);
        expect(at.runs()).toEqual([`add --save-exact ${NOTES}@1.0.0`]);
      } finally {
        await at.drop();
      }
    },
    NEXTLY_RUN_TIMEOUT * 3
  );
});
