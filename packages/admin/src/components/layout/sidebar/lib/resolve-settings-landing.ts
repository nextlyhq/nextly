/**
 * Where the Settings rail entry sends this reader.
 *
 * The panel's table already decides two things: whether the rail entry appears
 * (`settingsPanelSlugs` feeds `canViewSettings`) and whether `/admin/settings`
 * opens at all (the same list guards the route). This is the third, and it was
 * the one still maintained by hand — a ternary chain in `DualSidebar` naming
 * seven destinations in an order of its own. A destination added to the table
 * and not to that chain is unreachable from the rail: the entry appears, the
 * link falls through every arm, and the reader lands on General Settings, whose
 * own query answers to `manage-settings` and returns 403. Background Jobs was
 * added to the table and to none of the arms, and that is exactly what a
 * jobs-only operator saw.
 *
 * Deriving it here closes the class rather than the instance: the landing is
 * the first destination in the panel, in the panel's own order, that this
 * reader can actually OPEN, one their grants open before one open to all. "Can see" and "can open" are different questions,
 * so each item is tested against `routePermission` where it declares one and
 * against its visibility gate otherwise.
 *
 * @module components/layout/sidebar/lib/resolve-settings-landing
 */
import { ROUTES } from "@admin/constants/routes";
import type { HostedSettings } from "@admin/lib/plugins/hosted-settings";
import { firstMenuLink } from "@admin/lib/plugins/menu";
import type { PluginMenuItemMeta } from "@admin/types/branding";

import {
  SETTINGS_NAV,
  canOpenHostedSettings,
  isSettingsNavItemVisible,
  settingsOpenToEveryone,
  type SettingsNavAccess,
  type SettingsNavGroup,
  type SettingsNavItem,
} from "./settings-nav";

/**
 * Whether this reader satisfies a route's declared grant.
 *
 * Any-of over a list and a plain check over a single slug, which is what
 * `PermissionGuard` does with `requiredPermission`. A destination declaring
 * nothing extra is governed by its visibility gate alone. Exported so every
 * place that offers a Settings destination (the landing here, the command
 * palette) asks the one rule.
 */
export function mayOpen(
  item: SettingsNavItem,
  access: SettingsNavAccess
): boolean {
  const required = item.routePermission;
  if (required === undefined) return true;
  return Array.isArray(required)
    ? required.some(access.hasPermission)
    : access.hasPermission(required as string);
}

/**
 * The first panel destination this reader's grants open; failing one, the
 * first every reader may open (the AI access page); or the panel itself.
 *
 * What a grant opens comes first because it is what the reader is there for:
 * someone who may only watch background jobs lands on them, though a page
 * everyone may read stands above them in the panel.
 *
 * The fallback is deliberate and unchanged: a reader who can open nothing in
 * the panel is sent to `/admin/settings`, whose route guard refuses them and
 * returns them to the dashboard. Inventing a friendlier destination here would
 * be choosing a page on behalf of someone the table says has none.
 */
export function resolveSettingsLanding(
  access: SettingsNavAccess,
  nav: readonly SettingsNavGroup[] = SETTINGS_NAV
): string {
  const openable = nav
    .flatMap(group => group.items)
    .filter(
      item => isSettingsNavItemVisible(item, access) && mayOpen(item, access)
    );
  const landing =
    openable.find(item => item.gate.kind !== "signedIn") ?? openable[0];
  return landing?.href ?? ROUTES.SETTINGS;
}

/** What decides the rail's Settings entry, beyond the reader's grants. */
export interface SettingsEntryInputs {
  access: SettingsNavAccess;
  /** The panel, the pages plugins host in Settings placed in it. */
  nav: readonly SettingsNavGroup[];
  /** The pages plugins host in Settings. */
  hosted: Pick<HostedSettings, "groups" | "pages">;
  /** Whether the reader reaches any of core's own destinations. */
  coreReachable: boolean;
  /** The plugin menu items placed in Settings or Users the reader may open. */
  pluginItems: readonly PluginMenuItemMeta[];
}

/**
 * Where the rail's Settings entry sends this reader, and whether a plugin's
 * way in (a page it hosts in Settings, or a menu item it places there) is
 * one for them, so the entry is shown for it.
 *
 * A page a plugin hosts in Settings is in the panel's own table, so the
 * landing reaches it as it reaches core's destinations, one open to every
 * reader (the AI access page) included. A reader who reaches none of them but may open a plugin menu item placed in the panel lands on that
 * item, rather than on a page that refuses them: its link as the panel draws
 * it, so a branch, which opens its children, lands on its first child.
 */
export function resolveSettingsEntry(inputs: SettingsEntryInputs): {
  href: string;
  pluginReachable: boolean;
} {
  const hostedReachable = canOpenHostedSettings(inputs.hosted, inputs.access);
  const [firstItem] = inputs.pluginItems;
  const landsOnItem =
    !inputs.coreReachable &&
    !hostedReachable &&
    !settingsOpenToEveryone(inputs.nav) &&
    firstItem !== undefined;
  return {
    href: landsOnItem
      ? (firstMenuLink(inputs.pluginItems) ?? firstItem.to)
      : resolveSettingsLanding(inputs.access, inputs.nav),
    pluginReachable: hostedReachable || firstItem !== undefined,
  };
}
