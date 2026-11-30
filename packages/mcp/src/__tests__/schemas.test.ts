/**
 * What the adapter adds to an operation's schemas, held against the schema
 * shapes that could take its additions the wrong way: a root that is a
 * reference, a recursive schema whose references point at the root, limits on
 * an object's keys, and a property called `__proto__`.
 *
 * Calls go through the SDK client, which checks every answer's structured
 * content against the output schema it listed, so an added property the
 * listed schema forbids fails the call.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { decodeCursor, encodeCursor } from "../cursors";
import type { AgentOperation, OperationOutcome } from "../operation";
import { toolSetWithTable } from "../tool-set";

import { connectedClient, described, GET_ENTRY } from "./fixtures";

type Connected = Awaited<ReturnType<typeof connectedClient>>;
const open: Connected[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map(connected => connected.close()));
});

/** A list operation's input: what it filters on, and the paging words. */
const LIST_INPUT = z
  .object({
    collection: z.string(),
    limit: z.number().int().optional(),
    after: z.string().optional(),
  })
  .strict();

/** The last page of a list. */
const LAST_PAGE = { next: null, limit: 20 } as const;

/** A one-tool door serving `operation` as `name`, answering `outcome`. */
function oneToolDoor(
  name: string,
  operation: AgentOperation,
  outcome: OperationOutcome
) {
  return toolSetWithTable(
    {
      operations: [operation],
      toolNameOf: () => name,
      run: async () => outcome,
    },
    { door: "chat" },
    [{ name, operation: operation.id }]
  );
}

/** `toolSet` connected to an SDK client that has listed its tools. */
async function connected(toolSet: ReturnType<typeof oneToolDoor>) {
  const client = await connectedClient(toolSet);
  open.push(client);
  await client.client.listTools();
  return client.client;
}

describe("a schema whose root is a reference", () => {
  it("is read in place, extended, and answered", async () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "referenced.get",
      input: z
        .object({ collection: z.string(), id: z.string() })
        .strict()
        .meta({ id: "GetInput" }),
      output: z
        .object({ id: z.string(), title: z.string() })
        .strict()
        .meta({ id: "Thing" }),
    };
    const toolSet = oneToolDoor("get_referenced", operation, {
      result: { id: "1", title: "Spring menu" },
    });
    const tool = toolSet.tools[0];
    expect(tool?.inputSchema.$ref).toBeUndefined();
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual([
      "collection",
      "id",
      "format",
    ]);
    const client = await connected(toolSet);
    const result = await client.callTool({
      name: "get_referenced",
      arguments: { collection: "posts", id: "1", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ id: "1", title: "Spring menu" });
  });

  it("stops the door when an input's reference leads anywhere but the schema's own definitions", () => {
    const remote = described(
      { $ref: "https://schemas.example/thing.json" },
      value => ({ value })
    );
    expect(() =>
      oneToolDoor(
        "get_remote",
        { ...GET_ENTRY, id: "remote.get", input: remote },
        { result: {} }
      )
    ).toThrow(
      /The tool "get_remote" \(operation "remote\.get"\): its input schema's root is a reference the adapter can't read in place/
    );
  });

  it("serves such an output as declared when the adapter adds nothing to it", () => {
    const remote = { $ref: "https://schemas.example/thing.json" };
    const toolSet = oneToolDoor(
      "get_remote",
      {
        ...GET_ENTRY,
        id: "remote.get",
        output: described(remote, value => ({ value })),
      },
      { result: {} }
    );
    expect(toolSet.tools[0]?.outputSchema).toEqual(remote);
  });

  it("stops the door when an extended root declares a name a reference could reach it by", () => {
    const named = described(
      {
        $anchor: "entry",
        type: "object",
        properties: { id: { type: "string" } },
      },
      value => ({ value })
    );
    expect(() =>
      oneToolDoor(
        "get_named",
        { ...GET_ENTRY, id: "named.get", input: named },
        { result: {} }
      )
    ).toThrow(/its input schema's root declares a name \(\$anchor/);
  });
});

describe("references into the root, wherever they sit", () => {
  /**
   * A list answer whose children point back at the root from places a walk by
   * keyword name would misread: under a property called `default`, through a
   * definition, and by a pointer into the root's own properties.
   */
  const OUTPUT = {
    type: "object",
    properties: {
      name: { type: "string" },
      default: { type: "array", items: { $ref: "#" } },
      kids: { type: "array", items: { $ref: "#/$defs/Child" } },
      parent: { $ref: "#/properties/default" },
    },
    required: ["name"],
    $defs: {
      Child: {
        type: "object",
        properties: {
          name: { type: "string" },
          children: { type: "array", items: { $ref: "#" } },
        },
      },
    },
  };
  const ANSWER = {
    name: "menus",
    default: [{ name: "starters" }],
    kids: [{ name: "kid", children: [{ name: "grandchild" }] }],
    parent: [{ name: "drinks" }],
  };

  it("points every one at the root as declared, so no child needs `page`", async () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "nested.find",
      input: LIST_INPUT,
      output: described(OUTPUT, value => ({ value })),
    };
    const toolSet = oneToolDoor("find_nested", operation, {
      result: ANSWER,
      page: LAST_PAGE,
    });
    const listed = JSON.stringify(toolSet.tools[0]?.outputSchema);
    expect(listed).not.toContain('"$ref":"#"');
    expect(listed).toContain(
      '"$ref":"#/$defs/nextlyMcpOperationRoot/properties/default"'
    );
    const client = await connected(toolSet);
    const result = await client.callTool({
      name: "find_nested",
      arguments: { collection: "menus", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject(ANSWER);
  });

  it("keeps the document's base address on the root alone", () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "addressed.find",
      input: LIST_INPUT,
      output: described(
        { ...OUTPUT, $id: "https://schemas.example/menu.json" },
        value => ({ value })
      ),
    };
    const output = oneToolDoor("find_addressed", operation, {
      result: ANSWER,
      page: LAST_PAGE,
    }).tools[0]?.outputSchema;
    expect(output?.$id).toBe("https://schemas.example/menu.json");
    const definitions = output?.$defs as Record<string, object>;
    expect(Object.hasOwn(definitions.nextlyMcpOperationRoot ?? {}, "$id")).toBe(
      false
    );
  });
});

