/**
 * Nextly's entry in a JSON MCP file: Claude Code's project `.mcp.json` and Grok Build's (formerly
 * Cursor's) `.cursor/mcp.json`, which both hold their servers under `mcpServers`.
 *
 * Only the `nextly` server is added or updated, and in it only the keys Nextly owns (`type`,
 * `command`, `args`): every other server, every other top-level key, and anything else the person
 * put in Nextly's own entry (an `env`, say) stays as it was, in its order.
 *
 * A `nextly` server Nextly didn't write (not on its record) is the person's. A refresh leaves it
 * as it is; setup, whose plan the person approves, may take it over, and says so.
 *
 * @module cli/agents/mcp-files/json-servers
 * @experimental
 */
import { isDeepStrictEqual } from "node:util";

import {
  entryText,
  jsonServerEntry,
  NEXTLY_SERVER,
  previousEntryText,
  type EntryTarget,
} from "./entry";
import type { EditMode, EntryChange, Owned, OwnedEdit } from "./file-edit";
import { writeOrKeep } from "./file-edit";
import { isJsonObject, jsonFileText, readJsonObjectFile } from "./json-file";

/** The key both tools keep their servers under, and the list name it is recorded under. */
export const JSON_SERVERS_LIST = "mcpServers";
const SERVERS_KEY = JSON_SERVERS_LIST;

/** What a JSON MCP edit is given: what the entry starts, and what Nextly owns in the file. */
export interface JsonServersInput extends EntryTarget {
  /** What Nextly owns in the file, from its record. */
  readonly owned: Owned;
  readonly mode: EditMode;
}

/** What a server entry runs, as the plan's "update" line shows it (`previousEntryText`). */
function commandText(entry: Record<string, unknown>): string {
  const command = typeof entry.command === "string" ? entry.command : "";
  const args = Array.isArray(entry.args)
    ? entry.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return previousEntryText(command, args);
}

/** The plan's line for the server, or undefined where nothing changes. */
function serverChange(
  existing: Record<string, unknown> | undefined,
  entry: Record<string, unknown>,
  owned: boolean,
  target: EntryTarget
): EntryChange | undefined {
  if (existing === undefined) {
    return {
      action: "add",
      what: `the "${NEXTLY_SERVER}" server: ${entryText(target)}`,
    };
  }
  if (isDeepStrictEqual(entry, existing)) return undefined;
  const takeOver = owned ? "" : ", written by hand: Nextly takes it over";
  return {
    action: "update",
    what: `the "${NEXTLY_SERVER}" server${takeOver}: ${commandText(existing)} → ${entryText(target)}`,
  };
}

/**
 * The edit that gives the JSON MCP file `text` (undefined where there is none) Nextly's server
 * entry, as it is written now, with what Nextly owns in the file after it.
 */
export function editJsonServers(
  text: string | undefined,
  input: JsonServersInput
): OwnedEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return { edit: read, owned: input.owned };
  const value = read.kind === "object" ? read.value : {};
  const servers = value[SERVERS_KEY] ?? {};
  if (!isJsonObject(servers)) {
    return {
      edit: {
        kind: "unreadable",
        reason: `its "${SERVERS_KEY}" is not an object`,
      },
      owned: input.owned,
    };
  }
  const existing = servers[NEXTLY_SERVER];
  if (existing !== undefined && !isJsonObject(existing)) {
    return {
      edit: {
        kind: "unreadable",
        reason: `its "${NEXTLY_SERVER}" server is not an object`,
      },
      owned: input.owned,
    };
  }
  const owned = (input.owned[SERVERS_KEY] ?? []).includes(NEXTLY_SERVER);
  // A refresh never touches a server the person wrote.
  if (existing !== undefined && !owned && input.mode === "refresh") {
    return { edit: { kind: "unchanged" }, owned: {} };
  }
  // The person's own keys first, in their order, with Nextly's values over its own keys.
  const entry = { ...(existing ?? {}), ...jsonServerEntry(input) };
  const change = serverChange(existing, entry, owned, input);
  const next = {
    ...value,
    [SERVERS_KEY]: { ...servers, [NEXTLY_SERVER]: entry },
  };
  return {
    edit: writeOrKeep(
      jsonFileText(next, read.kind === "object" ? read.indent : undefined),
      read.kind === "absent",
      change === undefined ? [] : [change]
    ),
    owned: { [SERVERS_KEY]: [NEXTLY_SERVER] },
  };
}

/** Whether the JSON MCP file `text` holds a server named `nextly`, whoever wrote it. */
export function jsonServersNameNextly(text: string | undefined): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return false;
  const servers = read.value[SERVERS_KEY];
  return isJsonObject(servers) && isJsonObject(servers[NEXTLY_SERVER]);
}
