/**
 * `nextly_data_runs` — dialect-aware barrel.
 *
 * @module schemas/data-runs
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

/** The data runs table for the requested dialect, as a schema fragment. */
export function dataRunsTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyDataRuns } = loadedDialect(dialect).tables;
  return { nextlyDataRuns };
}
