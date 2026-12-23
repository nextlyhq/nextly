/**
 * Nextly's tables in Codex's project `.codex/config.toml`.
 *
 * - a new file holds `[mcp_servers.nextly]` running `npx --no nextly mcp`, and, with the rules, a
 *   `[mcp_servers.nextly.tools.<tool>]` table with `approval_mode = "prompt"` per risky tool;
 * - with other servers and settings present, every other line stays byte for byte, and Nextly's
 *   tables are added after them;
 * - an older Nextly server table has its `command` and `args` replaced in place, its other keys
 *   kept; written again, nothing changes;
 * - a prompt table Nextly wrote for a tool that is no longer risky is taken out; a tool table the
 *   person wrote, or one for a tool Nextly doesn't name, stays; without the rules no tool table
 *   is touched;
 * - a layout Nextly can't edit safely (every server inline, Nextly's server as dotted keys, an
 *   array of server tables) is left alone; a line that only looks like a header inside a
 *   multi-line string is not taken for one; Windows line endings are kept.
 *
 * What separates a correct writer from a plausible broken one: a server without `--no`, a writer
 * that rewrites the whole file and loses comments or another server, one that drops the person's
 * `env` from Nextly's table, one that removes a tool table the person wrote, and a line scan that
 * edits text inside a string.
 */
import { describe, expect, it } from "vitest";

import { codexConfigHoldsNextly, editCodexConfig } from "../codex-config";

/** The new text of a written edit. */
function written(edit: ReturnType<typeof editCodexConfig>): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

const RULES = {
  promptTools: ["cancel_job"],
  knownTools: new Set(["cancel_job", "list_jobs", "get_job"]),
};

describe("Nextly's tables in Codex's project config", () => {
  it("writes a new file with Nextly's server, and a prompt before each risky tool", () => {
    const edit = editCodexConfig(undefined, RULES);
    expect(written(edit)).toBe(
      [
        "[mcp_servers.nextly]",
        'command = "npx"',
        'args = ["--no", "nextly", "mcp"]',
        "",
        "[mcp_servers.nextly.tools.cancel_job]",
        'approval_mode = "prompt"',
        "",
      ].join("\n")
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "add", what: 'the "nextly" server: npx --no nextly mcp' },
      { action: "add", what: "ask before the cancel_job tool" },
    ]);
  });

  it("keeps every other line as it was and adds Nextly's tables after them", () => {
    const before = [
      "# my Codex project settings",
      'model = "gpt-5"',
      "",
      "[mcp_servers.made-up]",
      'command = "made-up"',
      'args = ["--port", "4000"] # the port',
      "",
      "[mcp_servers.made-up.env]",
      'TOKEN = "abc"',
      "",
    ].join("\n");
    const after = written(editCodexConfig(before, RULES));
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      [
        "",
        "[mcp_servers.nextly]",
        'command = "npx"',
        'args = ["--no", "nextly", "mcp"]',
        "",
        "[mcp_servers.nextly.tools.cancel_job]",
        'approval_mode = "prompt"',
        "",
      ].join("\n")
    );
  });

  it("brings an older server table up to date in place, keeping the person's keys", () => {
    const before = [
      "[mcp_servers.nextly]",
      "command = 'npx'",
      'args = ["nextly", "mcp"]',
      "startup_timeout_sec = 30",
      "",
      "[mcp_servers.nextly.env]",
      'DEBUG = "1"',
      "",
    ].join("\n");
    const edit = editCodexConfig(before);
    expect(written(edit)).toBe(
      [
        "[mcp_servers.nextly]",
        'command = "npx"',
        'args = ["--no", "nextly", "mcp"]',
        "startup_timeout_sec = 30",
        "",
        "[mcp_servers.nextly.env]",
        'DEBUG = "1"',
        "",
      ].join("\n")
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "update",
        what: 'the "nextly" server: npx nextly mcp → npx --no nextly mcp',
      },
    ]);
    expect(editCodexConfig(written(edit)).kind).toBe("unchanged");
  });

  it("takes out only a prompt Nextly wrote for a tool no longer risky", () => {
    const before = [
      "[mcp_servers.nextly]",
      'command = "npx"',
      'args = ["--no", "nextly", "mcp"]',
      "",
      "[mcp_servers.nextly.tools.list_jobs]",
      'approval_mode = "prompt"',
      "",
      "[mcp_servers.nextly.tools.get_job]",
      'approval_mode = "prompt"',
      "output_token_limit = 4000",
      "",
      "[mcp_servers.nextly.tools.someone_elses]",
      'approval_mode = "prompt"',
      "",
    ].join("\n");
    const edit = editCodexConfig(before, RULES);
    const after = written(edit);
    // list_jobs held only Nextly's prompt: moved off. get_job holds the person's own key, and
    // someone_elses is no tool of Nextly's: both stay.
    expect(after).not.toContain("tools.list_jobs");
    expect(after).toContain(
      '[mcp_servers.nextly.tools.get_job]\napproval_mode = "prompt"\noutput_token_limit = 4000'
    );
    expect(after).toContain("[mcp_servers.nextly.tools.someone_elses]");
    expect(after).toContain(
      '[mcp_servers.nextly.tools.cancel_job]\napproval_mode = "prompt"'
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "remove",
        what: "asking before the list_jobs tool: it is no longer risky",
      },
      { action: "add", what: "ask before the cancel_job tool" },
    ]);
    // Without the rules, no tool table is touched.
    expect(editCodexConfig(before).kind).toBe("unchanged");
  });

  it("leaves alone a layout it can't edit safely", () => {
    expect(
      editCodexConfig('mcp_servers = { other = { command = "x" } }\n', RULES)
    ).toMatchObject({ kind: "unreadable" });
    expect(
      editCodexConfig('mcp_servers.nextly.command = "npx"\n', RULES)
    ).toMatchObject({ kind: "unreadable" });
    expect(
      editCodexConfig('[mcp_servers]\nnextly = { command = "npx" }\n', RULES)
    ).toMatchObject({ kind: "unreadable" });
    expect(
      editCodexConfig('[[mcp_servers.list]]\ncommand = "x"\n', RULES)
    ).toMatchObject({ kind: "unreadable" });
    expect(
      editCodexConfig('[mcp_servers.nextly]\nargs = [\n  "nextly",\n]\n', RULES)
    ).toMatchObject({ kind: "unreadable" });
    // Another server's dotted keys leave room for Nextly's table.
    expect(
      editCodexConfig('mcp_servers.other.command = "x"\n', RULES).kind
    ).toBe("write");
  });

  it("never takes a line inside a multi-line string for a header, and keeps Windows line endings", () => {
    const before = [
      'notes = """',
      "[mcp_servers.nextly]",
      'command = "not a real key"',
      '"""',
      "",
    ].join("\r\n");
    const after = written(editCodexConfig(before));
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      '\r\n[mcp_servers.nextly]\r\ncommand = "npx"\r\nargs = ["--no", "nextly", "mcp"]\r\n'
    );
    expect(codexConfigHoldsNextly(before)).toBe(false);
    expect(codexConfigHoldsNextly(after)).toBe(true);
  });
});
