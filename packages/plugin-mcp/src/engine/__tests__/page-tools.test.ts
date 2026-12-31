/**
 * The tools that build pages, whose operations the Page Builder brings: that each row of the table
 * names one of its operations, by the name the Page Builder gives it; that a site without it has
 * none of them; and that no door apps from outside come by ever does, whatever an operation's own
 * marks say.
 *
 * The Page Builder's names are read from its source, so neither side can rename one alone.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { TOOL_TABLE } from "../names";
import type { AgentOperation, Door } from "../operation";
import { buildToolSet } from "../tool-set";

/** The names of the tools that build pages, as they are published. */
const PAGE_TOOLS = [
  "list_blocks",
  "get_block_schema",
  "get_page",
  "validate_page",
  "update_page",
  "get_site_context",
];

interface NamedOperation {
  readonly id: string;
  readonly toolName: string;
}

/** The Page Builder's operations, by a computed path: this package doesn't depend on it. */
async function pageOperations(): Promise<NamedOperation[]> {
  const from = new URL(
    "../../../../plugin-page-builder/src/page-tools/names.ts",
    import.meta.url
  ).href;
  const { PAGE_OPERATIONS } = (await import(/* @vite-ignore */ from)) as {
    PAGE_OPERATIONS: Record<string, NamedOperation>;
  };
  return Object.values(PAGE_OPERATIONS);
}

const rows = TOOL_TABLE.filter(
  ({ name, operation }) => PAGE_TOOLS.includes(name) && operation !== null
);

/** An operation of each row, marked for every agent there is: what a mistaken mark would do. */
const operationOf = (id: string): AgentOperation => ({
  id,
  summary: "Work on a page",
  description: "Works on a page.",
  input: z.strictObject({
    limit: z.number().optional(),
    after: z.string().optional(),
    rev: z.string().optional(),
  }),
  output: z.object({ meta: z.object({}).optional() }),
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site", "chat"],
  chatExposed: true,
});

const built = (ids: readonly string[], door: Door) =>
  buildToolSet<null>(
    {
      operations: ids.map(operationOf),
      toolNameOf: ({ id }) =>
        rows.find(row => row.operation === id)?.name ?? id,
      run: () => Promise.reject(new Error("no call here reaches a run")),
    },
    { door }
  );

describe("the tools that build pages", () => {
  it("each run the Page Builder's operation of that name", async () => {
    const theirs = await pageOperations();
    expect(rows.length).toBeGreaterThan(0);
    for (const { name, operation } of rows) {
      expect(
        theirs.find(({ id }) => id === operation)?.toolName,
        `${name} runs "${operation}"`
      ).toBe(name);
    }
  });

  it("are on both doors a coding tool comes by, and on neither without the Page Builder", () => {
    const ids = rows.map(({ operation }) => String(operation));
    for (const door of ["local", "site"] as const) {
      expect(built(ids, door).tools.map(({ name }) => name)).toEqual(
        rows.map(({ name }) => name)
      );
      expect(built([], door).tools).toEqual([]);
    }
  });

  it("are on no door apps from outside come by, whatever their operations' marks say", () => {
    const chat = built(
      rows.map(({ operation }) => String(operation)),
      "chat"
    );
    expect(
      chat.tools,
      "Apps from outside look and read content only. A person decides before they build pages: stop here and ask. Don't change this test to let it through."
    ).toEqual([]);
    expect(chat.passedOver).toEqual(rows.map(({ operation }) => operation));
  });
});
