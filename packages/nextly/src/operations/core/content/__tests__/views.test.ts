/**
 * The commands made for each collection and Single: which verbs each gets, under which words, and
 * that every one is a view of the one operation for its verb rather than an operation of its own.
 *
 * The write verbs are fixtures: the generator makes a command for whichever content operations it
 * is handed, so it is shown on all seven here.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { commandInput } from "../../../../cli/render/input-flags";
import { addOperationCommands } from "../../../../cli/render/build";
import { CORE_GROUP_SINGULARS } from "../../../../cli/render/names";
import {
  defineCollection,
  defineSingle,
  password,
  text,
} from "../../../../config";
import { Command } from "commander";
import { readOperation, writeOperation } from "../../../__tests__/fixtures";
import type { OperationDefinition } from "../../../definition";
import { assembleOperationList } from "../../../list";
import { CORE_OPERATIONS } from "../../index";
import { CONTENT_OPERATIONS } from "../index";
import { takenNouns } from "../taken-nouns";
import { contentEntities, contentViews, type ContentView } from "../views";

/** A write on a collection's entry or a Single, shaped as the content operations are. */
const write = (verb: string): OperationDefinition =>
  writeOperation({
    id: `content.${verb}`,
    command: ["content", verb],
    input: z.object({
      collection: z.string().optional(),
      single: z.string().optional(),
      id: z.string().optional(),
    }),
    examples: [
      { summary: "A post", input: { collection: "posts", id: "1" } },
      { summary: "The footer", input: { single: "footer" } },
    ],
    permission: {
      kind: "entity",
      action: verb as "update",
      reason: "Needs the permission on what it names.",
    },
  });

const ALL = [
  ...CONTENT_OPERATIONS,
  ...["create", "update", "delete", "publish", "unpublish"].map(write),
] as readonly OperationDefinition[];

const ENTITIES = contentEntities({
  collections: [
    defineCollection({
      slug: "posts",
      status: true,
      fields: [
        text({ name: "title" }),
        text({ name: "margin", admin: { hidden: true } }),
        text({ name: "salary", access: { read: () => false } }),
        password({ name: "pin" }),
        // Hidden with all that is in it, which none of its own fields says.
        {
          type: "group",
          admin: { hidden: true },
          fields: [text({ name: "attic" })],
        },
        { type: "group", fields: [text({ name: "porch" })] },
      ],
    }),
    defineCollection({ slug: "menu-items", fields: [text({ name: "title" })] }),
    defineCollection({ slug: "settings", fields: [text({ name: "title" })] }),
    defineCollection({ slug: "pages", fields: [text({ name: "title" })] }),
  ],
  singles: [
    defineSingle({ slug: "footer", fields: [text({ name: "text" })] }),
    defineSingle({
      slug: "site_intro",
      status: true,
      fields: [text({ name: "text" })],
    }),
  ],
});

const viewsOf = (
  operations: readonly OperationDefinition[] = ALL,
  plugins: Parameters<typeof takenNouns>[1] = []
) => contentViews(ENTITIES, operations, takenNouns(CORE_OPERATIONS, plugins));

/** The verbs under `words`, in alphabetical order. */
const verbsUnder = (views: readonly ContentView[], ...words: string[]) =>
  views
    .filter(
      ({ command }) =>
        command.length === words.length + 1 &&
        words.every((word, at) => command[at] === word)
    )
    .map(({ command }) => command.at(-1))
    .sort();

