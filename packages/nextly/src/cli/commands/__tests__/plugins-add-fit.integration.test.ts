/**
 * `nextly plugins add` checks that a plugin fits before anything is
 * installed, run as a shell runs it against the fixture registry served on
 * this machine. Each refusal (a Nextly version out of range, a database the
 * plugin does not support, on SQLite and on MySQL, a missing required plugin,
 * a conflicting plugin, a package that is not a plugin, a plugin that does not
 * fit read from `node_modules` with `--skip-install`, and a run aimed at a
 * saved site) ends with 2 and finds package.json, the lockfile and
 * `node_modules` exactly as they were, with the package manager never started.
 * `--plan --json` writes one document, the plan, and changes nothing. The
 * plugin that refuses on SQLite fits on PostgreSQL.
 *
 * The package manager is a stand-in on PATH that records any run of it; the
 * database is only named by the environment, never opened, as the fit reads it.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";
import { PLUGIN_ADD_PLAN_SCHEMA } from "../plugins-add/plan";

import {
  serveFixtureRegistry,
  type ServedRegistry,
} from "./fixtures/plugins/registry";

/** Each database the fit is checked on, as the environment names it. */
const DATABASES = {
  sqlite: { DB_DIALECT: "sqlite", DATABASE_URL: "file:./data/nextly.db" },
  postgresql: {
    DB_DIALECT: "postgresql",
    DATABASE_URL: "postgres://fit:fit@127.0.0.1:1/fit",
  },
  mysql: {
    DB_DIALECT: "mysql",
    DATABASE_URL: "mysql://fit:fit@127.0.0.1:1/fit",
  },
} as const;

/**
 * A config that registers one plugin already, the one the conflicting plugin
 * can't run beside. A plain object, so the project needs no `nextly` of its
 * own installed to load it.
 */
const CONFIG = `export default {
  collections: [],
  plugins: [{ name: "@acme/existing", version: "1.0.0", nextly: "*" }],
};
`;

/**
 * Every file under `dir`, `node_modules` included, each by a hash of its
 * content. The config loader's own cache (`node_modules/.cache`), which any
 * command that reads the config writes, is left out: it is not a package.
 */
function everyFile(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const key = relative(dir, path).split("\\").join("/");
      if (key === "node_modules/.cache") continue;
      if (entry.isDirectory()) {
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
  registry = await serveFixtureRegistry();
});

