import React from "react";

import { NoAccessPage } from "@admin/components/shared/no-access-page";
import { NotFoundPage } from "@admin/components/shared/not-found-page";
import { PluginPageHold } from "@admin/components/shared/plugin-page-hold";
import { PluginPageHost } from "@admin/components/shared/plugin-page-host";
import { LazyHostedSettingsPageHost } from "@admin/components/shared/plugin-page-host/lazy-hosted-settings-page-host";
import {
  PLUGIN_SETTINGS_MISSING_SCREEN,
  PluginSettingsMissingPage,
} from "@admin/components/shared/plugin-settings-missing-page";

import { NO_RAIL_SECTION } from "../constants/nav-sections";
import { ROUTES } from "../constants/routes";
import registry, { routeConfig } from "../pages/registry";
import type { AccessSubject, EntityAccess } from "../types/access-subject";
import type { CarriedRouteSection } from "../types/route-section";

import { pluginPageScreen, type ScreenName } from "./navigation/screen-names";
import { routedDocumentView } from "./plugins/document-view-registry";
import { hostedSettingsGroupOf } from "./plugins/hosted-settings";
import {
  arePluginPagesKnown,
  settingsGroupStanding,
  type SettingsGroupStanding,
  isPluginPageAddress,
  matchPluginPage,
  type RegisteredPluginPage,
} from "./plugins/plugin-route-registry";
import { routePatternRegex } from "./route-pattern";
import { setRoutePreloader } from "./route-preload";
import { parseSearchParams } from "./search-params";

/**
 * Whether `pathname` is `base` or sits beneath it.
 *
 * Whole segments, so `/admin/plugins` does not claim `/admin/plugins-archive`
 * — the reason this exists rather than each caller writing `includes()`. A
 * substring test is a proxy for "is this route under that one", and the
 * sibling paths that motivate writing the check are exactly the ones the proxy
 * gets wrong.
 *
 * Callers pass `ROUTES.*` rather than a spelling, so a route that moves takes
 * its classification with it.
 */
export function isUnder(pathname: string, base: string): boolean {
  const path = pathname.replace(/\/$/, "");
  const target = base.replace(/\/$/, "");
  return path === target || path.startsWith(`${target}/`);
}

/** Props passed to page components by the router */
export interface PageProps {
  params?: Record<string, string | string[]>;
  searchParams?: Record<string, string | string[] | undefined>;
}

export interface RouteResult {
  Component: React.ComponentType<PageProps>;
  params: Record<string, string | string[]>;
  /** The dynamic route (`ROUTES`) the address matched; absent for an exact one. */
  pattern?: string;
  searchParams: Record<string, string | string[] | undefined>;
  routeType?: "public" | "private";
  requiredPermission?: string | string[];
  /**
   * What the route opens, when it opens a collection or a Single, so a refused
   * visit can name it. Set beside `requiredPermission` from the same table.
   */
  accessSubject?: AccessSubject;
  /**
   * What the route asks of the collection or Single it opens, which the guard
   * decides from the server's answer. Set beside `requiredPermission` from the
   * same table.
   */
  entityAccess?: EntityAccess;
  /** Route is part of the schema builder, which is disabled in production. */
  requiresBuilder?: boolean;
  /** The route opens for the site's owners (super admins) alone. */
  superAdminOnly?: boolean;
  /**
   * `solo` for a private screen drawn outside the admin's frame, as the
   * route table (`RouteConfig`) or a plugin's page declares it; absent for
   * every other.
   */
  frame?: "solo";
  /** Set when the route resolves to a plugin-contributed page (D21). */
  pluginComponentPath?: string;
  /**
   * The rail section this route declared, carried through so the sidebar reads
   * a declaration instead of matching the pathname. Absent only when no route
   * matched, which is a genuine 404 rather than a route without a section.
   */
  section?: CarriedRouteSection;
  /**
   * What the browser tab calls this screen, as the route declared it. Carried
   * like `section`, so the title reads the route table's answer rather than
   * matching the pathname a second time.
   */
  screenName?: ScreenName;
}

type Params = Record<string, string | string[]>;

// Query-string parsing lives in `lib/search-params`, which imports nothing:
// this module imports the page registry, and therefore every page, so the
// helpers were unreachable from a hook without closing a cycle. Re-exported
// here so existing callers keep working.
export {
  getSearchParam,
  parseSearchParams,
  type SearchParams,
} from "./search-params";

