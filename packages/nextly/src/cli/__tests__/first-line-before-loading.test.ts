/**
 * Every command prints its first line before its own code loads.
 *
 * A command's work is imported when its action runs, and that takes seconds.
 * So each command that runs an action declares the line it starts with, and
 * the program prints it as the run begins. This drives the real program over
 * every command it defines, with the arguments the start-up timing uses, and
 * puts a recorder in place of each command's action: what is on standard
 * error when the recorder is called is what the user saw before any of the
 * command's code was imported. The real actions never load, so the test is
 * fast and touches no database.
 *
 * It holds for the commands the program itself defines, which are all it runs
 * here. A project's own (`nextly posts list`) is found only once the project's
 * configuration has loaded, so its first line, the same database line, comes
 * after that load and before the command's own code.
 *
 * What would separate a correct program from a broken one:
 * - a command that declares no first line;
 * - a first line printed by the command's own code, after it loads;
 * - a database command whose first line is not the database line (`● local · …`);
 * - a line printed under `--quiet`, which keeps a run to its errors.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { loadCliEnvironment } from "../environment";
import { declaredFirstLine } from "../first-line";
import { createProgram } from "../program";

import { withoutAgentMarkers } from "./helpers/agent-markers";
import { commandAt } from "./helpers/answer-only-invocations";
import { hasAction } from "./helpers/first-line-invocations";
// The same judges the start-up timing script loads, from the one module it loads them from.
import {
  commandPathOf,
  firstLineInvocations,
  firstNonBlankLine,
  wrongFirstLine,
} from "./helpers/startup-checks";

/** The variables the environment step may set, put back after each run. */
const KEPT = [
  "DATABASE_URL",
  "DB_DIALECT",
  "NODE_ENV",
  "NEXTLY_TELEMETRY_DISABLED",
  "XDG_CONFIG_HOME",
  "HOME",
  "USERPROFILE",
  "APPDATA",
] as const;

let folder: string;
let kept: Partial<Record<(typeof KEPT)[number], string>>;

beforeAll(() => {
  kept = Object.fromEntries(KEPT.map(name => [name, process.env[name]]));
  folder = realpathSync(mkdtempSync(join(tmpdir(), "nextly-first-line-")));
  writeFileSync(
    join(folder, ".env"),
    "DB_DIALECT=sqlite\nDATABASE_URL=file:./first-line.db\n"
  );
  isolate();
});

/**
 * The settings every run here starts from, set once, before the first: the
 * database from the test's own `.env`, which a variable already in the process
 * would win over, and the machine's usage-data setting, which `telemetry
 * status` reads, in a folder of the test's own on every platform rather than
 * the user's settings folder. Once: Next.js's
 * loader reads the files on its first call and hands later calls in the same
 * process what it read then, so the variables it set must stay set.
 */
function isolate(): void {
  delete process.env.DATABASE_URL;
  delete process.env.DB_DIALECT;
  process.env.XDG_CONFIG_HOME = folder;
  process.env.HOME = folder;
  process.env.USERPROFILE = folder;
  process.env.APPDATA = folder;
  process.env.NEXTLY_TELEMETRY_DISABLED = "1";
}

beforeEach(() => {
  // A run reads as a person's, so no agent hint comes before a command's own
  // first line however this suite is run.
  withoutAgentMarkers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(() => {
  // Next.js's types declare NODE_ENV read-only, yet its loader sets it, so it
  // is put back like the others through the environment's plain record.
  const env: Record<string, string | undefined> = process.env;
  for (const name of KEPT) {
    if (kept[name] === undefined) delete env[name];
    else env[name] = kept[name];
  }
  rmSync(folder, { recursive: true, force: true });
});

/**
 * Runs `args` through the real program, the environment read from the test's
 * folder, with a recorder in place of the action of the command they name:
 * what standard error held when the action would have started loading, or
 * `undefined` when no action ran.
 */
async function beforeTheAction(
  args: readonly string[],
  path: readonly string[]
): Promise<string | undefined> {
  const program = createProgram({
    beforeAction: (parsed: Command) =>
      loadCliEnvironment(parsed.opts<{ mode?: string }>().mode, folder),
  });
  let written = "";
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    written += String(chunk);
    return true;
  });
  let seen: string | undefined;
  commandAt(program, path).action(() => {
    seen = written;
  });
  await program.parseAsync(["node", "nextly", ...args]);
  return seen;
}

