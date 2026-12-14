/**
 * Which Layout a page is drawn inside.
 *
 * One rule for every reader, so the render, the editor's preview of the
 * regions and a test asking "what does this page get" cannot disagree:
 *
 * 1. A page that switches its header and footer off gets none, whatever
 *    Layout it also names. The switch wins, whoever wrote the page.
 * 2. Otherwise the Layout the page names, while it is published now.
 * 3. Otherwise the site's default Layout, while it is published now: a page
 *    naming nothing, or naming a Layout that is gone or not published.
 * 4. Otherwise none. A site whose default is missing or not published draws
 *    its pages with no regions, and says why, rather than drawing a Layout
 *    nobody published.
 *
 * Pure: the caller supplies what is published, so this reads no store and
 * runs wherever a document is drawn.
 *
 * @module resolve-layout
 */
import {
  REGION_AREAS,
  type LayoutRegion,
  type RegionArea,
} from "./layout-regions";

/** What a page stores about the Layout it is drawn inside. */
export interface PageLayoutChoice {
  /** The Layout the page names, by id; absent or null for the site default. */
  readonly layout?: string | null;
  /** Whether the page is drawn with no header or footer at all. */
  readonly noHeaderFooter?: boolean | null;
}

/** What the rule needs to know about the site's Layouts. */
export interface LayoutSite {
  /** The site's default Layout, by id; null where none is set. */
  readonly defaultLayout: string | null;
  /** Whether a Layout, by id, is published now. A missing one is not. */
  readonly isPublished: (id: string) => boolean;
}

/** The Layout a page is drawn inside, and why; or none, and why. */
export type LayoutResolution =
  | {
      readonly kind: "layout";
      readonly id: string;
      /** Whose choice it is: the page's own, or the site's default. */
      readonly source: "page" | "default";
      /**
       * Why a page that named a Layout got the default instead: the Layout
       * it names is not published now (or no longer exists).
       */
      readonly fellBackFrom?: string;
    }
  | {
      readonly kind: "none";
      /**
       * `switched-off`: the page asked for no header or footer.
       * `no-default`: the page falls back to a default that is not set or
       * not published now, which the site should be told about.
       */
      readonly reason: "switched-off" | "no-default";
      readonly fellBackFrom?: string;
    };

/**
 * The Layout `page` gets, by the rule above.
 *
 * @experimental Shared by the page route's Layout drawing and the plugin, and
 * may still change before Layouts are marked stable.
 */
export function resolvePageLayout(
  page: PageLayoutChoice,
  site: LayoutSite
): LayoutResolution {
  if (page.noHeaderFooter === true) {
    return { kind: "none", reason: "switched-off" };
  }
  const named = page.layout ?? null;
  if (named !== null && site.isPublished(named)) {
    return { kind: "layout", id: named, source: "page" };
  }
  const fellBack = named === null ? {} : { fellBackFrom: named };
  const fallback = site.defaultLayout;
  if (fallback !== null && site.isPublished(fallback)) {
    return { kind: "layout", id: fallback, source: "default", ...fellBack };
  }
  return { kind: "none", reason: "no-default", ...fellBack };
}

// ---------------------------------------------------------------------------
// Per part: a page's header and its footer, each chosen and resolved on its
// own.
// ---------------------------------------------------------------------------

/**
 * A part of the page drawn around its content: its header or its footer.
 *
 * @experimental As {@link resolvePagePart}.
 */
export type PagePart = RegionArea;

/**
 * The parts a page is drawn with, in the order they are drawn.
 *
 * @experimental As {@link resolvePagePart}.
 */
export const PAGE_PARTS: readonly PagePart[] = REGION_AREAS;

/**
 * What a page asks for one of its parts: the site's default, a component it
 * names, or none.
 *
 * @experimental As {@link resolvePagePart}.
 */
export type PartChoice =
  | { readonly kind: "default" }
  | {
      readonly kind: "component";
      readonly id: string;
      /**
       * The published header & footer set the component is drawn from, for a
       * part nobody chose on its own while a set is still in use. A set's
       * part is drawn as the set draws it, so it is not asked about again.
       */
      readonly set?: string;
    }
  | { readonly kind: "none" };

/**
 * The site's default for one part: a component, None (the site chose to draw
 * none), or `null` where no default is set.
 *
 * @experimental As {@link resolvePagePart}.
 */
