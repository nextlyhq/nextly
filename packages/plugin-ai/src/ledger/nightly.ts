import {
  defineJob,
  NextlyError,
  type JobDefinition,
} from "@nextlyhq/plugin-sdk";

import { catchUpAlerts } from "../budgets/notices";
import type { AIRuntime } from "../runtime";

import { monthOf } from "./month";
import { rollUpOldUsage, USAGE_ROLLUP_JOB } from "./rollup";
import { ledgerOf, type LedgerSite } from "./started";

/**
 * One nightly pass: the ledger's rows older than the months kept rolled into
 * monthly totals, as far as `deadline` allows, then this month's budget
 * alerts caught up, a mark whose run couldn't record its alert recorded now.
 * The catch-up never fails the pass. Answers whether rows are left to roll.
 */
export async function nightlyPass(
  ledger: LedgerSite,
  runtime: AIRuntime,
  now: Date,
  deadline: Date
): Promise<"done" | "more"> {
  const left = await rollUpOldUsage(ledger.db, now, deadline);
  await catchUpAlerts(ledger, runtime, monthOf(now));
  return left;
}

/**
 * The nightly pass as a job: each night's pass does what it can before the
 * deadline its run gives it, and queues the next pass for the rest of the
 * roll-up, which carries on from what is left. Refused before the plugin has
 * started, so a pass that couldn't run fails and is retried rather than read
 * as done.
 */
export function usageRollupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: USAGE_ROLLUP_JOB,
    handler: async (_input, context) => {
      const ledger = ledgerOf(runtime);
      if (ledger === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
          logContext: { reason: "ai-ledger-not-started" },
        });
      }
      const left = await nightlyPass(
        ledger,
        runtime,
        context.now,
        context.deadline
      );
      if (left === "more") {
        await ledger.jobs.queue({ task: USAGE_ROLLUP_JOB, input: null });
      }
    },
  });
}
