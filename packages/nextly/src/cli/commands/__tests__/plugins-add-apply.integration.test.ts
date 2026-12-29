/**
 * `nextly plugins add` applying its plan as one step, run as a shell runs it
 * in a site made from the blank template on SQLite, against the fixture
 * registry served on this machine.
 *
 * - A fixture plugin is added with `--yes`: registered, in the build, its
 *   schema installed on the database, the health check passed, and the
 *   result naming what to do next and how to remove it. The site then starts
 *   with the config as the run left it, and the plugin's route answers.
 * - A failure forced at each file step (the install, the declaration check,
 *   the config edit, the build step, the type generation) leaves every
 *   project file as a copy taken before, and names the step.
 * - A stop signal while the package manager runs puts every file back and
 *   ends with 130.
 * - A plugin whose package has a `postinstall` script is refused with nothing
 *   changed; a dependency's build script is named in the plan.
 * - `--json` gives one document on standard output, the package manager's
 *   output going to standard error, and a dependency script that waits for
 *   input reads the end of its input rather than hanging.
 * - Without `--yes` and without a terminal, the run is refused with exit 2.
 * - `nextly ai setup` adds the AI plugin by the same step, and the build script
 *   it leaves prepares a new database for a production start with AI on, and
 *   then with `NEXTLY_AI=off`.
 *
 * The package manager is a stand-in on PATH: it "installs" a package by
 * linking it from a folder the test fills, writes package.json and the
 * lockfile as a real one would, removes what package.json no longer lists
 * when it installs from the lockfile, and records each run. The project's own
 * Nextly packages are linked from this checkout.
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
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAdapter } from "../../../database/factory";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import { definePlugin } from "../../../plugins/plugin-context";
import { createTestNextly } from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import { _resetEnvCache } from "../../../shared/lib/env";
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
const CLI_ENTRY = resolve(import.meta.dirname, "../../nextly.ts");

/** The workspace packages a site from the templates has installed. */
const LINKED = [
  ["nextly", "packages/nextly"],
  ["@nextlyhq/adapter-sqlite", "packages/adapter-sqlite"],
  ["@nextlyhq/plugin-sdk", "packages/plugin-sdk"],
] as const;

/** The environment a new SQLite project's .env gives it. */
const ENV = {
  DB_DIALECT: "sqlite",
  DATABASE_URL: "file:./data/nextly.db",
  NEXTLY_SECRET: "plugins-add-apply-test-only".padEnd(40, "-"),
  NODE_ENV: "development",
};

/** A plugin package: its package.json and its entry. */
interface FixturePlugin {
  manifest: Record<string, unknown>;
  entry: string;
}

/** A declaration that fits any site of this checkout, with `more` over it. */
const declared = (exportName: string, more: Record<string, unknown> = {}) => ({
  format: 1,
  core: "*",
  databases: ["sqlite"],
  plugin: { export: exportName },
  ...more,
});

/** A plugin package named `name` at 1.0.0, exporting `definition` as `exportName`. */
function plugin(
  name: string,
  exportName: string,
  definition: string,
  more: Record<string, unknown> = {}
): FixturePlugin {
  return {
    manifest: {
      name,
      version: "1.0.0",
      type: "module",
      exports: "./index.js",
      keywords: ["nextly-plugin"],
      nextly: declared(exportName),
      ...more,
    },
    entry: `export const ${exportName} = ${definition};\n`,
  };
}

/** The plugin the run adds: one public route that answers. */
const NOTES = plugin(
  "@acme/apply-notes",
  "notesPlugin",
  `{
  name: "@acme/apply-notes",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    routes: [
      {
        method: "GET",
        path: "/ping",
        public: true,
        handler: async () => Response.json({ pong: true }),
      },
    ],
  },
}`
);

/** A plugin whose definition declares a table its declaration does not. */
const DIFFERS = plugin(
  "@acme/apply-differs",
  "differsPlugin",
  `{ name: "@acme/apply-differs", version: "1.0.0", nextly: ">=0.0.1" }`
);

