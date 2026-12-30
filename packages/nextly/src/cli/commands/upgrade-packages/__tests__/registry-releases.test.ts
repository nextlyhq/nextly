/**
 * What an upgrade says of a registry it asks itself, where the package
 * manager gave no answer it could read: never the name and password the
 * registry's address may hold.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { releasePeersOf, releasesOf } from "../registry-releases";

vi.mock("../package-manager", async () => ({
  ...(await vi.importActual<typeof import("../package-manager")>(
    "../package-manager"
  )),
  runManager: async () => ({ status: 1, stdout: "", output: "" }),
}));

// Made up for the test: nothing real is ever written here.
const WORD = "fixture-word";
const fetch = vi.fn(async () => {
  throw new Error("fetch was called");
});
let project: string;

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  project = mkdtempSync(join(tmpdir(), "nextly-releases-"));
  writeFileSync(
    join(project, ".npmrc"),
    `registry=https://sam:${WORD}@npm.acme.example/\n`
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetch.mockClear();
  rmSync(project, { recursive: true, force: true });
});

it.each([
  ["the releases", () => releasesOf("npm", project, "nextly")],
  [
    "a release's peers",
    () => releasePeersOf("npm", project, "nextly", "1.0.0"),
  ],
])(
  "names the registry without the name and password in its address, asking for %s",
  async (_what, ask) => {
    const answer = await ask();
    expect(answer).toMatchObject({
      kind: "unreadable",
      why: expect.stringMatching(
        /^https:\/\/npm\.acme\.example\/ could not be reached: its address holds a name or password/
      ) as string,
    });
    expect(JSON.stringify(answer)).not.toContain(WORD);
    expect(fetch).not.toHaveBeenCalled();
  }
);
