/**
 * The site's stored order: which variables each list shows first, by
 * identity. One list holds every kind (colours, type sizes, spacing, radius,
 * shadows), and each list reads only the identities it lists, so a move in
 * one list never reorders another. Display only: nothing is emitted from it.
 *
 * One rule for what an order the site can store is, which the stored site
 * style is checked by and a design token file's order is read by, so a file
 * can never carry an order the save then refuses; and one rule for how a
 * list is read in it and how a move writes it.
 *
 * @module style/colour-order
 */
import { MAX_TOKEN_NAME_LENGTH } from "./declarations";

/** The most variables an order may list: far beyond any kit. */
const MAX_COLOUR_ORDER = 1000;

/**
 * Whether `value` is an order the site can store: identities of any kind,
 * each once, none empty or longer than a code name can be, and no more than
 * {@link MAX_COLOUR_ORDER}. A variable the order does not name is listed
 * after the ones it does, so an order naming a variable since removed is
 * harmless. Named for the colours it first held; the stored field and this
 * check are unchanged, so an order a site stored before reads the same.
 */
export function isColourOrder(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_COLOUR_ORDER &&
    value.every(
      identity =>
        typeof identity === "string" &&
        identity !== "" &&
        identity.length <= MAX_TOKEN_NAME_LENGTH
    ) &&
    new Set(value).size === value.length
  );
}

/**
 * A list in the stored order: the items the order names first, in its
 * order, then the rest in the list's own order. Identities the list does not
 * hold are skipped, so one order serves every kind's list.
 */
export function inStoredOrder<T>(
  items: readonly T[],
  identityOf: (item: T) => string,
  order: readonly string[] | undefined
): T[] {
  if (order === undefined || order.length === 0) return [...items];
  const rank = new Map(order.map((identity, at) => [identity, at]));
  const unranked = order.length;
  // Sorted on the rank alone: `sort` is stable, so the items the order does
  // not name keep the list's own order after the ones it does.
  return [...items].sort(
    (a, b) =>
      (rank.get(identityOf(a)) ?? unranked) -
      (rank.get(identityOf(b)) ?? unranked)
  );
}

/** Where a move takes an item: a step up or down, or before another (last). */
export type OrderMove =
  | { readonly by: -1 | 1 }
  | { readonly before: string | undefined };

/**
 * The order after one item of a list moved, or `undefined` where nothing
 * moves (past either end, onto itself, an item the list does not hold, or
 * an order grown past what the site can store).
 *
 * `listed` is the list as it is shown now. The whole list is written in its
 * new order after every other entry, which keep their places: each list
 * reads only its own identities, so where in the order they sit beside
 * another kind's does not matter.
 */
export function orderWithMove(
  order: readonly string[] | undefined,
  listed: readonly string[],
  identity: string,
  move: OrderMove
): string[] | undefined {
  // Listed once each: two variables can share an identity, and an order
  // naming one twice is one the site refuses to store.
  listed = [...new Set(listed)];
  const from = listed.indexOf(identity);
  if (from === -1) return undefined;
  const rest = listed.filter(id => id !== identity);
  let to: number;
  if ("by" in move) {
    to = from + move.by;
    if (to < 0 || to >= listed.length) return undefined;
  } else {
    if (move.before === identity) return undefined;
    const at =
      move.before === undefined ? rest.length : rest.indexOf(move.before);
    if (at === -1) return undefined;
    to = at;
  }
  if (to === from) return undefined;
  const moved = [...rest.slice(0, to), identity, ...rest.slice(to)];
  const mine = new Set(listed);
  const next = [...(order ?? []).filter(id => !mine.has(id)), ...moved];
  // An order the site would refuse to store is no move at all: written, the
  // save would drop every list's order with it.
  return isColourOrder(next) ? next : undefined;
}
