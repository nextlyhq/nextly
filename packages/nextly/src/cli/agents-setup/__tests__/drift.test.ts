/**
 * The line that says the coding tools' Nextly server is set to another version than the project
 * has, as `nextly build` and `nextly info` read it from Nextly's record.
 *
 * - a pinned version other than the one installed is said once, with the refresh that fixes it;
 * - a match says nothing; no record, a record with no server pinned, and a record that can't be
 *   read say nothing.
 *
 * What separates a correct check from a plausible broken one: one that warns on every run whatever
 * the record says, one that stays silent on a real drift, and one that fails on a corrupt record.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { warnOfCodingToolsDrift } from "../drift";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-agents-drift-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Nextly's record in the project, with its servers pinned as `pinned`. */
function recordWithPins(pinned: Record<string, string>): void {
  writeFileSync(
    join(project, ".nextly-agents.json"),
    JSON.stringify({
      version: 1,
      pinned,
      files: { ".mcp.json": { mcpServers: ["nextly"] } },
    })
  );
}

/** The warnings the check gives with `installed` in the project. */
function warnings(installed: string): string[] {
  const said: string[] = [];
  warnOfCodingToolsDrift(project, installed, line => said.push(line));
  return said;
}

describe("the coding tools' server version beside the project's", () => {
  it("says a server set to another version, once, with the refresh that fixes it", () => {
    recordWithPins({
      ".cursor/mcp.json": "0.0.2-alpha.105",
      ".mcp.json": "0.0.2-alpha.104",
    });
    expect(warnings("0.0.2-alpha.105")).toEqual([
      "Your coding tools' Nextly server is set to 0.0.2-alpha.104, but this project has 0.0.2-alpha.105. Run `npx --no nextly agents setup --refresh`.",
    ]);
  });

  it("says nothing where every server starts the project's version", () => {
    recordWithPins({ ".mcp.json": "0.0.2-alpha.105" });
    expect(warnings("0.0.2-alpha.105")).toEqual([]);
  });

  it("says nothing with no record, no server pinned, or a record it can't read", () => {
    expect(warnings("0.0.2-alpha.105")).toEqual([]);
    recordWithPins({});
    expect(warnings("0.0.2-alpha.105")).toEqual([]);
    writeFileSync(join(project, ".nextly-agents.json"), "{ not json");
    expect(warnings("0.0.2-alpha.105")).toEqual([]);
  });
});