afterAll(async () => {
  await registry.close();
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A project with a config, a build, a lockfile and `node_modules`, and a recording package manager. */
function project(): { cwd: string; ran: string; env: Record<string, string> } {
  const root = mkdtempSync(join(tmpdir(), "nextly-add-fit-"));
  made.push(root);
  const cwd = join(root, "project");
  const bin = join(root, "bin");
  mkdirSync(cwd);
  mkdirSync(bin);
  writeFileSync(join(cwd, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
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
  writeFileSync(join(cwd, "nextly.config.ts"), CONFIG);
  mkdirSync(join(cwd, "node_modules"));
  writeFileSync(join(cwd, "node_modules", ".modules.yaml"), "layout: 1\n");
  // The stand-in records its run outside the project, so the project's own
  // files say only what the command did to them.
  const ran = join(root, "pnpm-ran.txt");
  writeFileSync(
    join(bin, "pnpm-stand-in.cjs"),
    `require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");\n`
  );
  const node = JSON.stringify(process.execPath);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\nexec ${node} "$(dirname "$0")/pnpm-stand-in.cjs" "$@"\n`
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  writeFileSync(
    join(bin, "pnpm.cmd"),
    `@${node} "%~dp0pnpm-stand-in.cjs" %*\r\n`
  );
  return {
    cwd,
    ran,
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      // A home of its own, so the registry settings of this machine's
      // ~/.npmrc (a scope's own registry) don't reach past the fixture's.
      HOME: root,
      USERPROFILE: root,
      npm_config_registry: registry.address,
      ...DATABASES.sqlite,
    },
  };
}

/**
 * Runs `nextly plugins add <args>` in a new project and checks it was refused
 * with `code` and exit 2, with every file, `node_modules` included, as it was
 * and the package manager never started.
 */
async function refused(
  args: string[],
  code: string,
  options: {
    env?: Record<string, string>;
    prepare?: (cwd: string) => void;
  } = {}
): Promise<string> {
  const { cwd, ran, env } = project();
  options.prepare?.(cwd);
  const before = everyFile(cwd);
  const run = await runNextly(["plugins", "add", ...args], cwd, {
    ...env,
    ...options.env,
  });
  const said = run.stdout + run.stderr;
  expect(run.status, said).toBe(2);
  expect(said).toContain(`(${code})`);
  expect(everyFile(cwd)).toEqual(before);
  expect(existsSync(ran), "the package manager ran").toBe(false);
  return said;
}

describe("nextly plugins add refuses a plugin that does not fit, changing nothing", () => {
  it(
    "a Nextly version out of its range",
    async () => {
      const said = await refused(
        ["@acme/needs-newer-nextly"],
        "PLUGIN_DOES_NOT_FIT"
      );
      expect(said).toContain("It needs Nextly >=99.0.0");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each(["sqlite", "mysql"] as const)(
    "a database it does not support: %s",
    async database => {
      const said = await refused(
        ["@acme/postgres-only"],
        "PLUGIN_DOES_NOT_FIT",
        {
          env: DATABASES[database],
        }
      );
      expect(said).toContain("It works with PostgreSQL");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "a plugin it requires that the site doesn't have",
    async () => {
      const said = await refused(["@acme/needs-forms"], "PLUGIN_DOES_NOT_FIT");
      expect(said).toContain(
        "It needs the plugin @nextlyhq/plugin-form-builder"
      );
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "a plugin it can't run beside",
    async () => {
      const said = await refused(
        ["@acme/conflicts-existing"],
        "PLUGIN_DOES_NOT_FIT"
      );
      expect(said).toContain("It can't run beside @acme/existing");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "a package that is not a Nextly plugin",
    async () => {
      await refused(["@acme/not-a-plugin"], "PLUGIN_NOT_A_NEXTLY_PLUGIN");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "with --skip-install, one that does not fit, read from node_modules without the registry",
    async () => {
      const asked = registry.asked.length;
      const said = await refused(
        ["@acme/needs-newer-nextly", "--skip-install"],
        "PLUGIN_DOES_NOT_FIT",
        {
          prepare: cwd => {
            const dir = join(
              cwd,
              "node_modules",
              "@acme",
              "needs-newer-nextly"
            );
            mkdirSync(dir, { recursive: true });
            writeFileSync(
              join(dir, "package.json"),
              JSON.stringify({
                name: "@acme/needs-newer-nextly",
                version: "1.0.0",
                keywords: ["nextly-plugin"],
                nextly: {
                  format: 1,
                  core: ">=99.0.0",
                  databases: ["sqlite"],
                },
              })
            );
          },
        }
      );
      expect(said).toContain("It needs Nextly >=99.0.0");
      expect(registry.asked.length).toBe(asked);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("nextly plugins add aimed at a saved site", () => {
  it(
    "is refused, saying plugins are added in code, and reads nothing",
    async () => {
      const asked = registry.asked.length;
      const said = await refused(
        ["seo", "--site", "production"],
        "PLUGIN_ADD_ON_SITE",
        {
          prepare: cwd => {
            writeFileSync(
              join(cwd, "nextly.sites.json"),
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
          },
        }
      );
      expect(said).toContain("commit the change, and deploy it");
      expect(registry.asked.length).toBe(asked);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("nextly plugins add --plan --json", () => {
  it(
    "writes one document, the plan, and changes nothing",
    async () => {
      const { cwd, ran, env } = project();
      const before = everyFile(cwd);
      const run = await runNextly(
        ["plugins", "add", "seo", "--plan", "--json"],
        cwd,
        env
      );
      expect(run.status, run.stderr).toBe(0);
      const document = JSON.parse(run.stdout) as {
        schema: string;
        ok: boolean;
        result: unknown;
      };
      expect(document.schema).toBe("nextly.plugins.add/1");
      expect(document.ok).toBe(true);
      const plan = PLUGIN_ADD_PLAN_SCHEMA.parse(document.result);
      expect(plan.tierLabel).toBe("Official");
      expect(plan.packages).toEqual([
        {
          name: "@nextlyhq/plugin-seo",
          version: "0.0.2-alpha.81",
          exact: true,
        },
      ]);
      expect(plan.fit).toMatchObject({
        checked: true,
        fits: true,
        database: "sqlite",
      });
      expect(everyFile(cwd)).toEqual(before);
      expect(existsSync(ran)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "carries a community package's publisher and first publish",
    async () => {
      const { cwd, env } = project();
      const run = await runNextly(
        ["plugins", "add", "nextly-plugin-seo", "--plan", "--json"],
        cwd,
        env
      );
      expect(run.status, run.stderr).toBe(0);
      const plan = PLUGIN_ADD_PLAN_SCHEMA.parse(
        (JSON.parse(run.stdout) as { result: unknown }).result
      );
      // Only npm's own registry reports downloads; this one does not.
      expect(plan.community).toEqual({
        publisher: "someone-else",
        weeklyDownloads: null,
        firstPublished: "2026-11-02T08:00:00.000Z",
      });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "fits on PostgreSQL the plugin refused on SQLite and MySQL",
    async () => {
      const { cwd, env } = project();
      const run = await runNextly(
        ["plugins", "add", "@acme/postgres-only", "--plan", "--json"],
        cwd,
        { ...env, ...DATABASES.postgresql }
      );
      expect(run.status, run.stderr).toBe(0);
      const plan = PLUGIN_ADD_PLAN_SCHEMA.parse(
        (JSON.parse(run.stdout) as { result: unknown }).result
      );
      expect(plan.fit).toMatchObject({ fits: true, database: "postgresql" });
    },
    NEXTLY_RUN_TIMEOUT
  );
});

/** The CLI as the package publishes it: what `pnpm build` makes from this checkout. */
const PACKAGE = resolve(import.meta.dirname, "../../../..");
const BUILT_CLI = join(PACKAGE, "dist", "cli", "nextly.mjs");

/** Every file under `dir` named `name`, at any depth. */
function filesNamed(dir: string, name: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && entry.name === name)
    .map(entry => join(entry.parentPath, entry.name));
}

describe("the built CLI", () => {
  it(
    "resolves seo from the catalogue built into it, with no catalogue file beside it and no registry",
    async () => {
      // Integration tests run on a built checkout; without the build this is
      // not evidence either way, so it fails rather than passing unseen.
      expect(existsSync(BUILT_CLI), `${BUILT_CLI} (run pnpm build)`).toBe(true);
      expect(filesNamed(join(PACKAGE, "dist"), "catalogue.json")).toEqual([]);
      const { cwd, env } = project();
      const run = await new Promise<{ status: number | null; stdout: string }>(
        settle => {
          const child = spawn(
            process.execPath,
            [BUILT_CLI, "plugins", "add", "seo", "--plan", "--json"],
            {
              cwd,
              env: {
                ...process.env,
                ...env,
                NEXTLY_TELEMETRY_DISABLED: "1",
                // A registry that answers nothing: the name is still read.
                npm_config_registry: "http://127.0.0.1:1/",
              },
              stdio: ["ignore", "pipe", "pipe"],
            }
          );
          let stdout = "";
          child.stdout
            .setEncoding("utf8")
            .on("data", chunk => (stdout += chunk));
          child.on("close", status => settle({ status, stdout }));
        }
      );
      expect(run.status, run.stdout).toBe(0);
      const plan = PLUGIN_ADD_PLAN_SCHEMA.parse(
        (JSON.parse(run.stdout) as { result: unknown }).result
      );
      expect(plan.plugin).toMatchObject({
        package: "@nextlyhq/plugin-seo",
        readFrom: "catalogue",
      });
      expect(plan.tierLabel).toBe("Official");
    },
    NEXTLY_RUN_TIMEOUT
  );
});
