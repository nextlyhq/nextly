/**
 * The name a run is recorded under, read from the real program: every
 * command the CLI registers by hand is named as registered and passes the
 * catalog's own check, an alias is named by the command it stands for, the
 * words typed only ever choose among names the program declares, and a
 * command the list builds is reduced to its generic shape.
 */
import { USAGE_EVENTS } from "@nextlyhq/telemetry";
import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import type { OperationSource } from "../../../operations/definition";
import { createProgram } from "../../program";
import { addOperationCommands, type BuiltOperation } from "../../render/build";
import { usageNameOf } from "../../render/names";
import { commandReached, runNameOf } from "../command-name";

const COMMAND = new RegExp(USAGE_EVENTS.command_run.required.command.pattern);

/** Every command under `command` that runs an action. */
function leaves(command: Command): Command[] {
  return command.commands.flatMap(child =>
    child.commands.length > 0 ? [child, ...leaves(child)] : [child]
  );
}

/** The name `words` typed are recorded under. */
function nameOf(program: Command, words: string[]) {
  const reached = commandReached(program, words);
  return runNameOf(reached.command, reached);
}

describe("a command registered by hand", () => {
  it("is named by its words as registered, which the catalog accepts", () => {
    const program = createProgram();
    const names = leaves(program).map(command => {
      const words: string[] = [];
      for (let at: Command | null = command; at?.parent; at = at.parent) {
        words.unshift(at.name());
      }
      return nameOf(program, words).command;
    });
    // The population: the program registers dozens of commands.
    expect(names.length).toBeGreaterThan(40);
    for (const name of names) expect(name).toMatch(COMMAND);
    expect(names).toContain("migrate:status");
    expect(names).toContain("plugins list");
  });

  it("passes over options and the values they take", () => {
    const program = createProgram();
    expect(
      nameOf(program, ["--cwd", "migrate", "--verbose", "migrate:status"])
    ).toEqual({ command: "migrate:status", alias: false });
    expect(nameOf(program, ["--cwd=/x", "plugins", "list", "--json"])).toEqual({
      command: "plugins list",
      alias: false,
    });
  });

  it("names an alias by the command it stands for", () => {
    expect(nameOf(createProgram(), ["sync", "--dry-run"])).toEqual({
      command: "db:sync",
      alias: true,
    });
  });

  it("is named, not the argument after it", () => {
    expect(nameOf(createProgram(), ["migrate:create", "add_secret"])).toEqual({
      command: "migrate:create",
      alias: false,
    });
  });

  it("reaches no command from a word no command has", () => {
    expect(nameOf(createProgram(), ["migrat"])).toEqual({
      command: "unknown",
      alias: false,
    });
  });
});

describe("a command the operation list builds", () => {
  const MARKER = "zqprivatemarker";
  function op(
    command: string[],
    extra: Partial<BuiltOperation & { source: OperationSource }> = {}
  ): BuiltOperation {
    return {
      id: command.join("."),
      version: 1,
      command,
      summary: "Run it",
      doors: ["local"],
      exitCodes: [],
      dryRun: false,
      long: false,
      ...extra,
    };
  }
  function program(): Command {
    const built = createProgram();
    addOperationCommands(
      built,
      [
        op(["content", MARKER, "create"]),
        op(["seo", "audit"], {
          source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
        }),
        op([MARKER, "list"], {
          source: { kind: "plugin", name: `@acme/${MARKER}` },
        }),
        op(["agents", "list"], {
          aliases: [
            {
              command: ["agents:list"],
              addedIn: "0.0.1",
              removableFrom: "9.9.9",
            },
          ],
        }),
      ],
      () => Promise.resolve(() => undefined)
    );
    return built;
  }

  it("is reduced to its generic shape, never a name a project chose", () => {
    const built = program();
    expect(nameOf(built, ["content", MARKER, "create"]).command).toBe(
      "content create"
    );
    expect(nameOf(built, ["seo", "audit"]).command).toBe(
      "@nextlyhq/plugin-seo"
    );
    expect(nameOf(built, [MARKER, "list"]).command).toBe("plugin command");
  });

  it("is named by its new name, with the alias flag, under an old name or a singular", () => {
    const built = program();
    expect(nameOf(built, ["agents", "list"])).toEqual({
      command: "agents list",
      alias: false,
    });
    expect(nameOf(built, ["agents:list"])).toEqual({
      command: "agents list",
      alias: true,
    });
    expect(nameOf(built, ["agent", "list"])).toEqual({
      command: "agents list",
      alias: true,
    });
  });
});

describe("the generic name of an operation", () => {
  it("is a Nextly plugin's package name, and nothing else's", () => {
    expect(
      usageNameOf({
        command: ["seo", "audit"],
        source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
      })
    ).toBe("@nextlyhq/plugin-seo");
    for (const name of ["@acme/seo", "nextly-seo", "@nextlyhq/Odd_Name"]) {
      expect(
        usageNameOf({
          command: ["seo", "audit"],
          source: { kind: "plugin", name },
        })
      ).toBe("plugin command");
    }
  });

  it("is a content command's verb, never its slug", () => {
    expect(usageNameOf({ command: ["content", "posts", "list"] })).toBe(
      "content list"
    );
    // A collection's own command leads with the slug, a name the project chose.
    expect(
      usageNameOf({ id: "content.list", command: ["secret-plans", "list"] })
    ).toBe("content list");
  });

  it("is a core command's own words", () => {
    expect(
      usageNameOf({ command: ["schema", "pull"], source: { kind: "core" } })
    ).toBe("schema pull");
  });
});
