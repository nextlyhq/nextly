/**
 * Each coding tool's rules file, written from a set of rules: Claude Code's `.claude/settings.json`,
 * Grok Build's `.cursor/permissions.json` and Codex's `.codex/rules/nextly.rules`.
 *
 * - a new file holds exactly Nextly's rules;
 * - a rule the person added by hand, and every other key and setting, stays as it was, in place;
 * - a rule of Nextly's shape whose command now belongs in another set is moved: taken out of the
 *   list it no longer belongs in, and written in the one it does; written again, nothing changes;
 * - Grok Build's plan carries the warning that its list replaces each person's own in-app
 *   allowlist for the project;
 * - in Codex's file, Nextly's rules sit between its markers, and rules outside them stay;
 * - a file Nextly can't read safely is left alone.
 *
 * What separates a correct writer from a plausible broken one: one that replaces a whole list and
 * drops the person's own rules, one that only ever adds (so an operation that became risky keeps
 * its allow rule), one that takes out a rule for a command it doesn't know, and one that rewrites
 * Codex's file whole.
 */
import { describe, expect, it } from "vitest";

import type { FileEdit } from "../../agents/mcp-files/file-edit";
import {
  claudeSettingsHoldNextly,
  editClaudeSettings,
} from "../claude-settings";
import { codexRulesHoldNextly, editCodexRules } from "../codex-rules";
import {
  CURSOR_ALLOWLIST_NOTES,
  cursorPermissionsHoldNextly,
  editCursorPermissions,
} from "../cursor-permissions";
import type { CommandSet, RuleSets } from "../rule-sets";

/** Sets as the list would give them: two reads, one change on a site, one risky tool. */
function sets(
  commands: Record<string, CommandSet> = {
    "jobs list": "read",
    commands: "read",
    "jobs cancel": "site-change",
    "sites add": "none",
  },
  riskyTools: string[] = ["cancel_jobs"]
): RuleSets {
  const entries = Object.entries(commands);
  return {
    reads: entries.filter(([, set]) => set === "read").map(([words]) => words),
    siteChanges: entries
      .filter(([, set]) => set === "site-change")
      .map(([words]) => words),
    riskyTools,
    commands: new Map(entries),
    tools: new Set(["cancel_jobs", "list_jobs", "get_jobs"]),
  };
}

/** The new text of a written edit. */
function written(edit: FileEdit): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

describe("Claude Code's project settings", () => {
  it("writes a new file with exactly Nextly's allow and ask rules", () => {
    expect(JSON.parse(written(editClaudeSettings(undefined, sets())))).toEqual({
      permissions: {
        allow: ["Bash(npx nextly jobs list *)", "Bash(npx nextly commands *)"],
        ask: [
          "Bash(npx nextly jobs cancel *--site*)",
          "mcp__nextly__cancel_jobs",
        ],
      },
    });
  });

  it("keeps a rule added by hand, and every other setting, in place", () => {
    const before = JSON.stringify(
      {
        model: "opus",
        permissions: {
          allow: ["Bash(git status)", "Bash(npx nextly migrate *)"],
          deny: ["Read(./.env)"],
          defaultMode: "acceptEdits",
        },
        hooks: { PreToolUse: [] },
      },
      null,
      2
    );
    const after = JSON.parse(written(editClaudeSettings(before, sets()))) as {
      permissions: { allow: string[]; deny: string[]; ask: string[] };
    };
    expect(after).toMatchObject({
      model: "opus",
      hooks: { PreToolUse: [] },
      permissions: { deny: ["Read(./.env)"], defaultMode: "acceptEdits" },
    });
    // The person's rules first, where they were; `migrate` is no command of the list, so its rule
    // is never Nextly's to move, whatever its shape.
    expect(after.permissions.allow).toEqual([
      "Bash(git status)",
      "Bash(npx nextly migrate *)",
      "Bash(npx nextly jobs list *)",
      "Bash(npx nextly commands *)",
    ]);
  });

  it("moves a rule whose command now belongs in another set, and changes nothing the second time", () => {
    // `jobs cancel` was a read when the rules were written; it now changes a live site.
    const before = JSON.stringify({
      permissions: {
        allow: [
          "Bash(npx nextly jobs cancel *)",
          "Bash(npx nextly jobs list *)",
        ],
        ask: ["mcp__nextly__list_jobs", "mcp__someone__else"],
      },
    });
    const edit = editClaudeSettings(before, sets());
    expect(JSON.parse(written(edit))).toEqual({
      permissions: {
        allow: ["Bash(npx nextly jobs list *)", "Bash(npx nextly commands *)"],
        ask: [
          "mcp__someone__else",
          "Bash(npx nextly jobs cancel *--site*)",
          "mcp__nextly__cancel_jobs",
        ],
      },
    });
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "remove", what: "allow Bash(npx nextly jobs cancel *)" },
      { action: "add", what: "allow Bash(npx nextly commands *)" },
      { action: "remove", what: "ask mcp__nextly__list_jobs" },
      { action: "add", what: "ask Bash(npx nextly jobs cancel *--site*)" },
      { action: "add", what: "ask mcp__nextly__cancel_jobs" },
    ]);
    expect(editClaudeSettings(written(edit), sets()).kind).toBe("unchanged");
    expect(claudeSettingsHoldNextly(written(edit))).toBe(true);
    expect(
      claudeSettingsHoldNextly('{ "permissions": { "allow": ["Bash(ls)"] } }')
    ).toBe(false);
  });

  it("leaves alone a file it can't read safely", () => {
    expect(editClaudeSettings("{ // mine\n}", sets())).toMatchObject({
      kind: "unreadable",
    });
    expect(
      editClaudeSettings('{ "permissions": { "allow": "Bash(ls)" } }', sets())
    ).toMatchObject({ kind: "unreadable" });
  });
});

