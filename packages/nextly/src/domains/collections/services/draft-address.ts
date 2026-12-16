/**
 * When a draft has no address yet, and when it takes one.
 *
 * In a collection with Draft/Published, a draft saved with no title (and no
 * name) and no address of its own is stored with NO address (`slug` NULL),
 * rather than a generated one that names nothing. The first save that gives
 * it a title (or a name) makes its address from that, by the usual rule; so
 * does the save that publishes it, since publishing needs a title.
 *
 * "No address yet" is the stored NULL itself, never the shape of a value: an
 * address a person typed, however it looks, is a stored string and is kept,
 * and so is every address an entry has had while live, since an entry is
 * never published without one.
 *
 * @module domains/collections/services/draft-address
 */

/**
 * The first of an entry's title and name that holds text: what its address is
 * made from. An empty title (a draft saved without one) does not hide a name.
 */
export function namingText(data: {
  title?: unknown;
  name?: unknown;
}): string | undefined {
  const value = [data.title, data.name].find(
    candidate => typeof candidate === "string" && candidate.trim() !== ""
  );
  return typeof value === "string" ? value : undefined;
}

/**
 * Whether a create with no address of its own is stored with none: its
 * collection waits for an untitled draft's address (`waits`: see the mutation
 * service's `waitsForAddress`), the create keeps the entry a draft, and it has
 * no title or name to make one from. A create that publishes is given an
 * address whatever its title, since nothing goes live without one.
 */
export function createWaitsForAddress(
  data: { title?: unknown; name?: unknown; status?: unknown },
  waits: boolean
): boolean {
  return waits && data.status !== "published" && namingText(data) === undefined;
}

/**
 * On a save of a stored entry, what to make its address from, or `undefined`
 * where it keeps the address it has (or still has nothing to make one from).
 *
 * Only an entry stored with no address (`slug` NULL on its own row) takes
 * one, and only where the save names none itself: a stored address, typed or
 * made, is never re-derived. The title and name are the save's where it sends
 * them, otherwise the stored ones. A save that publishes takes one even with
 * neither (where the title is optional), made by the usual fallback, since
 * nothing goes live without an address.
 */
export function addressSourceOnSave(args: {
  /** Whether the collection has Draft/Published. */
  keepsStatus: boolean;
  stored: Record<string, unknown>;
  sent: Record<string, unknown>;
  /** Whether the save publishes the entry. */
  publishing?: boolean;
}): { title?: unknown; name?: unknown } | undefined {
  const { stored, sent } = args;
  if (!args.keepsStatus) return undefined;
  // The address is on the entry's own row, and there is none. A slug kept
  // per language lives elsewhere, and is left to its own path.
  if (!Object.prototype.hasOwnProperty.call(stored, "slug")) return undefined;
  if (stored.slug !== null) return undefined;
  // An address the save names itself is the one it stores.
  if (typeof sent.slug === "string" && sent.slug.trim() !== "") {
    return undefined;
  }
  const source = {
    title: sent.title === undefined ? stored.title : sent.title,
    name: sent.name === undefined ? stored.name : sent.name,
  };
  return namingText(source) === undefined && args.publishing !== true
    ? undefined
    : source;
}
