/**
 * Publishing which collections and singles record history and send
 * webhooks, at boot and for CLI commands.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  setStoredRecordingRefresher,
  setWebhookRecording,
} from "../../domains/webhooks/recording-policy";
import { collectPluginContributedSlugs } from "../../domains/webhooks/recording-provenance";
import { resolveWebhookRecording } from "../../domains/webhooks/resolve-recording-config";
import { publishStoredWebhookRecordingPolicies } from "../../domains/webhooks/stored-recording-policy";
import { startRegistryNow } from "../start-reads";

import type { NextlyServiceConfig } from "./service-config";

/**
 * Layer in the registry-stored webhook recording opt-outs, and register how
 * that read is repeated.
 */
export async function publishStoredRecordingPolicies(
  adapter: DrizzleAdapter,
  transformedConfig: NextlyServiceConfig
): Promise<void> {
  // Then layer in the registry-stored opt-outs. Builder-authored collections and
  // singles have no code-first config to publish from, so without this read their
  // switch would hold only for the process that set it and every restart would
  // silently resume recording. Runs second and skips config-owned slugs, so live
  // code always outranks a stored row.
  const configOwnedSlugs = {
    collections: collectSlugs(transformedConfig.collections),
    singles: collectSlugs(transformedConfig.singles),
  };
  // At a production start, from its one reading of the registries.
  await publishStoredWebhookRecordingPolicies(
    adapter,
    configOwnedSlugs,
    startRegistryNow()
  );

  // Register how that read is repeated. The stored decisions are a snapshot, and
  // a toggle applied on one instance only updates that instance's map; without a
  // refresher a sibling in a multi-instance deployment would keep recording a
  // collection someone opted out of elsewhere until it restarted. The gate
  // schedules this out of band on a stale read, never inline on the write path.
  setStoredRecordingRefresher(() =>
    publishStoredWebhookRecordingPolicies(adapter, configOwnedSlugs)
  );
}

/**
 * Publish each code-first collection/single's webhook recording policy from the
 * live config into the process-level registry. Runs unconditionally at boot
 * (independent of the schema registry) so a `webhooks: false` opt-out is honored
 * on every path — including the executeQuery fallback taken when the schema
 * registry fails to initialize, where `registerConfigTablesInResolver` never
 * runs.
 */
/**
 * The slugs a list of config entities declares, skipping any malformed entry
 * without a slug. Used to tell the stored-policy publisher which slugs the
 * code-first config owns.
 */
function collectSlugs(
  entities: Array<{ slug?: string }> | undefined
): Set<string> {
  const slugs = new Set<string>();
  for (const entity of entities ?? []) {
    if (entity.slug) slugs.add(entity.slug);
  }
  return slugs;
}

/**
 * The webhook-recording decisions a start publishes, for a command that runs without one, such as
 * `nextly migrate`'s workflow pass: the configuration's own (`publishWebhookRecordingPolicies`),
 * then the opt-outs the registries store for entities the configuration does not own, read once.
 * An entity with `webhooks: false` then records no event from the command, as from a request.
 */
export async function publishRecordingPoliciesForCommand(
  adapter: DrizzleAdapter,
  config: RecordingPolicyConfig
): Promise<void> {
  publishWebhookRecordingPolicies(config);
  await publishStoredWebhookRecordingPolicies(adapter, {
    collections: collectSlugs(config.collections),
    singles: collectSlugs(config.singles),
  });
}

/** What the recording decisions are read from: the entities and the plugins that contribute some. */
type RecordingPolicyConfig = Pick<
  NextlyServiceConfig,
  "plugins" | "collections" | "singles"
>;

export function publishWebhookRecordingPolicies(
  config: RecordingPolicyConfig
): void {
  // Provenance comes from the plugin contribution list, not the optional
  // `admin.isPlugin` flag: a plugin's opt-out must be tagged `plugin` (so a
  // code-first reconcile never prunes it) even when the plugin never sets that
  // presentation flag.
  const pluginCollections = collectPluginContributedSlugs(
    config.plugins,
    "collections"
  );
  const pluginSingles = collectPluginContributedSlugs(
    config.plugins,
    "singles"
  );
  for (const collection of config.collections ?? []) {
    const slug = (collection as { slug?: string }).slug;
    if (!slug) continue;
    const resolved = resolveWebhookRecording(
      (
        collection as {
          webhooks?:
            | boolean
            | {
                record?: boolean;
                emit?: { event?: unknown; fields?: unknown };
              };
        }
      ).webhooks
    );
    setWebhookRecording(
      "collection",
      slug,
      resolved.record,
      pluginCollections.has(slug) ? "plugin" : "code",
      resolved.emit
    );
  }
  for (const single of config.singles ?? []) {
    const slug = (single as { slug?: string }).slug;
    if (!slug) continue;
    setWebhookRecording(
      "single",
      slug,
      resolveWebhookRecording(
        (single as { webhooks?: boolean | { record?: boolean } }).webhooks
      ).record,
      pluginSingles.has(slug) ? "plugin" : "code"
    );
  }
}
