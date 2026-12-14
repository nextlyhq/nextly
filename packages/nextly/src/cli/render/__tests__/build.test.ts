/**
 * The commands built from the operation list: each operation reached by its
 * words, groups made once and shared, a plural group answering to its
 * singular, nothing loaded until a built command runs, and no built command
 * taking words a command registered by hand already answers to.
 *
 * What would separate a correct builder from a plausible broken one: a second
 * group made for the second verb, so only one of them is reachable; a singular
 * alias added to a group registered by hand, so a command people use today
 * gains a name; the runner loaded while building, so `--help` loads the run
 * path; and a taken word overwritten or skipped in silence, so one of two
 * commands is unreachable depending on the order of registration. The last
 * case is also shown on the real program: every command it registers today
 * still resolves to the same command once the list's commands are added.
 */
import { Command, CommanderError } from "commander";
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { toCliError } from "../../errors/from-thrown";
import { createProgram } from "../../program";
import {
  addOperationCommands,
  builtOperationOf,
  type BuiltOperation,
  type OperationRunner,
} from "../build";

/** An operation as the builder reads it, its ID made from its words. */
function op(...command: string[]): BuiltOperation {
  return {
    id: command.join("."),
    version: 1,
    command,
    summary: `Run ${command.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
  };
}

const WIDGETS_LIST = op("widgets", "list");
const WIDGETS_NEW = op("widgets", "new");
const SEO_REDIRECTS_IMPORT = op("seo", "redirects", "import");
const DOCTOR = op("doctor");

/** A program that throws rather than exits, with its output kept. */
function bareProgram(): Command {
  return new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
}

/** A runner that records which operation ran, and as which command. */
function recordingRunner() {
  const ran: { id: string; command: string }[] = [];
  const run: OperationRunner<BuiltOperation> = (operation, command) => {
    ran.push({ id: operation.id, command: command.name() });
  };
  return { ran, load: vi.fn(() => Promise.resolve(run)) };
}

/** `program` with `operations` built onto it, and what they ran. */
function built(operations: BuiltOperation[], program = bareProgram()) {
  const runner = recordingRunner();
  addOperationCommands(program, operations, runner.load);
  return { program, ...runner };
}

/** The subcommand `word` answers to under `parent`, by name or alias. */
function child(parent: Command, word: string): Command | undefined {
  return parent.commands.find(
    command => command.name() === word || command.aliases().includes(word)
  );
}

/** The command `words` reach from `program`, or undefined. */
function resolve(program: Command, words: readonly string[]) {
  let at: Command | undefined = program;
  for (const word of words) at = at && child(at, word);
  return at;
}

/** The command `words` reach from `program`; a path that reaches none fails the test. */
function resolved(program: Command, words: readonly string[]): Command {
  const command = resolve(program, words);
  if (command === undefined)
    throw new Error(`nothing answers to ${words.join(" ")}`);
  return command;
}

/** Every path of words the program answers to: each name and each alias. */
function everyPath(parent: Command, before: string[] = []): string[][] {
  return parent.commands.flatMap(command =>
    [command.name(), ...command.aliases()].flatMap(word => [
      [...before, word],
      ...everyPath(command, [...before, word]),
    ])
  );
}

/** The problems a build refused with, one per line. */
function refusal(build: () => void): string[] {
  try {
    build();
  } catch (error) {
    expect(NextlyError.is(error)).toBe(true);
    return (error as NextlyError).logContext?.problems as string[];
  }
  throw new Error("the build was not refused");
}

describe("a built command", () => {
  it("runs its operation by its words, given the command parsed", async () => {
    const { program, ran } = built([WIDGETS_LIST, WIDGETS_NEW]);
    await program.parseAsync(["widgets", "new"], { from: "user" });
    expect(ran).toEqual([{ id: "widgets.new", command: "new" }]);
  });

  it("runs as one word when the operation is a top-level verb", async () => {
    const { program, ran } = built([DOCTOR]);
    await program.parseAsync(["doctor"], { from: "user" });
    expect(ran).toEqual([{ id: "doctor", command: "doctor" }]);
  });

  it("runs under its sub-nouns", async () => {
    const { program, ran } = built([SEO_REDIRECTS_IMPORT]);
    await program.parseAsync(["seo", "redirects", "import"], { from: "user" });
    expect(ran).toEqual([{ id: "seo.redirects.import", command: "import" }]);
  });

  it("carries its operation's summary as its help line", () => {
    const { program } = built([WIDGETS_LIST]);
    expect(resolve(program, ["widgets", "list"])?.description()).toBe(
      "Run widgets list"
    );
  });
});

describe("the groups", () => {
  it("are made once and shared by every verb under them", () => {
    const { program } = built([WIDGETS_LIST, WIDGETS_NEW]);
    const groups = program.commands.filter(c => c.name() === "widgets");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.commands.map(c => c.name())).toEqual(["list", "new"]);
  });

  it("answer to the singular of a plural group", async () => {
    const { program, ran } = built([WIDGETS_LIST]);
    await program.parseAsync(["widget", "list"], { from: "user" });
    expect(ran).toEqual([{ id: "widgets.list", command: "list" }]);
  });

  it("take no singular for a noun without one, or one a sibling holds", () => {
    const sibling = bareProgram();
    sibling.command("widget").action(() => {});
    const { program } = built([SEO_REDIRECTS_IMPORT, WIDGETS_LIST], sibling);
    expect(child(program, "seo")?.aliases()).toEqual([]);
    expect(child(program, "widgets")?.aliases()).toEqual([]);
  });

  it("registered by hand take the operation's verb, and gain no name", async () => {
    const program = bareProgram();
    const byHand = program.command("widgets");
    byHand.command("orphans").action(() => {});
    const { ran } = built([WIDGETS_LIST], program);
    await program.parseAsync(["widgets", "list"], { from: "user" });
    expect(ran).toEqual([{ id: "widgets.list", command: "list" }]);
    expect(byHand.aliases()).toEqual([]);
    expect(byHand.commands.map(c => c.name())).toEqual(["orphans", "list"]);
  });

  it("take the program's settings, as a command registered by hand does", async () => {
    const { program } = built([WIDGETS_LIST]);
    // The bare program throws rather than exits; a group that did not take
    // that setting would end the test process here.
    await expect(
      program.parseAsync(["widgets", "lisst"], { from: "user" })
    ).rejects.toBeInstanceOf(CommanderError);
  });
});

describe("the doors", () => {
  it("give a command to an operation the CLI reaches by any of its doors", () => {
    const { program } = built([
      { ...op("migrations", "status"), doors: ["deploy"] },
      { ...op("sites", "list"), doors: ["site"] },
    ]);
    expect(resolve(program, ["migrations", "status"])).toBeDefined();
    expect(resolve(program, ["sites", "list"])).toBeDefined();
  });

  it("give none to an operation only chat apps reach, nor its lasting form", () => {
    const chatOnly = { ...op("plugins", "add"), doors: ["chat"] as const };
    const { program } = built([chatOnly, WIDGETS_LIST]);
    expect(child(program, "plugins")).toBeUndefined();
    expect(child(program, "add")).toBeUndefined();
    expect(resolve(program, ["widgets", "list"])).toBeDefined();
  });
});

describe("the operation a command runs", () => {
  it("is recorded for a built command, and for none other", () => {
    const program = bareProgram();
    const byHand = program.command("events");
    const old = {
      ...WIDGETS_LIST,
      aliases: [
        {
          command: ["widgets:list"],
          addedIn: "0.0.2-alpha.90",
          removableFrom: "0.1.0",
        },
      ],
    };
    built([old], program);
    expect(builtOperationOf(resolved(program, ["widgets", "list"]))).toBe(old);
    expect(builtOperationOf(resolved(program, ["widgets:list"]))).toBe(old);
    expect(builtOperationOf(resolved(program, ["widgets"]))).toBeUndefined();
    expect(builtOperationOf(byHand)).toBeUndefined();
  });
});

describe("the runner", () => {
  it("is not loaded while building, or by --help", async () => {
    const { program, load } = built([WIDGETS_LIST]);
    expect(load).not.toHaveBeenCalled();
    await expect(
      program.parseAsync(["widgets", "list", "--help"], { from: "user" })
    ).rejects.toMatchObject({ code: "commander.helpDisplayed" });
    expect(load).not.toHaveBeenCalled();
    await program.parseAsync(["widgets", "list"], { from: "user" });
    expect(load).toHaveBeenCalled();
  });
});

describe("words already taken", () => {
  it("by a command registered by hand are refused, naming it", () => {
    const program = bareProgram();
    program
      .command("widgets")
      .command("list")
      .action(() => {});
    expect(refusal(() => built([WIDGETS_LIST, WIDGETS_NEW], program))).toEqual([
      'Operation "widgets.list" would be "nextly widgets list", which "nextly widgets list" already answers to',
    ]);
  });

  it("by a hand-registered command's alias are refused, naming the command", () => {
    const program = bareProgram();
    program
      .command("db:sync")
      .alias("sync")
      .action(() => {});
    expect(refusal(() => built([op("sync")], program))).toEqual([
      'Operation "sync" would be "nextly sync", which "nextly db:sync" already answers to',
    ]);
  });

  it("by an earlier operation are refused, every one named", () => {
    expect(
      refusal(() => built([WIDGETS_LIST, WIDGETS_LIST, DOCTOR, DOCTOR]))
    ).toEqual([
      'Operation "widgets.list" would be "nextly widgets list", which "nextly widgets list" already answers to',
      'Operation "doctor" would be "nextly doctor", which "nextly doctor" already answers to',
    ]);
  });

  it("are printed in the CLI's error shape, each one named, with what to change", () => {
    let thrown: unknown;
    try {
      built([WIDGETS_LIST, WIDGETS_LIST, DOCTOR, DOCTOR]);
    } catch (error) {
      thrown = error;
    }
    const printed = toCliError(thrown);
    expect(printed.code).toBe("INPUT_REFUSED");
    expect(printed.what).toBe(
      "2 commands from the operation list would take words other commands already answer to."
    );
    // Each problem is named, not only the first; a generic reading of the message would keep the
    // opening sentence alone as what happened.
    expect(printed.why).toContain('"nextly widgets list" already answers to');
    expect(printed.why).toContain('"nextly doctor" already answers to');
    expect(printed.next).toMatch(/plugin/);
  });
});

describe("the commands registered by hand today", () => {
  it("each still resolve to the same command once the list's are added", () => {
    const program = createProgram();
    const before = everyPath(program).map(
      words => [words, resolve(program, words)] as const
    );
    // A walk that found nothing would pass on any builder.
    expect(before.length).toBeGreaterThan(30);
    addOperationCommands(
      program,
      [
        WIDGETS_LIST,
        WIDGETS_NEW,
        SEO_REDIRECTS_IMPORT,
        op("migrations", "snapshot"),
      ],
      recordingRunner().load
    );
    const moved = before
      .filter(([words, command]) => resolve(program, words) !== command)
      .map(([words]) => words.join(" "));
    expect(moved).toEqual([]);
    expect(resolve(program, ["widgets", "new"])).toBeDefined();
  });
});
