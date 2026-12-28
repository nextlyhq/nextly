/**
 * Nextly's read-only allow list in Grok Build's (formerly Cursor's) per-repository permissions file,
 * `.cursor/permissions.json`: a `terminalAllowlist` entry for each command that changes nothing.
 * Grok Build keeps no ask or block list in that file, so only the allow list is written.
 *
 * Two things about this list the person must know before it is written, which the plan says:
 * - once the file defines `terminalAllowlist`, it replaces each person's own in-app terminal
 *   allowlist for this project (their personal entries can move to `~/.cursor/permissions.json`,
 *   which Grok Build adds on top);
 * - it applies only in Grok Build's Allowlist run mode.
 *
 * Only `terminalAllowlist` is touched, and in it only the entries on Nextly's record.
 *
 * @module cli/agents-setup/cursor-permissions
 * @experimental
 */
import type { EditMode, Owned, OwnedEdit } from "../agents/mcp-files/file-edit";
import { compactOwned, writeOrKeep } from "../agents/mcp-files/file-edit";
import {
  jsonFileText,
  readJsonObjectFile,
} from "../agents/mcp-files/json-file";

import type { RuleSets } from "./rule-sets";
import { cursorAllowEntries, looksLikeNextlyRule } from "./rule-spellings";
import { editOwnedList, stringList } from "./string-list";

/** The key Nextly writes, and the list the record names. */
const ALLOWLIST_KEY = "terminalAllowlist";

/** What the plan says beside the file, every time Nextly writes the list. */
export const CURSOR_ALLOWLIST_NOTES: readonly string[] = Object.freeze([
  "This list replaces each person's own in-app terminal allowlist in Grok Build for this project. Personal entries can move to ~/.cursor/permissions.json, which Grok Build adds on top.",
  "Grok Build applies it only in its Allowlist run mode.",
]);

/** The entries Nextly wants. */
export function cursorEntries(sets: RuleSets): readonly string[] {
  return sets.reads.flatMap(cursorAllowEntries);
}

/** Whether the permissions `text` hold an entry that looks like Nextly's, whoever wrote it. */
export function cursorPermissionsLookLikeNextly(
  text: string | undefined
): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return false;
  return (stringList(read.value[ALLOWLIST_KEY]) ?? []).some(
    looksLikeNextlyRule
  );
}

/**
 * The edit that brings Grok Build's permissions `text` (undefined where there is none) in step
 * with Nextly's read-only allow list from `sets`, changing only what `owned` records as Nextly's,
 * with what Nextly owns in the file after it.
 */
export function editCursorPermissions(
  text: string | undefined,
  sets: RuleSets,
  owned: Owned,
  mode: EditMode
): OwnedEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return { edit: read, owned };
  const value = read.kind === "object" ? read.value : {};
  // Writing the list replaces each person's own in-app list, which only setup's question may do:
  // a refresh never adds the list to a file that no longer has it. Its own keys only, as the other
  // writers read the person's files.
  if (mode === "refresh" && !Object.hasOwn(value, ALLOWLIST_KEY)) {
    return { edit: { kind: "unchanged" }, owned: {} };
  }
  const existing = stringList(value[ALLOWLIST_KEY]);
  if (existing === undefined) {
    return {
      edit: {
        kind: "unreadable",
        reason: `its "${ALLOWLIST_KEY}" is not a list of commands`,
      },
      owned,
    };
  }
  const edited = editOwnedList(
    existing,
    cursorEntries(sets),
    owned[ALLOWLIST_KEY] ?? [],
    entry => `allow ${entry}`
  );
  return {
    edit: writeOrKeep(
      jsonFileText(
        { ...value, [ALLOWLIST_KEY]: edited.list },
        read.kind === "object" ? read.indent : undefined
      ),
      read.kind === "absent",
      edited.changes
    ),
    owned: compactOwned({ [ALLOWLIST_KEY]: edited.owned }),
  };
}
