/**
 * The steps after the install that write the project's types and its first
 * migration. A failure stops the run with the could-not-run code, keeps the
 * folder, makes no repository, and names the step, its cause and the
 * commands that finish the project; the command it names finishes the step
 * once the cause is fixed. `--skip-install` skips both and the first commit,
 * names the commands in order, and exits 0.
 *
 * With standard input closed and outside a repository. The failures run the
 * repository's built nextly CLI for real, through the fake package managers.
 */
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import {
  CONFIG_WITH_POSTS,
  HERMETIC,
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

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-step-fails-");
  work = path.join(dir, "work");
  await mkdir(work);
  await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  vi.stubEnv("DATABASE_URL", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const said = () => [...ui.out, ...printed].join("\n");

const TYPES = "pnpm exec nextly generate:types";
const MIGRATION = "pnpm exec nextly migrate:create initial";
const GIT = [
  "git init",
  "git add -A",
  'git commit -m "Initial commit from create-nextly-app"',
];

const FLAGS = [
  "my-app",
  "--yes",
  "--start",
  "blank",
  "--db",
  "sqlite",
  "--package-manager",
  "pnpm",
  "--no-skills",
];

/** Where each of `commands` is first named in `text`, all found and in order. */
function expectInOrder(text: string, commands: readonly string[]): void {
  const at = commands.map(command => text.indexOf(command));
  for (const [i, index] of at.entries()) {
    expect(index, `${commands[i]} in:\n${text}`).toBeGreaterThanOrEqual(0);
  }
  expect([...at].sort((a, b) => a - b)).toEqual(at);
}

/** The asserts every failed step shares: exit 1, the folder kept, no repository, the commands named. */
function expectStopped(code: number, project: string): void {
  expect(code, said()).toBe(1);
  expect(existsSync(path.join(project, "package.json"))).toBe(true);
  expect(existsSync(path.join(project, ".git"))).toBe(false);
  expectInOrder(said(), [TYPES, MIGRATION, ...GIT]);
}

describe.skipIf(!NEXTLY_BUILT && !process.env.CI)(
  "a step after the install fails",
  () => {
    beforeEach(() => {
      useRealNextly();
    });

    it("an invalid template configuration: exit 1, the folder kept, no repository, the step and the commands named; the named command finishes it once fixed", async () => {
      const templates = await copyTemplates(
        dir,
        CONFIG_WITH_POSTS.replace('type: "text"', 'type: "no-such-type"')
      );
      const code = await runCli([...FLAGS, "--local-template", templates], {
        cwd: work,
      });
      const project = path.join(work, "my-app");

      expectStopped(code, project);
      expect(said()).toContain("Generating the types failed");
      expect(said()).toContain("no-such-type");

      await writeFile(
        path.join(project, "nextly.config.ts"),
        CONFIG_WITH_POSTS
      );
      execSync(TYPES, { cwd: project, stdio: "pipe", env: envForProject() });
      expect(
        await readFile(
          path.join(project, "src/types/generated/nextly-types.ts"),
          "utf-8"
        )
      ).toContain("export interface Posts");
    }, 60_000);

    it("a types file that cannot be written: exit 1, the folder kept, no repository, the step and the commands named; the named command finishes it once fixed", async () => {
      const templates = await copyTemplates(dir, CONFIG_WITH_POSTS);
      // A folder where the types file goes: nothing can be written there.
      const typesFile = path.join(
        templates,
        "base/src/types/generated/nextly-types.ts"
      );
      await rm(typesFile);
      await mkdir(typesFile);
      await writeFile(path.join(typesFile, "keep"), "");

      const code = await runCli([...FLAGS, "--local-template", templates], {
        cwd: work,
      });
      const project = path.join(work, "my-app");

      expectStopped(code, project);
      expect(said()).toContain("Generating the types failed");
      expect(said()).toContain("EISDIR");

      await rm(path.join(project, "src/types/generated/nextly-types.ts"), {
        recursive: true,
      });
      execSync(TYPES, { cwd: project, stdio: "pipe", env: envForProject() });
      expect(
        await readFile(
          path.join(project, "src/types/generated/nextly-types.ts"),
          "utf-8"
        )
      ).toContain("export interface Posts");
    }, 60_000);
  }
);

describe("--skip-install", () => {
  it("--skip-install outside a repository: exit 0, no repository, commands in order", async () => {
    const code = await runCli(
      [...FLAGS, "--features", "seo", "--skip-install", ...HERMETIC],
      { cwd: work }
    );

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expectInOrder(said(), [
      "pnpm install",
      "pnpm exec nextly plugins add @nextlyhq/plugin-seo",
      TYPES,
      MIGRATION,
      ...GIT,
    ]);
  });

  it("with --no-git: no git command named", async () => {
    const code = await runCli(
      [...FLAGS, "--skip-install", "--no-git", ...HERMETIC],
      { cwd: work }
    );

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expectInOrder(said(), ["pnpm install", TYPES, MIGRATION]);
    expect(said()).not.toContain("git init");
  });

  it("inside a repository: history unchanged, no git command named", async () => {
    git(["init"], work);
    await writeFile(path.join(work, "README.md"), "outer\n");
    git(["add", "-A"], work);
    git(["commit", "-m", "outer"], work);
    const before = git(["rev-parse", "HEAD"], work);

    const code = await runCli([...FLAGS, "--skip-install", ...HERMETIC], {
      cwd: work,
    });

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expect(git(["rev-parse", "HEAD"], work)).toBe(before);
    expect(git(["rev-list", "--count", "HEAD"], work)).toBe("1");
    expectInOrder(said(), ["pnpm install", TYPES, MIGRATION]);
    expect(said()).not.toContain("git init");
  });
});
