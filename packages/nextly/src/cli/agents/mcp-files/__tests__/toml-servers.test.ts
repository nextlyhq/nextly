/**
 * Nextly's tables in the TOML project config of OpenAI's coding agent.
 *
 * - a new file holds `[mcp_servers.nextly]` running `npx --no nextly@<version> mcp`, and, with the
 *   rules, a `[mcp_servers.nextly.tools.<tool>]` table with `approval_mode = "prompt"` per risky
 *   tool; Nextly owns each from then on;
 * - with other servers and settings present, every other line stays byte for byte, and Nextly's
 *   tables are added after them;
 * - its own older server table has its `command` and `args` replaced in place, its other keys kept,
 *   and a line inside a multi-line string (an `env` value) never read or changed as a key;
 * - a prompt table Nextly owns for a tool that is no longer risky is taken out; a tool table the
 *   person wrote stays, even for a risky tool; without the rules no tool table is touched;
 * - a server the person wrote is left as it is by a refresh;
 * - a layout Nextly can't edit safely is left alone; a line that only looks like a header inside a
 *   multi-line string is not taken for one; Windows line endings are kept.
 *
 * What separates a correct writer from a plausible broken one: a server without `--no` or its
 * version, a writer that rewrites the whole file and loses comments or another server, one that
 * drops the person's `env` or edits the text inside it, one that removes or rewrites a tool table
 * the person wrote, and a line scan that edits text inside a string.
 */
import { describe, expect, it } from "vitest";

import { codexConfigNamesNextly, editCodexConfig } from "../toml-servers";
import type { FileEdit, Owned } from "../file-edit";

const VERSION = "0.0.2-alpha.95";
const ARGS = `args = ["--no", "nextly@${VERSION}", "mcp"]`;

/** The new text of a written edit. */
function written(edit: FileEdit): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

/** `text` edited as setup edits it with the rules, Nextly owning `owned`. */
function setup(text: string | undefined, owned: Owned = {}) {
  return editCodexConfig(text, {
    version: VERSION,
    owned,
    mode: "setup",
    promptTools: ["cancel_jobs"],
  });
}

