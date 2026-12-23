/**
 * The site's pages for a Menu's panel and its first question, through the
 * pages search: one answer of at most the search's limit per read, in the
 * order the Pages panel shows them, each with whether visitors can read it,
 * and the pages a menu picked by reference, so where each stands is one
 * read for a whole menu.
 *
 * It decides nothing about access: the route reads as the signed-in author
 * and answers only what they may open, so a page it leaves out reads as
 * gone, whatever the reason.
 *
 * @module admin/editor/canvas/site-pages-client
 */
import { readPickedPages, type PickedPages } from "@nextlyhq/builder/shell";
import { readPluginRoute } from "@nextlyhq/plugin-sdk/admin";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
// The CONTRACT, not the route: the route reaches the Direct API through
// `nextly/runtime`, which is server-only.
import {
  PAGES_SEARCH_LIMIT_MAX,
  pagesSearchPath,
  type PageItem,
  type PagesSearchResponse,
} from "../../../pages-search-contract";

/** Said when the route answered with something that is not a list of pages. */
const UNEXPLAINED = "Pages could not be listed. Try again.";

/** What one read asks, as the builder's `findSitePages` asks it. */
export interface SitePagesRead {
  readonly search?: string;
  readonly refs?: readonly {
    readonly collection: string;
    readonly id: string;
  }[];
  readonly after?: string;
  readonly signal?: AbortSignal;
}

/** One of the site's pages, as the builder reads it. */
export interface SitePageRead {
  readonly id: string;
  readonly collection: string;
  readonly title: string;
  readonly path?: string;
  /** Its collection's plural name, the heading the link control lists it under. */
  readonly group?: string;
  readonly published: boolean;
}

/** One answer: the pages, and where the next one starts while there are more. */
export interface SitePagesAnswerRead {
  readonly pages: readonly SitePageRead[];
  readonly next?: string;
}

/**
 * Whether visitors can read a page: published, or in a collection with no
 * Draft/Published lifecycle, which sends no status.
 */
function published(item: PageItem): boolean {
  return item.status !== "draft";
}

/**
 * The heading a page is listed under, as the link control heads it: its
 * collection's plural name, else its name.
 */
function groupOf(fields: Partial<PageItem>): { group?: string } {
  const group = [fields.collectionPluralLabel, fields.collectionLabel].find(
    (label): label is string => typeof label === "string" && label !== ""
  );
  return group === undefined ? {} : { group };
}

/** One item as a page, or `undefined` where it lacks what the contract promises. */
function pageOf(item: unknown): SitePageRead | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const fields = item as Partial<PageItem>;
  if (
    typeof fields.id !== "string" ||
    typeof fields.collection !== "string" ||
    typeof fields.title !== "string"
  ) {
    return undefined;
  }
  return {
    id: fields.id,
    collection: fields.collection,
    // A page with no title of its own reads as having none, as a menu's
    // published link reads it, not by the list's label for people.
    title: fields.untitled === true ? "" : fields.title,
    ...(typeof fields.path === "string" && fields.path !== ""
      ? { path: fields.path }
      : {}),
    ...groupOf(fields),
    published: published(fields as PageItem),
  };
}

/**
 * Read one answer of the site's pages. Resolves with the pages the route
 * returned and REJECTS when it refused or failed, so a page is never read
 * as gone for an answer that did not come.
 */
export async function findSitePages(
  query: SitePagesRead,
  locale?: string
): Promise<SitePagesAnswerRead> {
  const body = await readPluginRoute<PagesSearchResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: pagesSearchPath({
      ...(query.search === undefined ? {} : { q: query.search.trim() }),
      ...(query.refs === undefined ? {} : { refs: query.refs }),
      ...(query.after === undefined ? {} : { before: query.after }),
      limit: PAGES_SEARCH_LIMIT_MAX,
      // Each collection's pages together, the plugin's own Pages first, as
      // the Pages panel lists them.
      order: "collection",
      ...(locale === undefined ? {} : { locale }),
    }),
    ...(query.signal === undefined ? {} : { signal: query.signal }),
  });
  const items =
    typeof body === "object" && body !== null
      ? (body as Partial<PagesSearchResponse>).items
      : undefined;
  if (!Array.isArray(items)) throw new Error(UNEXPLAINED);
  const next = (body as Partial<PagesSearchResponse>).meta?.nextBefore;
  return {
    pages: items.flatMap((item: unknown) => {
      const page = pageOf(item);
      return page === undefined ? [] : [page];
    }),
    ...(typeof next === "string" && next !== "" ? { next } : {}),
  };
}

/**
 * {@link findSitePages} bound to the language being edited, so every page
 * is named as the author reads it. One binding, so the language cannot be
 * forgotten at a call site.
 */
export function findSitePagesIn(
  locale: string | undefined
): (query: SitePagesRead) => Promise<SitePagesAnswerRead> {
  return query => findSitePages(query, locale);
}

/** One picked page's key, by collection and id, as `readPickedPages` keys it. */
function keyOf(ref: { readonly collection: string; readonly id: string }) {
  return `${ref.collection}\u0000${ref.id}`;
}

/** Where the canvas points a published page whose address it doesn't know. */
const UNKNOWN_ADDRESS = "#";

/** What the canvas draws a picked page's link with, or `null` for none. */
type CanvasEntryLink = {
  readonly path: string;
  readonly title?: string;
} | null;

/**
 * A canvas's `resolveEntryLinks`: a Menu's picked pages read as visitors
 * read them, through one {@link findSitePages} read by reference per 20
 * pages, as the person editing. A page that is gone or not published draws
 * no link, as on the live page. A published page whose address the editor
 * doesn't know (another page collection's, which the site's own address
 * rule serves) is drawn by its title at "#": the canvas follows no link, and
 * the live page links it where the site serves it.
 *
 * Kept per canvas, keyed by the set of pages asked: a menu drawn again with
 * the same pages (typing elsewhere, each keystroke) reads nothing again. A
 * page renamed while the editor is open shows its new title once the set of
 * pages changes or the editor is opened again. A failed read is forgotten,
 * so the next draw asks again.
 *
 * @experimental Settles with the Menu block's panel.
 */
export function canvasEntryLinksIn(
  locale: string | undefined
): (
  refs: readonly { readonly collection: string; readonly id: string }[]
) => Promise<readonly CanvasEntryLink[]> {
  const find = findSitePagesIn(locale);
  const reads = new Map<string, Promise<PickedPages>>();
  return async refs => {
    const set = [...new Set(refs.map(keyOf))].sort().join("\u0001");
    let read = reads.get(set);
    if (read === undefined) {
      read = readPickedPages(find, refs);
      reads.set(set, read);
      read.catch(() => reads.delete(set));
    }
    const pages = await read;
    return refs.map(ref => {
      const page = pages.get(keyOf(ref));
      if (page === null || page === undefined || !page.published) return null;
      return {
        path: page.path ?? UNKNOWN_ADDRESS,
        ...(page.title === "" ? {} : { title: page.title }),
      };
    });
  };
}
