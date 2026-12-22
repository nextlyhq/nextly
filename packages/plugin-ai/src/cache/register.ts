import type { FolderRegister } from "../plugin-builder";

import { cacheArchiveTable } from "./archive";
import { cacheCleanupJob, CACHE_CLEANUP_SCHEDULE } from "./cleanup";
import { CACHE_CLEARED_AUDIT_KIND, cacheRoutes } from "./routes";
import { startCache } from "./started";

/**
 * Answers kept for a task's repeated input, so a repeat costs nothing. Adds
 * the route that clears them, the activity-log kind a clear writes, the
 * nightly clean-up job that removes answers unused for 90 days, and its
 * schedule; at start, keeps the plugin's database, jobs and logger for the
 * run's cache step.
 *
 * The kept answers go into this site's own backups, as the usage ledger
 * does, and never into an export to another site.
 */
export const registerCache: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: cacheRoutes(),
    audit: { kinds: [CACHE_CLEARED_AUDIT_KIND] },
    jobs: [cacheCleanupJob(runtime)],
    schedules: [CACHE_CLEANUP_SCHEDULE],
    archive: { tables: { cache: cacheArchiveTable } },
  });
  builder.onInit(ctx => {
    startCache(runtime, ctx);
  });
};
