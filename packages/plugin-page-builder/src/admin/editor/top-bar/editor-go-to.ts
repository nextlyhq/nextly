"use client";

/**
 * Where the command search's "Go to" rows lead in this editor, and that
 * each lands the author there with focus in the place it opened:
 *
 * - Layers: the Layers panel, on its tree's current row.
 * - Variables: Design, on the variables tab the author last used (Colors,
 *   Type or Spacing), or Colors where they last used another part of it.
 * - Shared styles: Design's Styles tab, the shared styles in view.
 * - Screen sizes: Page settings, with Site settings over it, on "Edit
 *   screen sizes". Offered only to an author who may change the site's
 *   settings, in an editor that draws Settings.
 * - Collection templates: the Pages panel, the group unfolded and its
 *   heading focused. Offered unless the author may not read templates.
 *
 * A place whose panel this editor doesn't offer (a header & footer set's
 * own screen offers fewer) gets no row.
 *
 * @module admin/editor/top-bar/editor-go-to
 */
import type { LeftPanel } from "@nextlyhq/builder";
import { SCREEN_SIZE_WORDS } from "@nextlyhq/builder";
import type { GoToPlaces } from "@nextlyhq/builder/shell";
import { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useMemo } from "react";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../../library-contract";
import {
  TEMPLATES_PANEL_ROUTE_PATH,
  type TemplatesPanelResponse,
} from "../../../templates/templates-panel-contract";
import { whenDrawn } from "../shared/when-drawn";

/** What the places are opened through: the editor's own requests. */
export interface GoToView {
  /** The left panels this editor offers. */
  readonly availablePanels: readonly LeftPanel[];
  readonly requestPanel: (panel: LeftPanel, view?: string) => void;
  /** Design on the variables tab the author last used. */
  readonly openVariables: () => void;
  /** The Pages panel's Collection templates, unfolded and focused. */
  readonly pages: { readonly revealTemplates: () => void };
  /** Whether the search is open: the reads below are made only then. */
  readonly search: { readonly open: boolean };
}

/** Design's tabs that list variables, as its tab ids end. */
const VARIABLES_TABS = ["colours", "type", "spacing"] as const;

/** The left panel region the shell draws an open panel in, by its name. */
function panelRegion(label: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `section[tabindex="-1"][aria-label="${label}"]`
  );
}

/** Design's open tab, when it is one of `tabs`. */
function designTab(tabs: readonly string[]): HTMLElement | null {
  const shown = document.querySelector<HTMLElement>(
    '.nx-pb-design [role="tab"][aria-selected="true"]'
  );
  if (shown === null) return null;
  return tabs.some(tab => shown.id.endsWith(`-trigger-${tab}`)) ? shown : null;
}

/** Focuses Layers' current row once drawn, or the panel where it has none. */
function focusLayers(): void {
  whenDrawn(
    () =>
      panelRegion("Layers")?.querySelector<HTMLElement>(
        '[role="tree"] [tabindex="0"]'
      ) ?? null,
    row => row.focus(),
    () => panelRegion("Layers")?.focus()
  );
}

/** Focuses the Styles tab once it shows, the shared styles in view. */
function focusSharedStyles(): void {
  whenDrawn(
    () => designTab(["styles"]),
    tab => {
      tab.focus();
      // Drawn with the tab's content, a moment after the tab.
      whenDrawn(
        () =>
          document.querySelector<HTMLElement>(
            '[aria-labelledby="nx-shared-styles-all"]'
          ),
        section => section.scrollIntoView({ block: "start" })
      );
    }
  );
}

/** Focuses "Edit screen sizes" in Site settings once it may be pressed. */
function focusEditScreenSizes(): void {
  whenDrawn(
    () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button'
        ),
      ].find(
        button =>
          button.textContent?.trim() === SCREEN_SIZE_WORDS.edit &&
          !button.disabled
      ) ?? null,
    button => button.focus()
  );
}

/** The openers the command search offers under "Go to". */
export function useGoToPlaces(
  view: GoToView,
  /**
   * Page settings with Site settings over it, where allowed; `undefined`
   * where the editor draws no Settings (a header & footer set's own screen),
   * which offers no Screen sizes.
   */
  openSiteSettings: (() => void) | undefined
): GoToPlaces {
  const { availablePanels, requestPanel, openVariables } = view;
  const { revealTemplates } = view.pages;
  const searching = view.search.open;
  // The same reads Page settings and the Pages panel make, so they share
  // their answers, made only while the search is open.
  const site = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
    enabled: searching && openSiteSettings !== undefined,
  });
  const templates = usePluginRoute<TemplatesPanelResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATES_PANEL_ROUTE_PATH,
    enabled: searching && availablePanels.includes("pages"),
  });
  const mayManageSite = site.data?.mayManageSite === true;
  const mayReadTemplates = !refused(templates.error);
  return useMemo(() => {
    const has = (panel: LeftPanel): boolean => availablePanels.includes(panel);
    return {
      ...(has("layers")
        ? {
            layers: () => {
              requestPanel("layers");
              focusLayers();
            },
          }
        : {}),
      ...(has("design")
        ? {
            variables: () => {
              openVariables();
              whenDrawn(
                () => designTab(VARIABLES_TABS),
                tab => tab.focus()
              );
            },
            "shared-styles": () => {
              requestPanel("design", "styles");
              focusSharedStyles();
            },
          }
        : {}),
      ...(mayManageSite && openSiteSettings !== undefined
        ? {
            "screen-sizes": () => {
              openSiteSettings();
              focusEditScreenSizes();
            },
          }
        : {}),
      ...(has("pages") && mayReadTemplates
        ? {
            "collection-templates": () => {
              requestPanel("pages");
              revealTemplates();
            },
          }
        : {}),
    };
  }, [
    availablePanels,
    requestPanel,
    openVariables,
    revealTemplates,
    openSiteSettings,
    mayManageSite,
    mayReadTemplates,
  ]);
}

/** Whether a failed read was the author being refused. */
function refused(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 403;
}
