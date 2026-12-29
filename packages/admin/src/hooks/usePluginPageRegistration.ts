import { useEffect, useRef } from "react";

import { SETTINGS_NAV } from "@admin/components/layout/sidebar/lib/settings-nav";
import { pluginSurfaceSection } from "@admin/lib/navigation/section-resolvers";
import {
  clearDocumentViews,
  registerDocumentViews,
} from "@admin/lib/plugins/document-view-registry";
import { hostedSettings } from "@admin/lib/plugins/hosted-settings";
import {
  arePluginPagesKnown,
  registerPluginPages,
  registerPluginSettingsPages,
  clearPluginPages,
  pluginPagePath,
  setPluginPagesKnown,
} from "@admin/lib/plugins/plugin-route-registry";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { PluginMetadata } from "@admin/types/branding";

/** Order-independent signature of a set of registered plugin routes. */
function routeSignature(routes: string[]): string {
  return JSON.stringify([...routes].sort());
}

/**
 * Registers one plugin's pages into the client route registry and returns
 * the signature entries describing what was registered.
 */
function registerPluginRoutes(plugin: PluginMetadata, slug: string): string[] {
  if (!plugin.pages || plugin.pages.length === 0) return [];

  const routes = plugin.pages.map(page => ({
    path: page.path,
    component: page.component,
    requiredPermission: page.requiredPermission,
    section: pluginSurfaceSection(page.section, plugin.placement, slug),
    ...(page.frame === "solo" ? { frame: page.frame } : {}),
    ...(page.forbidsFraming === true ? { forbidsFraming: true as const } : {}),
  }));
  registerPluginPages(slug, routes);

  // Key on the resolved route (the registry strips leading slashes, so
  // "/reports" and "reports" are one route) and encode the tuple as JSON,
  // since component and permission values can themselves contain the
  // delimiter — `posts:read` style permissions being the common case — which
  // a flat join would render ambiguous. The resolved section is part of it:
  // it decides the rail entry lit while the page is open, so a page that moves
  // re-resolves the open route as a new one would. So is the frame, which
  // decides whether the admin's own is drawn around it.
  return routes.map(route =>
    JSON.stringify([
      pluginPagePath(slug, route.path, route.forbidsFraming),
      route.component,
      route.requiredPermission ?? "",
      route.section ?? "",
      route.frame ?? "",
    ])
  );
}

/**
 * Registers one plugin's document views and returns the signature entries
 * describing them. They join the page signature because they are routes too:
 * a deep link to a view resolves before admin-meta has loaded, and only the
 * re-resolution that a changed signature triggers lets it render.
 */
function registerPluginDocumentViews(plugin: PluginMetadata): string[] {
  const views = plugin.documentViews ?? [];
  registerDocumentViews(views);
  return views.map(view =>
    JSON.stringify([
      "document-view",
      "slug" in view ? view.slug : `field:${view.fieldType}`,
      view.path,
      view.component,
    ])
  );
}

/**
 * Registers the pages plugins host in Settings and returns their signature
 * entries. Their trail's words are part of it: a group renamed by the plugin
 * that declares it re-resolves the open page, as a moved page does.
 */
function registerHostedSettings(
  plugins: PluginMetadata[] | undefined
): string[] {
  const hosted = hostedSettings(plugins, SETTINGS_NAV);
  registerPluginSettingsPages(
    hosted,
    // Core's AI group is left out: the pages in it but core's own are
    // plugins', so an address there still says which plugin it needs.
    SETTINGS_NAV.filter(group => group.otherPagesArePlugins !== true).map(
      group => group.id
    )
  );
  return [
    ...hosted.groups.map(group => JSON.stringify(["settings-group", group.id])),
    ...hosted.withheld.map(id => JSON.stringify(["settings-withheld", id])),
    ...hosted.disabled.map(each =>
      JSON.stringify(["settings-disabled", each.group, each.plugin])
    ),
    ...hosted.pages.map(page =>
      JSON.stringify([
        page.href,
        page.component,
        page.requiredPermission ?? "",
        page.groupLabel,
        page.label,
      ])
    ),
  ];
}

/**
 * Registers plugin-contributed admin pages into the client route registry
 * whenever the admin-meta plugin list changes.
 *
 * Their components are not loaded here: the generated component map imports
 * every module a plugin's admin names, so each is registered before a page
 * asks for it.
 */
export function usePluginPageRegistration(
  plugins: PluginMetadata[] | undefined,
  /**
   * Whether admin-meta's answer is in. Not the same as `plugins` being
   * present: an installation with no plugins answers without a list, and a
   * cleared answer (signing out) takes the list away.
   */
  answered: boolean
): void {
  // Signature of the plugin routes registered by the last run, so the effect
  // can tell an actual route change from an unrelated admin-meta change. Seeded
  // with the empty-set signature (built the same way as below, so the two
  // cannot drift) — the first run with no plugin pages is then not a change.
  const registeredRoutesRef = useRef(routeSignature([]));

  useEffect(() => {
    clearPluginPages();
    clearDocumentViews();

    const registeredRoutes: string[] = [];
    // `plugins` is undefined until admin-meta loads, and can come back without
    // pages if a plugin is disabled; both must still reach the change check
    // below so a removed route stops resolving.
    for (const plugin of plugins ?? []) {
      const slug = pluginSlug(plugin.name);
      registeredRoutes.push(...registerPluginRoutes(plugin, slug));
      registeredRoutes.push(...registerPluginDocumentViews(plugin));
    }
    registeredRoutes.push(...registerHostedSettings(plugins));

    // Plugin routes register here, in an effect that runs after admin-meta
    // loads — later than `useRouter`'s one-time initial route resolution. On a
    // deep link or hard refresh to a plugin page, that first `resolveRoute` ran
    // before the registry was populated and returned a 404, and `useRouter`
    // only re-resolves on navigation or a `locationchange`. Emit that event
    // when the registered route set changes so the router re-resolves the
    // current path: a newly registered page renders instead of 404ing, and a
    // page that went away stops resolving instead of lingering until the next
    // navigation. Admin-meta refetches periodically, so comparing the route set
    // (rather than just "did anything register") keeps unrelated branding
    // changes from forcing a redundant re-resolution.
    const signature = routeSignature(registeredRoutes);
    const previousSignature = registeredRoutesRef.current;
    registeredRoutesRef.current = signature;
    // The registry is known while admin-meta's answer is in, whatever it
    // listed: a plugin-prefixed address held while it was unknown is then
    // either a page or genuinely not found. Becoming known re-resolves even when
    // no route was added, or a held address would wait for a change that never
    // comes. A cleared answer makes it unknown again, so the next deep link is
    // held rather than called missing.
    const wasKnown = arePluginPagesKnown();
    setPluginPagesKnown(answered);
    const becameKnown = !wasKnown && answered;
    if (
      (signature !== previousSignature || becameKnown) &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(new Event("locationchange"));
    }
  }, [plugins, answered]);
}
