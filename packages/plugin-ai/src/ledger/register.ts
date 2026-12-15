import type { FolderRegister } from "../plugin-builder";

import { USAGE_ROLLUP_SCHEDULE, usageRollupJob } from "./rollup";
import { usageRoutes } from "./routes";
import { startLedger } from "./started";

/**
 * The usage ledger: one row per run, and the monthly totals it rolls into.
 * Adds the usage routes, the nightly clean-up job that rolls rows older than
 * the months kept into monthly totals, and its schedule; at start, keeps the
 * plugin's database, Inbox, jobs and logger for the run's steps.
 */
export const registerLedger: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: usageRoutes(),
    jobs: [usageRollupJob(runtime)],
    schedules: [USAGE_ROLLUP_SCHEDULE],
  });
  builder.onInit(ctx => {
    startLedger(runtime, ctx);
  });
};
