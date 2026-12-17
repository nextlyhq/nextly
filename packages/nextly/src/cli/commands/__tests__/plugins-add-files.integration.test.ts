/**
 * `nextly plugins add` adding a plugin's env vars and project files, run as a
 * shell runs it in a site made from the blank template on SQLite, with a
 * fixture plugin already in node_modules (`--skip-install`).
 *
 * - The fixture's two routes are copied from its package and recorded; its
 *   env vars are added to `.env` and `.env.example` with no value, the one
 *   the project sets kept as it is; its `next.config` wrap is made.
 * - An existing `src/proxy.ts` is left as it is: the plan says so, with what
 *   to add by hand, and the rest is added.
 * - A project's own `app/sitemap.ts`, which the fixture declares as a
 *   conflict, is named in the plan and in the health check, and kept.
 * - A failure at a later step (the build step, with package.json read-only)
 *   puts the env files back and removes the files the run added.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

/** A value of the person's own, which no output may repeat. */
const OWN_SITE_URL = "https://own-site.example.com";

/** The project's .env: a new SQLite project's settings, and a site address of its own. */
const DOT_ENV = [
  "DB_DIALECT=sqlite",
  "DATABASE_URL=file:./data/nextly.db",
  `NEXTLY_SECRET=${"plugins-add-files-test-only".padEnd(40, "-")}`,
  `NEXT_PUBLIC_SITE_URL=${OWN_SITE_URL}`,
  "",
].join("\n");

const SITEMAP_ROUTE =
  "export const GET = () => new Response('acme sitemap');\n";
const FEED_ROUTE = "export const GET = () => new Response('acme feed');\n";
const PROXY = "export { proxy } from '@acme/files-plugin/proxy';\n";

const PACKAGE = "@acme/files-plugin";

/** The fixture plugin's package.json: two routes, a proxy file, a wrap, env vars and a conflict. */
const MANIFEST = {
  name: PACKAGE,
  version: "1.0.0",
  type: "module",
  exports: "./index.js",
  keywords: ["nextly-plugin"],
  nextly: {
    format: 1,
    core: "*",
    databases: ["sqlite"],
    plugin: { export: "filesPlugin" },
    env: [
      {
        name: "NEXT_PUBLIC_SITE_URL",
        description: "The public site's address",
        required: true,
        secret: false,
      },
      {
        name: "ACME_SITE_NAME",
        description: "The name the feed gives the site",
        required: true,
        secret: false,
      },
      {
        name: "ACME_API_SECRET",
        description: "The key for the ranking service",
        required: false,
        secret: true,
      },
    ],
    files: [
      { from: "templates/sitemap-route.ts", to: "app/acme/sitemap/route.ts" },
      { from: "templates/feed-route.ts", to: "app/acme/feed/route.ts" },
      { from: "templates/proxy.ts", to: "src/proxy.ts" },
      {
        edit: "wrap",
        to: "next.config.ts",
        wrapper: { import: "@acme/files-plugin/next", export: "withAcme" },
      },
    ],
    conflictingFiles: [
      {
        path: "app/sitemap.ts",
        reason: "the plugin's /sitemap.xml isn't served while it is there",
      },
    ],
  },
};

const ENTRY = `export const filesPlugin = { name: "${PACKAGE}", version: "1.0.0", nextly: "*" };\n`;

const NEXT_CONFIG = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {};

export default nextConfig;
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
  registry = await serveFixtureRegistry({
    [PACKAGE]: {
      name: PACKAGE,
      "dist-tags": { latest: "1.0.0" },
      versions: { "1.0.0": MANIFEST },
      time: { created: "2025-06-01T00:00:00.000Z" },
    },
  });
});