/** A plugin whose own package runs a script when it is installed. */
const POSTINSTALL = plugin(
  "@acme/apply-postinstall",
  "postinstallPlugin",
  `{ name: "@acme/apply-postinstall", version: "1.0.0", nextly: "*" }`,
  { scripts: { postinstall: "node setup.js" } }
);

/** A plugin with a dependency that builds when installed. */
const NATIVE = plugin(
  "@acme/apply-native",
  "nativePlugin",
  `{ name: "@acme/apply-native", version: "1.0.0", nextly: "*" }`,
  { dependencies: { "acme-native-dep": "^2.0.0" } }
);

/** A plugin whose dependency's script waits for an answer on its input. */
const ASKS = plugin(
  "@acme/apply-asks",
  "asksPlugin",
  `{ name: "@acme/apply-asks", version: "1.0.0", nextly: "*" }`
);

/** A plugin the stand-in takes long to install, so a stop can come while it runs. */
const SLOW = plugin(
  "@acme/apply-slow",
  "slowPlugin",
  `{ name: "@acme/apply-slow", version: "1.0.0", nextly: "*" }`
);

/**
 * A plugin whose collection is given the review workflow without drafts, which a site refuses
 * when it loads the configuration: the add's type generation then ends the run.
 */
const REVIEWED: FixturePlugin = {
  manifest: {
    name: "@acme/apply-reviewed",
    version: "1.0.0",
    type: "module",
    exports: "./index.js",
    keywords: ["nextly-plugin"],
    nextly: declared("reviewedPlugin", {
      collections: ["acme_reviewed_notes"],
    }),
  },
  entry: `import { reviewWorkflow } from "nextly/config";
export const reviewedPlugin = {
  name: "@acme/apply-reviewed",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    collections: [
      {
        slug: "acme_reviewed_notes",
        fields: [{ name: "title", type: "text" }],
        workflow: reviewWorkflow(),
      },
    ],
  },
};
`,
};

/** A plugin that brings a collection, whose table a build wants in a migration file. */
const SHELVES = plugin(
  "@acme/apply-shelves",
  "shelvesPlugin",
  `{
  name: "@acme/apply-shelves",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    collections: [
      { slug: "acme_shelves", fields: [{ name: "title", type: "text" }] },
    ],
  },
}`,
  { nextly: declared("shelvesPlugin", { collections: ["acme_shelves"] }) }
);

/** A plugin that brings a permission and no table: a migration file records it too. */
const ALLOWS = plugin(
  "@acme/apply-allows",
  "allowsPlugin",
  `{
  name: "@acme/apply-allows",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    permissions: [
      { action: "export", resource: "shelves", label: "Export shelves" },
    ],
  },
}`,
  { nextly: declared("allowsPlugin", { permissions: ["export-shelves"] }) }
);

const AI = "@nextlyhq/plugin-ai";

/** The version of this checkout's nextly, which Nextly's own packages are added at. */
const NEXTLY_VERSION = (
  JSON.parse(
    readFileSync(join(REPO, "packages/nextly/package.json"), "utf8")
  ) as { version: string }
).version;

/**
 * A stand-in for the AI plugin: it provides AI and has one table, which its one migration module
 * makes. It summarises no settings, so a setup has nothing to ask once it is added.
 */
