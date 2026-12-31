/**
 * The schema approach question is retired: code and the Schema Builder mix
 * freely. `--approach` still parses, changes nothing, and says why.
 */
import { mkdir } from "node:fs/promises";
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
  dir = await makeWorkdir("nextly-approach-");
  work = path.join(dir, "work");
  await mkdir(work);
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

const WHY = "the schema approach question was retired";

describe("--approach", () => {
  for (const approach of ["code-first", "visual"]) {
    for (const short of [false, true]) {
      const flag = short ? "-a" : "--approach";
      it(`${flag} ${approach} leaves the plan as it is without it, and says why`, async () => {
        const without = await dryRun([]);
        const withFlag = await dryRun([flag, approach]);
        expect(withFlag.plan).toEqual(without.plan);
        expect(withFlag.said).toContain(WHY);
        expect(withFlag.said).toContain("Schema Builder");
        expect(without.said).not.toContain(WHY);
      });
    }
  }
});
