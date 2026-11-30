/**
 * Every edit an author makes to a Menu's links, as a pure step from one
 * stored list to the next: add, move, edit, remove, duplicate, add a
 * sub-link, move a link into the dropdown above it, and "Add its sub-pages".
 *
 * Each answers the whole list to store, which the panel writes as ONE
 * `update` of the block's `links` prop, the same edit operation as any
 * other change to a block, so one undo takes back one edit, and a script or
 * an agent makes the same change by writing the list it answers. Nothing
 * here needs a new operation.
 *
 * The list is read through the block's own reader (`menuLinksOf`), the one
 * the published page draws with, so the panel and the page agree on which
 * links there are, their ids and their one level of dropdowns. What is
 * written back is that reading, each link with its id stored, so a link
 * keeps its id from one edit to the next.
 *
 * @module menu-link-edits
 */
import { menuLinksOf, type MenuLink } from "@nextlyhq/blocks-react/blocks";

/** Where a link goes and how it opens: what a pick or an edit sets. */
export interface MenuLinkFields {
  readonly label?: string;
  readonly href?: string;
  readonly entryCollection?: string;
  readonly entryId?: string;
  readonly target?: "_blank" | "_self";
  readonly rel?: string;
}

/** One stored link record, as the block's `links` prop holds it. */
export type StoredMenuLink = Readonly<Record<string, unknown>>;

/** Makes a new link's id; a test passes its own, for ids it can name. */
export type NewLinkId = () => string;

/** A short random id, unique enough among one menu's links. */
export const newLinkId: NewLinkId = () =>
  Math.random().toString(36).slice(2, 10);

/** The stored list's links, as the published page reads them. */
export function linksOf(stored: unknown): MenuLink[] {
  return menuLinksOf(stored);
}

/** One link written back: its id, and only the fields it sets. */
function recordOf(link: MenuLink, top: boolean): StoredMenuLink {
  return {
    id: link.id,
    ...(link.label === "" ? {} : { label: link.label }),
    ...(link.href === undefined ? {} : { href: link.href }),
    ...(link.entryCollection === undefined
      ? {}
      : { entryCollection: link.entryCollection }),
    ...(link.entryId === undefined ? {} : { entryId: link.entryId }),
    ...(link.target === undefined ? {} : { target: link.target }),
    ...(link.rel === undefined ? {} : { rel: link.rel }),
    ...(top && link.children.length > 0
      ? { children: link.children.map(child => recordOf(child, false)) }
      : {}),
  };
}

/** The list to store for these links. */
export function storedLinks(links: readonly MenuLink[]): StoredMenuLink[] {
  return links.map(link => recordOf(link, true));
}

/** A new link from what a pick or an edit set, with no sub-links. */
function newLink(fields: MenuLinkFields, id: string): MenuLink {
  return withFields({ id, label: "", children: [] }, fields);
}

/**
 * `link` with `fields` set: a field set to `undefined` or empty is removed,
 * and a pick of a page clears a typed address, as a typed address clears a
 * picked page, so a link goes one place.
 */
function withFields(link: MenuLink, fields: MenuLinkFields): MenuLink {
  const next: Record<string, unknown> = { ...link };
  if ("entryId" in fields && fields.entryId !== undefined) {
    delete next.href;
  }
  if ("href" in fields && fields.href !== undefined) {
    delete next.entryCollection;
    delete next.entryId;
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === "") {
      if (name === "label") next.label = "";
      else delete next[name];
    } else {
      next[name] = name === "label" ? String(value).trim() : value;
    }
  }
  return next as unknown as MenuLink;
}

/** Where a link is: its top link's index, and its own among the sub-links. */
interface Place {
  readonly top: number;
  readonly child?: number;
}

/** Where the link with this id is, or `undefined` for none. */
export function placeOf(
  links: readonly MenuLink[],
  id: string
): Place | undefined {
  for (const [top, link] of links.entries()) {
    if (link.id === id) return { top };
    const child = link.children.findIndex(each => each.id === id);
    if (child !== -1) return { top, child };
  }
  return undefined;
}

