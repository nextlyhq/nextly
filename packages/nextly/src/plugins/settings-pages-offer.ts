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
      page.requiredPermission === undefined ||
      holds(settingsPageGate(page.requiredPermission))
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

/**
 * @experimental A Settings page's permission in the form the reader's gate
 * reads: one slug as it is, and a list of which any one is enough as
 * `{ anyOf }`, since the gate refuses a bare list. The verdicts the reader's
 * `holds` decides from are taken on the same form (`contributionGates`), so
 * the two read one spelling.
 */
export function settingsPageGate(
  required: string | readonly string[]
): string | { anyOf: readonly string[] } {
  return typeof required === "string" ? required : { anyOf: required };
}