/** What a route's table entry says of it, as a resolved route carries it. */
type ConfiguredRoute = Pick<
  RouteResult,
  | "routeType"
  | "requiredPermission"
  | "requiresBuilder"
  | "superAdminOnly"
  | "frame"
  | "section"
  | "screenName"
>;

/**
 * A route's table entry (`routeConfig`), read one way for an exact address
 * and a dynamic pattern alike, so the two cannot carry different fields: the
 * owners-only mark among them.
 */
function configuredRoute(pattern: string): ConfiguredRoute {
  const config = routeConfig[pattern];
  if (config === undefined) return {};
  const isPrivate = config.type === "private";
  return {
    routeType: config.type,
    requiredPermission: config.requiredPermission,
    requiresBuilder: config.requiresBuilder,
    superAdminOnly: config.superAdminOnly,
    frame: isPrivate ? config.frame : undefined,
    section: isPrivate ? config.section : undefined,
    screenName: config.screenName,
  };
}

// Match dynamic routes
function matchDynamicRoute(pathname: string):
  | (ConfiguredRoute & {
      component: React.ComponentType<PageProps>;
      params: Params;
      pattern: string;
    })
  | null {
  for (const [pattern, Component] of Object.entries(registry)) {
    const { regex, keys } = routePatternRegex(pattern);
    const match = pathname.match(regex);
    if (match) {
      const params: Params = {};
      keys.forEach((k, i) => {
        const value = match[i + 1];
        if (pattern.includes("[[...")) {
          params[k] = value ? value.split("/") : [];
        } else if (pattern.includes("[...")) {
          params[k] = value.split("/");
        } else {
          params[k] = value;
        }
      });

      return {
        ...configuredRoute(pattern),
        component: Component,
        params,
        pattern,
      };
    }
  }
  return null;
}

/**
 * The action each slug-scoped route asks of its collection or Single, and which
 * of the two it is. One row answers both the permission the route needs and
 * what a refusal names, so the two cannot disagree about a route.
 */
const SLUG_ROUTE_ACCESS: Record<
  string,
  { action: EntityAccess["action"]; subject: AccessSubject }
> = {
  [ROUTES.COLLECTION_ENTRIES]: { action: "read", subject: "collection" },
  [ROUTES.COLLECTION_ENTRY_CREATE]: { action: "create", subject: "collection" },
  // An entry opens for a user who may read it, and is editable only for one
  // who may change it: the editor shows a reader the same page, read-only.
  [ROUTES.COLLECTION_ENTRY_EDIT]: { action: "read", subject: "collection" },
  // A document view is an editor of the document, so it asks what editing
  // it asks.
  [ROUTES.COLLECTION_ENTRY_VIEW]: { action: "read", subject: "collection" },
  [ROUTES.COLLECTION_ENTRY_API]: { action: "read", subject: "collection" },
  // A document's history is read in every language, as the server judges
  // it, so a user who may read only some is not offered the page. Restoring
  // from it goes through the ordinary update path with its own check.
  [ROUTES.COLLECTION_ENTRY_VERSIONS]: {
    action: "readHistory",
    subject: "collection",
  },
  [ROUTES.SINGLE_EDIT]: { action: "read", subject: "single" },
  // A translation page opens for a reader, read-only for one who may not
  // change the language, as the editor does.
  [ROUTES.TRANSLATION_ENTRY]: { action: "read", subject: "collection" },
  [ROUTES.TRANSLATION_SINGLE]: { action: "read", subject: "single" },
  [ROUTES.SINGLE_VIEW]: { action: "read", subject: "single" },
  [ROUTES.SINGLE_API]: { action: "read", subject: "single" },
  [ROUTES.SINGLE_VERSIONS]: { action: "readHistory", subject: "single" },
};

/**
 * The permission a route's request names: its action, and `read` for the
 * history, which reads the document.
 */
const PERMISSION_OF: Record<EntityAccess["action"], string> = {
  read: "read",
  create: "create",
  update: "update",
  readHistory: "read",
};

function getSlugRouteAccess(
  pattern: string,
  params: Params
):
  | {
      requiredPermission: string;
      accessSubject: AccessSubject;
      entityAccess: EntityAccess;
    }
  | undefined {
  const slug = typeof params.slug === "string" ? params.slug : undefined;
  const access = Object.hasOwn(SLUG_ROUTE_ACCESS, pattern)
    ? SLUG_ROUTE_ACCESS[pattern]
    : undefined;
  if (!access || !slug) return undefined;
  return {
    requiredPermission: `${PERMISSION_OF[access.action]}-${slug}`,
    accessSubject: access.subject,
    entityAccess: { slug, action: access.action },
  };
}

