/**
 * The commands document marks an operation's secret inputs, with the flag and the variable each is
 * read from, and its examples show a secret as read from standard input, never as a value: an
 * example is copied, and a key typed where one was shown reaches shell history.
 *
 * What separates a correct entry from a plausible broken one: a secret field listed like any other
 * (an agent then passes it as a flag), and an example carrying the declared value.
 */
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { writeOperation } from "../../../__tests__/fixtures";
import { assembleOperationList } from "../../../list";
import { commandsDocumentJsonSchema, operationEntry } from "../document";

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
  return operationEntry(op);
}

describe("a secret input in the commands document", () => {
  it("is marked, with the flag and the variable it is read from", async () => {
    expect((await entry()).secretInputs).toEqual([
      { field: "key", stdinFlag: "--key-stdin", env: "WIDGETS_KEY" },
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
