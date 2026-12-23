/**
 * Each coding tool's rules file, written from a set of rules and Nextly's record of what it owns
 * there: Claude Code's `.claude/settings.json`, Grok Build's `.cursor/permissions.json` and the
 * project rules file of OpenAI's coding agent.
 *
 * - a new file holds exactly Nextly's rules, and Nextly owns each;
 * - a rule the person wrote stays as it was, in place, even one that reads exactly like Nextly's:
 *   only the rules on the record are Nextly's to take out, and a wanted rule the person already
 *   wrote stays theirs;
 * - a rule Nextly owns that is no longer wanted is taken out, and the record follows; written
 *   again, nothing changes;
 * - Grok Build's plan carries the warning that its list replaces each person's own in-app
 *   allowlist for the project, and a refresh never adds that list to a file without it;
 * - in that agent's rules file, Nextly's rules sit between its markers, rules outside them stay, and a
 *   refresh never starts a block;
 * - a file Nextly can't read safely is left alone.
 *
 * What separates a correct writer from a plausible broken one: one that takes out the person's
 * look-alike rules, one that replaces a whole list, one that only ever adds (so a rule Nextly no
 * longer wants stays), one that claims the person's own rules as Nextly's, and one that rewrites
 * that rules file whole.
 */
import { describe, expect, it } from "vitest";

import type { FileEdit, Owned } from "../../agents/mcp-files/file-edit";
import {
  claudeSettingsLookLikeNextly,
  editClaudeSettings,
} from "../claude-settings";
import { codexRulesHoldNextly, editCodexRules } from "../prefix-rules";
import {
  CURSOR_ALLOWLIST_NOTES,
  cursorPermissionsLookLikeNextly,
  editCursorPermissions,
} from "../cursor-permissions";
import type { RuleSets } from "../rule-sets";

/** Sets as the list would give them: two reads, one change on a site, one risky tool. */
function sets(
  reads: string[] = ["jobs list", "commands"],
  siteChanges: string[] = ["jobs cancel"],
  riskyTools: string[] = ["cancel_jobs"]
): RuleSets {
  return { reads, siteChanges, riskyTools };
}

/** The new text of a written edit. */
function written(edit: FileEdit): string {
  expect(edit.kind).toBe("write");
  return edit.kind === "write" ? edit.text : "";
}

/** Each spelling an allow rule names, one per package manager: npm, pnpm, Yarn and Bun. */
const LOCAL = [
  "npx --no nextly",
  "pnpm exec nextly",
  "yarn nextly",
  "bun run nextly",
];

/** Claude Code's allow rules for `words`, one per spelling. */
const allow = (words: string): string[] =>
  LOCAL.map(runner => `Bash(${runner} ${words} *)`);

/** Grok Build's allowlist entries for `words`, one per spelling. */
const entries = (words: string): string[] =>
  LOCAL.map(runner => `${runner} ${words}`);

/** The ask rules for `jobs cancel` on a site: every allowed spelling, and the two that fetch. */
const ASK_CANCEL = [...LOCAL, "npx nextly", "bunx nextly"].map(
  runner => `Bash(${runner} jobs cancel *--site*)`
);

