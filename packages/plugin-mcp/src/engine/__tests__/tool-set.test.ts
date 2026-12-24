/**
 * The adapter end to end, through the official SDK client over an in-memory
 * transport: what `tools/list` shows, what each call answers, and what the
 * door refuses.
 *
 * The client checks every answer's structured content against the output
 * schema it listed for the name it called, so a call under a listed name has
 * already been validated by the protocol library itself. An old name is
 * unlisted, so its calls rest on the adapter's own check of each result
 * against the operation's schema, tested below.
 */
import { NextlyError } from "nextly/errors";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { MAX_ANSWER_CHARACTERS } from "../answers";
import type { ToolLogger } from "../errors";
import type { AgentOperation } from "../operation";
import { buildToolSet, toolSetWithTable } from "../tool-set";

import {
  connectedClient,
  described,
  FIND_ENTRIES,
  GET_ENTRY,
  KIND_OPERATIONS,
  fencedData,
  fixtureEntries,
  FIXTURE_OPERATIONS,
  FIXTURE_TABLE,
  fixtureSource,
  fixtureToolSet,
  type FixtureCaller,
  type FixtureRunOptions,
  type LoggedLine,
} from "./fixtures";

type Connected = Awaited<ReturnType<typeof connectedClient>>;
const open: Connected[] = [];

async function connect(
  runOptions: FixtureRunOptions = {},
  binding: Parameters<typeof connectedClient>[1] = {}
): Promise<Connected> {
  const connected = await connectedClient(fixtureToolSet(runOptions), binding);
  open.push(connected);
  // The client validates structured content against the schemas it listed.
  await connected.client.listTools();
  return connected;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map(connected => connected.close()));
});

function textOf(result: { content?: unknown }): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const first: unknown = content[0];
  return typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof first.text === "string"
    ? first.text
    : "";
}

describe("tools/list", () => {
  it("lists every served tool with its title, description, schemas and hints", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(
      fixtureToolSet()
        .tools.map(tool => tool.name)
        .sort()
    );
    const find = tools.find(tool => tool.name === "find_entries");
    expect(find).toMatchObject({
      title: "Find entries",
      description: FIND_ENTRIES.description,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(Object.keys(find?.inputSchema.properties ?? {}).sort()).toEqual([
      "after",
      "collection",
      "fields",
      "format",
      "limit",
      "search",
    ]);
    expect(Object.keys(find?.outputSchema?.properties ?? {}).sort()).toEqual([
      "collection",
      "items",
      "page",
    ]);
  });

  it("says a list's page is always there", async () => {
    const { client } = await connect();
    const find = (await client.listTools()).tools.find(
      tool => tool.name === "find_entries"
    );
    expect(find?.outputSchema?.required).toEqual(
      expect.arrayContaining(["collection", "items", "page"])
    );
  });

  it("never lists an old name", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toContain("get_renamed");
    expect(names).not.toContain("get_old_name");
  });

  it("lists only what the caller may use, and refuses the rest as if it didn't exist", async () => {
    const { client } = await connect(
      {},
      { allows: operation => operation.level === "read" }
    );
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toContain("get_entry");
    expect(names).not.toContain("create_draft");

    const hidden = await client
      .callTool({ name: "create_draft", arguments: { id: "1" } })
      .catch((error: unknown) => error);
    const missing = await client
      .callTool({ name: "create_nothing", arguments: { id: "1" } })
      .catch((error: unknown) => error);
    expect(String(hidden)).toMatch(/Unknown tool\./);
    expect(String(hidden).replace("create_draft", "")).toBe(
      String(missing).replace("create_nothing", "")
    );
  });
});

