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
 * Which tabs hold a draft, as the tabs tell it, and whether any does: the
 * page's leave guard asks while one does.
 */
function useUnsavedTabs(): { unsaved: boolean; guard: SettingsGuard } {
  const [drafts, setDrafts] = useState<Record<string, boolean>>({});
  const unsaved = Object.values(drafts).some(Boolean);
  const guard = useMemo(() => {
    const note = (tab: string) => (editing: boolean) =>
      setDrafts(held =>
        held[tab] === editing ? held : { ...held, [tab]: editing }
      );
    return {
      setEditing: note("screenSizes"),
      setSaving: () => {},
      setEditingCode: note("code"),
      setSavingCode: () => {},
      setEditingGeneral: note("general"),
      setSavingGeneral: () => {},
    };
  }, []);
  return { unsaved, guard };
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
  const { unsaved, guard } = useUnsavedTabs();
  return (
    // A link inside the admin, Back or Forward, or closing the tab asks the
    // admin's own unsaved-changes question while a tab holds a draft.
    <LeaveGuard isDirty={unsaved}>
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
