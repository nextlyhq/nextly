/**
 * How many PAGES a change to a component reaches: the number the banner over
 * the component's own view says.
 *
 * A component reaches a page three ways, and the count is of the distinct
 * pages (and Singles) across all three:
 *
 * - placed on it directly, which the component usage index records;
 * - placed inside another component that reaches it, followed up through the
 *   same index, since a component's own document is indexed like any other;
 * - drawn as a page's header or footer, by the per-part rule: named by
 *   the page for that part, named as the site's default for it, or drawn by
 *   the Layout the page or the site still names. No index records these:
 *   they are relationships, not blocks trees, so they are read live, as the
 *   delete guard reads them.
 *
 * The direct count beside it (documents placing the component, which the
 * removal dialog says) is not derived from this, nor this from it: they
 * answer different questions, one about where placement values are stored,
 * one about what a visitor sees change.
 *
 * ## Why the answer may be a floor
 *
 * Every read here is bounded: the index read stops at its cap and reports it,
 * the walk up through components stops at a number of components, and the
 * Layout and page reads stop at a number of rows. Any bound reached, or an
 * index that is not whole, makes the count a floor, which the editor says as
 * "at least". The count is never larger than the truth. The walk also stops
 * at the renderer's composition depth, which is not a bound but the rule: a
 * page holding the component deeper than that is not drawn with it.
 *
 * ## NOT a security boundary
 *
 * Read as the system and answered as a number only: pages the author may not
 * read are counted without being named, as the spec asks.
 *
 * @module component-page-reach
 */
import {
  MAX_COMPOSED_DEPTH,
  PAGE_PARTS,
  pagePartChoices,
  partComponentIds,
  regionsOf,
  resolvePageParts,
  sitePartDefaults,
  type LayoutRegion,
  type PagePart,
  type PartChoice,
  type StoredSiteParts,
} from "@nextlyhq/blocks-engine";

import {
  publishedComponentIds,
  storedPagePartsOf,
} from "./default-layout/effective-parts";
import { PAGE_PART_NONE_FIELDS } from "./default-layout/part-fields";
import {
  readLayoutSettings,
  relationId,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
} from "./default-layout/store";
import { componentsNamedBy } from "./layout-component-usage";
import type { DocumentsUsing, UsageCount } from "./usage-count";

/**
 * The most components the walk up through placements will visit before
 * calling the count a floor. A runaway guard, not a sizing claim: a component
 * nested in this many others is a site worth an index of its own.
 */
const MAX_REACH_COMPONENTS = 500;

/** One stored page's header and footer choices, as the rule reads them. */
export interface PageLayoutRow {
  readonly id: string;
  /** The Layout it names, by id, or `null` for the site default. */
  readonly layout: string | null;
  readonly noHeaderFooter: boolean | null;
  /** The component it names for each part, and its None for each part. */
  readonly header?: string | null;
  readonly noHeader?: boolean | null;
  readonly footer?: string | null;
  readonly noFooter?: boolean | null;
}

