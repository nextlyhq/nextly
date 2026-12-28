/**
 * A misspelt flag or command is refused with exit 1 and the nearest spelling
 * suggested, on every command the program defines, with the same pointer to
 * `--help` and the same sorted help as the program itself: a command attached
 * after it was built takes the program's settings too.
 *
 * Every case is parsed in-process with Commander's exit turned into a throw, so
 * no action runs and nothing is loaded.
 */
import { CommanderError, type Command } from "commander";
import { describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../config";
import { CORE_OPERATIONS } from "../../operations/core";
import { takenNouns } from "../../operations/core/content/taken-nouns";
import {
  contentEntities,
  contentViews,
  type ContentView,
} from "../../operations/core/content/views";
import { createProgram } from "../program";

import { commandAt, commandPaths } from "./helpers/answer-only-invocations";

const HELP_HINT = "(use --help for available options)";

/** The program, every command throwing instead of exiting, and what it printed. */
function quietProgram(views: readonly ContentView[] = []): {
  program: Command;
  printed: () => string;
} {
  const program = createProgram({ views });
  let printed = "";
  const capture = (command: Command): void => {
    command.exitOverride().configureOutput({
      writeOut: text => {
        printed += text;
      },
      writeErr: text => {
        printed += text;
      },
    });
    command.commands.forEach(capture);
  };
  capture(program);
  return { program, printed: () => printed };
}

/** `nextly <args>`: the exit code Commander ended on, and what it printed. */
async function refused(
  args: string[],
  views: readonly ContentView[] = []
): Promise<{ exitCode: number; printed: string }> {
  const { program, printed } = quietProgram(views);
  try {
    await program.parseAsync(args, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      return { exitCode: error.exitCode, printed: printed() };
    }
    throw error;
  }
  throw new Error(`nextly ${args.join(" ")} was not refused`);
}

/** `word` with one letter from its middle left out: one edit from it. */
function misspelt(word: string): string {
  const at = Math.floor(word.length / 2);
  return word.slice(0, at) + word.slice(at + 1);
}

const program = createProgram();
const paths = commandPaths(program);

/**
 * The commands a misspelling may be suggested for: those shown in their parent's help. An old
 * name is hidden from help and never suggested, so its misspelling suggests the command shown.
 */
const shownPaths = paths.filter(path => {
  const parent =
    path.length === 1 ? program : commandAt(program, path.slice(0, -1));
  return parent
    .createHelp()
    .visibleCommands(parent)
    .includes(commandAt(program, path));
});

/**
 * The names a refusal of the unknown command `typed` suggests, in order: the one of
 * `(Did you mean <name>?)`, or each of `(Did you mean one of <a>, <b>?)`. None where the refusal
 * names no command typed so.
 */
function suggestedFor(printed: string, typed: string): string[] {
  const found = new RegExp(
    `error: unknown command '${typed}'\\n\\(Did you mean (?:one of )?([^?]+)\\?\\)`
  ).exec(printed);
  return found?.[1] === undefined ? [] : found[1].split(", ");
}

/**
 * The names a refusal of the command at `path`, misspelt, may suggest: its own and its aliases (a
 * plural group also answers to its singular), sorted. The misspelt name is one edit from its own,
 * so it may be as near to an alias, or to a sibling's name (`ad` is one edit from `add` and from
 * `ai`), which is then suggested beside it; anything further is another command.
 */
function namesOf(path: string[]): string[] {
  const command = commandAt(program, path);
  const typed = misspelt(path.at(-1) ?? "");
  const parent =
    path.length > 1 ? commandAt(program, path.slice(0, -1)) : program;
  const siblings = parent.commands
    .filter(other => other !== command)
    .flatMap(other => [other.name(), ...other.aliases()])
    .filter(name => within(typed, name, 1));
  return [
    ...[command.name(), ...command.aliases()].filter(
      name => name === command.name() || within(typed, name, 1)
    ),
    ...siblings,
  ].sort();
}

/** Whether `a` and `b` are at most `edits` single-character edits apart. */
function within(a: string, b: string, edits: number): boolean {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j] ?? 0;
      row[j] = Math.min(
        above + 1,
        (row[j - 1] ?? 0) + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      diagonal = above;
    }
  }
  return (row[b.length] ?? Number.POSITIVE_INFINITY) <= edits;
}

/**
 * What `path` cannot run without: a value for each required argument and
 * mandatory option. Commander refuses their absence before an unknown option,
 * so a case without them would never reach the option it misspells.
 */
function requiredOf(path: string[]): string[] {
  const command = commandAt(program, path);
  return [
    ...command.registeredArguments
      .filter(argument => argument.required)
      .map(() => "x"),
    ...command.options.flatMap(option =>
      option.mandatory && option.long !== undefined ? [option.long, "x"] : []
    ),
  ];
}

/**
 * The flag each command is given misspelt: its first visible long option of
 * its own, or a global one for a command that declares none.
 */
function flagOf(path: string[]): string {
  const command = commandAt(program, path);
  const own = command
    .createHelp()
    .visibleOptions(command)
    .map(option => option.long)
    .find(long => long !== undefined && long !== "--help");
  return own ?? "--verbose";
}

describe("a misspelt flag", () => {
  it("is read from a command list that is there", () => {
    expect(paths.length).toBeGreaterThan(30);
  });

  it.each(paths.map(path => [path.join(" "), path] as const))(
    "nextly %s: refused, exit 1, the nearest flag suggested",
    async (_name, path) => {
      const flag = flagOf(path);
      const { exitCode, printed } = await refused([
        ...path,
        ...requiredOf(path),
        misspelt(flag),
      ]);
      expect(exitCode).toBe(1);
      expect(printed).toContain(
        `error: unknown option '${misspelt(flag)}'\n(Did you mean ${flag}?)`
      );
      expect(printed).toContain(HELP_HINT);
    }
  );
});

