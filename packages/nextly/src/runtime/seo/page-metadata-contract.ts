/**
 * The page-metadata contract: what a plugin that works out a page's SEO is
 * asked, and what it answers.
 *
 * A leaf on purpose. It holds the two names a provider declares and the shapes
 * it exchanges, and imports nothing, so plugin boot validation and the route
 * helpers read one spelling of each name without either reaching the other's
 * graph. Nothing here knows Next.js: the answer is plain data, and only the
 * route helpers turn it into Next.js `Metadata`, so a provider such as
 * `@nextlyhq/plugin-seo` stays free of `next`.
 *
 * A plugin provides it by declaring the capability and contributing the
 * service under its name:
 *
 * ```ts
 * definePlugin({
 *   provides: ["page-metadata"],
 *   contributes: { services: { pageMetadata: () => resolver } },
 * });
 * ```
 *
 * One plugin at most provides it: boot refuses a capability provided twice.
 *
 * @experimental The contract settles as the SEO plugin exercises it.
 * @module runtime/seo/page-metadata-contract
 */

/** The capability a page-metadata provider declares in `provides`. */
export const PAGE_METADATA_CAPABILITY = "page-metadata";

/** The `contributes.services` key the provider's resolver is registered under. */
export const PAGE_METADATA_SERVICE = "pageMetadata";

/**
 * @experimental An image for a page's social card. `url` is absolute, or
 * root-relative and resolved against the app's `metadataBase`.
 */
export interface PageMetadataImage {
  url: string;
  width?: number;
  height?: number;
  alt?: string;
}

/**
 * @experimental The values one level of the order of who wins can supply:
 * what a route's code set, or what the page's own content offers.
 */
export interface PageMetadataValues {
  title?: string;
  description?: string;
  /** The social card's title, where it differs from the page title. */
  socialTitle?: string;
  /** The social card's description, where it differs from the page's. */
  socialDescription?: string;
  image?: PageMetadataImage;
  /**
   * The route's own metadata hides the page from search (`noindex`). Set
   * for the route's code level only. A provider may hide a page its route
   * lists, never list one its route hides: core serves the page hidden
   * whatever the answer says, so a provider that also reports it hidden
   * keeps every output built from the answer in step with the page.
   */
  hidden?: boolean;
}

/** @experimental The document a route resolved the page to. */
export type PageMetadataSource =
  | {
      readonly kind: "entry";
      /** The collection the entry was resolved from. */
      readonly collection: string;
      /** The entry, as the route read it for this request. */
      readonly entry: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "single";
      /** The Single's slug. */
      readonly slug: string;
      /** The Single's document, as the route read it for this request. */
      readonly document: Readonly<Record<string, unknown>>;
    };

/** @experimental One entry a page lists, such as a post on a blog's index. */
export interface PageListItem {
  /** The entry's name, as the list shows it. */
  name: string;
  /** Its own page: absolute, or from the site's root. */
  url: string;
}

/** @experimental One question a page answers, with its answer, as shown. */
export interface PageQuestion {
  question: string;
  /** The answer as plain text, as a reader sees it on the page. */
  answer: string;
}

/**
 * @experimental What a route knows about its page that the page's document
 * does not hold, for its structured data: what kind of page it is, its own
 * name, the entries it lists and the questions it answers. Every part is
 * what the page shows; a provider describes nothing a reader cannot see.
 */
export interface PageStructuredDataHints {
  /**
   * The kind of page, as the provider names its types (for the SEO plugin,
   * `"aboutPage"`, `"contactPage"`, `"collectionPage"`, ...): used where
   * neither the page nor its content type chose one. A kind the provider
   * does not offer is ignored.
   */
  type?: string;
  /** The page's own name, as its heading shows it, without the site's name. */
  name?: string;
  /** The entries the page lists, in the order shown. */
  items?: readonly PageListItem[];
  /** The questions the page answers, in the order shown. */
  questions?: readonly PageQuestion[];
  /**
   * Whether the page's questions are a section of it, such as an FAQ block
   * under a pricing table, rather than its whole subject: a provider then
   * describes them as a part of the page, whatever kind of page it is. The
   * questions are the ones above, or the ones the page's own fields hold.
   */
  faqSection?: boolean;
}

