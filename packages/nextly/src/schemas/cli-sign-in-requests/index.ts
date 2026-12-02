/**
 * `nextly_cli_sign_in_requests` — dialect-aware barrel.
 *
 * @module schemas/cli-sign-in-requests
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { loadedDialect } from "../../database/dialect-tables";

// Re-exported from the leaf that declares it, so this barrel stays one of the
// readers rather than becoming a second author. See `./table-name`.
export { CLI_SIGN_IN_REQUESTS_TABLE } from "./table-name";

/** The waiting sign-ins table for the requested dialect, as a schema fragment. */
export function cliSignInRequestsTables(dialect: SupportedDialect) {
  // The loaded dialect's own tables, so only that dialect's files are
  // imported; `createAdapter` loads them.
  const { nextlyCliSignInRequests } = loadedDialect(dialect).tables;
  return { nextlyCliSignInRequests };
}
