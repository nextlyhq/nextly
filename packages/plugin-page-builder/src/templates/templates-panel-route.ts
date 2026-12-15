/**
 * `GET /templates/panel`: the collection templates the builder's Pages panel
 * lists, each with the collection it draws, its picture's document and the
 * entries it is used by.
 *
 * ## What is read, and as whom
 *
 * - Which collections: those the registry holds that the caller may read,
 *   each by its singular admin name. A template of a collection the caller cannot
 *   read is never named.
 * - The templates: one read AS THE CALLER, of those collections' templates
 *   (a collection has one default and any alternates), with every lifecycle
 *   state the caller may see, each collection's default first and its
 *   alternates after it by name.
 * - Their pictures: one read AS THE CALLER of the published documents, and
 *   their component definitions by the shared batched discovery
 *   (`publishedDefinitionsOf`), so a template draws as its published page.
 * - Where each collection is served (`servedAddressOf`): the address its
 *   code declares, from the plugin's options, else the Address its template
 *   stores, selected in the same templates read as the caller, so it adds no
 *   read and reaches no one the templates themselves do not.
 * - Which collections have pages (`collectionHasPages`), for the group's
 *   offer and its explanation: of the readable collections a template could
 *   draw (the guard's `templateRecordProblem`, judged on the listed record
 *   already in hand), from the declared addresses and the templates already
 *   read, and, only where some collection has neither, the site's own
 *   declarations through `servedBySiteAmong`, the one answer the entry's
 *   Design card reads too: core's list of the types with no address, read
 *   once, never a lookup per collection.
 * - "Used by N entries": counted AS THE SYSTEM and answered as numbers only,
 *   as a set's page count is: for a default, the collection's entries, less
 *   those with a design of their own and those that picked a published
 *   alternate; for an alternate, the entries that picked it; with the counts
 *   it is made of, which the template editor's bar says on hover.
 *
 * Gated by `read` on the templates collection, as the site named it.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/templates-panel-route
 */
