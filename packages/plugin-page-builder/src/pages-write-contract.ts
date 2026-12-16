/**
 * What the Pages panel's writes take and answer, named where both ends can
 * read them: create a page, duplicate one, rename one, delete one.
 *
 * A page is an entry of a collection the pages search lists (see
 * `pages-search-contract`), and every answer names it the way a search result
 * does, so the panel can put a written page in its list without reading again.
 *
 * FREE OF SERVER IMPORTS, for the reason `pages-search-contract.ts` gives: the
 * routes reach the Direct API through `nextly/runtime`, which is server-only.
 * Its imports are another contract module's types, the engine's document
 * type, and core's slug rule through the SDK's routing entry, which
 * re-exports core's client-safe `nextly/slugify` leaf, so
 * the dialog and the route make an address by one implementation.
 *
 * @module pages-write-contract
 */
import {
  countCharacters,
  isInvisibleText,
  LIMIT_WARNING_RATIO,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import {
  SLUG_SEGMENT_MAX_BYTES,
  slugify,
  slugWithin,
} from "@nextlyhq/plugin-sdk/routing";

import type { PageItem, PageReference } from "./pages-search-contract";

/** Where a page is created, under this plugin's namespace. */
export const PAGES_ROUTE_PATH = "/pages";

/** One page, renamed with PATCH and deleted with DELETE. */
export const PAGE_ROUTE_PATH = "/pages/:collection/:id";

/** Where a page is duplicated. */
export const PAGE_DUPLICATE_ROUTE_PATH = "/pages/:collection/:id/duplicate";

/**
 * The longest title a page may be given, in characters as people see them
 * (an emoji, or an Urdu letter with its marks, is one). Refused rather than
 * cut above it, because a cut title is not the one typed.
 */
export const PAGE_TITLE_MAX = 200;

/**
 * Where a title field starts showing how many characters are left: at 80%
 * of the limit, the share every text limit in the builder warns from.
 */
export const PAGE_TITLE_COUNT_FROM: number = Math.ceil(
  PAGE_TITLE_MAX * LIMIT_WARNING_RATIO
);

/**
 * The most UTF-16 units of a title read before it is counted: a bound on the
 * work of counting, far past any title of 200 characters (an emoji family,
 * eleven units, times 200 is 2,200). Longer is refused as too long.
 */
export const PAGE_TITLE_READ_MAX = 4_000;

/** What a page title is refused with, on the Title field. */
export const PAGE_TITLE_WORDS = {
  needed: "Give the page a title.",
  // The limit written out, as a literal: a published constant's type.
  tooLong: "Title must be 200 characters or less.",
  /** Where the site's database column holds fewer characters than the title has. */
  tooLongToStore: "This title is too long to save. Shorten it.",
} as const;

/**
 * Why `title` can't be a page's title, or undefined where it can. Any text
 * is a title, markup-looking or symbols alone, and is kept as typed and
 * shown as text; only a blank one (empty, or holding only characters that
 * draw nothing) and one over {@link PAGE_TITLE_MAX} characters are refused.
 * One rule for New page, Rename, Page settings and the API.
 */
export function pageTitleProblem(title: string): string | undefined {
  if (isInvisibleText(title)) return PAGE_TITLE_WORDS.needed;
  if (title.length > PAGE_TITLE_READ_MAX) return PAGE_TITLE_WORDS.tooLong;
  // Counted as it reads: spaces around a title are no part of it, which is
  // how New page and Rename store it.
  return countCharacters(title.trim()) > PAGE_TITLE_MAX
    ? PAGE_TITLE_WORDS.tooLong
    : undefined;
}

/**
 * The most code points a title column holds wherever one is bounded: a
 * code-first text column is `varchar(255)` on MySQL. A title the server
 * makes (a copy's) is kept within it, so it is stored on every database.
 */
export const PAGE_TITLE_STORED_MAX = 255;

/**
 * What creates a page: the collection it goes in and its title, and what the
 * New page dialog adds. A caller sending only the collection and the title
 * gets a page made from the title alone.
 */
export interface CreatePageRequest {
  readonly collection: string;
  readonly title: string;
  /**
   * @experimental The address the author typed. Stored as typed, after
   * {@link pageSlugOfTyped}; refused, never moved on, when another page
   * holds it. Absent, the address is made from the title and the first free
   * one is used.
   */
  readonly slug?: string;
  /**
   * @experimental The page's header & footer set by id, or null for the
   * site default. Sent with {@link noHeaderFooter} as the Header & footer
   * menu writes them.
   */
  readonly layout?: string | null;
  /** @experimental True for a page drawn with no header or footer. */
  readonly noHeaderFooter?: boolean;
  /**
   * @experimental The starter page the new page starts from, by the id the
   * New page read offered it under. Absent, the page starts blank.
   */
  readonly starter?: string;
  /**
   * @experimental Values for the collection's other top-level fields, by
   * name: the required fields a create was refused for, filled in.
   */
  readonly fields?: Readonly<Record<string, unknown>>;
}

/**
 * @experimental A created page, and whether its author may also change it:
 * one who may not is sent to the page's form, not the builder.
 */
export type CreatedPageItem = PageItem & { readonly mayUpdate: boolean };

/** @experimental Where the New page dialog reads what a new page would get. */
export const NEW_PAGE_ROUTE_PATH = "/pages/new";

/** @experimental The New page read's query parameters. */
export const NEW_PAGE_PARAMS = {
  collection: "collection",
  title: "title",
  slug: "slug",
} as const;

/**
 * @experimental A starter page the dialog offers beside Blank, and the empty
 * page's "or start from a page" row lists: its name, its short description,
 * and its blocks as a page, which its preview is drawn from in the site's own
 * colours and fonts. A page made from it gets a copy of those blocks with new
 * ids, made by the server.
 */
export interface NewPageStarter {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly document: BlockDocument;
  /**
   * Set when this site can't hold the starter: a block, variable or shared
   * style it uses that the site doesn't have, or more depth, blocks or bytes
   * than the site's page limits allow. Listed rather than left out, so an
   * author sees it and why, and a page made from it is refused with the same
   * words. Absent for a starter the site can use.
   */
  readonly unavailable?: { readonly reason: string };
}

/** @experimental A collection a new page can be made in. */
export interface NewPageCollection {
  readonly slug: string;
  /** Its singular name, as the dialog's title and Type say it. */
  readonly label: string;
}

/**
 * @experimental Where a new page would be served, and the address it would
 * be stored under.
 */
export interface NewPageAddress {
  /** The site's address (`https://example.com/`), or null while it is unset. */
  readonly site: string | null;
  /**
   * The path either side of the page's own part (`/` and nothing for a page
   * served at `/<address>`); both empty where the collection's pages have no
   * known path, so the address is shown alone.
   */
  readonly before: string;
  readonly after: string;
  /** The address the page would be stored under, or "" for no title yet. */
  readonly slug: string;
  /**
   * The address made from the title, where another page holds it and the
   * page would take {@link slug} instead.
   */
  readonly wanted?: string;
  /**
   * Where a typed address is held by a page the author may read: its title.
   * The create is refused. An address held by a page they can't read is
   * refused only at create.
   */
  readonly takenBy?: string;
}

/**
 * @experimental What a new page in a collection would get: what the dialog
 * shows before anything is created. Never a promise that an address is
 * free: a page made meanwhile, or one the author can't read, can still hold
 * it, and the create says so.
 */
export interface NewPageFacts {
  readonly collection: NewPageCollection;
  /** Every collection the author may make a page in, for "Type". */
  readonly collections: readonly NewPageCollection[];
  /** Whether a new page is a draft (the collection has the lifecycle). */
  readonly drafts: boolean;
  /** Whether a page here has a header & footer choice. */
  readonly headerFooter: boolean;
  /** Whether the author may change a page once made, so open it in the builder. */
  readonly mayUpdate: boolean;
  /** The starter pages offered beside Blank; empty while there are none. */
  readonly starters: readonly NewPageStarter[];
  /** Null where the collection's pages have no address of their own. */
  readonly address: NewPageAddress | null;
}

/** @experimental The New page read's path for a collection, a title and a typed address. */
export function newPagePath(ask: {
  readonly collection: string;
  readonly title?: string;
  readonly slug?: string;
}): string {
  const query = new URLSearchParams({
    [NEW_PAGE_PARAMS.collection]: ask.collection,
  });
  if (ask.title !== undefined && ask.title !== "") {
    query.set(NEW_PAGE_PARAMS.title, ask.title);
  }
  if (ask.slug !== undefined) query.set(NEW_PAGE_PARAMS.slug, ask.slug);
  return `${NEW_PAGE_ROUTE_PATH}?${query.toString()}`;
}

/** The most characters, as people see them, in an address made from a title, before any `-2` suffix. */
const PAGE_SLUG_BASE_MAX = 80;

/** The longest address a page may be stored at (`db.slugPaths`). */
export const PAGE_SLUG_MAX = 255;

/** Room kept in a title-made address for the suffix that frees it (`-20`). */
const PAGE_SLUG_SUFFIX_ROOM = 4;

/** The address a title that holds no letter or digit is given. */
const UNTITLED_PAGE_SLUG = "page";

/**
 * The address a title makes: core's `slugify`, the rule its auto-slug hook
 * and the server make addresses by, keeping the title's own letters in any
 * script (`ہمارے بارے میں` is `ہمارے-بارے-میں`), cut at a whole character to
 * 80 characters so a `-2` still fits the column, or a neutral word for a
 * title with no letter or digit. The dialog shows it while the title is
 * typed; the route writes it, deciding whether it is free.
 */
export function pageSlugOfTitle(
  title: string,
  /** The letters the collection's addresses keep (`db.slugLetters`). */
  letters: "any" | "latin" = "any"
): string {
  const base = slugWithin(slugify(title, { letters }), {
    graphemes: PAGE_SLUG_BASE_MAX,
    bytes: SLUG_SEGMENT_MAX_BYTES - PAGE_SLUG_SUFFIX_ROOM,
    length: PAGE_SLUG_MAX - PAGE_SLUG_SUFFIX_ROOM,
  });
  return base === "" ? UNTITLED_PAGE_SLUG : base;
}

/**
 * A typed address as the route sends it: each `/`-separated part by core's
 * `slugify`, empty parts dropped, so `Docs / Install` is `docs/install`, a
 * page beneath another, bounded by the address column at a whole character.
 * "" where nothing usable was typed. The route then stores it by its
 * collection's own rule, which may drop the `/`.
 */
export function pageSlugOfTyped(typed: string): string {
  // Each part bounded only by the address column, never by a title's cut.
  const column = {
    graphemes: PAGE_SLUG_MAX,
    bytes: Number.POSITIVE_INFINITY,
    length: PAGE_SLUG_MAX,
  };
  const path = typed
    .split("/")
    .map(part => slugify(part, { limits: column }))
    .filter(part => part !== "")
    .join("/");
  return slugWithin(path, column).replace(/[-/]+$/, "");
}

/**
 * What renames a page: its new title, and nothing else, with the version of
 * the page the author renamed (the `rev` the search gave it), so a save of
 * the page since refuses the rename rather than being lost under it.
 */
export interface RenamePageRequest {
  readonly title: string;
  readonly rev?: string;
}

/**
 * A page write's answer: the canonical mutation envelope. Create, duplicate
 * and rename answer the page as the search lists it; delete answers only which
 * page it was, since there is nothing left to describe.
 */
export interface PageMutationResponse<TItem extends PageItem | PageReference> {
  readonly message: string;
  readonly item: TItem;
}

/** `path` with one page's collection and id written in. */
function pageAddress(path: string, page: PageReference): string {
  return path
    .replace(":collection", encodeURIComponent(page.collection))
    .replace(":id", encodeURIComponent(page.id));
}

/** The path that renames or deletes `page`. */
export function pagePath(page: PageReference): string {
  return pageAddress(PAGE_ROUTE_PATH, page);
}

/** The path that duplicates `page`. */
export function pageDuplicatePath(page: PageReference): string {
  return pageAddress(PAGE_DUPLICATE_ROUTE_PATH, page);
}

/**
 * Whether the address made from `title` is the neutral fallback rather than
 * words of the title: the rule ({@link pageSlugOfTitle}) gave the fallback,
 * and core's slug rule left nothing it could be made from. Read from the
 * rule's own answer, never guessed from the title's letters, so it follows
 * whatever the rule keeps. A title spelled "Page" makes `page` of its own
 * words and is not a fallback.
 */
export function pageTitleFallsBack(title: string): boolean {
  return (
    pageSlugOfTitle(title) === UNTITLED_PAGE_SLUG &&
    slugify(title) !== UNTITLED_PAGE_SLUG
  );
}
