/**
 * The documents a route draws: the one an entry stores (composed into its
 * template where it has one), the components it embeds, read in one batched
 * and tagged read with drafts overlaid where the route may show them, and the
 * Layout regions a page is drawn inside.
 *
 * Reachable only from `next.ts`, because its reads go through
 * `nextly/runtime`: the package root stays usable with no CMS behind it.
 *
 * @module next-documents
 */
import {
  composeEntryContent,
  DOCUMENT_FORMAT_VERSION,
  regionDocument,
  type BlockDocument,
  type DefinitionsById,
  type LayoutRegion,
  type StoredPageParts,
} from "@nextlyhq/blocks-engine";
import {
  cachedFind,
  draftLanguage,
  entryIdTag,
  isDraftModeRequest,
  releaseBoundedRevalidate,
} from "nextly/runtime";
import type {
  ContentEntry,
  NextlyContentReader,
  RenderContext,
} from "nextly/runtime";

import {
  COMPONENT_DOCUMENT_FIELD,
  COMPONENT_TAG_COLLECTION,
  definitionsFor,
  EMPTY_DEFINITIONS,
  type ComponentSource,
} from "./component-source";
import { componentBatches, placementsOf } from "./context";
import type { ComponentPlacements, QueryBudget, ReadClaim } from "./context";
import {
  cappedLifetime,
  DEFAULT_LAYOUTS_COLLECTION,
  regionsFor,
  type BlocksLayoutsProvider,
  type LayoutRowReader,
} from "./next-layouts";
import type { BlocksPageConfig, EmbeddedDraftsGrant } from "./next-page-config";
import { readerFor } from "./next-readers";
import { effectiveLimits } from "./page-read-stages";

/** An empty page, for a field that exists and holds no document yet. */
export function emptyDocument(): BlockDocument {
  return { formatVersion: DOCUMENT_FORMAT_VERSION, kind: "page", nodes: [] };
}

/**
 * Each entry's drawn document, by the field it is read from, composed once
 * per entry the route resolved: its metadata, its list's pages and its render
 * are asked of the same entry, and so of one composition.
 */
const DRAWN_DOCUMENTS = new WeakMap<ContentEntry, Map<string, BlockDocument>>();

/**
 * The document a route draws `entry` with: what `field` stores, with the
 * entry's own blocks content composed into a template's Entry content block.
 *
 * Read from the entry as the route read it, with the public's access, so a
 * field the public may not read is absent and draws nothing, and nothing of
 * it reaches the page. A page that is no template is drawn as it is stored.
 * Composed before anything reads the page, so the entry's blocks are drawn,
 * styled, bound, paged and described with the template's, as one document.
 * Reads nothing itself: it is the entry the route already holds.
 */
export function drawnDocumentOf(
  entry: ContentEntry,
  field: string,
  context: RenderContext,
  config: BlocksPageConfig
): BlockDocument {
  let byField = DRAWN_DOCUMENTS.get(entry);
  const kept = byField?.get(field);
  if (kept !== undefined) return kept;
  const document = composedFor(entry, field, context, config);
  if (byField === undefined) {
    byField = new Map();
    DRAWN_DOCUMENTS.set(entry, byField);
  }
  byField.set(field, document);
  return document;
}

/**
 * The document a route draws `entry` with, composed under the page's own
 * limits, so the entry's blocks are cut where the page is; given the
 * definitions of the components the page places, the template is charged
 * what it draws once they are expanded, so every instance still resolves.
 */
function composedFor(
  entry: ContentEntry,
  field: string,
  context: RenderContext,
  config: BlocksPageConfig,
  definitions?: DefinitionsById
): BlockDocument {
  const { maxNodes, maxDepth } = effectiveLimits(config);
  return composeEntryContent(readDocument(entry, field, context), {
    valueOf: name => entry[name],
    maxNodes,
    maxDepth,
    ...(definitions === undefined ? {} : { definitions }),
  });
}