import type { BlockDocument, DocumentLimits } from "@nextlyhq/blocks-engine";
import type {
  getCachedNextly,
  PluginRouteContext,
  PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import type { WhereFilter } from "nextly";

import { labelOf } from "../collection-labels";
import { COMPONENTS_SLUG } from "../collections/components";
import {
  TEMPLATE_CONTENT_FIELD,
  TEMPLATES_SLUG,
} from "../collections/templates";
import { asDocument } from "../component-store-source";
import { chunked, ID_BATCH_SIZE } from "../id-batches";
import {
  TEMPLATE_USES_ROUTE_PATH,
  type TemplateUsesResponse,
} from "../library-lists-contract";
import { readingAsUser, type ComponentStore } from "../library-route";
import {
  registryRecords,
  slugOf,
  type PageCollectionsContext,
} from "../pages-search-route";
import { publishedDefinitionsOf } from "../published-definitions";

import {
  collectionHasPages,
  isSiteType,
  servedBySiteAmong,
  type AddresslessType,
} from "./collection-pages";
import { templateRecordProblem } from "./template-guard";
import {
  PICK_TEMPLATE_FIELD,
  TEMPLATE_PICKS_SLUG,
} from "./template-picks-contract";
import {
  TEMPLATE_ADDRESS_FIELD,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
} from "./template-preview-contract";
import { servedAddressOf } from "./template-routing";
import {
  TEMPLATES_PANEL_ROUTE_PATH,
  type CollectionWithPages,
  type PanelTemplate,
  type TemplatesPanelResponse,
} from "./templates-panel-contract";

/** One readable collection, as the panel's read names it. */
interface PanelCollection {
  readonly slug: string;
  readonly label: string;
  /** Whether a template could draw it (the guard's record judgement). */
  readonly mayHaveTemplate: boolean;
  /** Whether it is one of the site's own types (`isSiteType`). */
  readonly siteType: boolean;
}

/** One template row, as the list read answers it. */
interface TemplateRow {
  readonly id: string;
  readonly title: string;
  readonly collection: string;
  readonly status: string;
  /** The Address the template stores, as read: none is null or empty. */
  readonly address: unknown;
  /** Whether it is an alternate of its collection rather than its default. */
  readonly alternate: boolean;
}

/**
 * What the read is made with, injected so the decisions below are tested
 * without a server.
 */
export interface TemplatesPanelReads {
  readonly templatesCollection: string;
  /** The addresses the site's code declares, by collection slug. */
  readonly declaredAddresses: ReadonlyMap<string, string>;
  /**
   * The collections the caller may read, each with its admin name and
   * whether a template could draw it, as the template guard judges its
   * listed record.
   */
  collections(): Promise<ReadonlyArray<PanelCollection>>;
  /** Those collections' templates, as the caller. */
  templates(collections: readonly string[]): Promise<readonly TemplateRow[]>;
  /** The published documents of these templates, by id, as the caller. */
  publishedDocuments(
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, BlockDocument>>;
  /** How many entries the collection holds, counted as the system. */
  entryCount(collection: string): Promise<number>;
  /** How many of them a published design of their own serves, as the system. */
  ownDesignCount(collection: string): Promise<number>;
  /**
   * How many entries picked each of these alternates, by id, as the system,
   * in one read for all of them; an alternate no entry picked is absent.
   */
  pickCounts(
    templates: readonly string[]
  ): Promise<ReadonlyMap<string, number>>;
  /** Whether the caller may create a template at all. */
  mayCreateTemplates(): Promise<boolean>;
  /**
   * Core's list of the site's types with no public address, read by
   * `servedBySiteAmong`, the one answer the entry's Design card reads too.
   */
  typesWithoutAddress(): Promise<readonly AddresslessType[]>;
  /** The published definitions these documents reach, by id. */
  definitions(
    documents: readonly BlockDocument[]
  ): Promise<Record<string, BlockDocument>>;
}

/** Answer one read. */
export async function readTemplatesPanel(
  reads: TemplatesPanelReads
): Promise<TemplatesPanelResponse> {
  const collections = await reads.collections();
  const labels = new Map(collections.map(entry => [entry.slug, entry.label]));
  const meta = {
    templatesCollection: reads.templatesCollection,
    canCreateTemplates: await reads.mayCreateTemplates(),
  };
  if (collections.length === 0) {
    return { items: [], meta: { ...meta, definitions: {}, withPages: [] } };
  }
  const rows = panelOrder(
    (await reads.templates(collections.map(entry => entry.slug)))
      // Only a collection's templates: an entry's own design names none.
      .filter(row => labels.has(row.collection)),
    labels
  );
  const published = rows.filter(row => row.status === "published");
  const [documents, uses] = await Promise.all([
    published.length === 0
      ? Promise.resolve(new Map<string, BlockDocument>())
      : reads.publishedDocuments(published.map(row => row.id)),
    usesOf(reads, rows),
  ]);
  // An alternate is served where its collection is: the address its
  // default stores, read in the same templates read.
  const storedOf = storedAddresses(rows);
  const items: PanelTemplate[] = rows.map((row, index) => ({
    id: row.id,
    title: row.title,
    collection: row.collection,
    collectionLabel: labels.get(row.collection) ?? row.collection,
    alternate: row.alternate,
    published: row.status === "published",
    document: documents.get(row.id) ?? null,
    use: uses[index] ?? { entries: 0, total: 0, own: 0 },
    address: servedAddressOf(
      reads.declaredAddresses,
      row.collection,
      row.alternate ? storedOf.get(row.collection) : row.address
    ),
  }));
  const drawn = items.flatMap(item =>
    item.document === null ? [] : [item.document]
  );
  const [definitions, withPages] = await Promise.all([
    drawn.length === 0 ? Promise.resolve({}) : reads.definitions(drawn),
    collectionsWithPages(reads, collections, rows),
  ]);
  return { items, meta: { ...meta, definitions, withPages } };
}

/**
 * How many entries each collection template the caller may read draws, by
 * id, for the Collection templates list's "Used on" column: the panel's own
 * counts (`useOf`), from the same reads, without the documents, definitions
 * and collections with pages the panel draws besides.
 */
export async function readTemplateUses(
  reads: Pick<
    TemplatesPanelReads,
    "collections" | "templates" | "entryCount" | "ownDesignCount" | "pickCounts"
  >
): Promise<TemplateUsesResponse> {
  const collections = await reads.collections();
  if (collections.length === 0) return {};
  const readable = new Set(collections.map(entry => entry.slug));
  const rows = (
    await reads.templates(collections.map(entry => entry.slug))
  ).filter(row => readable.has(row.collection));
  const uses = await usesOf(reads, rows);
  return Object.fromEntries(
    rows.map((row, index) => [row.id, { entries: uses[index]?.entries ?? 0 }])
  );
}

/**
 * How many entries each of `rows` draws, in their order: the collection-wide
 * counts read once per collection, and every alternate's picks in one read.
 * The one counting the panel's "Used by" and the list's "Used on" share.
 */
function usesOf(
  reads: Pick<
    TemplatesPanelReads,
    "entryCount" | "ownDesignCount" | "pickCounts"
  >,
  rows: readonly TemplateRow[]
): Promise<PanelTemplate["use"][]> {
  const alternates = rows.filter(row => row.alternate).map(row => row.id);
  const counts = collectionCounts(
    reads,
    alternates.length === 0
      ? Promise.resolve(new Map<string, number>())
      : reads.pickCounts(alternates)
  );
  return Promise.all(rows.map(row => useOf(counts, row, rows)));
}

/**
 * The templates in the panel's order: by collection name, each collection's
 * default first and its alternates after it by name.
 */
function panelOrder(
  rows: readonly TemplateRow[],
  labels: ReadonlyMap<string, string>
): TemplateRow[] {
  const label = (row: TemplateRow) =>
    labels.get(row.collection) ?? row.collection;
  return [...rows].sort(
    (left, right) =>
      label(left).localeCompare(label(right)) ||
      left.collection.localeCompare(right.collection) ||
      Number(left.alternate) - Number(right.alternate) ||
      left.title.localeCompare(right.title)
  );
}

/**
 * The counts the panel's "Used by" is made of: the collection-wide ones, each
 * read at most once per collection however many templates it has, and how
 * many entries picked these alternates, from the one read of every
 * alternate's picks.
 */
interface CollectionCounts {
  entries(collection: string): Promise<number>;
  own(collection: string): Promise<number>;
  picks(templates: readonly string[]): Promise<number>;
}

/**
 * {@link CollectionCounts} over `reads`, each collection's counts shared, and
 * the picks summed from `picked`, every alternate's picks read once.
 */
function collectionCounts(
  reads: Pick<TemplatesPanelReads, "entryCount" | "ownDesignCount">,
  picked: Promise<ReadonlyMap<string, number>>
): CollectionCounts {
  const shared = (read: (collection: string) => Promise<number>) => {
    const asked = new Map<string, Promise<number>>();
    return (collection: string) => {
      let answer = asked.get(collection);
      if (answer === undefined) {
        answer = read(collection);
        asked.set(collection, answer);
      }
      return answer;
    };
  };
  return {
    entries: shared(collection => reads.entryCount(collection)),
    own: shared(collection => reads.ownDesignCount(collection)),
    picks: async templates => {
      const each = await picked;
      return templates.reduce((sum, id) => sum + (each.get(id) ?? 0), 0);
    },
  };
}

/**
 * How many entries `row` draws: an alternate, those that picked it; a
 * default, its collection's entries less own designs and less those that
 * picked one of its published alternates, which draw them instead.
 */
async function useOf(
  counts: CollectionCounts,
  row: TemplateRow,
  rows: readonly TemplateRow[]
): Promise<PanelTemplate["use"]> {
  const total = await counts.entries(row.collection);
  if (row.alternate) {
    // Only the entries that picked it: the collection's own designs and
    // other picks are the default's story, not this template's.
    return {
      entries: await counts.picks([row.id]),
      total,
      own: 0,
      picked: 0,
    };
  }
  const live = rows
    .filter(
      each =>
        each.alternate &&
        each.collection === row.collection &&
        each.status === "published"
    )
    .map(each => each.id);
  const [own, picked] = await Promise.all([
    counts.own(row.collection),
    live.length === 0 ? Promise.resolve(0) : counts.picks(live),
  ]);
  return { entries: Math.max(0, total - own - picked), total, own, picked };
}

/**
 * The readable collections a template could draw that have pages, by name.
 * The site's own declarations are read once, and only where some such
 * collection has neither a template address in code nor a template, since
 * either already decides it.
 */
async function collectionsWithPages(
  reads: TemplatesPanelReads,
  collections: readonly PanelCollection[],
  rows: readonly TemplateRow[]
): Promise<CollectionWithPages[]> {
  const stored = storedAddresses(rows);
  const eligible = collections.filter(entry => entry.mayHaveTemplate);
  // Only a collection code and templates leave undecided is asked about.
  const served = await servedBySiteAmong(
    eligible.filter(
      ({ slug }) => !reads.declaredAddresses.has(slug) && !stored.has(slug)
    ),
    () => reads.typesWithoutAddress()
  );
  return eligible
    .filter(entry =>
      collectionHasPages(entry.slug, {
        declared: reads.declaredAddresses,
        servedBySite: served.has(entry.slug),
        templated: stored.has(entry.slug),
      })
    )
    .map(({ slug, label }) => ({
      collection: slug,
      label,
      address: servedAddressOf(reads.declaredAddresses, slug, stored.get(slug)),
    }))
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label) ||
        a.collection.localeCompare(b.collection)
    );
}

