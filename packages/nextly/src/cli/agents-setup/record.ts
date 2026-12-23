/**
 * Nextly's record of what it wrote in the coding tools' files: for each file, the entries in each
 * list or table (`mcpServers`, `permissions.allow`, …). A later run changes only entries on the
 * record; an entry the person wrote, even one that reads exactly like Nextly's, is never Nextly's
 * to change or take out, and a refresh changes nothing in a file the record doesn't name.
 *
 * Kept at the project's root as `.nextly-agents.json`, beside the tool files it describes, and
 * committed with them: the project's `.nextly/` folder is ignored by git (it holds this machine's
 * uploads and logs), so a record there would leave a teammate's refresh with no record, changing
 * nothing. The record is written in the same run as the files, and only for the files that run
 * wrote.
 *
 * @module cli/agents-setup/record
 * @experimental
 */
import type { Owned } from "../agents/mcp-files/file-edit";
import {
  isJsonObject,
  jsonFileText,
  readJsonObjectFile,
} from "../agents/mcp-files/json-file";

import { stringList } from "./string-list";

/** The record's file, from the project folder. */
export const RECORD_FILE = ".nextly-agents.json";

/** What the record says of itself, for a person who opens it. */
const ABOUT =
  "Written by `nextly agents setup`: the entries it wrote in each coding tool's files. `nextly agents setup --refresh` and `nextly upgrade` change only these. Commit this file beside them.";

/** The record's form, which a later release reads or refuses. */
const RECORD_VERSION = 1;

/** The record: what Nextly owns in each file it names. */
export type OwnershipRecord = Readonly<Record<string, Owned>>;

/** What the record file holds, as Nextly reads it. */
export type ReadRecord =
  | { readonly kind: "absent" }
  | { readonly kind: "record"; readonly files: OwnershipRecord }
  | { readonly kind: "unreadable"; readonly reason: string };

/** One file's entry, or undefined where it isn't lists of strings. */
function ownedOf(value: unknown): Owned | undefined {
  if (!isJsonObject(value)) return undefined;
  const owned: Record<string, readonly string[]> = {};
  for (const [list, entries] of Object.entries(value)) {
    const read = stringList(entries);
    if (read === undefined) return undefined;
    owned[list] = read;
  }
  return owned;
}

/** The record `text` holds (undefined where there is no file). */
export function readRecord(text: string | undefined): ReadRecord {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return read;
  const { version, files } = read.value;
  if (version !== RECORD_VERSION || !isJsonObject(files)) {
    return {
      kind: "unreadable",
      reason: `it is not a record this release reads (version ${String(version)})`,
    };
  }
  const record: Record<string, Owned> = {};
  for (const [file, value] of Object.entries(files)) {
    const owned = ownedOf(value);
    if (owned === undefined) {
      return {
        kind: "unreadable",
        reason: `its entry for ${file} is not lists of entries`,
      };
    }
    record[file] = owned;
  }
  return { kind: "record", files: record };
}

/** The record as the file's text, its files in name order. */
export function recordText(files: OwnershipRecord): string {
  const sorted = Object.fromEntries(
    Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
  );
  return jsonFileText({ about: ABOUT, version: RECORD_VERSION, files: sorted });
}

/** `record` with each of `owned`'s files set to what Nextly owns there now; a file with nothing left is taken off. */
export function recordWith(
  record: OwnershipRecord,
  owned: Readonly<Record<string, Owned>>
): OwnershipRecord {
  const next: Record<string, Owned> = { ...record };
  for (const [file, lists] of Object.entries(owned)) {
    if (Object.keys(lists).length === 0) delete next[file];
    else next[file] = lists;
  }
  return next;
}
