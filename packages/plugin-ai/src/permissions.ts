import type { PluginPermission } from "@nextlyhq/plugin-sdk";
import type { AIPermissionKey, AIPermissionRef } from "nextly/ai-contract";

/**
 * The three AI permissions, which exist only while this package is in the
 * config: a site without it has none, so its role editor shows no AI. Each is
 * stored as `${action}-${resource}`: `use-ai`, `run-bulk-ai-jobs` and
 * `manage-ai-settings`.
 */
const PERMISSIONS = {
  use: {
    action: "use",
    resource: "ai",
    label: "Use AI",
    description: "Run AI tasks on content the person may edit.",
    group: "AI",
    // Content people use AI for the features that come with it; Viewer, who
    // changes nothing, doesn't.
    presets: ["admin", "editor", "author"],
  },
  bulk: {
    action: "run",
    resource: "bulk-ai-jobs",
    label: "Run bulk AI jobs",
    description: "Start, cancel and resume AI jobs over many entries.",
    group: "AI",
    danger: true,
    // A bulk job spends the site's money at scale, which stays with admins.
    presets: ["admin"],
  },
  manage: {
    action: "manage",
    resource: "ai-settings",
    label: "Manage AI settings",
    description:
      "Providers, keys, model roles, budgets, the never-send list, instructions and the usage page.",
    group: "AI",
    danger: true,
    presets: ["admin"],
  },
} as const satisfies Record<AIPermissionKey, PluginPermission>;

/** The permissions the package contributes, for `contributes.permissions`. */
export const AI_PERMISSIONS: PluginPermission[] = Object.values(PERMISSIONS);

/**
 * Which permission core checks for each AI question, as core's contract asks
 * the provider to name them. Read from the same list the package contributes,
 * so core can never check a permission the package doesn't register.
 */
export const AI_PERMISSION_REFS: Readonly<
  Record<AIPermissionKey, AIPermissionRef>
> = Object.freeze({
  use: { action: PERMISSIONS.use.action, resource: PERMISSIONS.use.resource },
  bulk: {
    action: PERMISSIONS.bulk.action,
    resource: PERMISSIONS.bulk.resource,
  },
  manage: {
    action: PERMISSIONS.manage.action,
    resource: PERMISSIONS.manage.resource,
  },
});
