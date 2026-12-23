/**
 * A built command's help ends with its exit codes, read from its operation's declaration: the
 * codes every command shares, then each code the operation adds, lowest first. An old name's help
 * ends the same way, and a program that also ends its hand-registered commands' help gives a built
 * command no second block.
 *
 * The expected lines are written out here rather than built by the module that writes them, so a
 * block that drops, reorders or garbles a code cannot agree with itself. What would separate a
 * correct help from a plausible broken one: a command with no block, or with the codes of the
 * commands registered by hand; an operation's own codes left out or out of order; an old name
 * without the block; and a built command given both blocks once the program's are added.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";

import { addExitCodesHelp } from "../../exit-codes";
import { addOperationCommands, type BuiltOperation } from "../build";

const SHARED =
  "0 done, or nothing to do · 1 could not run · 2 out of step, or refused until something named is fixed or allowed · 4 stopped by the start-up probe · 5 waiting for a person's approval · 130 interrupted";

/** `migrations apply`, adding 3 and its own 2, declared highest first. */
const APPLY: BuiltOperation = {
  id: "migrations.apply",
  version: 1,
  command: ["migrations", "apply"],
  summary: "Apply the pending migrations",
  doors: ["local"],
  dryRun: false,
  long: false,
  exitCodes: [
    { code: 3, meaning: "an applied migration's file is missing" },
    { code: 2, meaning: "an applied migration's file was edited since it ran" },
  ],
  aliases: [
    {
      command: ["migrate:apply"],
      addedIn: "0.0.2-alpha.90",
      removableFrom: "0.1.0",
    },
  ],
};

/** `widgets list`, adding no code. */
const LIST: BuiltOperation = {
  id: "widgets.list",
  version: 1,
  command: ["widgets", "list"],
  summary: "List the widgets",
  doors: ["local"],
  dryRun: false,
  long: false,
  exitCodes: [],
};

/** A runner no help may load. */
const neverRun = () => Promise.reject(new Error("help ran a command"));

/** A program with `operations` built onto it. */
function built(...operations: BuiltOperation[]): Command {
  const program = new Command().name("nextly");
  addOperationCommands(program, operations, neverRun);
  return program;
}

/** The command `words` reach from `program`; a path that reaches none fails the test. */
function at(program: Command, words: readonly string[]): Command {
  let command: Command | undefined = program;
  for (const word of words) {
    command = command?.commands.find(
      child => child.name() === word || child.aliases().includes(word)
    );
  }
  if (command === undefined)
    throw new Error(`nothing answers to ${words.join(" ")}`);
  return command;
}

/** What `--help` prints for `command`, the text added after it included. */
function printedHelp(command: Command): string {
  let printed = "";
  command.configureOutput({
    writeOut: text => {
      printed += text;
    },
    writeErr: text => {
      printed += text;
    },
  });
  command.outputHelp();
  return printed;
}

/** The block a help must end with: the shared line, then `own`. */
function block(...own: string[]): string {
  return ["Exit codes:", `  ${SHARED}`, ...own.map(line => `  ${line}`)].join(
    "\n"
  );
}

describe("a built command's help", () => {
  it("ends with the shared codes and the ones its operation adds, lowest first", () => {
    const help = printedHelp(at(built(APPLY), ["migrations", "apply"]));
    expect(
      help
        .trimEnd()
        .endsWith(
          block(
            "2 an applied migration's file was edited since it ran",
            "3 an applied migration's file is missing"
          )
        )
    ).toBe(true);
  });

  it("ends with the shared codes alone when its operation adds none", () => {
    const help = printedHelp(at(built(LIST), ["widgets", "list"]));
    expect(help.trimEnd().endsWith(block())).toBe(true);
  });

  it("ends the same way under an old name", () => {
    const help = printedHelp(at(built(APPLY), ["migrate:apply"]));
    expect(
      help
        .trimEnd()
        .endsWith(
          block(
            "2 an applied migration's file was edited since it ran",
            "3 an applied migration's file is missing"
          )
        )
    ).toBe(true);
  });
});

describe("the program's own exit-code help, added after the list's commands", () => {
  it("gives a built command no second block, and a hand command its own", () => {
    const program = built(LIST);
    program.command("prune").action(() => {});
    addExitCodesHelp(program);

    const list = printedHelp(at(program, ["widgets", "list"]));
    expect(list.split("Exit codes:")).toHaveLength(2);
    expect(list.trimEnd().endsWith(block())).toBe(true);

    // The control: the walk reached the program's commands, so the built one
    // was passed over, not missed.
    const prune = printedHelp(at(program, ["prune"]));
    expect(prune.split("Exit codes:")).toHaveLength(2);
    expect(prune).toContain("1 failed or refused");
  });
});
