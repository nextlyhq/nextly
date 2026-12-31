/**
 * `nextly upgrade [version]`, run through the real program as the operation the list builds it
 * from: the release it hands over, its plan as the dry run words it, the one document under
 * `--json`, the hidden flags of the database work it once did, and each exit code its group ends
 * with: 0 done or nothing to do, 1 could not run, 2 refused on a door it does not run on. (130,
 * a stop while the package manager runs, is `upgrade-interrupted.test.ts`'s, in a process of its
 * own.)
 *
 * The package work is `upgradePackages`', stubbed here and tested in its own suites, so what is
 * under test is the command: what reaches that work, what is printed and how the run ends.
 *
 * What would separate a correct command from a plausible broken one: a run given a retired flag
 * that reaches the package work; a dry run that runs the real move; a `--json` run that lets the
 * step lines onto standard output beside its document; a refusal that ends 0; a release left out
 * where it was typed, or two releases taken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { commandAt } from "../../../../cli/__tests__/helpers/answer-only-invocations";
import {
  createProgram,
  wrongFirstLine,
} from "../../../../cli/__tests__/helpers/startup-checks";
import type {
  UpgradePackagesArgs,
  UpgradeResult,
} from "../../../../cli/commands/upgrade-packages/upgrade-packages";
import { builtOperationOf } from "../../../../cli/render/build";
import { runProgram } from "../../__tests__/run-program";

/** Each call the command made to the package work, and how that work answers. */
const work = vi.hoisted(() => ({
  calls: [] as { version: string | undefined; dryRun: boolean }[],
  answer: (_args: unknown): Promise<unknown> => Promise.resolve(undefined),
}));

vi.mock(
  "../../../../cli/commands/upgrade-packages/upgrade-packages",
  async original => ({
    ...(await original<object>()),
    upgradePackages: (args: UpgradePackagesArgs) => {
      work.calls.push({ version: args.version, dryRun: args.dryRun });
      return work.answer(args);
    },
  })
);

/** What a move from 1.0.0 to 1.1.0 answers. */
const MOVED: UpgradeResult = {
  moved: true,
  version: "1.1.0",
  packages: [{ name: "nextly", from: "1.0.0", to: "1.1.0" }],
  notes: [],
  releaseNotes: "https://github.com/nextlyhq/nextly/releases/tag/v1.1.0",
};

/** The package work as it runs for a project one release behind: a plan, then the move. */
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

/**
 * The package work for a project it can't upgrade: the dry run names the refusal, and the real
 * run ends with it, as `upgradePackages` does.
 */
async function noProject(raw: unknown): Promise<unknown> {
  const args = raw as UpgradePackagesArgs;
  const { cannotStart } = await import(
    "../../../../cli/commands/upgrade-packages/upgrade-refusals"
  );
  const refusal = cannotStart(
    "No `package.json` could be read in /nowhere.",
    "Run `nextly upgrade` in the project's folder, or name it with `--cwd`."
  );
  if (args.dryRun) {
    args.report({ changes: [], refusals: [`${refusal.what} ${refusal.next}`] });
    return undefined;
  }
  throw refusal;
}

/** The flags of the database work the command once did, each as a run types it. */
const RETIRED: readonly (readonly string[])[] = [
  ["--confirm-backed-up"],
  ["--force"],
  ["-f"],
  ["--target-table-name", "my_events"],
  ["--reconcile-core"],
  ["--accept-data-loss"],
  ["--accept-data-loss", "posts"],
  ["--force-unlock"],
];

