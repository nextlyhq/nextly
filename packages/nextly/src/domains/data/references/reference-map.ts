/**
 * The references stored content holds, and the map that says what each one
 * becomes when an import gives an entry a new id or a media file a new
 * address.
 *
 * @module domains/data/references/reference-map
 */

import { mediaIdOfRouteAddress } from "../../media/media-route-address";

/** The collection media items are stored in, and an upload's default. */
export const MEDIA_COLLECTION = "media";

/** A reference to an entry or a media item by its id. */
export interface LinkReference {
  kind: "link";
  /**
   * The field's name, after the names of the groups, repeaters and field
   * groups it sits in, joined by dots: `hero.image`, not `hero.0.image`.
   */
  fieldPath: string;
  /**
   * The collection the id is in: the one a polymorphic value names, else the
   * one the field points at (an upload with none points at media). `null`
   * when neither says, as for a field that may point at several collections
   * holding a value that does not name one.
   */
  collection: string | null;
  id: string;
  /**
   * Found as an id-shaped string in a block document that keeps no list of
   * the media it uses: most likely a media item's, but nothing declares it
   * one, so it is rewritten when the map has it and never reported missing.
   */
  inferred?: true;
}

/** A reference to a media file by its address. */
export interface AddressReference {
  kind: "address";
  fieldPath: string;
  url: string;
  /** The media item the address names by its route (`/api/media/<id>/…`). */
  mediaId?: string;
}

export type ContentReference = LinkReference | AddressReference;

/** What each reference becomes. A reference the map does not name is kept. */
export interface ReferenceMap {
  /** The new id, by collection and then by the id stored now. */
  readonly ids?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * The new address, by the address stored now. An address with a query or
   * a fragment the map does not name itself moves as the address before
   * them does, and keeps them (`/uploads/menu.pdf#page=2`).
   */
  readonly addresses?: ReadonlyMap<string, string>;
  /**
   * The new site, by the site an address names by its full form now, each as
   * an origin (`https://example.com`). An address on such a site that the
   * map does not name exactly is read as the path it names there, moved as
   * that path is (by its exact address, or its media route's id), and
   * answered on the new site; a path moved to a full address is answered by
   * that address. So every address on a site the map moves, a query or a
   * version included, leaves it.
   */
  readonly origins?: ReadonlyMap<string, string>;
}

/** The id that replaces `id` in `collection`, or `undefined` to keep it. */
export function mappedId(
  map: ReferenceMap,
  collection: string | null,
  id: string
): string | undefined {
  if (collection === null) return undefined;
  const next = map.ids?.get(collection)?.get(id);
  return next !== undefined && next !== id ? next : undefined;
}

/**
 * The path `url` names on the site `origin` (`/uploads/a.png?v=2`, `/` for
 * the site itself), or `undefined` when it is on no such site. Matched on
 * the origin's own spelling followed by the end of it, so
 * `https://example.com.evil` is not on `https://example.com`.
 */
