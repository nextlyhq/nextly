/**
 * Old names and lasting forms of the commands built from the operation list.
 *
 * An old name runs the renamed operation with the same arguments and flags, says once on standard
 * error what the command is now called and from which release the old name may stop working, and
 * is never shown in help. A lasting form (`nextly add`, `nextly sync`, `nextly types`,
 * `nextly workflows waiting`) is a supported way to type a command: it runs its operation, is
 * shown in help, and never warns.
 *
 * What would separate a correct mechanism from a plausible broken one: an old name declared as a
 * visible command, so help lists both names; a notice written to standard output, where it would
 * break `--json`'s one document; an old name made with a leaf of its own, so the flags the verb
 * gains later are missing under the old name; a group made only for old names answering to a new
 * singular spelling; a lasting form that warns like an old name; and an old name that quietly
 * takes the words of a command registered by hand.
 */
import { Command, CommanderError } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import type { OperationAlias } from "../../../operations/definition";
import { LASTING_FORMS, oldNameNotice } from "../aliases";
import {
  addOperationCommands,
  type BuiltOperation,
  type OperationRunner,
} from "../build";

/** An operation as the builder reads it, its ID made from its words, with its old names. */
function op(
  command: string[],
  ...aliases: { command: string[]; removableFrom?: string }[]
): BuiltOperation {
  return {
    id: command.join("."),
    version: 1,
    command,
    summary: `Run ${command.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
    aliases: aliases.map(
      (alias): OperationAlias => ({
        command: alias.command,
        addedIn: "0.0.2-alpha.90",
        removableFrom: alias.removableFrom ?? "0.1.0",
      })
    ),
  };
}

const MIGRATIONS_CREATE = op(["migrations", "create"], {
  command: ["migrate:create"],
});
const PLUGINS_SYNC = op(["plugins", "sync"], {
  command: ["plugins", "install"],
});
const SITE_REBUILD = op(["site", "rebuild"], {
  command: ["backups", "rebuild"],
});
const PLUGINS_ADD = op(["plugins", "add"]);
const DB_SYNC = op(["db", "sync"], { command: ["db:sync"] });
const TYPES_GENERATE = op(["types", "generate"], {
  command: ["generate:types"],
});
const TYPES_CHECK = op(["types", "check"]);
const WORKFLOWS_GET = op(["workflows", "get"]);
const WAITING_LIST: BuiltOperation = {
  ...op(["workflows", "waiting", "list"]),
  doors: ["local", "site"],
};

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

let out: string[];
let err: string[];

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    out.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    err.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("oldNameNotice", () => {
  it("names the new form and the release from which the old name may stop working", () => {
    expect(
      oldNameNotice(["migrate:create"], ["migrations", "create"], "0.1.0")
    ).toBe(
      '"nextly migrate:create" is now "nextly migrations create". The old name may stop working from 0.1.0.'
    );
  });
});

describe("an old name", () => {
  it("runs the renamed operation, as one word", async () => {
    const { program, ran } = built([MIGRATIONS_CREATE]);
    await program.parseAsync(["migrate:create"], { from: "user" });
    expect(ran.map(each => each.id)).toEqual(["migrations.create"]);
  });

  it("runs the renamed operation under a group", async () => {
    const { program, ran } = built([PLUGINS_SYNC]);
    await program.parseAsync(["plugins", "install"], { from: "user" });
    expect(ran.map(each => each.id)).toEqual(["plugins.sync"]);
  });

  it("says once, on standard error, what the command is now called, and writes nothing to standard output", async () => {
    const { program } = built([MIGRATIONS_CREATE]);
    await program.parseAsync(["migrate:create"], { from: "user" });
    expect(err.join("")).toBe(
      `${oldNameNotice(["migrate:create"], ["migrations", "create"], "0.1.0")}\n`
    );
    expect(out).toEqual([]);
  });

  it("says nothing when the new name is used", async () => {
    const { program } = built([MIGRATIONS_CREATE]);
    await program.parseAsync(["migrations", "create"], { from: "user" });
    expect(err).toEqual([]);
  });

  it("is not shown in help, at the top or in its group", () => {
    const { program } = built([MIGRATIONS_CREATE, PLUGINS_SYNC]);
    expect(program.helpInformation()).not.toContain("migrate:create");
    expect(resolve(program, ["plugins"])?.helpInformation()).not.toContain(
      "install"
    );
    expect(resolve(program, ["plugins"])?.helpInformation()).toContain("sync");
  });

  it("is declared by the same leaf as its command, so it takes what the command takes", () => {
    const { program } = built([MIGRATIONS_CREATE]);
    const command = resolve(program, ["migrations", "create"]);
    const old = resolve(program, ["migrate:create"]);
    expect(old?.description()).toBe(command?.description());
    expect(old?.options.map(option => option.flags)).toEqual(
      command?.options.map(option => option.flags)
    );
  });

  it("makes a group of its own hidden, with no singular spelling", async () => {
    const { program, ran } = built([SITE_REBUILD]);
    expect(program.helpInformation()).not.toContain("backups");
    expect(resolve(program, ["backups"])?.aliases()).toEqual([]);
    await expect(
      program.parseAsync(["backup", "rebuild"], { from: "user" })
    ).rejects.toThrow();
    await program.parseAsync(["backups", "rebuild"], { from: "user" });
    expect(ran.map(each => each.id)).toEqual(["site.rebuild"]);
  });

  // Only a group made for an old name is hidden: an operation's own groups, at every depth, are
  // shown and answer to their singular.
  it("leaves an operation's own groups shown with their singular, past the first word too", () => {
    const { program } = built([op(["sites", "backups", "list"])]);
    expect(program.helpInformation()).toContain("sites");
    expect(resolve(program, ["sites"])?.helpInformation()).toContain("backups");
    expect(resolve(program, ["sites", "backups"])?.aliases()).toEqual([
      "backup",
    ]);
  });

  it("is refused where a command registered by hand already answers to its words", () => {
    const program = bareProgram();
    program.command("migrate:create");
    expect(refusal(() => built([MIGRATIONS_CREATE], program))).toEqual([
      'Operation "migrations.create"\'s old name "nextly migrate:create" is already answered by "nextly migrate:create"',
    ]);
  });

  it("is refused where it is another operation's command, in the one refusal with the other problems", () => {
    const program = bareProgram();
    program.command("plugins").command("list");
    const takesList = op(["plugins", "show"], { command: ["plugins", "list"] });
    expect(
      refusal(() => built([op(["plugins", "list"]), takesList], program))
    ).toEqual([
      'Operation "plugins.list" would be "nextly plugins list", which "nextly plugins list" already answers to',
      'Operation "plugins.show"\'s old name "nextly plugins list" is already answered by "nextly plugins list"',
    ]);
  });

  it("is refused where two operations declare it", () => {
    const first = op(["events", "list"], { command: ["events", "report"] });
    const second = op(["events", "summary"], {
      command: ["events", "report"],
    });
    expect(refusal(() => built([first, second]))).toEqual([
      'Operation "events.summary"\'s old name "nextly events report" is already answered by "nextly events report"',
    ]);
  });
});

describe("a lasting form", () => {
  it.each([
    [["add"], PLUGINS_ADD],
    [["sync"], DB_SYNC],
    [["types"], TYPES_GENERATE],
    [["workflows", "waiting"], WAITING_LIST],
  ])("%j runs its operation and never warns", async (words, operation) => {
    const { program, ran } = built([operation, TYPES_CHECK]);
    await program.parseAsync(words, { from: "user" });
    expect(ran.map(each => each.id)).toEqual([operation.id]);
    expect(err).toEqual([]);
    expect(out).toEqual([]);
  });

  it("is listed in help, naming the command it stands for", () => {
    const { program } = built([PLUGINS_ADD, DB_SYNC]);
    const help = program.helpInformation();
    expect(help).toMatch(/\badd\b.*nextly plugins add/);
    expect(help).toMatch(/\bsync\b.*nextly db sync/);
  });

  it("leaves the group's other commands where they are", async () => {
    const { program, ran } = built([TYPES_GENERATE, TYPES_CHECK]);
    await program.parseAsync(["types", "check"], { from: "user" });
    await program.parseAsync(["types", "generate"], { from: "user" });
    expect(ran.map(each => each.id)).toEqual(["types.check", "types.generate"]);
  });

  it("is made only when the operation it stands for is on the list", () => {
    const { program } = built([TYPES_CHECK]);
    expect(resolve(program, ["add"])).toBeUndefined();
    expect(resolve(program, ["sync"])).toBeUndefined();
    expect(resolve(program, ["types"])?.commands.map(c => c.name())).toEqual([
      "check",
    ]);
  });

  it("is refused where a command registered by hand already answers to its word", () => {
    const program = bareProgram();
    program.command("add");
    expect(refusal(() => built([PLUGINS_ADD], program))).toEqual([
      'The lasting form "nextly add" of "nextly plugins add" is already answered by "nextly add"',
    ]);
  });

  it.each([
    ["by name", (program: Command) => program.command("types")],
    [
      "by an alias",
      (program: Command) => program.command("codegen").alias("types"),
    ],
  ])(
    "that is its group's own name is refused where a command registered by hand answers to it %s, and that command keeps its action",
    async (_how, register) => {
      const program = bareProgram();
      const handAction = vi.fn();
      register(program).action(handAction);
      expect(refusal(() => built([TYPES_GENERATE], program))).toEqual([
        expect.stringMatching(
          /^The lasting form "nextly types" of "nextly types generate" is already answered by "nextly (types|codegen)"$/
        ),
      ]);
      // The refusal names the problem; the hand command is still the one that runs.
      await program.parseAsync(["types"], { from: "user" });
      expect(handAction).toHaveBeenCalledOnce();
    }
  );

  it("covers exactly the forms the command list keeps", () => {
    expect(
      LASTING_FORMS.map(form => [form.words.join(" "), form.target.join(" ")])
    ).toEqual([
      ["add", "plugins add"],
      ["sync", "db sync"],
      ["types", "types generate"],
      ["workflows waiting", "workflows waiting list"],
    ]);
  });

  it("two words deep is named in its parent's help, and its own help still names the command it stands for", () => {
    const { program } = built([WORKFLOWS_GET, WAITING_LIST]);
    expect(resolve(program, ["workflows"])?.helpInformation()).toMatch(
      /\bwaiting\b.*nextly workflows waiting list/
    );
    const help =
      resolve(program, ["workflows", "waiting"])?.helpInformation() ?? "";
    expect(help).toMatch(
      /^Commands:\n(.*\n)*\s+list\b.*Run workflows waiting list/m
    );
    expect(help).toContain("--limit");
  });
});

/** How `program` refused `words`: Commander's code, exit code and message. */
async function refusedWords(program: Command, words: string[]) {
  try {
    await program.parseAsync(words, { from: "user" });
  } catch (error) {
    expect(error).toBeInstanceOf(CommanderError);
    const { code, exitCode, message } = error as CommanderError;
    return { code, exitCode, message };
  }
  throw new Error(`"${words.join(" ")}" was not refused`);
}

describe("the options of a group typed alone as a command", () => {
  /** What `words` ran, with the options its command was given. */
  async function optionsRun(words: string[]) {
    const program = bareProgram();
    const ran: { command: string; options: Record<string, unknown> }[] = [];
    addOperationCommands(program, [WAITING_LIST], () =>
      Promise.resolve((_operation, command) => {
        ran.push({ command: command.name(), options: command.opts() });
      })
    );
    await program.parseAsync(["workflows", "waiting", ...words], {
      from: "user",
    });
    return ran;
  }
  const options = { limit: 5, json: true, site: "live" };
  const typedOptions = ["--limit", "5", "--json", "--site", "live"];

  it.each([
    ["the group alone", "waiting", typedOptions],
    ["the subcommand's name before them", "list", ["list", ...typedOptions]],
    ["the subcommand's name after them", "list", [...typedOptions, "list"]],
    [
      "the subcommand's name between them",
      "list",
      ["--limit", "5", "list", "--json", "--site", "live"],
    ],
  ])(
    "all reach the command that runs, with %s",
    async (_how, command, words) => {
      expect(await optionsRun(words)).toEqual([{ command, options }]);
    }
  );

  it("are not kept for the next run of the same program", async () => {
    const program = bareProgram();
    const given: unknown[] = [];
    addOperationCommands(program, [WAITING_LIST], () =>
      Promise.resolve((_operation, command) => {
        given.push(command.opts());
      })
    );
    const list = ["workflows", "waiting", "list"];
    await program.parseAsync([...list, "--limit", "5"], { from: "user" });
    await program.parseAsync(list, { from: "user" });
    expect(given).toEqual([{ limit: 5 }, {}]);
  });

  it("are refused as unknown by a subcommand that does not take them", async () => {
    const { program, load } = built([
      WAITING_LIST,
      op(["workflows", "waiting", "clear"]),
    ]);
    expect(
      await refusedWords(program, [
        "workflows",
        "waiting",
        "clear",
        "--limit",
        "5",
      ])
    ).toEqual({
      code: "commander.unknownOption",
      exitCode: 1,
      message: "error: unknown option '--limit'",
    });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("a word a group does not know", () => {
  // `nextly types` runs `types generate` when typed alone, so the group has an action. A word
  // after it that names no subcommand is still refused as an unknown command, while Commander
  // parses, before any hook runs or the runner loads.
  it("is refused under a group typed alone as a command, before any hook or the runner", async () => {
    const program = bareProgram();
    const beforeEachRun = vi.fn();
    program.hook("preAction", beforeEachRun);
    const { load } = built([TYPES_GENERATE, TYPES_CHECK], program);

    expect(await refusedWords(program, ["types", "chek"])).toEqual({
      code: "commander.unknownCommand",
      exitCode: 1,
      message: "error: unknown command 'chek'\n(Did you mean check?)",
    });
    expect(beforeEachRun).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("never suggests an old name hidden under the group", async () => {
    const generateOnce = op(["types", "generate"], {
      command: ["types", "gen"],
    });
    const { program } = built([generateOnce, TYPES_CHECK]);
    const refused = await refusedWords(program, ["types", "ge"]);
    expect(refused.code).toBe("commander.unknownCommand");
    expect(refused.message).toBe("error: unknown command 'ge'");
  });

  it("is refused under a group two words deep", async () => {
    const { program } = built([WORKFLOWS_GET, WAITING_LIST]);
    expect(
      await refusedWords(program, ["workflows", "waiting", "lst"])
    ).toEqual({
      code: "commander.unknownCommand",
      exitCode: 1,
      message: "error: unknown command 'lst'\n(Did you mean list?)",
    });
  });

  it("is refused with no suggestion where no subcommand is near", async () => {
    const { program } = built([TYPES_GENERATE, TYPES_CHECK]);
    expect((await refusedWords(program, ["types", "zzzzzz"])).message).toBe(
      "error: unknown command 'zzzzzz'"
    );
  });

  it("never brings an old name up as a suggestion", async () => {
    const { program } = built([MIGRATIONS_CREATE, PLUGINS_SYNC]);
    const top = await refusedWords(program, ["migrate:creat"]);
    expect(top.code).toBe("commander.unknownCommand");
    expect(top.message).not.toContain("migrate:create");
    const grouped = await refusedWords(program, ["plugins", "instal"]);
    expect(grouped.code).toBe("commander.unknownCommand");
    expect(grouped.message).not.toContain("install");
  });
});