async function aiPlugin(): Promise<FixturePlugin> {
  const spend = defineTable("spend", { id: col.id() });
  const tablesByDialect = {} as Parameters<
    typeof buildPluginMigration
  >[0]["tablesByDialect"];
  for (const dialect of ["postgresql", "mysql", "sqlite"] as const) {
    const built = await buildExtensionSchema({
      dialect,
      coreTableNames: CORE_TABLE_NAMES,
      entities: [],
      pluginPrefixes: new Map([[AI, "ai"]]),
      plugins: [{ owner: { kind: "plugin", id: AI }, tables: [spend] }],
    });
    tablesByDialect[dialect] = built.specs;
  }
  const built = buildPluginMigration({
    pluginName: AI,
    schemaVersion: 1,
    name: "spend",
    now: new Date(Date.UTC(2026, 10, 3)),
    tablesByDialect,
    existing: [],
  });
  if (!built) throw new Error("no module generated");
  return {
    manifest: {
      name: AI,
      version: NEXTLY_VERSION,
      type: "module",
      exports: "./index.js",
      keywords: ["nextly-plugin"],
      nextly: {
        ...declared("ai", { provides: ["ai"], tables: ["spend"] }),
        plugin: { export: "ai", call: true },
      },
    },
    entry: `import { col, defineTable } from "@nextlyhq/plugin-sdk/schema";
const permissions = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
};
const refuse = () => Promise.reject(new Error("not used here"));
export const ai = () => ({
  name: ${JSON.stringify(AI)},
  version: ${JSON.stringify(NEXTLY_VERSION)},
  nextly: "*",
  provides: ["ai"],
  schemaVersion: 1,
  contributes: {
    services: {
      ai: () => ({ permissions, status: () => ({ roles: {} }), run: refuse, stream: refuse, embed: refuse }),
    },
    permissions: Object.values(permissions),
    schema: {
      prefix: "ai",
      tables: [defineTable("spend", { id: col.id() })],
      migrations: ${JSON.stringify([built.module])},
    },
  },
});
`,
  };
}

const PLUGINS = [
  NOTES,
  DIFFERS,
  POSTINSTALL,
  NATIVE,
  ASKS,
  SLOW,
  REVIEWED,
  SHELVES,
  ALLOWS,
  await aiPlugin(),
];

/** Each plugin as the registry serves it, and the dependency that builds. */
const PACKAGES: Record<string, unknown> = {
  ...Object.fromEntries(
    PLUGINS.map(each => {
      const name = String(each.manifest.name);
      return [
        name,
        {
          name,
          "dist-tags": { latest: each.manifest.version },
          versions: { [String(each.manifest.version)]: each.manifest },
          time: { created: "2025-06-01T00:00:00.000Z" },
        },
      ];
    })
  ),
  "acme-native-dep": {
    name: "acme-native-dep",
    "dist-tags": { latest: "2.1.0" },
    versions: {
      "2.1.0": {
        name: "acme-native-dep",
        version: "2.1.0",
        scripts: { install: "node-gyp rebuild" },
      },
    },
  },
};

