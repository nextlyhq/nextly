/**
 * The commands document against the list it is made from.
 *
 * A list of core's operations and a fixture plugin's, with the commands the real program still
 * registers by hand, makes one document. Every operation the command line reaches has exactly one
 * entry, carrying each fact its declaration states, its schemas as JSON Schemas; every command
 * registered by hand has one too; and the document is valid against the JSON Schema the package
 * publishes, which is the document schema as generated. A stub site door built on the door's
 * builder serves a document valid against the same schema, holding the same entries for the
 * operations it runs.
 *
 * What would separate a correct document from a plausible broken one: an entry that drops or
 * renames a fact (a contract test that only parses would pass, since parsing strips nothing it
 * does not know); a plugin's operations left out; the published file left behind the schema; a
 * site door that builds its entries its own way.
 */
import { readFileSync } from "node:fs";

import Ajv2020 from "ajv/dist/2020";
import { z } from "zod";
import { describe, expect, it } from "vitest";

import { createProgram } from "../../../../cli/program";
import { programCommands } from "../../../../cli/render/program-commands";
import {
  pagesOperations,
  pagesPlugin,
} from "../../../../plugins/__tests__/fixtures/pages-operations-plugin";
import { pluginOperationSources } from "../../../../plugins/plugin-operations";
import type { PluginOperationDefinition } from "../../../../plugins/plugin-operations";
import { SHARED_EXIT_CODES } from "../../../definition";
import { assembleOperationList, type ListedOperation } from "../../../list";
import { readOperation } from "../../../__tests__/fixtures";
import { derivedToolName } from "../../../tool-names";
import { CORE_OPERATIONS } from "../../index";
import { catalogueDocument } from "../catalogue";
import { commandsListOperation, narrowedDocument } from "../commands";
import {
  CommandsDocumentSchema,
  commandsDocumentJsonSchema,
  siteCommandsDocument,
  type CommandEntry,
  type CommandsDocument,
} from "../document";

/** A fixture operation whose summary says "publish", on the site door as well. */
const schedulePages: PluginOperationDefinition = {
  ...pagesOperations().exportPages,
  id: "pages.schedule",
  command: ["pages", "schedule"],
  aliases: [
    { command: ["pages", "later"], addedIn: "0.1.0", removableFrom: "0.2.0" },
  ],
  summary: "Schedule pages to publish later",
  description: "Sets when each page is published. Changes nothing until then.",
  input: z.object({ at: z.string().describe("When, as an ISO date") }),
  output: z.object({ scheduled: z.number() }),
  examples: [{ summary: "Tomorrow", input: { at: "2027-01-01" } }],
  exitCodes: [{ code: 2, meaning: "a page named is not a draft" }],
  docs: "https://nextlyhq.com/docs/plugins/pages#schedule",
  toolName: "schedule_pages_later",
  doors: ["local", "site"],
};

/** The fixture list: core's operations, then the plugin's. */
async function fixtureList() {
  const { exportPages, importPages } = pagesOperations();
  return assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources([
      pagesPlugin([exportPages, importPages, schedulePages]),
    ]),
  });
}

/** The program a person runs, and what it registers by hand. */
const hand = programCommands(createProgram())?.hand ?? [];

async function fixtureDocument(): Promise<{
  document: CommandsDocument;
  operations: readonly ListedOperation[];
}> {
  const list = await fixtureList();
  return {
    document: catalogueDocument({
      version: "0.0.2-alpha.0",
      scope: { kind: "project", folder: "/app", config: "nextly.config.ts" },
      operations: list.operations,
      hand,
    }),
    operations: list.operations,
  };
}