/**
 * The drawn document fitted to the definitions read for it (`composedFor`),
 * for `readPageInputs`' `fit`: the page as first drawn where it places no
 * component, so nothing is composed twice for a page that need not be.
 */
export function fittedFor(
  entry: ContentEntry,
  field: string,
  context: RenderContext,
  config: BlocksPageConfig
): (definitions: DefinitionsById) => BlockDocument {
  return definitions =>
    definitions.size === 0
      ? drawnDocumentOf(entry, field, context, config)
      : composedFor(entry, field, context, config, definitions);
}

/**
 * The document stored at `field`, or an empty page.
 *
 * The two nothing-cases are deliberately NOT treated alike. A field absent from
 * the row is a wiring mistake — a typo, or a route pointed at a collection that
 * has no such field — and it can only ever render blank, so it throws naming
 * both the field and the collection. A field present and null is an entry
 * nobody has authored yet, which is ordinary, and renders empty.
 *
 * Anything else goes to the renderer as-is rather than being inspected here:
 * the renderer already repairs a malformed document forgivingly, and a second
 * opinion about shape in front of it could only disagree with the first.
 */
function readDocument(
  entry: ContentEntry,
  field: string,
  context: RenderContext
): BlockDocument {
  if (!(field in entry)) {
    throw new Error(
      `createBlocksPage: no field "${field}" on an entry from "${context.collection}". ` +
        "Name the field that holds the block document."
    );
  }
  const value = entry[field];
  if (value === null || value === undefined) return emptyDocument();
  return value as BlockDocument;
}

/**
 * The route's component source: one batched, tagged, posture-carrying read.
 *
 * TAGGED PER ID and never with the collection tag. `nextlyTags` always
 * prepends it, so using it here would make publishing any component rebuild
 * every page on the site that embeds any component at all — the exact opposite
 * of what a component store is for. The id tags attach to the PAGE's cache
 * entry because this read happens inside the page's render, so one component
 * publish invalidates exactly the pages that embedded it.
 *
 * The identity channels are cleared and the scope is the route's, for the
 * reasons `mediaResolver` clears them: `mergeConfig` spreads the reader's
 * defaults UNDER the call, so an omitted `user` or `req` restores whatever
 * identity the instance was booted with — on a read this route performs for an
 * anonymous visitor, into a page that is then cached. And the lifecycle scope
 * is the entry read's, not a second opinion: a route serving published content
 * must not inline a draft component, and a preview route must.
 *
 * The row is handed over WHOLE and unjudged. Whether that field holds a
 * readable component document is the pipeline's question, and it answers it
 * with reasons a store cannot: an id present with an unreadable value is a
 * definition somebody published and cannot be read, and an id absent is one
 * nobody published.
 */
