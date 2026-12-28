/**
 * Nextly's entry in a JSON MCP file (Claude Code's `.mcp.json`, Grok Build's `.cursor/mcp.json`).
 *
 * - a new file holds the `nextly` server, running `npx --no nextly@<version> mcp`, and Nextly owns
 *   it from then on;
 * - with other servers present, only `nextly` is added: every other server, top-level key and
 *   value stays as it was, in its order, in the file's own indentation;
 * - Nextly's own entry (on its record) is brought up to date in Nextly's keys only, an `env` the
 *   person added kept; the same file a second time changes nothing;
 * - a `nextly` server the person wrote is left as it is by a refresh, and taken over by setup only
 *   with a plan line that says so;
 * - a file Nextly can't read as plain JSON (comments) is left alone, never rewritten.
 *
 * What separates a correct writer from a plausible broken one: an entry without `--no` (npx would
 * then install `nextly` from the registry where the project lacks one) or without the version (npx
 * would run a `nextly` installed globally), a writer that replaces `mcpServers` whole and drops the
 * other servers, one that replaces Nextly's entry whole and drops its `env`, one that rewrites a
 * server the person wrote on a refresh, and one that rewrites a commented file.
 */
import { describe, expect, it } from "vitest";

import type { FileEdit, Owned } from "../file-edit";
import { editJsonServers, jsonServersNameNextly } from "../json-servers";

const VERSION = "0.0.2-alpha.95";
const ENTRY = {
  type: "stdio",
  command: "npx",
  args: ["--no", `nextly@${VERSION}`, "mcp"],
};
const OWNED: Owned = { mcpServers: ["nextly"] };

/** The new text of a written edit. */
function written(edit: FileEdit): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

/** `text` edited as setup edits it, Nextly owning `owned`. */
function setup(text: string | undefined, owned: Owned = {}) {
  return editJsonServers(text, { version: VERSION, owned, mode: "setup" });
}