/**
 * Whether a document-view address names a view nobody declared.
 *
 * The view patterns match ANY last segment, because which segments are views
 * is only known once admin-meta has loaded. An address whose segment no plugin
 * declared for this slug is therefore a matched pattern with nothing to draw,
 * and it is answered as not found rather than as an editor showing nothing.
 */
function isUndeclaredDocumentView(pattern: string, params: Params): boolean {
  if (
    pattern !== ROUTES.COLLECTION_ENTRY_VIEW &&
    pattern !== ROUTES.SINGLE_VIEW
  ) {
    return false;
  }
  const kind = pattern === ROUTES.SINGLE_VIEW ? "single" : "collection";
  return routedDocumentView(kind, params.slug, params.view) === undefined;
}

// Main route resolution function
// Fetches the page an admin address leads to, so a link hovered or focused
// before its click starts the download early. An address outside the admin,
// or one leading to a page that isn't fetched lazily, does nothing.
setRoutePreloader(href => {
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return;
  const [pathname] = href.split(/[?#]/, 1);
  startRouteCode(resolveRoute(pathname, ""));
});

/**
 * Starts fetching a resolved route's page, when it is one fetched lazily; a
 * page already fetched, or fetching, is joined rather than fetched again. The
 * router calls it as soon as it resolves an address, so a screen drawn only
 * once the server confirms the session has its code on the way while that
 * check is still out, rather than starting the download after its answer.
 */
export function startRouteCode(route: Pick<RouteResult, "Component">): void {
  const { Component } = route;
  if ("preload" in Component && typeof Component.preload === "function") {
    Component.preload();
  }
}

/**
 * A registered plugin page's route, rendered via `PluginSlot` inside the
 * host; RBAC and layout are applied by RootLayout from its type and
 * permission. A page hosted in Settings has its trail drawn by the host, as a
 * core settings page's is drawn by its layout, and is named by its label.
 */
function pluginPageRoute(
  pluginPage: RegisteredPluginPage,
  rawSearch: string
): RouteResult {
  const { settings } = pluginPage;
  return {
    Component: (props: PageProps) =>
      settings
        ? React.createElement(LazyHostedSettingsPageHost, {
            ...props,
            componentPath: pluginPage.component,
            group: settings.group,
            label: settings.label,
          })
        : React.createElement(PluginPageHost, {
            ...props,
            componentPath: pluginPage.component,
          }),
    params: {},
    searchParams: parseSearchParams(rawSearch),
    routeType: "private",
    requiredPermission: pluginPage.requiredPermission,
    pluginComponentPath: pluginPage.component,
    // Registered with the section its place lights; a page placed nowhere
    // lights none.
    section: pluginPage.section ?? NO_RAIL_SECTION,
    ...(pluginPage.frame === undefined ? {} : { frame: pluginPage.frame }),
    // A plugin declares no name for its other pages; the host names one from
    // what it already holds, the plugin's menu label for it or its address.
    screenName: settings ? settings.label : pluginPageScreen,
  };
}

/** What the browser tab calls a page the reader may not open. */
const NO_ACCESS_SCREEN = "No Access";

/**
 * The route of an address shaped as a page hosted in Settings
 * (`/admin/settings/<group>/<path>`) that no registered page answers:
 *
 * - before plugin pages are known, a hold, as a plugin page's address has,
 *   lighting Settings, which it is in whichever plugin hosts it;
 * - once known, under a group holding pages withheld from the reader, the
 *   no-access page, since the reader isn't told which addresses those are;
 * - under a group a plugin hosts, or one of core's own menu groups, nothing
 *   here: it is not found;
 * - under a group only a disabled plugin declares, the page saying it needs
 *   that plugin, which is disabled;
 * - under a group no installed plugin hosts, the page saying it needs a
 *   plugin that isn't installed, naming it where it can: an address reached
 *   by a link from somewhere else, never from the menu.
 */
function unregisteredHostedSettingsRoute(
  pathname: string,
  rawSearch: string
): RouteResult | undefined {
  const group = hostedSettingsGroupOf(pathname);
  if (group === undefined) return undefined;
  const base = {
    params: {},
    searchParams: parseSearchParams(rawSearch),
    routeType: "private",
    section: "settings",
  } as const;
  if (!arePluginPagesKnown()) {
    return { ...base, Component: () => React.createElement(PluginPageHold) };
  }
  const screen = screenForGroup(group, settingsGroupStanding(group));
  return screen === undefined ? undefined : { ...base, ...screen };
}

/**
 * What an address under a Settings group that no page of it matched draws,
 * by the group's standing: no access where pages are withheld from the
 * reader, nothing (not found) under a hosted or core group, and otherwise the
 * page saying a plugin is needed, naming it where it is installed but off.
 */
function screenForGroup(
  group: string,
  standing: SettingsGroupStanding | undefined
): Pick<RouteResult, "Component" | "screenName"> | undefined {
  if (standing?.kind === "withheld") {
    return {
      Component: () => React.createElement(NoAccessPage),
      screenName: NO_ACCESS_SCREEN,
    };
  }
  if (standing?.kind === "hosted" || standing?.kind === "core") {
    return undefined;
  }
  const disabledPlugin = standing?.kind === "disabled" ? standing.plugin : null;
  return {
    Component: () =>
      React.createElement(PluginSettingsMissingPage, { group, disabledPlugin }),
    screenName: PLUGIN_SETTINGS_MISSING_SCREEN,
  };
}

export function resolveRoute(pathname: string, rawSearch: string): RouteResult {
  // Exact match
  if (registry[pathname]) {
    return {
      ...configuredRoute(pathname),
      Component: registry[pathname],
      params: {},
      searchParams: parseSearchParams(rawSearch),
    };
  }

  // Plugin-contributed page (D21) — exact namespaced match, before dynamic
  // routes so a catch-all can never shadow it. Rendered via PluginSlot inside
  // the host; RBAC + layout applied by RootLayout from routeType/permission.
  const pluginPage = matchPluginPage(pathname);
  if (pluginPage) return pluginPageRoute(pluginPage, rawSearch);

  // An address shaped as a page hosted in Settings that no registered page
  // answers: held until plugin pages are known, then the page saying which
  // plugin it needs. No core route answers such an address: its group is one
  // no core Settings page's address uses.
  const hostedSettings = unregisteredHostedSettingsRoute(pathname, rawSearch);
  if (hostedSettings) return hostedSettings;

  // A plugin page's address before plugin pages are known: it may yet be one,
  // so it is held rather than called missing. Before the dynamic routes, as a
  // registered plugin page is: a page named like a core one (`settings`) must
  // not draw the core screen while the registry is unknown. Private, as the page would be,
  // so the session check and the permissions request start during the hold.
  if (isPluginPageAddress(pathname) && !arePluginPagesKnown()) {
    return {
      Component: () => React.createElement(PluginPageHold),
      params: {},
      searchParams: parseSearchParams(rawSearch),
      routeType: "private",
      // Which entry the page lights is not known until its place is: none
      // meanwhile, rather than a guess that would light one and then another.
      section: NO_RAIL_SECTION,
    };
  }

  // Dynamic match
  const dynamic = matchDynamicRoute(pathname);
  if (dynamic && !isUndeclaredDocumentView(dynamic.pattern, dynamic.params)) {
    const slugAccess = getSlugRouteAccess(dynamic.pattern, dynamic.params);
    return {
      Component: dynamic.component,
      params: dynamic.params,
      pattern: dynamic.pattern,
      searchParams: parseSearchParams(rawSearch),
      routeType: dynamic.routeType,
      requiredPermission:
        slugAccess?.requiredPermission ?? dynamic.requiredPermission,
      accessSubject: slugAccess?.accessSubject,
      entityAccess: slugAccess?.entityAccess,
      requiresBuilder: dynamic.requiresBuilder,
      superAdminOnly: dynamic.superAdminOnly,
      frame: dynamic.frame,
      section: dynamic.section,
      screenName: dynamic.screenName,
    };
  }

  // A document view's address before plugin views are known, as on a direct load or a reload of
  // the page builder: the view may yet be one a plugin declares, so it is held rather than called
  // missing, as a plugin page's address is, with the same error and retry should admin-meta fail.
  // Never the editor meanwhile: drawn with no view, it would show the plain form and take the
  // document's lock. Once views are known, an address no plugin declared is not found.
  // The address names its document either way, so the menu can hold the document's row.
  if (dynamic && !arePluginPagesKnown()) {
    return {
      Component: () => React.createElement(PluginPageHold),
      params: dynamic.params,
      pattern: dynamic.pattern,
      searchParams: parseSearchParams(rawSearch),
      routeType: "private",
      section: dynamic.section,
    };
  }

  // Not found
  return {
    Component: () => React.createElement(NotFoundPage, { path: pathname }),
    params: {},
    searchParams: {},
    routeType: "private",
    // No table entry answers this address, so the tab says what the screen
    // shows instead.
    screenName: "Page Not Found",
  };
}
