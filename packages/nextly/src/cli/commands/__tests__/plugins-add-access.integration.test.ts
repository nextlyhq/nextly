/**
 * `nextly plugins add` and what a plugin may access, run as a shell runs it in
 * a site made from the blank template on SQLite, against the fixture registry
 * served on this machine.
 *
 * - A plugin asking for direct database access, and one asking to decide who
 *   is signed in, each run with `--yes`: refused before anything is
 *   installed, with exit 2 and the exact line to add, `nextly.config.ts` left
 *   as it was. Once the test adds that line itself, as a person would, by
 *   writing the file, the same command adds the plugin in full and records
 *   the access approved.
 * - The record after an add by a person names the person; after an add an
 *   agent ran, it names "agent X for person Y". The person is the git user
 *   here: the new database has no administrator for the command line to act
 *   as yet.
 *
 * The package manager is a stand-in on PATH that links a package from a
 * folder the test fills, as `plugins-add-apply.integration.test.ts` does; the
 * project's own Nextly packages are linked from this checkout.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { detectAgent } from "@nextlyhq/telemetry";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { withoutAgentMarkers } from "../../__tests__/helpers/agent-markers";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

import {
  onlyFixtureRegistry,
  serveFixtureRegistry,
  type ServedRegistry,
} from "./fixtures/plugins/registry";

const REPO = resolve(import.meta.dirname, "../../../../../..");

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
  NEXTLY_SECRET: "plugins-add-access-test-only".padEnd(40, "-"),
  NODE_ENV: "development",
};

/** The git user the person's runs are made by. */
const GIT_USER = { name: "Ada Lovelace", email: "ada@example.com" };

/** A plugin package: its package.json and its entry. */
interface FixturePlugin {
  manifest: Record<string, unknown>;
  entry: string;
}

/**
 * A plugin package named `name` at 1.0.0, declaring `access`, whose
 * definition declares `capabilities` to match it.
 */
function plugin(
  name: string,
  exportName: string,
  access: Record<string, unknown>,
  capabilities: Record<string, unknown>
): FixturePlugin {
  return {
    manifest: {
      name,
      version: "1.0.0",
      type: "module",
      exports: "./index.js",
      keywords: ["nextly-plugin"],
      nextly: {
        format: 1,
        core: "*",
        databases: ["sqlite"],
        plugin: { export: exportName },
        access,
      },
    },
    entry: `export const ${exportName} = ${JSON.stringify({
      name,
      version: "1.0.0",
      nextly: "*",
      capabilities,
    })};\n`,
  };
}

/** Asks for the live database handle. */
const RAW = plugin(
  "@acme/access-raw",
  "rawPlugin",
  { rawSql: true },
  { db: { rawSql: true } }
);

/** Asks to finish logins, deciding who is signed in. */
const LOGIN = plugin(
  "@acme/access-login",
  "loginPlugin",
  { login: true },
  { auth: { login: true } }
);

/** Calls one outside host: access no config line grants. */
const CALLS = plugin(
  "@acme/access-calls",
  "callsPlugin",
  { outbound: ["api.example.com"] },
  { net: { outbound: ["api.example.com"] } }
);

const PLUGINS = [RAW, LOGIN, CALLS];

/** Each plugin as the registry serves it. */
const PACKAGES: Record<string, unknown> = Object.fromEntries(
  PLUGINS.map(each => {
    const name = String(each.manifest.name);
    return [
      name,
      {
        name,
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": each.manifest },
        time: { created: "2025-06-01T00:00:00.000Z" },
      },
    ];
  })
);

/**
 * The stand-in package manager: `add <spec>…` links each package from the
 * store into `node_modules` and adds it to package.json and the lockfile;
 * any other command does nothing. Every run is recorded outside the project.
 */
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const [command, ...rest] = process.argv.slice(2);
fs.appendFileSync(process.env.ACME_RAN, [command, ...rest].join(" ") + "\\n");
if (command !== "add") process.exit(0);
const specs = rest.filter(arg => !arg.startsWith("-"));
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
manifest.dependencies = { ...(manifest.dependencies || {}) };
for (const spec of specs) {
  const at = spec.lastIndexOf("@");
  const name = spec.slice(0, at);
  manifest.dependencies[name] = spec.slice(at + 1);
  const target = path.join("node_modules", ...name.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { recursive: true, force: true });
  fs.symlinkSync(path.join(process.env.ACME_STORE, ...name.split("/")), target, "dir");
}
fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\\n");
fs.appendFileSync("pnpm-lock.yaml", specs.map(s => "  " + s + ": {}").join("\\n") + "\\n");
`;

let registry: ServedRegistry;
const made: string[] = [];

beforeAll(async () => {
  registry = await serveFixtureRegistry(PACKAGES);
});

afterAll(async () => {
  await registry.close();
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// Each run reads as a person's unless the test marks it as an agent's,
// however the suite itself is run.
beforeEach(() => {
  withoutAgentMarkers();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

interface Project {
  cwd: string;
  env: Record<string, string | undefined>;
  /** What the stand-in package manager was asked, one run a line. */
  runs(): string[];
}

/** A site from the blank template, migrated, its packages linked, with the stand-in package manager. */
async function project(): Promise<Project> {
  const root = mkdtempSync(join(tmpdir(), "nextly-add-access-"));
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
    `${JSON.stringify({ name: "site", private: true, scripts: { build: "nextly migrate && next build" } }, null, 2)}\n`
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
  const ran = join(root, "pnpm-ran.txt");
  writeFileSync(join(bin, "pnpm-stand-in.cjs"), STAND_IN);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$(dirname "$0")/pnpm-stand-in.cjs" "$@"\n`
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  // The git user of this machine, as git reads it for a folder outside any repository.
  const gitConfig = join(root, "gitconfig");
  writeFileSync(
    gitConfig,
    `[user]\n\tname = ${GIT_USER.name}\n\temail = ${GIT_USER.email}\n`
  );
  const site: Project = {
    cwd,
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      ACME_STORE: store,
      ACME_RAN: ran,
      ...onlyFixtureRegistry(root, registry.address),
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      ...ENV,
    },
    runs: () =>
      existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : [],
  };
  const migrated = await runNextly(["migrate"], cwd, site.env);
  expect(migrated.status, migrated.stdout + migrated.stderr).toBe(0);
  return site;
}

