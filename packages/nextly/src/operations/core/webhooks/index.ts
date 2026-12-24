/**
 * `nextly webhooks prune`: one webhook retention pass, by hand. The queue tables
 * (`nextly_events`, `nextly_webhook_deliveries`) are pruned on content writes and by the drain;
 * a self-hoster without a running drain (a cron-driven deploy, say) runs this instead.
 *
 * A clean-up (`cleanup`): it may run wherever the database settings reach, a live database
 * included. On a database on the person's machine it acts as the person the command line acts as,
 * who needs `update-webhooks`, the grant the admin's drain asks; on one elsewhere there is no one
 * to hold to it, and it runs as no one. Either way its own guards hold: `--dry-run` says what a
 * pass would remove and removes nothing, and a pass that removes takes the data-loss consent
 * (`--accept-data-loss`, or `NEXTLY_ACCEPT_DATA_LOSS`), with this release's grace for a run
 * nobody can be asked in. Each pass that removes is recorded as one system row in the Activity
 * log, its counts per table, naming the person where there was one.
 *
 * With retention switched off (`webhooks.retention: false`) it says so and opens no database.
 *
 * Its old name, `webhooks:prune`, keeps working for a while.
 *
 * @module operations/core/webhooks
 * @experimental
 */
import { z } from "zod";

import {
  judgeDataLossWithGrace,
  readDataLossConsent,
} from "../../../cli/utils/data-loss-consent";
import {
  failureCode,
  finishSystemRun,
  openSystemRun,
  systemRunTargetFor,
  type SystemRun,
  type SystemRunActor,
} from "../../../domains/audit/system-run";
import { WEBHOOK_DRAIN_GRANT } from "../../../domains/auth/system-write-policy";
import { ACCEPT_DATA_LOSS_HELP } from "../../../domains/schema/migrate/data-loss-consent-help";
import {
  PRUNED_TABLES,
  pruneCutoffs,
  pruneWebhookData,
  type PruneCutoffs,
  type PruneResult,
} from "../../../domains/webhooks/prune";
import type { ResolvedWebhookRetentionConfig } from "../../../domains/webhooks/retention-config";
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type OperationCleanupContext,
  type OperationContext,
  type OperationDefinition,
} from "../../definition";

/** The two tables a pass removes rows from, as the pass itself names them. */
const { events: EVENTS_TABLE, deliveries: DELIVERIES_TABLE } = PRUNED_TABLES;

/** What a pass deletes, as the data-loss consent lists and covers it. */
const DELETIONS = [
  { kind: "rows", table: EVENTS_TABLE },
  { kind: "rows", table: DELIVERIES_TABLE },
] as const;

/** The stored permission a person needs: the one the admin's webhook drain asks. */
const DRAIN_PERMISSION = (() => {
  const [grant] = WEBHOOK_DRAIN_GRANT.anyOf;
  return `${grant.action}-${grant.resource}`;
})();

/** What a run says with retention switched off. */
const SWITCHED_OFF_LINE =
  "Webhook retention is disabled (webhooks.retention = false).";

/** What a run says when a batch bound stopped it before the queue ran out. */
const TRUNCATED_LINE =
  "A batch bound stopped this pass before the queue was drained — run again to continue.";

/** The instant a kind of row was removed older than, or null where that kind is kept forever. */
const CUTOFF = z.string().nullable();

const INPUT = z
  .object({
    acceptDataLoss: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe(ACCEPT_DATA_LOSS_HELP),
  })
  .strict();

/** What a pass removed, the record it prints: counts per table, and the cut-off of each kind. */
const OUTPUT = z.object({
  /** `off` where the configuration switches retention off, and nothing was read or removed. */
  retention: z.enum(["on", "off"]),
  removed: z.object({
    /** From `nextly_events`, by retention class. */
    events: z.object({ webhook: z.number(), audit: z.number() }),
    /** From `nextly_webhook_deliveries`: terminal rows, ahead of their event. */
    deliveries: z.number(),
  }),
  olderThan: z.object({
    webhookEvents: CUTOFF,
    auditEvents: CUTOFF,
    deliveries: CUTOFF,
  }),
  batches: z.number(),
  /** Whether a batch bound stopped the pass before the queue ran out: run it again. */
  truncated: z.boolean(),
});