/**
 * The address each collection's default stores, by collection: the one its
 * alternates are served at too, since an alternate stores none.
 */
function storedAddresses(
  rows: readonly TemplateRow[]
): ReadonlyMap<string, unknown> {
  return new Map(
    rows.flatMap(row => (row.alternate ? [] : [[row.collection, row.address]]))
  );
}

/** How many templates one page of the panel's read takes. */
const PANEL_PAGE = 100;

/**
 * How many alternates one grouped read of the picks counts: the most buckets
 * core's grouped read answers, one bucket per alternate.
 */
const PICK_GROUP_BATCH = 50;

/** A row's text value, or undefined. */
function textOf(
  row: Record<string, unknown>,
  field: string
): string | undefined {
  const value = row[field];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A read answer's rows, whatever shape it came in. */
function rowsOf(found: { items?: unknown }): Record<string, unknown>[] {
  return Array.isArray(found.items)
    ? found.items.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      )
    : [];
}

/** The Direct API, as the plugin SDK resolves it per request. */
type PanelDirectApi = Awaited<ReturnType<typeof getCachedNextly>>;

type PanelRouteContext = PluginRouteContext & PageCollectionsContext;

/** The reads, through the Direct API, for one request. */
function directPanelReads(
  ctx: PanelRouteContext,
  nextly: PanelDirectApi,
  store: ComponentStore,
  limits: DocumentLimits,
  declaredAddresses: ReadonlyMap<string, string>
): TemplatesPanelReads {
  const templates = ctx.self.collections[TEMPLATES_SLUG] ?? TEMPLATES_SLUG;
  const picks =
    ctx.self.collections[TEMPLATE_PICKS_SLUG] ?? TEMPLATE_PICKS_SLUG;
  const components =
    store.collection ??
    ctx.self.collections[COMPONENTS_SLUG] ??
    COMPONENTS_SLUG;
  // A count only: one row asked for, the total read from the list meta.
  const total = async (
    collection: string,
    where?: WhereFilter,
    status?: "published"
  ): Promise<number> =>
    (
      await nextly.find({
        collection,
        ...(where === undefined ? {} : { where }),
        ...(status === undefined ? {} : { status }),
        select: { id: true },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).meta.total;
  return {
    templatesCollection: templates,
    declaredAddresses,
    collections: async () => {
      const own = new Set(Object.values(ctx.self.collections));
      const readable: PanelCollection[] = [];
      for (const value of await registryRecords(ctx)) {
        if (typeof value !== "object" || value === null) continue;
        const record = value as Record<string, unknown>;
        const slug = slugOf(record);
        if (slug === undefined || readable.some(entry => entry.slug === slug)) {
          continue;
        }
        if ((await ctx.caller?.can("read", slug)) !== true) continue;
        readable.push({
          slug,
          // The collection's own name, as a row reads it: "Blog post".
          label: labelOf(record, slug),
          // Judged on the listed record, with no read per collection.
          mayHaveTemplate: templateRecordProblem(slug, record, own) === null,
          siteType: isSiteType(record),
        });
      }
      return readable;
    },
    templates: async slugs => {
      // In batches: a list read is clamped to its largest page, so one read
      // of many collections would answer for the first page only.
      const found = { items: [] as unknown[] };
      for (const batch of chunked(slugs, ID_BATCH_SIZE)) {
        // A page at a time: a collection may have alternates beside its
        // default, so the slugs no longer bound the read.
        for (let page = 1; ; page += 1) {
          const listedPage = await nextly.find({
            collection: templates,
            where: {
              or: [
                { [TEMPLATE_COLLECTION_FIELD]: { in: batch } },
                { [TEMPLATE_ALTERNATE_OF_FIELD]: { in: batch } },
              ],
            },
            select: {
              id: true,
              title: true,
              [TEMPLATE_COLLECTION_FIELD]: true,
              [TEMPLATE_ALTERNATE_OF_FIELD]: true,
              status: true,
              [TEMPLATE_ADDRESS_FIELD]: true,
            },
            status: "all",
            sort: "id",
            limit: PANEL_PAGE,
            page,
            depth: 0,
            ...(await readingAsUser(ctx)),
          });
          const listed = rowsOf(listedPage);
          found.items.push(...listed);
          if (listed.length < PANEL_PAGE) break;
        }
      }
      return rowsOf(found).flatMap(row => {
        const id = typeof row.id === "number" ? String(row.id) : row.id;
        const collection = textOf(row, TEMPLATE_COLLECTION_FIELD);
        const alternateOf = textOf(row, TEMPLATE_ALTERNATE_OF_FIELD);
        const drawn = collection ?? alternateOf;
        if (typeof id !== "string" || drawn === undefined) return [];
        return [
          {
            id,
            title: textOf(row, "title") ?? drawn,
            collection: drawn,
            status: textOf(row, "status") ?? "draft",
            address:
              collection === undefined ? null : row[TEMPLATE_ADDRESS_FIELD],
            alternate: collection === undefined,
          },
        ];
      });
    },
    publishedDocuments: async ids => {
      const rows: Record<string, unknown>[] = [];
      // In batches, as the templates read is.
      for (const batch of chunked(ids, ID_BATCH_SIZE)) {
        const page = await nextly.find({
          collection: templates,
          where: { id: { in: batch } },
          select: { id: true, [TEMPLATE_CONTENT_FIELD]: true },
          status: "published",
          limit: batch.length,
          depth: 0,
          ...(await readingAsUser(ctx)),
        });
        rows.push(...rowsOf(page));
      }
      const documents = new Map<string, BlockDocument>();
      for (const row of rows) {
        const id = typeof row.id === "number" ? String(row.id) : row.id;
        const document = asDocument(row[TEMPLATE_CONTENT_FIELD]);
        if (typeof id === "string" && document !== null) {
          documents.set(id, document);
        }
      }
      return documents;
    },
    entryCount: collection => total(collection),
    // Only a PUBLISHED own design serves its entry: a draft one leaves the
    // entry drawn by the collection's template, as visitors see it.
    ownDesignCount: collection =>
      total(
        templates,
        { [TEMPLATE_ENTRY_COLLECTION_FIELD]: { equals: collection } },
        "published"
      ),
    pickCounts: async ids => {
      // Grouped by template in the database, in batches of ids: one count
      // read per alternate would be a round trip per panel row. A batch has
      // at most one bucket per id, within what a grouped read answers, so
      // none is left out.
      const counts = new Map<string, number>();
      for (const batch of chunked(ids, PICK_GROUP_BATCH)) {
        const { buckets } = await ctx.services.ownCollections.group(picks, {
          groupBy: PICK_TEMPLATE_FIELD,
          where: { [PICK_TEMPLATE_FIELD]: { in: batch } },
          bucketLimit: batch.length,
        });
        for (const { value, count } of buckets) {
          // Counted only for an id asked: a database may compare loosely.
          if (value !== null && batch.includes(value)) {
            counts.set(value, (counts.get(value) ?? 0) + count);
          }
        }
      }
      return counts;
    },
    mayCreateTemplates: async () =>
      (await ctx.caller?.can("create", templates, { anyEntry: true })) === true,
    typesWithoutAddress: async () => {
      const { typesWithoutAddress } = await import("@nextlyhq/plugin-sdk");
      return typesWithoutAddress();
    },
    definitions: async documents =>
      publishedDefinitionsOf(
        nextly,
        { collection: components, field: store.field, locale: undefined },
        documents,
        { reading: await readingAsUser(ctx), limits }
      ),
  };
}

/**
 * `GET /templates/used-on`: how many entries each collection template draws,
 * for the Collection templates list. Gated, as the panel is, by `read` on the
 * templates collection; counted as the system and answered as numbers only.
 */
export function templateUsesRoute(
  store: ComponentStore,
  limits: () => DocumentLimits,
  /** The addresses the site's code declares, from the plugin's options. */
  declaredAddresses: ReadonlyMap<string, string>
): {
  method: "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: TEMPLATE_USES_ROUTE_PATH,
    requiredPermission: ({ collection }) => collection(TEMPLATES_SLUG, "read"),
    handler: async (_req, ctx) => {
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      const nextly = await getCachedNextly();
      return Response.json(
        await readTemplateUses(
          directPanelReads(ctx, nextly, store, limits(), declaredAddresses)
        )
      );
    },
  };
}

/** The route declaration: `read` on the templates collection, as resolved. */
export function templatesPanelRoute(
  store: ComponentStore,
  limits: () => DocumentLimits,
  /** The addresses the site's code declares, from the plugin's options. */
  declaredAddresses: ReadonlyMap<string, string>
): {
  method: "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: TEMPLATES_PANEL_ROUTE_PATH,
    requiredPermission: ({ collection }) => collection(TEMPLATES_SLUG, "read"),
    handler: async (_req, ctx) => {
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      const nextly = await getCachedNextly();
      return Response.json(
        await readTemplatesPanel(
          directPanelReads(ctx, nextly, store, limits(), declaredAddresses)
        )
      );
    },
  };
}
