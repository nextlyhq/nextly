/**
 * The Settings panel as this admin has it: core's destinations with the
 * groups and pages enabled plugins host in Settings placed among them
 * (`settingsNavWithHosted`).
 *
 * Every place that offers a Settings destination reads it here (the panel,
 * the rail's landing, the trail's Settings link, the command palette), so a
 * hosted page is offered wherever core's are and nowhere they are not.
 *
 * @module hooks/useSettingsNav
 */
import { useMemo } from "react";

import {
  SETTINGS_NAV,
  settingsNavFor,
  settingsNavWithHosted,
  type SettingsNavGroup,
} from "@admin/components/layout/sidebar/lib/settings-nav";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import {
  hostedSettings,
  type HostedSettings,
} from "@admin/lib/plugins/hosted-settings";

/** The groups and pages the enabled plugins host in Settings. */
export function useHostedSettings(): HostedSettings {
  const plugins = useBranding().plugins;
  return useMemo(() => hostedSettings(plugins, SETTINGS_NAV), [plugins]);
}

/**
 * The Settings panel's groups, hosted pages included, before any gate: with
 * the AI group, or the line in its place, as the server says AI stands.
 */
export function useSettingsNav(): readonly SettingsNavGroup[] {
  const hosted = useHostedSettings();
  const { aiTurnedOff } = useBranding();
  return useMemo(
    () => settingsNavWithHosted(hosted, settingsNavFor(aiTurnedOff)),
    [hosted, aiTurnedOff]
  );
}