/**
 * @experimental Entries of one collection that one field of a page links to,
 * by id, and that a provider needs to describe the page.
 */
export interface PageRelatedRequest {
  /**
   * The page's field holding the links; a dotted path reaches into a group or
   * a single field group (`credits.author`), never into a list. Its entries
   * are read only where a visitor may read it.
   */
  field: string;
  collection: string;
  ids: readonly string[];
}

/** Entries of one collection, by id. */
type EntriesById = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/**
 * @experimental The entries a provider asked for, by the page's field, then
 * collection and id, as a visitor reads them. A field no visitor may read is
 * absent. So is an entry no visitor may read, and one that does not exist: the
 * two are not told apart.
 */
export type PageRelatedEntries = Readonly<
  Record<string, Readonly<Record<string, EntriesById>>>
>;

/** @experimental What a resolver is asked about one page. */
export interface PageMetadataInput {
  /**
   * The address the route served this page at, from `/`, as requested. Absent
   * where the route cannot know it: a Single route is mounted by the app, and
   * is told where only when the app says so.
   */
  readonly path?: string;
  /** The language the route read the page in, verbatim; absent when unset. */
  readonly locale?: string;
  readonly source: PageMetadataSource;
  /**
   * What the route's code supplied: a title, a description, social values,
   * and whether it hides the page. A route never supplies the canonical
   * address: core keeps the route's own only where the answer names none.
   */
  readonly code: PageMetadataValues;
  /** What the page's own content offers, such as a Page Builder page's blocks. */
  readonly derived: PageMetadataValues;
  /**
   * What the route says about the page for its structured data, where it
   * says anything. Given only when the page's structured data is asked for,
   * never with its head, which it cannot change.
   */
  readonly structuredDataHints?: PageStructuredDataHints;
  /**
   * The entries the resolver's `related` asked for about this page. A field
   * visitors may not read is absent, and so is an entry they may not read; a
   * collection nothing could be read of is absent from its field. Absent as a
   * whole where the resolver has no `related`, or it or the answer made with
   * these failed.
   */
  readonly related?: PageRelatedEntries;
}

/**
 * @experimental How large a picture from the page search engines may show:
 * Google's `max-image-preview` values.
 */
export type PageImagePreview = "none" | "standard" | "large";

/**
 * @experimental Whether search engines may list the page and follow its
 * links, and how they may show it. Each optional value is one of Google's
 * robots directives
 * (https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag),
 * served only where the answer states it.
 */
export interface PageRobots {
  index: boolean;
  follow: boolean;
  /** `max-image-preview`: the largest picture shown from the page. */
  maxImagePreview?: PageImagePreview;
  /** `max-snippet`: the most characters of text shown, `-1` for no limit. */
  maxSnippet?: number;
  /** `nosnippet`: no text from the page shown under its link. */
  nosnippet?: boolean;
  /** `noimageindex`: the page's pictures left out of image search. */
  noimageindex?: boolean;
  /** `unavailable_after`: the date and time, as ISO 8601, the page leaves results. */
  unavailableAfter?: string;
  /** `noarchive`: no stored copy kept. */
  noarchive?: boolean;
  /** `nocache`: the same request, as some search engines spell it. */
  nocache?: boolean;
}

/**
 * @experimental An article's details as its card states them: Open Graph's
 * `article:published_time`, `article:modified_time`, `article:author` and
 * one `article:tag` per tag.
 */
export interface PageArticle {
  /** When it was published, as ISO 8601: a bare date for a day alone. */
  publishedTime?: string;
  /** When its content last changed, as ISO 8601. */
  modifiedTime?: string;
  /** Its authors, each by a profile's address or else by name. */
  authors?: string[];
  /** Its tags, one `article:tag` each. */
  tags?: string[];
}

