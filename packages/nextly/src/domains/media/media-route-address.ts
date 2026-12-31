/**
 * The media item an address names through the media routes: the id after
 * `/api/media/` in `/api/media/<id>/raw`, `/admin/api/media/<id>`, or a
 * copy's `/api/media/<id>/copy/<width>`.
 *
 * One reading for everything that asks it: a document naming an item by its
 * route counts as using it (`usage/media-references`), and an address handed
 * to `copyOf` finds its item the same way, on this site only. A change to
 * which addresses name an item reaches both at once.
 *
 * @module domains/media/media-route-address
 */

/**
 * A media route naming an item by its id: the `api/media` path, so an
 * address that only has `/media/<id>` in it, such as an image on another
 * site, names no item.
 */
const MEDIA_ROUTE =
  /\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/i;

/**
 * The id of the media item `url` names by its route, or `undefined`. Only
 * the address's path is read: a media route that appears in its query or
 * fragment (`/search?next=/api/media/<id>/raw`) names no item, since the
 * address itself goes somewhere else.
 */
export function mediaIdOfRouteAddress(url: string): string | undefined {
  const path = url.split(/[?#]/, 1)[0] ?? "";
  return MEDIA_ROUTE.exec(path)?.[1];
}

/**
 * The id of the media item whose own file `url` is, when `url` is exactly
 * its site-relative `/raw` address (`/api/media/<id>/raw`, with or without
 * a query), or `undefined`. A copy's address, an admin address, or one on
 * another site is not an item's own file. Read through
 * {@link mediaIdOfRouteAddress}, so the two never disagree about which id
 * an address names.
 *
 * @experimental
 */
export function mediaIdOfRawAddress(url: string): string | undefined {
  const path = url.split(/[?#]/, 1)[0] ?? "";
  const id = mediaIdOfRouteAddress(path);
  return id !== undefined && path === `/api/media/${id}/raw` ? id : undefined;
}
