/**
 * Nextly's permission rules in Claude Code's shared project settings, `.claude/settings.json`:
 * allow rules for the commands that change nothing, ask rules for the commands that change a live
 * site (`--site`), and ask rules for the local server's risky tools.
 *
 * Claude Code applies a project's allow rules once the person trusts the folder, and its ask rules
 * always. Only `permissions.allow` and `permissions.ask` are touched, and in them only rules of
 * Nextly's shape: a rule the person wrote, any other key and any other setting stay as they were.
 *
 * @module cli/agents-setup/claude-settings
 * @experimental
 */
import type { EntryChange, FileEdit } from "../agents/mcp-files/file-edit";
import { writeOrKeep } from "../agents/mcp-files/file-edit";
import {
  isJsonObject,
  jsonFileText,
  readJsonObjectFile,
} from "../agents/mcp-files/json-file";

import type { RuleSets } from "./rule-sets";
import {
  claudeAllowRule,
  claudeRuleShape,
  claudeSiteAskRule,
  claudeToolAskRule,
} from "./rule-spellings";
import { editStringList, stringList } from "./string-list";

/** The rules Nextly wants in each list. */
export function claudeRules(sets: RuleSets): {
  readonly allow: readonly string[];
  readonly ask: readonly string[];
} {
  return {
    allow: sets.reads.map(claudeAllowRule),
    ask: [
      ...sets.siteChanges.map(claudeSiteAskRule),
      ...sets.riskyTools.map(claudeToolAskRule),
    ],
  };
}

/** Whether `rule`, of Nextly's shape, names a command or tool the list puts elsewhere now. */
function staleIn(list: "allow" | "ask", sets: RuleSets) {
  return (rule: string): boolean => {
    const shape = claudeRuleShape(rule);
    if (shape === undefined) return false;
    if (shape.kind === "tool") {
      return (
        list === "ask" &&
        sets.tools.has(shape.tool) &&
        !sets.riskyTools.includes(shape.tool)
      );
    }
    const set = sets.commands.get(shape.words);
    if (set === undefined) return false;
    return list === "allow"
      ? shape.kind === "allow" && set !== "read"
      : shape.kind === "site-ask" && set !== "site-change";
  };
}

/** Whether the settings `text` hold a rule of Nextly's shape: the rules were written here before. */
export function claudeSettingsHoldNextly(text: string | undefined): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object" || !isJsonObject(read.value.permissions)) {
    return false;
  }
  return ["allow", "ask"].some(list =>
    (
      stringList((read.value.permissions as Record<string, unknown>)[list]) ??
      []
    ).some(rule => claudeRuleShape(rule) !== undefined)
  );
}

/**
 * The edit that brings Claude Code's project settings `text` (undefined where there is none) in
 * step with Nextly's rules from `sets`.
 */
export function editClaudeSettings(
  text: string | undefined,
  sets: RuleSets
): FileEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return read;
  const value = read.kind === "object" ? read.value : {};
  const permissions = value.permissions ?? {};
  if (!isJsonObject(permissions)) {
    return { kind: "unreadable", reason: 'its "permissions" is not an object' };
  }
  const allow = stringList(permissions.allow);
  const ask = stringList(permissions.ask);
  if (allow === undefined || ask === undefined) {
    return {
      kind: "unreadable",
      reason:
        'its "permissions.allow" or "permissions.ask" is not a list of rules',
    };
  }
  const wanted = claudeRules(sets);
  const allowed = editStringList(
    allow,
    wanted.allow,
    staleIn("allow", sets),
    rule => `allow ${rule}`
  );
  const asked = editStringList(
    ask,
    wanted.ask,
    staleIn("ask", sets),
    rule => `ask ${rule}`
  );
  const changes: EntryChange[] = [...allowed.changes, ...asked.changes];
  // A list the file didn't have joins it only with a rule in it.
  const lists = {
    ...("allow" in permissions || allowed.list.length > 0
      ? { allow: allowed.list }
      : {}),
    ...("ask" in permissions || asked.list.length > 0
      ? { ask: asked.list }
      : {}),
  };
  const next = { ...value, permissions: { ...permissions, ...lists } };
  return writeOrKeep(
    jsonFileText(next, read.kind === "object" ? read.indent : undefined),
    read.kind === "absent",
    changes
  );
}