export function componentSource(
  config: BlocksPageConfig,
  reader: NextlyContentReader,
  budget: QueryBudget,
  locale: string | undefined,
  /**
   * The embedded drafts this render may draw (`embeddedDraftsFor`), asked
   * only once the page turns out to place a component. Without it, the
   * route's own configuration answers, as before.
   */
  drafts: () => Promise<EmbeddedDrafts> = () =>
    Promise.resolve(configuredDrafts(config))
): ComponentSource {
  if (config.resolveComponents) {
    const custom = config.resolveComponents;
    // Charged like every other read on this path, for the reason
    // `mediaResolver` charges a host's own resolver: a site's source is the
    // one most likely to be database- or network-backed, and exempting it
    // bounds the reader we wrote while leaving unbounded the one a site
    // supplies. A nested chain asks it once per level, so an uncharged source
    // is `MAX_COMPOSED_DEPTH` unbounded reads on a route that stated a limit.
    return async (ids, placements) =>
      budget.take({
        ...COMPONENT_CLAIM,
        nodeIds: placementsOf(ids, placements),
      })
        ? await custom(ids)
        : EMPTY_DEFINITIONS;
  }
  const collection = config.componentCollection ?? COMPONENT_TAG_COLLECTION;
  const field = config.componentField ?? COMPONENT_DOCUMENT_FIELD;
  const status = embeddedStatus(config);

  return async (ids: readonly string[], placements) => {
    // Dropped before anything is built from them, not repaired. `entryIdTag`
    // refuses a blank segment by THROWING — correctly, because a bare
    // `nextly:components:id:` tag would over-invalidate — and a stored
    // `componentId` of `"   "` is a nonempty string that `componentIdsIn`
    // reports as a reference. Left in, one malformed instance takes the whole
    // page down before a block boundary exists to contain it; left out, it is
    // an id nobody supplied a definition for, which is exactly what it is.
    const wanted = usableIds(ids);
    if (wanted.length === 0) return EMPTY_DEFINITIONS;

    const found = new Map<string, BlockDocument>();
    const embedded = await drafts();
    if (embedded.kind === "all") {
      return await readDraftDefinitions(wanted, {
        reader,
        collection,
        field,
        locale,
        budget,
        placements,
      });
    }
    // One claim per query, by the batches every count of component reads
    // takes (`componentBatches`); charging nothing would leave the read on
    // this path that grows with the page unbounded.
    for (const chunk of componentBatches(wanted, budget, placements)) {
      const page = await readRowsChunk(chunk, {
        reader,
        collection,
        status,
        locale,
        cacheScope: config.cacheScope,
        keyName: "nextly-components",
      });
      for (const [id, document] of definitionsById(page.items, field)) {
        found.set(id, document);
      }
    }
    if (embedded.kind === "granted") {
      // The drafts the preview may show, over the published definitions:
      // an id whose draft it may not show keeps the published one read above.
      const allowed = await allowedIds(
        wanted,
        collection,
        embedded.grant,
        budget
      );
      if (allowed.length > 0) {
        const drafted = await readDraftDefinitions(allowed, {
          reader,
          collection,
          field,
          locale: embedded.locale ?? locale,
          budget,
          placements,
          fieldAccessAs: embedded.readAs,
        });
        for (const [id, document] of drafted) found.set(id, document);
      }
    }
    return found;
  };
}

/** Distinct ids with something in them; see `componentSource` for why. */
export function usableIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].filter(id => id.trim().length > 0);
}

/**
 * The lifecycle scope a route reads what its page EMBEDS at: the components it
 * places and the Layout it is drawn inside. The entry read's own scope, not a
 * second opinion.
 */
function embeddedStatus(
  config: BlocksPageConfig
): "published" | "draft" | "all" {
  return config.status ?? (config.draft === true ? "all" : "published");
}

/**
 * Whether this route may surface PENDING edits of what its page embeds.
 *
 * One answer for components and Layouts alike, so a preview never draws a
 * draft header around a page whose draft components it refused, or the
 * reverse.
 */
function overlaysDrafts(config: BlocksPageConfig): boolean {
  const status = embeddedStatus(config);
  // Whether this route may surface a component's PENDING edits.
  //
  // Both halves are load-bearing, and both are about what this read can
  // HONESTLY promise.
  //
  // Only the LITERAL `draft` counts. A per-path `draft` function answers about
  // the one entry a visitor asked for and says nothing about the components
  // inside it, so a route whose gate is such a function keeps reading published
  // definitions rather than inheriting a grant that was never about them.
  //
  // And the scope must be the unnarrowed one. `findByID` accepts no `status`,
  // and under `overrideAccess` an absent status is no filter at all, so the
  // per-id read cannot express a lifecycle scope and falls back to the live row
  // when no pending snapshot exists. A route that named `status: "draft"` would
  // then receive a PUBLISHED component it had excluded. Which states are public
  // is the workflow's question, answered in the query service, so this narrows
  // by declining the per-id route rather than by re-deciding that rule here —
  // `status: "all"` is the only scope that excludes nothing and can therefore
  // be served by an unfiltered read.
  return config.draft === true && status === "all";
}

