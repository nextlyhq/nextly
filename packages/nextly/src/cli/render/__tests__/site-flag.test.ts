/**
 * `--site <name>` is a global option the builder adds once. A command built from an operation on
 * the site door takes it; any other command, a command registered by hand included, refuses it
 * before its action runs, with 2, naming the command and the door, so nothing is loaded.
 *
 * What would separate a correct refusal from a plausible broken one: `--site` taken and ignored
 * by a command that runs on this machine only, which would run it here while the person believed
 * it ran on the saved site; a refusal made after the runner loads; the option added twice when
 * the builder runs twice; and a check that looks at the command's words rather than at the
 * operation it runs, which an old name would slip past.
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
  const ran: { id: string; site: unknown }[] = [];
  const run: OperationRunner<BuiltOperation> = (operation, command) => {
    ran.push({ id: operation.id, site: command.optsWithGlobals().site });
  };
  const load = vi.fn(() => Promise.resolve(run));
  addOperationCommands(program, [ON_SITE, HERE_ONLY], load);
  return { program, ran, load, byHand };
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
  it("is one global option, added once however often the builder runs", () => {
    const { program } = built();
    addOperationCommands(program, [], () =>
      Promise.reject(new Error("never run"))
    );
    const site = program.options.filter(option => option.long === "--site");
    expect(site.map(option => option.description)).toEqual([SITE_HELP]);
  });

  it("runs a command whose operation is on the site door, with the site given", async () => {
    const { program, ran } = built();
    await program.parseAsync(["--site", "shop", "entries", "list"], {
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
      "--site",
      "shop",
      "migrate:status",
    ]);
    expect(refusal.exitCode).toBe(2);
    expect(load).not.toHaveBeenCalled();
  });

  it("is refused by a command registered by hand", async () => {
    const { program, byHand } = built();
    const refusal = await refusalOf(program, ["prune", "--site", "shop"]);
    expect(refusal.exitCode).toBe(2);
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
