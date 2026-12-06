/**
 * Which of a Menu's links lead to the page being read, and which lead to
 * the area of the site it sits in.
 *
 * The page being read is the entry the route draws (the render context's
 * `entry` and `entryCollection`), so no host passes anything new and a page
 * drawn with no entry marks nothing. A picked page is current when it IS
 * that entry. A typed link, and the area rule for every link, compare
 * addresses: the page's own, found through the same resolver every link
 * is, against each link's.
 *
 * @module blocks/menu-marks
 */

/** How a link is marked on the page being read. */
export type MenuMark = "current" | "area" | undefined;

/**
 * An address as the marks compare it: its path alone, with the query, the
 * `#` part and any trailing `/` left off, so `/about/`, `/about?x=1` and
 * `/about#team` are all `/about`, and its escapes read (`/caf%C3%A9` is
 * `/café`). `undefined` for an address that names no
 * path on this site (`https://…`, `//host`, `mailto:`, `#top`): the page's
 * own address is a path, so only a path can be it.
 */
export function comparableAddress(address: string): string | undefined {
  if (!address.startsWith("/") || address.startsWith("//")) return undefined;
  const path = address.split(/[?#]/, 1)[0] ?? "";
  const trimmed = path.replace(/\/+$/, "");
  return decoded(trimmed === "" ? "/" : trimmed);
}

/**
 * A path with its percent-escapes read, so `/café` as an author types it and
 * `/caf%C3%A9` as a route serves it are one address. A path whose escapes do
 * not read is compared as written.
 */
function decoded(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/**
 * How one link is marked, given where it goes and the page being read.
 *
 * - `current`: it is the page being read: the picked entry is the drawn one,
 *   or its address is the page's own.
 * - `area`: the page sits under its address (`/blog` for `/blog/hello`).
 *   The home page's `/` never marks this way, or it would mark every page.
 */
export function markOf(args: {
  /** Whether the link names the drawn entry by reference. */
  readonly picksThisPage: boolean;
  /** Where the link goes, as drawn. */
  readonly href: string | undefined;
  /** The page's own address, where it is known. */
  readonly own: string | undefined;
}): MenuMark {
  if (args.picksThisPage) return "current";
  const own = args.own === undefined ? undefined : comparableAddress(args.own);
  const link =
    args.href === undefined ? undefined : comparableAddress(args.href);
  if (own === undefined || link === undefined) return undefined;
  if (link === own) return "current";
  if (link !== "/" && own.startsWith(`${link}/`)) return "area";
  return undefined;
}

/**
 * A dropdown's top link's mark, given its own and its sub-links': its own
 * where it has one, else `area` while any sub-link is current or in the
 * area, so the highlight shows while the dropdown is closed.
 */
export function topMarkOf(
  own: MenuMark,
  children: readonly MenuMark[]
): MenuMark {
  if (own !== undefined) return own;
  return children.some(mark => mark !== undefined) ? "area" : undefined;
}
