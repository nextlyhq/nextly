/**
 * Why the header & footer carry-over last stopped before it finished, kept so
 * the admin can tell the people who manage the site (`site-settings-read`),
 * not only the server log.
 *
 * ## Where it is kept
 *
 * One row of the plugin's own options table, beside the carry-over's own
 * record (`carry-over`), for the reason the starter's record gives
 * (`starter-record`): a field on a collection or the settings Single would
 * ask every existing site for a migration, and a start reading a field its
 * database does not have yet stops before the step that would add it. The
 * options table is the plugin's own, migrated before any start-up work runs.
 *
 * ## When it is shown
 *
 * Only while the carry-over's record says it has not finished: a pass that
 * completes clears the row, and a row left behind by any other path is read
 * as nothing once the record says done. So the notice can outlive neither the
 * failure nor the carry-over.
 *
 * @module default-layout/carry-over-problem
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type PluginDatabase,
} from "@nextlyhq/plugin-sdk/schema";

import { siteOptions } from "../schema/tables";
import { readSiteOption } from "../site-option-read";

import { isCarriedRecord, SETS_CARRY_OVER_OPTION } from "./carry-over";
import {
  isCarryOverProblem,
  type CarryOverProblem,
} from "./carry-over-notice-contract";

/** The options-table row the last stopped pass's reason is kept under. */
export const CARRY_OVER_PROBLEM_OPTION = "header-footer-sets-problem";

/** Where the reason is kept. */
export interface CarryOverProblemStore {
  /** Record why the last pass stopped, in place of any earlier reason. */
  record(problem: CarryOverProblem): Promise<void>;
  /** Forget the reason: the carry-over has finished. */
  clear(): Promise<void>;
}

/** Which database, so a lost race to insert the row is recognised. */
type Dialect = Parameters<typeof isUniqueViolation>[0];

/** The reason, as one row of the plugin's own options table. */
export function carryOverProblemStore(
  db: Pick<PluginDatabase, "insert" | "update" | "delete" | "table">,
  dialect: Dialect
): CarryOverProblemStore {
  const named = () => eq(db.table(siteOptions).name, CARRY_OVER_PROBLEM_OPTION);
  return {
    record: async problem => {
      try {
        await db.insert(siteOptions, {
          name: CARRY_OVER_PROBLEM_OPTION,
          value: problem,
        });
      } catch (error) {
        if (!isUniqueViolation(dialect, error)) throw error;
        // An earlier pass recorded one: this pass's reason replaces it.
        await db.update(siteOptions, { value: problem }).where(named());
      }
    },
    clear: async () => {
      await db.delete(siteOptions).where(named());
    },
  };
}

/** How many causes deep a failure is searched for a code. */
const CAUSE_DEPTH = 8;

/** Whether `error`, or one of its causes, carries NextlyError code `code`. */
function hasCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < CAUSE_DEPTH && current !== undefined; depth++) {
    // Read structurally: an error crossing a package boundary is another
    // module's instance.
    if (NextlyError.isCode(current, code)) return true;
    current =
      current instanceof Error
        ? (current as Error & { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

/**
 * The reason a failure is recorded under. Only the code is kept, never the
 * failure's own text, which can name tables, columns or SQL.
 */
export function carryOverProblemOf(error: unknown): CarryOverProblem {
  if (hasCode(error, "ENTITY_NOT_MIGRATED")) return "database-behind";
  if (hasCode(error, "STALE_VERSION") || hasCode(error, "CONFLICT")) {
    return "changed-meanwhile";
  }
  return "failed";
}

/**
 * Why the carry-over has not finished, for the admin's notice: the recorded
 * reason while the carry-over's record says it is not done, else null. A row
 * this code did not write reads as null too.
 */
export async function unfinishedCarryOver(
  db: Pick<PluginDatabase, "select" | "table">
): Promise<CarryOverProblem | null> {
  const problem = await readSiteOption(db, CARRY_OVER_PROBLEM_OPTION);
  if (!isCarryOverProblem(problem)) return null;
  const record = await readSiteOption(db, SETS_CARRY_OVER_OPTION);
  return isCarriedRecord(record) ? null : problem;
}
