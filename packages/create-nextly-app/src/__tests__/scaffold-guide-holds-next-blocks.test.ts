/**
 * A new project's first `next dev` leaves its agent guide as the scaffold
 * wrote it.
 *
 * `next dev` keeps managed blocks of its own in the project's AGENTS.md: at
 * every start it writes them wherever the file lacks their current text
 * (`agentRules` and `experimental.agentUpgrade`, both on by default). A guide
 * without them would show a changed file the first time the developer starts
 * the app, before they have changed anything. So both templates carry the
 * blocks, copied from the installed Next.js's output, and this holds them to
 * it through the functions `next dev` itself calls: a Next.js release that
 * rewords a block fails here, and the templates are copied again.
 *
 * A plugin runs `next dev dev`, so Next.js writes its blocks into `dev/`, the
 * throwaway playground, rather than beside the plugin's guide. That file is
 * kept out of history by the plugin's .gitignore; the guide at the root holds
 * the same blocks for an agent working on the plugin.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { DatabaseConfig } from "../types";
import { copyTemplate } from "../utils/template";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const templatesRoot = path.join(repo, "templates");

const sqlite: DatabaseConfig = {
  type: "sqlite",
  adapter: "@nextlyhq/adapter-sqlite",
  databaseDriver: "better-sqlite3",
  connectionUrl: "file:./data/nextly.db",
  envExample: "file:./data/nextly.db",
};

/** What one of `next dev`'s syncs did: null when the file was already current. */
type AgentFileSync = (
  dir: string,
  enabled: boolean
) => Promise<{ agentsMd: string } | null>;

/**
 * The two syncs `next dev` runs on the project's directory at every start
 * (`next/dist/server/lib/start-server.js`), from the Next.js the playground
 * installs. A repository without it fails here rather than passing without a
 * comparison.
 */
function nextDevAgentSyncs(): { rules: AgentFileSync; upgrade: AgentFileSync } {
  const fromPlayground = createRequire(
    path.join(repo, "apps", "playground", "package.json")
  );
  const appInfo = fromPlayground("next/dist/server/lib/app-info-log") as {
    syncAgentRulesForDev: AgentFileSync;
    syncAgentUpgradeForDev: AgentFileSync;
  };
  return {
    rules: appInfo.syncAgentRulesForDev,
    upgrade: appInfo.syncAgentUpgradeForDev,
  };
}

/** Runs both syncs on `dir` as `next dev` does, defaults on, and returns what each did. */
async function startNextDev(dir: string): Promise<unknown[]> {
  const { rules, upgrade } = nextDevAgentSyncs();
  return [await rules(dir, true), await upgrade(dir, true)];
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  );

describe("a new project's guide already holds the blocks next dev writes", () => {
  let workdir: string;

  beforeAll(() => {
    // Offline: version resolution falls back to `latest`. This asserts files, not versions.
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline test")));
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });
  afterEach(async () => {
    if (workdir) await rm(workdir, { recursive: true, force: true });
  });

  async function scaffold(
    projectType: "blank" | "plugin",
    projectName: string
  ): Promise<string> {
    workdir = await mkdtemp(path.join(tmpdir(), "nextly-next-blocks-"));
    const target = path.join(workdir, "project");
    await copyTemplate({
      projectName,
      projectType,
      targetDir: target,
      database: sqlite,
      packageManager: "npm",
      templateSource: {
        basePath: path.join(templatesRoot, "base"),
        templatePath: path.join(templatesRoot, projectType),
      },
    });
    return target;
  }

  it("an app: next dev, run where the app is, changes nothing in AGENTS.md", async () => {
    const target = await scaffold("blank", "my-app");
    const guide = path.join(target, "AGENTS.md");
    const before = await readFile(guide, "utf8");

    expect(await startNextDev(target)).toEqual([null, null]);
    expect(await readFile(guide, "utf8")).toBe(before);
    // Nextly's own block is still the guide's: the blocks sit beside it.
    expect(before).toContain("<!-- nextly:managed:start -->");
  }, 30_000);

  it("a plugin: the root guide holds the blocks, and the one next dev writes into dev/ is ignored", async () => {
    const target = await scaffold("plugin", "@acme/nextly-plugin-test");
    const guide = path.join(target, "AGENTS.md");
    const before = await readFile(guide, "utf8");

    expect(await startNextDev(target)).toEqual([null, null]);
    expect(await readFile(guide, "utf8")).toBe(before);

    // What `next dev dev` does: the blocks land in a new dev/AGENTS.md.
    await startNextDev(path.join(target, "dev"));
    expect(await exists(path.join(target, "dev", "AGENTS.md"))).toBe(true);
    execFileSync("git", ["init", "-q"], { cwd: target });
    const status = execFileSync(
      "git",
      ["status", "--porcelain", "--untracked-files=all", "--", "dev"],
      { cwd: target, encoding: "utf8" }
    );
    // The control: git sees the rest of dev/, so an empty answer is not a
    // folder it could not read.
    expect(status).toContain("dev/next.config.ts");
    expect(status).not.toContain("dev/AGENTS.md");
  }, 30_000);
});
