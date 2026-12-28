/**
 * Nextly's permission rules in Claude Code's shared project settings, `.claude/settings.json`:
 * allow rules for the commands that change nothing, ask rules for the commands that change a live
 * site (`--site`), and ask rules for the local server's risky tools.
 *
 * Claude Code applies a project's allow rules once the person trusts the folder, and its ask rules
 * always. Only `permissions.allow` and `permissions.ask` are touched, and in them only the rules
 * on Nextly's record: a rule the person wrote, any other key and any other setting stay as they
 * were.
 *
 * @module cli/agents-setup/claude-settings
 * @experimental
 */
import type {
  EntryChange,
  Owned,
  OwnedEdit,
} from "../agents/mcp-files/file-edit";
import { compactOwned, writeOrKeep } from "../agents/mcp-files/file-edit";
import {
  isJsonObject,
  jsonFileText,
  readJsonObjectFile,
} from "../agents/mcp-files/json-file";

import type { RuleSets } from "./rule-sets";
import {
  claudeAllowRules,
  claudeSiteAskRules,
  claudeToolAskRule,
  looksLikeNextlyRule,
} from "./rule-spellings";
import { editOwnedList, stringList } from "./string-list";

/** The lists Nextly writes to, as the record names them. */
const ALLOW = "permissions.allow";
const ASK = "permissions.ask";

/** The rules Nextly wants in each list. */
export function claudeRules(sets: RuleSets): {
  readonly allow: readonly string[];
  readonly ask: readonly string[];
} {
  return {
    allow: sets.reads.flatMap(claudeAllowRules),
    ask: [
      ...sets.siteChanges.flatMap(claudeSiteAskRules),
      ...sets.riskyTools.map(claudeToolAskRule),
    ],
  };
}

/** Whether the settings `text` hold a rule that looks like Nextly's, whoever wrote it. */
export function claudeSettingsLookLikeNextly(
  text: string | undefined
): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object" || !isJsonObject(read.value.permissions)) {
    return false;
  }
  const permissions = read.value.permissions;
  return ["allow", "ask"].some(list =>
    (stringList(permissions[list]) ?? []).some(looksLikeNextlyRule)
  );
}

/**
 * The edit that brings Claude Code's project settings `text` (undefined where there is none) in
 * step with Nextly's rules from `sets`, changing only what `owned` records as Nextly's, with what
 * Nextly owns in the file after it.
 */
export function editClaudeSettings(
  text: string | undefined,
  sets: RuleSets,
  owned: Owned
): OwnedEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return { edit: read, owned };
  const value = read.kind === "object" ? read.value : {};
  const permissions = value.permissions ?? {};
  if (!isJsonObject(permissions)) {
    return {
      edit: {
        kind: "unreadable",
        reason: 'its "permissions" is not an object',
      },
      owned,
    };
  }
  const allow = stringList(permissions.allow);
  const ask = stringList(permissions.ask);
  if (allow === undefined || ask === undefined) {
    return {
      edit: {
        kind: "unreadable",
        reason:
          'its "permissions.allow" or "permissions.ask" is not a list of rules',
      },
      owned,
    };
  }
  const wanted = claudeRules(sets);
  const allowed = editOwnedList(
    allow,
    wanted.allow,
    owned[ALLOW] ?? [],
    rule => `allow ${rule}`
  );
  const asked = editOwnedList(
    ask,
    wanted.ask,
    owned[ASK] ?? [],
    rule => `ask ${rule}`
  );
  const changes: EntryChange[] = [...allowed.changes, ...asked.changes];
  // A list the file didn't have joins it only with a rule in it. Its own keys only, as the other
  // writers read the person's files.
  const lists = {
    ...(Object.hasOwn(permissions, "allow") || allowed.list.length > 0
      ? { allow: allowed.list }
      : {}),
    ...(Object.hasOwn(permissions, "ask") || asked.list.length > 0
      ? { ask: asked.list }
      : {}),
  };
  const next = { ...value, permissions: { ...permissions, ...lists } };
  return {
    edit: writeOrKeep(
      jsonFileText(next, read.kind === "object" ? read.indent : undefined),
      read.kind === "absent",
      changes
    ),
    owned: compactOwned({ [ALLOW]: allowed.owned, [ASK]: asked.owned }),
  };
}
