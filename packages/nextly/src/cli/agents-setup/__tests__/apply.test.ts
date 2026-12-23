/**
 * Carrying out a setup's plan on disk: how each file is put in place, and what Nextly's record
 * says when a write doesn't go as planned.
 *
 * - an existing file is replaced with its permission bits kept: a file kept private stays private;
 * - a file made where the plan found none, between the plan and the write, is left alone and the
 *   run says so, rather than failing;
 * - where the system refuses a write part way, the record still names the files written before it,
 *   so the run again, once the cause is fixed, records them all, and a later refresh brings them
 *   up to date rather than skipping them as not Nextly's.
 *
 * What separates a correct writer from a plausible broken one: a replacement that takes the
 * process's default mode, a file made meanwhile that ends the run as a failure (or is overwritten),
 * and a refusal that leaves the files already written off the record, which a run again then finds
 * unchanged and never records.
 */
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applySetup } from "../apply";
import { planChangesAnything, planSetup, type PlanInput } from "../plan";

/** What the stand-in file system does differently: nothing, unless a test says. */
const disk = vi.hoisted(() => ({
  /** A file a person makes at the link's target just before Nextly links its new file there. */
  madeBeforeLink: undefined as string | undefined,
  /** A part of a path whose writes the system refuses, as a folder without write access does. */
  refusedUnder: undefined as string | undefined,
}));

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync: (existing: string, target: string) => {
      if (disk.madeBeforeLink === target) {
        fs.writeFileSync(target, "the person's file\n");
      }
      fs.linkSync(existing, target);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [path] = args;
      if (
        disk.refusedUnder !== undefined &&
        typeof path === "string" &&
        path.includes(disk.refusedUnder)
      ) {
        throw Object.assign(new Error("permission denied"), {
          code: "EACCES",
        });
      }
      fs.writeFileSync(...args);
    },
  };
});

const VERSION = "0.0.2-alpha.105";
let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-agents-apply-"));
  disk.madeBeforeLink = undefined;
  disk.refusedUnder = undefined;
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Claude Code's plan in the project, its rules from one read, at `version`. */
function plan(overrides: Partial<PlanInput> = {}) {
  return planSetup({
    projectRoot: project,
    version: VERSION,
    manager: "npm",
    tools: [{ id: "claude-code", by: "named with --tools" }],
    noRules: [],
    rules: true,
    refresh: false,
    sets: { reads: ["jobs list"], siteChanges: [], riskyTools: [] },
    ...overrides,
  });
}

const NO_INSTALL = { install: async () => ({ code: 0 }) };

/** Nextly's record in the project. */
function record(): {
  pinned: Record<string, string>;
  files: Record<string, unknown>;
} {
  return JSON.parse(
    readFileSync(join(project, ".nextly-agents.json"), "utf8")
  ) as { pinned: Record<string, string>; files: Record<string, unknown> };
}

describe("carrying out a setup's plan", () => {
  it("keeps an existing file's permission bits when it replaces it", async () => {
    const file = join(project, ".mcp.json");
    writeFileSync(
      file,
      JSON.stringify({ mcpServers: { github: { env: { TOKEN: "secret" } } } })
    );
    chmodSync(file, 0o600);
    const applied = await applySetup(
      plan({ rules: false }),
      project,
      NO_INSTALL
    );
    expect(applied.written).toContain(".mcp.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain("nextly@0.0.2-alpha.105");
  });

  it("records a server already exactly as Nextly writes it, as a change to make", async () => {
    // As the person typed it, or a run whose record write was refused left it.
    writeFileSync(
      join(project, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          nextly: {
            type: "stdio",
            command: "npx",
            args: ["--no", `nextly@${VERSION}`, "mcp"],
          },
        },
      })
    );
    const planned = plan({ rules: false });
    expect(planned.tools[0]?.files[0]?.edit.kind).toBe("unchanged");
    expect(planChangesAnything(planned)).toBe(true);
    const applied = await applySetup(planned, project, NO_INSTALL);
    expect(applied.written).toEqual([".nextly-agents.json"]);
    expect(record().pinned).toEqual({ ".mcp.json": VERSION });
  });

  it("leaves alone a file made where the plan found none, saying so, and goes on", async () => {
    const file = join(project, ".mcp.json");
    disk.madeBeforeLink = file;
    const applied = await applySetup(
      plan({ rules: false }),
      project,
      NO_INSTALL
    );
    expect(applied.written).not.toContain(".mcp.json");
    expect(applied.leftAlone).toEqual([
      {
        file: ".mcp.json",
        why: "a file was made there since the plan read it; run the command again to see the new plan",
      },
    ]);
    expect(readFileSync(file, "utf8")).toBe("the person's file\n");
  });

  it("keeps on its record the files written before a refused write, so a run again and a refresh find them", async () => {
    disk.refusedUnder = `${join(project, ".claude")}`;
    await expect(applySetup(plan(), project, NO_INSTALL)).rejects.toMatchObject(
      { code: "AGENTS_FILE_NOT_WRITTEN" }
    );
    // The MCP file was written before the refusal, and is on the record with its pin.
    expect(record().files).toEqual({ ".mcp.json": { mcpServers: ["nextly"] } });
    expect(record().pinned).toEqual({ ".mcp.json": VERSION });

    // The cause fixed, the run again writes the rest and records both.
    disk.refusedUnder = undefined;
    await applySetup(plan(), project, NO_INSTALL);
    expect(Object.keys(record().files).sort()).toEqual([
      ".claude/settings.json",
      ".mcp.json",
    ]);

    // A refresh to a newer release brings the MCP entry up to date, not left as not Nextly's.
    const refresh = plan({ refresh: true, version: "0.0.2-alpha.106" });
    expect(refresh.skipped).toEqual([]);
    const mcp = refresh.tools[0]?.files.find(each => each.file === ".mcp.json");
    expect(mcp?.edit.kind).toBe("write");
    await applySetup(refresh, project, NO_INSTALL);
    expect(record().pinned).toEqual({ ".mcp.json": "0.0.2-alpha.106" });
  });
});