const add = (site: Project, name: string, env: Record<string, string> = {}) =>
  runNextly(["plugins", "add", name, "--yes"], site.cwd, {
    ...site.env,
    ...env,
  });

/** The record file beside the config, as the run left it. */
function record(site: Project): {
  plugins: Record<
    string,
    { files: unknown[]; access: Record<string, unknown> }
  >;
} {
  return JSON.parse(
    readFileSync(join(site.cwd, "nextly.plugins.json"), "utf8")
  ) as ReturnType<typeof record>;
}

/** The config as a person edits it to list the plugin: a plain write, never the command. */
function addLineByHand(site: Project, line: string): void {
  const file = join(site.cwd, "nextly.config.ts");
  const config = readFileSync(file, "utf8");
  writeFileSync(
    file,
    config.replace(
      "export default defineConfig({\n",
      `export default defineConfig({\n  ${line},\n`
    )
  );
}

describe("a plugin asking for access only the app's own config grants", () => {
  for (const [kind, fixture, line] of [
    [
      "direct database access",
      RAW,
      'db: { rawSqlPlugins: ["@acme/access-raw"] }',
    ],
    [
      "deciding who is signed in",
      LOGIN,
      'auth: { loginPlugins: ["@acme/access-login"] }',
    ],
  ] as const) {
    const name = String(fixture.manifest.name);
    it(
      `is refused with --yes for ${kind}, naming the line; added in full once the person adds it`,
      async () => {
        const site = await project();
        const template = readFileSync(
          join(site.cwd, "nextly.config.ts"),
          "utf8"
        );

        const refused = await add(site, name);
        const said = refused.stdout + refused.stderr;
        expect(refused.status, said).toBe(2);
        expect(said).toContain("(PLUGIN_ADD_NEEDS_CONSENT)");
        expect(said).toContain(`add to nextly.config.ts: ${line}`);
        expect(said).toContain(
          `yourself: \`${line}\`, then run the add again.`
        );
        // Nothing was installed or written, the config least of all.
        expect(readFileSync(join(site.cwd, "nextly.config.ts"), "utf8")).toBe(
          template
        );
        expect(site.runs()).toEqual([]);
        expect(existsSync(join(site.cwd, "nextly.plugins.json"))).toBe(false);

        addLineByHand(site, line);
        const added = await add(site, name);
        expect(added.status, added.stdout + added.stderr).toBe(0);
        expect(added.stdout).toContain("✓ types");
        expect(added.stdout).toContain("✓ health");
        expect(site.runs()).toEqual([`add ${name}@1.0.0`]);
        // The person's line is there once, as they wrote it: the command added none.
        const config = readFileSync(join(site.cwd, "nextly.config.ts"), "utf8");
        expect(config.split(line).length - 1).toBe(1);
        expect(record(site).plugins[name]?.access).toMatchObject({
          version: "1.0.0",
          approvedBy: {
            person: `${GIT_USER.name} <${GIT_USER.email}>`,
            from: "git",
            agent: null,
          },
        });
      },
      NEXTLY_RUN_TIMEOUT * 4
    );
  }
});

describe("the record of the access approved", () => {
  it(
    "names the person after an add by a person",
    async () => {
      const site = await project();
      const run = await add(site, "@acme/access-calls");
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain(
        `approved by ${GIT_USER.name} <${GIT_USER.email}>`
      );
      expect(record(site)).toEqual({
        format: 1,
        plugins: {
          "@acme/access-calls": {
            files: [],
            access: {
              version: "1.0.0",
              approved: ["calls api.example.com"],
              declared: {
                access: { outbound: ["api.example.com"] },
                adminPages: [],
              },
              approvedBy: {
                person: `${GIT_USER.name} <${GIT_USER.email}>`,
                from: "git",
                agent: null,
              },
            },
          },
        },
      });
    },
    NEXTLY_RUN_TIMEOUT * 3
  );

  it(
    "names the agent and the person after an add an agent ran",
    async () => {
      const marker = { AI_AGENT: "codex" };
      const agent = detectAgent(marker).agent;
      expect(agent).toBeDefined();
      const site = await project();
      const run = await add(site, "@acme/access-calls", marker);
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain(
        `approved by agent ${agent} for ${GIT_USER.name} <${GIT_USER.email}>`
      );
      expect(
        record(site).plugins["@acme/access-calls"]?.access.approvedBy
      ).toEqual({
        person: `${GIT_USER.name} <${GIT_USER.email}>`,
        from: "git",
        agent,
      });
    },
    NEXTLY_RUN_TIMEOUT * 3
  );
});
