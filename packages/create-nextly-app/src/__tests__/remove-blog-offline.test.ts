/**
 * Every start comes with the installer, so making a project needs the
 * network only for the package install. With the install skipped, a Blank
 * and a Plugin project are made with every request out of the process
 * watched: none is made, to GitHub or anywhere else. `--use-yalc`, which once
 * took the template from GitHub, takes the bundled one too.
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PINNED, run } from "./flags-harness";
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
  dir = await makeWorkdir("nextly-offline-");
  work = path.join(dir, "work");
  await mkdir(work);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** Spies on every way a request or a connection leaves the process. */
function watchNetwork() {
  return [
    vi.spyOn(globalThis, "fetch"),
    vi.spyOn(http, "request"),
    vi.spyOn(http, "get"),
    vi.spyOn(https, "request"),
    vi.spyOn(https, "get"),
    vi.spyOn(net, "connect"),
    vi.spyOn(net, "createConnection"),
  ];
}

describe("making a project without the package install", () => {
  for (const [start, made] of [
    ["blank", "nextly.config.ts"],
    ["plugin", "dev"],
  ] as const) {
    it(`makes a ${start} project from the bundled start, with no request`, async () => {
      const network = watchNetwork();
      const result = await run(
        [
          `my-${start}`,
          "--start",
          start,
          "--yes",
          "--skip-install",
          "--agents",
          "none",
          ...PINNED,
        ],
        { cwd: work }
      );

      expect(result.code, result.stderr).toBe(0);
      // The control: the project was made, so the run reached the copy.
      expect(await readdir(path.join(work, `my-${start}`))).toContain(made);
      for (const spy of network) expect(spy).not.toHaveBeenCalled();
    });
  }

  it("takes the bundled start with --use-yalc too", async () => {
    const network = watchNetwork();
    const result = await run(
      [
        "my-yalc",
        "--start",
        "blank",
        "--yes",
        "--skip-install",
        "--use-yalc",
        "--agents",
        "none",
        ...PINNED,
      ],
      { cwd: work }
    );

    expect(result.code, result.stderr).toBe(0);
    expect(await readdir(path.join(work, "my-yalc"))).toContain(
      "nextly.config.ts"
    );
    for (const spy of network) expect(spy).not.toHaveBeenCalled();
  });
});