type PruneOutput = z.output<typeof OUTPUT>;

/** The result with retention switched off: nothing read, nothing removed. */
const SWITCHED_OFF: PruneOutput = Object.freeze({
  retention: "off",
  removed: { events: { webhook: 0, audit: 0 }, deliveries: 0 },
  olderThan: { webhookEvents: null, auditEvents: null, deliveries: null },
  batches: 0,
  truncated: false,
});

/** The database and configuration the door handed this clean-up. */
function cleanupOf(context: OperationContext): OperationCleanupContext {
  if (context.cleanup === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "webhooks-prune-without-database" },
    });
  }
  return context.cleanup;
}

/** The retention policy, or null where the configuration switches it off. */
function policyOf(
  cleanup: OperationCleanupContext
): ResolvedWebhookRetentionConfig | null {
  return cleanup.config.webhookRetention ?? null;
}

/** A pass's record, from what it removed (or would) and its cut-offs. */
function outputOf(result: PruneResult, cutoffs: PruneCutoffs): PruneOutput {
  const iso = (at: Date | null) => (at === null ? null : at.toISOString());
  return {
    retention: "on",
    removed: {
      events: { webhook: result.events.webhook, audit: result.events.audit },
      deliveries: result.deliveries,
    },
    olderThan: {
      webhookEvents: iso(cutoffs.webhookEvents),
      auditEvents: iso(cutoffs.auditEvents),
      deliveries: iso(cutoffs.deliveries),
    },
    batches: result.batches,
    truncated: result.truncated,
  };
}

/** The line naming what a pass removed, or would: "Removed …" or "Would remove …". */
function countsLine(verb: string, output: PruneOutput): string {
  const { events, deliveries } = output.removed;
  return (
    `${verb} ${events.webhook} webhook event(s), ` +
    `${events.audit} audit event(s), and ` +
    `${deliveries} terminal delivery row(s) ` +
    `across ${output.batches} batch(es).`
  );
}

/** The line naming each kind's cut-off: what the pass removed rows older than. */
function cutoffLine(output: PruneOutput): string {
  const at = (iso: string | null) => (iso === null ? "kept forever" : iso);
  const { webhookEvents, auditEvents, deliveries } = output.olderThan;
  return `Older than: webhook events ${at(webhookEvents)}, audit events ${at(auditEvents)}, terminal deliveries ${at(deliveries)}.`;
}

/** Writes a line the run says on its way: to standard error, so `--json`'s document stays whole. */
function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** Who a pass's system row names: the person it was held to, or the site itself. */
function actorOf(context: OperationContext): SystemRunActor {
  const { access } = context;
  return access.kind === "cleanup" && access.by !== null
    ? { kind: "person", userId: access.by.id }
    : { kind: "system" };
}

/**
 * Runs one pass on `cleanup`'s database, recorded as one system row: what it removed, counted per
 * table, or that it failed. A database that can't hold the row (a narrower stand-in) runs the
 * pass unrecorded.
 */
async function recordedPass(
  context: OperationContext,
  cleanup: OperationCleanupContext,
  policy: ResolvedWebhookRetentionConfig,
  now: Date
): Promise<PruneResult> {
  const target = systemRunTargetFor(cleanup.database);
  const run: SystemRun | undefined =
    target === undefined
      ? undefined
      : await openSystemRun(
          {
            kind: "webhook-prune",
            title: "Webhook clean-up",
            actor: actorOf(context),
          },
          target,
          // The pass's own rows say nothing of a death part-way; its row is written once it ends.
          { marker: "none" }
        );
  let result: PruneResult;
  try {
    result = await pruneWebhookData(
      { adapter: cleanup.database, now: () => now },
      policy,
      {
        dryRun: false,
        // Counted batch by batch as each commits, so a pass that fails part-way still records
        // the rows its earlier batches removed.
        onDeleted: (table, rows) => run?.count("deleted", table, rows),
      }
    );
  } catch (error) {
    if (run !== undefined) {
      await finishSystemRun(run, "failed", {
        facts: { failedReason: failureCode(error) },
      });
    }
    throw error;
  }
  if (run !== undefined) await finishSystemRun(run, "finished");
  return result;
}

