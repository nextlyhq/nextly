/**
 * `nextly email test` takes one address from the command line, never two:
 * `--to` given twice is refused as the words are read, before the run is
 * started, so nothing can be sent. (A list in one value, `--to a,b`, reaches
 * the send and is refused there, which the operation's integration test
 * covers.)
 *
 * What separates the correct parse from a plausible broken one: a flag read
 * as its last value (the run would start with `b` alone, and send to it).
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";

import { addOperationCommands } from "../../../../cli/render/build";
import { commandInput } from "../../../../cli/render/input-flags";
import { EMAIL_OPERATIONS } from "..";

/** The program with the email operations built onto it; each run hands back its input. */
function built() {
  const program = new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
  const given: unknown[] = [];
  addOperationCommands(program, EMAIL_OPERATIONS, () =>
    Promise.resolve((_operation: unknown, command: Command) => {
      given.push(commandInput(command));
    })
  );
  return { program, given };
}

describe("email test's address on the command line", () => {
  it("takes one --to as given (control)", async () => {
    const { program, given } = built();
    await program.parseAsync(["email", "test", "--to", "a@example.com"], {
      from: "user",
    });
    expect(given).toEqual([{ to: "a@example.com" }]);
  });

  it("refuses --to given twice, and starts no run", async () => {
    const { program, given } = built();
    await expect(
      program.parseAsync(
        ["email", "test", "--to", "a@example.com", "--to", "b@example.com"],
        { from: "user" }
      )
    ).rejects.toMatchObject({ code: "commander.invalidArgument" });
    expect(given).toEqual([]);
  });
});
