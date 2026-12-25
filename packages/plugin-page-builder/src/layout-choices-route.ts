/**
 * The Layouts an author may choose for a page, read as that author.
 *
 * One request answers everything the editor's Layout picker and canvas need:
 * which Layouts exist and whether each is published, which one is the site's
 * default, whether the author may edit Layouts, and the PUBLISHED definitions
 * of the components a Layout's regions draw. The canvas shows what a visitor
 * gets, so the regions are read at the posture the published route reads
 * them; the published-ness and draft facts are what the picker's words say.
 *
 * Read AS THE CALLER, gated by `read` on the Layouts collection: an author who
 * may not read Layouts is refused here, and the picker then says so rather
 * than offering choices it cannot name.
 *
 * @module layout-choices-route
 */
import {
  componentIdsIn,
  DEFAULT_LIMITS,
  regionDocument,
  type BlockDocument,
  type DocumentLimits,
  type LayoutRegion,
  type PagePart,
  type StoredSiteParts,
} from "@nextlyhq/blocks-engine";
import { NextlyError, type PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { COMPONENTS_SLUG } from "./collections/components";
import { PAGES_SLUG } from "./collections/pages";
import { TEMPLATES_SLUG } from "./collections/templates";
import { AS_THE_SYSTEM, type SystemReading } from "./component-store-source";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./default-layout/settings-single";
import {
  starterRecordStore,
  untouchedStarterArea,
  type StarterRecord,
} from "./default-layout/starter-record";
import {
  readLayoutSettings,
  type DefaultLayoutDirectApi,
} from "./default-layout/store";
import {
  LAYOUT_CHOICES_DRAFTS_PARAM,
  LAYOUT_CHOICES_LOCALE_PARAM,
  LAYOUT_CHOICES_PART_PARAMS,
  LAYOUT_CHOICES_PICTURES_PARAM,
  LAYOUT_CHOICES_ROUTE_PATH,
  LAYOUT_CHOICES_SEARCH_PARAM,
  LAYOUT_CHOICES_SELECTED_PARAM,
  LAYOUT_ID_MAX,
  LAYOUT_LOCALE_MAX,
  LAYOUT_SEARCH_MAX,
  PAGE_COLLECTION_ROUTE_PATH,
  type LayoutChoicesResponse,
  type PageCollectionResponse,
  type PartComponentFacts,
  type RegionComponentFacts,
} from "./layout-choices-contract";
import {
  DEFAULT_COMPONENT_STORE,
  readingAsUser,
  type ComponentStore,
} from "./library-route";
import { publishedDefinitionsOf } from "./published-definitions";
import { parseRouteQuery } from "./route-query";
import {
  mayReadForBuilderDrawing,
  type SiteStyleRouteContext,
} from "./site-style-route";

/** The Direct API surface the read uses, picked from the real type. */
export type LayoutChoicesDirectApi = Pick<
  DefaultLayoutDirectApi,
  "find" | "findByID" | "findSingle"
>;

/** The route context the read uses. */
export type LayoutChoicesContext = Pick<PluginRouteContext, "caller" | "self">;

/**
 * The name the header & footer sets were kept under. The sets were dropped;
 * the answer still names it, so an editor opened before the upgrade reads it.
 */
const LAYOUTS_COLLECTION = "layouts";

/** What the editor asked about, and how the published renderer reads. */
export interface LayoutChoicesRequest {
  /** The Layout the page has selected, by id, or null for none. */
  readonly selected: string | null;
  /** The components the page chooses for its parts, by id. */
  readonly parts?: Readonly<Partial<Record<PagePart, string>>>;
  /** Where component definitions are stored, as the plugin was told. */
  readonly store: ComponentStore;
  /**
   * The bounds the published renderer discovers definitions under, so a
   * nested component the page draws is one the editor fetched.
   */
  readonly limits: DocumentLimits;
  /** The language being edited; none is the default language. */
  readonly locale?: string | undefined;
  /** Text Layout titles must contain, to reach those past the list's bound. */
  readonly search?: string | undefined;
  /**
   * Whether every listed set's picture is asked for: the definitions of each
   * listed published set's regions, not only the two a page is drawn inside.
   */
  readonly pictures?: boolean;
  /**
   * Whether every listed published set's "changes not published" is asked
   * for, not only the two a page is drawn inside.
   */
  readonly drafts?: boolean;
  /**
   * The starter header and footer the site was seeded with, as recorded.
   * Absent, no region is told it shows the starter.
   */
  readonly starter?: () => Promise<StarterRecord | "made" | null>;
  /**
   * For someone admitted only to look at a page drawn: the published
   * Layouts and components alone, read past the permissions they do not
   * hold, with no draft asked about (`postureFor`).
   */
  readonly forDrawing?: boolean;
}

type Row = Record<string, unknown>;
/**
 * As whom the reads are made: the caller, or, for someone admitted only to
 * look at a page drawn (`forDrawing`), past the collections' permissions they
 * do not hold, bounded to what is published.
 */
type AsUser = Awaited<ReturnType<typeof readingAsUser>> | SystemReading;

/**
 * How every read below is made: as whom, in which lifecycle states, and
 * whether a working draft is asked about at all.
 */
interface ReadingPosture {
  readonly reading: AsUser;
  readonly status: "all" | "published";
  readonly drafts: boolean;
}

/**
 * The posture for the request: as the caller, every state they may read,
 * with the drafts they may see; or, for drawing a page for someone who may
 * only look at it, the published Layouts and components alone, read past
 * the permissions they do not hold, and no draft asked about.
 */
async function postureFor(
  ctx: LayoutChoicesContext,
  request: LayoutChoicesRequest
): Promise<ReadingPosture> {
  if (request.forDrawing === true) {
    // As the renderer reads what a visitor's page embeds.
    return { reading: AS_THE_SYSTEM, status: "published", drafts: false };
  }
  return { reading: await readingAsUser(ctx), status: "all", drafts: true };
}

/** `ids`, where the posture asks about drafts; none where it does not. */
function draftsAskedOf(
  posture: ReadingPosture,
  ids: readonly string[]
): readonly string[] {
  return posture.drafts ? ids : [];
}

/** The rows of a list read, whatever shape a double answers with. */
function rowsOf(found: { items?: unknown }): Row[] {
  return Array.isArray(found.items)
    ? found.items.filter(
        (item): item is Row => typeof item === "object" && item !== null
      )
    : [];
}

/**
 * Whether a by-id draft read surfaced a pending working draft: the query
 * service marks the row it overlays, and only a published row with a newer
 * draft is overlaid.
 */
function hasPendingDraft(row: unknown): boolean {
  return (
    typeof row === "object" &&
    row !== null &&
    (row as { _isWorkingDraft?: unknown })._isWorkingDraft === true
  );
}

/**
 * Read the page's and the site's header and footer for the caller.
 *
 * A FIXED number of reads: the settings, the components chosen per part, the
 * draft facts of those components, and their definitions in batches. Draft
 * facts need a read by id, since only that read overlays a working draft.
 * Each is read as this author: the service shows a working draft only to a
 * caller who may update or publish that row, so the read tells anyone else
 * nothing.
 *
 * The header & footer sets were dropped, so the list of sets is always empty
 * and no set is the default. The set fields of the answer stay, empty, so an
 * editor opened before the upgrade still reads it.
 */
export async function readLayoutChoices(
  ctx: LayoutChoicesContext,
  nextly: LayoutChoicesDirectApi,
  request: LayoutChoicesRequest
): Promise<LayoutChoicesResponse> {
  const components =
    request.store.collection ??
    ctx.self.collections[COMPONENTS_SLUG] ??
    COMPONENTS_SLUG;
  const settings =
    ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ?? PAGE_BUILDER_SETTINGS_SLUG;
  // AS THE CALLER, every read below: a route reading as the instance would
  // answer every author with every component, whatever their rights say.
  const posture = await postureFor(ctx, request);
  const asUser = posture.reading;
  // In the language being edited: a region is region content.
  const inLocale =
    request.locale === undefined ? {} : { locale: request.locale };
  const { parts: storedSiteParts } = await readLayoutSettings(nextly, {
    settings,
  });
  // The components chosen per part, by the page and by the site, read as
  // this author: what the per-part rule asks of each, and its title. None
  // is read for a page and a site that choose no part on their own.
  const partFacts = await partComponentFacts(
    nextly,
    components,
    partIdsOf(request.parts, storedSiteParts),
    { ...asUser, ...inLocale, status: posture.status }
  );
  const partRegions = partRegionsOf(request.parts, storedSiteParts, partFacts);
  const focusedComponents = [
    ...new Set(partRegions.map(region => region.componentId)),
  ];
  const regionDefinitions = await publishedDefinitions(
    nextly,
    {
      collection: components,
      field: request.store.field,
      locale: request.locale,
    },
    [partRegions],
    { reading: asUser, limits: request.limits }
  );
  const reachable = reachableComponents(
    focusedComponents,
    regionDefinitions,
    request.limits
  );
  // Asked as this author of each component, each region's own component
  // first, so a deep header cannot crowd the footer's out of the bound.
  const componentDrafts = await pendingDrafts(
    nextly,
    components,
    draftsAskedOf(posture, [
      ...new Set([...focusedComponents, ...[...reachable.values()].flat()]),
    ]).slice(0, MAX_NESTED_DRAFT_READS),
    { ...asUser, ...inLocale }
  );
  const starter =
    focusedComponents.length === 0
      ? null
      : ((await request.starter?.()) ?? null);

  return {
    items: [],
    meta: {
      defaultLayout: null,
      defaultUnreadable: false,
      layoutsCollection: LAYOUTS_COLLECTION,
      canUpdateLayouts: false,
      more: false,
      matched: [],
      // A region has edits not live when ANY component it draws does: the
      // one it names, or one that component places, however deep.
      regionComponents: Object.fromEntries(
        focusedComponents.map((id): [string, RegionComponentFacts] => [
          id,
          {
            draftChangesNotLive: (reachable.get(id) ?? []).some(reached =>
              componentDrafts.has(reached)
            ),
            ...untouchedStarterFact(starter, id, regionDefinitions),
          },
        ])
      ),
      regionDefinitions,
      ...siteAnswer(storedSiteParts, partFacts),
      partComponents: Object.fromEntries(partFacts),
    },
  };
}

/** The ids the page and the site name for their parts, once each. */
function partIdsOf(
  page: LayoutChoicesRequest["parts"],
  site: StoredSiteParts
): string[] {
  return [
    ...new Set(
      [
        page?.header,
        page?.footer,
        site.noDefaultHeader === true ? null : site.defaultHeader,
        site.noDefaultFooter === true ? null : site.defaultFooter,
      ].filter((id): id is string => typeof id === "string" && id !== "")
    ),
  ];
}

/**
 * The regions the parts named on their own draw, whose PUBLISHED definitions
 * the canvas needs: each named component the caller may read and that is
 * published now. A part named but not published falls back by the rule, to a
 * default whose definitions are read beside it.
 */
function partRegionsOf(
  page: LayoutChoicesRequest["parts"],
  site: StoredSiteParts,
  facts: ReadonlyMap<string, PartComponentFacts>
): LayoutRegion[] {
  const named: [PagePart, string | null | undefined][] = [
    ["header", page?.header],
    ["footer", page?.footer],
    ["header", site.noDefaultHeader === true ? null : site.defaultHeader],
    ["footer", site.noDefaultFooter === true ? null : site.defaultFooter],
  ];
  const seen = new Set<string>();
  return named.flatMap(([area, id]) => {
    if (typeof id !== "string" || facts.get(id)?.published !== true) return [];
    const key = `${area}:${id}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ area, componentId: id }];
  });
}

/**
 * The site's own part defaults as this author is told them: a component they
 * cannot read is left out and marked, as an unreadable default set is.
 */
function siteAnswer(
  stored: StoredSiteParts,
  facts: ReadonlyMap<string, PartComponentFacts>
): Pick<LayoutChoicesResponse["meta"], "siteParts" | "sitePartsUnreadable"> {
  const unreadable: Partial<Record<PagePart, true>> = {};
  const readable = (part: PagePart, id: string | null | undefined) => {
    if (typeof id !== "string" || id === "") return null;
    if (facts.has(id)) return id;
    unreadable[part] = true;
    return null;
  };
  return {
    siteParts: {
      defaultHeader: readable("header", stored.defaultHeader),
      noDefaultHeader: stored.noDefaultHeader === true,
      defaultFooter: readable("footer", stored.defaultFooter),
      noDefaultFooter: stored.noDefaultFooter === true,
    },
    sitePartsUnreadable: unreadable,
  };
}

/**
 * The title and published state of each of `ids` the caller may read, in one
 * read. A caller who may not read components is told of none.
 */
async function partComponentFacts(
  nextly: LayoutChoicesDirectApi,
  components: string,
  ids: readonly string[],
  reading: AsUser & { locale?: string; status: ReadingPosture["status"] }
): Promise<Map<string, PartComponentFacts>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  let found: { items?: unknown };
  try {
    found = await nextly.find({
      collection: components,
      where: { id: { in: wanted } },
      ...reading,
      limit: wanted.length,
      depth: 0,
    });
  } catch (error) {
    if (NextlyError.isForbidden(error)) return new Map();
    throw error;
  }
  const facts = new Map<string, PartComponentFacts>();
  for (const row of rowsOf(found)) {
    const id = rowId(row);
    if (id === null) continue;
    facts.set(id, {
      title:
        typeof row.title === "string" && row.title.trim() !== ""
          ? row.title
          : id,
      published: row.status === "published",
    });
  }
  return facts;
}

/**
 * Whether component `id` is the site's untouched starter, judged by its
 * PUBLISHED definition as read for the canvas: what a visitor sees.
 */
function untouchedStarterFact(
  starter: StarterRecord | "made" | null,
  id: string,
  definitions: Readonly<Record<string, BlockDocument>>
): Pick<RegionComponentFacts, "untouchedStarter"> {
  if (starter === null || starter === "made") return {};
  const area = untouchedStarterArea(starter, id, definitions[id]);
  return area === null ? {} : { untouchedStarter: area };
}

/**
 * How many components a region's draft facts are asked of, nested ones
 * included. Each is a read by id, so the bound keeps a deep header from
 * costing a read per component it reaches; the first ones reached, the ones a
 * visitor sees first, are asked.
 */
const MAX_NESTED_DRAFT_READS = 25;

/**
 * Every component each region reaches, in the order reached: the one it names,
 * then those its definition places, and theirs, through the definitions read.
 */
function reachableComponents(
  tops: readonly string[],
  definitions: Readonly<Record<string, BlockDocument>>,
  limits: DocumentLimits
): Map<string, string[]> {
  const reached = new Map<string, string[]>();
  for (const top of tops) {
    const order: string[] = [top];
    const seen = new Set(order);
    for (let at = 0; at < order.length; at += 1) {
      const nodes = (definitions[order[at]] as { nodes?: unknown })?.nodes;
      if (!Array.isArray(nodes)) continue;
      for (const id of componentIdsIn(nodes, limits.maxNodes)) {
        if (seen.has(id)) continue;
        seen.add(id);
        order.push(id);
      }
    }
    reached.set(top, order);
  }
  return reached;
}

/** A row id is a string or a number, by dialect; anything else is no row. */
function rowId(row: Row): string | null {
  if (typeof row.id === "string" && row.id !== "") return row.id;
  if (typeof row.id === "number") return String(row.id);
  return null;
}

/**
 * Which of `ids` hold a pending working draft.
 *
 * One read by id each, because only a read by id overlays a working draft: a
 * list read returns the live row whatever its `status`. The callers hand this
 * a bounded set, never a list's worth of rows.
 */
async function pendingDrafts(
  nextly: LayoutChoicesDirectApi,
  collection: string,
  ids: readonly string[],
  // In the language being edited: a working draft is kept per language.
  reading: AsUser & { locale?: string }
): Promise<Set<string>> {
  const found = await Promise.all(
    ids.map(async id => {
      try {
        const row = await nextly.findByID({
          collection,
          id,
          ...reading,
          status: "all",
          draft: true,
          depth: 0,
        });
        return hasPendingDraft(row) ? id : null;
      } catch (error) {
        // A row the caller may not read says nothing about a draft. Any
        // other failure fails the request, so the editor offers to try again
        // rather than silently dropping a warning the author needed.
        if (NextlyError.isForbidden(error) || NextlyError.isNotFound(error)) {
          return null;
        }
        throw error;
      }
    })
  );
  return new Set(found.filter((id): id is string => id !== null));
}

/**
 * The PUBLISHED definitions the regions reach, nested ones included: each
 * drawing (one set's regions) discovered under its own bound, by the shared
 * discovery the Pages panel's template pictures use too.
 */
async function publishedDefinitions(
  nextly: LayoutChoicesDirectApi,
  store: { collection: string; field: string; locale: string | undefined },
  drawings: readonly (readonly LayoutRegion[])[],
  read: { reading: AsUser; limits: DocumentLimits }
): Promise<Record<string, BlockDocument>> {
  const documents = drawings
    .filter(regions => regions.length > 0)
    .map(regions => regionDocument(regions));
  // Each reading on its own, so the read is typed as the one it is.
  const { reading, limits } = read;
  return reading.overrideAccess
    ? publishedDefinitionsOf(nextly, store, documents, { reading, limits })
    : publishedDefinitionsOf(nextly, store, documents, { reading, limits });
}

/** An optional text parameter, where an empty value is none. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform(value => (value === "" ? undefined : value));

/**
 * The query the choices route accepts: the selected Layout, the language
 * being edited, a title search, and whether every set's picture is asked
 * for. Every one is optional.
 */
const choicesQuery = z.object({
  [LAYOUT_CHOICES_SELECTED_PARAM]: z
    .string()
    .trim()
    .min(1)
    .max(LAYOUT_ID_MAX)
    .optional(),
  [LAYOUT_CHOICES_LOCALE_PARAM]: optionalText(LAYOUT_LOCALE_MAX),
  [LAYOUT_CHOICES_SEARCH_PARAM]: optionalText(LAYOUT_SEARCH_MAX),
  // "1" or nothing: the one value the admin sends, so a typo is refused
  // rather than read as "no pictures".
  [LAYOUT_CHOICES_PICTURES_PARAM]: z.literal("1").optional(),
  [LAYOUT_CHOICES_DRAFTS_PARAM]: z.literal("1").optional(),
  [LAYOUT_CHOICES_PART_PARAMS.header]: optionalText(LAYOUT_ID_MAX),
  [LAYOUT_CHOICES_PART_PARAMS.footer]: optionalText(LAYOUT_ID_MAX),
});

/** What the request asks, as the route reads it. */
export interface LayoutChoicesQuery {
  readonly selected: string | null;
  readonly locale: string | undefined;
  readonly search: string | undefined;
  readonly pictures: boolean;
  readonly drafts: boolean;
  readonly parts: Readonly<Partial<Record<PagePart, string>>>;
}

/**
 * The request's query, parsed at the boundary. A value the route cannot take
 * is refused as a validation error naming the parameter, never echoing it.
 */
export function parseChoicesQuery(url: string | URL): LayoutChoicesQuery {
  const query = parseRouteQuery(
    url,
    [
      LAYOUT_CHOICES_SELECTED_PARAM,
      LAYOUT_CHOICES_LOCALE_PARAM,
      LAYOUT_CHOICES_SEARCH_PARAM,
      LAYOUT_CHOICES_PICTURES_PARAM,
      LAYOUT_CHOICES_DRAFTS_PARAM,
      LAYOUT_CHOICES_PART_PARAMS.header,
      LAYOUT_CHOICES_PART_PARAMS.footer,
    ],
    choicesQuery,
    "header & footer choices route"
  );
  return {
    selected: query[LAYOUT_CHOICES_SELECTED_PARAM] ?? null,
    locale: query[LAYOUT_CHOICES_LOCALE_PARAM],
    search: query[LAYOUT_CHOICES_SEARCH_PARAM],
    pictures: query[LAYOUT_CHOICES_PICTURES_PARAM] === "1",
    drafts: query[LAYOUT_CHOICES_DRAFTS_PARAM] === "1",
    parts: partsOfQuery(
      query[LAYOUT_CHOICES_PART_PARAMS.header],
      query[LAYOUT_CHOICES_PART_PARAMS.footer]
    ),
  };
}

/** The parts the query names, leaving out a part it names nothing for. */
function partsOfQuery(
  header: string | undefined,
  footer: string | undefined
): Partial<Record<PagePart, string>> {
  return {
    ...(header === undefined ? {} : { header }),
    ...(footer === undefined ? {} : { footer }),
  };
}

/**
 * How the choices answer the caller: as themselves, for whoever may read the
 * components the parts name (under the host's rename); the published
 * components alone, for someone who may only read a document the builder
 * opens, so the page they look at is drawn inside its header and footer as
 * on the site (`mayReadForBuilderDrawing`); or not at all.
 */
async function layoutChoicesAdmission(
  ctx: SiteStyleRouteContext,
  store: ComponentStore
): Promise<"own" | "drawing" | null> {
  if (ctx.caller === null) return null;
  const components =
    store.collection ??
    ctx.self.collections[COMPONENTS_SLUG] ??
    COMPONENTS_SLUG;
  if (await ctx.caller.can("read", components)) return "own";
  return (await mayReadForBuilderDrawing(ctx, store)) ? "drawing" : null;
}

/**
 * The route declaration: `read` on the components the parts name, as
 * resolved, or the drawing admission above, judged by the handler before anything is
 * read, with component definitions read from the store the plugin was told
 * about, under the bounds the published renderer draws with.
 */
export function layoutChoicesRoute(
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  limits: () => DocumentLimits = () => DEFAULT_LIMITS
): {
  method: "GET";
  checksAccess: true;
  path: string;
  handler: (
    req: Request,
    ctx: PluginRouteContext & SiteStyleRouteContext
  ) => Promise<Response>;
} {
  return {
    method: "GET",
    path: LAYOUT_CHOICES_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    handler: async (req, ctx) => {
      const admitted = await layoutChoicesAdmission(ctx, store);
      if (admitted === null) {
        throw NextlyError.forbidden({
          logContext: { reason: "layout-choices-need-reading-rights" },
        });
      }
      const query = {
        ...parseChoicesQuery(req.url),
        ...(admitted === "drawing" ? { forDrawing: true } : {}),
      };
      // The Direct API through the plugin SDK, resolved per request, as the
      // plugin's other paths resolve it.
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      return Response.json(
        await readLayoutChoices(ctx, await getCachedNextly(), {
          ...query,
          starter: () => starterRecordStore(ctx.db, ctx.dialect).read(),
          store,
          // Asked per request, as the renderer asks, so both read one answer.
          limits: limits(),
        })
      );
    },
  };
}

/**
 * Which collections hold the plugin's pages and templates, as this site
 * resolved them, and the name the header & footer sets were kept under.
 */
export function readPageCollection(
  ctx: Pick<PluginRouteContext, "self">
): PageCollectionResponse {
  return {
    pagesCollection: ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG,
    layoutsCollection: LAYOUTS_COLLECTION,
    templatesCollection: ctx.self.collections[TEMPLATES_SLUG] ?? TEMPLATES_SLUG,
  };
}

/**
 * The route declaration. Authenticated, with no permission of its own: the
 * answer is a slug every author's own forms already carry, and the picker
 * needs it before it knows whether to ask anything else.
 */
export function pageCollectionRoute(): {
  method: "GET";
  siteWide: false;
  path: string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: PAGE_COLLECTION_ROUTE_PATH,
    siteWide: false, // Acts on no site content; signing in is enough.
    handler: (_req, ctx) =>
      Promise.resolve(Response.json(readPageCollection(ctx))),
  };
}
