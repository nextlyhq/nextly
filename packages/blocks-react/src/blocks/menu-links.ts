/**
 * A Menu's links as stored: one list of records on the block, each a page
 * (or another entry with an address of its own) picked by reference, or a
 * typed link, with an optional label, how it opens, and sub-links one level
 * deep.
 *
 * Stored in the block rather than as a child block per link: a link has
 * nothing to style of its own beyond the menu's parts, the menu stays one
 * Layers row, and the one list is drawn for every screen size. A picked
 * page is stored by reference only, so its title and its address are read
 * when the page is drawn, and a rename or a new address reaches every menu
 * without an edit.
 *
 * @module blocks/menu-links
 */
import { isPlainRecord, type PropSchema } from "@nextlyhq/blocks-engine";

import { rowsById } from "./list-batch";
import { LINK_PROPS, text, type LinkProps } from "./props";

/** One of a Menu's links, read from what is stored. */
export interface MenuLink extends LinkProps {
  /**
   * Its id: the stored one, so selecting, undoing and drawing a link names
   * the same link every time it is read; else one made from its place.
   */
  readonly id: string;
  /** Its label. Empty means "use the picked page's title". */
  readonly label: string;
  /** Its sub-links, always empty on a sub-link. */
  readonly children: readonly MenuLink[];
}

/** The fields every link has, a top link's and a sub-link's alike. */
const LINK_FIELDS = {
  label: {
    label: "Label",
    type: "text",
    hint: "Left empty, the page's title is shown.",
  },
  ...LINK_PROPS,
} as const;

/**
 * The `links` prop's declaration: top links holding sub-links, and sub-links
 * declared with no `children` of their own, so a sub-link has nowhere to
 * hold one. Reading what is stored (`menuLinksOf`) holds the same line for a
 * value written some other way.
 */
export const MENU_LINKS_PROP: PropSchema = {
  label: "Links",
  section: "Links",
  // Drawn by the editor as the Menu's rows of links, not as a plain list.
  display: "menu-links",
  type: "array",
  of: "object",
  item: {
    ...LINK_FIELDS,
    children: {
      label: "Sub-links",
      type: "array",
      of: "object",
      item: LINK_FIELDS,
    },
  },
};

/** What a link's label name starts with; its link's id follows, as stored. */
const LABEL_PROP = "links#";

/**
 * The name a link's label goes by where an author edits it on the canvas:
 * `links#` and the link's id, which is any text, kept as it is. The canvas
 * marks the label with it, and reads the link back from it to open its row
 * or edit its words in place. @experimental
 */
export function menuLabelProp(id: string): string {
  return `${LABEL_PROP}${id}`;
}

/**
 * The link a label name ({@link menuLabelProp}) is made from, or
 * `undefined` for any other value's name. @experimental
 */
export function menuLinkOfLabelProp(name: string): string | undefined {
  return name.startsWith(LABEL_PROP)
    ? name.slice(LABEL_PROP.length)
    : undefined;
}

/**
 * A stored list of links, read safely: a record that is not one is skipped,
 * every field is read as its type or left out, and a sub-link's own
 * `children` are dropped, so a menu is never more than one level deep
 * whatever was written. A link keeps its stored id where it has a usable one
 * not already taken in the menu; otherwise its id is made from its place
 * (`2`, a sub-link `2.0`), the same each time the same value is read.
 */
export function menuLinksOf(value: unknown): MenuLink[] {
  const taken = new Set<string>();
  return linksOf(value, "", true, taken);
}

function linksOf(
  value: unknown,
  parent: string,
  top: boolean,
  taken: Set<string>
): MenuLink[] {
  if (!Array.isArray(value)) return [];
  const links: MenuLink[] = [];
  value.forEach((stored: unknown, index) => {
    if (!isPlainRecord(stored)) return;
    const own = text(stored.id).trim();
    const id =
      own !== "" && !taken.has(own) ? own : madeId(parent, index, taken);
    taken.add(id);
    const target = stored.target;
    links.push({
      id,
      label: text(stored.label).trim(),
      ...optionalText("href", stored.href),
      ...optionalText("entryCollection", stored.entryCollection),
      ...optionalText("entryId", stored.entryId),
      ...(target === "_blank" || target === "_self" ? { target } : {}),
      ...optionalText("rel", stored.rel),
      children: top ? linksOf(stored.children, `${id}.`, false, taken) : [],
    });
  });
  return links;
}

/**
 * An id made from a link's place (`2`, a sub-link `2.0`), with a counted
 * suffix (`2-1`) where a stored id already holds it, so every id in a menu
 * stays its own and the same value always reads the same ids.
 */
function madeId(parent: string, index: number, taken: ReadonlySet<string>) {
  const place = `${parent}${index}`;
  let id = place;
  for (let again = 1; taken.has(id); again += 1) id = `${place}-${again}`;
  return id;
}

/** `{ [name]: value }` for usable text, else nothing. */
function optionalText<K extends string>(
  name: K,
  value: unknown
): Partial<Record<K, string>> {
  const read = text(value);
  return read === "" ? {} : ({ [name]: read } as Record<K, string>);
}

/** Every link of a menu, each top link followed by its sub-links. */
export function everyLink(links: readonly MenuLink[]): MenuLink[] {
  return links.flatMap(link => [link, ...link.children]);
}

/**
 * The entry ids picked links ask of each collection, each once, leaving out
 * a blank reference, which names no entry: how the published routes batch a
 * menu's reads and how the editor counts them, so the two group alike.
 */
export function idsByCollection(
  refs: readonly { readonly collection: string; readonly id: string }[]
): Map<string, Set<string>> {
  const byCollection = new Map<string, Set<string>>();
  for (const { collection, id } of refs) {
    if (collection.trim() === "" || id.trim() === "") continue;
    byCollection.set(
      collection,
      (byCollection.get(collection) ?? new Set<string>()).add(id)
    );
  }
  return byCollection;
}

/**
 * The rows of `items` by the id of `chunk` each answers, or `undefined`
 * where they cannot be matched with certainty: the one rule the published
 * menu read and the editor's count of it decide by. One id asked is answered by
 * the one row its read found, whatever id that row is returned with.
 */
export function matchedRows(
  items: readonly Readonly<Record<string, unknown>>[],
  total: number | undefined,
  chunk: readonly string[]
): Map<string, Readonly<Record<string, unknown>>> | undefined {
  const [only] = chunk;
  if (chunk.length === 1 && only !== undefined) {
    const [row] = items;
    return items.length === 1 && row !== undefined
      ? new Map([[only, row]])
      : new Map();
  }
  return rowsById({ items, meta: { total: total ?? items.length } }, chunk);
}
