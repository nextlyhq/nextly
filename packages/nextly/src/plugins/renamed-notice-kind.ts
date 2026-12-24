/**
 * A plugin's notice kind kept addressed to the collection its audience names
 * through every `.rename()` a host gives the plugin.
 *
 * A plugin's kind names its audience by a collection's slug (`update` on
 * `pages`, say). Core takes that audience as written and checks it against
 * the plugin's collections as renamed, so a kind still naming the declared
 * slug after `.rename({ pages: "site-pages" })` would stop the site from
 * starting. The kind has to be rebuilt for the served slug, by the plugin,
 * since only the plugin knows how its kind is made. This is the one place
 * that rebuilding is wired into `.rename()`: the served slug is read by
 * core's own {@link renamedSlug}, the lookup every other renamed
 * contribution uses, so a plugin's notice and its menu, views and filters
 * agree on the name.
 *
 * @module plugins/renamed-notice-kind
 */
import type { AnyPluginNoticeKind } from "../domains/notices/notice-kinds";

import type { PluginDefinition } from "./plugin-context";
import { renamedSlug } from "./plugin-slug";

/**
 * `plugin`, whose `.rename()` also replaces its notice kind with the one
 * `kindFor` builds for the slug `declaredSlug` is served under, matched by
 * the kind's key. Every later `.rename()` does the same, since each returns
 * a definition wrapped again. A plugin with no `.rename()` is returned as is,
 * and a kind with another key is left alone.
 *
 * @param plugin - the plugin, as `definePlugin` returned it.
 * @param declaredSlug - the slug the plugin declares the audience's
 *   collection under.
 * @param kindFor - the plugin's kind for a served slug: the declared one
 *   when nothing renames it. It should answer the same kind for the same
 *   slug, as the kind a plugin records with is compared by identity.
 */
export function withRenamedNoticeKind<P extends PluginDefinition>(
  plugin: P,
  declaredSlug: string,
  kindFor: (servedSlug: string) => AnyPluginNoticeKind
): P {
  const rename = plugin.rename;
  if (rename === undefined) return plugin;
  return {
    ...plugin,
    rename: map => {
      const renamed = rename(map);
      const kind = kindFor(renamedSlug(renamed, declaredSlug));
      const notices = (renamed.contributes?.notices ?? []).map(each =>
        each.key === kind.key ? kind : each
      );
      return withRenamedNoticeKind(
        { ...renamed, contributes: { ...renamed.contributes, notices } },
        declaredSlug,
        kindFor
      );
    },
  };
}
