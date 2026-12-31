/**
 * The flags that carry a built command's own input come from its input schema: `--data` and a
 * field flag per top-level field a flag can carry, typed as the schema says; none at all for an
 * input with no fields; `--data` alone for a schema that publishes no shape. A field whose flag
 * another flag already answers to is left to `--data`, and the shared flags that are input go in
 * under their own names. What a run was given comes back as one input, `--data` and the flags
 * merged.
 *
 * What separates a correct builder from a plausible broken one: `--data` on every command, taken
 * and ignored where the input has no fields; a field flag shadowing a shared or global flag, so
 * `--json` or `--limit` stops meaning what it means everywhere else; a number typed as a string,
 * which the schema then refuses; and a flag typed but never put in the input.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { addOperationCommands, type BuiltOperation } from "../build";
import { commandInput, INPUT_FLAG_HELP } from "../input-flags";

/** An operation with `words` and `input`, declaring nothing else that adds a flag unless `more` does. */
function op(
  words: string[],
  input: unknown,
  more: Partial<BuiltOperation> = {}
): BuiltOperation {
  return {
    id: words.join("."),
    version: 1,
    command: words,
    summary: `Run ${words.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
    input: input as BuiltOperation["input"],
    ...more,
  };
}

/** A schema that validates but publishes no JSON Schema of its shape. */
const OPAQUE = {
  "~standard": {
    version: 1,
    vendor: "opaque",
    validate: (value: unknown) => ({ value }),
  },
};

const CREATE = op(
  ["widgets", "create"],
  z.object({
    title: z.string(),
    count: z.number().optional(),
    featured: z.boolean().optional(),
    postId: z.string().optional(),
    tags: z.array(z.string()).optional(),
    json: z.string().optional(),
    snake_case: z.string().optional(),
  })
);
const LIST = op(
  ["widgets", "list"],
  z.object({
    limit: z.number().optional(),
    after: z.string().optional(),
    all: z.boolean().optional(),
    fields: z.array(z.string()),
  })
);
const SYNC = op(["widgets", "sync"], z.object({}));
const IMPORT = op(["widgets", "import"], OPAQUE);

/** A program with the operations built onto it; each run hands back what its input was. */
function built(operations: BuiltOperation[]) {
  const program = new Command()
    .name("nextly")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.option("--verbose", "Verbose");
  const given: Record<string, unknown>[] = [];
  addOperationCommands(program, operations, () =>
    Promise.resolve((_operation: BuiltOperation, command: Command) => {
      given.push(commandInput(command) as Record<string, unknown>);
    })
  );
  return { program, given };
}

function at(program: Command, words: readonly string[]): Command {
  let command: Command | undefined = program;
  for (const word of words) {
    command = command?.commands.find(child => child.name() === word);
  }
  if (command === undefined) throw new Error(`nothing at ${words.join(" ")}`);
  return command;
}

/** The long flags `command` shows, but `--site`, which every built command takes. */
const flagsOf = (command: Command) =>
  command.options.map(o => o.long).filter(flag => flag !== "--site");

describe("a built command's input flags", () => {
  it("are --data and a flag per field a flag can carry, never one another flag answers to", () => {
    const { program } = built([CREATE]);
    expect(flagsOf(at(program, ["widgets", "create"]))).toEqual([
      "--json",
      "--data",
      "--title",
      "--count",
      "--featured",
      "--post-id",
    ]);
    const title = at(program, ["widgets", "create"]).options.find(
      o => o.long === "--title"
    );
    expect(title?.description).toBe(INPUT_FLAG_HELP.field("title"));
  });

  it("are a list's own flags only where its input takes them", () => {
    const { program } = built([
      op(["widgets", "list"], z.object({ limit: z.number().optional() })),
    ]);
    expect(flagsOf(at(program, ["widgets", "list"]))).toEqual([
      "--json",
      "--limit",
      "--data",
    ]);
  });

  it("leave a shared flag its own meaning, the field taken from it", () => {
    const { program } = built([LIST]);
    expect(flagsOf(at(program, ["widgets", "list"]))).toEqual([
      "--json",
      "--fields",
      "--limit",
      "--after",
      "--all",
      "--data",
    ]);
  });

  it("are none for an input with no fields, so --data is refused rather than ignored", async () => {
    const { program, given } = built([SYNC]);
    expect(flagsOf(at(program, ["widgets", "sync"]))).toEqual(["--json"]);
    await expect(
      program.parseAsync(["widgets", "sync", "--data", "{}"], { from: "user" })
    ).rejects.toMatchObject({ code: "commander.unknownOption" });
    expect(given).toEqual([]);
  });

  it("are --data alone where the schema publishes no shape", () => {
    const { program } = built([IMPORT]);
    expect(flagsOf(at(program, ["widgets", "import"]))).toEqual([
      "--json",
      "--data",
    ]);
  });
});

describe("the input a run was given", () => {
  it("holds each field flag typed as its schema says, and --data beside them", async () => {
    const { program, given } = built([CREATE]);
    await program.parseAsync(
      [
        "widgets",
        "create",
        "--title",
        "Lamp",
        "--count",
        "2",
        "--featured",
        "--post-id",
        "p1",
        "--data",
        '{"tags":["a"]}',
      ],
      { from: "user" }
    );
    expect(given).toEqual([
      { title: "Lamp", count: 2, featured: true, postId: "p1", tags: ["a"] },
    ]);
  });

  it("holds the shared input flags under their own names, --fields as a list", async () => {
    const { program, given } = built([LIST]);
    await program.parseAsync(
      ["widgets", "list", "--limit", "5", "--fields", "id, title"],
      { from: "user" }
    );
    expect(given).toEqual([{ limit: 5, fields: ["id", "title"] }]);
  });

  it("refuses a number flag that is not a number before the run", async () => {
    const { program, given } = built([CREATE]);
    await expect(
      program.parseAsync(["widgets", "create", "--count", "many"], {
        from: "user",
      })
    ).rejects.toMatchObject({ code: "commander.invalidArgument" });
    expect(given).toEqual([]);
  });

  it("takes --data that is not an object as the input itself, where the schema publishes no object", async () => {
    const { program, given } = built([IMPORT]);
    await program.parseAsync(["widgets", "import", "--data", '"hello"'], {
      from: "user",
    });
    expect(given).toEqual(["hello"]);
  });

  it("gives no input at all where nothing is typed and the schema publishes no object", async () => {
    const { program, given } = built([IMPORT, SYNC]);
    await program.parseAsync(["widgets", "import"], { from: "user" });
    // The control: an object input with nothing typed is an empty object.
    await program.parseAsync(["widgets", "sync"], { from: "user" });
    expect(given).toEqual([undefined, {}]);
  });

  it("takes --data's keys unchecked where the schema publishes no shape", async () => {
    const { program, given } = built([IMPORT]);
    await program.parseAsync(
      ["widgets", "import", "--data", '{"anything":1}'],
      { from: "user" }
    );
    expect(given).toEqual([{ anything: 1 }]);
  });
});

describe("a built command's positional words", () => {
  const SAVE = op(
    ["places", "save"],
    z.object({
      placeName: z.string().describe("The name to save it under"),
      url: z.string(),
      note: z.string().optional(),
    }),
    { positional: ["placeName", "url"] }
  );

  it("are declared in order, each required and described by its field, taking no flag besides", () => {
    const { program } = built([SAVE]);
    const command = at(program, ["places", "save"]);
    expect(
      command.registeredArguments.map(argument => ({
        name: argument.name(),
        required: argument.required,
        description: argument.description,
      }))
    ).toEqual([
      {
        name: "place-name",
        required: true,
        description: "The name to save it under",
      },
      {
        name: "url",
        required: true,
        description: INPUT_FLAG_HELP.field("url"),
      },
    ]);
    expect(flagsOf(command)).toEqual(["--json", "--data", "--note"]);
  });

  it("go into the input under their fields, beside the flags", async () => {
    const { program, given } = built([SAVE]);
    await program.parseAsync(
      ["places", "save", "home", "https://example.com", "--note", "mine"],
      { from: "user" }
    );
    expect(given).toEqual([
      { placeName: "home", url: "https://example.com", note: "mine" },
    ]);
  });

  it("are refused when one is missing, before the run", async () => {
    const { program, given } = built([SAVE]);
    await expect(
      program.parseAsync(["places", "save", "home"], { from: "user" })
    ).rejects.toMatchObject({ code: "commander.missingArgument" });
    expect(given).toEqual([]);
  });

  it("are refused given in --data too, as any field given twice", async () => {
    const { program } = built([SAVE]);
    await expect(
      program.parseAsync(
        [
          "places",
          "save",
          "home",
          "https://example.com",
          "--data",
          '{"url":"x"}',
        ],
        { from: "user" }
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});
