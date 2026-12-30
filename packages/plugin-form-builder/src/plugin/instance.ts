/**
 * The plugin definition and runtime instance types every part of the plugin
 * shares, and reading the resolved Form Builder config back from an instance.
 */

import type { PluginDefinition } from "@nextlyhq/plugin-sdk";

import type { ResolvedFormBuilderConfig } from "../types";

export type NextlyPlugin = PluginDefinition;

/** The runtime instance passed to plugin hooks (type extracted from `init`'s parameter). */
export type NextlyInstance = Parameters<NonNullable<NextlyPlugin["init"]>>[0];

/** Internal augmentation: we stash the resolved config on the nextly instance for later retrieval. */
export type NextlyWithFormBuilderConfig = NextlyInstance & {
  __formBuilderConfig?: ResolvedFormBuilderConfig;
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/**
 * Retrieve the resolved Form Builder config from a Nextly plugin context.
 */
export function getFormBuilderConfig(
  nextly: unknown
): ResolvedFormBuilderConfig | undefined {
  if (!nextly || typeof nextly !== "object") return undefined;
  return (nextly as Partial<NextlyWithFormBuilderConfig>).__formBuilderConfig;
}
