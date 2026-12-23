import type { FolderRegister } from "../plugin-builder";

import { SUGGESTION_AUDIT_KIND_DECLARATIONS } from "./activity";
import { suggestionsArchiveTable, versionOriginsArchiveTable } from "./archive";
import { SUGGESTIONS_CLEANUP_SCHEDULE, suggestionsCleanupJob } from "./cleanup";
import { suggestionRoutes } from "./routes";
import { startSuggestions } from "./started";

/**
 * AI results kept for a person: suggestions waiting beside their field for a
 * person to accept or dismiss, and the record of what AI made each draft
 * version and accepted suggestion with. Adds the suggestions' routes, their
 * activity-log kinds, the nightly clean-up job and its schedule; at start,
 * keeps the plugin's database, activity log and services for the run's
 * result step.
 */
export const registerSuggestions: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: suggestionRoutes(runtime),
    jobs: [suggestionsCleanupJob(runtime)],
    schedules: [SUGGESTIONS_CLEANUP_SCHEDULE],
    audit: { kinds: SUGGESTION_AUDIT_KIND_DECLARATIONS },
    // In this site's own backups, never in an export to another site.
    archive: {
      tables: {
        suggestions: suggestionsArchiveTable,
        version_origins: versionOriginsArchiveTable,
      },
    },
  });
  builder.onInit(ctx => {
    startSuggestions(runtime, ctx);
  });
};
