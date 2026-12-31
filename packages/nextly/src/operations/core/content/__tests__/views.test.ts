/**
 * The commands made for each collection and Single: which verbs each gets, under which words, and
 * that every one is a view of the one operation for its verb rather than an operation of its own.
 *
 * Deleting and publishing are fixtures: the generator makes a command for whichever content
 * operations it is handed, so it is shown on all eight here.
 *
 * A command that saves takes a flag for each plain field. What separates a correct one from a
 * plausible broken one: a flag that is the field on `create` and something else on `update`; a
 * help text that names a field kept from its reader; a value that never reaches the input; and one
 * of two values given for a field, taken without a word.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { commandInput } from "../../../../cli/render/input-flags";
import { addOperationCommands } from "../../../../cli/render/build";
import { CORE_GROUP_SINGULARS } from "../../../../cli/render/names";
import {
  checkbox,
  code,
  date,
  defineCollection,
  defineSingle,
  email,
  group,
  json,
  number,
  option,
  password,
  radio,
  relationship,
  repeater,
  richText,
  select,
  text,
  textarea,
  upload,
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
  ...["delete", "publish", "unpublish"].map(write),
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
    expect(verbsUnder(views, "posts")).toEqual([
      "create",
      "describe",
      "get",
      "list",
      "update",
    ]);
    expect(verbsUnder(views, "footer")).toEqual(["describe", "get", "update"]);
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
      ["content.create", "create_draft"],
      ["content.update", "update_draft"],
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

  // From the table itself, so a pair core adds is held too.
  it.each(Object.entries(CORE_GROUP_SINGULARS))(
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

describe("the flags for a collection's own fields", () => {
  // The project, and a folder beside it.
  const place = mkdtempSync(join(tmpdir(), "nextly-field-flags-"));
  const folder = join(place, "project");
  mkdirSync(folder);
  afterAll(() => rmSync(place, { recursive: true, force: true }));

  const [meals, kitchen] = contentEntities({
    collections: [
      defineCollection({
        slug: "meals",
        status: true,
        fields: [
          text({ name: "title" }),
          textarea({ name: "summary" }),
          email({ name: "contact" }),
          code({ name: "snippet" }),
          number({ name: "price" }),
          checkbox({ name: "featured" }),
          date({ name: "servedOn" }),
          select({ name: "kind", options: [option("Soup", "soup")] }),
          radio({ name: "size", options: [option("Small", "s")] }),
          relationship({ name: "chef", relationTo: "people" }),
          upload({ name: "photo", relationTo: "media" }),
          richText({ name: "body" }),
          { type: "group", fields: [text({ name: "porch" })] },
          // A list, what holds fields of its own, and what is one of several kinds: JSON alone.
          text({ name: "tags", hasMany: true }),
          relationship({ name: "guests", relationTo: "people", hasMany: true }),
          relationship({ name: "about", relationTo: ["people", "meals"] }),
          group({ name: "seo", fields: [text({ name: "line" })] }),
          repeater({ name: "rows", fields: [text({ name: "word" })] }),
          json({ name: "raw" }),
          // Named in no help.
          password({ name: "pin" }),
          text({ name: "margin", admin: { hidden: true } }),
          text({ name: "salary", access: { read: () => false } }),
          // Spelled as no flag can be, and as flags that mean something else on some command.
          text({ name: "cover_note" }),
          text({ name: "rev" }),
          text({ name: "reveal" }),
          text({ name: "locale" }),
          text({ name: "productionDatabase" }),
        ],
      }),
    ],
    singles: [
      defineSingle({ slug: "kitchen", fields: [text({ name: "motto" })] }),
    ],
  });
  const views = contentViews(
    [meals, kitchen],
    CORE_OPERATIONS,
    takenNouns(CORE_OPERATIONS)
  );

  /** The program with the commands, and the input of the last run made with it. */
  function program() {
    const root = new Command("nextly").exitOverride();
    root.option("--cwd <path>", "The project").configureOutput({
      writeErr: () => {},
      writeOut: () => {},
    });
    const seen: unknown[] = [];
    addOperationCommands(root, views, () =>
      Promise.resolve((_operation, command) => {
        seen.push(commandInput(command));
      })
    );
    return {
      root,
      run: async (...words: string[]) => {
        await root.parseAsync(["node", "nextly", "--cwd", folder, ...words]);
        return seen.pop();
      },
    };
  }

  /** The flags of `nextly <words>` that give a field, each with its help line. */
  function fieldFlags(...words: string[]) {
    let at: Command | undefined = program().root;
    for (const word of words) {
      at = at?.commands.find(command => command.name() === word);
    }
    return (at?.options ?? [])
      .filter(({ description }) => description.startsWith("Give the field"))
      .map(({ flags, description }) => `${flags}: ${description}`);
  }

  it("are the same on create and update, one for each plain field", () => {
    const names = (flags: readonly string[]) =>
      flags.map(flag => flag.split(/[ :]/)[0]);
    const flags = fieldFlags("meals", "create");
    expect(names(flags)).toEqual([
      // Every collection has one of its own.
      "--slug",
      "--title",
      "--summary",
      "--contact",
      "--snippet",
      "--price",
      "--featured",
      "--served-on",
      "--kind",
      "--size",
      "--chef",
      "--photo",
      "--body-file",
      "--porch",
    ]);
    expect(fieldFlags("meals", "update")).toEqual(flags);
    expect(fieldFlags("content", "meals", "update")).toEqual(flags);
    expect(names(fieldFlags("kitchen", "update"))).toEqual([
      "--title",
      "--slug",
      "--motto",
    ]);
    // A command that saves nothing has none.
    expect(fieldFlags("meals", "get")).toEqual([]);
    expect(fieldFlags("meals", "list")).toEqual([]);
  });

  it("put each value among the input's fields, beside those in --data", async () => {
    const body = join(folder, "soup.md");
    writeFileSync(body, "\uFEFF## Soup\n\nHot on *Monday*.\n");
    const { run } = program();
    expect(
      await run(
        "meals",
        "create",
        "--title",
        "Soup",
        "--price",
        "7.5",
        "--featured",
        "--served-on",
        "2027-01-04",
        "--body-file",
        body,
        "--locale",
        "de",
        "--data",
        '{"fields":{"tags":["hot"],"featured_note":null}}'
      )
    ).toEqual({
      collection: "meals",
      locale: "de",
      fields: {
        tags: ["hot"],
        featured_note: null,
        title: "Soup",
        price: 7.5,
        featured: true,
        servedOn: "2027-01-04",
        body: "## Soup\n\nHot on *Monday*.\n",
      },
    });
    const { run: again } = program();
    expect(
      await again("meals", "update", "7", "--rev", "3", "--title", "Stew")
    ).toEqual({
      collection: "meals",
      id: "7",
      rev: "3",
      fields: { title: "Stew" },
    });
    // Nothing given of a field: the input says nothing of fields either.
    const { run: third } = program();
    expect(
      await third("kitchen", "update", "--rev", "new", "--motto", "Slow")
    ).toEqual({ single: "kitchen", rev: "new", fields: { motto: "Slow" } });
    const { run: none } = program();
    expect(await none("meals", "update", "7")).toEqual({
      collection: "meals",
      id: "7",
    });
  });

  it.each([
    [
      "a field given both ways",
      ["--title", "Soup", "--data", '{"fields":{"title":"Stew"}}'],
      /"title" is given both in --data and as a flag/,
    ],
    [
      "fields in --data that are no object",
      ["--title", "Soup", "--data", '{"fields":["title"]}'],
      /"fields" in --data must be an object/,
    ],
  ])("refuse %s", async (_, words, says) => {
    await expect(
      program().run("meals", "create", ...words)
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
      publicMessage: expect.stringMatching(says) as unknown,
    });
  });

  // Making a link takes a right on Windows that a test run may not have.
  const onUnix = it.skipIf(process.platform === "win32");
  onUnix(
    "read no file but a Markdown or text file of the project, and name the path alone",
    async () => {
      const at = (...steps: string[]) => join(folder, ...steps);
      const put = (path: string, text: string | Buffer = "the secret") => {
        writeFileSync(path, text);
        return path;
      };
      mkdirSync(at(".private"));
      mkdirSync(at("node_modules"));
      mkdirSync(at("notes.md"));
      const outside = put(join(place, "outside.md"));
      const env = put(at(".env.local"));
      // A link is judged by where it leads.
      symlinkSync(outside, at("to-outside.md"));
      symlinkSync(env, at("to-env.md"));
      symlinkSync(at("gone"), at("to-nothing.md"));
      const refused: [string, string][] = [
        [at("nowhere.md"), "doesn't exist"],
        [at("to-nothing.md"), "doesn't exist"],
        [at("notes.md"), "is no file"],
        [outside, "leads outside the project"],
        [at("to-outside.md"), "leads outside the project"],
        [join(folder, "..", "outside.md"), "leads outside the project"],
        [env, "starts with a dot"],
        [at("to-env.md"), "starts with a dot"],
        [put(at(".private", "a.md")), "starts with a dot"],
        [put(at("node_modules", "a.md")), "isn't read"],
        [put(at("server.pem")), "is no Markdown or text file"],
        [put(at("site.db")), "is no Markdown or text file"],
        [
          put(at("large.md"), "a".repeat(1_000_001)),
          "is larger than 1,000,000",
        ],
        [put(at("latin.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9])), "UTF-8"],
      ];
      for (const [path, why] of refused) {
        const error = await program()
          .run("meals", "create", "--body-file", path)
          .then(
            () => undefined,
            (thrown: { code: string; publicMessage: string }) => thrown
          );
        expect(error?.code, path).toBe("INVALID_INPUT");
        expect(error?.publicMessage, path).toContain(why);
        expect(error?.publicMessage, path).toContain("--body-file names ");
        // Neither what is in it, nor where a link leads.
        expect(error?.publicMessage, path).not.toContain("the secret");
        expect(error?.publicMessage.replace(path, ""), path).not.toMatch(
          /outside\.md|\.env/
        );
      }
      // The control: a link inside the project to a file that may be read, and one at the size.
      symlinkSync(put(at("real.txt"), "Hot."), at("inside.md"));
      for (const [path, body] of [
        [at("inside.md"), "Hot."],
        [put(at("full.md"), "a".repeat(1_000_000)), "a".repeat(1_000_000)],
      ]) {
        expect(
          await program().run("meals", "create", "--body-file", path)
        ).toEqual({ collection: "meals", fields: { body } });
      }
    }
  );
});
