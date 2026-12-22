import type { PluginAdminMeta } from "./admin-meta";

/**
 * What one reader is sent of the pages a plugin hosts in Settings: only the
 * pages whose `requiredPermission` they hold, and only the groups that still
 * hold one of them.
 *
 * Left out for a reader, never hidden in the browser, as the admin's places'
 * contributions are: the payload is JSON, so a page's label, address or
 * permission sent and then not drawn has still been told. What a reader is
 * told instead is which of the plugin's groups hold pages they may not open
 * (`settingsGroupsWithheld`), by id alone, so the admin answers such an
 * address with "no access" rather than as a page of a plugin that isn't
 * there.
 *
 * @module plugins/settings-pages-offer
 * @experimental
 */
export function offerSettingsPages(
  meta: PluginAdminMeta,
  holds: (requiredPermission: unknown) => boolean
): void {
  const pages = meta.settingsPages;
  if (pages === undefined) return;
  const shown = pages.filter(
    page =>
      page.requiredPermission === undefined || holds(page.requiredPermission)
  );
  const withheld = [
    ...new Set(
      pages.filter(page => !shown.includes(page)).map(page => page.group)
    ),
  ];
  const groups = (meta.settingsGroups ?? []).filter(group =>
    shown.some(page => page.group === group.id)
  );
  if (shown.length > 0) meta.settingsPages = shown;
  else delete meta.settingsPages;
  if (groups.length > 0) meta.settingsGroups = groups;
  else delete meta.settingsGroups;
  if (withheld.length > 0) meta.settingsGroupsWithheld = withheld;
}