/** What `op`'s entry must say: each fact as the declaration states it. */
function expectedEntry(op: ListedOperation) {
  const jsonSchema = (schema: unknown, io: "input" | "output") =>
    z.toJSONSchema(schema as z.ZodType, { target: "draft-2020-12", io });
  return {
    kind: "operation",
    id: op.id,
    version: op.version,
    schema: `nextly.${op.id}/${op.version}`,
    command: op.command,
    aliases: op.aliases,
    summary: op.summary,
    description: op.description,
    arguments: op.positional ?? [],
    input: jsonSchema(op.input, "input"),
    output: jsonSchema(op.output, "output"),
    level: op.level,
    raises: (op.raise ?? []).map(({ when, level }) => ({ when, level })),
    effects: op.effects,
    doors: op.doors,
    chatExposed: op.chatExposed,
    ...(op.codingTools === true ? { codingTools: true } : {}),
    permission: op.permission,
    dryRun: op.dryRun,
    long: op.long,
    content: op.content ?? null,
    examples: op.examples,
    exitCodes: expect.arrayContaining(
      op.exitCodes.map(({ code, meaning }) => ({ code, meaning }))
    ),
    docs: op.docs ?? null,
    source: op.source,
    stability: op.stability,
    toolName: op.toolName ?? derivedToolName(op.command),
  };
}

/** The published JSON Schema, as the package ships it. */
const PUBLISHED: unknown = JSON.parse(
  readFileSync(
    new URL("../../../../../schemas/commands/v1.json", import.meta.url),
    "utf8"
  )
);

/** Whether `value` is valid against the published JSON Schema, with its errors. */
function againstPublished(value: unknown) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(PUBLISHED as object);
  return { valid: validate(value), errors: validate.errors ?? [] };
}

describe("the commands document of a project", () => {
  it("has one entry per operation, carrying every fact its declaration states", async () => {
    const { document, operations } = await fixtureDocument();
    const entries = document.commands.filter(
      (entry): entry is Extract<CommandEntry, { kind: "operation" }> =>
        entry.kind === "operation"
    );
    // Every operation, core's and the plugin's, once: none left out, none twice.
    expect(entries.map(entry => entry.id).sort()).toEqual(
      operations.map(op => op.id).sort()
    );
    expect(entries.map(entry => entry.id)).toEqual(
      expect.arrayContaining(["commands.list", "info", "pages.schedule"])
    );
    for (const op of operations) {
      const entry = entries.find(each => each.id === op.id);
      // Each fact, and no other: an entry missing or renaming one fails here.
      expect(entry, op.id).toEqual(expectedEntry(op));
      expect(entry?.input, op.id).not.toBeNull();
      expect(entry?.output, op.id).not.toBeNull();
    }
  });

  it("lists the shared exit codes on each operation, and the codes it adds", async () => {
    const { document } = await fixtureDocument();
    const schedule = document.commands.find(
      entry => entry.kind === "operation" && entry.id === "pages.schedule"
    );
    expect(schedule?.kind === "operation" && schedule.exitCodes).toEqual([
      { code: 0, meaning: SHARED_EXIT_CODES[0] },
      { code: 1, meaning: SHARED_EXIT_CODES[1] },
      { code: 2, meaning: "a page named is not a draft" },
      { code: 4, meaning: SHARED_EXIT_CODES[4] },
      { code: 5, meaning: SHARED_EXIT_CODES[5] },
      { code: 130, meaning: SHARED_EXIT_CODES[130] },
    ]);
  });

  it("lists each command still registered by hand, with its help line", async () => {
    const { document } = await fixtureDocument();
    const byHand = document.commands.filter(entry => entry.kind === "command");
    expect(hand.length).toBeGreaterThan(0);
    expect(byHand.map(entry => entry.command.join(" ")).sort()).toEqual(
      hand.map(command => command.command.join(" ")).sort()
    );
    const status = byHand.find(
      entry => entry.command.join(" ") === "migrate:status"
    );
    expect(status?.summary).not.toBe("");
  });

  it("lists core's commands before the plugins'", async () => {
    const { document } = await fixtureDocument();
    const kinds = document.commands.map(entry => entry.source.kind);
    expect(kinds.indexOf("plugin")).toBeGreaterThan(kinds.lastIndexOf("core"));
  });

  it("is valid against the JSON Schema the package publishes", async () => {
    const { document } = await fixtureDocument();
    expect(againstPublished(document)).toEqual({ valid: true, errors: [] });
    // And the schema's own reading agrees.
    expect(CommandsDocumentSchema.safeParse(document).success).toBe(true);
  });

  it("refuses, against the published schema, an entry missing a fact", async () => {
    const { document } = await fixtureDocument();
    const commands = document.commands.map(entry => {
      if (entry.kind !== "operation" || entry.id !== "info") return entry;
      const { doors: _doors, ...withoutDoors } = entry;
      return withoutDoors;
    });
    // The control: the same document whole is valid (the test above), so only the fact differs.
    expect(commands).not.toEqual(document.commands);
    expect(againstPublished({ ...document, commands }).valid).toBe(false);
  });
});