const webhooksPruneOperation = defineOperation({
  id: "webhooks.prune",
  version: 1,
  command: ["webhooks", "prune"],
  aliases: [
    {
      command: ["webhooks:prune"],
      addedIn: "0.0.2-alpha.106",
      removableFrom: "0.0.2-beta.0",
    },
  ],
  summary:
    "Run a webhook retention pass: prune aged events and terminal deliveries",
  description:
    "Runs one webhook retention pass now: removes webhook and audit events older than the project's webhooks.retention windows, and finished (delivered, failed or not sent) deliveries older than theirs, from nextly_events and nextly_webhook_deliveries, in bounded batches. Never removes an event still to be fanned out while an endpoint is enabled, nor a delivery still to be tried. Answers the counts per table and the cut-off of each kind. Call it with dryRun first to see the counts; a run that removes rows needs acceptDataLoss (or NEXTLY_ACCEPT_DATA_LOSS). With retention switched off it removes nothing. Runs wherever the database settings reach; on the person's machine it needs update-webhooks.",
  input: INPUT,
  output: OUTPUT,
  level: "change",
  effects: {
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: {
    kind: "cleanup",
    name: DRAIN_PERMISSION,
    reason:
      "A retention pass removes only webhook queue rows past their retention windows, guarded by its dry run and data-loss consent, so a scheduled run may reach a database that is not on this machine, where no one is held to update-webhooks.",
  },
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Run one retention pass, consenting to the deletion",
      input: { acceptDataLoss: true },
    },
    { summary: "Run one retention pass, asked first at a terminal", input: {} },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  switchedOff: config =>
    (config.webhookRetention ?? null) === null ? SWITCHED_OFF : undefined,
  plan: async context => {
    const cleanup = cleanupOf(context);
    const policy = policyOf(cleanup);
    const unit = { one: "webhook queue row", other: "webhook queue rows" };
    if (policy === null) {
      return {
        steps: [`${SWITCHED_OFF_LINE} Nothing would be removed.`],
        triggers: [],
        target: { retention: "off" },
        removesForGood: false,
        summary: { action: "Remove", count: 0, unit },
      };
    }
    const now = new Date();
    const would = outputOf(
      await pruneWebhookData(
        { adapter: cleanup.database, now: () => now },
        policy,
        { dryRun: true }
      ),
      pruneCutoffs(now, policy)
    );
    const { events, deliveries } = would.removed;
    return {
      steps: [
        countsLine("Would remove", would),
        cutoffLine(would),
        ...(would.truncated ? [TRUNCATED_LINE] : []),
      ],
      triggers: [],
      target: {
        retention: "on",
        events: { ...events },
        deliveries,
        truncated: would.truncated,
      },
      removesForGood: true,
      summary: {
        action: "Remove",
        count: events.webhook + events.audit + deliveries,
        unit,
        detail: "Aged webhook and audit events, and finished deliveries",
      },
    };
  },
  run: async (context, input) => {
    const cleanup = cleanupOf(context);
    const policy = policyOf(cleanup);
    if (policy === null) return SWITCHED_OFF;
    // Consented to before anything is removed; a person who is not a super-admin may give no
    // consent, which the command line's gate refuses at this point.
    await judgeDataLossWithGrace({
      command: "nextly webhooks prune",
      deletions: DELETIONS,
      consent: readDataLossConsent({ flag: input.acceptDataLoss, warn: say }),
      print: say,
      warn: say,
    });
    const now = new Date();
    const result = await recordedPass(context, cleanup, policy, now);
    return outputOf(result, pruneCutoffs(now, policy));
  },
  text: result =>
    result.retention === "off"
      ? [SWITCHED_OFF_LINE]
      : [
          countsLine("Removed", result),
          cutoffLine(result),
          ...(result.truncated ? [TRUNCATED_LINE] : []),
        ],
});

export const WEBHOOKS_OPERATIONS: readonly OperationDefinition[] = [
  webhooksPruneOperation,
];