function pathOnSite(origin: string, url: string): string | undefined {
  if (!url.startsWith(origin)) return undefined;
  const rest = url.slice(origin.length);
  if (rest === "") return "/";
  if (!/^[/?#]/.test(rest)) return undefined;
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/**
 * The site `url` is on, when the map moves that site, with the path it names
 * there (`pathOnSite`); `undefined` for any other address.
 */
function onMovedOrigin(
  map: ReferenceMap,
  url: string
): { readonly to: string; readonly path: string } | undefined {
  for (const [from, to] of map.origins ?? []) {
    const path = pathOnSite(from, url);
    if (path !== undefined) return { to, path };
  }
  return undefined;
}

/** Whether an address is a path on its own site rather than a full address. */
function isSitePath(address: string): boolean {
  return address.startsWith("/") && !address.startsWith("//");
}

/**
 * The address that replaces `url`, an address on a site the map moves: the
 * path it names there moved as a path on the site is, its route's id
 * included, since on a moved site the route names that site's own item, and
 * answered on the new site, or by the full address the path moved to.
 */
function mappedOnOrigin(
  map: ReferenceMap,
  url: string,
  moved: { readonly to: string; readonly path: string }
): string | undefined {
  const next = mappedAddress(
    map,
    moved.path,
    mediaIdOfRouteAddress(moved.path)
  );
  // The path itself, when nothing moves it, stays a path on the new site,
  // however it is spelled (`//uploads/a.png` included); only an address the
  // map moved it to may be full in its own right.
  const answered =
    next === undefined || isSitePath(next)
      ? `${moved.to}${next ?? moved.path}`
      : next;
  return answered === url ? undefined : answered;
}

/**
 * The address the map names for `url`: the one it gives `url` itself, else
 * the one it gives the address before `url`'s fragment, else before its
 * query and fragment, with what follows kept (`/uploads/menu.pdf#page=2`
 * moves as `/uploads/menu.pdf` does, `/a.svg?download=1#icon` as
 * `/a.svg?download=1`); `undefined` when it names none of them.
 */
function namedAddress(map: ReferenceMap, url: string): string | undefined {
  const exact = map.addresses?.get(url);
  if (exact !== undefined) return exact;
  // A stored address may carry a query of its own (`?download=1`), so the
  // address before a fragment is asked first, then the one before both.
  for (const at of [url.indexOf("#"), url.search(/[?#]/)]) {
    if (at <= 0) continue;
    const base = map.addresses?.get(url.slice(0, at));
    if (base !== undefined) return withSuffix(base, url.slice(at));
  }
  return undefined;
}

/**
 * `base` with the query and fragment `suffix` carried: a query joined to one
 * `base` already has (`?download=1&v=2`, never `?download=1?v=2`), and the
 * fragment last, the carried one in place of any `base` had.
 */
function withSuffix(base: string, suffix: string): string {
  const split = (address: string): [string, string] => {
    const at = address.indexOf("#");
    return at === -1
      ? [address, ""]
      : [address.slice(0, at), address.slice(at)];
  };
  const [own, ownFragment] = split(base);
  const [query, fragment] = split(suffix);
  const params = query.startsWith("?") ? query.slice(1) : "";
  const joined =
    params === "" ? own : `${own}${own.includes("?") ? "&" : "?"}${params}`;
  return `${joined}${fragment === "" ? ownFragment : fragment}`;
}

/**
 * The address that replaces `url`, or `undefined` to keep it: the one the
 * map gives it, else, for an address on a site the map moves, the path it
 * names moved and answered on the new site, else, for an address naming a
 * media item by its route, the same route naming the item's new id.
 */
function mappedAddress(
  map: ReferenceMap,
  url: string,
  mediaId?: string
): string | undefined {
  // An address the map names is moved where it says, and one it maps to
  // itself is kept, whatever the media item's own id does.
  const direct = namedAddress(map, url);
  if (direct !== undefined) return direct === url ? undefined : direct;
  const moved = onMovedOrigin(map, url);
  if (moved !== undefined) return mappedOnOrigin(map, url, moved);
  if (mediaId === undefined) return undefined;
  const nextId = mappedId(map, MEDIA_COLLECTION, mediaId);
  if (nextId === undefined) return undefined;
  // Only the path names the item (`mediaIdOfRouteAddress`), so only the path
  // changes; a query or fragment is kept as it is.
  const path = url.split(/[?#]/, 1)[0] ?? "";
  const route = new RegExp(`(/api/media/)${mediaId}(?=[/?#]|$)`, "i");
  return path.replace(route, `$1${nextId}`) + url.slice(path.length);
}

/** Whether `map` moves `url` by its exact address. */
export function movesAddress(map: ReferenceMap, url: string): boolean {
  const next = map.addresses?.get(url);
  return next !== undefined && next !== url;
}

/**
 * Whether `map` moves `url` as a file's address: by the address it names
 * (`namedAddress`), or, on a site the map moves, as a path naming a media
 * item by its route or a file the map names by its path. Any other address on a moved site names a
 * page, so a link holding it is left as written.
 */
export function movesFileAddress(map: ReferenceMap, url: string): boolean {
  if (movesNamedAddress(map, url)) return true;
  const moved = onMovedOrigin(map, url);
  if (moved === undefined) return false;
  return (
    mediaIdOfRouteAddress(moved.path) !== undefined ||
    movesNamedAddress(map, moved.path)
  );
}

/** Whether the map moves the address it names for `url` (`namedAddress`). */
function movesNamedAddress(map: ReferenceMap, url: string): boolean {
  const next = namedAddress(map, url);
  return next !== undefined && next !== url;
}

/**
 * Each address a rewrite by `map` can store from one the map names, by name
 * or by a site it moves: each address it names; each site it moves, each
 * path it names read on such a site, and each address it names on a new
 * site read on the old one.
 */
function* storableAddresses(
  map: ReferenceMap,
  named: readonly string[]
): Generator<string> {
  yield* named;
  for (const [from, to] of map.origins ?? []) {
    yield from;
    for (const url of named) {
      if (isSitePath(url)) yield `${from}${url}`;
      const path = pathOnSite(to, url);
      if (path !== undefined) yield `${from}${path}`;
    }
  }
}

/**
 * The queries and fragments of the addresses the map names, by the address
 * before each `?`, `&` or `#` in them, each as it would follow that address
 * (`/b.svg?v=2` gives `/b.svg` the suffix `?v=2`): what a stored address
 * would carry to become one of them.
 */
function suffixesByAddress(named: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const url of named) {
    for (const mark of url.matchAll(/[?&#]/g)) {
      const before = url.slice(0, mark.index);
      const suffix = `${mark[0] === "#" ? "#" : "?"}${url.slice(mark.index + 1)}`;
      out.set(before, [...(out.get(before) ?? []), suffix]);
    }
  }
  return out;
}

/**
 * A value a rewrite by `map` stores that a second rewrite would move again,
 * or `undefined` when none is: a second run would then store something
 * else. `answer` is the rewrite's own question, what it stores for an
 * address or `undefined` to keep it, asked of each address it can store
 * (`storableAddresses`) and of each of those carrying a query or fragment
 * that turns the value stored into an address the map names.
 */
export function addressMovedOnward(
  map: ReferenceMap,
  answer: (url: string) => string | undefined
): string | undefined {
  const named = [...(map.addresses?.keys() ?? [])];
  const suffixes = suffixesByAddress(named);
  const onward = (url: string): string | undefined => {
    const stored = answer(url);
    return stored !== undefined && answer(stored) !== undefined
      ? stored
      : undefined;
  };
  for (const url of storableAddresses(map, named)) {
    const stored = answer(url);
    if (stored === undefined) continue;
    if (answer(stored) !== undefined) return stored;
    const own = stored.split("#", 1)[0] ?? stored;
    for (const suffix of suffixes.get(own) ?? []) {
      const again = onward(`${url}${suffix}`);
      if (again !== undefined) return again;
    }
  }
  return undefined;
}

/**
 * Whether the map names the file `url` stands for, kept as it is included:
 * by the address itself or the one before its query or fragment
 * (`namedAddress`), or, on a site the map moves, by the path it names there
 * or the media item its route names. An address the map only answers on the
 * new site names no file the import brings.
 */
function namesAddress(map: ReferenceMap, url: string): boolean {
  if (namedAddress(map, url) !== undefined) return true;
  const moved = onMovedOrigin(map, url);
  if (moved === undefined) return false;
  if (namedAddress(map, moved.path) !== undefined) return true;
  const routed = mediaIdOfRouteAddress(moved.path);
  return (
    routed !== undefined && map.ids?.get(MEDIA_COLLECTION)?.has(routed) === true
  );
}

/**
 * The id that replaces `id` when nothing says which collection it is in:
 * the one every collection the map moves it in agrees on, or `undefined` to
 * keep it when none does, or when two disagree.
 */
export function mappedIdInAnyCollection(
  map: ReferenceMap,
  id: string
): string | undefined {
  let found: string | undefined;
  for (const collection of map.ids?.keys() ?? []) {
    const next = mappedId(map, collection, id);
    if (next === undefined) continue;
    if (found !== undefined && found !== next) return undefined;
    found = next;
  }
  return found;
}

/**
 * Whether `map` names `reference` at all, kept as it is included: the
 * import brings what it names, whether it moves it or keeps it. An address
 * is named by the rules the rewrite moves it by (`namesAddress`).
 */
export function mapNames(
  map: ReferenceMap,
  reference: ContentReference
): boolean {
  if (reference.kind === "link") {
    return (
      reference.collection !== null &&
      map.ids?.get(reference.collection)?.has(reference.id) === true
    );
  }
  if (namesAddress(map, reference.url)) return true;
  return (
    reference.mediaId !== undefined &&
    map.ids?.get(MEDIA_COLLECTION)?.has(reference.mediaId) === true
  );
}

/** What `reference` becomes under `map`, or `undefined` to keep it. */
export function mappedReference(
  map: ReferenceMap,
  reference: ContentReference
): string | undefined {
  return reference.kind === "link"
    ? mappedId(map, reference.collection, reference.id)
    : mappedAddress(map, reference.url, reference.mediaId);
}