const INVOCATIONS = firstLineInvocations(createProgram()).filter(args =>
  hasAction(commandAt(createProgram(), pathOf(args)))
);

/** The words of `args` that name the command, before its own arguments. */
function pathOf(args: readonly string[]): string[] {
  return commandPathOf(createProgram(), args);
}

describe("every command prints its first line before its code loads", () => {
  it("covers every command that runs an action", () => {
    // The table the timing uses names every command, so this list is the program's own.
    expect(INVOCATIONS.length).toBeGreaterThan(30);
  });

  it.each(INVOCATIONS.map(args => [args.join(" "), args]))(
    "nextly %s",
    async (_name, args) => {
      const path = pathOf(args);
      const first = declaredFirstLine(commandAt(createProgram(), path));
      expect(
        first,
        `nextly ${path.join(" ")} declares no first line`
      ).toBeDefined();

      const seen = await beforeTheAction(args, path);
      expect(seen, "the action never ran").toBeDefined();
      const line = firstNonBlankLine(seen ?? "");
      if (first?.kind === "own") {
        // A command that prints its own first line at once gets nothing before it;
        // the start-up timing holds it to printing that line within the budget.
        expect(line).toBeUndefined();
      } else {
        expect(wrongFirstLine(createProgram(), path, line)).toBeUndefined();
        if (first?.kind === "database") {
          // The database the test's own `.env` names, not one from elsewhere.
          expect(line).toMatch(/^● local · .*first-line\.db · SQLite \(/);
        }
      }
    }
  );

  it("takes only its own line from a command that prints one at once", () => {
    const program = createProgram();
    const path = ["telemetry", "status"];
    // A warning printed while the command loads is not its answer.
    expect(
      wrongFirstLine(program, path, "(node:1) ExperimentalWarning: loading")
    ).toBeDefined();
    expect(
      wrongFirstLine(
        program,
        path,
        "Telemetry is off: NEXTLY_TELEMETRY_DISABLED is set."
      )
    ).toBeUndefined();
  });

  it("holds each telemetry command to its own answer, its dry run's and its document's first line", () => {
    const program = createProgram();
    const own = {
      status: "Telemetry is on: no rule turns it off.",
      enable: "Telemetry enabled. Thanks for helping improve Nextly.",
      disable: "Telemetry disabled.",
      reset: "Telemetry consent reset. The first-run notice will show again.",
    };
    for (const [verb, line] of Object.entries(own)) {
      const path = ["telemetry", verb];
      expect(wrongFirstLine(program, path, line)).toBeUndefined();
      expect(
        wrongFirstLine(program, path, `{"schema":"nextly.telemetry.${verb}/1",`)
      ).toBeUndefined();
      // Another command's answer, another document, or anything else is not its first line.
      for (const [other, otherLine] of Object.entries(own)) {
        if (other === verb) continue;
        expect(wrongFirstLine(program, path, otherLine)).toBeDefined();
        expect(
          wrongFirstLine(
            program,
            path,
            `{"schema":"nextly.telemetry.${other}/1",`
          )
        ).toBeDefined();
      }
      expect(
        wrongFirstLine(program, path, "Loading the configuration...")
      ).toBeDefined();
    }
    // The changes offer a dry run, which starts by saying nothing changed; the status has none.
    for (const verb of ["enable", "disable", "reset"]) {
      expect(
        wrongFirstLine(
          program,
          ["telemetry", verb],
          "Dry run: nothing was changed."
        )
      ).toBeUndefined();
    }
  });

  it("prints nothing before the action under --quiet", async () => {
    const seen = await beforeTheAction(
      ["--quiet", "migrate:status"],
      ["migrate:status"]
    );
    expect(seen).toBe("");
  });
});
