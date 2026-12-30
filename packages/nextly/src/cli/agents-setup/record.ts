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

/** What Nextly owns in each file the record names. */
export type OwnershipRecord = Readonly<Record<string, Owned>>;

/** The whole record. */
export interface SetupRecord {
  readonly files: OwnershipRecord;
  /**
   * The version of `nextly` each file's `nextly` server starts, by file: what `nextly build`,
   * `nextly info`, `nextly agents setup` and a development start compare with the `nextly`
   * installed, to say when a package upgrade made outside `nextly upgrade` left the entries behind.
   */
  readonly pinned: Readonly<Record<string, string>>;
  /** The configuration file the servers start `nextly mcp` with, from the project folder; absent for Nextly's own search. */
  readonly config?: string;
}

/** A record with nothing in it. */
export const EMPTY_RECORD: SetupRecord = { files: {}, pinned: {} };

/** What the record file holds, as Nextly reads it. */
export type ReadRecord =
  | { readonly kind: "absent" }
  | ({ readonly kind: "record" } & SetupRecord)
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

/** The pinned versions, by file, or undefined where they aren't strings; none where the key is absent. */
function pinnedOf(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return {};
  if (!isJsonObject(value)) return undefined;
  const pinned: Record<string, string> = {};
  for (const [file, version] of Object.entries(value)) {
    if (typeof version !== "string") return undefined;
    pinned[file] = version;
  }
  return pinned;
}

/** The files' entries, or the reason one can't be read. */
function filesOf(files: Record<string, unknown>): OwnershipRecord | string {
  const record: Record<string, Owned> = {};
  for (const [file, value] of Object.entries(files)) {
    const owned = ownedOf(value);
    if (owned === undefined)
      return `its entry for ${file} is not lists of entries`;
    record[file] = owned;
  }
  return record;
}

/** The record `text` holds (undefined where there is no file). */
export function readRecord(text: string | undefined): ReadRecord {
  const read = readJsonObjectFile(text);
  if (read.kind !== "object") return read;
  const { version, files, pinned, config } = read.value;
  if (version !== RECORD_VERSION || !isJsonObject(files)) {
    return {
      kind: "unreadable",
      reason: `it is not a record this release reads (version ${String(version)})`,
    };
  }
  const owned = filesOf(files);
  if (typeof owned === "string") return { kind: "unreadable", reason: owned };
  const pins = pinnedOf(pinned);
  if (pins === undefined) {
    return { kind: "unreadable", reason: "its pinned versions are not text" };
  }
  if (config !== undefined && typeof config !== "string") {
    return { kind: "unreadable", reason: "its configuration file is not text" };
  }
  return {
    kind: "record",
    files: owned,
    pinned: pins,
    ...(config === undefined ? {} : { config }),
  };
}

/** `entries` in name order. */
function sortedByName<T>(
  entries: Readonly<Record<string, T>>
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))
  );
}

/** The record as the file's text, its files in name order. */
export function recordText(record: SetupRecord): string {
  return jsonFileText({
    about: ABOUT,
    version: RECORD_VERSION,
    ...(record.config === undefined ? {} : { config: record.config }),
    pinned: sortedByName(record.pinned),
    files: sortedByName(record.files),
  });
}

/** What a run settles for one file: what Nextly owns there now, and the version its server starts (none: no server). */
export interface FileSettled {
  readonly owned: Owned;
  readonly pinned?: string;
}

/**
 * `record` with each of `settled`'s files as the run left it (a file with nothing left is taken
 * off), and the configuration file the run used.
 */
export function recordWith(
  record: SetupRecord,
  settled: Readonly<Record<string, FileSettled>>,
  config: string | undefined
): SetupRecord {
  const files: Record<string, Owned> = { ...record.files };
  const pinned: Record<string, string> = { ...record.pinned };
  for (const [file, { owned, pinned: version }] of Object.entries(settled)) {
    if (Object.keys(owned).length === 0) delete files[file];
    else files[file] = owned;
    if (version === undefined || files[file] === undefined) delete pinned[file];
    else pinned[file] = version;
  }
  return { files, pinned, ...(config === undefined ? {} : { config }) };
}

/**
 * The version a file's `nextly` server on `record` starts where it isn't `installed`, the first in
 * file order; undefined where every one is, or none is pinned.
 */
export function driftedPin(
  record: SetupRecord,
  installed: string
): string | undefined {
  return Object.entries(sortedByName(record.pinned)).find(
    ([, version]) => version !== installed
  )?.[1];
}

/** The line that says the coding tools' servers start another version than the project has. */
export function driftLine(pinned: string, installed: string): string {
  return `Your coding tools' Nextly server is set to ${pinned}, but this project has ${installed}. Run \`npx --no nextly agents setup --refresh\`.`;
}
