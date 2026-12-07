/**
 * One plan from every way in, through the real program: the answers the
 * questions hand over, the same project given as flags, and the same project
 * read from a preset file all make an equal plan.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolvePlan, type PlanAnswers } from "../plan";

import { documentOf, dryRunPlan, run } from "./flags-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-plan-equality-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

// Every answer, as the questions hand them over, the ones left at their
// pre-selection included.
const FROM_PROMPTS: PlanAnswers = {
  start: "website",
  host: "vercel",
  db: "postgres",
  features: ["seo", "page-builder", "languages"],
  languages: ["en", "ar"],
  images: "vercel-blob",
  agents: ["codex"],
  agentRules: "no",
  packageManager: "pnpm",
  git: true,
};

describe("one plan from every way in", () => {
  it("the questions, the flags and a preset file make the same plan", async () => {
    // The answers hold every answer, so no machine fact is read.
    const fromPrompts = resolvePlan(FROM_PROMPTS, {
      detectedCodingTools: [],
      detectedPackageManager: "npm",
      gitAvailable: false,
      insideGitRepository: true,
    });

    // Flags give only what differs from the defaults, and sets in any order.
    const fromFlags = await dryRunPlan(
      [
        "my-app",
        "--yes",
        "--host",
        "vercel",
        "--features",
        "languages,seo,page-builder",
        "--languages",
        "ar",
        "--agents",
        "codex",
        "--agent-rules",
        "no",
        "--package-manager",
        "pnpm",
        "--git",
      ],
      { cwd: work }
    );

    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({ version: 1, answers: FROM_PROMPTS })
    );
    const fromPreset = await dryRunPlan(
      ["my-app", "--preset", "./team.json", "--yes"],
      { cwd: work }
    );

    expect(fromFlags).toEqual(fromPrompts);
    expect(fromPreset).toEqual(fromPrompts);
  });

  it("--languages alone ticks the languages feature beside the start's own", async () => {
    expect(
      await dryRunPlan(["my-app", "--yes", "--languages", "fr"], { cwd: work })
    ).toMatchObject({
      features: ["page-builder", "seo", "forms", "languages"],
      languages: ["en", "fr"],
    });
  });

  it("--languages beside --features without languages is left out, saying so", async () => {
    const result = await run(
      [
        "my-app",
        "--yes",
        "--features",
        "seo",
        "--languages",
        "fr",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.plan).toMatchObject({
      features: ["seo"],
      languages: ["en"],
    });
    expect(result.stderr).toContain("--languages");
    expect(result.stderr).toContain("--features");
  });
});