afterAll(async () => {
  await registry.close();
  for (const dir of made.splice(0)) {
    // Files made read-only by a test are made writable again first.
    if (process.platform !== "win32")
      chmodSync(join(dir, "project", "package.json"), 0o644);
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Project {
  cwd: string;
  env: Record<string, string | undefined>;
}

/** A site from the blank template, its packages linked, the fixture plugin installed, and `files` over it. */
function project(files: Record<string, string> = {}): Project {
  const root = mkdtempSync(join(tmpdir(), "nextly-add-files-"));
  made.push(root);
  const cwd = join(root, "project");
  mkdirSync(join(cwd, "data"), { recursive: true });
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
        dependencies: { [PACKAGE]: "1.0.0" },
      },
      null,
      2
    )}\n`
  );
  writeFileSync(join(cwd, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(cwd, ".env"), DOT_ENV);
  writeFileSync(join(cwd, "next.config.ts"), NEXT_CONFIG);
  for (const [name, source] of LINKED) {
    const at = join(cwd, "node_modules", name);
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(join(REPO, source), at, "dir");
  }
  const plugin = join(cwd, "node_modules", ...PACKAGE.split("/"));
  mkdirSync(join(plugin, "templates"), { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify(MANIFEST));
  writeFileSync(join(plugin, "index.js"), ENTRY);
  writeFileSync(join(plugin, "templates/sitemap-route.ts"), SITEMAP_ROUTE);
  writeFileSync(join(plugin, "templates/feed-route.ts"), FEED_ROUTE);
  writeFileSync(join(plugin, "templates/proxy.ts"), PROXY);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  return {
    cwd,
    env: {
      ...onlyFixtureRegistry(root, registry.address),
      NODE_ENV: "development",
    },
  };
}

const add = (site: Project, args: string[]) =>
  runNextly(
    ["plugins", "add", PACKAGE, "--skip-install", ...args],
    site.cwd,
    site.env,
    NEXTLY_RUN_TIMEOUT
  );

const read = (site: Project, path: string) =>
  readFileSync(join(site.cwd, path), "utf8");

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("nextly plugins add adds a plugin's env vars and project files", () => {
  it(
    "copies the fixture's two routes from its package, adds its env vars without a value, and keeps the one set",
    async () => {
      const site = project();
      const run = await add(site, ["--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(0);
      expect(run.stdout).toContain("Done.");

      // The two routes, as the package holds them, and recorded.
      expect(read(site, "app/acme/sitemap/route.ts")).toBe(SITEMAP_ROUTE);
      expect(read(site, "app/acme/feed/route.ts")).toBe(FEED_ROUTE);
      expect(read(site, "src/proxy.ts")).toBe(PROXY);
      expect(JSON.parse(read(site, "nextly.plugins.json"))).toEqual({
        format: 1,
        plugins: {
          [PACKAGE]: {
            files: [
              { path: "app/acme/feed/route.ts", sha256: sha(FEED_ROUTE) },
              { path: "app/acme/sitemap/route.ts", sha256: sha(SITEMAP_ROUTE) },
              { path: "src/proxy.ts", sha256: sha(PROXY) },
            ],
            // The access approved, which the access step records beside the files.
            access: expect.objectContaining({ version: "1.0.0" }),
          },
        },
      });
      // The next.config export, wrapped.
      expect(read(site, "next.config.ts")).toContain(
        'import { withAcme } from "@acme/files-plugin/next";'
      );
      expect(read(site, "next.config.ts")).toContain(
        "export default withAcme(nextConfig);"
      );

      // The env vars: the one set kept as it was, the others added empty.
      const env = read(site, ".env");
      expect(env.startsWith(DOT_ENV)).toBe(true);
      expect(env.split("\n")).toEqual(
        expect.arrayContaining(["ACME_SITE_NAME=", "ACME_API_SECRET="])
      );
      expect(env.match(/^NEXT_PUBLIC_SITE_URL=/gm)).toHaveLength(1);
      const example = read(site, ".env.example");
      expect(example.split("\n")).toEqual(
        expect.arrayContaining(["ACME_SITE_NAME=", "ACME_API_SECRET="])
      );
      expect(example).not.toContain("NEXT_PUBLIC_SITE_URL");
      // The value is never repeated.
      expect(said).not.toContain(OWN_SITE_URL);
      // What to do next names the secret's place for a deploy.
      expect(run.stdout).toContain(
        "Fill in ACME_API_SECRET in .env: The key for the ranking service (secret: for a deploy, set it in your host's environment settings, never in a committed file)"
      );
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "leaves an existing src/proxy.ts as it is, saying in the plan what to add by hand, and adds the rest",
    async () => {
      const mine = "// my own proxy\n";
      const site = project({ "src/proxy.ts": mine });
      const plan = await add(site, ["--plan"]);
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      expect(plan.stdout).toContain(
        "  ! file         src/proxy.ts is there already and is yours, so it is left as it is; by hand:"
      );
      expect(plan.stdout).toContain(
        `      Add what ${PACKAGE}/templates/proxy.ts holds to your src/proxy.ts.`
      );
      expect(plan.stdout).toContain(
        "  + file         app/acme/sitemap/route.ts (from the package)"
      );

      const run = await add(site, ["--yes"]);
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(read(site, "src/proxy.ts")).toBe(mine);
      expect(existsSync(join(site.cwd, "app/acme/sitemap/route.ts"))).toBe(
        true
      );
      expect(existsSync(join(site.cwd, "app/acme/feed/route.ts"))).toBe(true);
      const recorded = read(site, "nextly.plugins.json");
      expect(recorded).not.toContain("src/proxy.ts");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a conflicting app/sitemap.ts in the plan and in the health check, and keeps it",
    async () => {
      const mine = "export default function sitemap() { return []; }\n";
      const site = project({ "app/sitemap.ts": mine });
      const named =
        "app/sitemap.ts is yours and stops the plugin working: the plugin's /sitemap.xml isn't served while it is there";

      const plan = await add(site, ["--plan"]);
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      expect(plan.stdout).toContain(
        `  ! file         ${named}. It is kept, never deleted.`
      );

      const run = await add(site, ["--yes", "--json"]);
      expect(run.status, run.stderr).toBe(0);
      const document = JSON.parse(run.stdout) as {
        result: {
          applied: {
            health: { check: string; outcome: string; detail: string }[];
          };
        };
      };
      expect(document.result.applied.health).toContainEqual({
        check: "conflicting-files",
        outcome: "warned",
        detail: `${named}. It is kept, never deleted.`,
      });
      expect(read(site, "app/sitemap.ts")).toBe(mine);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(process.platform === "win32")(
    "puts the env files back and removes the added files when a later step fails",
    async () => {
      const site = project();
      chmodSync(join(site.cwd, "package.json"), 0o444);
      const before = everyFile(site.cwd);
      const run = await add(site, ["--yes"]);
      const said = run.stdout + run.stderr;
      expect(run.status, said).toBe(1);
      // The env and files steps ran before the step that failed.
      expect(run.stdout).toContain("✓ env");
      expect(run.stdout).toContain("✓ files");
      expect(run.stdout).toContain("Failed at build");
      expect(everyFile(site.cwd)).toEqual(before);
      expect(existsSync(join(site.cwd, "app"))).toBe(false);
      expect(existsSync(join(site.cwd, "nextly.plugins.json"))).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
