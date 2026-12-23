/**
 * Nextly's entry in a JSON MCP file (Claude Code's `.mcp.json`, Grok Build's `.cursor/mcp.json`).
 *
 * - a new file holds the `nextly` server, running `npx --no nextly mcp`;
 * - with other servers present, only `nextly` is added: every other server, top-level key and
 *   value stays as it was, in its order, in the file's own indentation;
 * - an older `nextly` entry is brought up to date in Nextly's keys only, an `env` the person added
 *   kept; the same file a second time changes nothing;
 * - a file Nextly can't read as plain JSON (comments) is left alone, never rewritten.
 *
 * What separates a correct writer from a plausible broken one: an entry without `--no` (npx would
 * then install `nextly` from the registry where the project lacks it), a writer that replaces
 * `mcpServers` whole and drops the other servers, one that replaces Nextly's entry whole and drops
 * its `env`, and one that rewrites a commented file from a parse that lost the comments.
 */
import { describe, expect, it } from "vitest";

import { editJsonServers, jsonServersHoldNextly } from "../json-servers";

/** The new text of a written edit. */
function written(edit: ReturnType<typeof editJsonServers>): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

describe("Nextly's entry in a JSON MCP file", () => {
  it("writes a new file with the nextly server running the project's own nextly mcp, never installing one", () => {
    const edit = editJsonServers(undefined);
    expect(JSON.parse(written(edit))).toEqual({
      mcpServers: {
        nextly: {
          type: "stdio",
          command: "npx",
          args: ["--no", "nextly", "mcp"],
        },
      },
    });
    expect(edit.kind === "write" && edit.created).toBe(true);
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "add", what: 'the "nextly" server: npx --no nextly mcp' },
    ]);
  });

  it("adds only the nextly server, keeping every other server and key as it was", () => {
    const before = `{
    "$schema": "https://example.test/mcp.schema.json",
    "mcpServers": {
        "made-up": {
            "command": "/usr/local/bin/made-up",
            "args": ["--port", "4000"],
            "env": { "TOKEN": "\${MADE_UP_TOKEN}" }
        }
    },
    "servers": { "other-tool": { "url": "https://example.test" } }
}
`;
    const after = JSON.parse(written(editJsonServers(before))) as {
      mcpServers: Record<string, unknown>;
    };
    const original = JSON.parse(before) as typeof after;
    expect(after).toEqual({
      ...original,
      mcpServers: {
        ...original.mcpServers,
        nextly: {
          type: "stdio",
          command: "npx",
          args: ["--no", "nextly", "mcp"],
        },
      },
    });
    expect(Object.keys(after)).toEqual(["$schema", "mcpServers", "servers"]);
    // The file's own indentation, four spaces.
    expect(written(editJsonServers(before))).toContain(
      '\n    "mcpServers": {\n        "made-up"'
    );
  });

  it("brings an older nextly entry up to date in Nextly's keys, keeping the person's env", () => {
    const before = JSON.stringify({
      mcpServers: {
        nextly: {
          command: "npx",
          args: ["nextly", "mcp"],
          env: { DEBUG: "1" },
        },
      },
    });
    const edit = editJsonServers(before);
    expect(JSON.parse(written(edit))).toEqual({
      mcpServers: {
        nextly: {
          command: "npx",
          args: ["--no", "nextly", "mcp"],
          env: { DEBUG: "1" },
          type: "stdio",
        },
      },
    });
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "update",
        what: 'the "nextly" server: npx nextly mcp → npx --no nextly mcp',
      },
    ]);
    expect(edit.kind === "write" && edit.created).toBe(false);
    // Written again, nothing is left to change.
    expect(editJsonServers(written(edit)).kind).toBe("unchanged");
  });

  it("leaves a file it can't read as plain JSON alone", () => {
    const commented = '{\n  // my servers\n  "mcpServers": {}\n}\n';
    expect(editJsonServers(commented)).toMatchObject({ kind: "unreadable" });
    expect(editJsonServers('{ "mcpServers": [] }')).toMatchObject({
      kind: "unreadable",
      reason: 'its "mcpServers" is not an object',
    });
    expect(
      editJsonServers('{ "mcpServers": { "nextly": "npx" } }')
    ).toMatchObject({
      kind: "unreadable",
    });
    expect(editJsonServers("[]")).toMatchObject({ kind: "unreadable" });
  });

  it("tells a file that holds the nextly server from one that doesn't", () => {
    expect(jsonServersHoldNextly(written(editJsonServers(undefined)))).toBe(
      true
    );
    expect(jsonServersHoldNextly('{ "mcpServers": { "other": {} } }')).toBe(
      false
    );
    expect(jsonServersHoldNextly(undefined)).toBe(false);
    expect(jsonServersHoldNextly("{ // no")).toBe(false);
  });
});