/**
 * The stand-in package manager. `add <spec>…` links each package from the
 * store into `node_modules`, adds it to package.json and the lockfile, and
 * records the run; `install` records that it installed from the lockfile.
 * `@acme/apply-asks` stands for a dependency whose script asks something: it
 * reads its input to the end and fails, as a script with no answer does.
 * `@acme/apply-slow` waits until it is stopped. Every run is recorded outside
 * the project, so the project's files say only what the command did.
 */
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const [command, ...rest] = process.argv.slice(2);
const store = process.env.ACME_STORE;
fs.appendFileSync(process.env.ACME_RAN, [command, ...rest].join(" ") + "\\n");
if (command === "install") {
  // An install from the lockfile leaves only what package.json lists.
  const listed = JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies || {};
  const scope = path.join("node_modules", "@acme");
  if (fs.existsSync(scope)) {
    for (const name of fs.readdirSync(scope)) {
      if (!("@acme/" + name in listed)) fs.rmSync(path.join(scope, name), { recursive: true, force: true });
    }
    if (fs.readdirSync(scope).length === 0) fs.rmdirSync(scope);
  }
}
if (command !== "add") process.exit(0);
const specs = rest.filter(arg => !arg.startsWith("-"));
const names = specs.map(spec => spec.slice(0, spec.lastIndexOf("@")));
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
manifest.dependencies = { ...(manifest.dependencies || {}) };
for (const spec of specs) {
  const at = spec.lastIndexOf("@");
  manifest.dependencies[spec.slice(0, at)] = spec.slice(at + 1);
}
fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\\n");
fs.appendFileSync("pnpm-lock.yaml", specs.map(s => "  " + s + ": {}").join("\\n") + "\\n");
for (const name of names) {
  const target = path.join("node_modules", ...name.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.symlinkSync(path.join(store, ...name.split("/")), target, "dir");
}
console.log("Packages: +" + names.length);
if (names.includes("@acme/apply-slow")) {
  fs.writeFileSync(process.env.ACME_RAN + ".started", "");
  setInterval(() => {}, 1000);
} else if (names.includes("@acme/apply-asks")) {
  console.log("? Do you want to continue (y/N)");
  let answer = "";
  process.stdin.on("data", chunk => { answer += chunk; });
  process.stdin.on("end", () => process.exit(answer.trim() === "y" ? 0 : 1));
} else if (process.env.ACME_INSTALL_FAILS === "1") {
  process.exit(1);
}
`;

/**
 * Every file under `dir`, each by a hash of its content, with the config
 * loader's own cache and the database left out: neither is a project file
 * the run changes.
 */
function everyFile(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const key = relative(dir, path).split("\\").join("/");
      if (key === "node_modules/.cache" || key === "data") continue;
      if (entry.isSymbolicLink()) {
        files[key] = "link";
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

let registry: ServedRegistry;
const made: string[] = [];

beforeAll(async () => {
  registry = await serveFixtureRegistry(PACKAGES);
});

afterAll(async () => {
  await registry.close();
  for (const dir of made.splice(0)) {
    // Files and folders made read-only by a test are made writable again first.
    if (process.platform !== "win32") execFileSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Project {
  cwd: string;
  ran: string;
  env: Record<string, string | undefined>;
  /** What the stand-in package manager was asked, one run a line. */
  runs(): string[];
}

/** A site from the blank template, its packages linked, with the stand-in package manager. */
function project(): Project {
  const root = mkdtempSync(join(tmpdir(), "nextly-add-apply-"));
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
  for (const each of PLUGINS) {
    const dir = join(store, ...String(each.manifest.name).split("/"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(each.manifest));
    writeFileSync(join(dir, "index.js"), each.entry);
  }
  // `nextly` and the SDK resolvable from the store, as a package manager makes a plugin's peers
  // resolvable from where it installs it: a plugin entry that imports from it loads.
  mkdirSync(join(store, "node_modules/@nextlyhq"), { recursive: true });
  for (const [name, source] of [
    ["nextly", "packages/nextly"],
    ["@nextlyhq/plugin-sdk", "packages/plugin-sdk"],
  ] as const) {
    symlinkSync(join(REPO, source), join(store, "node_modules", name), "dir");
  }
  const ran = join(root, "pnpm-ran.txt");
  writeFileSync(join(bin, "pnpm-stand-in.cjs"), STAND_IN);
  const node = JSON.stringify(process.execPath);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nexec ${node} "$(dirname "$0")/pnpm-stand-in.cjs" "$@"\n`
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  return {
    cwd,
    ran,
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      ACME_STORE: store,
      ACME_RAN: ran,
      ...onlyFixtureRegistry(root, registry.address),
      ...ENV,
    },
    runs: () =>
      existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : [],
  };
}

const add = (
  site: Project,
  args: string[],
  env: Record<string, string> = {},
  stdin: "open" | "closed" = "open"
) =>
  runNextly(
    ["plugins", "add", ...args],
    site.cwd,
    { ...site.env, ...env },
    NEXTLY_RUN_TIMEOUT,
    stdin
  );