/** What answering needs, injected so a test can supply each part. */
export interface PageReachSources {
  /**
   * The documents placing each of these components, by collection, from the
   * usage index; each listing says whether it is the whole answer.
   */
  readonly documentsUsingEach: (
    componentIds: readonly string[]
  ) => Promise<ReadonlyMap<string, DocumentsUsing>>;
  /** The collection component definitions live in: a document there is a component. */
  readonly componentsCollection: string;
  /**
   * Collections whose documents are not pages and reach none: patterns, which
   * are copied rather than placed, and Layouts.
   */
  readonly notPages: ReadonlySet<string>;
  /**
   * Every PUBLISHED Layout, with the components its areas name, and whether
   * every one was read. Only a published Layout wraps a page.
   */
  readonly publishedLayouts: () => Promise<{
    readonly layouts: readonly {
      readonly id: string;
      readonly components: readonly string[];
      /** Which component the Layout draws in each part. */
      readonly regions: readonly LayoutRegion[];
    }[];
    readonly complete: boolean;
  }>;
  /** The Layout the site's default names, or `null` where none is set. */
  readonly defaultLayout: () => Promise<string | null>;
  /** The site's own default for each part, as the settings store it. */
  readonly siteParts: () => Promise<StoredSiteParts>;
  /** Which of `ids` name a component published now. */
  readonly publishedComponents: (
    ids: readonly string[]
  ) => Promise<ReadonlySet<string>>;
  /** The collection the plugin's pages, the ones a Layout wraps, live in. */
  readonly pagesCollection: string;
  /**
   * The stored pages whose choices could draw one of `components`, with
   * those choices: the pages naming one of `layoutIds`, or naming one of the
   * components for a part; `includeDefault` asks for every page, since a page
   * that follows the site or falls back to it draws the default. Bounded, and
   * says when it stopped.
   */
  readonly pagesChoosing: (
    layoutIds: readonly string[],
    includeDefault: boolean,
    components: readonly string[]
  ) => Promise<{
    readonly pages: readonly PageLayoutRow[];
    readonly complete: boolean;
  }>;
}

/**
 * `sources` with the reads that do not depend on the component asked about
 * (the published Layouts, the default Layout and the site's own parts) made
 * once and shared, for counting several components in one request: each
 * count is still its own, over the same site.
 */
export function readOnceEach(sources: PageReachSources): PageReachSources {
  const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
    let answer: Promise<T> | undefined;
    return () => (answer ??= read());
  };
  return {
    ...sources,
    publishedLayouts: once(() => sources.publishedLayouts()),
    defaultLayout: once(() => sources.defaultLayout()),
    siteParts: once(() => sources.siteParts()),
  };
}

/** The pages reached so far, as distinct documents, and whether that is all. */
interface Reached {
  /** `collection` NUL `id`, so one id in two collections is two pages. */
  readonly pages: Set<string>;
  /** Index rows naming no document: counted, since each is a reference. */
  anonymous: number;
  complete: boolean;
}

/**
 * How many distinct pages a change to `componentId` reaches, directly,
 * through other components and through Layouts, and whether that is all.
 */
export async function componentPageReach(
  componentId: string,
  sources: PageReachSources
): Promise<UsageCount> {
  const reached: Reached = { pages: new Set(), anonymous: 0, complete: true };
  const components = await walkPlacements(componentId, sources, reached);
  await addPartPages(components, sources, reached);
  return {
    documents: reached.pages.size + reached.anonymous,
    complete: reached.complete,
  };
}

/**
 * Up through the index, a level at a time: the pages placing any component
 * on the frontier, and the components placing one, which form the next
 * frontier. Answers every component visited, the first included, for the
 * Layout step: a Layout naming any of them reaches its pages too.
 */
async function walkPlacements(
  componentId: string,
  sources: PageReachSources,
  reached: Reached
): Promise<ReadonlySet<string>> {
  const seen = new Set<string>([componentId]);
  let frontier: string[] = [componentId];
  // One level per composed depth, by the renderer's own rule: the frontier at
  // `depth` holds the edited component `depth` deep, and a page or a Layout
  // draws it there only while `depth` is below the cap the renderer refuses
  // at (`scope.depth >= maxComposedDepth`, defaulting to this constant).
  // Past it the page is not reached at all, so the count stays exact, and the
  // components found at the cap are dropped before the Layout step asks
  // which Layouts name them.
  for (let depth = 0; frontier.length > 0; depth += 1) {
    if (depth >= MAX_COMPOSED_DEPTH) {
      for (const tooDeep of frontier) seen.delete(tooDeep);
      break;
    }
    const listings = await sources.documentsUsingEach(frontier);
    frontier = nextLevel(frontier, listings, sources, reached, seen);
  }
  return seen;
}

/**
 * One level of the walk: the pages placing the frontier are counted, and the
 * components placing it not seen yet are answered, up to the bound.
 */