/** The link with this id, a top link or a sub-link. */
export function findLink(
  links: readonly MenuLink[],
  id: string
): MenuLink | undefined {
  const place = placeOf(links, id);
  if (place === undefined) return undefined;
  const top = links[place.top];
  return place.child === undefined ? top : top?.children[place.child];
}

/** `list` with the member at `from` moved to `to`, clamped to the list. */
function movedWithin<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [taken] = next.splice(from, 1);
  if (taken === undefined) return [...list];
  next.splice(Math.max(0, Math.min(to, next.length)), 0, taken);
  return next;
}

/** `links` with the top link at `index` replaced by `link`. */
function replacedTop(
  links: readonly MenuLink[],
  index: number,
  link: MenuLink
): MenuLink[] {
  return links.map((each, at) => (at === index ? link : each));
}

/** Add links after the last one, in the order given, each with a new id. */
export function addLinks(
  stored: unknown,
  added: readonly MenuLinkFields[],
  makeId: NewLinkId = newLinkId
): StoredMenuLink[] {
  const links = linksOf(stored);
  return storedLinks([
    ...links,
    ...added.map(fields => newLink(fields, makeId())),
  ]);
}

/** Set some of one link's fields; unknown ids change nothing. */
export function editLink(
  stored: unknown,
  id: string,
  fields: MenuLinkFields
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place === undefined || top === undefined) return storedLinks(links);
  if (place.child === undefined) {
    return storedLinks(replacedTop(links, place.top, withFields(top, fields)));
  }
  const children = top.children.map((child, at) =>
    at === place.child ? withFields(child, fields) : child
  );
  return storedLinks(replacedTop(links, place.top, { ...top, children }));
}

/**
 * Move a link to `to` among its own siblings: a top link among the top
 * links, a sub-link among its dropdown's. A move never changes a link's
 * level; "Move into dropdown above" does that.
 */
export function moveLink(
  stored: unknown,
  id: string,
  to: number
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place === undefined || top === undefined) return storedLinks(links);
  if (place.child === undefined) {
    return storedLinks(movedWithin(links, place.top, to));
  }
  return storedLinks(
    replacedTop(links, place.top, {
      ...top,
      children: movedWithin(top.children, place.child, to),
    })
  );
}

/** Remove a link; a top link goes with its sub-links. */
export function removeLink(stored: unknown, id: string): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place === undefined || top === undefined) return storedLinks(links);
  if (place.child === undefined) {
    return storedLinks(links.filter((_, at) => at !== place.top));
  }
  return storedLinks(
    replacedTop(links, place.top, {
      ...top,
      children: top.children.filter((_, at) => at !== place.child),
    })
  );
}

/** A copy of a link, its sub-links copied too, every one with a new id. */
function copied(link: MenuLink, makeId: NewLinkId): MenuLink {
  return {
    ...link,
    id: makeId(),
    children: link.children.map(child => copied(child, makeId)),
  };
}

/** Put a copy of a link right after it, at its own level. */
export function duplicateLink(
  stored: unknown,
  id: string,
  makeId: NewLinkId = newLinkId
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place === undefined || top === undefined) return storedLinks(links);
  if (place.child === undefined) {
    const next = [...links];
    next.splice(place.top + 1, 0, copied(top, makeId));
    return storedLinks(next);
  }
  const child = top.children[place.child];
  if (child === undefined) return storedLinks(links);
  const children = [...top.children];
  children.splice(place.child + 1, 0, copied(child, makeId));
  return storedLinks(replacedTop(links, place.top, { ...top, children }));
}

/** Whether a link can hold sub-links: a top link only, one level deep. */
export function canHoldSubLinks(
  links: readonly MenuLink[],
  id: string
): boolean {
  return (
    findLink(links, id) !== undefined && placeOf(links, id)?.child === undefined
  );
}

