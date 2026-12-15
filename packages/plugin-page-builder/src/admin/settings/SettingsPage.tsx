"use client";

/**
 * The admin's Settings page, at Page Builder → Settings: the site's homepage,
 * header and footer, screen sizes and code, in the same tabs the builder's
 * gear opens in a dialog, so an admin who never opens the builder finds them
 * and the two cannot disagree.
 *
 * Registered for those who may change the site's settings
 * (`manage-page-builder-site`), the permission every write on it asks.
 *
 * @module admin/settings/SettingsPage
 */
import {
  LeaveGuard,
  usePluginClientConfig,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useMemo, useState, type JSX } from "react";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../library-contract";
import { siteBreakpoints } from "../../site-style";
import { readSiteStyleRecord } from "../../site-style-record";
import { useBreakpointWriter } from "../editor/design/site-style-breakpoints";
import { PLUGIN_SOURCE } from "../editor/mount/stored-document";
import {
  SiteSettingsTabs,
  type SettingsGuard,
} from "../editor/site-settings/settings-site";
import { PageBuilderBreadcrumb } from "../page-breadcrumb";

import { SETTINGS_INTRO, SETTINGS_TITLE } from "./settings-words";

/**
 * Which tabs hold a draft or are saving, as the tabs tell it: the page's
 * leave guard asks while one holds a draft, and not while one saves.
 */
function useUnsavedTabs(): {
  unsaved: boolean;
  saving: boolean;
  guard: SettingsGuard;
} {
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const unsaved = ["screenSizes", "code", "general"].some(tab => flags[tab]);
  const saving = ["screenSizes", "code", "general"].some(
    tab => flags[`${tab}:saving`]
  );
  const guard = useMemo(() => {
    const note = (flag: string) => (on: boolean) =>
      setFlags(held => (held[flag] === on ? held : { ...held, [flag]: on }));
    return {
      setEditing: note("screenSizes"),
      setSaving: note("screenSizes:saving"),
      setEditingCode: note("code"),
      setSavingCode: note("code:saving"),
      setEditingGeneral: note("general"),
      setSavingGeneral: note("general:saving"),
    };
  }, []);
  return { unsaved, saving, guard };
}

/** Page Builder → Settings. */
export function PageBuilderSettingsPage(): JSX.Element {
  const config = usePluginClientConfig(PLUGIN_SOURCE);
  // The host's code-stated style, which a stored set of breakpoints sits
  // over and which an emptied set would bring back.
  const configSiteStyle = useMemo(
    () => readSiteStyleRecord(config?.siteStyle),
    [config]
  );
  const site = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
    staleTime: 0,
  });
  const saveBreakpoints = useBreakpointWriter(configSiteStyle);
  const { unsaved, saving, guard } = useUnsavedTabs();
  return (
    // A link inside the admin, Back or Forward, or closing the tab asks the
    // admin's own unsaved-changes question while a tab holds a draft.
    // Not while a save is in flight: it reaches the site whatever a discard
    // says, so the page offers none until it answers.
    <LeaveGuard isDirty={unsaved} disabled={saving}>
      <div className="min-h-[calc(100vh-4rem)] w-full max-w-full px-4 py-6 @sm/content:px-6 @sm/content:py-8 @2xl/content:px-8">
        <PageBuilderBreadcrumb page={SETTINGS_TITLE} />
        <div className="mb-6">
          <h1 className="text-xl font-semibold tracking-tight">
            {SETTINGS_TITLE}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {SETTINGS_INTRO}
          </p>
        </div>
        {/* The builder's own tokens, so the tabs draw as they do there. */}
        <div className="nx-builder-tokens nx-pb-settings-page">
          <SiteSettingsTabs
            site={site}
            breakpoints={{
              // The read names them; this stands in only until it answers.
              value: siteBreakpoints(configSiteStyle),
              onSave: saveBreakpoints,
              status: "ready",
              // No canvas here to follow a change: the read is asked again.
              refresh: site.refetch,
            }}
            guard={guard}
            // A page has nothing to close; a step's "Close" leaves it as it is.
            onClose={() => {}}
          />
        </div>
      </div>
    </LeaveGuard>
  );
}