function nextLevel(
  frontier: readonly string[],
  listings: ReadonlyMap<string, DocumentsUsing>,
  sources: PageReachSources,
  reached: Reached,
  seen: Set<string>
): string[] {
  const next: string[] = [];
  const placers = frontier.flatMap(id => {
    const listing = listings.get(id);
    if (listing === undefined) return [];
    if (!listing.complete) reached.complete = false;
    return listing.collections.flatMap(entry =>
      foldListing(entry, sources, reached)
    );
  });
  for (const placer of placers) {
    if (seen.has(placer)) continue;
    if (seen.size >= MAX_REACH_COMPONENTS) {
      reached.complete = false;
      continue;
    }
    seen.add(placer);
    next.push(placer);
  }
  return next;
}

/**
 * One collection's documents placing a component: pages are added to the
 * count, and the components among them are answered to be walked.
 */
function foldListing(
  entry: DocumentsUsing["collections"][number],
  sources: PageReachSources,
  reached: Reached
): readonly string[] {
  // A Single is a page whatever its slug: only collections hold components,
  // patterns and Layouts.
  if (entry.single === true) {
    reached.pages.add(pageKey(`single:${entry.collection}`, ""));
    return [];
  }
  if (entry.collection === sources.componentsCollection) {
    return entry.documents.filter((id): id is string => id !== null);
  }
  if (sources.notPages.has(entry.collection)) return [];
  for (const document of entry.documents) {
    if (document === null) reached.anonymous += 1;
    else reached.pages.add(pageKey(entry.collection, document));
  }
  return [];
}

/**
 * The pages that draw any of `components` as their header or footer, by the
 * engine's per-part rule: one answer per page and part, never a second count.
 */
async function addPartPages(
  components: ReadonlySet<string>,
  sources: PageReachSources,
  reached: Reached
): Promise<void> {
  const published = await sources.publishedLayouts();
  if (!published.complete) reached.complete = false;
  const sets = new Map(published.layouts.map(set => [set.id, set.regions]));
  const naming = published.layouts
    .filter(layout => layout.components.some(id => components.has(id)))
    .map(layout => layout.id);

  // Asked together: both come from the settings, which one read answers.
  const [defaultLayout, siteParts] = await Promise.all([
    sources.defaultLayout(),
    sources.siteParts(),
  ]);
  const defaults = sitePartDefaults(
    siteParts,
    defaultLayout !== null && sets.has(defaultLayout)
      ? { id: defaultLayout, regions: sets.get(defaultLayout) ?? [] }
      : null
  );
  // A page that follows the site, or falls back to it, draws the default:
  // every page is asked about once a default draws one of the components.
  const includeDefault = PAGE_PARTS.some(part => {
    const fallback = defaults[part];
    return fallback?.kind === "component" && components.has(fallback.id);
  });
  const read = await sources.pagesChoosing(naming, includeDefault, [
    ...components,
  ]);
  if (!read.complete) reached.complete = false;

  const choicesOf = (page: PageLayoutRow): Record<PagePart, PartChoice> =>
    pagePartChoices(
      page,
      page.noHeaderFooter === true
        ? { switchedOff: true }
        : page.layout !== null && sets.has(page.layout)
          ? { set: { id: page.layout, regions: sets.get(page.layout) ?? [] } }
          : null
    );
  const choices = read.pages.map(page => ({ page, parts: choicesOf(page) }));
  // The components to ask about are the ones the page route and the binding
  // report ask about, from the engine's one projection, so none can disagree.
  const asked = new Set<string>();
  for (const { parts } of choices) {
    for (const id of partComponentIds(parts, defaults)) asked.add(id);
  }
  const live = await sources.publishedComponents([...asked]);
  for (const { page, parts } of choices) {
    const drawn = resolvePageParts(parts, {
      defaults,
      isPublished: id => live.has(id),
    });
    // A set the Layout read stopped before may still be published and draw
    // these parts itself, so a part the page left to it is not known and is
    // not counted: the count stays a floor. Parts the page chose are.
    const setUnread =
      !published.complete &&
      page.noHeaderFooter !== true &&
      page.layout !== null &&
      !sets.has(page.layout);
    if (
      PAGE_PARTS.some(part => {
        if (setUnread && parts[part].kind === "default") return false;
        const answer = drawn[part];
        return answer.kind === "component" && components.has(answer.id);
      })
    ) {
      reached.pages.add(pageKey(sources.pagesCollection, page.id));
    }
  }
}

