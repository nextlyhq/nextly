/**
 * An operation that takes a secret input (a provider's key) is never served as a tool, even
 * marked for agents and on the door: a chat keeps what was said in it, so a key typed there would
 * stay in its history.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { AgentOperation } from "../operation";
import { toolSetWithTable } from "../tool-set";

import { FIND_ENTRIES, fixtureSource, FIXTURE_TABLE } from "./fixtures";

/** Marked for agents and on every door, but taking a key. */
const SAVE_KEY: AgentOperation = {
  id: "keys.save",
  summary: "Save a key.",
  description: "Saves a provider's key, sealed.",
  input: z.object({ provider: z.string(), key: z.string() }).strict(),
  output: z.object({ saved: z.boolean() }).strict(),
  level: "change",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["chat", "site"],
  chatExposed: true,
  secretInputs: [{ field: "key" }],
};

describe("a secret input on the chat door", () => {
  it("serves no tool for the operation, and the rest as before", () => {
    const source = fixtureSource([FIND_ENTRIES, SAVE_KEY]);
    const tools = toolSetWithTable(
      {
        ...source,
        toolNameOf: operation =>
          operation.id === SAVE_KEY.id
            ? "save_key"
            : source.toolNameOf(operation),
      },
      { door: "chat" },
      [...FIXTURE_TABLE, { name: "save_key", operation: "keys.save" }]
    ).tools.map(tool => tool.name);
    expect(tools).toContain("find_entries");
    expect(tools).not.toContain("save_key");
  });
});
