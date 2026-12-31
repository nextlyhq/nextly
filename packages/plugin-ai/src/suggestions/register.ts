import type { FolderRegister } from "../plugin-builder";

import { SUGGESTION_AUDIT_KINDS } from "./activity";
import { suggestionsArchiveTable } from "./archive";
import { SUGGESTIONS_CLEANUP_SCHEDULE, suggestionsCleanupJob } from "./cleanup";
import { suggestionRoutes } from "./routes";
import { startSuggestions } from "./started";

/**
 * AI suggestions waiting beside one field of one entry. Adds their routes,
 * the activity-log kinds they write, the nightly clean-up job and its
 * schedule, and their place in a backup; at start, keeps the plugin's database, activity log and jobs for
 * the run's result step.
 */
export const registerSuggestions: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: suggestionRoutes(),
    audit: { kinds: SUGGESTION_AUDIT_KINDS },
    jobs: [suggestionsCleanupJob(runtime)],
    schedules: [SUGGESTIONS_CLEANUP_SCHEDULE],
    archive: { tables: { suggestions: suggestionsArchiveTable } },
  });
  builder.onInit(ctx => {
    startSuggestions(runtime, ctx);
  });
};