/**
 * Which drafts of what a page embeds one render may draw.
 *
 * - `all`: a route that serves drafts outright (`draft: true`), as before.
 * - `granted`: a preview whose link was minted to show them, for the entry
 *   drawn: each embedded document's draft only where the grant allows it.
 * - `published`: every other request, a shared preview link's among them.
 */
export type EmbeddedDrafts =
  | { readonly kind: "published" }
  | { readonly kind: "all" }
  | {
      readonly kind: "granted";
      readonly grant: EmbeddedDraftsGrant;
      /** The person who made the link, whose field rules each draft is read by. */
      readonly readAs: SharerIdentity;
      /** The language the grant was decided in, which each draft is read in. */
      readonly locale?: string;
    };

/**
 * Whose field-level read rules a read is judged by, as the reader names it:
 * the sharer of a preview, never the requester.
 */
type SharerIdentity = NonNullable<
  Parameters<NextlyContentReader["findByID"]>[0]["fieldAccessUser"]
>;

const PUBLISHED_ONLY: EmbeddedDrafts = { kind: "published" };
const ALL_DRAFTS: EmbeddedDrafts = { kind: "all" };

/** What the route's configuration alone says, with no request asked. */
function configuredDrafts(config: BlocksPageConfig): EmbeddedDrafts {
  return overlaysDrafts(config) ? ALL_DRAFTS : PUBLISHED_ONLY;
}

/**
 * Each entry's answer, so one render's component and Layout reads ask the
 * route's draft gate once between them.
 */
const EMBEDDED_DRAFTS = new WeakMap<ContentEntry, Promise<EmbeddedDrafts>>();

/**
 * The embedded drafts the render of `entry` may draw.
 *
 * A route whose draft gate is a FUNCTION (a preview gate) draws them only
 * where that gate, asked again for this request, grants the very entry being
 * drawn AND carries an embedded-drafts grant, which a preview link carries
 * only when it was minted to show them. Asked only on a draft-mode request,
 * which a preview link turns on as it opens: any other visit reads no cookie,
 * so a public page stays static and draws what it embeds published.
 *
 * The draft reads it unlocks stay uncached (`readDraftRows`), and the
 * published reads beside them keep their cache entries, so no draft reaches a
 * cache another visitor is served from.
 */
export function embeddedDraftsFor(
  config: BlocksPageConfig,
  entry: ContentEntry,
  context: RenderContext
): Promise<EmbeddedDrafts> {
  const kept = EMBEDDED_DRAFTS.get(entry);
  if (kept !== undefined) return kept;
  const asked = askedDrafts(config, entry, context);
  EMBEDDED_DRAFTS.set(entry, asked);
  return asked;
}

async function askedDrafts(
  config: BlocksPageConfig,
  entry: ContentEntry,
  context: RenderContext
): Promise<EmbeddedDrafts> {
  const configured = configuredDrafts(config);
  const gate = config.draft;
  if (configured.kind === "all" || typeof gate !== "function") {
    return configured;
  }
  // A route scoped to drafts only would be handed a published row by the
  // per-id draft read where no draft exists (see `overlaysDrafts`).
  if (config.status === "draft") return PUBLISHED_ONLY;
  if (!(await isDraftModeRequest())) return PUBLISHED_ONLY;
  const answer: unknown = await gate({
    collection: context.collection,
    slug: context.slug,
    ...(context.locale === undefined ? {} : { locale: context.locale }),
  });
  const granted = embeddedGrantOf(answer, entry.id, context.locale);
  return granted === undefined
    ? PUBLISHED_ONLY
    : { kind: "granted", ...granted };
}

/**
 * The embedded-drafts grant a draft gate answered, when it answered for the
 * entry being drawn. Read as runtime input: the gate is a site's own code,
 * and its declared type is no guarantee.
 */
