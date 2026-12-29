/**
 * `nextly upgrade` and the coding tools Nextly set up, run through the real program as the
 * operation the list builds it from: once the packages move, the release just installed brings the
 * coding tools' entries up to date, and only then is the next step named, last; a run that moves
 * nothing refreshes nothing; a dry run plans the refresh as a step where a tool was set up, and runs
 * none; and `--json` carries how it ended as `codingTools`.
 *
 * The package work and the refresh are stubbed: each is tested in its own suite
 * (`upgrade-coding-tools.test.ts` for the refresh). What is under test is how the upgrade calls them
 * and what it says, in which order.
 *
 * What would separate a correct upgrade from a plausible broken one: a refresh on a project whose
 * packages did not move, or none after a move; the next step named before the refresh's lines; a
 * dry run that runs the refresh, or plans it where nothing would move or a real run would refuse;
 * a document without the refresh's outcome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CodingToolsRefreshDeps,
  CodingToolsRefreshInput,
} from "../../../../cli/commands/upgrade-coding-tools";
import type {
  UpgradePackagesArgs,
  UpgradeResult,
} from "../../../../cli/commands/upgrade-packages/upgrade-packages";
import { runProgram } from "../../__tests__/run-program";
import type { CodingToolsRefresh } from "../coding-tools-refresh";

/** Each call the upgrade made to the package work, and how that work answers. */
const work = vi.hoisted(() => ({
  answer: (_args: unknown): Promise<unknown> => Promise.resolve(undefined),
}));

/** Each refresh the upgrade asked for, and how each answers, by whether it is a dry run. */
const tools = vi.hoisted(() => ({
  calls: [] as { dryRun: boolean; after: string }[],
  /** The release each run would name if it were stopped during the refresh. */
  stoppedAt: [] as string[],
  answer: (_dryRun: boolean): unknown => undefined,
}));

vi.mock(
  "../../../../cli/commands/upgrade-packages/upgrade-packages",
  async original => ({
    ...(await original<object>()),
    upgradePackages: (args: UpgradePackagesArgs) => work.answer(args),
  })
);

vi.mock("../../../../cli/commands/upgrade-coding-tools", async original => ({
  ...(await original<object>()),
  // Nothing is started here: the refresh below never runs Node.
  nodeRunner: () => () =>
    Promise.reject(new Error("no refresh is started in this suite")),
  endStoppedAt: (version: string) => {
    tools.stoppedAt.push(version);
    return () => Promise.resolve();
  },
  refreshCodingTools: (
    input: CodingToolsRefreshInput,
    deps: CodingToolsRefreshDeps
  ) => {
    tools.calls.push({ dryRun: input.dryRun, after: input.after });
    const outcome = tools.answer(input.dryRun) as CodingToolsRefresh;
    // What the real refresh says once it has written an entry, through the run's logger.
    if (outcome.kind === "refreshed") deps.log(REFRESHED_LINE);
    return Promise.resolve(outcome);
  },
}));

/** The first line the refresh says once it has brought an entry up to date. */
const REFRESHED_LINE = "Coding tools: Nextly's entries brought up to date:";

/** The line naming what to run after a move. */
const NEXT_LINE_START = "Next: run `nextly migrate:create`";

/** A refresh that brought the Claude Code server's pinned version up to date. */
const REFRESHED: CodingToolsRefresh = {
  kind: "refreshed",
  files: [
    {
      file: ".mcp.json",
      changes: [{ action: "update", what: "nextly server: nextly@1.1.0" }],
    },
  ],
  leftAlone: [],
  drift: null,
};

/** The plan's step for the refresh, as the dry run words it. */
const REFRESH_STEP =
  "  - Would bring the coding tools' Nextly entries up to date with the new release (`npx --no nextly agents setup --refresh`)";

/** What a move from 1.0.0 to 1.1.0 answers. */
const MOVED: UpgradeResult = {
  moved: true,
  version: "1.1.0",
  packages: [{ name: "nextly", from: "1.0.0", to: "1.1.0" }],
  notes: [],
  releaseNotes: "https://github.com/nextlyhq/nextly/releases/tag/v1.1.0",
};

/** The package work for a project one release behind: a plan, then the move. */
function oneReleaseBehind(raw: unknown): Promise<unknown> {
  const args = raw as UpgradePackagesArgs;
  if (args.dryRun) {
    args.report({
      changes: [{ action: "move", target: "nextly from 1.0.0 to 1.1.0" }],
    });
    return Promise.resolve(undefined);
  }
  args.log("Moving every Nextly package to 1.1.0:");
  return Promise.resolve(MOVED);
}

/** The package work for a project already on the newest release: nothing would move, or moved. */
function alreadyCurrent(raw: unknown): Promise<unknown> {
  const args = raw as UpgradePackagesArgs;
  const lines = [
    "This project is on the newest release of its channel (`latest`). Nothing was changed.",
  ];
  if (args.dryRun) {
    args.report({ changes: [], notes: lines });
    return Promise.resolve(undefined);
  }
  return Promise.resolve({
    moved: false,
    version: "1.1.0",
    packages: [],
    notes: lines,
    releaseNotes: null,
  } satisfies UpgradeResult);
}