describe("a misspelt command", () => {
  it.each(shownPaths.map(path => [path.join(" "), path] as const))(
    "nextly %s, misspelt: refused, exit 1, the command suggested",
    async (_name, path) => {
      const name = path.at(-1) ?? "";
      const { exitCode, printed } = await refused([
        ...path.slice(0, -1),
        misspelt(name),
      ]);
      expect(exitCode).toBe(1);
      expect(suggestedFor(printed, misspelt(name))).toEqual(namesOf(path));
      expect(printed).toContain(HELP_HINT);
    }
  );
});

describe("a misspelt command asked for its help", () => {
  // Commander answers a help flag before it looks for the subcommand, so a
  // name the program does not define printed its parent's help, exit 0: the
  // reader saw the program's or the group's help and no word that the
  // command they asked about is missing.
  it.each(shownPaths.map(path => [path.join(" "), path] as const))(
    "nextly %s, misspelt, --help: refused, exit 1, the command suggested",
    async (_name, path) => {
      const name = path.at(-1) ?? "";
      const { exitCode, printed } = await refused([
        ...path.slice(0, -1),
        misspelt(name),
        "--help",
      ]);
      expect(exitCode).toBe(1);
      expect(suggestedFor(printed, misspelt(name))).toEqual(namesOf(path));
      // The parent's help is not printed beside the refusal.
      expect(printed).not.toContain("Usage:");
    }
  );

  it.each([
    // A group the release does not define, with a subcommand under it.
    [["no-such-group", "abandon", "--help"], "no-such-group"],
    // A subcommand a group does not define.
    [["plugins", "no-such-command", "--help"], "no-such-command"],
    [["events", "no-such-command", "-h"], "no-such-command"],
  ] as const)("nextly %j: refused as unknown", async (args, unknown) => {
    const { exitCode, printed } = await refused([...args]);
    expect(exitCode).toBe(1);
    expect(printed).toContain(`error: unknown command '${unknown}'`);
    expect(printed).not.toContain("Usage:");
  });

  it("still answers a group's own --help, and a subcommand's", async () => {
    // The control: a defined name is answered with its own help.
    for (const [args, usage] of [
      [["plugins", "--help"], "Usage: nextly plugins [options] [command]"],
      [["plugins", "add", "--help"], "Usage: nextly plugins add [options]"],
      [["events", "abandon", "--help"], "Usage: nextly events abandon"],
      [["--help"], "Usage: nextly [options] [command]"],
    ] as const) {
      const { program, printed } = quietProgram();
      await expect(
        program.parseAsync([...args], { from: "user" })
      ).rejects.toMatchObject({ exitCode: 0, code: "commander.helpDisplayed" });
      expect(printed()).toContain(usage);
    }
  });
});

describe("a misspelt collection or Single of the project", () => {
  const fields = [text({ name: "title" })];
  const views = contentViews(
    contentEntities({
      collections: [
        defineCollection({ slug: "posts", fields }),
        defineCollection({ slug: "menu-items", fields }),
        defineCollection({ slug: "jobs", fields }),
        defineCollection({ slug: "events", fields }),
        defineCollection({ slug: "event", fields }),
      ],
      singles: [defineSingle({ slug: "footer", fields })],
    }),
    CORE_OPERATIONS,
    takenNouns(CORE_OPERATIONS)
  );

  it.each([
    [["post", "list"], "post", "posts"],
    [["post", "list", "--help"], "post", "posts"],
    [["menu-item", "get", "1"], "menu-item", "menu-items"],
    [["footr", "get"], "footr", "footer"],
    [["content", "psts", "list"], "psts", "posts"],
    [["posts", "lst"], "lst", "list"],
    // The singular of a core group is no name of the collection, which its own slug alone reaches.
    [["content", "job", "list"], "job", "jobs"],
    // Both words are core's at the top level, so neither collection has a command there.
    [["event", "list"], "event", "events"],
    // A misspelt command of core's still suggests core's.
    [["telemtry", "status"], "telemtry", "telemetry"],
  ] as const)(
    "nextly %j: refused, exit 1, %s being nearest to %s",
    async (args, typed, name) => {
      const { exitCode, printed } = await refused([...args], views);
      expect(exitCode).toBe(1);
      expect(suggestedFor(printed, typed)).toEqual([name]);
      expect(printed).toContain(HELP_HINT);
      expect(printed).not.toContain("Usage:");
    }
  );

  it("leaves a core group its own refusal of a verb it lacks", async () => {
    const { exitCode, printed } = await refused(["events", "list"], views);
    expect(exitCode).toBe(1);
    expect(printed).toContain("error: unknown command 'list'");
  });

  it("is suggested only where the program holds the project's own (control)", async () => {
    const { printed } = await refused(["post", "list"]);
    expect(printed).toContain("error: unknown command 'post'");
    expect(suggestedFor(printed, "post")).not.toContain("posts");
  });
});

describe("every command takes the program's settings", () => {
  it.each(paths.map(path => [path.join(" "), path] as const))(
    "nextly %s sorts its help as the program does",
    (_name, path) => {
      expect(commandAt(program, path).configureHelp()).toEqual(
        program.configureHelp()
      );
    }
  );

  it("lists a command's subcommands sorted", () => {
    const media = commandAt(program, ["media"]);
    const listed = media
      .createHelp()
      .visibleCommands(media)
      .map(command => command.name())
      .filter(name => name !== "help");
    expect(listed).toEqual([...listed].sort());
    expect(listed).toContain("reindex-usage");
  });
});
