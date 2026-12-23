/**
 * Nextly's entry in a JSON MCP file: Claude Code's project `.mcp.json` and Grok Build's (formerly
 * Cursor's) `.cursor/mcp.json`, which both hold their servers under `mcpServers`.
 *
 * Only the `nextly` server is added or updated, and in it only the keys Nextly owns (`type`,
 * `command`, `args`): every other server, every other top-level key, and anything else the person
 * put in Nextly's own entry (an `env`, say) stays as it was, in its order.
 *
 * @module cli/agents/mcp-files/json-servers
 * @experimental
 */
import { isDeepStrictEqual } from "node:util";

import { jsonServerEntry, MCP_ENTRY_TEXT, NEXTLY_SERVER } from "./entry";
import type { EntryChange, FileEdit } from "./file-edit";
import { writeOrKeep } from "./file-edit";
import { isJsonObject, jsonFileText, readJsonObjectFile } from "./json-file";

/** The key both tools keep their servers under. */
const SERVERS_KEY = "mcpServers";

/** What a server entry runs, as a person reads it, for the plan's "update" line. */
function commandText(entry: Record<string, unknown>): string {
  const command = typeof entry.command === "string" ? entry.command : "";
  const args = Array.isArray(entry.args)
    ? entry.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return [command, ...args].join(" ").trim() || "another command";
}

/**
 * The edit that gives the JSON MCP file `text` (undefined where there is none) Nextly's server
 * entry, as it is written now.
 */
export function editJsonServers(text: string | undefined): FileEdit {
  const read = readJsonObjectFile(text);
  if (read.kind === "unreadable") return read;
  const value = read.kind === "object" ? read.value : {};
  const indent = read.kind === "object" ? read.indent : undefined;
  const servers = value[SERVERS_KEY] ?? {};
  if (!isJsonObject(servers)) {
    return {
      kind: "unreadable",
      reason: `its "${SERVERS_KEY}" is not an object`,
    };
  }
  const existing = servers[NEXTLY_SERVER];
  if (existing !== undefined && !isJsonObject(existing)) {
    return {
      kind: "unreadable",
      reason: `its "${NEXTLY_SERVER}" server is not an object`,
    };
  }
  // The person's own keys first, in their order, with Nextly's values over its own keys.
  const entry = { ...(existing ?? {}), ...jsonServerEntry() };
  const changes: EntryChange[] = [];
  if (existing === undefined) {
    changes.push({
      action: "add",
      what: `the "${NEXTLY_SERVER}" server: ${MCP_ENTRY_TEXT}`,
    });
  } else if (!isDeepStrictEqual(entry, existing)) {
    changes.push({
      action: "update",
      what: `the "${NEXTLY_SERVER}" server: ${commandText(existing)} → ${MCP_ENTRY_TEXT}`,
    });
  }
  const next = {
    ...value,
    [SERVERS_KEY]: { ...servers, [NEXTLY_SERVER]: entry },
  };
  return writeOrKeep(
    jsonFileText(next, indent),
    read.kind === "absent",
    changes
  );
}

/** Whether the JSON MCP file `text` holds Nextly's server: it was set up here before. */
export function jsonServersHoldNextly(text: string | undefined): boolean {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return false;
  const servers = read.value[SERVERS_KEY];
  return isJsonObject(servers) && isJsonObject(servers[NEXTLY_SERVER]);
}