describe("Claude Code's project settings", () => {
  it("writes a new file with exactly Nextly's allow and ask rules, and owns each", () => {
    const { edit, owned } = editClaudeSettings(undefined, sets(), {});
    expect(JSON.parse(written(edit))).toEqual({
      permissions: {
        allow: [...allow("jobs list"), ...allow("commands")],
        ask: [...ASK_CANCEL, "mcp__nextly__cancel_jobs"],
      },
    });
    expect(owned).toEqual({
      "permissions.allow": [...allow("jobs list"), ...allow("commands")],
      "permissions.ask": [...ASK_CANCEL, "mcp__nextly__cancel_jobs"],
    });
  });

  it("keeps the person's own rules, look-alikes of Nextly's included, and every other setting, in place", () => {
    const before = JSON.stringify(
      {
        model: "opus",
        permissions: {
          allow: [
            "Bash(git status)",
            "Bash(npx nextly jobs cancel *)",
            "Bash(npx --no nextly jobs list *)",
          ],
          deny: ["Read(./.env)"],
          defaultMode: "acceptEdits",
        },
        hooks: { PreToolUse: [] },
      },
      null,
      2
    );
    const { edit, owned } = editClaudeSettings(before, sets(), {});
    const after = JSON.parse(written(edit)) as {
      permissions: { allow: string[] };
    };
    expect(after).toMatchObject({
      model: "opus",
      hooks: { PreToolUse: [] },
      permissions: { deny: ["Read(./.env)"], defaultMode: "acceptEdits" },
    });
    // The person's rules first, where they were, the look-alike for `jobs cancel` among them;
    // their own npm `jobs list` rule stays theirs, so Nextly adds the other spellings of it and
    // every spelling of `commands`.
    const added = [...allow("jobs list").slice(1), ...allow("commands")];
    expect(after.permissions.allow).toEqual([
      "Bash(git status)",
      "Bash(npx nextly jobs cancel *)",
      "Bash(npx --no nextly jobs list *)",
      ...added,
    ]);
    expect(owned["permissions.allow"]).toEqual(added);
  });

  it("takes out only the rules on its record that it no longer wants, and changes nothing the second time", () => {
    // Nextly wrote `jobs get`'s allow rule and `list_jobs`'s ask rule; neither is wanted now. The
    // person wrote `jobs resume`'s allow rule, which looks like Nextly's.
    const owned: Owned = {
      "permissions.allow": ["Bash(npx --no nextly jobs get *)"],
      "permissions.ask": ["mcp__nextly__list_jobs"],
    };
    const before = JSON.stringify({
      permissions: {
        allow: [
          "Bash(npx --no nextly jobs get *)",
          "Bash(npx --no nextly jobs resume *)",
        ],
        ask: ["mcp__nextly__list_jobs", "mcp__someone__else"],
      },
    });
    const edit = editClaudeSettings(before, sets(), owned);
    expect(JSON.parse(written(edit.edit))).toEqual({
      permissions: {
        allow: [
          "Bash(npx --no nextly jobs resume *)",
          ...allow("jobs list"),
          ...allow("commands"),
        ],
        ask: ["mcp__someone__else", ...ASK_CANCEL, "mcp__nextly__cancel_jobs"],
      },
    });
    expect(edit.edit.kind === "write" && edit.edit.changes).toEqual([
      { action: "remove", what: "allow Bash(npx --no nextly jobs get *)" },
      ...[...allow("jobs list"), ...allow("commands")].map(rule => ({
        action: "add",
        what: `allow ${rule}`,
      })),
      { action: "remove", what: "ask mcp__nextly__list_jobs" },
      ...ASK_CANCEL.map(rule => ({ action: "add", what: `ask ${rule}` })),
      { action: "add", what: "ask mcp__nextly__cancel_jobs" },
    ]);
    // The record follows: what was taken out leaves it, what was added joins it.
    expect(edit.owned).toEqual({
      "permissions.allow": [...allow("jobs list"), ...allow("commands")],
      "permissions.ask": [...ASK_CANCEL, "mcp__nextly__cancel_jobs"],
    });
    expect(
      editClaudeSettings(written(edit.edit), sets(), edit.owned).edit.kind
    ).toBe("unchanged");
    expect(claudeSettingsLookLikeNextly(written(edit.edit))).toBe(true);
    expect(
      claudeSettingsLookLikeNextly(
        '{ "permissions": { "allow": ["Bash(ls)"] } }'
      )
    ).toBe(false);
  });

  it("leaves alone a file it can't read safely", () => {
    expect(editClaudeSettings("{ // mine\n}", sets(), {}).edit).toMatchObject({
      kind: "unreadable",
    });
    expect(
      editClaudeSettings(
        '{ "permissions": { "allow": "Bash(ls)" } }',
        sets(),
        {}
      ).edit
    ).toMatchObject({ kind: "unreadable" });
  });
});

