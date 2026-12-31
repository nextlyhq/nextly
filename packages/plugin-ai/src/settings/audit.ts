import type { PluginAuditKindDeclaration } from "@nextlyhq/plugin-sdk";

import { namedList, type ProviderChange } from "./provider-changes";

/**
 * The activity-log kind a change of the config's providers writes, beginning
 * with the package's slug as core requires of a plugin's kinds.
 */
export const PROVIDER_CHANGE_AUDIT: {
  readonly kind: string;
  readonly declaration: PluginAuditKindDeclaration;
} = {
  kind: "nextlyhq-plugin-ai.providers-changed",
  declaration: {
    kind: "nextlyhq-plugin-ai.providers-changed",
    type: "settings",
    label: "AI providers changed in the config",
    metadataKeys: ["added", "readdressed", "removed", "via"],
  },
};

/**
 * What a change's row records: the providers added, re-addressed and removed,
 * each by its id and kind (`mistral (mistral)`), `none` where none were, and
 * that the config made it.
 */
export function providerChangeMetadata(
  change: ProviderChange
): Record<string, string> {
  const list = (providers: ProviderChange["added"]) =>
    providers.length === 0 ? "none" : namedList(providers, each => each.id);
  return {
    added: list(change.added),
    readdressed: list(change.readdressed),
    removed: list(change.removed),
    via: "config",
  };
}
