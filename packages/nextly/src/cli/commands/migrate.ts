/**
 * Migrate Command
 *
 * Implements the `nextly migrate` command for running pending database migrations.
 *
 * **Runtime restriction (F11):** This module is CLI-only. Do NOT
 * import it from runtime code (init/, route-handler/, dispatcher/, api/,
 * actions/, direct-api/, routeHandler.ts, next.ts). The deployed
 * Next.js app must not perform schema migrations at boot. Enforced by
 * ESLint (`no-restricted-imports`); see
 * docs/guides/production-migrations.mdx for the deploy-time CLI patterns.
 *
 * @module cli/commands/migrate
 * @since 1.0.0
 *
 * @example
 * ```bash
 * # Run all pending migrations
 * nextly migrate
 *
 * # Preview migrations without executing (dry run)
 * nextly migrate --dry-run
 *
 * # Run only the next 2 migrations
 * nextly migrate --step 2
 *
 * # Custom config path
 * nextly migrate --config ./custom/nextly.config.ts
 * ```
 */

// The command's options, run, phases and refusals live in `./migrate/`, one module per area;
// this file re-exports what it always exported, so every import of it keeps working.

import { splitSqlStatements } from "../../domains/schema/migrate/split-sql";
import { installRegistryResolver } from "../utils/registry-resolver";

import { historyRefusalOf } from "./migrate/app-history";

export type { MigrateCommandOptions } from "./migrate/options";

export { runMigrate, provisionUserFieldTables } from "./migrate/run";

export type { MigrateCoreDeps } from "./migrate/core-contract";

export {
  previewMigrate,
  previewRetiredImageSizes,
  maybeForceUnlock,
} from "./migrate/preview";

export {
  recordEntityElementOwners,
  syncElementOwners,
  recordAppTableOwners,
} from "./migrate/element-owners";

export { runPluginPhase } from "./migrate/plugin-phase";

export { migrateCore } from "./migrate/core";

export { refuseUnresolvedAppAttempts } from "./migrate/core-steps";

export { pendingPluginDeletions } from "./migrate/deletions";

export {
  assertAppHistoryHolds,
  assertAppliedFilesPresent,
  appliedFilesMissing,
  assertAppliedFilesUnchanged,
  oldBuilderFilesChanged,
  historyRefusalOf,
} from "./migrate/app-history";

export {
  migrateExitCode,
  findPendingFiles,
  migrationsStillPending,
  migrationsAhead,
} from "./migrate/pending-files";

export { runFileMigrations } from "./migrate/file-migrations";

// Re-exported for the callers that import it from this command. Other
// commands import it from cli/utils, which does not pull this one in.
export { installRegistryResolver };

/**
 * The splitter lives with the migration domain, where the plugin runner and
 * the drop guard read it; re-exported for the command modules and tests that
 * import it from here.
 */
export { splitSqlStatements };

/**
 * The refusal `check` (one of the app history checks) makes, as a dry run
 * reports it: its message, or undefined when the history holds. Any other
 * error travels.
 */
export async function historyRefusalIn(
  check: () => Promise<void>
): Promise<string | undefined> {
  try {
    await check();
    return undefined;
  } catch (error) {
    const refusal = historyRefusalOf(error);
    if (refusal === undefined) throw error;
    return refusal;
  }
}

// F11: dropped local generateUUID() in favor of node:crypto's randomUUID,
// which is what the rest of the codebase uses (matches schema/migration-journal
// pattern from F8 PR 5). Avoids re-implementing UUID v4 generation.
