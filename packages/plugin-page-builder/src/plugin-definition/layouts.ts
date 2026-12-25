/**
 * Headers and footers: the guard refusing to delete a component the site
 * names as its default header or footer, and the routes the editor reads the
 * page's and the site's parts from, the first fill's notice among them.
 */
import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import type { PluginRoute } from "@nextlyhq/plugin-sdk";

import { COMPONENTS_SLUG } from "../collections/components";
import { fillNoticesRoute } from "../default-layout/fill-notice-route";
import { registerPartDefaultGuard } from "../default-layout/part-default-guard";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import { areaComponentsRoute } from "../layout-area-route";
import { layoutChoicesRoute } from "../layout-choices-route";

import type { InitContext } from "./install-context";
import { componentStoreOf } from "./options";
import type { Definition } from "./state";

/**
 * A component the site names as its default header or footer can't be
 * deleted or unpublished: every page that follows the site draws it.
 */
export function installLayoutComponentGuard(ctx: InitContext): void {
  // RESOLVED slugs. A host may rename either, and a guard holding the
  // declared name would register on a collection nothing deletes from,
  // refusing nothing, silently.
  registerPartDefaultGuard({
    ctx,
    componentsCollection:
      ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG,
    slugs: {
      settings:
        ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
        PAGE_BUILDER_SETTINGS_SLUG,
    },
  });
}

/** The routes headers and footers contribute, by name. */
export function routesForLayouts(def: Definition): {
  readonly layoutChoices: PluginRoute;
  readonly fillNotices: PluginRoute;
  readonly areaComponents: PluginRoute;
} {
  const { opts } = def;
  return {
    // The page's and the site's header and footer, with the published
    // definitions the editor draws around the page, read as the author from
    // the component store the editor's library reads, under the bounds the
    // published renderer draws with.
    layoutChoices: layoutChoicesRoute(
      componentStoreOf(opts),
      () => opts.limits ?? DEFAULT_LIMITS
    ),
    // The publisher of the first header or footer, told once that it now
    // fills the default: asked by the screen they published from.
    fillNotices: fillNoticesRoute(),
    // The components marked for an area: the page's Header and Footer rows
    // list from it.
    areaComponents: areaComponentsRoute(
      componentStoreOf(opts),
      () => opts.limits ?? DEFAULT_LIMITS
    ),
  };
}
