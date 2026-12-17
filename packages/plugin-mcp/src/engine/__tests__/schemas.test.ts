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
import { fromJsonSchema } from "@modelcontextprotocol/client";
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

  it("reads a URI-escaped root reference to a definition in place", () => {
    const input = described(
      {
        $ref: "#/%24defs/Get%20input",
        $defs: {
          "Get input": {
            type: "object",
            properties: { collection: { type: "string" } },
          },
        },
      },
      value => ({ value })
    );
    const toolSet = oneToolDoor(
      "get_escaped",
      { ...GET_ENTRY, id: "escaped.get", input },
      { result: {} }
    );
    expect(Object.keys(toolSet.tools[0]?.inputSchema.properties ?? {})).toEqual(
      ["collection", "format"]
    );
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
   * definition also called `default`, and by a pointer into the root's own
   * properties.
   */
  const OUTPUT = {
    type: "object",
    properties: {
      name: { type: "string" },
      default: { type: "array", items: { $ref: "#" } },
      kids: { type: "array", items: { $ref: "#/$defs/default" } },
      parent: { $ref: "#/properties/default" },
    },
    required: ["name"],
    $defs: {
      default: {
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

  it("leaves `#` inside a resource of its own pointing at that resource", () => {
    /** A subschema with its own `$id`, recursive through its own `#`. */
    const TREE = {
      $id: "https://schemas.example/tree.json",
      type: "object",
      properties: {
        name: { type: "string" },
        children: { type: "array", items: { $ref: "#" } },
      },
    };
    const outputOf = (properties: Record<string, unknown>) => {
      const operation: AgentOperation = {
        ...GET_ENTRY,
        id: "resource.find",
        input: LIST_INPUT,
        output: described(
          { type: "object", properties, required: ["name"] },
          value => ({ value })
        ),
      };
      return oneToolDoor("find_resource", operation, {
        result: { name: "menus" },
        page: LAST_PAGE,
      }).tools[0]?.outputSchema as {
        properties: Record<string, typeof TREE>;
        $defs?: Record<string, unknown>;
      };
    };
    // Only the resource's own `#`: nothing points at the document's root.
    const alone = outputOf({ name: { type: "string" }, tree: TREE });
    expect(alone.properties.tree).toEqual(TREE);
    expect(alone.$defs).toBeUndefined();
    // Beside a reference to the document's root, which is re-homed.
    const beside = outputOf({
      name: { type: "string" },
      tree: TREE,
      again: { $ref: "#" },
    });
    expect(beside.properties.tree).toEqual(TREE);
    expect(beside.properties.again).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot",
    });
  });
});

describe("what the walk leaves alone, and what it reads as a pointer", () => {
  /** A list tool's listed output schema for `properties`. */
  function listedOutput(properties: Record<string, unknown>) {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "walked.find",
      input: LIST_INPUT,
      output: described(
        {
          type: "object",
          properties,
          required: ["name"],
          $defs: {
            Child: { type: "object", properties: { name: { type: "string" } } },
          },
          default: { $ref: "#" },
          "x-ui": { $ref: "#" },
        },
        value => ({ value })
      ),
    };
    return oneToolDoor("find_walked", operation, {
      result: { name: "menus" },
      page: LAST_PAGE,
    }).tools[0]?.outputSchema as Record<string, unknown> & {
      properties: Record<string, unknown>;
    };
  }

  it("keeps data and unknown keywords as they are, `$ref`-shaped or not", () => {
    // Only data and an extension keyword look like references into the root.
    const alone = listedOutput({ name: { type: "string" } });
    expect(alone.default).toEqual({ $ref: "#" });
    expect(alone["x-ui"]).toEqual({ $ref: "#" });
    expect(Object.hasOwn(alone.$defs as object, "nextlyMcpOperationRoot")).toBe(
      false
    );
    // Beside a real reference into the root, which is re-homed.
    const beside = listedOutput({
      name: { type: "string" },
      again: { $ref: "#" },
    });
    expect(beside.properties.again).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot",
    });
    expect(beside.default).toEqual({ $ref: "#" });
    expect(beside["x-ui"]).toEqual({ $ref: "#" });
  });

  it("reads a URI-escaped pointer into the definitions as one", () => {
    const output = listedOutput({
      name: { type: "string" },
      kid: { $ref: "#/%24defs/Child" },
      again: { $ref: "#" },
    });
    expect(output.properties.kid).toEqual({ $ref: "#/%24defs/Child" });
    expect(output.properties.again).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot",
    });
  });
});

