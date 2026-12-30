/**
 * The development start's line about the coding tools' Nextly server, read from Nextly's record.
 *
 * - a server set to another version than core's own is said once per process, worded as the CLI
 *   says it, and the check returns before its read is done: the start never waits on it;
 * - a match, no record, a production start and `next build` say nothing;
 * - a corrupt record says nothing, and the start goes on to finish.
 *
 * What separates a correct check from a plausible broken one: one that warns on every start (or
 * every boot of the same process), one that reads before returning, one that runs in production or
 * in a build, and one whose corrupt record stops or fails the start.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getCoreVersion } from "../../plugins/core-version";
import { warnOfCodingToolsDriftAtStart } from "../coding-tools-drift";
import { ensureFirstRunSetup } from "../first-run";

let project: string;

/** A logger that keeps its warnings. */
function logger() {
  const warnings: string[] = [];
  return {
    warnings,
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warn: (message: string) => {
      warnings.push(message);
    },
  };
}

/** Nextly's record in the project, its server pinned to `version`. */
function recordPinning(version: string): void {
  writeFileSync(
    join(project, ".nextly-agents.json"),
    JSON.stringify({
      version: 1,
      pinned: { ".mcp.json": version },
      files: { ".mcp.json": { mcpServers: ["nextly"] } },
    })
  );
}

/** Forgets that this process started the check, as a new process would. */
function newProcess(): void {
  Reflect.deleteProperty(
    globalThis,
    Symbol.for("nextly.codingToolsDriftCheckStarted")
  );
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-dev-drift-"));
  vi.spyOn(process, "cwd").mockReturnValue(project);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PHASE", "");
  newProcess();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  newProcess();
  rmSync(project, { recursive: true, force: true });
});

describe("the coding tools' server, at a development start", () => {
  it("says a server set to another version once per process, without the start waiting", async () => {
    recordPinning("0.0.0-older");
    const log = logger();
    const pending = warnOfCodingToolsDriftAtStart(log);
    // Returned before the read: nothing is said until it is done.
    expect(pending).toBeInstanceOf(Promise);
    expect(log.warnings).toEqual([]);
    await pending;
    expect(warnOfCodingToolsDriftAtStart(log)).toBeUndefined();
    expect(log.warnings).toEqual([
      `[nextly] Your coding tools' Nextly server is set to 0.0.0-older, but this project has ${getCoreVersion()}. Run \`npx --no nextly agents setup --refresh\`.`,
    ]);
  });

  it("says nothing where the server starts core's own version, or there is no record", async () => {
    recordPinning(getCoreVersion());
    const matched = logger();
    await warnOfCodingToolsDriftAtStart(matched);
    expect(matched.warnings).toEqual([]);

    newProcess();
    rmSync(join(project, ".nextly-agents.json"));
    const none = logger();
    await warnOfCodingToolsDriftAtStart(none);
    expect(none.warnings).toEqual([]);
  });

  it("says nothing at a production start or in next build", async () => {
    recordPinning("0.0.0-older");
    vi.stubEnv("NODE_ENV", "production");
    const production = logger();
    expect(warnOfCodingToolsDriftAtStart(production)).toBeUndefined();

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const building = logger();
    expect(warnOfCodingToolsDriftAtStart(building)).toBeUndefined();
    expect([...production.warnings, ...building.warnings]).toEqual([]);
  });

  it("says nothing for a corrupt record, and the start still finishes", async () => {
    writeFileSync(join(project, ".nextly-agents.json"), "{ not json");
    const log = logger();
    // A start whose database probe fails returns at once; the check rides along, never in its way.
    const started = await ensureFirstRunSetup({
      adapter: {
        dialect: "sqlite",
        getDrizzle: () => ({}),
        executeQuery: async () => undefined,
        tableExists: async () => {
          throw new Error("connection lost");
        },
      },
      logger: log,
      holdSchemaLock: work => work(),
      deps: {},
    });
    expect(started).toEqual({ ranSetup: false, reason: "probe_failed" });
    // The check the start began: nothing left to run, and nothing said about coding tools.
    newProcess();
    await warnOfCodingToolsDriftAtStart(log);
    expect(log.warnings.filter(line => line.includes("coding tools"))).toEqual(
      []
    );
  });
});