describe("nextly plugins add applies the plan as one step", () => {
  it(
    "adds a fixture plugin to a blank SQLite site, and the site starts with it, its route answering",
    async () => {
      const site = project();
      const migrated = await runNextly(["migrate"], site.cwd, site.env);
      expect(migrated.status, migrated.stderr).toBe(0);

      const run = await add(site, ["@acme/apply-notes", "--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(0);
      expect(run.stdout).toContain("✓ health");
      expect(run.stdout).toContain("Done.");
      expect(run.stdout).toContain(
        "To remove it: nextly plugins uninstall @acme/apply-notes"
      );
      // It brings no table, so no migration file is owed.
      expect(run.stdout).toContain(
        "Start your dev server (next dev) or run your build to see it."
      );
      expect(run.stdout).not.toContain("migrate:create");

      const config = readFileSync(join(site.cwd, "nextly.config.ts"), "utf8");
      expect(config).toContain(
        `import { notesPlugin } from "@acme/apply-notes";`
      );
      const manifest = JSON.parse(
        readFileSync(join(site.cwd, "package.json"), "utf8")
      ) as { scripts: { build: string }; dependencies: Record<string, string> };
      expect(manifest.scripts.build).toBe(
        "nextly migrate && nextly plugins install @acme/apply-notes && next build"
      );
      expect(manifest.dependencies["@acme/apply-notes"]).toBe("1.0.0");
      expect(site.runs()).toEqual(["add --save-exact @acme/apply-notes@1.0.0"]);

      // The site starts with the config as the run left it: a fresh process
      // loads it and finds the plugin registered...
      const info = await runNextly(
        ["plugins", "info", "@acme/apply-notes"],
        site.cwd,
        site.env
      );
      expect(info.status, info.stdout + info.stderr).toBe(0);
      // ...and the plugin the project resolves starts, its route answering.
      const resolved = realpathSync(
        join(site.cwd, "node_modules/@acme/apply-notes/index.js")
      );
      const { notesPlugin } = (await import(pathToFileURL(resolved).href)) as {
        notesPlugin: Parameters<typeof definePlugin>[0];
      };
      const handle = await createTestNextly({
        plugins: [definePlugin(notesPlugin)],
      });
      try {
        // Served under the plugin's raw package name, as the dispatcher mounts it.
        const res = await createDynamicHandlers().GET(
          new Request("http://localhost/api/plugins/@acme/apply-notes/ping"),
          {
            params: Promise.resolve({
              params: ["plugins", "@acme", "apply-notes", "ping"],
            }),
          }
        );
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await res.json()).toEqual({ pong: true });
      } finally {
        await handle.destroy();
      }
    },
    NEXTLY_RUN_TIMEOUT * 3
  );
});

describe("what to do next after a plugin whose change a migration file records", () => {
  it.each([
    ["a collection", "@acme/apply-shelves"],
    ["only a permission", "@acme/apply-allows"],
  ])(
    "names the migration to create before a build for %s, and the build passes once it is",
    async (_brings, name) => {
      const site = project();
      const migrated = await runNextly(["migrate"], site.cwd, site.env);
      expect(migrated.status, migrated.stderr).toBe(0);

      const run = await add(site, [name, "--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(0);
      const at = (words: string) => run.stdout.indexOf(words);
      expect(at("Start your dev server (next dev) to see it."), said).not.toBe(
        -1
      );
      expect(at("run `nextly migrate:create`")).toBeGreaterThan(
        at("Start your dev server (next dev) to see it.")
      );
      expect(run.stdout).not.toContain("run your build to see it");

      // As a build runs it: refused until the step it names is done.
      const refused = await runNextly(["migrate"], site.cwd, site.env);
      expect(refused.stdout + refused.stderr).toContain("(SCHEMA_DRIFT)");
      const created = await runNextly(
        ["migrate:create", "--name", "plugin"],
        site.cwd,
        site.env
      );
      expect(created.status, created.stdout + created.stderr).toBe(0);
      const passes = await runNextly(["migrate"], site.cwd, site.env);
      expect(passes.status, passes.stdout + passes.stderr).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT * 5
  );
});

describe("a plugin the config lists switched off", () => {
  it(
    "is added, its tables made, and what is left once it is on is named",
    async () => {
      const site = project();
      const migrated = await runNextly(["migrate"], site.cwd, site.env);
      expect(migrated.status, migrated.stderr).toBe(0);
      // Installed and listed by hand, switched off, and never installed on this database.
      const at = join(site.cwd, "node_modules", AI);
      symlinkSync(join(site.env.ACME_STORE ?? "", AI), at, "dir");
      const config = join(site.cwd, "nextly.config.ts");
      const before = readFileSync(config, "utf8");
      const listed = before
        .replace(/^/, `import { ai } from "${AI}";\n`)
        .replace(
          "defineConfig({",
          "defineConfig({\n  plugins: [{ ...ai(), enabled: false }],"
        );
      writeFileSync(config, listed);

      const run = await add(site, [AI, "--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(0);
      expect(run.stdout).toContain("Done.");
      expect(readFileSync(config, "utf8")).toBe(listed);
      expect(run.stdout, said).toContain(
        `It is switched off here. Once it is on, finish with "nextly plugins install ${AI}".`
      );
      expect(run.stdout).not.toContain("to see it.");

      // On, that one command finishes it, its tables there already.
      writeFileSync(
        config,
        listed.replace("{ ...ai(), enabled: false }", "ai()")
      );
      const finished = await runNextly(
        ["plugins", "install", AI],
        site.cwd,
        site.env
      );
      expect(finished.status, finished.stdout + finished.stderr).toBe(0);

      // Installed before it was switched off, it needs no install again.
      writeFileSync(config, listed);
      const again = await add(site, [AI, "--yes"]);
      expect(again.status, again.stdout + again.stderr).toBe(0);
      expect(again.stdout).toContain(
        "It is switched off here. Switch it on in nextly.config.ts, then start your dev server (next dev) to see it."
      );
    },
    NEXTLY_RUN_TIMEOUT * 5
  );
});

describe("nextly ai setup adds the AI plugin by the same step", () => {
  it(
    "leaves a build script that prepares a new database for a production start with AI on, and again with NEXTLY_AI=off",
    async () => {
      const site = project();
      const setup = await runNextly(
        ["ai", "setup", "--provider", "openai", "--yes", "--no-test"],
        site.cwd,
        site.env
      );
      // Said on the way, so on standard error: standard output is the report's, which a site with
      // no administrator yet ends without.
      expect(setup.stderr, setup.stdout + setup.stderr).toContain(
        `${AI} is added.`
      );
      const { scripts } = JSON.parse(
        readFileSync(join(site.cwd, "package.json"), "utf8")
      ) as { scripts: { build: string } };
      const steps = scripts.build.split(" && ");
      expect(steps.pop()).toBe("next build");
      expect(steps).toEqual(["nextly migrate", `nextly plugins install ${AI}`]);

      // Where it is deployed: a database of its own, built on by that script.
      const url = `file:${join(site.cwd, "data/live.db")}`;
      const { ai } = (await import(
        pathToFileURL(
          realpathSync(join(site.cwd, "node_modules", AI, "index.js"))
        ).href
      )) as { ai: () => Parameters<typeof definePlugin>[0] };
      for (const lock of [undefined, "off"]) {
        const env = {
          DATABASE_URL: url,
          NODE_ENV: "production",
          NEXTLY_AI: lock,
        };
        for (const step of steps) {
          const run = await runNextly(step.split(" ").slice(1), site.cwd, {
            ...site.env,
            ...env,
          });
          expect(run.status, `${step}: ${run.stdout}${run.stderr}`).toBe(0);
        }
        for (const [name, value] of Object.entries({
          ...ENV,
          ...env,
          NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        })) {
          vi.stubEnv(name, value);
        }
        _resetEnvCache();
        try {
          const started = await createTestNextly({
            adapter: (await createAdapter({
              type: "sqlite",
              url,
            } as Parameters<typeof createAdapter>[0])) as never,
            basePath: site.cwd,
            plugins: [definePlugin(ai())],
          });
          await started.destroy();
        } finally {
          vi.unstubAllEnvs();
          _resetEnvCache();
        }
      }
    },
    NEXTLY_RUN_TIMEOUT * 3
  );
});

describe("a failure at each file step leaves every project file as it was", () => {
  /** Runs the add in a fresh site after `prepare`, and checks every file against the copy before. */
  async function failsAt(
    step: string,
    args: string[],
    options: {
      env?: Record<string, string>;
      prepare?: (site: Project) => void;
      status?: number;
    } = {}
  ): Promise<{ said: string; site: Project }> {
    const site = project();
    options.prepare?.(site);
    const before = everyFile(site.cwd);
    const run = await add(site, [...args, "--yes"], options.env);
    const said = run.stdout + run.stderr;
    expect(run.status, said).toBe(options.status ?? 1);
    expect(run.stdout).toContain(`Failed at ${step}`);
    expect(everyFile(site.cwd)).toEqual(before);
    return { said, site };
  }

  it(
    "the install, installing again from the restored lockfile",
    async () => {
      const { site } = await failsAt("install", ["@acme/apply-notes"], {
        env: { ACME_INSTALL_FAILS: "1" },
      });
      expect(site.runs()).toEqual([
        "add --save-exact @acme/apply-notes@1.0.0",
        "install --no-frozen-lockfile",
      ]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "the declaration check, naming each difference",
    async () => {
      const { said } = await failsAt("declaration", ["@acme/apply-differs"], {
        status: 2,
      });
      expect(said).toContain("(PLUGIN_DECLARATION_DISAGREES)");
      expect(said).toContain(">=0.0.1");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(process.platform === "win32")(
    "the config edit, with nextly.config.ts read-only",
    async () => {
      const { said } = await failsAt("config", ["@acme/apply-notes"], {
        prepare: site => chmodSync(join(site.cwd, "nextly.config.ts"), 0o444),
      });
      expect(said).toContain("(PLUGIN_ADD_FAILED)");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(process.platform === "win32")(
    "the build step, with package.json read-only",
    async () => {
      await failsAt("build", ["@acme/apply-notes", "--skip-install"], {
        prepare: site => {
          const dir = join(site.cwd, "node_modules/@acme/apply-notes");
          mkdirSync(dir, { recursive: true });
          writeFileSync(
            join(dir, "package.json"),
            JSON.stringify(NOTES.manifest)
          );
          writeFileSync(join(dir, "index.js"), NOTES.entry);
          chmodSync(join(site.cwd, "package.json"), 0o444);
        },
      });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(process.platform === "win32")(
    "the type generation, with the types folder read-only",
    async () => {
      await failsAt("types", ["@acme/apply-notes"], {
        prepare: site => {
          const generated = join(site.cwd, "src/types/generated");
          mkdirSync(generated, { recursive: true });
          writeFileSync(join(generated, "nextly-types.ts"), "// before\n");
          chmodSync(join(generated, "nextly-types.ts"), 0o444);
          chmodSync(generated, 0o555);
        },
      });
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a step ended by the command it reuses says why", () => {
  it(
    "names the configuration error the type generation stopped on, and puts every file back",
    async () => {
      const site = project();
      const before = everyFile(site.cwd);

      const run = await add(site, ["@acme/apply-reviewed", "--yes"]);
      const said = run.stdout + run.stderr;

      expect(run.status, said).toBe(1);
      expect(run.stdout).toContain("Failed at types");
      // The refusal itself, not only that the step ended with a code: in the result on
      // standard output too, which a reader of that alone (a log, a pipe) is left with.
      expect(said).toContain("(WORKFLOW_CANNOT_ATTACH)");
      expect(run.stdout).toContain("(WORKFLOW_CANNOT_ATTACH)");
      expect(run.stdout).toContain("acme_reviewed_notes");
      expect(run.stdout).not.toContain("after the error printed above");
      expect(everyFile(site.cwd)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "gives that error's code in the --json document",
    async () => {
      const site = project();

      const run = await add(site, ["@acme/apply-reviewed", "--yes", "--json"]);

      expect(run.status, run.stdout + run.stderr).toBe(1);
      const document = JSON.parse(run.stdout) as {
        errors: Array<{ code: string; cause: string | null }>;
      };
      expect(document.errors.map(error => error.code)).toContain(
        "WORKFLOW_CANNOT_ATTACH"
      );
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a stop while the package manager runs", () => {
  it.skipIf(process.platform === "win32")(
    "puts every file back and ends as interrupted",
    async () => {
      const site = project();
      const before = everyFile(site.cwd);
      const child = spawn(
        process.execPath,
        [
          ...entryArgs(CLI_ENTRY),
          "plugins",
          "add",
          "@acme/apply-slow",
          "--yes",
        ],
        {
          cwd: site.cwd,
          env: {
            ...process.env,
            NEXTLY_TELEMETRY_DISABLED: "1",
            ...ENTRY_ENV,
            ...Object.fromEntries(
              Object.entries(site.env).filter(
                ([, value]) => value !== undefined
              )
            ),
          },
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
      let stdout = "";
      child.stdout.on("data", chunk => (stdout += String(chunk)));
      child.stderr.on("data", () => {});
      const ended = new Promise<number | null>(done =>
        child.on("close", code => done(code))
      );
      // Stopped once the package manager has started and changed the files.
      const started = `${site.ran}.started`;
      const deadline = Date.now() + NEXTLY_RUN_TIMEOUT;
      while (!existsSync(started) && Date.now() < deadline) {
        await new Promise(wait => setTimeout(wait, 100));
      }
      expect(existsSync(started)).toBe(true);
      child.kill("SIGTERM");
      expect(await ended).toBe(130);
      expect(stdout).toContain("Stopped at install.");
      expect(everyFile(site.cwd)).toEqual(before);
      expect(site.runs()).toEqual([
        "add --save-exact @acme/apply-slow@1.0.0",
        "install --no-frozen-lockfile",
      ]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("install scripts", () => {
  it(
    "refuses a plugin whose own package has a postinstall script, changing nothing",
    async () => {
      const site = project();
      const before = everyFile(site.cwd);
      const run = await add(site, ["@acme/apply-postinstall", "--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(2);
      expect(said).toContain("(PLUGIN_HAS_INSTALL_SCRIPT)");
      expect(said).toContain("`postinstall`");
      expect(everyFile(site.cwd)).toEqual(before);
      expect(site.runs()).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a dependency that has a build script in the plan",
    async () => {
      const site = project();
      const run = await add(site, ["@acme/apply-native", "--plan"]);
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain(
        "acme-native-dep@2.1.0, a dependency, has a build script (install), which pnpm leaves unrun"
      );
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("nothing hidden without a terminal", () => {
  it(
    "--json asks nothing: a script waiting for input reads the end of it, and standard output is one document",
    async () => {
      const site = project();
      const before = everyFile(site.cwd);
      // The command's own input is a pipe that stays open and sends nothing:
      // a package manager handed it would wait on it for ever.
      const run = await add(site, ["@acme/apply-asks", "--json", "--yes"]);
      expect(run.status, run.stderr).toBe(1);
      const document = JSON.parse(run.stdout) as {
        ok: boolean;
        result: { applied: { status: string; failedStep: string } };
      };
      expect(document.ok).toBe(false);
      expect(document.result.applied).toMatchObject({
        status: "failed",
        failedStep: "install",
      });
      // The package manager's output went to standard error.
      expect(run.stderr).toContain("Packages: +1");
      expect(run.stdout).not.toContain("Packages: +1");
      expect(everyFile(site.cwd)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "without --yes and without a terminal, refuses with exit 2 and changes nothing",
    async () => {
      const site = project();
      const before = everyFile(site.cwd);
      const run = await add(site, ["@acme/apply-notes"], {}, "closed");
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(2);
      expect(said).toContain("(PLUGIN_ADD_NEEDS_APPROVAL)");
      // The command pins the version the plan showed.
      expect(said).toContain(
        "nextly plugins add @acme/apply-notes@1.0.0 --yes"
      );
      expect(everyFile(site.cwd)).toEqual(before);
      expect(site.runs()).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
