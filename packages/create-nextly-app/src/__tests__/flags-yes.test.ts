/**
 * `--yes` takes the default for every answer not given, which for a new
 * folder is the Website start. Until the Website start can be built, a real
 * `--yes` run still makes a Blank project, and says so in one line.
 */
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { notYetCreated } from "../output/plan-text";
import { CODING_TOOLS, resolvePlan, type PlanAnswers } from "../plan";

import { PINNED, documentOf, run } from "./flags-harness";
import {
  HERMETIC,
  TEMPLATES,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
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
  dir = await makeWorkdir("nextly-yes-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

describe("--yes alone", () => {
  it("makes the Website plan", async () => {
    const result = await run(["my-app", "--yes", "--dry-run", "--json"], {
      cwd: work,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.plan).toMatchObject({
      start: "website",
      host: "unsure",
      db: "sqlite",
      features: ["page-builder", "seo", "forms"],
      languages: ["en"],
      images: "local",
    });
  });

  it("with no folder named takes the default folder", async () => {
    const result = await run(["--yes", "--dry-run", "--json"], { cwd: work });
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.path).toBe(
      path.join(work, "my-nextly-site")
    );
  });

  it("on a real run still makes a Blank project, saying Website comes later", async () => {
    await installFakeManagers(dir);
    const result = await run(
      ["my-app", "--yes", ...PINNED, "--skip-install", ...HERMETIC],
      { cwd: work }
    );
    expect(result.code, `${result.stderr}\n${result.shown}`).toBe(0);
    const said = `${result.shown}\n${result.stderr}`;
    expect(said).toContain("Website");
    expect(said).toContain("later release");
    expect(said.split("later release").length - 1).toBe(1);
    // A project was made, from the only start this release can build.
    const manifest = JSON.parse(
      await readFile(path.join(work, "my-app", "package.json"), "utf8")
    ) as { name: string };
    expect(manifest.name).toBe("my-app");
  });

  it("with --start blank says nothing about the Website start", async () => {
    await installFakeManagers(dir);
    const result = await run(
      [
        "my-app",
        "--yes",
        "--start",
        "blank",
        ...PINNED,
        "--skip-install",
        ...HERMETIC,
      ],
      { cwd: work }
    );
    expect(result.code).toBe(0);
    expect(`${result.shown}\n${result.stderr}`).not.toContain("later release");
  });

  it("with --git says the repository is not made yet; left out, says nothing", async () => {
    await installFakeManagers(dir);
    const flags = ["--start", "blank", "--package-manager", "pnpm"];
    const withGit = await run(
      ["my-app", "--yes", ...flags, "--git", "--skip-install", ...HERMETIC],
      { cwd: work }
    );
    expect(withGit.code).toBe(0);
    expect(withGit.stderr).toContain("a git repository");
    const without = await run(
      ["other-app", "--yes", ...flags, "--skip-install", ...HERMETIC],
      { cwd: work }
    );
    expect(without.code).toBe(0);
    expect(without.stderr).not.toContain("git repository");
  });

  it("with --agents naming some tools says the skills go to every tool's folder", async () => {
    await installFakeManagers(dir);
    const flags = ["--start", "blank", ...PINNED, "--skip-install"];
    const local = ["--local-template", TEMPLATES];
    const some = await run(
      ["my-app", "--yes", ...flags, "--agents", "codex", ...local],
      { cwd: work }
    );
    expect(some.code, some.stderr).toBe(0);
    expect(some.stderr).toContain("skills for every coding tool");
    const all = await run(["other-app", "--yes", ...flags, ...local], {
      cwd: work,
    });
    expect(all.code, all.stderr).toBe(0);
    expect(all.stderr).not.toContain("skills for every coding tool");
  });
});

describe("what a real run makes differently from a Plugin's plan", () => {
  const env = {
    detectedCodingTools: CODING_TOOLS,
    detectedPackageManager: "pnpm",
    gitAvailable: true,
    insideGitRepository: false,
  } as const;
  const gaps = (given: PlanAnswers) =>
    notYetCreated(resolvePlan(given, env), given);

  it("says coding tools chosen for a Plugin get no skills from this release", () => {
    const said = gaps({ start: "plugin", agents: ["cursor"] });
    expect(said.map(gap => gap.code)).toContain("plugin-skills-later");
    expect(
      said.find(gap => gap.code === "plugin-skills-later")?.message
    ).toContain("cursor");
  });

  it("says nothing of skills for a Plugin given no coding tools, or given none", () => {
    for (const given of [
      { start: "plugin" },
      { start: "plugin", agents: [] },
    ] as PlanAnswers[]) {
      expect(gaps(given).map(gap => gap.code)).not.toContain(
        "plugin-skills-later"
      );
    }
  });
});