describe("the commands of each collection and Single", () => {
  it("has every verb for a collection with drafts, and no publishing without", () => {
    const views = viewsOf();
    const every = [
      "create",
      "delete",
      "describe",
      "get",
      "list",
      "publish",
      "unpublish",
      "update",
    ];
    expect(verbsUnder(views, "posts")).toEqual(every);
    expect(verbsUnder(views, "content", "posts")).toEqual(every);
    const undrafted = every.filter(verb => !verb.endsWith("publish"));
    expect(verbsUnder(views, "menu-items")).toEqual(undrafted);
    expect(verbsUnder(views, "content", "menu-items")).toEqual(undrafted);
  });

  it("reads, describes and updates a Single, and publishes one with drafts", () => {
    const views = viewsOf();
    expect(verbsUnder(views, "footer")).toEqual(["describe", "get", "update"]);
    expect(verbsUnder(views, "site_intro")).toEqual([
      "describe",
      "get",
      "publish",
      "unpublish",
      "update",
    ]);
  });

  it("makes only the commands of the operations there are", () => {
    const views = viewsOf(CORE_OPERATIONS);
    expect(verbsUnder(views, "posts")).toEqual(["describe", "get", "list"]);
    expect(verbsUnder(views, "footer")).toEqual(["describe", "get"]);
  });

  it("leaves a word of core's, and a plugin's noun, to them, and reaches the collection under content", () => {
    const plugin = (noun: string, owns: string[]) => ({
      name: "@acme/plugin",
      operations: [
        readOperation({ id: `${noun}.export`, command: [noun, "export"] }),
      ],
      owns: { collections: owns, permissions: [] },
    });
    const views = viewsOf(ALL, [plugin("menu-items", [])]);
    for (const taken of ["settings", "menu-items"]) {
      expect(verbsUnder(views, taken), taken).toEqual([]);
      expect(verbsUnder(views, "content", taken), taken).toContain("list");
    }
    // Free until something takes it, and still free where the plugin's commands are under a
    // collection of its own.
    expect(verbsUnder(views, "pages")).toContain("list");
    expect(
      verbsUnder(viewsOf(ALL, [plugin("pages", ["pages"])]), "pages")
    ).toContain("list");
    expect(verbsUnder(viewsOf(ALL, [plugin("pages", [])]), "pages")).toEqual(
      []
    );
  });

  it("is a view of the one operation for its verb, and none is on the list", async () => {
    const list = await assembleOperationList({ core: ALL });
    const ids = list.operations.map(op => op.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      CONTENT_OPERATIONS.map(({ id, toolName }) => [id, toolName])
    ).toEqual([
      ["content.list", "find_entries"],
      ["content.get", "get_entry"],
      ["content.describe", "describe_collection"],
    ]);
    for (const view of viewsOf()) {
      const verb = view.command.at(-1);
      expect(view.id).toBe(`content.${verb}`);
      const operation = ALL.find(op => op.id === view.id);
      expect(view.run).toBe(operation?.run);
      // An agent calls the operation, so a view names its tool and never one of its own.
      expect(view.toolName).toBe(operation?.toolName ?? `${verb}_content`);
      expect(list.byCommand(view.command)).toBeUndefined();
    }
  });

  it("names the one permission it needs, and gives an example its input takes", async () => {
    for (const view of viewsOf()) {
      const [slug] = Object.values(view.preset);
      const verb = view.command.at(-1);
      expect(view.permission).toEqual({
        kind: "permission",
        name: `${["list", "get", "describe"].includes(verb ?? "") ? "read" : verb}-${slug}`,
      });
      const { input } = view.examples[0];
      const parsed = await view.input["~standard"].validate(input);
      expect(parsed.issues, view.command.join(" ")).toBeUndefined();
      // The operation takes the same input with what the command puts in.
      const whole = await ALL.find(op => op.id === view.id)?.input[
        "~standard"
      ].validate({ ...(input as object), ...view.preset });
      expect(whole?.issues, view.command.join(" ")).toBeUndefined();
    }
  });

  it("names no hidden field, password or field a rule may withhold", () => {
    const views = viewsOf(CORE_OPERATIONS).filter(
      view => view.preset.collection === "posts"
    );
    const described = JSON.stringify(
      views.map(view =>
        z.toJSONSchema(view.input as z.ZodType, { io: "input" })
      )
    );
    expect(described).toMatch(
      /Return only these fields, such as [^"]*\btitle\b/
    );
    // One in a group that hides nothing is named.
    expect(described).toMatch(/such as [^"]*\bporch\b/);
    for (const name of ["margin", "salary", "pin", "attic"]) {
      expect(described).not.toContain(name);
    }
  });
});

describe("a collection's own command", () => {
  /** What a run of `nextly <args>` is given as its input. */
  async function inputOf(...args: string[]): Promise<unknown> {
    const program = new Command("nextly").exitOverride();
    program.configureOutput({ writeErr: () => {} });
    let input: unknown;
    addOperationCommands(program, [...ALL, ...viewsOf()], () =>
      Promise.resolve((_operation, command) => {
        input = commandInput(command);
      })
    );
    await program.parseAsync(["node", "nextly", ...args]);
    return input;
  }

  it("puts the collection or Single in, beside what was typed", async () => {
    expect(await inputOf("posts", "list")).toEqual({ collection: "posts" });
    expect(
      await inputOf(
        "content",
        "posts",
        "list",
        "--where",
        '{"title":{"equals":"x"}}',
        "--sort",
        "-title",
        "--fields",
        "id,title",
        "--limit",
        "5"
      )
    ).toEqual({
      collection: "posts",
      where: '{"title":{"equals":"x"}}',
      sort: "-title",
      fields: ["id", "title"],
      limit: 5,
    });
    expect(
      await inputOf("posts", "get", "42", "--rich-text", "markdown")
    ).toEqual({ collection: "posts", id: "42", richText: "markdown" });
    expect(await inputOf("site_intro", "get", "--status", "all")).toEqual({
      single: "site_intro",
      status: "all",
    });
    expect(
      await inputOf("content", "get", "7", "--collection", "posts")
    ).toEqual({ collection: "posts", id: "7" });
  });

  it("never takes another collection for its own", async () => {
    for (const args of [
      ["posts", "list", "--data", '{"collection":"pages"}'],
      ["footer", "get", "--data", '{"single":"site_intro"}'],
      ["footer", "get", "--data", '{"collection":"posts","id":"1"}'],
    ]) {
      await expect(inputOf(...args)).rejects.toMatchObject({
        code: "INVALID_INPUT",
      });
    }
    await expect(
      inputOf("posts", "list", "--collection", "pages")
    ).rejects.toMatchObject({ code: "commander.unknownOption" });
  });

  /** The program of `entities`' commands beside core's reads, and what `nextly <words>` reads. */
  function programOf(
    entities: readonly { kind: "collection" | "single"; slug: string }[]
  ) {
    const program = new Command("nextly").exitOverride().configureOutput({
      writeErr: () => {},
    });
    const seen: unknown[] = [];
    addOperationCommands(
      program,
      [
        ...CONTENT_OPERATIONS,
        ...contentViews(
          entities.map(each => ({ ...each, fields: [], drafts: false })),
          CONTENT_OPERATIONS,
          takenNouns(CORE_OPERATIONS)
        ),
      ],
      () =>
        Promise.resolve((_operation, command) => {
          seen.push(commandInput(command));
        })
    );
    const read = async (...words: string[]) => {
      await program.parseAsync(["node", "nextly", ...words]);
      return seen.pop();
    };
    return { program, read };
  }

  const collection = (slug: string) => ({ kind: "collection" as const, slug });
  const single = (slug: string) => ({ kind: "single" as const, slug });

  it.each([
    ["before", [collection("events"), collection("event")]],
    ["after", [collection("event"), collection("events")]],
  ])(
    "is each collection's own where one is declared %s the other's singular",
    async (_order, entities) => {
      const { read } = programOf(entities);
      for (const slug of ["events", "event"]) {
        expect(await read("content", slug, "list")).toEqual({
          collection: slug,
        });
        expect(await read("content", slug, "get", "7")).toEqual({
          collection: slug,
          id: "7",
        });
      }
    }
  );

  it("is the Single's own beside a collection of its plural", async () => {
    const { read } = programOf([collection("events"), single("event")]);
    expect(await read("content", "event", "get")).toEqual({ single: "event" });
    expect(await read("content", "events", "get", "7")).toEqual({
      collection: "events",
      id: "7",
    });
  });

  // From the table itself, so a pair core adds is held too. A group with no
  // singular (`versions`, since `nextly version` is the CLI's version) has no
  // pair to hold.
  it.each(
    Object.entries(CORE_GROUP_SINGULARS).flatMap(([plural, singular]) =>
      singular === null ? [] : [[plural, singular] as const]
    )
  )(
    "is under %s alone, never its singular %s, which another may be called",
    async (plural, singular) => {
      const alone = programOf([collection(plural)]);
      const group = alone.program.commands
        .find(each => each.name() === "content")
        ?.commands.find(each => each.name() === plural);
      expect(group?.aliases()).toEqual([]);
      await expect(
        alone.read("content", singular, "list")
      ).rejects.toMatchObject({ code: "commander.unknownCommand" });

      const both = programOf([collection(plural), collection(singular)]);
      expect(await both.read("content", singular, "list")).toEqual({
        collection: singular,
      });
      expect(await both.read("content", plural, "list")).toEqual({
        collection: plural,
      });
    }
  );

  it("is reached under content whatever the collection is called", async () => {
    const program = new Command("nextly").exitOverride();
    const seen: unknown[] = [];
    const named = ["list", "get", "help", "content", "jobs"].map(slug => ({
      kind: "collection" as const,
      slug,
      fields: [],
      drafts: false,
    }));
    addOperationCommands(
      program,
      [
        ...CONTENT_OPERATIONS,
        ...contentViews(named, CONTENT_OPERATIONS, takenNouns(CORE_OPERATIONS)),
      ],
      () =>
        Promise.resolve((_operation, command) => {
          seen.push(commandInput(command));
        })
    );
    for (const { slug } of named) {
      await program.parseAsync(["node", "nextly", "content", slug, "list"]);
      expect(seen.pop(), slug).toEqual({ collection: slug });
    }
    await program.parseAsync([
      "node",
      "nextly",
      "content",
      "list",
      "--collection",
      "list",
    ]);
    expect(seen.pop()).toEqual({ collection: "list" });
  });
});
