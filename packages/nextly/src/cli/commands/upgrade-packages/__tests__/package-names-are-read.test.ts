/**
 * `nextly upgrade` asks the package manager about each Nextly package the
 * project's package.json names. A name npm would not take as a package's is
 * refused by name first, a dry run's too: nothing is asked or changed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const started = vi.hoisted(() => [] as string[][]);
vi.mock("../../../utils/start-package-manager", () => ({
  startPackageManager: (command: string, args: string[]) => {
    started.push([command, ...args]);
    throw new Error("no package manager is started here");
  },
}));

import { upgradePackages } from "../upgrade-packages";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-upgrade-names-"));
  started.length = 0;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

it.each([true, false])(
  "refuses a Nextly package whose name is none, naming it (dry run: %s)",
  async dryRun => {
    const manifest = JSON.stringify({
      dependencies: { nextly: "1.0.0", "@nextlyhq/x & y": "1.0.0" },
    });
    writeFileSync(join(dir, "package.json"), manifest);
    const refusals: string[] = [];

    const ended = await upgradePackages({
      projectDir: dir,
      version: undefined,
      dryRun,
      log: () => {},
      report: made => refusals.push(...(made.refusals ?? [])),
    }).catch((error: { what: string }) => refusals.push(error.what));

    expect(ended === undefined || ended === 1).toBe(true);
    expect(refusals.join()).toContain("`@nextlyhq/x & y`");
    expect(started).toEqual([]);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(manifest);
  }
);
