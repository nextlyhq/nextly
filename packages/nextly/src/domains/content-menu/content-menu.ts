/**
 * The content types a reader has: every collection and Single they may read,
 * whole, less the ones the configuration declares internal.
 *
 * One answer for every admin surface that lists content types, so the
 * navigation, the Content page, the command palette and the dashboard's
 * count describe the same set. It composes the pieces the dispatcher's
 * `listCollections` and `listSingles` use rather than restating them:
 *
 * - who may read what: `readableSlugsOfKind`, the shared resolver both
 *   lists scope by (through `readableSlugAllowlist`), handed the caller
 *   `readAccessCaller` built; a registry it could not enumerate fails the read;
 * - the rows: the same registry reads the lists make, with the allowlist and
 *   the internal slugs as conditions on them, so the database leaves both out;
 * - the "removed from code" mark: `withRemovedFromCodeMarks`, as both lists
 *   apply it.
 *
 * @module domains/content-menu/content-menu
 */
import type { ReadAccessCaller } from "../../auth/entity-read-access";
import { getService } from "../../di";
import type { NextlyServiceConfig } from "../../di/register";
import { withContentMenuGroups } from "../../dispatcher/helpers/content-menu-groups";
import { withRemovedFromCodeMarks } from "../../dispatcher/helpers/removed-from-code-marks";
import { unwrapServiceResult } from "../../dispatcher/helpers/service-envelope";
import { NextlyError } from "../../errors/nextly-error";
import { AdminPlacement } from "../../plugins/admin-placement";
import { resolvedPluginPlacement } from "../../plugins/plugin-landing";
import { pluginAdminSlug } from "../../plugins/plugin-slug";
import { readableSlugsOfKind } from "../../services/lib/readable-slug-allowlist";

import {
  arrangeContentMenu,
  type ContentMenuDeclarations,
  type ContentMenuGroup,
} from "./content-menu-arrangement";
import { internalContentSlugs } from "./internal-content-slugs";

/**
 * The reader's content types, and the Content menu's headings over them
 * (`arrangeContentMenu`), each naming its items by kind and slug so a row is
 * sent once however it is arranged.
 */
export interface ContentMenu {
  collections: Record<string, unknown>[];
  singles: Record<string, unknown>[];
  groups: ContentMenuGroup[];
}

/** Collections read per registry page while reading them whole. */
const COLLECTION_PAGE_SIZE = 100;

/**
 * The most pages read before stopping: a bound on the loop, should the
 * registry keep reporting another page, far past any real installation.
 */
const MAX_COLLECTION_PAGES = 100;

/** Every collection and Single `caller` may read, none of them internal. */
export async function readContentMenu(
  caller: ReadAccessCaller
): Promise<ContentMenu> {
  const config = getService("config");
  const internal = internalContentSlugs(config);
  const [collections, singles] = await Promise.all([
    readCollections(caller, internal.collections),
    readSingles(caller, internal.singles),
  ]);
  // Arranged from the rows this reader may read, so no heading is answered
  // that holds nothing for them.
  const groups = arrangeContentMenu(
    { collections, singles },
    contentMenuDeclarations(config)
  );
  return { collections, singles, groups };
}

/** The placements that put a plugin's types in the Content menu. */
const CONTENT_PLACEMENTS: ReadonlySet<string> = new Set([
  AdminPlacement.COLLECTIONS,
  AdminPlacement.SINGLES,
]);

/**
 * What the arrangement reads of the loaded configuration: the order the site
 * declares its types in code, and each plugin's placement, resolved as the
 * admin metadata resolves it (the site's override, then the plugin's own), so
 * a plugin the rail draws standalone is one the menu leaves out.
 */
function contentMenuDeclarations(
  config: Pick<
    NextlyServiceConfig,
    "collections" | "singles" | "plugins" | "admin"
  >
): ContentMenuDeclarations {
  const overrides = config.admin?.pluginOverrides;
  return {
    collections: (config.collections ?? []).map(c => c.slug),
    singles: (config.singles ?? []).map(s => s.slug),
    plugins: (config.plugins ?? []).map(plugin => ({
      name: plugin.name,
      inContentMenu: CONTENT_PLACEMENTS.has(
        resolvedPluginPlacement(
          plugin,
          overrides?.[pluginAdminSlug(plugin.name)]
        )
      ),
    })),
  };
}

/**
 * The collections `caller` may read, every page, the internal ones left out
 * by the query. Ordered by slug, so no row moves between pages as they are
 * read.
 */
async function readCollections(
  caller: ReadAccessCaller,
  internal: string[]
): Promise<Record<string, unknown>[]> {
  const slugAllowlist = await readableSlugsReachable(caller, "collection");
  const handler = getService("collectionsHandler");
  const rows: Record<string, unknown>[] = [];
  for (let page = 1; page <= MAX_COLLECTION_PAGES; page += 1) {
    const result = await handler.listCollections({
      page,
      limit: COLLECTION_PAGE_SIZE,
      sortBy: "slug",
      sortOrder: "asc",
      slugAllowlist,
      slugDenylist: internal,
    });
    // A failed read throws the error its envelope stands for, as the list
    // endpoint's does.
    const data = unwrapServiceResult<unknown>(result);
    const items = Array.isArray(data)
      ? (data as Record<string, unknown>[])
      : [];
    rows.push(...items);
    const totalPages = result.meta?.totalPages;
    if (
      items.length < COLLECTION_PAGE_SIZE ||
      typeof totalPages !== "number" ||
      page >= totalPages
    ) {
      break;
    }
  }
  // Each row's `admin.group` answered as the one Content menu group it is
  // listed under, as the list routes answer it, so a group named only by the
  // deprecated `sidebarGroup` is arranged as one.
  return withRemovedFromCodeMarks(
    "collection",
    await withContentMenuGroups(rows)
  );
}

/**
 * The slugs of `kind` `caller` may read, from the shared resolver the lists
 * scope by. A registry that could not be enumerated fails the read rather than
 * answering an empty allowlist, which the lists take as "nothing visible": the
 * admin would then say the site has no content instead of offering to try
 * again.
 */
async function readableSlugsReachable(
  caller: ReadAccessCaller,
  kind: "collection" | "single"
): Promise<string[]> {
  const read = await readableSlugsOfKind(caller, kind);
  if (!read.reachable) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "The content types could not be read. Please try again.",
      logMessage: `content menu: the ${kind} registry could not be enumerated`,
      logContext: { kind },
    });
  }
  return read.slugs;
}

/**
 * The Singles `caller` may read, the internal ones left out by the query. The
 * registry answers every row when no limit is given, so one read is whole.
 * Each row is the registry's as stored, its fields included.
 */
async function readSingles(
  caller: ReadAccessCaller,
  internal: string[]
): Promise<Record<string, unknown>[]> {
  const slugAllowlist = await readableSlugsReachable(caller, "single");
  const result = await getService("singleRegistryService").listSingles({
    slugAllowlist,
    slugDenylist: internal,
  });
  // Copied into plain records, the shape the mark reads and adds to.
  const rows: Record<string, unknown>[] = result.data.map(single => ({
    ...single,
  }));
  // Grouped as the collections are, above.
  return withRemovedFromCodeMarks("single", await withContentMenuGroups(rows));
}
