/**
 * The content types a reader has: every collection and Single they may read,
 * whole, less the ones the configuration declares internal.
 *
 * One answer for every admin surface that lists content types, so the
 * navigation, the Content page, the command palette and the dashboard's
 * count describe the same set. It composes the pieces the dispatcher's
 * `listCollections` and `listSingles` use rather than restating them:
 *
 * - who may read what: `readableSlugAllowlist`, the shared resolver both
 *   lists scope by, handed the caller `readAccessCaller` built;
 * - the rows: the same registry reads the lists make, with the allowlist and
 *   the internal slugs as conditions on them, so the database leaves both out;
 * - the "removed from code" mark: `withRemovedFromCodeMarks`, as both lists
 *   apply it.
 *
 * @module domains/content-menu/content-menu
 */
import type { ReadAccessCaller } from "../../auth/entity-read-access";
import { getService } from "../../di";
import { withRemovedFromCodeMarks } from "../../dispatcher/helpers/removed-from-code-marks";
import { unwrapServiceResult } from "../../dispatcher/helpers/service-envelope";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";

import { internalContentSlugs } from "./internal-content-slugs";

/**
 * The reader's content types. An object rather than two arrays, so what the
 * admin arranges them by can be answered beside them.
 */
export interface ContentMenu {
  collections: Record<string, unknown>[];
  singles: Record<string, unknown>[];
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
  const internal = internalContentSlugs(getService("config"));
  const [collections, singles] = await Promise.all([
    readCollections(caller, internal.collections),
    readSingles(caller, internal.singles),
  ]);
  return { collections, singles };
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
  const slugAllowlist = await readableSlugAllowlist(caller, "collection");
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
  return withRemovedFromCodeMarks("collection", rows);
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
  const slugAllowlist = await readableSlugAllowlist(caller, "single");
  const result = await getService("singleRegistryService").listSingles({
    slugAllowlist,
    slugDenylist: internal,
  });
  // Copied into plain records, the shape the mark reads and adds to.
  const rows: Record<string, unknown>[] = result.data.map(single => ({
    ...single,
  }));
  return withRemovedFromCodeMarks("single", rows);
}
