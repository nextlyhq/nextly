/**
 * Carrying out a setup's plan on disk: how each file is put in place, and what Nextly's record
 * says when a write doesn't go as planned.
 *
 * - an existing file is replaced with its permission bits kept: a file kept private stays private,
 *   and what it held is never in a file others may read, not even while it is being written;
 * - a write that fails part way, as on a full disk, leaves the file as it was and nothing beside it;
 * - a file made where the plan found none, between the plan and the write, is left alone and the
 *   run says so, rather than failing;
 * - where the system refuses a write part way, the record still names the files written before it,
 *   so the run again, once the cause is fixed, records them all, and a later refresh brings them
 *   up to date rather than skipping them as not Nextly's.
 *
 * What separates a correct writer from a plausible broken one: a replacement that takes the
 * process's default mode, at the end or until the end, a clean-up that starts after the write, a file made meanwhile that ends the run as a failure (or is overwritten),
 * and a refusal that leaves the files already written off the record, which a run again then finds
 * unchanged and never records.
 */
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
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
  /** Whether the disk fills up half way through what Nextly writes to a file it opened. */
  fillsUp: false,
  /** The permission bits of each file Nextly wrote to while it held the text. */
  bitsWhileWritten: [] as number[],
}));

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const refuseUnder = (path: unknown) => {
    if (
      disk.refusedUnder !== undefined &&
      String(path).includes(disk.refusedUnder)
    ) {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    }
  };
  return {
    ...fs,
    linkSync: (existing: string, target: string) => {
      if (disk.madeBeforeLink === target) {
        fs.writeFileSync(target, "the person's file\n");
      }
      fs.linkSync(existing, target);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      refuseUnder(args[0]);
      return fs.openSync(...args);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [file, text] = args;
      if (typeof file !== "number") refuseUnder(file);
      // The file Nextly writes beside the one it replaces, by its name or as it opened it; the
      // test's own writes go to a file by its own name.
      const beside =
        typeof file === "number" || String(file).endsWith(".nextly-tmp");
      if (!beside) return fs.writeFileSync(...args);
      const whole = String(text);
      fs.writeFileSync(
        file,
        disk.fillsUp ? whole.slice(0, whole.length / 2) : whole,
        args[2]
      );
      const { mode } =
        typeof file === "number" ? fs.fstatSync(file) : fs.statSync(file);
      disk.bitsWhileWritten.push(mode & 0o777);
      if (disk.fillsUp) {
        throw Object.assign(new Error("no space left on device"), {
          code: "ENOSPC",
        });
      }
    },
  };
});

const VERSION = "0.0.2-alpha.105";
let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-agents-apply-"));
  disk.madeBeforeLink = undefined;
  disk.refusedUnder = undefined;
  disk.fillsUp = false;
  disk.bitsWhileWritten = [];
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

/** A tool's file holding a server's token. */
const WITH_A_TOKEN = JSON.stringify({
  mcpServers: { github: { env: { TOKEN: "secret" } } },
});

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

/** Windows keeps no permission bits: every file reads 0666 there, whatever is set. */
const KEEPS_BITS = process.platform !== "win32";

describe("carrying out a setup's plan", () => {
  it.each([
    ["private", 0o600],
    ["shared", 0o644],
  ])(
    "keeps a %s file's text when it replaces it and, but on Windows, which has none, its permission bits, writing where only its owner reads",
    async (_kind, bits) => {
      const file = join(project, ".mcp.json");
      writeFileSync(file, WITH_A_TOKEN);
      chmodSync(file, bits);
      const applied = await applySetup(
        plan({ rules: false }),
        project,
        NO_INSTALL
      );
      expect(applied.written).toContain(".mcp.json");
      if (KEEPS_BITS) expect(statSync(file).mode & 0o777).toBe(bits);
      expect(readFileSync(file, "utf8")).toContain("nextly@0.0.2-alpha.105");
      // The replaced file's text, first of the run's writes.
      expect(disk.bitsWhileWritten.length).toBeGreaterThan(0);
      if (KEEPS_BITS) expect(disk.bitsWhileWritten[0]).toBe(0o600);
    }
  );

  it("leaves the file as it was and nothing beside it when the disk fills up part way, the part written read by its owner alone but on Windows", async () => {
    const file = join(project, ".mcp.json");
    writeFileSync(file, WITH_A_TOKEN);
    chmodSync(file, 0o600);
    disk.fillsUp = true;
    await expect(
      applySetup(plan({ rules: false }), project, NO_INSTALL)
    ).rejects.toMatchObject({ code: "AGENTS_FILE_NOT_WRITTEN" });
    expect(disk.bitsWhileWritten).toHaveLength(1);
    if (KEEPS_BITS) expect(disk.bitsWhileWritten).toEqual([0o600]);
    expect(readdirSync(project)).toEqual([".mcp.json"]);
    expect(readFileSync(file, "utf8")).toBe(WITH_A_TOKEN);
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