export type PartDefault =
  | {
      readonly kind: "component";
      readonly id: string;
      /** As {@link PartChoice}: the published set the default is read from. */
      readonly set?: string;
    }
  | { readonly kind: "none" }
  | null;

/**
 * What the per-part rule needs to know about the site.
 *
 * @experimental As {@link resolvePagePart}.
 */
export interface PartsSite {
  /** The site's default for each part. */
  readonly defaults: Readonly<Record<PagePart, PartDefault>>;
  /** Whether a component, by id, is published now. A missing one is not. */
  readonly isPublished: (id: string) => boolean;
}

/**
 * The component a part is drawn from, and why; or none, and why.
 *
 * @experimental As {@link resolvePagePart}.
 */
export type PartResolution =
  | {
      readonly kind: "component";
      readonly id: string;
      /** Whose choice it is: the page's own, or the site's default. */
      readonly source: "page" | "default";
      /** The header & footer set the component is drawn from, if any. */
      readonly set?: string;
      /**
       * Why a page that named a component got the default instead: the one
       * it names is not published now (or no longer exists).
       */
      readonly fellBackFrom?: string;
    }
  | {
      readonly kind: "none";
      /**
       * `chose-none`: the page asked for none for this part.
       * `default-none`: the page follows the site, and the site's default for
       * this part is None.
       * `no-default`: the page follows a default that is not set or not
       * published now, which the site should be told about.
       */
      readonly reason: "chose-none" | "default-none" | "no-default";
      readonly fellBackFrom?: string;
    };

/**
 * The component `part` of a page is drawn from, by the one rule every reader
 * asks:
 *
 * 1. A page that chose None for the part gets none, whatever the default.
 * 2. Otherwise the component the page names, while it is published now.
 * 3. Otherwise the site's default for the part: None when the site chose
 *    none; its component while it is published now.
 *
 * A component drawn from a published header & footer set counts as
 * published, as the set draws it: the set's own state decided that.
 * 4. Otherwise none, with the reason, rather than drawing a component nobody
 *    published.
 *
 * Pure: the caller supplies what is published.
 *
 * @experimental Shared by the page route, the editor and the plugin, and may
 * still change before headers and footers are marked stable.
 */
export function resolvePagePart(
  choice: PartChoice,
  part: PagePart,
  site: PartsSite
): PartResolution {
  if (choice.kind === "none") return { kind: "none", reason: "chose-none" };
  if (choice.kind === "component" && drawable(choice, site)) {
    return {
      kind: "component",
      id: choice.id,
      source: "page",
      ...fromSet(choice),
    };
  }
  const fellBack =
    choice.kind === "component" ? { fellBackFrom: choice.id } : {};
  const fallback = site.defaults[part];
  if (fallback?.kind === "none") {
    return { kind: "none", reason: "default-none", ...fellBack };
  }
  if (fallback?.kind === "component" && drawable(fallback, site)) {
    return {
      kind: "component",
      id: fallback.id,
      source: "default",
      ...fromSet(fallback),
      ...fellBack,
    };
  }
  return { kind: "none", reason: "no-default", ...fellBack };
}

/**
 * The components whose published state {@link resolvePagePart} asks about for
 * these choices and defaults: each one a page or the site names on its own,
 * once, sorted. A part drawn from a published header & footer set is drawn as
 * the set draws it, so it is never asked about.
 *
 * Every reader asks this before reading what is published, so the page
 * route, the "shown on" counts and the binding report check the same
 * components.
 *
 * @experimental As {@link resolvePagePart}.
 */
export function partComponentIds(
  choices: Readonly<Record<PagePart, PartChoice>>,
  defaults: Readonly<Record<PagePart, PartDefault>>
): string[] {
  const ids = new Set<string>();
  for (const part of PAGE_PARTS) {
    for (const named of [choices[part], defaults[part]]) {
      if (named?.kind === "component" && named.set === undefined) {
        ids.add(named.id);
      }
    }
  }
  return [...ids].sort();
}

/** Whether a component may be drawn: from a published set, or published. */
function drawable(
  component: { readonly id: string; readonly set?: string },
  site: PartsSite
): boolean {
  return component.set !== undefined || site.isPublished(component.id);
}

/** The set a component is drawn from, spread into an answer. */
function fromSet(component: { readonly set?: string }): { set?: string } {
  return component.set === undefined ? {} : { set: component.set };
}

/**
 * Both parts of a page, each by {@link resolvePagePart}.
 *
 * @experimental As {@link resolvePagePart}.
 */
