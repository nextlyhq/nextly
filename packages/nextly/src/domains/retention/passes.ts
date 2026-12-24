/**
 * Assemble the retention passes an install actually needs.
 *
 * Every write path that offers a retention pass needs the same set, and the set
 * is decided the same way each time: a domain contributes a pass when its
 * retention is configured on. Building it here means a write path cannot
 * accidentally offer some domains' passes and not others, which would look
 * exactly like retention working while one table grew unbounded.
 *
 * @module domains/retention/passes
 * @since 1.0.0
 */

import {
  PREVIEW_LINKS_SWEEP_INTERVAL_MS,
  prunePreviewLinks,
  type PreviewLinksPruneAdapter,
} from "../../auth/preview/preview-link-records";
import {
  ONE_TIME_SECRETS_SWEEP_INTERVAL_MS,
  pruneOneTimeSecrets,
} from "../../plugins/security/one-time-secrets-prune";
import type { PruneInBatchesAdapter } from "../../plugins/security/prune-in-batches";
import {
  pruneReceivedWebhooks,
  RECEIVED_WEBHOOKS_SWEEP_INTERVAL_MS,
} from "../../plugins/security/received-webhooks-prune";
import {
  ledgerFor,
  LEDGER_PRUNE_INTERVAL_MS,
  LEDGER_RETENTION_MS,
  type TagExpiryLedgerAdapter,
} from "../../runtime/cache/tag-expiry-ledger";
import { staleMarksFor } from "../../runtime/cache/tag-stale-marks";
import type { Logger } from "../../shared/types";
import { pruneAuditDataSafely, type AuditPruneAdapter } from "../audit/prune";
import {
  activeAuditRetention,
  type ResolvedAuditRetentionConfig,
} from "../audit/retention-config";
import {
  pruneContentEventsSafely,
  type ContentEventsPruneDb,
} from "../content-events/prune";
import { pruneEmailDataSafely, type EmailPruneAdapter } from "../email/prune";
import {
  activeEmailRetention,
  resolveEmailRetentionConfig,
  type ResolvedEmailRetentionConfig,
} from "../email/retention-config";
import type { EmailConfig } from "../email/types";
import type { NoticesPruneDb } from "../notices/notices-service";
import {
  NOTICES_MAX_BATCHES_PER_RUN,
  NOTICES_PRUNE_INTERVAL_MS,
  pruneNoticesSafely,
} from "../notices/prune";
import {
  PLUGIN_EVENTS_SWEEP_INTERVAL_MS,
  prunePluginEvents,
} from "../plugin-events/prune";
import { pruneWebhookDataSafely, type PruneDeps } from "../webhooks/prune";
import type { ResolvedWebhookRetentionConfig } from "../webhooks/retention-config";

import {
  AUDIT_RETENTION_GATE_KEY,
  CACHE_TAG_EXPIRIES_RETENTION_GATE_KEY,
  CONTENT_EVENTS_RETENTION_GATE_KEY,
  EMAIL_RETENTION_GATE_KEY,
  NOTICES_RETENTION_GATE_KEY,
  ONE_TIME_SECRETS_RETENTION_GATE_KEY,
  PLUGIN_EVENTS_RETENTION_GATE_KEY,
  PREVIEW_LINKS_RETENTION_GATE_KEY,
  RECEIVED_WEBHOOKS_RETENTION_GATE_KEY,
  WEBHOOK_RETENTION_GATE_KEY,
  type RetentionGateStore,
} from "./gate";
import { RetentionRunner, type RetentionPass } from "./runner";
import { warnQuietly } from "./safe-log";

export interface RetentionPassInput {
  adapter: AuditPruneAdapter &
    PruneDeps["adapter"] &
    EmailPruneAdapter &
    // What the one-purpose secrets', received-webhook claims' and plugin
    // events' sweeps all take.
    PruneInBatchesAdapter &
    NoticesPruneDb &
    ContentEventsPruneDb &
    PreviewLinksPruneAdapter &
    TagExpiryLedgerAdapter & {
      /** Whether the calling flow holds an open transaction on this adapter. */
      transactionOpenInFlow?(): boolean;
    };
  webhookPolicy?: ResolvedWebhookRetentionConfig | null;
  auditPolicy?: ResolvedAuditRetentionConfig;
  /**
   * Resolved delivery-log retention. Absent on every path that does not send
   * mail, which is why the pass is not simply always present: a container built
   * without the email services has no table to sweep.
   */
  emailPolicy?: ResolvedEmailRetentionConfig;
  /** Sweep plugins' one-purpose secrets past their expiry. */
  oneTimeSecrets?: boolean;
  /** Sweep plugins' received-webhook claims past their retention. */
  receivedWebhooks?: boolean;
  /** Sweep plugins' durable events finished past their retention. */
  pluginEvents?: boolean;
  /** Sweep recorded preview links long past their end. */
  previewLinks?: boolean;
  /**
   * Prune cache tag expiries older than the ledger keeps them, and the cache
   * tag stale marks older than that too.
   */
  cacheTagExpiries?: boolean;
  /** Prune Inbox items past the Inbox's own fixed windows. */
  notices?: boolean;
  gate: RetentionGateStore;
  now?: () => Date;
  logger?: Logger;
}