describe("Nextly's entry in a JSON MCP file", () => {
  it("writes a new file with the nextly server pinned to the project's nextly, never installing one, and owns it", () => {
    const { edit, owned } = setup(undefined);
    expect(JSON.parse(written(edit))).toEqual({
      mcpServers: { nextly: ENTRY },
    });
    expect(edit.kind === "write" && edit.created).toBe(true);
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "add",
        what: `the "nextly" server: npx --no nextly@${VERSION} mcp`,
      },
    ]);
    expect(owned).toEqual(OWNED);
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
    const text = written(setup(before).edit);
    const after = JSON.parse(text) as { mcpServers: Record<string, unknown> };
    const original = JSON.parse(before) as typeof after;
    expect(after).toEqual({
      ...original,
      mcpServers: { ...original.mcpServers, nextly: ENTRY },
    });
    expect(Object.keys(after)).toEqual(["$schema", "mcpServers", "servers"]);
    // The file's own indentation, four spaces.
    expect(text).toContain('\n    "mcpServers": {\n        "made-up"');
  });

  it("brings its own older entry up to date in Nextly's keys, keeping the person's env", () => {
    const before = JSON.stringify({
      mcpServers: {
        nextly: {
          command: "npx",
          args: ["nextly", "mcp"],
          env: { DEBUG: "1" },
        },
      },
    });
    const { edit, owned } = editJsonServers(before, {
      version: VERSION,
      owned: OWNED,
      mode: "refresh",
    });
    expect(JSON.parse(written(edit))).toEqual({
      mcpServers: { nextly: { ...ENTRY, env: { DEBUG: "1" } } },
    });
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "update",
        what: `the "nextly" server: npx nextly mcp → npx --no nextly@${VERSION} mcp`,
      },
    ]);
    expect(owned).toEqual(OWNED);
    // Written again, nothing is left to change.
    expect(
      editJsonServers(written(edit), {
        version: VERSION,
        owned: OWNED,
        mode: "refresh",
      }).edit.kind
    ).toBe("unchanged");
  });

  it("keeps the person's servers and keys that share a name with what every object inherits", () => {
    // Written as text: an object literal's `__proto__` sets its prototype rather than a key.
    const before = `{
  "mcpServers": {
    "constructor": { "command": "a" },
    "toString": { "command": "b" },
    "__proto__": { "command": "c" },
    "nextly": {
      "command": "npx",
      "args": ["nextly", "mcp"],
      "constructor": "theirs",
      "toString": "theirs",
      "__proto__": "theirs"
    }
  }
}
`;
    const { edit } = editJsonServers(before, {
      version: VERSION,
      owned: OWNED,
      mode: "refresh",
    });
    const servers = (
      JSON.parse(written(edit)) as { mcpServers: Record<string, unknown> }
    ).mcpServers;
    /** `object`'s own value at `key`, never one it inherits. */
    const own = (object: unknown, key: string): unknown =>
      Object.getOwnPropertyDescriptor(object, key)?.value;
    expect(Object.keys(servers)).toEqual([
      "constructor",
      "toString",
      "__proto__",
      "nextly",
    ]);
    expect(own(own(servers, "constructor"), "command")).toBe("a");
    expect(own(own(servers, "toString"), "command")).toBe("b");
    expect(own(own(servers, "__proto__"), "command")).toBe("c");
    const nextly = own(servers, "nextly");
    expect(Object.keys(nextly as object)).toEqual([
      "command",
      "args",
      "constructor",
      "toString",
      "__proto__",
      "type",
    ]);
    for (const key of ["constructor", "toString", "__proto__"]) {
      expect(own(nextly, key)).toBe("theirs");
    }
    expect(own(nextly, "args")).toEqual(ENTRY.args);
  });

  it("leaves a nextly server the person wrote alone on a refresh, and says so when setup takes it over", () => {
    const before = JSON.stringify({
      mcpServers: { nextly: { command: "node", args: ["./my-own-server.js"] } },
    });
    const refreshed = editJsonServers(before, {
      version: VERSION,
      owned: {},
      mode: "refresh",
    });
    expect(refreshed.edit.kind).toBe("unchanged");
    expect(refreshed.owned).toEqual({});

    const taken = setup(before);
    expect(taken.edit.kind === "write" && taken.edit.changes).toEqual([
      {
        action: "update",
        what: `the "nextly" server, written by hand: Nextly takes it over: node (its arguments not shown) → npx --no nextly@${VERSION} mcp`,
      },
    ]);
    expect(taken.owned).toEqual(OWNED);
  });

  it("never shows the arguments of a server the person wrote, which may hold a credential", () => {
    const before = JSON.stringify({
      mcpServers: {
        nextly: { command: "my-wrapper", args: ["--token", "s3cr3t-value"] },
      },
    });
    const taken = setup(before);
    const said = JSON.stringify(
      taken.edit.kind === "write" ? taken.edit.changes : []
    );
    expect(said).toContain("my-wrapper (its arguments not shown)");
    expect(said).not.toContain("s3cr3t-value");
  });

  it("leaves a file it can't read as plain JSON alone", () => {
    const commented = '{\n  // my servers\n  "mcpServers": {}\n}\n';
    expect(setup(commented).edit).toMatchObject({ kind: "unreadable" });
    expect(setup('{ "mcpServers": [] }').edit).toMatchObject({
      kind: "unreadable",
      reason: 'its "mcpServers" is not an object',
    });
    expect(setup('{ "mcpServers": { "nextly": "npx" } }').edit).toMatchObject({
      kind: "unreadable",
    });
    expect(setup("[]").edit).toMatchObject({ kind: "unreadable" });
  });

  it("tells a file that names a nextly server from one that doesn't", () => {
    expect(jsonServersNameNextly(written(setup(undefined).edit))).toBe(true);
    expect(jsonServersNameNextly('{ "mcpServers": { "other": {} } }')).toBe(
      false
    );
    expect(jsonServersNameNextly(undefined)).toBe(false);
    expect(jsonServersNameNextly("{ // no")).toBe(false);
  });
});