function embeddedGrantOf(
  answer: unknown,
  entryId: unknown,
  /** The language the page is drawn in, or undefined where its route names none. */
  routed: string | undefined
):
  | { grant: EmbeddedDraftsGrant; readAs: SharerIdentity; locale?: string }
  | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const granted = answer as {
    entryId?: unknown;
    readAs?: unknown;
    embeddedDrafts?: unknown;
  };
  // The grant names ONE entry; a page drawn from another row, which the
  // route reaches through its published fall-through, is not it.
  if (typeof granted.entryId !== "string" || granted.entryId !== entryId) {
    return undefined;
  }
  // No sharer, no draft: a draft read with nobody's field rules would show
  // every field, whatever the person who made the link may see.
  const readAs = granted.readAs;
  if (typeof readAs !== "object" || readAs === null) return undefined;
  // Decided in another language than the page's: what it embeds is drawn
  // published, as the page is.
  const language = draftLanguage(answer, routed);
  if (language === null) return undefined;
  const embedded = granted.embeddedDrafts;
  if (typeof embedded !== "object" || embedded === null) return undefined;
  const allows = (embedded as { allows?: unknown }).allows;
  return typeof allows === "function"
    ? {
        grant: embedded as EmbeddedDraftsGrant,
        readAs: readAs as SharerIdentity,
        ...language,
      }
    : undefined;
}

/**
 * The ids whose drafts the grant allows, asked one at a time: each answer
 * reads the sharer's access, so each is charged to the page's allowance like
 * any other read, and none is asked once it is spent. An id not asked is
 * drawn published.
 */
async function allowedIds(
  wanted: readonly string[],
  collection: string,
  grant: EmbeddedDraftsGrant,
  budget: QueryBudget
): Promise<string[]> {
  const allowed: string[] = [];
  for (const id of wanted) {
    if (!budget.take(COMPONENT_CLAIM)) break;
    if ((await grant.allows(collection, id)) === true) allowed.push(id);
  }
  return allowed;
}

/**
 * The route's reads for a page's header and footer: the rows for some ids of
 * one collection, at the posture the route reads what its page embeds, tagged
 * per id and never with the collection. Read once for the header & footer
 * sets (`id` and `areas`, all a region needs) and once for the components a
 * page or the site names for a part (`id` alone: whether it is there to draw
 * at this posture).
 *
 * The component read's machinery, not a copy of it: the same batched, cached,
 * release-bounded read on a published route, and the same uncached per-id
 * draft read on a route that overlays drafts.
 */
function regionRowReader(
  config: BlocksPageConfig,
  read: {
    readonly collection: string;
    readonly keyName: string;
    readonly select: Record<string, boolean>;
  },
  reader: NextlyContentReader,
  budget: QueryBudget,
  locale: string | undefined,
  drafts: () => Promise<EmbeddedDrafts>
): LayoutRowReader {
  const { collection, keyName, select } = read;
  const status = embeddedStatus(config);
  return async (ids, options) => {
    const wanted = usableIds(ids);
    if (wanted.length === 0) return [];
    const embedded = await drafts();
    if (embedded.kind === "all") {
      return await readDraftRows(wanted, {
        reader,
        collection,
        locale,
        budget,
        // Depth zero, as on the published read below.
        depth: 0,
      });
    }
    if (!budget.take(COMPONENT_CLAIM)) return [];
    const found = await readRowsChunk(wanted, {
      reader,
      collection,
      status,
      locale,
      cacheScope: config.cacheScope,
      // A capped read is its own entry, so the cap reaches only the pages
      // whose answer it gives.
      keyName:
        options?.maxLifetime === undefined
          ? keyName
          : `${keyName}:${String(options.maxLifetime)}`,
      select,
      // Depth zero: a region needs only the component ids `areas` stores, and
      // the components are read once more, at the route's posture, by the
      // component read. A populated read would load them, and whatever they
      // relate to, for nothing.
      depth: 0,
      ...(options?.maxLifetime === undefined
        ? {}
        : { maxLifetime: options.maxLifetime }),
    });
    if (embedded.kind !== "granted") return found.items;
    // The drafts the preview may show, in place of their published rows;
    // every other row stays as published.
    const allowed = await allowedIds(
      wanted,
      collection,
      embedded.grant,
      budget
    );
    if (allowed.length === 0) return found.items;
    const drafted = await readDraftRows(allowed, {
      reader,
      collection,
      locale: embedded.locale ?? locale,
      budget,
      depth: 0,
      fieldAccessAs: embedded.readAs,
    });
    const byId = new Map(drafted.map(row => [row.id, row]));
    return [
      ...found.items.map(row => byId.get(row.id) ?? row),
      // A row with a draft and no published row yet.
      ...drafted.filter(
        row => !found.items.some(published => published.id === row.id)
      ),
    ];
  };
}

