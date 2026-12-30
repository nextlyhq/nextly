import { API_KEYS_LIST_PERMISSIONS } from "@admin/constants/navigation";
import type { AdminCapabilities } from "@admin/types/permissions";

import type { SettingsNavAccess } from "./settings-nav";

/** Any webhook grant reaches the list route, which is an any-of of these. */
const WEBHOOK_LIST_PERMISSIONS = [
  "read-webhooks",
  "update-webhooks",
  "create-webhooks",
] as const;

/** Whether this reader can open the API Keys list. */
export function canAccessApiKeys(
  hasPermission: (slug: string) => boolean
): boolean {
  return API_KEYS_LIST_PERMISSIONS.some(hasPermission);
}

/** Whether this reader can open the Webhooks list. */
export function canAccessWebhooks(
  hasPermission: (slug: string) => boolean
): boolean {
  return WEBHOOK_LIST_PERMISSIONS.some(hasPermission);
}

/**
 * What the Settings panel's gates are asked of a reader: their grants, the
 * two access answers derived from them, and whether they are an owner. Built
 * here alone, so the rail, the panel, the palette and the breadcrumbs all
 * judge a destination by the same answers.
 */
export function settingsNavAccess(
  hasPermission: (slug: string) => boolean,
  isSuperAdmin: boolean
): SettingsNavAccess {
  return {
    hasPermission,
    canAccessApiKeys: canAccessApiKeys(hasPermission),
    canAccessWebhooks: canAccessWebhooks(hasPermission),
    isSuperAdmin,
  };
}

/**
 * Whether the Settings entry appears in the primary rail.
 *
 * Settings is not one destination but a panel, and the grants that reach into
 * it are not one permission: it hosts Email, API keys, webhooks, background
 * jobs, Users and Roles alongside the settings screens themselves, each
 * answering to its own grant. A reader whose only access is `read-users` or
 * an email grant must still see the icon, or the destination they can open
 * has no route to it. `canViewSettings` covers every destination outside
 * People, Email included, since it is read off the panel's own table. A
 * plugin's menu item placed inside Settings or Users counts too, for a reader
 * who may open it: its place puts it nowhere else. And while AI is on the panel
 * lists the AI access page, open to every reader, so every reader has the entry.
 *
 * Shown while the grants are still resolving, matching the rest of the rail.
 * The alternative flashes: an entry appearing a moment after the page settles
 * reads as the UI changing its mind, and every destination refuses on its own.
 *
 * @module components/layout/sidebar/lib/has-settings-section
 */
export function hasSettingsSection(
  capabilities: Pick<
    AdminCapabilities,
    "canViewSettings" | "canViewUsers" | "canViewRoles"
  >,
  inputs: {
    /** True while permissions are still resolving. */
    isPending: boolean;
    hasPermission: (slug: string) => boolean;
    /**
     * Whether the reader may open a plugin menu item placed inside Settings
     * or Users (`resolveVisibleMenuItems`, which applies the item's own
     * permission; the place grants nothing).
     */
    hasPluginItem?: boolean;
    /**
     * Whether the panel lists a page every reader may open
     * (`settingsOpenToEveryone`): the AI access page, while AI is on.
     */
    openToEveryone?: boolean;
  }
): boolean {
  if (inputs.isPending) return true;
  return (
    inputs.hasPluginItem === true ||
    inputs.openToEveryone === true ||
    capabilities.canViewSettings ||
    capabilities.canViewUsers ||
    capabilities.canViewRoles ||
    canAccessApiKeys(inputs.hasPermission) ||
    canAccessWebhooks(inputs.hasPermission)
  );
}
