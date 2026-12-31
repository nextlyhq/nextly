/**
 * What the Settings page's address says: the tab it opens on.
 *
 * @module admin/settings/settings-address
 */
import { SETTINGS_TAB_PARAM } from "../../overview/contract";

import { SETTINGS_TABS, type SettingsTab } from "./settings-words";

/**
 * The tab the Settings page's address asks for, or `undefined` where it names
 * none, or nothing that is a tab.
 *
 * @param search - The address's query, as `location.search` gives it
 */
export function askedSettingsTab(search: string): SettingsTab | undefined {
  const asked = new URLSearchParams(search).get(SETTINGS_TAB_PARAM);
  return (Object.keys(SETTINGS_TABS) as SettingsTab[]).find(
    tab => tab === asked
  );
}
