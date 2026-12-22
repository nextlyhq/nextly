/**
 * A secret input field (an operation's `secretInputs`) is never a flag and never a `--data` key:
 * its command reads it from standard input with `--<field>-stdin`, or from the variable the
 * operation names, and refuses it in `--data` without echoing it.
 *
 * What separates a correct builder from a plausible broken one: a `--key` flag made for the field
 * like any other text field; `--data` taking the key, or refusing it with the key in the message;
 * a stdin flag that is declared but never read into the input; and the variable ignored.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import { addOperationCommands, type BuiltOperation } from "../build";
import { commandInput, type SecretSources } from "../input-flags";

/** An obviously fake key: never a real provider's. */
const FAKE_KEY = "FAKE-test-key-0000000000000000";

const SAVE: BuiltOperation = {
  id: "widgets.keys-save",
  version: 1,
  command: ["widgets", "keys-save"],
  summary: "Save a widget key",
  doors: ["local"],
  exitCodes: [],
  dryRun: false,
  long: false,
  input: z.object({ provider: z.string(), key: z.string() }),
  secretInputs: [{ field: "key", env: "WIDGETS_KEY" }],
};

/** A program with `SAVE` built onto it; each run hands back its input, read from `sources`. */
function built(sources: SecretSources) {
  const program = new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
  const given: unknown[] = [];
  const thrown: unknown[] = [];
  addOperationCommands(program, [SAVE], () =>
    Promise.resolve((_operation: BuiltOperation, command: Command) => {
      try {
        given.push(commandInput(command, sources));
      } catch (error) {
        thrown.push(error);
      }
    })
  );
  return { program, given, thrown };
}

const command = (program: Command) =>
  program.commands
    .find(c => c.name() === "widgets")
    ?.commands.find(c => c.name() === "keys-save");

const run = (program: Command, args: string[]) =>
  program.parseAsync(["widgets", "keys-save", ...args], { from: "user" });

describe("a secret input field's flags", () => {
  it("are no flag of its own, only --key-stdin, beside a flag for each other field", () => {
    const { program } = built({ stdin: () => "", env: {} });
    const flags = command(program)?.options.map(o => o.long) ?? [];
    expect(flags).toContain("--provider");
    expect(flags).toContain("--key-stdin");
    expect(flags).not.toContain("--key");
  });

  it("refuse --key as a flag the command doesn't know", async () => {
    const { program, given } = built({ stdin: () => "", env: {} });
    await expect(
      run(program, ["--provider", "openai", "--key", FAKE_KEY])
    ).rejects.toMatchObject({ code: "commander.unknownOption" });
    expect(given).toEqual([]);
  });

  it("refuse the field in --data, naming where to give it and never what was given", async () => {
    const { program, given, thrown } = built({ stdin: () => "", env: {} });
    await run(program, [
      "--data",
      JSON.stringify({ provider: "openai", key: FAKE_KEY }),
    ]);
    expect(given).toEqual([]);
    const error = thrown[0];
    expect(NextlyError.is(error)).toBe(true);
    if (!NextlyError.is(error)) return;
    expect(error.publicMessage).toContain("--key-stdin");
    expect(error.publicMessage).toContain("WIDGETS_KEY");
    const everything = JSON.stringify({
      message: error.publicMessage,
      log: error.logContext,
    });
    expect(everything).not.toContain(FAKE_KEY);
    expect(everything).not.toContain(FAKE_KEY.slice(-8));
  });

  it("read the field from standard input with --key-stdin, less one trailing line ending", async () => {
    const { program, given } = built({
      stdin: () => `${FAKE_KEY}\n`,
      env: {},
    });
    await run(program, ["--provider", "openai", "--key-stdin"]);
    expect(given).toEqual([{ provider: "openai", key: FAKE_KEY }]);
  });

  it("read the field from the operation's variable where no stdin flag is given", async () => {
    const { program, given } = built({
      stdin: () => {
        throw new Error("standard input is not read without --key-stdin");
      },
      env: { WIDGETS_KEY: FAKE_KEY },
    });
    await run(program, ["--provider", "openai"]);
    expect(given).toEqual([{ provider: "openai", key: FAKE_KEY }]);
  });
});