describe("Nextly's tables in Codex's project config", () => {
  it("writes a new file with Nextly's server, and a prompt before each risky tool, and owns them", () => {
    const { edit, owned } = setup(undefined);
    expect(written(edit)).toBe(
      [
        "[mcp_servers.nextly]",
        'command = "npx"',
        ARGS,
        "",
        "[mcp_servers.nextly.tools.cancel_jobs]",
        'approval_mode = "prompt"',
        "",
      ].join("\n")
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "add",
        what: `the "nextly" server: npx --no nextly@${VERSION} mcp`,
      },
      { action: "add", what: "ask before the cancel_jobs tool" },
    ]);
    expect(owned).toEqual({ mcp_servers: ["nextly"], tools: ["cancel_jobs"] });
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
    const after = written(setup(before).edit);
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      [
        "",
        "[mcp_servers.nextly]",
        'command = "npx"',
        ARGS,
        "",
        "[mcp_servers.nextly.tools.cancel_jobs]",
        'approval_mode = "prompt"',
        "",
      ].join("\n")
    );
  });

  it("brings its own older server table up to date in place, keeping the person's keys and the text inside their strings", () => {
    const before = [
      "[mcp_servers.nextly]",
      "command = 'npx'",
      'args = ["nextly", "mcp"]',
      "env = { WORKER_CONFIG = '''",
      'command = "worker"',
      'args = ["--queue", "mail"]',
      "''' }",
      "startup_timeout_sec = 30",
      "",
    ].join("\n");
    const { edit } = editCodexConfig(before, {
      version: VERSION,
      owned: { mcp_servers: ["nextly"] },
      mode: "refresh",
    });
    expect(written(edit)).toBe(
      [
        "[mcp_servers.nextly]",
        'command = "npx"',
        ARGS,
        "env = { WORKER_CONFIG = '''",
        'command = "worker"',
        'args = ["--queue", "mail"]',
        "''' }",
        "startup_timeout_sec = 30",
        "",
      ].join("\n")
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "update",
        what: `the "nextly" server: npx nextly mcp → npx --no nextly@${VERSION} mcp`,
      },
    ]);
    expect(
      editCodexConfig(written(edit), {
        version: VERSION,
        owned: { mcp_servers: ["nextly"] },
        mode: "refresh",
      }).edit.kind
    ).toBe("unchanged");
  });

  it("keeps the person's keys that share a name with what every object inherits, in its server table and a tool table", () => {
    // `constructor`, `toString` and `__proto__` are names every object answers to without holding
    // them, so a lookup that isn't of the object's own keys takes them for keys Nextly writes.
    const theirs = [
      'constructor = "theirs"',
      'toString = "theirs"',
      '__proto__ = "theirs"',
    ];
    const before = [
      "[mcp_servers.nextly]",
      "command = 'npx'",
      'args = ["nextly", "mcp"]',
      ...theirs,
      "",
      "[mcp_servers.nextly.tools.cancel_jobs]",
      'approval_mode = "auto"',
      ...theirs,
      "",
    ].join("\n");
    const { edit } = editCodexConfig(before, {
      version: VERSION,
      owned: { mcp_servers: ["nextly"], tools: ["cancel_jobs"] },
      mode: "refresh",
      promptTools: ["cancel_jobs"],
    });
    expect(written(edit)).toBe(
      [
        "[mcp_servers.nextly]",
        'command = "npx"',
        ARGS,
        ...theirs,
        "",
        "[mcp_servers.nextly.tools.cancel_jobs]",
        'approval_mode = "prompt"',
        ...theirs,
        "",
      ].join("\n")
    );
  });

  it("leaves a server the person wrote alone on a refresh", () => {
    const before =
      '[mcp_servers.nextly]\ncommand = "node"\nargs = ["my-server.js"]\n';
    const { edit, owned } = editCodexConfig(before, {
      version: VERSION,
      owned: {},
      mode: "refresh",
    });
    expect(edit.kind).toBe("unchanged");
    expect(owned).toEqual({});
  });

  it("never shows the arguments of a server the person wrote, which may hold a credential", () => {
    const before =
      '[mcp_servers.nextly]\ncommand = "my-wrapper"\nargs = ["--token", "s3cr3t-value"]\n';
    const { edit } = setup(before);
    const said = JSON.stringify(edit.kind === "write" ? edit.changes : []);
    expect(said).toContain("my-wrapper (its arguments not shown)");
    expect(said).not.toContain("s3cr3t-value");
  });

  it("takes out only a prompt table it owns, and never one the person wrote", () => {
    const before = [
      "[mcp_servers.nextly]",
      'command = "npx"',
      ARGS,
      "",
      "[mcp_servers.nextly.tools.list_jobs]",
      'approval_mode = "prompt"',
      "",
      "[mcp_servers.nextly.tools.get_jobs]",
      'approval_mode = "prompt"',
      "",
      "[mcp_servers.nextly.tools.cancel_jobs]",
      'approval_mode = "approve"',
      "",
    ].join("\n");
    // Nextly wrote the server and list_jobs's prompt; get_jobs's prompt and cancel_jobs's table
    // are the person's.
    const { edit, owned } = setup(before, {
      mcp_servers: ["nextly"],
      tools: ["list_jobs"],
    });
    const after = written(edit);
    expect(after).not.toContain("tools.list_jobs");
    expect(after).toContain(
      '[mcp_servers.nextly.tools.get_jobs]\napproval_mode = "prompt"'
    );
    // A risky tool's table the person wrote stays as they wrote it.
    expect(after).toContain(
      '[mcp_servers.nextly.tools.cancel_jobs]\napproval_mode = "approve"'
    );
    expect(edit.kind === "write" && edit.changes).toEqual([
      {
        action: "remove",
        what: "asking before the list_jobs tool: it is no longer risky",
      },
    ]);
    expect(owned).toEqual({ mcp_servers: ["nextly"] });
    // Without the rules, no tool table is touched, and those on the record stay Nextly's.
    const noRules = editCodexConfig(before, {
      version: VERSION,
      owned: { mcp_servers: ["nextly"], tools: ["list_jobs"] },
      mode: "refresh",
    });
    expect(noRules.edit.kind).toBe("unchanged");
    expect(noRules.owned).toEqual({
      mcp_servers: ["nextly"],
      tools: ["list_jobs"],
    });
  });

  it("leaves alone a layout it can't edit safely", () => {
    expect(
      setup('mcp_servers = { other = { command = "x" } }\n').edit
    ).toMatchObject({
      kind: "unreadable",
    });
    expect(setup('mcp_servers.nextly.command = "npx"\n').edit).toMatchObject({
      kind: "unreadable",
    });
    expect(
      setup('[mcp_servers]\nnextly = { command = "npx" }\n').edit
    ).toMatchObject({
      kind: "unreadable",
    });
    expect(setup('[[mcp_servers.list]]\ncommand = "x"\n').edit).toMatchObject({
      kind: "unreadable",
    });
    expect(
      setup('[mcp_servers.nextly]\nargs = [\n  "nextly",\n]\n', {
        mcp_servers: ["nextly"],
      }).edit
    ).toMatchObject({ kind: "unreadable" });
    // Another server's dotted keys leave room for Nextly's table.
    expect(setup('mcp_servers.other.command = "x"\n').edit.kind).toBe("write");
  });

  it("leaves alone a file naming a key with escapes, which matching by text would add again", () => {
    // `"\u006eextly"` is `nextly`: read by its text it would be missed, and a second
    // `[mcp_servers.nextly]` table added, which no TOML reader accepts.
    for (const text of [
      '[mcp_servers."\\u006eextly"]\ncommand = "node"\n',
      'mcp_servers."\\u006eextly".command = "node"\n',
      '[mcp_servers.nextly]\n"comm\\u0061nd" = "node"\n',
    ]) {
      expect(setup(text).edit).toEqual({
        kind: "unreadable",
        reason:
          "a key in it is written with escapes, which Nextly doesn't read",
      });
    }
    // An escape in a value is no key: another server's array of paths is edited around as before.
    const values = '[mcp_servers.github]\nargs = [\n  "C:\\\\tools",\n]\n';
    expect(written(setup(values).edit).startsWith(values)).toBe(true);
  });

  it("never takes a line inside a multi-line string for a header, and keeps Windows line endings", () => {
    const before = [
      'notes = """',
      "[mcp_servers.nextly]",
      'command = "not a real key"',
      '"""',
      "",
    ].join("\r\n");
    const after = written(
      editCodexConfig(before, { version: VERSION, owned: {}, mode: "setup" })
        .edit
    );
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      `\r\n[mcp_servers.nextly]\r\ncommand = "npx"\r\n${ARGS}\r\n`
    );
    expect(codexConfigNamesNextly(before)).toBe(false);
    expect(codexConfigNamesNextly(after)).toBe(true);
  });
});