function pageKey(collection: string, id: string): string {
  return `${collection}\u0000${id}`;
}

/**
 * How a bounded read pages: how many rows one read takes, and how many reads
 * it makes before calling its answer a floor. Bounded, so a very large site
 * costs a fixed number of reads, and says so.
 */
export interface ReadBound {
  readonly rowsPerRead: number;
  readonly mostReads: number;
}

/**
 * The bound the site's reads use: the Direct API's clamp per read, so each
 * read is the whole page, and ten reads.
 */
const SITE_READ_BOUND: ReadBound = { rowsPerRead: 500, mostReads: 10 };

/** What the site-backed sources read through and where. */
export interface SitePageReachArgs {
  readonly nextly: Pick<DefaultLayoutDirectApi, "find" | "findSingle">;
  /** The RESOLVED slugs of the Layouts collection and the settings Single. */
  readonly slugs: DefaultLayoutSlugs;
  /** The pages collection's RESOLVED slug. */
  readonly pagesCollection: string;
  readonly componentsCollection: string;
  readonly notPages: ReadonlySet<string>;
  readonly documentsUsingEach: PageReachSources["documentsUsingEach"];
}

/**
 * The sources, backed by the Direct API as the system: the published Layouts
 * a page can be drawn inside, the default the settings Single names, and the
 * pages' own Layout choices, each read a page at a time under a bound.
 */
export function sitePageReachSources(
  args: SitePageReachArgs
): PageReachSources {
  const { nextly, slugs } = args;
  // The default Layout and each part's default come from the same settings
  // document, asked for together: one read answers both. Shared within that
  // turn only, so a later count reads the settings afresh.
  let settingsRead: ReturnType<typeof readLayoutSettings> | undefined;
  const settings = (): ReturnType<typeof readLayoutSettings> => {
    if (settingsRead !== undefined) return settingsRead;
    const started = readLayoutSettings(nextly, slugs);
    settingsRead = started;
    queueMicrotask(() => {
      if (settingsRead === started) settingsRead = undefined;
    });
    return started;
  };
  return {
    documentsUsingEach: args.documentsUsingEach,
    componentsCollection: args.componentsCollection,
    notPages: args.notPages,
    pagesCollection: args.pagesCollection,
    publishedLayouts: async () => {
      const read = await boundedRows((page, limit) =>
        nextly.find({
          collection: slugs.layouts,
          // The form a visitor gets: a published Layout's pending edit wraps
          // no page until it is published.
          status: "published",
          // A deterministic order, so paging neither skips nor repeats a row.
          sort: "id",
          depth: 0,
          select: { id: true, areas: true },
          limit,
          page,
          overrideAccess: true,
        })
      );
      const layouts = read.rows.flatMap(row => {
        const id = relationId(row);
        return id === null
          ? []
          : [
              {
                id,
                components: componentsNamedBy(row),
                // The row is read as untrusted data: only its areas count.
                regions: regionsOf(
                  typeof row === "object" && row !== null && "areas" in row
                    ? { areas: row.areas }
                    : undefined
                ),
              },
            ];
      });
      return { layouts, complete: read.complete };
    },
    defaultLayout: async () => (await settings()).defaultLayout,
    siteParts: async () => (await settings()).parts,
    publishedComponents: ids =>
      publishedComponentIds(nextly, args.componentsCollection, ids),
    pagesChoosing: async (layoutIds, includeDefault, components) => {
      // A page that falls back to the default may name no Layout or one that
      // is not published, so only without the default can the database
      // narrow the read: to the pages naming one of the Layouts, and the
      // pages naming one of the components for either part. One read each,
      // since a where clause here holds no "or"; a page two reads return is
      // one page.
      if (includeDefault) {
        return readPageLayoutRows(nextly, args.pagesCollection, {
          naming: null,
        });
      }
      const reads = await Promise.all(
        (
          [
            ["layout", layoutIds],
            ["header", components],
            ["footer", components],
          ] as const
        )
          .filter(([, ids]) => ids.length > 0)
          .map(([field, ids]) =>
            readPageLayoutRows(nextly, args.pagesCollection, {
              naming: ids,
              field,
            })
          )
      );
      const pages = new Map<string, PageLayoutRow>();
      for (const read of reads) {
        for (const page of read.pages) pages.set(page.id, page);
      }
      return {
        pages: [...pages.values()],
        complete: reads.every(read => read.complete),
      };
    },
  };
}

