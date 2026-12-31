/**
 * `--site <name>` is taken by every command built from the list, after its words. One built from
 * an operation on the site door runs with it; any other built command refuses it before its
 * action runs, with 2, naming the command and the door, so nothing is loaded. A command
 * registered by hand is left to the options it declares, its own `--site` included.
 *
 * What would separate a correct refusal from a plausible broken one: `--site` taken and ignored
 * by a command that runs on this machine only, which would run it here while the person believed
 * it ran on the saved site; a refusal made after the runner loads; the option added twice when
 * the builder runs twice; a check that looks at the command's words rather than at the
 * operation it runs, which an old name would slip past; and a program-wide option, which takes
 * the value of a hand-registered command's own `--site`.
 */
import { Command, CommanderError } from "commander";
import { describe, expect, it, vi } from "vitest";

import {
  addOperationCommands,
  type BuiltOperation,
  type OperationRunner,
} from "../build";
import { SITE_HELP } from "../site-flag";

/** An operation with `words` on `doors`, declaring nothing that adds a flag. */
function op(
  words: string[],
  doors: BuiltOperation["doors"],
  more: Partial<BuiltOperation> = {}
): BuiltOperation {
  return {
    id: words.join("."),
    version: 1,
    command: words,
    summary: `Run ${words.join(" ")}`,
    doors,
    exitCodes: [],
    dryRun: false,
    long: false,
    ...more,
  };
}

const ON_SITE = op(["entries", "list"], ["local", "site"]);
const HERE_ONLY = op(["migrations", "status"], ["local", "deploy"], {
  aliases: [
    {
      command: ["migrate:status"],
      addedIn: "0.0.2-alpha.90",
      removableFrom: "0.1.0",
    },
  ],
});

/** A program with the two operations built onto it and one command registered by hand. */
function built() {
  const program = new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
  const byHand = vi.fn();
  program.command("prune").action(byHand);
  // A command registered by hand with a `--site` of its own, as `generate:widget` has.
  const widget = vi.fn();
  program
    .command("widget")
    .argument("<name>")
    .option("--site", "Generate into the site")
    .action((name: string, options: { site?: boolean }) =>
      widget(name, options.site)
    );
  const ran: { id: string; site: unknown }[] = [];
  const run: OperationRunner<BuiltOperation> = (operation, command) => {
    ran.push({ id: operation.id, site: command.optsWithGlobals().site });
  };
  const load = vi.fn(() => Promise.resolve(run));
  addOperationCommands(program, [ON_SITE, HERE_ONLY], load);
  return { program, ran, load, byHand, widget };
}

/** The refusal `words` meet, as Commander reports it. */
async function refusalOf(
  program: Command,
  words: string[]
): Promise<CommanderError> {
  try {
    await program.parseAsync(words, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error;
    throw error;
  }
  throw new Error(`${words.join(" ")} was not refused`);
}

describe("--site", () => {
  it("is an option of each built command, once however often the builder runs, and not the program's", () => {
    const { program } = built();
    addOperationCommands(program, [], () =>
      Promise.reject(new Error("never run"))
    );
    const siteOf = (command: Command) =>
      command.options
        .filter(option => option.long === "--site")
        .map(option => option.description);
    expect(siteOf(program)).toEqual([]);
    const entries = program.commands.find(c => c.name() === "entries");
    const list = entries?.commands.find(c => c.name() === "list");
    expect(list === undefined ? [] : siteOf(list)).toEqual([SITE_HELP]);
  });

  it("runs a command whose operation is on the site door, with the site given", async () => {
    const { program, ran } = built();
    await program.parseAsync(["entries", "list", "--site", "shop"], {
      from: "user",
    });
    expect(ran).toEqual([{ id: "entries.list", site: "shop" }]);
  });

  it("is refused by a command whose operation is not, before anything loads", async () => {
    const { program, ran, load } = built();
    const refusal = await refusalOf(program, [
      "migrations",
      "status",
      "--site",
      "shop",
    ]);
    expect(refusal.exitCode).toBe(2);
    expect(refusal.message).toBe(
      'error: "nextly migrations status" does not run on a saved site: it is not on the site door, so it cannot take --site.'
    );
    expect(load).not.toHaveBeenCalled();
    expect(ran).toEqual([]);
  });

  it("is refused under that command's old name too", async () => {
    const { program, load } = built();
    const refusal = await refusalOf(program, [
      "migrate:status",
      "--site",
      "shop",
    ]);
    expect(refusal.exitCode).toBe(2);
    expect(load).not.toHaveBeenCalled();
  });

  it("leaves a command registered by hand its own --site", async () => {
    const { program, widget } = built();
    await program.parseAsync(["widget", "open-orders", "--site"], {
      from: "user",
    });
    expect(widget).toHaveBeenCalledWith("open-orders", true);
  });

  it("is unknown to a command registered by hand without one", async () => {
    const { program, byHand } = built();
    const refusal = await refusalOf(program, ["prune", "--site", "shop"]);
    expect(refusal.code).toBe("commander.unknownOption");
    expect(byHand).not.toHaveBeenCalled();
  });

  it("left out, refuses nothing (the control)", async () => {
    const { program, ran, byHand } = built();
    await program.parseAsync(["migrations", "status"], { from: "user" });
    await program.parseAsync(["prune"], { from: "user" });
    expect(ran).toEqual([{ id: "migrations.status", site: undefined }]);
    expect(byHand).toHaveBeenCalledTimes(1);
  });
});