/** @experimental A feed the page's head links: its address and its name. */
export interface PageFeedLink {
  url: string;
  title: string;
}

/** @experimental The page's answer: the values its head is built from. */
export interface PageMetadataAnswer {
  title?: string;
  description?: string;
  /** Absolute, or root-relative and resolved against `metadataBase`. */
  canonical?: string;
  robots?: PageRobots;
  social?: {
    title?: string;
    description?: string;
    image?: PageMetadataImage;
    siteName?: string;
    /** The page's language as the social card states it, e.g. `en_US`. */
    locale?: string;
    type?: "website" | "article";
    /**
     * An article's own details, placed in the card as `article:*` tags
     * where `type` is `"article"`. Each a route's own card sets is kept as the
     * route set it, so none is ever served twice.
     */
    article?: PageArticle;
    /**
     * The X (Twitter) account of the site, as `@handle`, such as `@example`:
     * the card's `twitter:site`. Open Graph has no such tag.
     */
    xAccount?: string;
  };
  /** The page's address in each language, keyed by language code. */
  languages?: Record<string, string>;
  /**
   * Other forms of the page, keyed by media type, such as
   * `{ "text/markdown": "/blog/hello.md" }`: each is placed in the head as
   * `<link rel="alternate" type href>`, and replaces a route's own link for
   * that type. Absolute, or root-relative and resolved against
   * `metadataBase`.
   */
  formats?: Record<string, string>;
  /**
   * The site's RSS feeds a reader of the page may subscribe to, each placed
   * in the head as `<link rel="alternate" type="application/rss+xml" title
   * href>`, in their order. Replaces a route's own RSS links. Each `url` is
   * absolute, or root-relative and resolved against `metadataBase`.
   */
  feeds?: PageFeedLink[];
  /**
   * The page's structured data: JSON-LD nodes, written without `@context`,
   * which the route helpers hand the page's render as one schema.org graph.
   * Plain JSON only, since the answer is cached as JSON.
   */
  structuredData?: StructuredDataNode[];
  /**
   * Tags a service reads to confirm who owns the site, placed in the head as
   * `<meta name content>`, keyed by name, such as
   * `{ "msvalidate.01": "8A2F61C4" }`. A name is a letter followed by letters,
   * digits and `. _ : -`; an answer naming one otherwise is refused whole.
   * They join any the route sets itself.
   */
  verification?: Record<string, string>;
}

/** @experimental A JSON value, as a structured data node may hold. */
export type StructuredDataValue =
  | string
  | number
  | boolean
  | null
  | StructuredDataValue[]
  | { [key: string]: StructuredDataValue };

/**
 * @experimental One JSON-LD node of a page's structured data, such as
 * `{ "@type": "WebPage", "@id": "https://example.com/about", name: "About" }`.
 */
export type StructuredDataNode = { [key: string]: StructuredDataValue };

/**
 * @experimental A page-metadata provider's service.
 *
 * `resolve` answers one page. `tags` names the cache tags the answer depends on
 * beyond the page's own document, such as the provider's settings, so that a
 * change to them expires every page whose head they decided.
 *
 * `related` names the entries the page links to that `resolve` needs, where the
 * route read only their ids: core reads them as a visitor, at most 100 of a
 * collection and only through fields a visitor may read, and hands them to
 * `resolve` as `input.related`, so a change to one refreshes the page. Asked
 * before `resolve`, and left out by a provider that needs none.
 */
export interface PageMetadataResolver {
  resolve(
    input: PageMetadataInput
  ): PageMetadataAnswer | Promise<PageMetadataAnswer>;
  tags?(input: PageMetadataInput): readonly string[];
  related?(
    input: PageMetadataInput
  ): readonly PageRelatedRequest[] | Promise<readonly PageRelatedRequest[]>;
}
