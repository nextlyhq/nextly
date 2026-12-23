/**
 * Telling a developer, as `next dev` starts, that their coding tools' Nextly server is set to
 * another version than the project has.
 *
 * `nextly agents setup` pins each coding tool's MCP entry to the project's version of `nextly`, and
 * npx runs that entry only while the project has exactly that version. A package upgrade made
 * outside `nextly upgrade` (`pnpm up nextly`, say) leaves the entries behind, and the coding tool's
 * server stops starting with nothing on the screen people look at every day to say why. So a
 * development start reads Nextly's record of the entries and says so, with the refresh that fixes
 * it, once per process.
 *
 * Reporting only, and never in the start's way: the read is started and not waited for, every
 * error is swallowed (a missing, unreadable or corrupt record means silence), and nothing runs in a
 * production start or in `next build`. One small read of the record from the project folder, the
 * folder the CLI takes as the project where no `--cwd` names another; no network, no database.
 *
 * @module init/coding-tools-drift
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";

import { driftLineOf } from "../cli/agents-setup/drift";
import { RECORD_FILE } from "../cli/agents-setup/record";
import { getCoreVersion } from "../plugins/core-version";

/** Where the process keeps that the check has started, across every copy of this module it loads. */
const STARTED = Symbol.for("nextly.codingToolsDriftCheckStarted");

/** Whether this process has started the check already, and marks it started. */
function startedBefore(): boolean {
  const process_ = globalThis as { [STARTED]?: boolean };
  if (process_[STARTED] === true) return true;
  process_[STARTED] = true;
  return false;
}

/**
 * Starts the check at a development start and returns at once; the read is not waited for. Answers
 * the check's work, which never rejects, for a test to wait on, or undefined where it didn't start:
 * not a development start, `next build`, or started already in this process.
 */
export function warnOfCodingToolsDriftAtStart(logger: {
  warn(message: string): void;
}): Promise<void> | undefined {
  if (process.env.NODE_ENV !== "development" || isNextBuildPhase()) {
    return undefined;
  }
  if (startedBefore()) return undefined;
  return readFile(join(process.cwd(), RECORD_FILE), "utf8")
    .then(text => {
      const line = driftLineOf(text, getCoreVersion());
      if (line !== undefined) logger.warn(`[nextly] ${line}`);
    })
    .catch(() => {
      // No record, or one that can't be read: nothing to say, and the start goes on.
    });
}