describe("an operation judged on the collection or Single its input names", () => {
  /** The document of a list holding one, as core's content operations declare it. */
  async function documentOf() {
    const list = await assembleOperationList({
      core: [
        readOperation({
          id: "content.list",
          command: ["content", "list"],
          input: z.object({ collection: z.string() }),
          examples: [{ summary: "Posts", input: { collection: "posts" } }],
          permission: {
            kind: "entity",
            action: "read",
            reason: "Needs read on the collection it names.",
          },
        }),
      ],
    });
    return catalogueDocument({
      version: "0.0.2-alpha.0",
      scope: { kind: "project", folder: "/app", config: "nextly.config.ts" },
      operations: list.operations,
      hand: [],
    });
  }

  it("shows its kind, its action and its reason, valid against the published schema", async () => {
    const document = await documentOf();
    const [entry] = document.commands;
    expect(entry.kind === "operation" && entry.permission).toEqual({
      kind: "entity",
      action: "read",
      reason: "Needs read on the collection it names.",
    });
    expect(againstPublished(document)).toEqual({ valid: true, errors: [] });
  });

  it("shows as text the shape of the permission it needs, never that it needs none", async () => {
    const shown = narrowedDocument(await documentOf(), {
      words: ["content", "list"],
    });
    const text = (
      commandsListOperation.text?.(shown, { color: false, again: [] }) ?? []
    ).join("\n");
    expect(text).toContain("read-<the collection or Single named>");
    expect(text).not.toContain("none (");
  });
});

describe("the published JSON Schema", () => {
  it("is the document schema as generated", () => {
    expect(PUBLISHED).toEqual(commandsDocumentJsonSchema());
  });
});

describe("a site's command door", () => {
  /** A stub door: it serves what the door's builder makes of its list, as JSON. */
  async function stubSiteDoor(): Promise<unknown> {
    const list = await fixtureList();
    return JSON.parse(
      JSON.stringify(
        siteCommandsDocument({
          version: "0.0.2-alpha.0",
          operations: list.operations,
        })
      )
    );
  }

  it("serves a document valid against the same published schema", async () => {
    expect(againstPublished(await stubSiteDoor())).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("holds the operations it runs, with the entries the command line lists", async () => {
    const served = CommandsDocumentSchema.parse(await stubSiteDoor());
    const { document } = await fixtureDocument();
    const listed = JSON.parse(JSON.stringify(document)) as CommandsDocument;
    expect(served.scope).toEqual({ kind: "site" });
    // Core's background-run commands are served on a site too, so a run started there can be
    // followed, stopped and resumed through the same door; and the caller's own approval
    // requests, which only a site keeps, are read and taken back there. The media library is
    // read and deleted from there too; an upload reads a file on the person's disk, so it is not.
    // Content is read and saved as drafts there, and review state is read.
    expect(
      served.commands.map(entry => entry.kind === "operation" && entry.id)
    ).toEqual([
      "jobs.list",
      "jobs.get",
      "jobs.cancel",
      "jobs.resume",
      "approvals.list",
      "approvals.get",
      "approvals.reject",
      "api-keys.request",
      "media.list",
      "media.get",
      "media.delete",
      "content.list",
      "content.get",
      "content.describe",
      "content.create",
      "content.update",
      "workflows.get",
      "workflows.status",
      "workflows.waiting",
      "pages.export",
      "pages.import",
      "pages.schedule",
    ]);
    for (const entry of served.commands) {
      expect(entry).toEqual(
        listed.commands.find(
          each =>
            each.kind === "operation" &&
            entry.kind === "operation" &&
            each.id === entry.id
        )
      );
    }
  });
});