/**
 * How many definitions one query may ask for.
 *
 * The smaller of two caps that are enforced elsewhere and silent when crossed.
 * Nextly clamps a collection query to 500 rows (`PAGINATION_DEFAULTS.maxLimit`),
 * so a larger `limit` returns a SUBSET and the components missing from it are
 * reported as though nobody had published them. Next drops cache tags past
 * `NEXT_CACHE_TAG_MAX_ITEMS`, 128 in the version this package builds against,
 * so a component whose tag was dropped is never invalidated by its own publish
 * and stays stale until some unrelated write busts the entry.
 *
 * 128 satisfies both. A page embedding more components than that costs one
 * extra query per 128, which is the honest price of staying invalidatable.
 */

/** What a read of components or Layout rows claims as. */
const COMPONENT_CLAIM: ReadClaim = { kind: "component" };

/**
 * The definitions a DRAFT-mode route reads, one query per component.
 *
 * PER ID because that is the only shape the working draft is reachable in. The
 * overlay is applied in `collection-query-service.getEntry`; the list path has
 * no equivalent, so a batched `find` returns the LIVE row however wide its
 * `status` — `status: "all"` widens which rows match and never reaches a
 * pending edit. A route previewing an edit would then draw the last published
 * component, and the form and the picture beside it would disagree about the
 * document the author is looking at.
 *
 * UNCACHED, for the reason `resolve-content` gives for never caching a draft
 * entry read: a working draft changes on every save while cache tags are burst
 * by writes to the LIVE row, so a cached draft shows an editor their previous
 * save and calls it a preview. That also means there is no tag or key to get
 * right here — the staleness a key could not fix is the whole objection.
 *
 * The price is one query per component instead of one per page, and it is paid
 * ONLY here. Draft mode is the editor iframe: one author, one request, no
 * shared cache entry to protect. The published path serves every visitor and
 * keeps its batch, which is what the `overlayDrafts` gate above is for.
 *
 * `draft: true` is an opt-in the service still gates on an update-capability
 * probe, which `overrideAccess` satisfies — the same trust the batched read
 * already carries, and the same identity channels cleared for the same reason.
 */
async function readDraftDefinitions(
  wanted: readonly string[],
  args: {
    reader: NextlyContentReader;
    collection: string;
    field: string;
    locale: string | undefined;
    budget: QueryBudget;
    /** Who asks for each id, named unread when its read is refused. */
    placements: ComponentPlacements | undefined;
    /** Whose field rules the drafts are read by; see `readDraftRows`. */
    fieldAccessAs?: SharerIdentity;
  }
): Promise<DefinitionsById> {
  const { field, placements, ...rest } = args;
  // Through the SAME reader the batched path uses, so a row is judged readable
  // by one rule. A second unwrapping here is how the two paths would come to
  // disagree about which stored value counts as a definition.
  return definitionsById(
    await readDraftRows(wanted, {
      ...rest,
      // Each id's own read, refused, names the placements asking for it and
      // every later id's, since a refusal ends the reads.
      claimAt: at => ({
        ...COMPONENT_CLAIM,
        nodeIds: placementsOf(wanted.slice(at), placements),
      }),
    }),
    field
  );
}

/**
 * The working-draft rows for `wanted`, one uncached query per id.
 *
 * The per-id half of {@link readDraftDefinitions}, kept apart so the Layout
 * read on a draft route takes the same path, at the same price and with the
 * same identity channels cleared, as the component read beside it.
 */
