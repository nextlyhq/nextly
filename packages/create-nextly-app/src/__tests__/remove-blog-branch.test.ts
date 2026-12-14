/**
 * No start is downloaded any more: every one comes with the installer. So
 * `--branch`, which chose the git branch a start was downloaded from, still
 * parses for a few releases, changes nothing, and says why.
 */
import http from "node:http";
import https from "node:https";
import { mkdir, readFile } from "node:fs/promises";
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
  dir = await makeWorkdir("nextly-branch-");
  work = path.join(dir, "work");
  await mkdir(work);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const WHY = "--branch changes nothing now: no start is downloaded any more";

async function dryRun(args: string[]) {
  const result = await run(
    ["my-site", "--yes", ...PINNED, ...args, "--dry-run", "--json"],
    { cwd: work }
  );
  expect(result.code, result.stderr).toBe(0);
  return { plan: documentOf(result).result?.plan, said: result.stderr };
}

describe("--branch", () => {
  for (const flag of ["--branch", "-b"]) {
    it(`${flag} main leaves the plan as it is without it, and says why`, async () => {
      const without = await dryRun([]);
      const withFlag = await dryRun([flag, "main"]);

      expect(withFlag.plan).toEqual(without.plan);
      expect(withFlag.said).toContain(WHY);
      expect(without.said).not.toContain(WHY);
    });
  }

  it("makes the same Blank project as without it, from the start the installer carries", async () => {
    const network = [
      vi.spyOn(globalThis, "fetch"),
      vi.spyOn(http, "request"),
      vi.spyOn(https, "request"),
    ];
    const made: Record<string, unknown>[] = [];
    for (const [name, extra] of [
      ["plain", []],
      ["branched", ["--branch", "main"]],
    ] as const) {
      const result = await run(
        [
          name,
          "--start",
          "blank",
          "--yes",
          "--skip-install",
          "--agents",
          "none",
          ...PINNED,
          ...extra,
        ],
        { cwd: work }
      );
      expect(result.code, result.stderr).toBe(0);
      if (name === "branched") expect(result.stderr).toContain(WHY);
      const manifest = JSON.parse(
        await readFile(path.join(work, name, "package.json"), "utf8")
      ) as Record<string, unknown>;
      made.push({ ...manifest, name: undefined });
    }

    // The same packages at the same versions: --branch no longer moves them
    // to the newest alpha either.
    expect(made[1]).toEqual(made[0]);
    // Nothing was fetched, from GitHub or anywhere else.
    for (const spy of network) expect(spy).not.toHaveBeenCalled();
  });
});