describe("an answer, three ways", () => {
  it("gives Markdown, the same data in a fenced block, and structured content", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    const text = textOf(result);
    expect(text.startsWith("**Get an entry**")).toBe(true);
    expect(text).toContain(
      "[Post 1](<https://site.example/admin/collections/posts/1>) (ID `1`)"
    );
    expect(text).toContain("  > ## Spring menu");
    expect(fencedData(text)).toEqual(result.structuredContent);
    expect(result.structuredContent).toMatchObject({
      id: "1",
      body: expect.stringContaining("**fresh**"),
    });
  });

  it("answers concisely by default, and with every field when asked", async () => {
    const { client } = await connect();
    const concise = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    const detailed = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1", format: "detailed" },
    });
    expect(Object.keys(concise.structuredContent ?? {}).sort()).toEqual([
      "adminPath",
      "id",
      "status",
      "title",
    ]);
    expect(Object.keys(detailed.structuredContent ?? {}).sort()).toEqual([
      "adminPath",
      "author",
      "body",
      "cover",
      "id",
      "status",
      "title",
    ]);
    expect(textOf(concise)).not.toContain("Spring menu");
    expect(textOf(concise).length).toBeLessThan(textOf(detailed).length);
  });

  it("returns only the fields a list call chooses", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", fields: ["cover"], format: "detailed" },
    });
    const items = (
      result.structuredContent as { items: Record<string, unknown>[] }
    ).items;
    expect(items).toHaveLength(3);
    for (const item of items)
      expect(Object.keys(item).sort()).toEqual([
        "adminPath",
        "cover",
        "id",
        "title",
      ]);
    expect(textOf(result)).toContain(
      "cover: [spring.jpg](<https://site.example/admin/media/m1>)"
    );
  });
});

describe("pages", () => {
  it("walks three pages with an opaque cursor, 20 by default", async () => {
    const { client } = await connect({ entries: fixtureEntries(45) });
    const seen: string[] = [];
    let after: string | undefined;
    const pageSizes: number[] = [];
    for (let page = 0; page < 3; page++) {
      const result = await client.callTool({
        name: "find_entries",
        arguments: { collection: "posts", ...(after ? { after } : {}) },
      });
      const data = result.structuredContent as {
        items: { id: string }[];
        page: { next: string | null; limit: number; total: number };
      };
      pageSizes.push(data.items.length);
      seen.push(...data.items.map(item => item.id));
      expect(data.page.limit).toBe(20);
      if (data.page.next !== null) {
        // Opaque: not the operation's own offset.
        expect(data.page.next).not.toMatch(/^\d+$/);
        after = data.page.next;
      }
      expect(data.page.next === null).toBe(page === 2);
    }
    expect(pageSizes).toEqual([20, 20, 5]);
    expect(seen).toEqual(
      Array.from({ length: 45 }, (_, index) => String(index + 1))
    );
  });

  it("refuses more than 100 to a page", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", limit: 101 },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("**Refused: `VALIDATION_ERROR`**");
    expect(JSON.stringify(result.structuredContent)).toContain(
      "Must be a whole number from 1 to 100."
    );
  });

  it("refuses a cursor sent with other filters, or one made up", async () => {
    const { client } = await connect({ entries: fixtureEntries(45) });
    const first = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts" },
    });
    const next = (first.structuredContent as { page: { next: string } }).page
      .next;

    const otherFilter = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", search: "x", after: next },
    });
    expect(otherFilter.isError).toBe(true);
    expect(JSON.stringify(otherFilter.structuredContent)).toContain(
      "was issued for different inputs"
    );

    const madeUp = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", after: "40" },
    });
    expect(madeUp.isError).toBe(true);
    expect(JSON.stringify(madeUp.structuredContent)).toContain(
      "is not one this server issued"
    );
  });
});