async function readDraftRows(
  wanted: readonly string[],
  args: {
    reader: NextlyContentReader;
    collection: string;
    locale: string | undefined;
    budget: QueryBudget;
    /** Relationship depth, for a read that needs only the ids it stores. */
    depth?: number;
    /** The claim the read of the id at `at` is made with; unnamed if none. */
    claimAt?: (at: number) => ReadClaim;
    /**
     * Whose field-level read rules each draft is judged by: a preview's
     * sharer, so a field they may not read stays out of what their link
     * shows. Beside the request rather than as it, which stays anonymous to
     * every hook, as the page's own draft read keeps it.
     */
    fieldAccessAs?: SharerIdentity;
  }
): Promise<Record<string, unknown>[]> {
  const { reader, collection, locale, budget, depth, fieldAccessAs } = args;
  const rows: Record<string, unknown>[] = [];
  for (const [at, id] of wanted.entries()) {
    // One claim per QUERY, exactly as the batched path charges. Here that is
    // one per row, which is the honest price of this read rather than a
    // penalty: a page whose reads outrun the allowance stops fetching and the
    // remainder resolve as missing, with a marker, instead of the route
    // issuing unbounded reads.
    if (!budget.take(args.claimAt?.(at))) break;
    const row = await reader.findByID({
      collection,
      id,
      draft: true,
      overrideAccess: true,
      disableErrors: true,
      user: undefined,
      req: undefined,
      ...(locale ? { locale } : {}),
      ...(depth === undefined ? {} : { depth }),
      ...(fieldAccessAs === undefined
        ? {}
        : { fieldAccessUser: fieldAccessAs, enforceFieldAccess: true }),
    });
    if (row !== null && row !== undefined) rows.push(row);
  }
  return rows;
}

/**
 * One batched, tagged, posture-carrying read of at most a full chunk.
 *
 * Shared by the component read and the Layout read, which ask the same
 * question of different collections: these ids, at the route's posture, tagged
 * per id. `keyName` keeps their cache entries apart, and `select` narrows a
 * read that needs only some columns.
 */
async function readRowsChunk(
  wanted: readonly string[],
  args: {
    reader: NextlyContentReader;
    collection: string;
    status: "published" | "draft" | "all";
    locale: string | undefined;
    cacheScope: string | undefined;
    keyName: string;
    select?: Record<string, boolean>;
    /** A cap, in seconds, on top of the release bound. */
    maxLifetime?: number;
    /** Relationship depth, for a read that needs only the ids it stores. */
    depth?: number;
  }
): Promise<{ items: Record<string, unknown>[] }> {
  const {
    reader,
    collection,
    status,
    locale,
    cacheScope,
    keyName,
    select,
    maxLifetime,
    depth,
  } = args;
  // How long this read may live, bounded by the next scheduled release —
  // asked for the reason `release-cache-window` states about the two callers
  // it already had: a release member names a scope, and a bound applied to
  // some cached reads and not others leaves the unwired one serving its
  // pre-release content. This is a third such read, so it is a third place
  // that has to ask.
  //
  // Without it the entry is created with `revalidate: false`, so at the
  // release instant the page read around it refreshes while this one stays a
  // cache hit — and the page keeps drawing the pre-release component until
  // some unrelated write happens to bust its id tag.
  const release = await releaseBoundedRevalidate(undefined);
  const revalidate =
    maxLifetime === undefined ? release : cappedLifetime(release, maxLifetime);
  return await cachedFind(
    async () =>
      await reader.find({
        collection,
        where: { id: { in: [...wanted] } },
        limit: wanted.length,
        status,
        overrideAccess: true,
        disableErrors: true,
        user: undefined,
        req: undefined,
        ...(locale ? { locale } : {}),
        ...(select === undefined ? {} : { select }),
        ...(depth === undefined ? {} : { depth }),
      }),
    {
      tags: wanted.map(id => entryIdTag(collection, id)),
      keyParts: [
        keyName,
        collection,
        status,
        locale ?? "",
        // The tenant discriminator, exactly as `resolveContent` keys its own
        // read. Two deployments pointed at different databases ask for the
        // same component ids under the same collection, status and locale —
        // so without this the first to warm the entry serves its definitions
        // to the other's pages.
        cacheScope ?? "",
        // Sorted, so two pages embedding the same components in a different
        // order share one entry rather than filling two with one answer.
        ...[...wanted].sort(),
      ],
      revalidate,
    }
  );
}