describe("Grok Build's per-repository permissions", () => {
  it("allows each command that changes nothing, keeping the person's own entries and keys", () => {
    const before = JSON.stringify({
      terminalAllowlist: ["git status", "npx nextly jobs cancel"],
      mcpAllowlist: ["github:*"],
    });
    const edit = editCursorPermissions(before, sets());
    expect(JSON.parse(written(edit))).toEqual({
      terminalAllowlist: [
        "git status",
        "npx nextly jobs list",
        "npx nextly commands",
      ],
      mcpAllowlist: ["github:*"],
    });
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "remove", what: "allow npx nextly jobs cancel" },
      { action: "add", what: "allow npx nextly jobs list" },
      { action: "add", what: "allow npx nextly commands" },
    ]);
    expect(cursorPermissionsHoldNextly(written(edit))).toBe(true);
  });

  it("says the list replaces each person's own in-app allowlist for the project", () => {
    expect(CURSOR_ALLOWLIST_NOTES[0]).toBe(
      "This list replaces each person's own in-app terminal allowlist in Grok Build for this project. Personal entries can move to ~/.cursor/permissions.json, which Grok Build adds on top."
    );
  });
});

describe("Codex's rules file", () => {
  it("writes Nextly's rules between its markers, and keeps rules outside them", () => {
    const created = written(editCodexRules(undefined, sets()));
    expect(created.split("\n")).toEqual([
      "# nextly agents setup: begin. `nextly agents setup --refresh` rewrites the rules up to the end marker; keep your own rules outside them.",
      'prefix_rule(pattern = ["npx", "nextly", "jobs", "list"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["npx", "nextly", "commands"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["npx", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      "# nextly agents setup: end",
      "",
    ]);
    const mine = 'prefix_rule(pattern = ["git", "push"], decision = "prompt")';
    const withMine = `${mine}\n${created}`;
    // A refresh after `commands` left the list: only the block changes.
    const edit = editCodexRules(
      withMine,
      sets({ "jobs list": "read", "jobs cancel": "site-change" })
    );
    const after = written(edit);
    expect(after.startsWith(`${mine}\n`)).toBe(true);
    expect(after).not.toContain('"commands"]');
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "remove", what: "allow npx nextly commands" },
    ]);
    expect(codexRulesHoldNextly(after)).toBe(true);
    expect(codexRulesHoldNextly(mine)).toBe(false);
  });

  it("adds its block after the rules of a file that has none yet", () => {
    const mine =
      'prefix_rule(pattern = ["git", "push"], decision = "prompt")\n';
    const after = written(editCodexRules(mine, sets()));
    expect(after.startsWith(`${mine}\n# nextly agents setup: begin.`)).toBe(
      true
    );
  });

  it("leaves alone a file whose markers are out of order", () => {
    expect(
      editCodexRules("# nextly agents setup: end\n", sets())
    ).toMatchObject({ kind: "unreadable" });
  });
});