/** The package work for a project it can't upgrade: the dry run names the refusal. */
function refusedOnDryRun(raw: unknown): Promise<unknown> {
  const args = raw as UpgradePackagesArgs;
  args.report({
    changes: [{ action: "move", target: "nextly from 1.0.0 to 1.1.0" }],
    refusals: ["Every package has to be able to move. Nothing was changed."],
  });
  return Promise.resolve(undefined);
}

beforeEach(() => {
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
  work.answer = oneReleaseBehind;
  tools.calls = [];
  tools.stoppedAt = [];
  tools.answer = dryRun => (dryRun ? { kind: "would-refresh" } : REFRESHED);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The one document a `--json` run wrote to standard output. */
function onlyDocument(stdout: string): Record<string, unknown> {
  const lines = stdout.split("\n").filter(line => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
}

/** A run's lines, empty ones left out. */
const linesOf = (text: string): string[] =>
  text.split("\n").filter(line => line !== "");

/**
 * Where the line saying `text` stands among a run's lines. Matched within the line, because the
 * run's logger marks each line it says (`ℹ `) where the output is text.
 */
const lineSaying = (lines: string[], text: string): number =>
  lines.findIndex(line => line.includes(text));

describe("nextly upgrade and the coding tools", () => {
  it("brings their entries up to date once the packages moved, then names the next step, last", async () => {
    const run = await runProgram(["upgrade"]);

    expect(run.code, run.stderr).toBe(0);
    // The plan asks whether it would run; the run itself, once the packages moved, runs it.
    expect(tools.calls).toEqual([
      { dryRun: true, after: "upgrade" },
      { dryRun: false, after: "upgrade" },
    ]);
    // A run stopped during the refresh, before the result is printed, can still say where the
    // packages are.
    expect(tools.stoppedAt).toEqual(["1.1.0"]);
    // Standard output is no terminal here: the move and the refresh are said beside it as they go,
    // and the result stands on it, printed once both are done.
    const said = linesOf(run.stderr);
    const moving = lineSaying(said, "Moving every Nextly package to 1.1.0:");
    expect(moving).toBeGreaterThanOrEqual(0);
    expect(lineSaying(said, REFRESHED_LINE)).toBeGreaterThan(moving);
    expect(run.stderr).not.toContain(NEXT_LINE_START);
    // The next step is named once, and last.
    expect(linesOf(run.stdout)).toEqual([
      "Every Nextly package is at 1.1.0.",
      `Release notes: ${MOVED.releaseNotes ?? ""}`,
      expect.stringContaining(NEXT_LINE_START),
    ]);
  });

  it("refreshes nothing, and names no next step, where no package moved", async () => {
    work.answer = alreadyCurrent;

    const text = await runProgram(["upgrade"]);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout).not.toContain(NEXT_LINE_START);

    const json = await runProgram(["upgrade", "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(onlyDocument(json.stdout).result).toMatchObject({
      moved: false,
      codingTools: null,
    });
    // Neither run, nor either plan, asked for the refresh.
    expect(tools.calls).toEqual([]);
  });

  it("carries how the refresh ended as codingTools under --json, its lines on standard error", async () => {
    const run = await runProgram(["upgrade", "--json"]);

    expect(run.code, run.stderr).toBe(0);
    expect(onlyDocument(run.stdout)).toMatchObject({
      schema: "nextly.upgrade/1",
      ok: true,
      result: { ...MOVED, codingTools: REFRESHED },
    });
    expect(run.stderr).toContain(REFRESHED_LINE);
  });

  it("plans the refresh as a step under --dry-run where a coding tool was set up, and runs none", async () => {
    const run = await runProgram(["upgrade", "--dry-run"]);

    expect(run.code, run.stderr).toBe(0);
    expect(tools.calls).toEqual([{ dryRun: true, after: "upgrade" }]);
    expect(linesOf(run.stdout).filter(line => line.startsWith("  - "))).toEqual(
      ["  - Would move nextly from 1.0.0 to 1.1.0", REFRESH_STEP]
    );
  });

  it("plans no refresh where no coding tool was set up (the control)", async () => {
    tools.answer = dryRun => (dryRun ? { kind: "not-set-up" } : REFRESHED);

    const run = await runProgram(["upgrade", "--dry-run"]);

    expect(run.code, run.stderr).toBe(0);
    expect(linesOf(run.stdout).filter(line => line.startsWith("  - "))).toEqual(
      ["  - Would move nextly from 1.0.0 to 1.1.0"]
    );
  });

  it("plans no refresh where nothing would move or a real run would refuse", async () => {
    for (const answer of [alreadyCurrent, refusedOnDryRun]) {
      work.answer = answer;
      const run = await runProgram(["upgrade", "--dry-run"]);
      expect(run.code, run.stderr).toBe(0);
      expect(run.stdout).not.toContain(REFRESH_STEP.trim());
    }
    expect(tools.calls).toEqual([]);
  });
});
