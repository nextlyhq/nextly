/**
 * A finished scaffold has run the project's own `nextly generate:types` and
 * `nextly migrate:create`, through the package manager that installed it,
 * before its first commit: the types file holds the template's types, the
 * first migration exists where the template declares entities in code,
 * `migrate:check` passes, and both are in the first commit.
 *
 * The package managers are the harness's fakes; the nextly commands they are
 * asked to run are the repository's built CLI, for real.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import {
  CONFIG_WITH_POSTS,
  type FakeRun,
  type Manager,
  NEXTLY_BUILT,
  USER_AGENTS,
  captureConsole,
  copyTemplates,
  envForProject,
  git,
  installFakeManagers,
  makeWorkdir,
  printed,
  removeWorkdir,
  runCli,
  useRealNextly,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

let dir: string;
let work: string;
let fakes: FakeRun;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-first-files-");
  work = path.join(dir, "work");
  await mkdir(work);
  fakes = await installFakeManagers(dir);
  useRealNextly();
  vi.stubEnv("DATABASE_URL", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const said = () => [...ui.out, ...printed].join("\n");

const TYPES_FILE = "src/types/generated/nextly-types.ts";
const MIGRATIONS = "src/db/migrations";

/** How each manager runs a binary of the project's, as the fakes log it. */
const RUNNERS: Record<Manager, string[]> = {
  npm: ["npx", "--no"],
  pnpm: ["pnpm", "exec"],
  yarn: ["yarn"],
  bun: ["bun", "run"],
};

/** Scaffolds a Blank project with `manager` from `templates`; its folder. */
async function scaffold(manager: Manager, templates: string): Promise<string> {
  vi.stubEnv("npm_config_user_agent", USER_AGENTS[manager]);
  const code = await runCli(
    [
      "my-app",
      "--yes",
      "--start",
      "blank",
      "--db",
      "sqlite",
      "--package-manager",
      manager,
      "--no-skills",
      "--local-template",
      templates,
    ],
    { cwd: work }
  );
  expect(code, said()).toBe(0);
  return path.join(work, "my-app");
}

/** `nextly migrate:check` in `project`, with the repository's built CLI: its exit code. */
function migrateCheck(project: string): number {
  try {
    execFileSync(
      process.execPath,
      [process.env.FAKE_NEXTLY_BIN ?? "", "migrate:check"],
      { cwd: project, stdio: "pipe", env: envForProject() }
    );
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 1;
  }
}

/** The project's nextly commands, in the order the run made them. */
async function nextlyCommands(): Promise<string[]> {
  return (await fakes.calls())
    .filter(call => call.args.includes("nextly"))
    .map(call => [call.manager, ...call.args].join(" "));
}

describe.skipIf(!NEXTLY_BUILT && !process.env.CI)(
  "a new project's types and first migration",
  () => {
    it.each(["npm", "pnpm", "yarn", "bun"] as const)(
      "a template that declares a collection, with %s: the types file has its types, the first migration exists, migrate:check exits 0, and both are in the first commit",
      async manager => {
        const project = await scaffold(
          manager,
          await copyTemplates(dir, CONFIG_WITH_POSTS)
        );

        const runner = RUNNERS[manager].join(" ");
        expect(await nextlyCommands()).toEqual([
          `${runner} nextly generate:types`,
          `${runner} nextly migrate:create initial`,
        ]);
        const types = await readFile(path.join(project, TYPES_FILE), "utf-8");
        expect(types).toContain("export interface Posts");
        // A schema with a collection has types to show: no word of minimal ones.
        expect(said()).not.toContain("minimal for now");
        const migrations = (
          await readdir(path.join(project, MIGRATIONS))
        ).filter(file => file.endsWith(".sql"));
        expect(migrations.length).toBeGreaterThan(0);
        expect(migrations.some(file => file.includes("_initial"))).toBe(true);
        expect(migrateCheck(project)).toBe(0);

        // Both in the one commit, as written.
        expect(git(["rev-list", "--count", "HEAD"], project)).toBe("1");
        const committed = git(["ls-files"], project).split("\n");
        expect(committed).toContain(TYPES_FILE);
        for (const file of migrations) {
          expect(committed).toContain(`${MIGRATIONS}/${file}`);
        }
        expect(git(["show", `HEAD:${TYPES_FILE}`], project)).toBe(types.trim());
        expect(
          git(["status", "--porcelain", "--untracked-files=all"], project)
        ).toBe("");
      },
      60_000
    );

    it("the Blank template as shipped, which declares nothing in code: both steps run, no migration is written, migrate:check exits 0, and the commit is made after them", async () => {
      const project = await scaffold("pnpm", await copyTemplates(dir));

      expect(await nextlyCommands()).toEqual([
        "pnpm exec nextly generate:types",
        "pnpm exec nextly migrate:create initial",
      ]);
      // Its schema is empty, so the closing message says why the types are
      // minimal and how they fill in.
      expect(said()).toContain("Your generated types are minimal for now");
      expect(said()).toContain("pnpm exec nextly generate:types");
      expect(migrateCheck(project)).toBe(0);
      expect(git(["rev-list", "--count", "HEAD"], project)).toBe("1");
      expect(
        git(["status", "--porcelain", "--untracked-files=all"], project)
      ).toBe("");
    }, 60_000);
  }
);
