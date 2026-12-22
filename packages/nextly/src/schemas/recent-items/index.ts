/**
 * The recent items table, per dialect.
 *
 * @module schemas/recent-items
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

export function recentItemsTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyRecentItems } = loadedDialect(dialect).tables;
  return { nextlyRecentItems };
}