describe("the 50,000-character cap", () => {
  it("refuses an answer over the cap with no partial data, and says how to narrow it", async () => {
    const entries = fixtureEntries(100).map(entry => ({
      ...entry,
      title: `${entry.title} ${"x".repeat(600)}`,
    }));
    const { client } = await connect({ entries });
    const result = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", limit: 100, format: "detailed" },
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("**Refused: `PAYLOAD_TOO_LARGE`**");
    expect(text).toContain(
      "name fewer fields with `fields`, set a smaller `limit`, add a filter"
    );
    expect(JSON.stringify(result)).not.toContain("Post 1 ");
    expect(JSON.stringify(result).length).toBeLessThan(MAX_ANSWER_CHARACTERS);
  });

  it("answers the same list once it is narrowed below the cap", async () => {
    const entries = fixtureEntries(100).map(entry => ({
      ...entry,
      title: `${entry.title} ${"x".repeat(600)}`,
    }));
    const { client } = await connect({ entries });
    const result = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", limit: 20, format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(textOf(result).length).toBeLessThanOrEqual(MAX_ANSWER_CHARACTERS);
  });
});

describe("refusals", () => {
  it("names a misspelled collection with the close ones", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "find_entries",
      arguments: { collection: "psots" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      "No collection is called `psots`. Close names you may use: `posts`."
    );
  });

  it("names an input the tool doesn't take with the close ones it does", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "find_entries",
      arguments: { colection: "posts" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Close names you may use: `collection`.");
  });

  it("answers an operation's schema refusal as a tool error, not a protocol error", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "get_entry",
      arguments: { collection: 7, id: "1" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("**Refused: `VALIDATION_ERROR`**");
  });

  it("refuses arguments with more elements than one call may send", async () => {
    const toolSet = toolSetWithTable(
      fixtureSource(),
      { door: "chat", maxInputElements: 5 },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "find_entries",
      arguments: {
        collection: "posts",
        fields: ["title", "status", "body", "author", "cover"],
      },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("**Refused: `PAYLOAD_TOO_LARGE`**");
  });
});

/** Arguments each fixture tool accepts, so a call reaches the operation. */
const ARGUMENTS: Readonly<Record<string, Record<string, unknown>>> = {
  find_entries: { collection: "posts" },
  get_entry: { collection: "posts", id: "1" },
  list_tags: {},
};