describe("a recursive list answer", () => {
  /** A list answer holding a tree, its children of the same shape as the answer. */
  const TREE = {
    collection: "menus",
    children: [{ collection: "starters", children: [] }],
  };

  it("needs `page` on the answer alone, never on a child that refers back to the root", async () => {
    type Tree = { collection: string; children: Tree[] };
    const Tree: z.ZodType<Tree> = z.object({
      collection: z.string(),
      get children() {
        return z.array(Tree);
      },
    });
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "tree.find",
      input: LIST_INPUT,
      output: Tree,
    };
    const toolSet = oneToolDoor("find_tree", operation, {
      result: TREE,
      page: LAST_PAGE,
    });
    const output = toolSet.tools[0]?.outputSchema ?? {};
    expect(output.required).toContain("page");
    const definitions = output.$defs as Record<string, Record<string, unknown>>;
    const root = definitions.nextlyMcpOperationRoot;
    expect(root?.required).not.toContain("page");
    expect(JSON.stringify(output)).not.toContain('"$ref":"#"');
    const client = await connected(toolSet);
    const result = await client.callTool({
      name: "find_tree",
      arguments: { collection: "menus", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject(TREE);
  });

  it("is answered the same when the tree is declared with an ID", async () => {
    type Tree = { collection: string; children: Tree[] };
    const Tree: z.ZodType<Tree> = z
      .object({
        collection: z.string(),
        get children() {
          return z.array(Tree);
        },
      })
      .meta({ id: "Tree" });
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "named-tree.find",
      input: LIST_INPUT,
      output: Tree,
    };
    const client = await connected(
      oneToolDoor("find_named_tree", operation, {
        result: TREE,
        page: LAST_PAGE,
      })
    );
    const result = await client.callTool({
      name: "find_named_tree",
      arguments: { collection: "menus", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject(TREE);
  });
});

describe("limits on an object's keys", () => {
  it("counts `format` in the input's most keys", () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "counted.get",
      input: z
        .object({ collection: z.string(), id: z.string() })
        .strict()
        .meta({ maxProperties: 2 }),
    };
    const toolSet = oneToolDoor("get_counted", operation, { result: {} });
    expect(toolSet.tools[0]?.inputSchema.maxProperties).toBe(3);
  });

  it("lets `format` through the input's key names", () => {
    const input = described(
      {
        type: "object",
        properties: { collection: { type: "string" }, id: { type: "string" } },
        propertyNames: { enum: ["collection", "id"] },
      },
      value => ({ value })
    );
    const toolSet = oneToolDoor(
      "get_named_keys",
      { ...GET_ENTRY, id: "named-keys.get", input },
      { result: {} }
    );
    expect(toolSet.tools[0]?.inputSchema.propertyNames).toEqual({
      anyOf: [{ enum: ["collection", "id"] }, { enum: ["format"] }],
    });
  });

  it("lets a list's `page` through the answer's most keys and its key names", async () => {
    const output = described(
      {
        type: "object",
        properties: { items: { type: "array" } },
        required: ["items"],
        maxProperties: 1,
        propertyNames: { enum: ["items"] },
      },
      value => ({ value })
    );
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "limited.find",
      input: LIST_INPUT,
      output,
    };
    const client = await connected(
      oneToolDoor("find_limited", operation, {
        result: { items: [] },
        page: LAST_PAGE,
      })
    );
    const result = await client.callTool({
      name: "find_limited",
      arguments: { collection: "posts" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ items: [], page: LAST_PAGE });
  });
});

describe("a key called __proto__", () => {
  it("stays a property of the listed schema", () => {
    // Parsed JSON is how such a key arrives: an object literal can't hold one.
    const input = described(
      JSON.parse(
        '{"type":"object","properties":{"id":{"type":"string"},"__proto__":{"type":"string"}}}'
      ) as Record<string, unknown>,
      value => ({ value })
    );
    const toolSet = oneToolDoor(
      "get_proto",
      { ...GET_ENTRY, id: "proto.get", input },
      { result: {} }
    );
    const properties = toolSet.tools[0]?.inputSchema.properties as object;
    expect(Object.getPrototypeOf(properties)).toBe(Object.prototype);
    expect(Object.keys(properties).sort()).toEqual([
      "__proto__",
      "format",
      "id",
    ]);
  });

  it("ties a cursor to its value like any other input", () => {
    const first = JSON.parse(
      '{"collection":"posts","__proto__":{"status":"draft"}}'
    ) as Record<string, unknown>;
    const second = JSON.parse(
      '{"collection":"posts","__proto__":{"status":"published"}}'
    ) as Record<string, unknown>;
    const cursor = encodeCursor("find_entries", first, "20");
    expect(decodeCursor(cursor, "find_entries", first)).toEqual({ next: "20" });
    expect(decodeCursor(cursor, "find_entries", second)).toEqual({
      problem: "was issued for different inputs",
    });
  });
});
