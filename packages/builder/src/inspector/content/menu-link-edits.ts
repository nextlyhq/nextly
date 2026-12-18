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
import { isLinkableUrl } from "@nextlyhq/blocks-engine";
import { menuLinksOf, type MenuLink } from "@nextlyhq/blocks-react";

import { moved } from "./form-fields-control";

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
const newLinkId: NewLinkId = () => Math.random().toString(36).slice(2, 10);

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
function storedLinks(links: readonly MenuLink[]): StoredMenuLink[] {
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
  for (const name of clearedBy(fields)) delete next[name];
  for (const [name, value] of Object.entries(fields))
    setField(next, name, value);
  return next as unknown as MenuLink;
}

/**
 * The fields a change clears beside its own: a picked page clears a typed
 * address, and a typed address clears a picked page.
 */
function clearedBy(fields: MenuLinkFields): string[] {
  if (fields.entryId !== undefined) return ["href"];
  if (fields.href !== undefined) return ["entryCollection", "entryId"];
  return [];
}

/**
 * One field set on a link being written: empty removes it, and a label is
 * trimmed, an empty one left as no label at all.
 */
function setField(
  link: Record<string, unknown>,
  name: string,
  value: unknown
): void {
  if (name === "label") {
    link.label = typeof value === "string" ? value.trim() : "";
  } else if (value === undefined || value === "") {
    delete link[name];
  } else {
    link[name] = value;
  }
}

/** Where a link is: its top link's index, and its own among the sub-links. */
interface Place {
  readonly top: number;
  readonly child?: number;
}

/** Where the link with this id is, or `undefined` for none. */
function placeOf(links: readonly MenuLink[], id: string): Place | undefined {
  for (const [top, link] of links.entries()) {
    if (link.id === id) return { top };
    const child = link.children.findIndex(each => each.id === id);
    if (child !== -1) return { top, child };
  }
  return undefined;
}

/** The link with this id, a top link or a sub-link. */
function findLink(
  links: readonly MenuLink[],
  id: string
): MenuLink | undefined {
  const place = placeOf(links, id);
  if (place === undefined) return undefined;
  const top = links[place.top];
  return place.child === undefined ? top : top?.children[place.child];
}

/** `links` with the top link at `index` replaced by `link`. */
function replacedTop(
  links: readonly MenuLink[],
  index: number,
  link: MenuLink
): MenuLink[] {
  return links.map((each, at) => (at === index ? link : each));
}

/**
 * The stored list with `change` made to the list that holds the link with
 * this id, at its place there: the top links, or its dropdown's sub-links.
 * One way for every edit to reach a link at either level; an unknown id
 * changes nothing.
 */
function atLink(
  stored: unknown,
  id: string,
  change: (siblings: readonly MenuLink[], at: number) => MenuLink[]
): StoredMenuLink[] {
  const links = linksOf(stored);
  const place = placeOf(links, id);
  const top = place === undefined ? undefined : links[place.top];
  if (place === undefined || top === undefined) return storedLinks(links);
  if (place.child === undefined) return storedLinks(change(links, place.top));
  return storedLinks(
    replacedTop(links, place.top, {
      ...top,
      children: change(top.children, place.child),
    })
  );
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
  return atLink(stored, id, (siblings, at) =>
    siblings.map((each, index) =>
      index === at ? withFields(each, fields) : each
    )
  );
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
  // The Form's Fields' own move, clamped to the list.
  return atLink(stored, id, (siblings, at) => moved(siblings, at, to));
}

/** Remove a link; a top link goes with its sub-links. */
export function removeLink(stored: unknown, id: string): StoredMenuLink[] {
  return atLink(stored, id, (siblings, at) =>
    siblings.filter((_, index) => index !== at)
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
  return atLink(stored, id, (siblings, at) => {
    const link = siblings[at];
    if (link === undefined) return [...siblings];
    const next = [...siblings];
    next.splice(at + 1, 0, copied(link, makeId));
    return next;
  });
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
  if (place?.child === undefined || top === undefined)
    return storedLinks(links);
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
 * Whether a link has no words to be drawn with, so the page leaves it out
 * of the menu: no label of its own, and no picked page's title to stand in,
 * as the Menu block draws it. `picked` is the picked page as read: `null`
 * for one that is gone, `undefined` while unread. A picked page not read yet
 * may have a title, so nothing is said of it. The one answer the Links row
 * and the page check both give, so the two never disagree.
 */
/**
 * Whether a link has nowhere to go, so the page leaves it out of the menu
 * whatever its label: no picked page and no address the Menu block follows
 * (none, or one it refuses, such as `javascript:`). A top link whose
 * dropdown is drawn opens it by its label without one, so it is never said
 * to; one whose every sub-link is left out is left out with them.
 * `opensDropdown` is whether the link is a top link with at least one
 * sub-link drawn ({@link drawnOnPage}).
 * The one answer the Links row and the page check both give.
 */
export function goesNowhere(link: MenuLink, opensDropdown: boolean): boolean {
  // A top link with a sub-link drawn opens it by its label, address or not.
  if (opensDropdown) return false;
  // A picked page goes to its address; one that is gone is said apart.
  if (link.entryId !== undefined) return false;
  return !isLinkableUrl(link.href);
}

/**
 * Whether a link is drawn on the published page, as the Menu block decides:
 * it needs somewhere to go and words to show. A picked page visitors can
 * read goes to its address and lends its title to an empty label; one that
 * is gone or not published goes nowhere, so only a typed address (one the
 * block follows) and a typed label stand in. `picked` is the picked page as
 * read: `null` gone, `undefined` unread, which counts as drawn. The one rule
 * the Links row and the page checks judge a sub-link's dropdown and a
 * menu's name by.
 */
export function drawnOnPage(
  link: MenuLink,
  picked:
    | { readonly title: string; readonly published: boolean }
    | null
    | undefined
): boolean {
  const typed = isLinkableUrl(link.href) && link.label !== "";
  if (link.entryCollection === undefined || link.entryId === undefined) {
    return typed;
  }
  if (picked === undefined) return true;
  if (picked === null || !picked.published) return typed;
  return link.label !== "" || picked.title.trim() !== "";
}

export function drawsNoWords(
  link: MenuLink,
  picked: { readonly title: string } | null | undefined
): boolean {
  if (link.label !== "") return false;
  if (link.entryId !== undefined && picked === undefined) return false;
  return (picked?.title.trim() ?? "") === "";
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