describe("the leak rule on every tool", () => {
  const SECRET = "postgres://admin:hunter2@db.internal:5432/site";

  it.each(fixtureToolSet().tools.map(tool => tool.name))(
    "%s answers a driver failure with nothing from it",
    async name => {
      const { client, logged } = await connect({
        fail: Object.assign(
          new Error(`ECONNREFUSED ${SECRET} /srv/app/node_modules/pg`),
          { code: "ECONNREFUSED" }
        ),
      });
      const result = await client.callTool({
        name,
        arguments: ARGUMENTS[name] ?? { id: "1" },
      });
      const whole = JSON.stringify(result);
      expect(result.isError).toBe(true);
      expect(whole).not.toContain("hunter2");
      expect(whole).not.toContain("/srv/app");
      expect(textOf(result)).toContain("`INTERNAL_ERROR`");
      // The failure was logged, for this call: an empty log would pass the
      // check below without proving anything.
      const requestId = (
        result.structuredContent as { error: { requestId: string } }
      ).error.requestId;
      const entry = (logged satisfies LoggedLine[]).find(
        line => line.context.requestId === requestId
      );
      expect(entry?.context.tool).toBe(name);
      expect(entry?.context.error).toMatchObject({ name: "Error" });
      expect(JSON.stringify(logged)).not.toContain("hunter2");
    }
  );

  it("answers a refusal from the engine with core's public JSON only", async () => {
    const refusal = NextlyError.forbidden({
      logContext: { secret: "hunter2" },
    });
    const { client } = await connect({ fail: refusal });
    const result = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("**Refused: `FORBIDDEN`**");
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("answers a result outside the operation's own schema as an internal error, unsent", async () => {
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      {
        ...source,
        run: async () => ({
          result: { id: "1", title: "x", adminPath: "/a", stray: "hunter2" },
        }),
      },
      { door: "chat" },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("hunter2");
    expect(connected.logged[0]?.message).toContain("failed its output schema");
  });
});

describe("what an answer's data is made of", () => {
  it("answers in full when the concise cut would fail the operation's own schema", async () => {
    const strict = {
      ...GET_ENTRY,
      id: "strict.get",
      // A rule only the full result meets: the body must be there.
      output: z
        .object({
          id: z.string(),
          title: z.string(),
          adminPath: z.string(),
          body: z.string().optional(),
        })
        .strict()
        .refine(entry => entry.body !== undefined),
    };
    const toolSet = toolSetWithTable(
      {
        operations: [strict],
        toolNameOf: () => "get_strict",
        run: async () => ({
          result: { id: "1", title: "T", adminPath: "/a/1", body: "Kept." },
        }),
      },
      { door: "chat" },
      [{ name: "get_strict", operation: "strict.get" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_strict",
      arguments: { collection: "posts", id: "1" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ body: "Kept." });
    // The full result was sent, so the answer doesn't call itself concise.
    expect(textOf(result)).not.toContain("This is the concise answer");
  });

  it("runs the operation on the input as its schema parsed it, transformed or not", async () => {
    const received: unknown[] = [];
    const trimmed = {
      ...GET_ENTRY,
      id: "trim.get",
      input: z
        .object({ value: z.string() })
        .strict()
        .transform(({ value }) => value.trim()),
      output: z.object({ id: z.string(), done: z.boolean() }).strict(),
    };
    const toolSet = toolSetWithTable(
      {
        operations: [trimmed],
        toolNameOf: () => "get_trimmed",
        run: async (_operation, input) => {
          received.push(input);
          return { result: { id: "1", done: true } };
        },
      },
      { door: "chat" },
      [{ name: "get_trimmed", operation: "trim.get" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_trimmed",
      arguments: { value: "  hello  " },
    });
    expect(result.isError).toBeFalsy();
    expect(received).toEqual(["hello"]);
  });

  it("carries the operation's page size, total and truncation, and says when the page is the last", async () => {
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      {
        ...source,
        run: async (operation, input, caller: FixtureCaller) => {
          const outcome = await source.run(operation, input, caller);
          return {
            ...outcome,
            page: { next: null, limit: 20, total: 3, truncated: true },
          };
        },
      },
      { door: "chat" },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "find_entries",
      arguments: { collection: "posts" },
    });
    expect((result.structuredContent as { page: unknown }).page).toEqual({
      next: null,
      limit: 20,
      total: 3,
      truncated: true,
    });
    expect(textOf(result)).toContain("That is the last page of 3.");
  });

  it("leaves out a total and truncation the operation didn't give", async () => {
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      {
        ...source,
        run: async (operation, input, caller: FixtureCaller) => {
          const outcome = await source.run(operation, input, caller);
          return { ...outcome, page: { next: null, limit: 20 } };
        },
      },
      { door: "chat" },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "find_entries",
      arguments: { collection: "posts" },
    });
    expect((result.structuredContent as { page: unknown }).page).toEqual({
      next: null,
      limit: 20,
    });
  });
});

describe("results that are not objects, and lists without a page", () => {
  it("sends a list result as structured content too", async () => {
    const { client } = await connect();
    const result = await client.callTool({ name: "list_tags", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toBeDefined();
    // The protocol library carries a non-object value as `{ result }` on the
    // revisions whose structured content must be an object.
    const carried =
      (result.structuredContent as { result?: unknown }).result ??
      result.structuredContent;
    expect(carried).toEqual(["news", "menu"]);
    expect(fencedData(textOf(result))).toEqual(["news", "menu"]);
  });

  it("answers a list operation that gives no page as an internal error, never as a last page", async () => {
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      {
        ...source,
        run: async (operation, input, caller: FixtureCaller) => {
          const outcome = await source.run(operation, input, caller);
          return { result: outcome.result };
        },
      },
      { door: "chat" },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "find_entries",
      arguments: { collection: "posts" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("**Refused: `INTERNAL_ERROR`**");
    expect(JSON.stringify(result)).not.toContain("Post 1");
    expect(connected.logged[0]?.message).toContain(
      "a list operation answered without its page"
    );
  });
});

describe("values the caller sends and the operation answers", () => {
  it("refuses an explicit null format or page size rather than taking the default", async () => {
    const { client } = await connect();
    const format = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1", format: null },
    });
    expect(format.isError).toBe(true);
    expect(JSON.stringify(format.structuredContent)).toContain(
      'Must be \\"concise\\" or \\"detailed\\".'
    );
    const limit = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts", limit: null },
    });
    expect(limit.isError).toBe(true);
    expect(JSON.stringify(limit.structuredContent)).toContain(
      "Must be a whole number from 1 to 100."
    );
  });

  it("answers with the result as the operation's output schema parsed it", async () => {
    const defaulted = {
      ...GET_ENTRY,
      id: "defaulted.get",
      output: z
        .object({ id: z.string(), status: z.string().default("draft") })
        .strict(),
    };
    const toolSet = toolSetWithTable(
      {
        operations: [defaulted],
        toolNameOf: () => "get_defaulted",
        run: async () => ({ result: { id: "1" } }),
      },
      { door: "chat" },
      [{ name: "get_defaulted", operation: "defaulted.get" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_defaulted",
      arguments: { collection: "posts", id: "1", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ id: "1", status: "draft" });
  });

  it("tells the caller a write over the cap already ran, rather than to call again", async () => {
    const write = {
      ...KIND_OPERATIONS.create_draft!,
      id: "big.create",
      output: z.object({ id: z.string(), notes: z.string() }).strict(),
    };
    const toolSet = toolSetWithTable(
      {
        operations: [write],
        toolNameOf: () => "create_big",
        run: async () => ({ result: { id: "1", notes: "x".repeat(60_000) } }),
      },
      { door: "chat" },
      [{ name: "create_big", operation: "big.create" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "create_big",
      arguments: { id: "1", format: "detailed" },
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("The action already ran, so don't call it again");
    expect(text).not.toContain("then call again");
    expect(JSON.stringify(result.structuredContent)).toContain(
      "The action ran, but its answer"
    );
  });
});

describe("a renamed tool", () => {
  it("answers under its old name, unlisted, and names the new one", async () => {
    const { client } = await connect();
    const result = await client.callTool({
      name: "get_old_name",
      arguments: { id: "7" },
    });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain(
      "This tool is now called `get_renamed`; the name `get_old_name` may stop working from release 1.3.0."
    );
    expect(result.structuredContent).toEqual({ id: "7", done: true });
  });
});

describe("schemas from other libraries", () => {
  it("keeps a property whose schema is `true`, and accepts it in a call", async () => {
    const input = described(
      {
        type: "object",
        properties: { payload: true },
        required: ["payload"],
        additionalProperties: false,
      },
      value => ({ value })
    );
    const output = described(
      { type: "object", properties: { ok: { type: "boolean" } } },
      value => ({ value })
    );
    const operation = { ...GET_ENTRY, id: "raw.get", input, output };
    const toolSet = toolSetWithTable(
      {
        operations: [operation],
        toolNameOf: () => "get_raw",
        run: async () => ({ result: { ok: true } }),
      },
      { door: "chat" },
      [{ name: "get_raw", operation: "raw.get" }]
    );
    expect(toolSet.tools[0]?.inputSchema.properties).toMatchObject({
      payload: true,
    });
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_raw",
      arguments: { payload: { any: "thing" } },
    });
    expect(result.isError).toBeFalsy();
  });

  it("logs an output problem's keyed path by its key", async () => {
    const output = described(
      { type: "object", properties: { title: { type: "string" } } },
      () => ({
        issues: [{ message: "Expected a string", path: [{ key: "title" }] }],
      })
    );
    const operation = { ...GET_ENTRY, id: "keyed.get", output };
    const toolSet = toolSetWithTable(
      {
        operations: [operation],
        toolNameOf: () => "get_keyed",
        run: async () => ({ result: { title: 1 } }),
      },
      { door: "chat" },
      [{ name: "get_keyed", operation: "keyed.get" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    await connected.client.callTool({
      name: "get_keyed",
      arguments: { collection: "posts", id: "1" },
    });
    expect(connected.logged[0]?.context.paths).toEqual(["title"]);
  });
});

describe("after a tool that changes something has run", () => {
  /** A one-tool door whose operation answers `result`. */
  async function oneTool(level: "read" | "draft", result: unknown) {
    const operation = {
      ...KIND_OPERATIONS.create_draft!,
      id: "one.run",
      level,
    };
    const toolSet = toolSetWithTable(
      {
        operations: [operation],
        toolNameOf: () => "run_one",
        run: async () => ({ result }),
      },
      { door: "chat" },
      [{ name: "run_one", operation: "one.run" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    return connected.client.callTool({
      name: "run_one",
      arguments: { id: "1" },
    });
  }

  it("never tells the caller to try again when the answer fails after the change", async () => {
    const result = await oneTool("draft", { id: "1", done: "yes" });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("`INTERNAL_ERROR`");
    expect(text).toContain("The action already ran, so don't call it again");
    expect(text).not.toContain("Try again");
  });

  it("keeps the ordinary advice for a read", async () => {
    const result = await oneTool("read", { id: "1", done: "yes" });
    expect(textOf(result)).toContain("Try again in a moment");
  });
});

describe("a list tool's page size", () => {
  it("is never required, even when the operation's schema requires it", async () => {
    const strict = {
      ...FIND_ENTRIES,
      id: "strict.find",
      input: z
        .object({
          collection: z.string(),
          limit: z.number().int(),
          after: z.string().optional(),
        })
        .strict(),
    };
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      {
        ...source,
        operations: [strict],
        toolNameOf: () => "find_strict",
        run: (_op, input, caller: FixtureCaller) =>
          source.run(FIND_ENTRIES, input, caller),
      },
      { door: "chat" },
      [{ name: "find_strict", operation: "strict.find" }]
    );
    expect(toolSet.tools[0]?.inputSchema.required).toEqual(["collection"]);
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "find_strict",
      arguments: { collection: "posts" },
    });
    expect(result.isError).toBeFalsy();
    expect(
      (result.structuredContent as { page: { limit: number } }).page.limit
    ).toBe(20);
  });
});

describe("a call under an old name is checked like any other", () => {
  it("answers a result outside the operation's schema as an internal error", async () => {
    const source = fixtureSource();
    const toolSet = toolSetWithTable(
      { ...source, run: async () => ({ result: { id: "7", done: "yes" } }) },
      { door: "chat" },
      FIXTURE_TABLE
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const result = await connected.client.callTool({
      name: "get_old_name",
      arguments: { id: "7" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("`INTERNAL_ERROR`");
    expect(connected.logged[0]?.message).toContain("failed its output schema");
  });
});

describe("definitions are built once", () => {
  /** The fixture operations with every schema conversion counted. */
  function counted(): {
    source: ReturnType<typeof fixtureSource>;
    conversions: () => number;
  } {
    let conversions = 0;
    const operations = FIXTURE_OPERATIONS.map(operation => {
      const wrap = (schema: typeof operation.input): typeof operation.input => {
        const standard = schema["~standard"];
        const jsonSchema = standard.jsonSchema;
        return {
          "~standard": {
            ...standard,
            ...(jsonSchema
              ? {
                  jsonSchema: {
                    input: options => {
                      conversions++;
                      return jsonSchema.input(options);
                    },
                    output: options => {
                      conversions++;
                      return jsonSchema.output(options);
                    },
                  },
                }
              : {}),
          },
        };
      };
      return {
        ...operation,
        input: wrap(operation.input),
        output: wrap(operation.output),
      };
    });
    return {
      source: fixtureSource(operations),
      conversions: () => conversions,
    };
  }

  it("converts no schema on a request: a second request builds nothing", async () => {
    const { source, conversions } = counted();
    const toolSet = toolSetWithTable(source, { door: "chat" }, FIXTURE_TABLE);
    const atStart = conversions();
    expect(atStart).toBe(toolSet.tools.length * 2);

    for (let request = 0; request < 2; request++) {
      const connected = await connectedClient(toolSet);
      open.push(connected);
      await connected.client.listTools();
      await connected.client.callTool({
        name: "get_entry",
        arguments: { collection: "posts", id: "1" },
      });
    }
    expect(conversions()).toBe(atStart);
  });

  it("lists 40 tools quickly once built", async () => {
    const operations = Array.from({ length: 40 }, (_, index) => ({
      ...FIND_ENTRIES,
      id: `fixture${index}.find`,
    }));
    const table = operations.map((operation, index) => ({
      name: `find_fixture_${index}`,
      operation: operation.id,
    }));
    const toolSet = toolSetWithTable(
      {
        ...fixtureSource(operations),
        toolNameOf: operation =>
          `find_fixture_${operation.id.replace(/\D/g, "")}`,
      },
      { door: "chat" },
      table
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    const started = performance.now();
    for (let round = 0; round < 20; round++) await connected.client.listTools();
    const perList = (performance.now() - started) / 20;
    expect((await connected.client.listTools()).tools).toHaveLength(40);
    // Generous for a shared CI runner; a list that rebuilt 40 schemas per
    // request would not be measured in single milliseconds here either, so
    // the build-once test above is the precise check and this one the bound.
    expect(perList).toBeLessThan(50);
  });
});

describe("a door's logger that throws", () => {
  const BROKEN: ToolLogger = {
    error: (): void => {
      throw new Error("logger down: hunter2");
    },
  };

  /**
   * The answer to `call` on a one-tool door whose operation answers
   * `run.result` or throws `run.fail`, logged to `logger` (the test's own
   * recording logger when it is left out), with a fixed request ID so two
   * answers compare whole.
   */
  async function answerWith(
    logger: ToolLogger | undefined,
    operation: AgentOperation,
    run: { readonly result?: unknown; readonly fail?: unknown },
    call: {
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  ) {
    const toolSet = toolSetWithTable(
      {
        operations: [operation],
        toolNameOf: () => call.name,
        run: async () => {
          if (run.fail !== undefined) throw run.fail;
          return { result: run.result };
        },
      },
      { door: "chat" },
      [{ name: call.name, operation: operation.id }]
    );
    const connected = await connectedClient(toolSet, {
      ...(logger ? { logger } : {}),
      requestId: () => "req-fixed",
    });
    open.push(connected);
    await connected.client.listTools();
    return {
      result: await connected.client.callTool({
        name: call.name,
        arguments: { ...call.arguments },
      }),
      logged: connected.logged,
    };
  }

  const WRITE = {
    ...KIND_OPERATIONS.create_draft!,
    id: "throwing.create",
  };
  const LIST = { ...FIND_ENTRIES, id: "throwing.find" };

  it.each([
    [
      "a write whose result is outside its schema",
      WRITE,
      { result: { id: "1", done: "yes" } },
      { name: "create_throwing", arguments: { id: "1" } },
    ],
    [
      "a list answered without its page",
      LIST,
      { result: { items: [] } },
      { name: "find_throwing", arguments: { collection: "posts" } },
    ],
    [
      "a failure that isn't core's",
      GET_ENTRY,
      { fail: new Error("ECONNREFUSED") },
      { name: "get_throwing", arguments: { collection: "posts", id: "1" } },
    ],
    [
      "a failure on the server",
      GET_ENTRY,
      { fail: NextlyError.internal() },
      { name: "get_throwing", arguments: { collection: "posts", id: "1" } },
    ],
  ] as const)(
    "changes nothing the agent sees for %s",
    async (_label, operation, run, call) => {
      const working = await answerWith(undefined, operation, run, call);
      // The working logger was called, so the throwing one is reached too:
      // an answer that logged nothing would compare equal without proving it.
      expect(working.logged.length).toBeGreaterThan(0);
      const broken = await answerWith(BROKEN, operation, run, call);
      expect(broken.result).toEqual(working.result);
      expect(broken.result.isError).toBe(true);
      expect(JSON.stringify(broken.result)).not.toContain("hunter2");
    }
  );

  it("keeps a write's advice not to run again", async () => {
    const { result } = await answerWith(
      BROKEN,
      WRITE,
      { result: { id: "1", done: "yes" } },
      { name: "create_throwing", arguments: { id: "1" } }
    );
    expect(textOf(result)).toContain(
      "The action already ran, so don't call it again"
    );
  });
});

describe("a door whose request ID throws", () => {
  it("answers with an ID of the adapter's own, and nothing from the throw", async () => {
    const binding = {
      requestId: (): string => {
        throw new Error("ids down: hunter2");
      },
    };
    const { client } = await connect({}, binding);
    const read = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    expect(read.isError).toBeFalsy();
    const failed = await connect({ fail: new Error("ECONNREFUSED") }, binding);
    const refused = await failed.client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    expect(refused.isError).toBe(true);
    expect(
      (refused.structuredContent as { error: { requestId: string } }).error
        .requestId
    ).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(refused)).not.toContain("hunter2");
  });

  it("answers with an ID of the adapter's own when the door's isn't text", async () => {
    // A plain-JavaScript door can hand back anything; the type says a string.
    const notText = (() => 42) as unknown as () => string;
    const { client } = await connect(
      { fail: new Error("ECONNREFUSED") },
      { requestId: notText }
    );
    const refused = await client.callTool({
      name: "get_entry",
      arguments: { collection: "posts", id: "1" },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("`INTERNAL_ERROR`");
    expect(
      (refused.structuredContent as { error: { requestId: string } }).error
        .requestId
    ).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("a throw while the answer is built", () => {
  /** A one-tool door whose operation's output check throws once the operation has run. */
  async function throwingAnswer(level: "read" | "draft") {
    const output = described(
      { type: "object", properties: { id: { type: "string" } } },
      () => {
        throw new Error("checker down: hunter2");
      }
    );
    const operation = {
      ...KIND_OPERATIONS.create_draft!,
      id: "answer.throws",
      level,
      output,
    };
    const toolSet = toolSetWithTable(
      {
        operations: [operation],
        toolNameOf: () => "run_throwing",
        run: async () => ({ result: { id: "1" } }),
      },
      { door: "chat" },
      [{ name: "run_throwing", operation: "answer.throws" }]
    );
    const connected = await connectedClient(toolSet);
    open.push(connected);
    await connected.client.listTools();
    return connected.client.callTool({
      name: "run_throwing",
      arguments: { id: "1" },
    });
  }

  it("answers a write as an internal error that already ran, never to call again", async () => {
    const result = await throwingAnswer("draft");
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("`INTERNAL_ERROR`");
    expect(text).toContain("The action already ran, so don't call it again");
    expect(text).not.toContain("Try again");
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("answers a read as an internal error to try again", async () => {
    const result = await throwingAnswer("read");
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Try again in a moment");
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });
});

describe("the adapter's table", () => {
  it("is the only one a door's tools are checked against", () => {
    // A door handing over options with a table of its own, as plain
    // JavaScript can: the fixture tools have no row naming them in the
    // adapter's table, so none is served whatever the options carry, and
    // each is passed over.
    const options = { door: "chat" as const, table: FIXTURE_TABLE };
    const toolSet = buildToolSet(fixtureSource(), options);
    expect(toolSet.tools).toEqual([]);
    expect(toolSet.passedOver).toContain("tags.list");
    // The control: the same source with the fixture table serves them.
    expect(fixtureToolSet().tools.map(tool => tool.name)).toContain(
      "list_tags"
    );
  });
});
