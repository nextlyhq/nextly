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
 * Only `terminalAllowlist` is touched, and in it only entries of Nextly's shape.
 *
 * @module cli/agents-setup/cursor-permissions
 * @experimental
 */
import type { FileEdit } from "../agents/mcp-files/file-edit";
import { writeOrKeep } from "../agents/mcp-files/file-edit";
import {
  jsonFileText,
  readJsonObjectFile,
} from "../agents/mcp-files/json-file";

import type { RuleSets } from "./rule-sets";
import { cursorAllowEntry, cursorEntryWords } from "./rule-spellings";
import { editStringList, stringList } from "./string-list";

/** The key Nextly writes. */
const ALLOWLIST_KEY = "terminalAllowlist";

/** What the plan says beside the file, every time Nextly writes the list. */
export const CURSOR_ALLOWLIST_NOTES: readonly string[] = Object.freeze([
  "This list replaces each person's own in-app terminal allowlist in Grok Build for this project. Personal entries can move to ~/.cursor/permissions.json, which Grok Build adds on top.",
  "Grok Build applies it only in its Allowlist run mode.",
]);

/** The entries Nextly wants. */
export function cursorEntries(sets: RuleSets): readonly string[] {
  return sets.reads.map(cursorAllowEntry);
}

/** Whether the permissions `text` hold an entry of Nextly's shape. */
export function cursorPermissionsHoldNextly(text: string | undefined): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return false;
  return (stringList(read.value[ALLOWLIST_KEY]) ?? []).some(
    entry => cursorEntryWords(entry) !== undefined
  );
}

/**
 * The edit that brings Grok Build's permissions `text` (undefined where there is none) in step
 * with Nextly's read-only allow list from `sets`.
 */
export function editCursorPermissions(
  text: string | undefined,
  sets: RuleSets
): FileEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return read;
  const value = read.kind === "object" ? read.value : {};
  const existing = stringList(value[ALLOWLIST_KEY]);
  if (existing === undefined) {
    return {
      kind: "unreadable",
      reason: `its "${ALLOWLIST_KEY}" is not a list of commands`,
    };
  }
  const edited = editStringList(
    existing,
    cursorEntries(sets),
    entry => {
      const words = cursorEntryWords(entry);
      const set = words === undefined ? undefined : sets.commands.get(words);
      return set !== undefined && set !== "read";
    },
    entry => `allow ${entry}`
  );
  return writeOrKeep(
    jsonFileText(
      { ...value, [ALLOWLIST_KEY]: edited.list },
      read.kind === "object" ? read.indent : undefined
    ),
    read.kind === "absent",
    edited.changes
  );
}
