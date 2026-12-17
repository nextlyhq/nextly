import type { FolderRegister } from "../plugin-builder";

import { USAGE_ROLLUP_SCHEDULE, usageRollupJob } from "./rollup";
import { usageRoutes } from "./routes";
import { rebuildSpend } from "./spend";
import { startLedger } from "./started";

/**
 * The usage ledger: one row per run, and the monthly totals it rolls into.
 * Adds the usage routes, the nightly clean-up job that rolls rows older than
 * the months kept into monthly totals, and its schedule; at start, keeps the
 * plugin's database, Inbox, jobs and logger for the run's steps.
 *
 * The spend counters are declared derived: no export, backup or copy to
 * another site carries them, and once an import or restore ends, core calls
 * `rebuild`, which makes every month's counters again from this site's
 * ledger, so they never hold another site's sums or miss rows the run wrote.
 */
export const registerLedger: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: usageRoutes(),
    jobs: [usageRollupJob(runtime)],
    schedules: [USAGE_ROLLUP_SCHEDULE],
    archive: {
      derived: { tables: ["spend"] },
      rebuild: ctx => rebuildSpend(ctx.db),
    },
  });
  builder.onInit(ctx => {
    startLedger(runtime, ctx);
  });
};