/** The passes configured on for this install. */
export function buildRetentionPasses(
  input: RetentionPassInput
): RetentionPass[] {
  const passes: RetentionPass[] = [];

  if (input.webhookPolicy) {
    const policy = input.webhookPolicy;
    passes.push({
      key: WEBHOOK_RETENTION_GATE_KEY,
      intervalMs: () => policy.intervalMs,
      run: async maxBatches => {
        await pruneWebhookDataSafely(
          { adapter: input.adapter, now: input.now, logger: input.logger },
          maxBatches === undefined
            ? policy
            : { ...policy, maxBatchesPerRun: maxBatches }
        );
      },
    });
  }

  // Registered whenever a policy exists at all. Whether it has anything to
  // prune is a question for each RUN rather than for construction: a runner
  // built at boot outlives every hot reload, so a policy captured here would
  // keep pruning on windows the developer has already changed — including to
  // `false`, where the stale ones go on deleting what they have just asked to
  // keep. An entirely-`false` policy makes the pass a no-op at run time, which
  // costs one gate claim per interval and nothing else.
  const audit = activeAuditRetention(input.auditPolicy);
  if (audit) {
    passes.push({
      key: AUDIT_RETENTION_GATE_KEY,
      // Re-read per offer, like the windows below. It decides how often a pass
      // is offered, and a value captured at boot survives every hot reload —
      // so a developer shortening the interval would wait the old one out.
      intervalMs: () =>
        activeAuditRetention(input.auditPolicy)?.intervalMs ?? audit.intervalMs,
      run: async maxBatches => {
        const policy = activeAuditRetention(input.auditPolicy);
        if (
          !policy ||
          (policy.activityMaxAgeMs === false && policy.authMaxAgeMs === false)
        ) {
          return;
        }
        await pruneAuditDataSafely(
          { adapter: input.adapter, now: input.now, logger: input.logger },
          policy,
          maxBatches
        );
      },
    });
  }

  // On wherever a configuration reached the call site, as the secrets sweep
  // is: the Inbox keeps its own fixed windows, so the activity log's
  // `audit.retention` neither lengthens, shortens nor switches them off.
  if (input.notices)
    passes.push({
      key: NOTICES_RETENTION_GATE_KEY,
      intervalMs: () => NOTICES_PRUNE_INTERVAL_MS,
      run: async maxBatches => {
        await pruneNoticesSafely(
          { db: input.adapter, now: input.now, logger: input.logger },
          maxBatches ?? NOTICES_MAX_BATCHES_PER_RUN
        );
      },
    });

  // A deleted subject's content events are kept for the activity log's window
  // from its deletion, so they ride the same policy, read per run as the audit
  // pass's is. A window of `false` keeps them forever. A subject that still exists
  // keeps its events whatever the window.
  if (audit) {
    passes.push({
      key: CONTENT_EVENTS_RETENTION_GATE_KEY,
      intervalMs: () =>
        activeAuditRetention(input.auditPolicy)?.intervalMs ?? audit.intervalMs,
      run: async maxBatches => {
        const policy = activeAuditRetention(input.auditPolicy);
        if (!policy || policy.activityMaxAgeMs === false) return;
        await pruneContentEventsSafely(
          { db: input.adapter, now: input.now, logger: input.logger },
          policy.activityMaxAgeMs,
          maxBatches ?? policy.maxBatchesPerRun
        );
      },
    });
  }

  // Read through `activeEmailRetention` for the reason the audit pass is: a
  // runner built at boot outlives every hot reload, so a policy captured here
  // would keep pruning on a window the developer has already changed —
  // including to `false`, where a stale window goes on deleting rows they have
  // just asked to keep.
  const email = activeEmailRetention(input.emailPolicy);
  if (email) {
    passes.push({
      key: EMAIL_RETENTION_GATE_KEY,
      intervalMs: () =>
        activeEmailRetention(input.emailPolicy)?.intervalMs ?? email.intervalMs,
      run: async maxBatches => {
        const policy = activeEmailRetention(input.emailPolicy);
        if (!policy || policy.maxAgeMs === false) return;
        await pruneEmailDataSafely(
          { adapter: input.adapter, now: input.now, logger: input.logger },
          policy,
          maxBatches
        );
      },
    });
  }

  // On for every configuration that reached the call site: a one-purpose
  // secret past its expiry answers nothing, so there is no policy to set, only
  // the fixed day of grace the helper documents. A failure is logged and never
  // reaches the write that offered the pass.
  if (input.oneTimeSecrets)
    passes.push({
      key: ONE_TIME_SECRETS_RETENTION_GATE_KEY,
      intervalMs: () => ONE_TIME_SECRETS_SWEEP_INTERVAL_MS,
      run: async maxBatches => {
        try {
          await pruneOneTimeSecrets(
            input.adapter,
            (input.now ?? (() => new Date()))(),
            { maxBatches }
          );
        } catch (error) {
          // Quietly, for the reason the runner reports its own failures so:
          // a logger throwing here would reach the write that offered the pass.
          warnQuietly(
            input.logger,
            "One-purpose secrets retention pass failed",
            {
              error: error instanceof Error ? error.message : "unknown error",
            }
          );
        }
      },
    });

  // On wherever a configuration reached the call site, as the secrets sweep
  // is: a claim past its retention answers nothing, so there is no policy to
  // set, only the fixed keeping time the sweep documents.
  if (input.receivedWebhooks)
    passes.push({
      key: RECEIVED_WEBHOOKS_RETENTION_GATE_KEY,
      intervalMs: () => RECEIVED_WEBHOOKS_SWEEP_INTERVAL_MS,
      run: async maxBatches => {
        try {
          await pruneReceivedWebhooks(
            input.adapter,
            (input.now ?? (() => new Date()))(),
            { maxBatches }
          );
        } catch (error) {
          // Quietly, as the secrets sweep: a logger throwing here would reach
          // the write that offered the pass.
          warnQuietly(input.logger, "Received webhooks retention pass failed", {
            error: error instanceof Error ? error.message : "unknown error",
          });
        }
      },
    });

  // On wherever a configuration reached the call site, as the secrets sweep
  // is: an event finished long ago is owed nothing, so there is no policy to
  // set, only the fixed keeping time the sweep documents. An event with a
  // delivery still owed has no finish time, and is never swept.
  if (input.pluginEvents)
    passes.push({
      key: PLUGIN_EVENTS_RETENTION_GATE_KEY,
      intervalMs: () => PLUGIN_EVENTS_SWEEP_INTERVAL_MS,
      run: async maxBatches => {
        try {
          await prunePluginEvents(
            input.adapter,
            (input.now ?? (() => new Date()))(),
            { maxBatches }
          );
        } catch (error) {
          // Quietly, as the secrets sweep: a logger throwing here would reach
          // the write that offered the pass.
          warnQuietly(input.logger, "Plugin events retention pass failed", {
            error: error instanceof Error ? error.message : "unknown error",
          });
        }
      },
    });

  // On wherever a configuration reached the call site, as the secrets sweep
  // is: a link long past its end answers nothing, so there is no policy to
  // set, only the fixed keeping time the store documents. Without it the table
  // grows by one row per link for ever.
  if (input.previewLinks)
    passes.push({
      key: PREVIEW_LINKS_RETENTION_GATE_KEY,
      intervalMs: () => PREVIEW_LINKS_SWEEP_INTERVAL_MS,
      run: async maxBatches => {
        try {
          await prunePreviewLinks(
            input.adapter,
            (input.now ?? (() => new Date()))(),
            { maxBatches }
          );
        } catch (error) {
          // Quietly, for the reason the secrets pass is: a failure here must
          // never reach the write that offered the pass. A database not yet
          // updated has no table, which lands here too.
          warnQuietly(input.logger, "Preview links retention pass failed", {
            error: error instanceof Error ? error.message : "unknown error",
          });
        }
      },
    });

  // On wherever a configuration reached the call site, as the sweeps above
  // are: the cache handlers refuse entries older than the ledger keeps a tag's
  // expiry, so a row past that age decides nothing, and without the pass the
  // table keeps one row for every tag ever expired. The stale marks are
  // pruned on the same turn and at the same age, by a prune of their own,
  // for the same reason: a mark older than any entry served marks nothing.
  if (input.cacheTagExpiries)
    passes.push({
      key: CACHE_TAG_EXPIRIES_RETENTION_GATE_KEY,
      intervalMs: () => LEDGER_PRUNE_INTERVAL_MS,
      run: async maxBatches => {
        try {
          await ledgerFor(input.adapter).prune(LEDGER_RETENTION_MS, {
            maxBatches,
          });
        } catch (error) {
          // Quietly, for the reason the secrets pass is: a failure here must
          // never reach the write that offered the pass.
          warnQuietly(
            input.logger,
            "Cache tag expiries retention pass failed",
            {
              error: error instanceof Error ? error.message : "unknown error",
            }
          );
        }
        // Apart from the ledger's, so a failure of one leaves the other.
        try {
          await staleMarksFor(input.adapter).prune(LEDGER_RETENTION_MS, {
            maxBatches,
          });
        } catch (error) {
          warnQuietly(
            input.logger,
            "Cache tag stale marks retention pass failed",
            {
              error: error instanceof Error ? error.message : "unknown error",
            }
          );
        }
      },
    });

  return passes;
}

