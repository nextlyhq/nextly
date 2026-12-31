import type { FolderRegister } from "../plugin-builder";

import { usageArchiveTable, usageMonthlyArchiveTable } from "./archive";
import { usageRollupJob } from "./nightly";
import { USAGE_ROLLUP_SCHEDULE } from "./rollup";
import { usageRoutes } from "./routes";
import { rebuildSpend } from "./spend";
import { startLedger } from "./started";

/**
 * The usage ledger: one row per run, and the monthly totals it rolls into.
 * Adds the usage routes, the nightly clean-up job that rolls rows older than
 * the months kept into monthly totals, and its schedule; at start, keeps the
 * plugin's database, Inbox, jobs and logger for the run's steps.
 *
 * The ledger and its monthly totals go into this site's own backups, and
 * never into an export to another site. The spend counters are declared
 * derived: no archive carries them, and once an import or restore ends, core
 * calls `rebuild`, which makes every month's counters again from the ledger
 * then on the site, a restored one included, so they never hold another
 * site's sums or miss rows the run wrote.
 */
export const registerLedger: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: usageRoutes(),
    jobs: [usageRollupJob(runtime)],
    schedules: [USAGE_ROLLUP_SCHEDULE],
    archive: {
      tables: {
        usage: usageArchiveTable,
        usage_monthly: usageMonthlyArchiveTable,
      },
      derived: { tables: ["spend"] },
      rebuild: ctx => rebuildSpend(ctx.db),
    },
  });
  builder.onInit(ctx => {
    startLedger(runtime, ctx);
  });
};
