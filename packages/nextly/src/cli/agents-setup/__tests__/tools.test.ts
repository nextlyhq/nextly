/**
 * Which coding tools a project uses: by the files each keeps in the project, or by being the tool
 * running the command, each with what showed it; the ones Nextly writes nothing for found too.
 *
 * What separates a correct finder from a plausible broken one: a tool counted without any sign of
 * it, a running tool not counted until its folder exists, and a tool Nextly can't set up offered
 * as one it can.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findTools } from "../tools";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-agents-tools-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe("the coding tools in use", () => {
  it("finds none in a project with no sign of any", () => {
    expect(findTools(project, null)).toEqual({ setup: [], noRules: [] });
  });

  it("finds each tool by its files, in a fixed order", () => {
    mkdirSync(join(project, ".codex"));
    writeFileSync(join(project, "CLAUDE.md"), "# notes\n");
    mkdirSync(join(project, ".gemini"));
    const found = findTools(project, null);
    expect(found.setup).toEqual([
      { id: "claude-code", by: "found CLAUDE.md" },
      { id: "codex", by: "found .codex" },
    ]);
    expect(found.noRules.map(tool => tool.id)).toEqual(["gemini-cli"]);
  });

  it("finds the coding tool running the command, before it keeps any file here", () => {
    expect(findTools(project, "cursor").setup).toEqual([
      { id: "cursor", by: "it is running this command" },
    ]);
    expect(
      findTools(project, "antigravity").noRules.map(tool => tool.id)
    ).toEqual(["antigravity"]);
  });
});