/**
 * The stored pages' Layout choices, read as the system, a page of rows at a
 * time under `bound`, and whether that is every page. `naming` narrows the
 * read to the pages naming one of those Layouts; `null` reads every page.
 *
 * Every stored page, drafts too, one row each: its main row, so a published
 * page answers its live choice and a page never published its own.
 */
export async function readPageLayoutRows(
  nextly: Pick<DefaultLayoutDirectApi, "find">,
  pagesCollection: string,
  options: {
    readonly naming: readonly string[] | null;
    /** The field `naming` narrows by: the Layout, or a part's component. */
    readonly field?: "layout" | PagePart;
    readonly bound?: ReadBound;
  }
): Promise<{ readonly pages: PageLayoutRow[]; readonly complete: boolean }> {
  const { naming } = options;
  const field = options.field ?? "layout";
  const read = await boundedRows(
    (page, limit) =>
      nextly.find({
        collection: pagesCollection,
        ...(naming === null ? {} : { where: { [field]: { in: [...naming] } } }),
        // Every stored page, drafts too: a change reaches a page that is
        // published later, as the direct count counts it.
        status: "all",
        // A deterministic order, so paging neither skips nor repeats a row.
        sort: "id",
        depth: 0,
        select: {
          id: true,
          layout: true,
          noHeaderFooter: true,
          header: true,
          [PAGE_PART_NONE_FIELDS.header]: true,
          footer: true,
          [PAGE_PART_NONE_FIELDS.footer]: true,
        },
        limit,
        page,
        overrideAccess: true,
      }),
    options.bound
  );
  const pages = read.rows.flatMap((row): PageLayoutRow[] => {
    const id = relationId(row);
    if (id === null) return [];
    const stored = row as Record<string, unknown>;
    return [
      {
        id,
        layout: relationId(stored.layout),
        noHeaderFooter:
          typeof stored.noHeaderFooter === "boolean"
            ? stored.noHeaderFooter
            : null,
        ...storedPagePartsOf(stored),
      },
    ];
  });
  return { pages, complete: read.complete };
}

/**
 * Rows read a page at a time under `bound`, and whether that is every row:
 * a read that is still answering more after its last allowed page is not.
 */
export async function boundedRows(
  read: (
    page: number,
    limit: number
  ) => Promise<{ items?: unknown[]; meta?: { hasNext?: boolean } }>,
  bound: ReadBound = SITE_READ_BOUND
): Promise<{ rows: unknown[]; complete: boolean }> {
  const rows: unknown[] = [];
  for (let page = 1; page <= bound.mostReads; page += 1) {
    const answered = await read(page, bound.rowsPerRead);
    rows.push(...(answered.items ?? []));
    if (answered.meta?.hasNext !== true) return { rows, complete: true };
  }
  return { rows, complete: false };
}
