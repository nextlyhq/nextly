import type {
  BindingFieldShape,
  NamedQueryDeclaration,
  NamedQueryDefinition,
} from "@nextlyhq/blocks-engine";

/**
 * Where a render's data comes from: the queries a list asks, the readers a
 * host binds to a render, and the named queries a page runs.
 *
 * Kept apart from the page context that carries them (`context`), which also
 * exports everything here, where every caller has always found it.
 *
 * @module data-provider
 */

/** The operators a list's filter row may use, each meaning the same on every database. */
export type BlocksFilterOp =
  | "equals"
  | "not_equals"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "in"
  | "not_in"
  | "exists";

/** One filter row: a field, an operator and a typed value. Never a raw query. */
export interface BlocksFilter {
  field: string;
  op: BlocksFilterOp;
  value: string | number | boolean | readonly (string | number | boolean)[];
}

/**
 * A query the renderer asks its host to answer.
 *
 * Data, not a database query: typed filter rows, sort keys and a window. It is
 * the shape `nextly/runtime`'s public reader takes, written out here because
 * this entry must not import `nextly`; a type test keeps the two the same.
 * Who may see what is not in it, on purpose: that is the reader's to fix.
 */
export interface BlocksQuery {
  collection: string;
  filters?: readonly BlocksFilter[];
  /** One key or several in order, `-field` descending; ties break by id. */
  sort?: string | readonly string[];
  /** 1 to 100. */
  limit?: number;
  /** Rows to skip, from 0. */
  offset?: number;
  /** A page of `limit` rows after the offset, from 1. */
  page?: number;
  locale?: string;
  /** The fields each row carries, besides its id; a relationship as its id. */
  select?: readonly string[];
}

/** What a host returns for a {@link BlocksQuery}. */
export interface BlocksResult {
  items: ReadonlyArray<Record<string, unknown>>;
  total?: number;
}

/**
 * The data seam. The CMS supplies an implementation backed by its own read
 * path; a standalone consumer or a test supplies fixtures.
 *
 * Async by contract even where a host could answer synchronously, because a
 * host that later needs to await must not force every caller to change.
 */
export interface BlocksDataProvider {
  find(query: BlocksQuery): Promise<BlocksResult>;
}

/**
 * The reads a route hands a page's data provider: published entries and
 * public fields only, as an anonymous visitor reads them, in the route's
 * language.
 *
 * The shape of `nextly/runtime`'s `PublicReader`, written out for the same
 * reason as {@link BlocksQuery}. A query that tries to widen the read is
 * refused by the reader, not by the provider, so no provider can forget to.
 *
 * @experimental
 */
export interface BlocksPublicReader {
  /** Nextly's list envelope: the rows, and their pagination with the total. */
  find(query: BlocksQuery): Promise<{
    items: Record<string, unknown>[];
    meta: { total: number };
  }>;
  count(
    query: Pick<BlocksQuery, "collection" | "filters" | "locale">
  ): Promise<number>;
  /**
   * One Single, published, with the fields the public may read, or `null`
   * when there is nothing a visitor may see. Absent from a reader made over a
   * source that cannot read Singles.
   */
  findSingle?(query: {
    slug: string;
    locale?: string;
    select?: readonly string[];
  }): Promise<Record<string, unknown> | null>;
  /**
   * One entry by its id, or `null` when there is none the reader may see.
   * Given by an editor's reader, whose by-id read returns an entry's pending
   * working draft where a list read returns its live row; the page's own entry
   * and each entry a binding follows a relation to are read through it when
   * it is there. A published page's reader has none, and reads them as a
   * list does.
   */
  findById?(query: {
    collection: string;
    id: string | number;
    locale?: string;
    select?: readonly string[];
  }): Promise<Record<string, unknown> | null>;
}

/**
 * The reader a named query's own reader wraps: the shape both a published
 * page and an editor's canvas supply. A published page passes the route's
 * public reader; a canvas passes one reading with the editing person's
 * access. Either way the strict key set holds (no status, no trusted read,
 * no raw `where`), hidden fields are stripped by this reader, and what a
 * query may read of it, and how many times, is decided by the wrapper.
 *
 * @experimental
 */
export interface ListBaseReader extends BlocksPublicReader {
  /** The site settings the reader's caller may read, when it can read them. */
  siteSettings?(): Promise<Readonly<Record<string, unknown>>>;
}

/** What one run of a named query gave, as a page's cache keeps it. */
export interface NamedQueryRunData {
  /** Projected to what the query declares, the key checked. */
  readonly rows: readonly Record<string, unknown>[];
  readonly total?: number;
  /** How many reads it made, claimed again from a page that reuses it. */
  readonly reads: number;
}

/** Why a named query's list drew its empty state. */
export type NamedQueryFailureCode =
  | "unknown"
  | "params"
  | "undeclared-read"
  | "trusted-read"
  | "budget"
  | "timeout"
  | "bad-rows"
  | "rows-hidden"
  | "uncounted"
  | "threw";

/** A named query's failure, as the host logs it. */
export interface NamedQueryFailure {
  readonly code: NamedQueryFailureCode;
  readonly query: string;
  /** The list block that drew its empty state. */
  readonly nodeId: string;
  /** The reference the editor shows in place of the error, `NQ-` and 6 hex. */
  readonly ref: string;
  /** What failed, for the log only; never shown to an author. */
  readonly error?: unknown;
}