beforeEach(() => {
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
  work.calls = [];
  work.answer = oneReleaseBehind;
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

describe("nextly upgrade", () => {
  it("plans, then moves, with no release given, saying each step as it goes: exit 0", async () => {
    const run = await runProgram(["upgrade"]);

    expect(run.code, run.stderr).toBe(0);
    // The plan reads first, changing nothing; the move follows with the same input.
    expect(work.calls).toEqual([
      { version: undefined, dryRun: true },
      { version: undefined, dryRun: false },
    ]);
    expect(run.stderr).toContain("Starting the upgrade...");
    // Standard output is no terminal here: the moves are said beside it, the result stands on it.
    expect(run.stderr).toContain("Moving every Nextly package to 1.1.0:");
    expect(run.stdout.split("\n")).toEqual([
      "Every Nextly package is at 1.1.0.",
      "Release notes: https://github.com/nextlyhq/nextly/releases/tag/v1.1.0",
      expect.stringMatching(/^Next: run `nextly migrate:create`/),
      "",
    ]);
  });

  it("names Next.js and React moved with the release in the result, as standard output", async () => {
    work.answer = raw => {
      const args = raw as UpgradePackagesArgs;
      if (args.dryRun) {
        args.report({
          changes: [{ action: "move", target: "nextly from 1.0.0 to 1.1.0" }],
        });
        return Promise.resolve(undefined);
      }
      return Promise.resolve({
        moved: true,
        version: "1.1.0",
        packages: [
          { name: "nextly", from: "1.0.0", to: "1.1.0" },
          { name: "next", from: "15.0.0", to: "16.1.0" },
          { name: "react", from: "18.0.0", to: "19.2.0" },
        ],
        notes: [],
        releaseNotes: null,
      });
    };
    const run = await runProgram(["upgrade"]);

    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout.split("\n")).toEqual([
      "Every Nextly package is at 1.1.0.",
      "next: 15.0.0 → 16.1.0",
      "react: 18.0.0 → 19.2.0",
      expect.stringMatching(/^Next: run `nextly migrate:create`/),
      "",
    ]);
  });

  it("says why where there was nothing to move: exit 0", async () => {
    work.answer = raw => {
      const args = raw as UpgradePackagesArgs;
      if (args.dryRun) args.report({ changes: [] });
      return Promise.resolve(
        args.dryRun
          ? undefined
          : {
              moved: false,
              version: "1.1.0",
              packages: [],
              notes: ["Every Nextly package is at 1.1.0 already."],
              releaseNotes: null,
            }
      );
    };
    const run = await runProgram(["upgrade"]);

    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).toBe("Every Nextly package is at 1.1.0 already.\n");
  });

  it("hands over the release typed after it", async () => {
    const run = await runProgram(["upgrade", "1.1.0"]);

    expect(run.code, run.stderr).toBe(0);
    expect(work.calls.map(call => call.version)).toEqual(["1.1.0", "1.1.0"]);
  });

  it("takes one release at most, refusing a second before any work: exit 1", async () => {
    const run = await runProgram(["upgrade", "1.1.0", "1.2.0"]);

    expect(run.code).toBe(1);
    expect(work.calls).toEqual([]);
  });

  it("lists each move under --dry-run and runs no move: exit 0", async () => {
    const run = await runProgram(["upgrade", "--dry-run"]);

    expect(run.code, run.stderr).toBe(0);
    expect(work.calls).toEqual([{ version: undefined, dryRun: true }]);
    const lines = run.stdout.split("\n");
    expect(lines[0]).toBe("Dry run: nothing was changed.");
    expect(lines.filter(line => line.startsWith("  - "))).toEqual([
      "  - Would move nextly from 1.0.0 to 1.1.0",
    ]);
  });

  it("names under --dry-run the refusal a real run would make, and still exits 0", async () => {
    work.answer = noProject;

    const run = await runProgram(["upgrade", "--dry-run"]);

    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).toContain(
      "  - A real run would refuse: No `package.json` could be read in /nowhere."
    );
  });

  it("writes one document under --json, its steps on standard error", async () => {
    const run = await runProgram(["upgrade", "--json"]);

    expect(run.code, run.stderr).toBe(0);
    const document = onlyDocument(run.stdout);
    expect(document).toMatchObject({
      schema: "nextly.upgrade/1",
      operation: "upgrade",
      ok: true,
      exitCode: 0,
      result: MOVED,
    });
    expect(run.stderr).toContain("Moving every Nextly package to 1.1.0:");
  });

  it("ends a run it could not make with the refusal: exit 1, in text and in the document", async () => {
    work.answer = noProject;

    const text = await runProgram(["upgrade"]);
    expect(text.code).toBe(1);
    expect(text.stderr).toContain("(UPGRADE_CANNOT_START)");

    const json = await runProgram(["upgrade", "--json"]);
    expect(json.code).toBe(1);
    const document = onlyDocument(json.stdout);
    expect(document.ok).toBe(false);
    expect(document.errors).toMatchObject([{ code: "UPGRADE_CANNOT_START" }]);
  });

  it("refuses --site, since it runs on this machine alone: exit 2, no work", async () => {
    const run = await runProgram(["upgrade", "--site", "shop"]);

    expect(run.code).toBe(2);
    expect(work.calls).toEqual([]);
  });

  it.each(RETIRED.map(flag => [flag.join(" "), flag] as const))(
    "%s ends naming nextly migrate, before any work: exit 1",
    async (_name, flag) => {
      const text = await runProgram(["upgrade", ...flag]);
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("(UPGRADE_WORK_MOVED)");
      expect(text.stderr).toContain("`nextly migrate`");

      const json = await runProgram(["upgrade", ...flag, "--json"]);
      expect(json.code).toBe(1);
      expect(onlyDocument(json.stdout).errors).toMatchObject([
        { code: "UPGRADE_WORK_MOVED" },
      ]);
      // Neither the plan nor the move was asked for.
      expect(work.calls).toEqual([]);
    }
  );
});

describe("the declaration of nextly upgrade", () => {
  const program = createProgram();

  it("is the list's command, taking an optional release and its flags", () => {
    const upgrade = commandAt(program, ["upgrade"]);
    expect(builtOperationOf(upgrade)?.id).toBe("upgrade");
    expect(
      upgrade.registeredArguments.map(each => [each.name(), each.required])
    ).toEqual([["version", false]]);
    const shown = upgrade.options
      .filter(option => !option.hidden)
      .map(option => option.long);
    expect(shown).toEqual(expect.arrayContaining(["--json", "--dry-run"]));
    // Each flag of the old work is taken, and none is shown.
    expect(
      upgrade.options
        .filter(option => option.hidden)
        .map(option => option.flags)
        .sort()
    ).toEqual(
      [
        "--confirm-backed-up",
        "-f, --force",
        "--target-table-name <name>",
        "--reconcile-core",
        "--accept-data-loss [targets]",
        "--force-unlock",
      ].sort()
    );
  });

  it("starts with its own line, its dry run's or its document's", () => {
    expect(
      wrongFirstLine(program, ["upgrade"], "Starting the upgrade...")
    ).toBeUndefined();
    expect(
      wrongFirstLine(program, ["upgrade"], "Dry run: nothing was changed.")
    ).toBeUndefined();
    expect(
      wrongFirstLine(program, ["upgrade"], '{"schema":"nextly.upgrade/1",')
    ).toBeUndefined();
    expect(
      wrongFirstLine(program, ["upgrade"], "Telemetry enabled.")
    ).toBeDefined();
  });
});