/** Add sub-links to the end of a top link's dropdown. */
export function addSubLinks(
  stored: unknown,
  parentId: string,
  added: readonly MenuLinkFields[],
  makeId: NewLinkId = newLinkId
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, parentId);
  const top = place === undefined ? undefined : links[place.top];
  if (place?.child !== undefined || top === undefined || place === undefined)
    return storedLinks(links);
  return storedLinks(
    replacedTop(links, place.top, {
      ...top,
      children: [
        ...top.children,
        ...added.map(fields => newLink(fields, makeId())),
      ],
    })
  );
}

/**
 * Whether "Move into dropdown above" can move this link: a top link with a
 * top link before it, and no sub-links of its own, which would be a second
 * level.
 */
export function canMoveIntoDropdownAbove(
  links: readonly MenuLink[],
  id: string
): boolean {
  const place = placeOf(links, id);
  if (place === undefined || place.child !== undefined || place.top === 0)
    return false;
  return (links[place.top]?.children.length ?? 1) === 0;
}

/** Move a top link to the end of the dropdown of the top link before it. */
export function moveIntoDropdownAbove(
  stored: unknown,
  id: string
): StoredMenuLink[] {
  const links = linksOf(stored);
  if (!canMoveIntoDropdownAbove(links, id)) return storedLinks(links);
  const place = placeOf(links, id);
  if (place === undefined) return storedLinks(links);
  const moving = links[place.top];
  const above = links[place.top - 1];
  if (moving === undefined || above === undefined) return storedLinks(links);
  const next = replacedTop(links, place.top - 1, {
    ...above,
    children: [...above.children, moving],
  });
  return storedLinks(next.filter((_, at) => at !== place.top));
}

/** Move a sub-link out of its dropdown, to right after its top link. */
export function moveOutOfDropdown(
  stored: unknown,
  id: string
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place?.child === undefined || top === undefined) return storedLinks(links);
  const child = top.children[place.child];
  if (child === undefined) return storedLinks(links);
  const next = replacedTop(links, place.top, {
    ...top,
    children: top.children.filter((_, at) => at !== place.child),
  });
  next.splice(place.top + 1, 0, child);
  return storedLinks(next);
}

/** A page "Add its sub-pages" can add, as the site's pages list it. */
export interface SubPageCandidate {
  readonly collection: string;
  readonly id: string;
  readonly path?: string;
}

/** An address without the "/" it may end in, so "/a/" and "/a" match. */
function bare(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * The pages under a page's address, as "Add its sub-pages" adds them: each
 * whose address starts with that address and a "/" ("/services/repairs"
 * under "/services"), in the order given, leaving out the page itself and
 * any its dropdown already holds. The home page ("/") has none: every
 * address would be under it.
 */
export function subPagesOf(
  path: string,
  pages: readonly SubPageCandidate[],
  held: ReadonlySet<string> = new Set()
): SubPageCandidate[] {
  const own = bare(path);
  if (own === "/" || own === "") return [];
  return pages.filter(
    page =>
      page.path !== undefined &&
      bare(page.path).startsWith(`${own}/`) &&
      !held.has(refKey(page.collection, page.id))
  );
}

/** One key for a picked page, by collection and id. */
export function refKey(collection: string, id: string): string {
  return `${collection}\u0000${id}`;
}

/**
 * "Add its sub-pages", once: the pages under the link's page's address
 * become ordinary sub-links of it, each a picked page with no label of its
 * own, so each follows its page's title. It copies the pages in; a page
 * added to the site afterwards does not join.
 */
export function addSubPages(
  stored: unknown,
  id: string,
  path: string,
  pages: readonly SubPageCandidate[],
  makeId: NewLinkId = newLinkId
): StoredMenuLink[] {
  const links = linksOf(stored);
  const link = findLink(links, id);
  if (link === undefined || !canHoldSubLinks(links, id)) {
    return storedLinks(links);
  }
  const held = new Set(
    link.children.flatMap(child =>
      child.entryCollection === undefined || child.entryId === undefined
        ? []
        : [refKey(child.entryCollection, child.entryId)]
    )
  );
  const under = subPagesOf(path, pages, held);
  return addSubLinks(
    stored,
    id,
    under.map(page => ({ entryCollection: page.collection, entryId: page.id })),
    makeId
  );
}