/**
 * Where a site's named queries are looked up by name, run function included:
 * the page builder that registered them hands one out per site.
 *
 * @experimental
 */
export interface NamedQueryLookup {
  definitionOf(name: string): NamedQueryDefinition | undefined;
}

/**
 * What a page renders a collection list's named query with: where queries
 * are looked up, the reader each run wraps, and the host's cache, frame and
 * log. Absent, a list whose source is a named query draws its template once,
 * as a list with no data source does.
 *
 * @experimental
 */
export interface NamedQueryHost {
  /**
   * The query registered under a name by the site this page belongs to:
   * each site keeps its own, so two sites served from one process never
   * resolve each other's.
   */
  readonly definitionOf: (name: string) => NamedQueryDefinition | undefined;
  readonly reader: ListBaseReader;
  /** Today in the site's time zone, `YYYY-MM-DD`, one answer per render. */
  readonly today: () => Promise<string>;
  /**
   * The public field shapes of a collection, which rows that are its
   * entries are projected to. A collection it cannot answer for keeps only
   * each row's id and timestamps.
   */
  readonly fieldsOf?: (
    collection: string
  ) => Promise<readonly BindingFieldShape[] | undefined>;
  /**
   * The host's frame for one run of the query `name`: `run` executes the
   * query inside it, where the host refuses every read but the reader's, and
   * `read` is the door the reader handed to the query reads through.
   */
  readonly frame?: (name: string) => {
    run<T>(operation: () => Promise<T>): Promise<T>;
    read<T>(operation: () => Promise<T>): Promise<T>;
  };
  /**
   * What an author is told about a run that succeeded, where a visitor's
   * page would go without part of it: a query reading a collection visitors
   * can't read. Shown only where an author is looking; an editor's canvas
   * gives it, a published page does not.
   */
  readonly caution?: (declaration: NamedQueryDeclaration) => string | undefined;
  /** Keep a run's result across renders, tagged by everything it declares. */
  readonly cache?: (request: {
    readonly declaration: NamedQueryDeclaration;
    readonly key: readonly string[];
    readonly read: () => Promise<NamedQueryRunData>;
    /**
     * The run as the list stores it: its inputs before they are judged, and
     * its window. What a host that runs the query elsewhere (an editor's
     * canvas, on its server) asks for, so the run is judged there as on a
     * published page. Optional, so a host written before it was handed one
     * is still a host; the renderer always hands it.
     */
    readonly asked?: {
      readonly params: Readonly<Record<string, unknown>>;
      readonly window: { readonly limit: number; readonly offset: number };
      /**
       * The reads the render has left, when its allowance can say: a run
       * made elsewhere may spend no more, and none is started at 0.
       */
      readonly allowance?: number;
      /** The list block the run is for, so a failure is logged under it. */
      readonly node?: string;
    };
  }) => Promise<NamedQueryRunData>;
  /**
   * Told about each failed run, for the server log. The failure carries the
   * error as thrown, which may hold whatever the query's code put in it:
   * log it through `namedQueryFailureLine`, which leaves the error's
   * message and values out.
   */
  readonly report?: (failure: NamedQueryFailure) => void;
  /**
   * Asked about each failed run after it is reported, and about a list whose stored query cannot
   * run at all: throws to fail the whole render rather than draw the list's empty state. A host
   * whose render is kept for later visitors (a build, a page drawn again once due) throws, so an
   * empty list is never kept in place of rows that were not read. Absent, or returning, the list
   * draws its empty state.
   */
  readonly failRender?: (failure: NamedQueryFailure) => void;
}

/**
 * How a route builds its data provider: from the public reader it binds to
 * each render.
 *
 * A function rather than a provider, so a route never holds a reader of its
 * own: the one it is given is the one that decides who sees what.
 *
 * @experimental
 */
export type BlocksDataProviderFactory = (
  reader: BlocksPublicReader
) => BlocksDataProvider;

/** Options for {@link createDefaultDataProvider}. */
export interface DefaultDataProviderOptions {
  /**
   * The collections a page's lists may read. A list naming another reads
   * nothing. Absent means every collection the public may read.
   */
  collections?: readonly string[];
}

/**
 * The provider a route uses when it is given none: every list reads through
 * the public reader, optionally limited to some collections.
 *
 * @experimental
 */
export function createDefaultDataProvider(
  reader: BlocksPublicReader,
  options: DefaultDataProviderOptions = {}
): BlocksDataProvider {
  const allowed =
    options.collections === undefined
      ? undefined
      : new Set<string>(options.collections);
  return {
    find: async query => {
      if (allowed !== undefined && !allowed.has(query.collection)) {
        return { items: [], total: 0 };
      }
      const { items, meta } = await reader.find(query);
      return { items, total: meta.total };
    },
  };
}

/**
 * A resolved media item.
 *
 * An object rather than a URL string because an image block needs alt text and
 * intrinsic dimensions to render without layout shift, and those travel with
 * the URL or they get looked up separately and inconsistently. This mirrors the
 * shape the existing renderer already settled on.
 */
export interface ResolvedMedia {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

/**
 * A provider that answers nothing.
 *
 * The default, so that rendering a document containing a dynamic block without
 * a configured host produces an empty result rather than a crash — the
 * forgiving-render posture the document model already takes for unknown block
 * types.
 */
export const emptyDataProvider: BlocksDataProvider = {
  find: () => Promise.resolve({ items: [], total: 0 }),
};