describe("Grok Build's per-repository permissions", () => {
  it("allows each command that changes nothing, keeping the person's own entries, look-alikes included", () => {
    const before = JSON.stringify({
      terminalAllowlist: [
        "git status",
        "npx --no nextly jobs cancel",
        "npx --no nextly jobs get",
      ],
      mcpAllowlist: ["github:*"],
    });
    // Nextly owns `jobs get`'s entry, no longer wanted; `jobs cancel`'s is the person's.
    const { edit, owned } = editCursorPermissions(
      before,
      sets(),
      { terminalAllowlist: ["npx --no nextly jobs get"] },
      "setup"
    );
    const wanted = [...entries("jobs list"), ...entries("commands")];
    expect(JSON.parse(written(edit))).toEqual({
      terminalAllowlist: [
        "git status",
        "npx --no nextly jobs cancel",
        ...wanted,
      ],
      mcpAllowlist: ["github:*"],
    });
    expect(edit.kind === "write" && edit.changes).toEqual([
      { action: "remove", what: "allow npx --no nextly jobs get" },
      ...wanted.map(entry => ({ action: "add", what: `allow ${entry}` })),
    ]);
    expect(owned).toEqual({ terminalAllowlist: wanted });
    expect(cursorPermissionsLookLikeNextly(written(edit))).toBe(true);
  });

  it("never adds the list to a file without it on a refresh", () => {
    const { edit, owned } = editCursorPermissions(
      JSON.stringify({ mcpAllowlist: ["github:*"] }),
      sets(),
      { terminalAllowlist: ["npx --no nextly commands"] },
      "refresh"
    );
    expect(edit.kind).toBe("unchanged");
    expect(owned).toEqual({});
  });

  it("says the list replaces each person's own in-app allowlist for the project", () => {
    expect(CURSOR_ALLOWLIST_NOTES[0]).toBe(
      "This list replaces each person's own in-app terminal allowlist in Grok Build for this project. Personal entries can move to ~/.cursor/permissions.json, which Grok Build adds on top."
    );
  });
});

describe("Codex's rules file", () => {
  it("writes Nextly's rules between its markers, and keeps rules outside them", () => {
    const created = editCodexRules(undefined, sets(), "setup");
    expect(written(created.edit).split("\n")).toEqual([
      "# nextly agents setup: begin. `nextly agents setup --refresh` rewrites the rules up to the end marker; keep your own rules outside them.",
      'prefix_rule(pattern = ["npx", "--no", "nextly", "jobs", "list"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["pnpm", "exec", "nextly", "jobs", "list"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["yarn", "nextly", "jobs", "list"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["bun", "run", "nextly", "jobs", "list"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["npx", "--no", "nextly", "commands"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["pnpm", "exec", "nextly", "commands"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["yarn", "nextly", "commands"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["bun", "run", "nextly", "commands"], decision = "allow", justification = "Nextly: this command changes nothing")',
      'prefix_rule(pattern = ["npx", "--no", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      'prefix_rule(pattern = ["pnpm", "exec", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      'prefix_rule(pattern = ["yarn", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      'prefix_rule(pattern = ["bun", "run", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      'prefix_rule(pattern = ["npx", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      'prefix_rule(pattern = ["bunx", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")',
      "# nextly agents setup: end",
      "",
    ]);
    const mine = 'prefix_rule(pattern = ["git", "push"], decision = "prompt")';
    const withMine = `${mine}\n${written(created.edit)}`;
    // A refresh after `commands` left the list: only the block changes.
    const edit = editCodexRules(withMine, sets(["jobs list"]), "refresh");
    const after = written(edit.edit);
    expect(after.startsWith(`${mine}\n`)).toBe(true);
    expect(after).not.toContain('"commands"]');
    expect(edit.edit.kind === "write" && edit.edit.changes).toEqual([
      { action: "remove", what: "allow npx --no nextly commands" },
      { action: "remove", what: "allow pnpm exec nextly commands" },
      { action: "remove", what: "allow yarn nextly commands" },
      { action: "remove", what: "allow bun run nextly commands" },
    ]);
    expect(codexRulesHoldNextly(after)).toBe(true);
    expect(codexRulesHoldNextly(mine)).toBe(false);
  });

  it("adds its block after the rules of a file that has none yet, and a refresh never starts one", () => {
    const mine =
      'prefix_rule(pattern = ["git", "push"], decision = "prompt")\n';
    const after = written(editCodexRules(mine, sets(), "setup").edit);
    expect(after.startsWith(`${mine}\n# nextly agents setup: begin.`)).toBe(
      true
    );
    expect(editCodexRules(mine, sets(), "refresh").edit.kind).toBe("unchanged");
  });

  it("leaves alone a file whose markers are out of order", () => {
    expect(
      editCodexRules("# nextly agents setup: end\n", sets(), "setup").edit
    ).toMatchObject({ kind: "unreadable" });
  });
});
