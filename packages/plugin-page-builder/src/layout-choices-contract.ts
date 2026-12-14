/**
 * What the Layout choices route answers, shared by the route and the editor
 * that reads it.
 *
 * Its own module, free of server imports, so the admin bundle that draws the
 * Layout picker takes the shapes without the route's reads.
 *
 * @module layout-choices-contract
 */
import type {
  BlockDocument,
  LayoutRegion,
  PagePart,
  RegionArea,
  StoredSiteParts,
} from "@nextlyhq/blocks-engine";

import type { FencedLayoutState } from "./layout-removal/words";

/** Where the Layout choices are read, under this plugin's own namespace. */
export const LAYOUT_CHOICES_ROUTE_PATH = "/layouts/choices";

/**
 * The query parameter naming the Layout the page has selected, by id.
 *
 * The list is bounded, so a site with more Layouts than one answer holds can
 * have the page's own Layout past the bound. Named here, it is answered for
 * whatever the bound cut, as the site's default always is.
 */
export const LAYOUT_CHOICES_SELECTED_PARAM = "selected";

/** The query parameter naming the language region content is read in. */
export const LAYOUT_CHOICES_LOCALE_PARAM = "locale";

/**
 * The query parameter searching Layout titles. The list is bounded, so a site
 * with more Layouts than one answer holds finds the rest by title.
 */
export const LAYOUT_CHOICES_SEARCH_PARAM = "q";

/**
 * The query parameter asking for every listed set's picture: the PUBLISHED
 * definitions of each listed set's regions, not only of the two a page can be
 * drawn inside. Asked by the header & footer menu once it opens, so the
 * canvas's own read stays as small as the two sets it draws.
 */
export const LAYOUT_CHOICES_PICTURES_PARAM = "pictures";

/**
 * The query parameter asking whether each listed PUBLISHED set has changes
 * not yet published, not only the two a page can be drawn inside. Asked by
 * the builder's Pages panel, which marks every set's row; the page's menu
 * does not ask, so its read stays as small as it was.
 */
export const LAYOUT_CHOICES_DRAFTS_PARAM = "drafts";

/**
 * The query parameters naming the component the page chooses for its header
 * and for its footer, by id: answered for (title, whether published, its
 * PUBLISHED definition), so the canvas draws what the page chose.
 */
export const LAYOUT_CHOICES_PART_PARAMS: Readonly<Record<PagePart, string>> = {
  header: "header",
  footer: "footer",
};

/** The longest Layout id the route accepts, as an entry id is bounded. */
export const LAYOUT_ID_MAX = 200;

/** The longest language code the route accepts, past any real BCP 47 tag. */
export const LAYOUT_LOCALE_MAX = 35;

/** The longest search the route accepts. */
export const LAYOUT_SEARCH_MAX = 200;

/**
 * The choices route's path: about the page's selected Layout, in the language
 * being edited, optionally searching titles. An absent value is left out
 * rather than sent empty, so the path, which is the read's cache key, is the
 * same for the same question.
 */
export function layoutChoicesPath(
  selected: string | null,
  options: {
    locale?: string | null;
    search?: string;
    pictures?: boolean;
    drafts?: boolean;
    /** The components the page chooses for its parts, by id. */
    parts?: Partial<Record<PagePart, string | null>>;
  } = {}
): string {
  const query = new URLSearchParams();
  if (selected !== null && selected !== "") {
    query.set(LAYOUT_CHOICES_SELECTED_PARAM, selected);
  }
  for (const part of ["header", "footer"] as const) {
    const id = options.parts?.[part] ?? "";
    if (id !== "") query.set(LAYOUT_CHOICES_PART_PARAMS[part], id);
  }
  const locale = options.locale ?? "";
  if (locale !== "") query.set(LAYOUT_CHOICES_LOCALE_PARAM, locale);
  const search = options.search?.trim() ?? "";
  if (search !== "") query.set(LAYOUT_CHOICES_SEARCH_PARAM, search);
  if (options.pictures === true) query.set(LAYOUT_CHOICES_PICTURES_PARAM, "1");
  if (options.drafts === true) query.set(LAYOUT_CHOICES_DRAFTS_PARAM, "1");
  const text = query.toString();
  return text === ""
    ? LAYOUT_CHOICES_ROUTE_PATH
    : `${LAYOUT_CHOICES_ROUTE_PATH}?${text}`;
}

/**
 * Where the admin asks which collection holds the plugin's pages.
 *
 * Asked rather than known: a host may rename the collection, renames resolve
 * on the server at boot, and the admin's static contribution is built before
 * they do. The Layout picker draws only on that collection's forms.
 */
export const PAGE_COLLECTION_ROUTE_PATH = "/layouts/page-collection";

/** The page collection route's answer. */
export interface PageCollectionResponse {
  /** The pages collection's RESOLVED slug. */
  readonly pagesCollection: string;
  /**
   * The Layouts collection's RESOLVED slug, so a surface drawn on every entry
   * form (Remove Layout) can tell a Layout's form, renamed or not.
   */
  readonly layoutsCollection: string;
  /**
   * The templates collection's RESOLVED slug, so the builder can tell a
   * template's document, renamed or not, and offer its own designs.
   */
  readonly templatesCollection: string;
}

/**
 * One Layout an author may choose for a page.
 *
 * The list holds the Layouts sorted by title up to a bound, then the selected
 * Layout and the default when the bound cut either, so the two a page can be
 * drawn inside are always answered for.
 */
