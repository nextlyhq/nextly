/**
 * `nextly_cache_tag_stale_marks` — dialect-aware barrel.
 *
 * @module schemas/cache-tag-stale-marks
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

// Re-exported from the leaf that declares it, so this barrel stays one of the
// readers rather than becoming a second author. See `./table-name`.
export { CACHE_TAG_STALE_MARKS_TABLE } from "./table-name";

/** The cache tag stale marks for the requested dialect, as a schema fragment. */
export function cacheTagStaleMarksTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyCacheTagStaleMarks } = loadedDialect(dialect).tables;
  return { nextlyCacheTagStaleMarks };
}