/**
 * Every domain's resolved policy, taken from one service configuration.
 *
 * Each site that builds a runner used to name the policies it wanted, so a
 * domain gaining retention had to be added to all of them — and a site left out
 * silently offers that domain no pass at all. The delivery log shipped in
 * exactly that state: reachable only from the send path, which meant an install
 * that stopped sending never aged out its last recipients.
 *
 * Spreading this instead makes the list one thing. A caller that has the
 * configuration gets every domain, including ones added later.
 */
export function retentionPoliciesFrom(
  config:
    | {
        webhookRetention?: ResolvedWebhookRetentionConfig | null;
        auditRetention?: ResolvedAuditRetentionConfig;
        emailRetention?: ResolvedEmailRetentionConfig;
        email?: { retention?: EmailConfig["retention"] };
      }
    | undefined
): Pick<
  RetentionPassInput,
  | "webhookPolicy"
  | "auditPolicy"
  | "emailPolicy"
  | "oneTimeSecrets"
  | "receivedWebhooks"
  | "pluginEvents"
  | "previewLinks"
  | "cacheTagExpiries"
  | "notices"
> {
  // `undefined` is "no configuration reached this call site", which is not the
  // same as "a configuration that asked for nothing" and must not gain passes.
  if (!config) return {};

  return {
    webhookPolicy: config.webhookRetention,
    // Every install has the table, and its sweep has nothing to configure.
    oneTimeSecrets: true,
    // So does every received-webhook claim, on a fixed retention.
    receivedWebhooks: true,
    // And every finished durable event.
    pluginEvents: true,
    // The same holds for recorded preview links.
    previewLinks: true,
    // And for the cache tag expiry ledger.
    cacheTagExpiries: true,
    // And for Inbox items, on the Inbox's own fixed windows.
    notices: true,
    auditPolicy: config.auditRetention,
    // Flattened `emailRetention` when initialization produced one, and
    // otherwise resolved from the NESTED block by the same call the sanitizer
    // makes. `registerServices()` is public, and a caller using it directly
    // supplies `email: { retention }` rather than the flattened field — which
    // only `sanitizeConfig` + `buildServiceConfig` produce. Reading just the
    // flat field left those installs with no pass at all while their
    // configuration plainly asked for one.
    emailPolicy:
      config.emailRetention ??
      resolveEmailRetentionConfig(config.email?.retention),
  };
}

/**
 * The runner for this install, or undefined when nothing is configured to
 * prune — so a caller holding an optional runner keeps meaning "no retention"
 * rather than "a runner with nothing to do".
 */
export function buildRetentionRunner(
  input: RetentionPassInput
): RetentionRunner | undefined {
  const passes = buildRetentionPasses(input);
  if (passes.length === 0) return undefined;
  return new RetentionRunner({
    passes,
    gate: input.gate,
    now: input.now,
    logger: input.logger,
    // A write offering passes from inside its transaction is offered none:
    // they would run on the pool, outside it.
    transactionOpen: () => input.adapter.transactionOpenInFlow?.() ?? false,
  });
}