export interface LayoutChoice {
  readonly id: string;
  /** The Layout's title, or its id where it has none. */
  readonly title: string;
  /** Whether the Layout is published now. */
  readonly published: boolean;
  /**
   * Whether a published Layout holds edits a visitor does not see yet. False
   * for one never published: everything about it is unpublished.
   *
   * Asked only of the two Layouts a page can be drawn inside, its selected
   * one and the site's default, and true only for a caller who may see that
   * Layout's working draft (update or publish it), as the service decides:
   * false for every other row.
   */
  readonly draftChangesNotLive: boolean;
  /**
   * The regions the PUBLISHED Layout fills, which is what a visitor gets.
   * Empty for a Layout that is not published, which no page is drawn inside.
   */
  readonly regions: readonly LayoutRegion[];
  /**
   * The areas the set fills, header first: its published areas, or, for a set
   * never published, its own. None for a set that holds no header and no
   * footer, which would mean the same as "No header or footer", so the menu
   * offers it only to a page that already names it; one or both, as the
   * menu's note says ("Header only", "Footer only", "Header and footer").
   */
  readonly areasFilled: readonly RegionArea[];
  /**
   * Where the Layout stands with Remove Layout, when it is behind its fence:
   * being removed now, or unpublished by it and not published since. A page
   * write naming it is refused, so the picker offers it no longer. Absent for
   * every other Layout.
   */
  readonly removal?: FencedLayoutState;
}

/** What the editor needs to know about one region's component. */
export interface RegionComponentFacts {
  /** Whether the component holds edits a visitor does not see yet. */
  readonly draftChangesNotLive: boolean;
  /**
   * The area this component is the site's untouched starter for: the starter
   * header or footer a fresh site was seeded with, its published content
   * still as seeded. Absent for every other component, and for a starter
   * someone has published a change to.
   */
  readonly untouchedStarter?: "header" | "footer";
}

/** What the editor is told of a component a page or the site names for a part. */
export interface PartComponentFacts {
  /** Its title, or its id where it has none. */
  readonly title: string;
  /** Whether it is published now, which the per-part rule asks. */
  readonly published: boolean;
}

/** The route's answer: the canonical list envelope. */
export interface LayoutChoicesResponse {
  readonly items: readonly LayoutChoice[];
  readonly meta: {
    /**
     * The site's default Layout, by id: null when none is set, and null when
     * the caller's own reads do not return it.
     */
    readonly defaultLayout: string | null;
    /**
     * Whether a default is set that the caller's reads do not return: hidden
     * from them, or gone. Which one, and its id, they are not told.
     */
    readonly defaultUnreadable: boolean;
    /**
     * The Layouts collection's RESOLVED slug, so "Edit Layout" opens the
     * collection the site actually has, renamed or not.
     */
    readonly layoutsCollection: string;
    /**
     * Whether the caller may update Layouts, which offers "Edit Layout". Only
     * that: who is told of a draft is the service's decision, per row.
     */
    readonly canUpdateLayouts: boolean;
    /**
     * Whether the caller may create sets, which offers a set's "Duplicate"
     * in the builder's Pages panel. Optional: an answer from before it was
     * sent offers no copy.
     */
    readonly canCreateLayouts?: boolean;
    /**
     * Whether the caller may update ANY set, a rule over set rows included,
     * which offers a set's "Rename" in the builder's Pages panel: the write
     * itself judges the row. Optional, as `canCreateLayouts` is.
     */
    readonly canUpdateAnyLayout?: boolean;
    /**
     * Whether the caller may delete ANY set, a rule over set rows included,
     * which offers a set's "Delete…" in the builder's Pages panel: the
     * removal's own checks and its final write judge the set. Optional.
     */
    readonly canDeleteAnyLayout?: boolean;
    /**
     * Whether more Layouts match than the list holds: the picker then offers
     * a search, since the rest are reachable by title.
     */
    readonly more: boolean;
    /**
     * The ids of the rows the list itself returned: for a search, the ones
     * whose title the database matched to the query. Rows added whatever the
     * query (the page's selected Layout and the default) are not here, so a
     * search shows exactly what matched.
     */
    readonly matched: readonly string[];
    /**
     * Facts about the region components of the selected Layout and the
     * default, by id, telling of a draft only to a caller who may see the
     * component's working draft (update or publish it). A region has draft
     * changes when any component it draws does, nested ones included.
     */
    readonly regionComponents: Readonly<Record<string, RegionComponentFacts>>;
    /**
     * The PUBLISHED definitions the regions of the selected Layout and the
     * default reach, nested components included, by id: what the canvas draws
     * them from, read as the caller. Only those two can be drawn, so only
     * theirs are sent, which bounds the answer whatever the list holds; asked
     * for pictures, every listed published set's too, under the renderer's
     * own bounds.
     */
    readonly regionDefinitions: Readonly<Record<string, BlockDocument>>;
    /**
     * The site's own default for each part, as the settings store it: the
     * component and whether the site chose None. A component the caller's
     * own reads do not return is left out (`unreadable`), as the default set
     * is. Optional: an answer from before parts were chosen says nothing, and
     * every part then follows the sets.
     */
    readonly siteParts?: StoredSiteParts;
    /** Per part, whether the site's default component is one the caller can't read. */
    readonly sitePartsUnreadable?: Readonly<Partial<Record<PagePart, true>>>;
    /**
     * The components the page (as asked) and the site name for a part, and
     * those the page's own set and the default set draw, by id, as the
     * caller reads them. Their PUBLISHED definitions are in
     * `regionDefinitions`.
     */
    readonly partComponents?: Readonly<Record<string, PartComponentFacts>>;
  };
}
