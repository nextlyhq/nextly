/**
 * The collections and Singles declared `internal: true`, by the slug each is
 * registered under.
 *
 * Read from the LOADED configuration rather than from the registry, because
 * the registry row of an internal entity does not always say so:
 * `defineCollection` and `defineSingle` turn `internal` into `admin.hidden`,
 * but a plugin may hand its entities over as plain config objects, which never
 * pass through either, and those are stored with no admin block at all. The
 * declaration is the one place the mark is always present.
 *
 * @module domains/content-menu/internal-content-slugs
 */
import type { NextlyServiceConfig } from "../../di/register";
import { renamedSlug } from "../../plugins/served-collection-slug";

/** The internal entities of each kind, by registered slug. */
export interface InternalContentSlugs {
  collections: string[];
  singles: string[];
}

/** The blocks of the loaded configuration that declare content types. */
type ContentDeclarations = Pick<
  NextlyServiceConfig,
  "collections" | "singles" | "plugins"
>;

/** The part of a collection or Single declaration this reads. */
interface Declared {
  slug: string;
  internal?: boolean;
}

/**
 * Every collection and Single the configuration declares internal.
 *
 * The site's own entities are read as configured. Each plugin's are read from
 * what it contributes (and from its older top-level `collections`), each slug
 * through the host's rename with `renamedSlug`, as `pluginEntitySlugs` names
 * them, so a plugin entity the host renamed is matched under the slug it is
 * stored and listed by. Disabled plugins count: their entities are still
 * registered. A slug the booted configuration already carries renamed is
 * found twice and kept once.
 */
export function internalContentSlugs(
  config: ContentDeclarations
): InternalContentSlugs {
  const collections = new Set(internalSlugs(config.collections));
  const singles = new Set(internalSlugs(config.singles));
  for (const plugin of config.plugins ?? []) {
    const renameMap = plugin.renameMap ?? {};
    const pluginCollections = [
      ...(plugin.contributes?.collections ?? []),
      ...(plugin.collections ?? []),
    ];
    for (const declared of internalSlugs(pluginCollections)) {
      collections.add(renamedSlug(renameMap, declared));
    }
    for (const declared of internalSlugs(plugin.contributes?.singles)) {
      singles.add(renamedSlug(renameMap, declared));
    }
  }
  // Sorted, so the same configuration always gives the same lists.
  return { collections: [...collections].sort(), singles: [...singles].sort() };
}

/** The slugs of the declarations marked `internal: true`, and no others. */
function internalSlugs(entities: readonly Declared[] | undefined): string[] {
  return (entities ?? [])
    .filter(entity => entity.internal === true)
    .map(entity => entity.slug);
}
