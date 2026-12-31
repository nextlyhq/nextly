import {
  defineJob,
  NextlyError,
  type JobDefinition,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { catchUpAlerts, type AlertsCursor } from "../budgets/notices";
import type { AIRuntime } from "../runtime";

import { MONTH, monthOf } from "./month";
import { rollUpOldUsage, USAGE_ROLLUP_JOB } from "./rollup";
import { ledgerOf, type LedgerSite } from "./started";

/**
 * What a nightly pass left: nothing, or more, with where the alerts
 * catch-up carries on (null when it has nothing to carry on from).
 */
export type NightlyLeft =
  | { readonly left: "done" }
  | { readonly left: "more"; readonly alerts: AlertsCursor | null };

/**
 * One nightly pass: the ledger's rows older than the months kept rolled into
 * monthly totals, then this month's budget alerts caught up, a mark whose run
 * couldn't record its alert recorded now, both within `deadline`: the
 * catch-up is skipped when the roll-up used the time, and stops between
 * budgets when the time runs out. The catch-up never fails the pass.
 * Answers "more" when either has work left, so the job queues the next
 * pass, which carries on: the roll-up from the rows left, the catch-up from
 * `alerts`, which the next pass is handed as `from`. `clock` answers the
 * time, the wall clock's unless given.
 */
export async function nightlyPass(
  ledger: LedgerSite,
  runtime: AIRuntime,
  now: Date,
  deadline: Date,
  from: AlertsCursor | null = null,
  clock: () => number = Date.now
): Promise<NightlyLeft> {
  const late = () => clock() >= deadline.getTime();
  const rolled = await rollUpOldUsage(
    ledger.db,
    now,
    deadline,
    undefined,
    clock
  );
  const caught = await catchUpAlerts(ledger, runtime, monthOf(now), late, from);
  if (rolled === "done" && caught === "done") return { left: "done" };
  return { left: "more", alerts: caught === "done" ? null : caught };
}

/**
 * A pass's job input, as the pass before queued it: where the alerts
 * catch-up carries on. Read as any outside input, as a job's input is
 * stored and handed back; one that isn't this starts the catch-up from the
 * first budget, which is only slower.
 */
const NIGHTLY_INPUT = z.object({
  alerts: z
    .object({
      month: z.string().regex(MONTH),
      // A spend counter's scope: the site, a person, or a task's digest.
      after: z
        .string()
        .regex(/^(site|person:\S{1,36}|task:[0-9a-f]{64})$/)
        .nullable(),
    })
    .nullable(),
});

/** The catch-up's cursor in a pass's job input, or null for none or one not readable. */
export function alertsFrom(input: unknown): AlertsCursor | null {
  const parsed = NIGHTLY_INPUT.safeParse(input);
  return parsed.success ? parsed.data.alerts : null;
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
    handler: async (input, context) => {
      const ledger = ledgerOf(runtime);
      if (ledger === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
          logContext: { reason: "ai-ledger-not-started" },
        });
      }
      const pass = await nightlyPass(
        ledger,
        runtime,
        context.now,
        context.deadline,
        alertsFrom(input)
      );
      if (pass.left === "more") {
        await ledger.jobs.queue({
          task: USAGE_ROLLUP_JOB,
          input: { alerts: pass.alerts },
        });
      }
    },
  });
}
