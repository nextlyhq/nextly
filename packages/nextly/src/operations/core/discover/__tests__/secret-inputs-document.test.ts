/**
 * The commands document marks an operation's secret inputs, with the flag and the variable each is
 * read from, and its examples show a secret as read from standard input, never as a value: an
 * example is copied, and a key typed where one was shown reaches shell history.
 *
 * What separates a correct entry from a plausible broken one: a secret field listed like any other
 * (an agent then passes it as a flag), and an example carrying the declared value.
 */
import Ajv2020 from "ajv/dist/2020";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { addInputFlags } from "../../../../cli/render/input-flags";
import { writeOperation } from "../../../__tests__/fixtures";
import { assembleOperationList } from "../../../list";
import {
  commandsDocumentJsonSchema,
  operationEntry,
  type CommandEntry,
} from "../document";

const EXAMPLE_VALUE = "EXAMPLE-VALUE-NOT-A-KEY";

async function entry() {
  const list = await assembleOperationList({
    core: [
      writeOperation({
        id: "widgets.keys-save",
        command: ["widgets", "keys-save"],
        input: z.object({ provider: z.string(), key: z.string() }),
        output: z.object({ saved: z.boolean() }),
        examples: [
          {
            summary: "Save a key",
            input: { provider: "openai", key: EXAMPLE_VALUE },
          },
        ],
        secretInputs: [{ field: "key", env: "WIDGETS_KEY" }],
      }),
    ],
  });
  const op = list.byId("widgets.keys-save");
  if (op === undefined) throw new Error("not listed");
  return operationOf(operationEntry(op));
}

/** `entry` as an operation's entry, the only kind that carries secret inputs. */
function operationOf(entry: CommandEntry) {
  if (entry.kind !== "operation") throw new Error("not an operation entry");
  return entry;
}

describe("a secret input in the commands document", () => {
  it("is marked, with the flag and the variable it is read from", async () => {
    expect((await entry()).secretInputs).toEqual([
      { field: "key", stdinFlag: "--key-stdin", env: "WIDGETS_KEY" },
    ]);
  });

  it("names the very flag the command line declares, for a field no flag can carry", async () => {
    const list = await assembleOperationList({
      core: [
        writeOperation({
          id: "widgets.tokens-save",
          command: ["widgets", "tokens-save"],
          input: z.object({ api_key: z.string() }),
          output: z.object({ saved: z.boolean() }),
          examples: [{ summary: "Save a token", input: { api_key: "x" } }],
          secretInputs: [{ field: "api_key", env: "WIDGETS_TOKEN" }],
        }),
      ],
    });
    const op = list.byId("widgets.tokens-save");
    if (op === undefined) throw new Error("not listed");
    const command = new Command("tokens-save");
    addInputFlags(command, op);
    const declared = command.options
      .map(option => option.long)
      .filter(flag => flag?.endsWith("-stdin"));
    expect(declared).toEqual(["--secret-stdin"]);
    expect(operationOf(operationEntry(op)).secretInputs).toEqual([
      { field: "api_key", stdinFlag: "--secret-stdin", env: "WIDGETS_TOKEN" },
    ]);
  });

  it("is shown in an example as read from standard input, never as a value", async () => {
    const shown = await entry();
    expect(JSON.stringify(shown.examples)).not.toContain(EXAMPLE_VALUE);
    expect(shown.examples[0]?.input).toEqual({
      provider: "openai",
      key: "<from standard input: --key-stdin, or WIDGETS_KEY>",
    });
  });

  it("keeps the entry valid against the document's JSON Schema", async () => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const schema = commandsDocumentJsonSchema() as {
      $defs?: Record<string, unknown>;
    };
    const validate = ajv.compile(schema as object);
    const document = {
      schema: "nextly.commands/1",
      nextly: { version: "0.0.0" },
      scope: { kind: "outside-project" },
      commands: [await entry()],
    };
    // Only the entry's own shape is at stake here; the rest is the fixture's.
    const errors = validate(document)
      ? []
      : (validate.errors ?? []).filter(error =>
          error.instancePath.startsWith("/commands/0")
        );
    expect(errors).toEqual([]);
  });
});