describe("references to the root that aren't a bare `$ref` fragment", () => {
  it("re-homes `$dynamicRef: \"#\"`, so a list's child needn't carry `page`", async () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "dynamic.find",
      input: LIST_INPUT,
      output: described(
        {
          type: "object",
          properties: {
            c: { type: "string" },
            kids: { type: "array", items: { $dynamicRef: "#" } },
          },
        },
        value => ({ value })
      ),
    };
    const toolSet = oneToolDoor("find_dynamic", operation, {
      result: { c: "a", kids: [{ c: "b" }] },
      page: LAST_PAGE,
    });
    const output = toolSet.tools[0]?.outputSchema as {
      properties: { kids: { items: unknown } };
    };
    // Written as `$ref`, which means the same and every validator reads alike.
    expect(output.properties.kids.items).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot",
    });
    const client = await connected(toolSet);
    const result = await client.callTool({
      name: "find_dynamic",
      arguments: { collection: "posts", format: "detailed" },
    });
    expect(result.isError).toBeFalsy();
  });

  it("re-homes a reference to the root by its `$id`, whole or relative", () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "addressed-root.find",
      input: LIST_INPUT,
      output: described(
        {
          $id: "https://schemas.example/menus/menu.json",
          type: "object",
          properties: {
            name: { type: "string" },
            kids: {
              type: "array",
              items: { $ref: "https://schemas.example/menus/menu.json#" },
            },
            alias: { $ref: "menu.json#/properties/name" },
            other: { $ref: "https://schemas.example/menus/other.json#" },
          },
        },
        value => ({ value })
      ),
    };
    const output = oneToolDoor("find_addressed_root", operation, {
      result: { name: "menus" },
      page: LAST_PAGE,
    }).tools[0]?.outputSchema as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(output.properties.kids?.items).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot",
    });
    expect(output.properties.alias).toEqual({
      $ref: "#/$defs/nextlyMcpOperationRoot/properties/name",
    });
    // Another document is not the root.
    expect(output.properties.other).toEqual({
      $ref: "https://schemas.example/menus/other.json#",
    });
  });

  it("stops the door on `$recursiveRef`, which can only point at the root", () => {
    const input = described(
      {
        type: "object",
        properties: {
          id: { type: "string" },
          kids: { type: "array", items: { $recursiveRef: "#" } },
        },
      },
      value => ({ value })
    );
    expect(() =>
      oneToolDoor(
        "get_recursive",
        { ...GET_ENTRY, id: "recursive.get", input },
        { result: {} }
      )
    ).toThrow(/its input schema uses \$recursiveRef/);
  });
});

