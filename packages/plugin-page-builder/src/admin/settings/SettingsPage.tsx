"use client";

/**
 * The admin's Settings page, at Page Builder → Settings: the site's homepage,
 * header and footer, screen sizes and code, in the same tabs the builder's
 * gear opens in a dialog, so an admin who never opens the builder finds them
 * and the two cannot disagree.
 *
 * Registered for either permission its tabs answer to: General, Screen sizes
 * and Code show to those who may manage the site
 * (`manage-page-builder-site`), Fonts to those who may change its design
 * (`update-site-style`), and someone holding neither is refused the page.
 * Every write on it asks its own permission at the server, whoever opened the
 * page.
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
import {
  StyleRevisionContext,
  type StyleReplay,
} from "../editor/design/site-style-history";
import { PLUGIN_SOURCE } from "../editor/mount/stored-document";
import {
  SiteSettingsTabs,
  type SettingsGuard,
} from "../editor/site-settings/settings-site";
import { PageBuilderBreadcrumb } from "../page-breadcrumb";

import { askedSettingsTab } from "./settings-address";
import {
  SETTINGS_TITLE,
  settingsIntro,
  type SettingsTab,
} from "./settings-words";

/**
 * Which tabs hold a draft or are saving, as the tabs tell it: the page's
 * leave guard asks while any does.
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

/**
 * How often waiting design changes were discarded on this page, which no
 * editor counts here: the Fonts tab holds its own copy of the design and is
 * drawn afresh on each, while the page and its other tabs' drafts stay.
 */
function useDiscardsHere(): StyleReplay {
  const [rewrites, setRewrites] = useState(0);
  return useMemo(
    () => ({
      revision: 0,
      rewrites,
      settling: false,
      rewritten: () => setRewrites(count => count + 1),
    }),
    [rewrites]
  );
}

/**
 * Page Builder → Settings. It opens on the tab its address asks for, where
 * this person sees it, and on the first one they see otherwise.
 *
 * @returns The page
 */
export function PageBuilderSettingsPage(): JSX.Element {
  // Read once: the tabs keep which one is shown from there.
  const [initialTab] = useState(() => askedSettingsTab(window.location.search));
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
  const discards = useDiscardsHere();
  const [shownTab, setShownTab] = useState<SettingsTab>(
    initialTab ?? "general"
  );
  return (
    // A link inside the admin, Back or Forward, or closing the tab asks the
    // admin's own unsaved-changes question while a tab holds a draft.
    // While a save is in flight too: a move away then asks rather than
    // passing unasked, and a draft on another tab stays guarded meanwhile.
    <LeaveGuard isDirty={unsaved || saving}>
      <div className="min-h-[calc(100vh-4rem)] w-full max-w-full px-4 py-6 @sm/content:px-6 @sm/content:py-8 @2xl/content:px-8">
        <PageBuilderBreadcrumb page={SETTINGS_TITLE} />
        <div className="mb-6">
          <h1 className="text-xl font-semibold tracking-tight">
            {SETTINGS_TITLE}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {settingsIntro(shownTab)}
          </p>
        </div>
        {/* The builder's own tokens, so the tabs draw as they do there. */}
        <div className="nx-builder-tokens nx-pb-settings-page">
          <StyleRevisionContext.Provider value={discards}>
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
              onShown={setShownTab}
              guard={guard}
              {...(initialTab === undefined ? {} : { initialTab })}
              // A page has nothing to close; a step's "Close" leaves it as it is.
              onClose={() => {}}
            />
          </StyleRevisionContext.Provider>
        </div>
      </div>
    </LeaveGuard>
  );
}
