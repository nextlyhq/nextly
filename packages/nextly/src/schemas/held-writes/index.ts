/**
 * `nextly_held_writes` — dialect-aware barrel.
 *
 * @module schemas/held-writes
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

/** The held writes table for the requested dialect, as a schema fragment. */
export function heldWritesTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyHeldWrites } = loadedDialect(dialect).tables;
  return { nextlyHeldWrites };
}
