/**
 * Layouts: the guards refusing to delete a component a Layout, or the site as
 * its default header or footer, still names, the notice for a page published
 * naming an unpublished Layout, and the routes that choose the site's default
 * Layout, remove a Layout, and list the Layouts an author may choose.
 */
import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import type { PluginRoute } from "@nextlyhq/plugin-sdk";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { carryOverNoticeRoute } from "../default-layout/carry-over-notice-route";
import { fillNoticesRoute } from "../default-layout/fill-notice-route";
import { registerPartDefaultGuard } from "../default-layout/part-default-guard";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import { areaComponentsRoute } from "../layout-area-route";
import { layoutChoicesRoute } from "../layout-choices-route";
import { registerLayoutComponentGuard } from "../layout-component-guard";
import { registerLayoutReadinessNotice } from "../layout-readiness-hook";

import type { InitContext } from "./install-context";
import { componentStoreOf } from "./options";
import type { Definition } from "./state";

/**
 * Both ends of a Layout's component references: a component a Layout still
 * names can't be deleted or unpublished, and a Layout can't be saved naming a
 * component that is missing or being deleted (`layout-area-guard.ts`).
 */
export function installLayoutComponentGuard(ctx: InitContext): void {
  // RESOLVED slugs. A host may rename either, and a guard holding the
  // declared name would register on a collection nothing deletes from
  // and scan one that does not exist — refusing nothing, silently.
  const componentsCollection =
    ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG;
  const layoutsCollection = ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG;
  const settingsSingle =
    ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ?? PAGE_BUILDER_SETTINGS_SLUG;
  registerLayoutComponentGuard({
    ctx,
    componentsCollection,
    layoutsCollection,
    // So a refusal calls the site default that, not by its stored name.
    settingsSingle,
  });
  // The other way a component is drawn on every page that follows the site:
  // as the site's own default header or footer.
  registerPartDefaultGuard({
    ctx,
    componentsCollection,
    slugs: { layouts: layoutsCollection, settings: settingsSingle },
  });
}

/** The notice for a page published naming a Layout that is not. */
export function installLayoutReadinessNotice(ctx: InitContext): void {
  // A page published naming a Layout that is not: it is served inside the
  // site's default until its own is published, and the author is told.
  registerLayoutReadinessNotice({
    ctx,
    pages: ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG,
    layouts: ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG,
    settings:
      ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
      PAGE_BUILDER_SETTINGS_SLUG,
    components: ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG,
  });
}

/** The routes Layouts contribute, by name. */
export function routesForLayouts(def: Definition): {
  readonly layoutChoices: PluginRoute;
  readonly fillNotices: PluginRoute;
  readonly carryOverNotice: PluginRoute;
  readonly areaComponents: PluginRoute;
} {
  const { opts } = def;
  return {
    // The Layouts an author may choose for a page, with the published
    // regions the editor draws around it, read as the author from the
    // component store the editor's library reads, under the bounds the
    // published renderer draws with.
    layoutChoices: layoutChoicesRoute(
      componentStoreOf(opts),
      () => opts.limits ?? DEFAULT_LIMITS
    ),
    // The publisher of the first header or footer, told once that it now
    // fills the default: asked by the screen they published from.
    fillNotices: fillNoticesRoute(),
    // Why the header & footer conversion has not finished, told only to
    // those who may manage the site, from the plugin's own options table.
    carryOverNotice: carryOverNoticeRoute(),
    // The components marked for an area: the page's Header and Footer rows
    // list from it.
    areaComponents: areaComponentsRoute(
      componentStoreOf(opts),
      () => opts.limits ?? DEFAULT_LIMITS
    ),
  };
}