describe("root references and names the adapter can't extend safely", () => {
  it("stops the door when the root refers to a definition that is a resource of its own", () => {
    const input = described(
      {
        $ref: "#/$defs/Thing",
        $defs: {
          Thing: {
            $id: "https://schemas.example/thing.json",
            type: "object",
            properties: { id: { type: "string" } },
          },
        },
      },
      value => ({ value })
    );
    expect(() =>
      oneToolDoor(
        "get_resource",
        { ...GET_ENTRY, id: "resource.get", input },
        { result: {} }
      )
    ).toThrow(/its input schema's root is a reference the adapter can't read/);
  });

  it("accepts `$recursiveAnchor: false`, which names nothing, and refuses `true`", () => {
    /** A one-property input whose root sets `$recursiveAnchor` to `anchor`. */
    const inputWith = (anchor: boolean) =>
      described(
        {
          $recursiveAnchor: anchor,
          type: "object",
          properties: { id: { type: "string" } },
        },
        value => ({ value })
      );
    const toolSet = oneToolDoor(
      "get_unanchored",
      { ...GET_ENTRY, id: "unanchored.get", input: inputWith(false) },
      { result: {} }
    );
    expect(toolSet.tools[0]?.inputSchema.$recursiveAnchor).toBe(false);
    expect(() =>
      oneToolDoor(
        "get_anchored",
        { ...GET_ENTRY, id: "anchored.get", input: inputWith(true) },
        { result: {} }
      )
    ).toThrow(/its input schema's root declares a name/);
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
  it("never lets `format` stand in for one of the operation's own least keys", async () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "least.get",
      input: z
        .object({
          collection: z.string().optional(),
          id: z.string().optional(),
        })
        .strict()
        .meta({ minProperties: 1 }),
    };
    const toolSet = oneToolDoor("get_least", operation, { result: {} });
    const listed = fromJsonSchema(
      toolSet.tools[0]?.inputSchema as Parameters<typeof fromJsonSchema>[0]
    );
    const accepts = async (call: Record<string, unknown>) =>
      !(await listed["~standard"].validate(call)).issues;
    expect(await accepts({ collection: "posts" })).toBe(true);
    expect(await accepts({ collection: "posts", format: "detailed" })).toBe(
      true
    );
    // The operation's own check refuses these, once `format` is taken off.
    expect(await accepts({ format: "detailed" })).toBe(false);
    expect(await accepts({})).toBe(false);
  });

  it("counts a list's `page` in its answer's least keys", () => {
    const output = described(
      {
        type: "object",
        properties: { items: { type: "array" } },
        minProperties: 1,
      },
      value => ({ value })
    );
    const toolSet = oneToolDoor(
      "find_least",
      { ...GET_ENTRY, id: "least.find", input: LIST_INPUT, output },
      { result: { items: [] }, page: LAST_PAGE }
    );
    expect(toolSet.tools[0]?.outputSchema.minProperties).toBe(2);
  });

  it("stops the door when a pattern property matches a name the adapter adds", () => {
    const patterned = (side: "input" | "output") =>
      described(
        {
          type: "object",
          properties:
            side === "input"
              ? { collection: { type: "string" } }
              : { items: { type: "array" } },
          patternProperties: { "^[a-z]+$": { type: "array" } },
        },
        value => ({ value })
      );
    expect(() =>
      oneToolDoor(
        "get_patterned",
        { ...GET_ENTRY, id: "patterned.get", input: patterned("input") },
        { result: {} }
      )
    ).toThrow(
      /its input has a pattern property "\^\[a-z\]\+\$" that matches "format"/
    );
    expect(() =>
      oneToolDoor(
        "find_patterned",
        {
          ...GET_ENTRY,
          id: "patterned.find",
          input: LIST_INPUT,
          output: patterned("output"),
        },
        { result: { items: [] }, page: LAST_PAGE }
      )
    ).toThrow(
      /its output has a pattern property "\^\[a-z\]\+\$" that matches "page"/
    );
  });

  it("counts `format` in the input's most keys only when a call sends it", async () => {
    const operation: AgentOperation = {
      ...GET_ENTRY,
      id: "counted.get",
      input: z
        .object({
          collection: z.string().optional(),
          id: z.string().optional(),
          status: z.string().optional(),
        })
        .strict()
        .meta({ maxProperties: 2 }),
    };
    const toolSet = oneToolDoor("get_counted", operation, { result: {} });
    // The listed schema, checked by the protocol library's own validator.
    const listed = fromJsonSchema(
      toolSet.tools[0]?.inputSchema as Parameters<typeof fromJsonSchema>[0]
    );
    const accepts = async (call: Record<string, unknown>) =>
      !(await listed["~standard"].validate(call)).issues;
    expect(await accepts({ collection: "posts", id: "1" })).toBe(true);
    expect(
      await accepts({ collection: "posts", id: "1", format: "detailed" })
    ).toBe(true);
    // Without `format`, the operation's own limit holds, as its check does.
    expect(
      await accepts({ collection: "posts", id: "1", status: "draft" })
    ).toBe(false);
    expect(
      await accepts({
        collection: "posts",
        id: "1",
        status: "draft",
        format: "detailed",
      })
    ).toBe(false);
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