export function resolvePageParts(
  choices: Readonly<Record<PagePart, PartChoice>>,
  site: PartsSite
): Record<PagePart, PartResolution> {
  return {
    header: resolvePagePart(choices.header, "header", site),
    footer: resolvePagePart(choices.footer, "footer", site),
  };
}

/**
 * What a page stores about its parts: per part, the component it names and
 * whether it chose None. Nothing stored for a part means the site default.
 *
 * @experimental As {@link resolvePagePart}.
 */
export interface StoredPageParts {
  readonly header?: string | null;
  readonly noHeader?: boolean | null;
  readonly footer?: string | null;
  readonly noFooter?: boolean | null;
}

/**
 * What a page that still names a header & footer set draws from it, for the
 * parts it has not chosen itself: `switchedOff` when its "No header or
 * footer" switch is on, otherwise the set's regions while the set is
 * published now. A page naming no set, or a set that is not published, passes
 * `null` and follows the site default.
 *
 * @experimental As {@link resolvePagePart}.
 */
export interface SetParts {
  readonly switchedOff?: boolean;
  /** The published set the page names, by id, and the regions it fills. */
  readonly set?: PublishedSet;
}

/**
 * A header & footer set published now, and the regions it fills.
 *
 * @experimental As {@link resolvePagePart}.
 */
export interface PublishedSet {
  readonly id: string;
  readonly regions: readonly LayoutRegion[];
}

/** A stored component name, or null where none is named. */
function namedId(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * A page's choice for each part, from what it stores.
 *
 * Per part, the page's own choice wins: None, then the component it names.
 * A part it has not chosen draws what the page's header & footer set draws
 * there, while the page still names one, so a page that never chooses a part
 * on its own keeps drawing what it drew; otherwise it follows the site default.
 *
 * @experimental As {@link resolvePagePart}.
 */
export function pagePartChoices(
  stored: StoredPageParts,
  set: SetParts | null
): Record<PagePart, PartChoice> {
  const own = {
    header: { none: stored.noHeader === true, id: namedId(stored.header) },
    footer: { none: stored.noFooter === true, id: namedId(stored.footer) },
  };
  const choiceFor = (part: PagePart): PartChoice => {
    const mine = own[part];
    if (mine.none) return { kind: "none" };
    if (mine.id !== null) return { kind: "component", id: mine.id };
    if (set === null) return { kind: "default" };
    if (set.switchedOff === true) return { kind: "none" };
    if (set.set === undefined) return { kind: "default" };
    return partOfSet(set.set, part);
  };
  return { header: choiceFor("header"), footer: choiceFor("footer") };
}

/** What a published set draws for `part`: its component, or none. */
function partOfSet(
  set: PublishedSet,
  part: PagePart
): { kind: "none" } | { kind: "component"; id: string; set: string } {
  const region = set.regions.find(item => item.area === part);
  return region === undefined
    ? { kind: "none" }
    : { kind: "component", id: region.componentId, set: set.id };
}

/**
 * What the site stores about its default parts: per part, the component and
 * whether the site chose None.
 *
 * @experimental As {@link resolvePagePart}.
 */
export interface StoredSiteParts {
  readonly defaultHeader?: string | null;
  readonly noDefaultHeader?: boolean | null;
  readonly defaultFooter?: string | null;
  readonly noDefaultFooter?: boolean | null;
}

/**
 * The site's default for each part, from what it stores.
 *
 * A part the site has not chosen is read from its default header & footer
 * set, while that set is in use and published now (`defaultSet`), so a site
 * that never chooses a part on its own keeps every page drawing what it drew.
 * `null` for a part means no default is set.
 *
 * @experimental As {@link resolvePagePart}.
 */
export function sitePartDefaults(
  stored: StoredSiteParts,
  defaultSet: PublishedSet | null
): Record<PagePart, PartDefault> {
  const own = {
    header: {
      none: stored.noDefaultHeader === true,
      id: namedId(stored.defaultHeader),
    },
    footer: {
      none: stored.noDefaultFooter === true,
      id: namedId(stored.defaultFooter),
    },
  };
  const defaultFor = (part: PagePart): PartDefault => {
    const mine = own[part];
    if (mine.none) return { kind: "none" };
    if (mine.id !== null) return { kind: "component", id: mine.id };
    if (defaultSet === null) return null;
    return partOfSet(defaultSet, part);
  };
  return { header: defaultFor("header"), footer: defaultFor("footer") };
}
