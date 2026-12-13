/**
 * `nextly webhooks prune` (old name `webhooks:prune`): one webhook retention pass by hand. The
 * queue tables (`nextly_events`, `nextly_webhook_deliveries`) are normally pruned as content is
 * written and by the drain, but a self-hoster without a running drain (a cron-driven deploy, for
 * one) needs a way to start a pass. `--dry-run` names what a pass would remove and deletes
 * nothing. A pass that deletes takes the data-loss consent (`--accept-data-loss`, or
 * `NEXTLY_ACCEPT_DATA_LOSS`), asked at the person's terminal where one can be asked, with this
 * release's grace for a run nobody can be asked in. With retention switched off
 * (`webhooks.retention = false`) it says so and removes nothing.
 *
 * Held to the permission the admin's drain route asks, whose retention pass this runs alone:
 * `update-webhooks`.
 *
 * @module operations/core/webhooks
 * @experimental
 */
import { z } from "zod";

import { ACCEPT_DATA_LOSS_HELP } from "../../../domains/schema/migrate/data-loss-consent-help";
import type { ResolvedWebhookRetentionConfig } from "../../../domains/webhooks/retention-config";
import { defineOperation, type OperationDefinition } from "../../definition";
import { siteConfig, siteDatabase } from "../site-database";

/** The release the old name was added in, and the first that may remove it. */
const RENAMED = { addedIn: "0.0.2-alpha.88", removableFrom: "0.0.2-beta.0" };

/** The tables a pass deletes from, as its consent names them. */
const DELETIONS = [
  { kind: "rows", table: "nextly_events" },
  { kind: "rows", table: "nextly_webhook_deliveries" },
] as const;

const INPUT = z.object({
  /**
   * The consent to delete: given alone, for every table a pass deletes from; or the tables it
   * covers, separated by commas.
   */
  acceptDataLoss: z
    .union([z.boolean(), z.string()])
    .optional()
    .describe(ACCEPT_DATA_LOSS_HELP),
});

/** What a pass removed, or that retention is switched off. */
const OUTPUT = z.union([
  z.object({ retention: z.literal("disabled") }),
  z.object({
    retention: z.literal("on"),
    events: z.object({ webhook: z.number(), audit: z.number() }),
    deliveries: z.number(),
    batches: z.number(),
    /** True when a bound stopped the pass before the queue was drained. */
    truncated: z.boolean(),
  }),
]);

type Pruned = z.output<typeof OUTPUT>;

/** The line saying retention is switched off. */
const DISABLED = "Webhook retention is disabled (webhooks.retention = false).";

/** What a pass removed, or would remove, in words. */
function countsLine(
  verb: "Removed" | "Remove",
  pruned: Extract<Pruned, { retention: "on" }>
): string {
  return (
    `${verb} ${pruned.events.webhook} webhook event(s), ` +
    `${pruned.events.audit} audit event(s), and ` +
    `${pruned.deliveries} terminal delivery row(s) ` +
    `across ${pruned.batches} batch(es).`
  );
}

/** A pass, real or dry, on the site's database under its retention policy. */
async function pass(
  adapter: ReturnType<typeof siteDatabase>,
  policy: ResolvedWebhookRetentionConfig,
  dryRun: boolean
): Promise<Pruned> {
  const { pruneWebhookData } = await import("../../../domains/webhooks/prune");
  const { createContext } = await import("../../../cli/context");
  const result = await pruneWebhookData(
    { adapter, logger: createContext({}).logger },
    policy,
    { dryRun }
  );
  return { retention: "on", ...result };
}

const webhooksPruneOperation = defineOperation({
  id: "webhooks.prune",
  version: 1,
  command: ["webhooks", "prune"],
  aliases: [{ command: ["webhooks:prune"], ...RENAMED }],
  summary:
    "Run a webhook retention pass: prune aged events and terminal deliveries",
  description:
    "Runs one webhook retention pass: deletes webhook and audit events older than the configured retention, and delivery rows that have finished (delivered or out of attempts) older than theirs. Deleted rows can't be brought back; a pending delivery is never touched. A pass that deletes needs the data-loss consent (`--accept-data-loss`). Run with `--dry-run` first to see the counts. Does nothing when `webhooks.retention` is false.",
  input: INPUT,
  output: OUTPUT,
  // Deleted rows are gone for good.
  level: "critical",
  effects: {
    destroys: true,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: { kind: "permission", name: "update-webhooks" },
  dryRun: true,
  long: false,
  examples: [
    { summary: "Prune, asked first at a terminal", input: {} },
    { summary: "Prune without asking", input: { acceptDataLoss: true } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // A dry pass: the counts a pass would remove now, deleting nothing.
  plan: async context => {
    const policy = siteConfig(context).webhookRetention;
    if (!policy) {
      return { steps: [`Nothing: ${DISABLED}`], triggers: [], target: {} };
    }
    const counts = await pass(siteDatabase(context), policy, true);
    return {
      steps: counts.retention === "on" ? [countsLine("Remove", counts)] : [],
      triggers: [],
      target: { ...counts },
    };
  },
  run: async (context, input) => {
    const policy = siteConfig(context).webhookRetention;
    if (!policy) return { retention: "disabled" as const };
    // Consented to before anything is deleted, asked at the terminal where a person can be.
    const [{ judgeDataLossWithGrace, readDataLossConsent }, { createContext }] =
      await Promise.all([
        import("../../../cli/utils/data-loss-consent"),
        import("../../../cli/context"),
      ]);
    const { logger } = createContext({});
    await judgeDataLossWithGrace({
      command: "webhooks prune",
      deletions: DELETIONS,
      consent: readDataLossConsent({
        flag: input.acceptDataLoss,
        warn: message => logger.warn(message),
      }),
      print: line => logger.info(line),
      warn: message => logger.warn(message),
    });
    return pass(siteDatabase(context), policy, false);
  },
  text: pruned =>
    pruned.retention === "disabled"
      ? [DISABLED]
      : [
          countsLine("Removed", pruned),
          ...(pruned.truncated
            ? [
                "A batch bound stopped this pass before the queue was drained — run again to continue.",
              ]
            : []),
        ],
});

/** The webhooks group, as core's list holds it. */
export const WEBHOOKS_OPERATIONS: readonly OperationDefinition[] = [
  webhooksPruneOperation,
];