/**
 * A host's component source as the rows a part's availability read returns:
 * one per id it supplies a definition for. Its own lifetime rules apply, so a
 * bounded read's lifetime is not handed to it.
 */
function hostComponentRows(source: ComponentSource): LayoutRowReader {
  return async ids => [...(await source(ids)).keys()].map(id => ({ id }));
}

/** The rows a batched read returned, keyed by id, with the block field taken. */
function definitionsById(
  items: readonly Record<string, unknown>[],
  field: string
): DefinitionsById {
  const found = new Map<string, BlockDocument>();
  for (const item of items) {
    const id = item.id;
    if (typeof id !== "string") continue;
    // Whatever the field held. A row present with an unusable value is what
    // lets the pipeline say `unreadable` rather than `missing`, so nothing is
    // filtered out here.
    found.set(id, item[field] as BlockDocument);
  }
  return found;
}

/**
 * The regions a page is drawn inside, and the components they draw: none when
 * the route draws no Layout.
 *
 * The regions' components come through the page's own source, so they are
 * read at the page's posture and locale, tagged by id, and charged to the
 * same budget.
 */
export async function layoutRegions(args: {
  config: BlocksPageConfig;
  provider: BlocksLayoutsProvider | undefined;
  entry: ContentEntry;
  locale: string | undefined;
  budget: QueryBudget;
  /** As for {@link componentSource}: the embedded drafts this render may draw. */
  drafts?: () => Promise<EmbeddedDrafts>;
  /** The site frame's own choice of parts, in place of the entry's (`regionsFor`). */
  parts?: StoredPageParts;
}): Promise<{
  regions: readonly LayoutRegion[];
  regionDefinitions: DefinitionsById;
}> {
  const { config, provider, entry, locale, budget } = args;
  const drafts =
    args.drafts ?? (() => Promise.resolve(configuredDrafts(config)));
  if (provider === undefined) {
    return { regions: [], regionDefinitions: EMPTY_DEFINITIONS };
  }
  const regions = await regionsFor({
    provider,
    entry,
    ...(args.parts === undefined ? {} : { parts: args.parts }),
    readRows: regionRowReader(
      config,
      {
        collection: provider.collection ?? DEFAULT_LAYOUTS_COLLECTION,
        keyName: "nextly-layouts",
        select: { id: true, areas: true },
      },
      readerFor(config),
      budget,
      locale,
      drafts
    ),
    // The components a page or the site names for its header or footer, so
    // one that is not there to draw at this posture falls back as the rule
    // says. Asked of the same source the regions are drawn from: a host's own
    // `resolveComponents`, which owns its posture and tags and is never
    // bypassed for the collection, or else the collection, reading ids only.
    readComponents:
      config.resolveComponents === undefined
        ? regionRowReader(
            config,
            {
              collection:
                config.componentCollection ?? COMPONENT_TAG_COLLECTION,
              keyName: "nextly-part-components",
              select: { id: true },
            },
            readerFor(config),
            budget,
            locale,
            drafts
          )
        : hostComponentRows(
            componentSource(config, readerFor(config), budget, locale, drafts)
          ),
    budget,
    cacheScope: config.cacheScope,
  });
  const regionDefinitions =
    regions.length === 0
      ? EMPTY_DEFINITIONS
      : await definitionsFor(
          regionDocument(regions),
          componentSource(config, readerFor(config), budget, locale, drafts),
          effectiveLimits(config)
        );
  return { regions, regionDefinitions };
}
