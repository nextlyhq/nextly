/**
 * Whether the coding tools' `nextly` servers start the version of `nextly` the project has.
 *
 * Each MCP entry pins the project's version (`npx --no nextly@<version> mcp`), which npx runs only
 * while the project has exactly that version: after a package upgrade made outside `nextly upgrade`
 * (`pnpm up nextly`, say), the entry names the old version and the coding tool's server no longer
 * starts. Nextly's record keeps the version each entry pins, so the commands people run anyway
 * (`nextly build`, `nextly info`, `nextly agents setup`) and a development start can say so, with
 * the refresh that fixes it. One small read of the record, no network, and nothing where Nextly set
 * up no coding tool or the record can't be read.
 *
 * @module cli/agents-setup/drift
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  driftedPin,
  driftLine,
  readRecord,
  RECORD_FILE,
  type SetupRecord,
} from "./record";

/** The version the coding tools' servers start, and whether it is the project's. */
export interface ServerState {
  /** The version that differs from the project's where one does, the project's otherwise. */
  readonly server: string;
  readonly matches: boolean;
}

/** The servers' state on `record` beside the `installed` version; undefined where none is pinned. */
export function serverStateOf(
  record: SetupRecord,
  installed: string
): ServerState | undefined {
  if (Object.keys(record.pinned).length === 0) return undefined;
  const drifted = driftedPin(record, installed);
  return drifted === undefined
    ? { server: installed, matches: true }
    : { server: drifted, matches: false };
}

/** The drift line for `record` beside the `installed` version, or undefined where every server starts it. */
export function driftLineFor(
  record: SetupRecord,
  installed: string
): string | undefined {
  const state = serverStateOf(record, installed);
  return state === undefined || state.matches
    ? undefined
    : driftLine(state.server, installed);
}

/** The drift line for the record `text`, or undefined where there is no drift, or no record to read. */
export function driftLineOf(
  text: string | undefined,
  installed: string
): string | undefined {
  const read = readRecord(text);
  return read.kind === "record" ? driftLineFor(read, installed) : undefined;
}

/** The record `projectRoot` holds, or undefined where it has none or it can't be read. */
export function projectRecord(projectRoot: string): SetupRecord | undefined {
  try {
    const read = readRecord(
      readFileSync(join(projectRoot, RECORD_FILE), "utf8")
    );
    return read.kind === "record" ? read : undefined;
  } catch {
    // No record, or one that can't be read: Nextly set up no coding tool here that it can tell.
    return undefined;
  }
}

/** Warns through `warn` where the coding tools' servers in `projectRoot` start another version than `installed`. */
export function warnOfCodingToolsDrift(
  projectRoot: string,
  installed: string,
  warn: (line: string) => void
): void {
  const record = projectRecord(projectRoot);
  const line =
    record === undefined ? undefined : driftLineFor(record, installed);
  if (line !== undefined) warn(line);
}

/**
 * The project folder holding Nextly's record, `from` or the nearest folder above it, or undefined
 * where none does: where `nextly agents setup` wrote the coding tools' entries, which name their
 * configuration file from there.
 */
export function folderWithRecord(from: string): string | undefined {
  for (let at = resolve(from); ; at = dirname(at)) {
    if (existsSync(join(at, RECORD_FILE))) return at;
    if (dirname(at) === at) return undefined;
  }
}
