/**
 * `nextly version` prints the CLI's version, exactly as `nextly --version`
 * does, and no command group answers to `version`.
 *
 * The plural groups take their singular as an alias, so a `versions` group
 * (entry history) would have made `nextly version` open it. Every comparable
 * CLI answers `<tool> version` with its own version instead, so `version` is a
 * command of its own and `versions` takes no singular.
 *
 * What separates a correct command from a plausible broken one: a `version`
 * that prints the version through a command's action runs the program's
 * set-up first (the environment files, the run's defaults), which `--version`
 * never does; so the set-up is watched, and the answer is compared with
 * `--version`'s byte for byte, in a process of its own. A `versions` group
 * that kept its singular would be a second command answering to `version`.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { readOperation } from "../../operations/__tests__/fixtures";
import { CLI_VERSION, createProgram } from "../program";

import { answerOnlyInvocations } from "./helpers/answer-only-invocations";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

let folder: string;

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "nextly-version-")));
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** The program's answer to `args`: what it wrote to stdout, and how it ended. */
async function answerOf(
  args: string[],
  beforeAction: () => void = () => {}
): Promise<{ out: string; code: string; exitCode: number }> {
  const program = createProgram({ beforeAction });
  program.exitOverride();
  let out = "";
  program.configureOutput({
    writeOut: text => {
      out += text;
    },
  });
  try {
    await program.parseAsync(args, { from: "user" });
  } catch (error) {
    const ended = error as { code: string; exitCode: number };
    return { out, code: ended.code, exitCode: ended.exitCode };
  }
  throw new Error(`nextly ${args.join(" ")} did not end`);
}

describe("nextly version", () => {
  it(
    "prints exactly what nextly --version prints, in a process of its own",
    async () => {
      const flag = await runNextly(["--version"], folder);
      expect(flag.status).toBe(0);
      expect(flag.stdout).toBe(`${CLI_VERSION}\n`);
      const word = await runNextly(["version"], folder);
      expect(word).toEqual(flag);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it("answers as --version does, running none of a command's set-up", async () => {
    const beforeAction = vi.fn();
    const word = await answerOf(["version"], beforeAction);
    expect(word).toEqual(await answerOf(["--version"]));
    expect(word).toEqual({
      out: `${CLI_VERSION}\n`,
      code: "commander.version",
      exitCode: 0,
    });
    // The step that reads the project's environment files: `--version` never
    // reaches it, and neither may `version`.
    expect(beforeAction).not.toHaveBeenCalled();
  });

  it("is timed and read-checked with the other answer-only invocations", () => {
    expect(answerOnlyInvocations(createProgram())).toContainEqual(["version"]);
  });

  it("is the only command answering to version, beside a versions group", () => {
    const program = createProgram({
      operations: [
        readOperation({
          id: "versions.list",
          command: ["versions", "list"],
          summary: "List an entry's versions",
          description:
            "Lists the saved versions of one entry. Changes nothing.",
          permission: { kind: "permission", name: "read-posts" },
        }),
      ],
    });
    const answering = program.commands.filter(
      command =>
        command.name() === "version" || command.aliases().includes("version")
    );
    expect(answering).toHaveLength(1);
    expect(answering[0]?.commands).toEqual([]);
    // The group exists, so the absence of its singular is the rule's.
    const versions = program.commands.find(
      command => command.name() === "versions"
    );
    expect(versions?.commands.map(command => command.name())).toEqual(["list"]);
    expect(versions?.aliases()).toEqual([]);
  });
});
