/**
 * No command exists that is not an operation on the list, and every operation
 * the person's machine may run has a command.
 *
 * The walk reads the program as a shell gets it, every command and alias
 * included, core's list built onto it by the program itself. A command is accounted for when
 * the builder recorded the operation it runs, when it is a group that only
 * leads to other commands, or when it is on the fixed list of commands still
 * registered by hand. That list must equal what is registered by hand today,
 * so each command that moves onto the operation list takes its line out here,
 * and the last one to move deletes the list.
 *
 * What would separate a correct walk from a plausible broken one: aliases left
 * out, so an old spelling registered by hand passes unseen; a walk that never
 * reaches a nested command; a hand list allowed to hold more than is
 * registered, so it never has to shrink; and a local operation the builder
 * skipped, which would leave the person with no command for it. Core's list is
 * empty today, so the last two are shown on fixtures.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";

import type { OperationDefinition } from "../../operations/definition";
import { CORE_OPERATIONS } from "../../operations/core";
import { createProgram } from "../program";
import { addOperationCommands, builtOperationOf } from "../render/build";

/**
 * The commands still registered by hand, by the words that reach them, each
 * alias on a line of its own. A task that moves a command onto the operation
 * list removes its lines.
 */
const REGISTERED_BY_HAND: readonly string[] = [
  "add",
  // Writes the coding tools' project files and adds a package on this machine, and reaches no
  // database, so it runs no operation's run path; its ID is `agents.setup`. Its group answers
  // to its singular too.
  "agent setup",
  "agents setup",
  // Moves onto the list once an operation's run can end with its result and
  // exit 2, as a test whose checks failed does; it keeps the ID `ai.test`.
  "ai test",
  // Each runs more than one operation, or reads core's AI status beside the AI package's
  // settings, so neither is one operation; their IDs are `ai.setup` and `ai.status`.
  "ai setup",
  "ai status",
  "build",
  "codemods run",
  "db:sync",
  "events abandon",
  "events report",
  "generate:manifest",
  "generate:schema",
  "generate:types",
  "generate:widget",
  "i18n:convert-zoned-dates",
  "i18n:restore",
  "init",
  "login",
  "logout",
  // A server for coding tools that serves many operations over one connection, so not one.
  "mcp",
  "media make-thumbnails",
  "media move-uploads",
  "media orphans",
  "media reindex-usage",
  "media remove-sizes",
  "migrate",
  "migrate:baseline",
  "migrate:check",
  "migrate:create",
  "migrate:down",
  "migrate:field-groups",
  "migrate:fresh",
  "migrate:resolve",
  "migrate:status",
  "permissions:cleanup",
  // Sends several operations in one call, so not one operation itself.
  "plan run",
  "plugins add",
  "plugins install",
  "plugins uninstall",
  // Moves onto the list with `plugins add`, whose plan and apply it runs.
  "plugins update",
  "prune",
  "repair-columns",
  "setup token",
  "setup-token",
  "sync",
  // Judged per collection by the trash, which needs a permission named from the collection each
  // run reaches; they move onto the list with the per-collection operations.
  "trash empty",
  "trash list",
  "trash restore",
  "users create",
  "users create-admin",
  "users:clear-plaintext-passwords",
  "users:create-admin",
  // Answers from the program alone, as `--version` does: through the run path it would read the
  // environment files and load the runner first.
  "version",
  "webhooks:prune",
  "whoami",
  "workflow:move-stranded",
  "workflow:stranded",
];

/** A runner no walk may load: the walk only reads the program. */
const neverRun = () => Promise.reject(new Error("the walk ran a command"));

/** Every command `parent` leads to, once under each name and alias. */
function commandsOf(
  parent: Command,
  before: readonly string[] = []
): { words: string; command: Command }[] {
  return parent.commands.flatMap(command =>
    [command.name(), ...command.aliases()].flatMap(word => {
      const words = [...before, word];
      return [
        { words: words.join(" "), command },
        ...commandsOf(command, words),
      ];
    })
  );
}

/** A command that leads to others and runs no operation of its own. */
function isGroup(command: Command): boolean {
  return command.commands.length > 0 && builtOperationOf(command) === undefined;
}

/** The commands no operation runs that are not groups: today's hand registrations. */
function byHand(program: Command): string[] {
  return commandsOf(program)
    .filter(
      ({ command }) =>
        builtOperationOf(command) === undefined && !isGroup(command)
    )
    .map(({ words }) => words)
    .sort();
}

/** Each operation in `operations` on the local door that no command of `program` runs. */
function localWithoutCommand(
  program: Command,
  operations: readonly Pick<OperationDefinition, "id" | "doors">[]
): string[] {
  const run = new Set(
    commandsOf(program).map(({ command }) => builtOperationOf(command)?.id)
  );
  return operations
    .filter(op => op.doors.includes("local") && !run.has(op.id))
    .map(op => op.id);
}

/** The real program, which builds core's list onto itself. */
function builtProgram(): Command {
  return createProgram();
}

describe("the program as built today", () => {
  it("has no command but an operation, a group, or one still registered by hand", () => {
    expect(byHand(builtProgram())).toEqual([...REGISTERED_BY_HAND].sort());
  });

  it("has a command for every operation on the local door", () => {
    expect(localWithoutCommand(builtProgram(), CORE_OPERATIONS)).toEqual([]);
  });
});

describe("the walk", () => {
  /** A small program: one hand command with an alias under a group, and one operation. */
  function fixture(): Command {
    const program = new Command().name("nextly");
    program
      .command("media")
      .command("orphans")
      .alias("orphan")
      .action(() => {});
    addOperationCommands(
      program,
      [
        {
          id: "widgets.new",
          version: 1,
          command: ["widgets", "new"],
          summary: "New widget",
          doors: ["local"],
          exitCodes: [],
          dryRun: false,
          long: false,
        },
      ],
      neverRun
    );
    return program;
  }

  it("finds a nested hand command under each of its names, and passes groups and operations", () => {
    expect(byHand(fixture())).toEqual(["media orphan", "media orphans"]);
  });

  it("names a local operation no command runs", () => {
    expect(
      localWithoutCommand(fixture(), [
        { id: "widgets.new", doors: ["local"] },
        { id: "widgets.delete", doors: ["local"] },
        { id: "widgets.share", doors: ["chat"] },
      ])
    ).toEqual(["widgets.delete"]);
  });
});
