/**
 * Today's flags keep working for a few releases: each old form makes the
 * same plan as its new spelling and says the new spelling once. An old form
 * and a new one that disagree are refused, naming both.
 */
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PINNED, documentOf, run } from "./flags-harness";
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
  dir = await makeWorkdir("nextly-old-forms-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

async function dryRun(args: string[]) {
  const result = await run(
    ["my-app", "--yes", ...PINNED, ...args, "--dry-run", "--json"],
    { cwd: work }
  );
  expect(result.code, result.stderr).toBe(0);
  return { plan: documentOf(result).result?.plan, said: result.stderr };
}

/** How often `text` holds `part`. */
const count = (text: string, part: string) => text.split(part).length - 1;

const OLD_FORMS: { old: string[]; now: string[]; notice: string }[] = [
  {
    old: ["-t", "blank"],
    now: ["--start", "blank"],
    notice: "--template blank is now --start blank",
  },
  {
    old: ["--template", "plugin"],
    now: ["--start", "plugin"],
    notice: "--template plugin is now --start plugin",
  },
  {
    old: ["-d", "postgresql"],
    now: ["--db", "postgres"],
    notice: "--database postgresql is now --db postgres",
  },
  {
    old: ["--database", "mysql"],
    now: ["--db", "mysql"],
    notice: "--database mysql is now --db mysql",
  },
  {
    old: ["--no-skills"],
    now: ["--agents", "none"],
    notice: "--no-skills is now --agents none",
  },
];

describe("an old flag", () => {
  for (const { old, now, notice } of OLD_FORMS) {
    it(`${old.join(" ")} makes the plan ${now.join(" ")} makes, and says so once`, async () => {
      const before = await dryRun(old);
      const after = await dryRun(now);
      expect(before.plan).toEqual(after.plan);
      expect(count(before.said, notice)).toBe(1);
      // The new spelling says nothing about the old one.
      expect(after.said).not.toContain("is now");
    });
  }

  it("given twice still says the new spelling once", async () => {
    const { said } = await dryRun(["-t", "blank", "--template", "blank"]);
    expect(count(said, "--template blank is now --start blank")).toBe(1);
  });

  it("-d postgres, the new value under the old flag, is the same plan", async () => {
    expect((await dryRun(["-d", "postgres"])).plan).toEqual(
      (await dryRun(["--db", "postgres"])).plan
    );
  });

  it("beside its new form, agreeing, makes that plan", async () => {
    expect((await dryRun(["-t", "plugin", "--start", "plugin"])).plan).toEqual(
      (await dryRun(["--start", "plugin"])).plan
    );
  });

  for (const pair of [
    ["-t", "plugin", "--start", "blank"],
    ["-d", "mysql", "--db", "sqlite"],
    ["--no-skills", "--agents", "cursor"],
  ]) {
    it(`and a new one that disagree are refused, naming both: ${pair.join(" ")}`, async () => {
      const result = await run(["my-app", "--yes", ...pair], { cwd: work });
      expect(result.code).toBe(1);
      expect(await readdir(work)).toEqual([]);
      const [oldFlag] = pair;
      const newFlag = pair.find(arg => arg.startsWith("--") && arg !== oldFlag);
      const named = {
        "-t": "--template",
        "-d": "--database",
        "--no-skills": "--no-skills",
      }[oldFlag];
      expect(result.stderr).toContain(named);
      expect(result.stderr).toContain(newFlag);
    });
  }
});
