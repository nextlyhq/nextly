/**
 * `GET /templates/entry-designs?collection=<slug>`: the own designs of one
 * collection's entries, with the collection's template and names, for the
 * admin surfaces that show them (the entry's Design section, the entry list's
 * Design column, the template's own designs and its delete dialog). Asked
 * with `&entry=<id>` beside the collection, it answers that entry's own
 * design alone, which is how a surface asks whether an entry has one: the
 * list is capped, so its absence from the list says nothing. Asked with
 * `&entries=<id>,<id>`, it answers the own designs of those entries alone,
 * which is how the entry list's Design column marks the rows on its screen
 * whose designs lie past the capped list. Asked with
 * `?template=<id>` instead, it answers for the collection that template is
 * about, or, for an entry's own design, for that entry alone, which is how a
 * template's own screens find it.
 *
 * ## Read as the caller
 *
 * Each read is the caller's own, through core's read access, so a caller sees
 * only the templates they may read. Two questions come first, before anything
 * is read: whether the caller may read the collection, and whether they may
 * read templates. A caller refused either is answered an empty list and no
 * template, with `templateReadable` false, which says nothing of what is
 * stored. Those are questions about the collection and the templates, not
 * about entries: a collection whose read rule filters its rows lets a caller
 * read some entries and not others, and an own design names its entry, its
 * title that entry's title when it was given. So the own designs found are
 * kept only where the caller may read their entries, asked of the collection
 * in one read as the caller for each page of own designs.
 *
 * ## Read page by page
 *
 * Which own designs survive that filter is known only after the rows are
 * read, so the newest {@link ENTRY_DESIGNS_MAX} rows may hold few the caller
 * may read, or none, while older ones hold many. The rows are therefore read a
 * page of {@link ENTRY_DESIGNS_MAX} at a time, each page filtered as above,
 * until the list holds {@link ENTRY_DESIGNS_MAX} own designs or the rows run
 * out. A collection whose own designs fill
 * {@link ENTRY_DESIGNS_SCAN_PAGES} pages stops there, and so does a list cut
 * at its bound with rows still unread: both answer `meta.hasNext`, which the
 * surfaces read as "more may exist", never as the whole list.
 *
 * ## Three queries
 *
 * The collection's template is the one row naming the collection, read in
 * the same query as its alternates, the rows naming it as `alternateOf`; its
 * own designs are the rows naming it as their entry's collection, an indexed
 * field, newest edit first, a page of {@link ENTRY_DESIGNS_MAX} at a time, or
 * the rows holding the unique keys of the entries asked about, in one read;
 * and, for each page, the entries those name that the caller may read, by
 * id. Each selects only the columns it needs. Whether the caller may pick the
 * asked entry's template, which reads that entry, is asked only where the
 * collection has a default for a pick to fall back to.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/entry-designs-route
 */
import type { BlockDocument, DocumentLimits } from "@nextlyhq/blocks-engine";
import {
  getCachedNextly,
  mayWriteEntry,
  publicAddressOf,
  respondList,
  typesWithoutAddress,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { claimKey, pathOf, servedAddress } from "../address-claims/claim-key";
import {
  committedClaims,
  storedKey,
  type Claims,
  type Holder,
} from "../address-claims/claim-store";
import {
  ENTRY_SLUG_FIELD,
  entryAddresses,
  NO_ADDRESS,
  servedAt,
} from "../address-claims/entry-claims";
import { claimLocales } from "../address-claims/page-claims";
import { labelOf, pluralLabelOf } from "../collection-labels";
import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { COMPONENTS_SLUG } from "../collections/components";
import {
  entryDesignKey,
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
} from "../collections/templates";
import { readOrNull } from "../composition-route-kit";
import { readingAsUser, type ComponentStore } from "../library-route";
import type { PageBuilderContentDirectApi } from "../page-content";
import { publishedDefinitionsOf } from "../published-definitions";
import { parseRouteQuery } from "../route-query";

import {
  collectionHasPages,
  isSiteType,
  servedBySiteAmong,
  type AddresslessType,
} from "./collection-pages";
import { isAlternate, templateCollectionOf } from "./entry-designs";
import {
  ENTRY_DESIGNS_ENTRIES_MAX,
  ENTRY_DESIGNS_MAX,
  ENTRY_DESIGNS_PARAMS,
  ENTRY_DESIGNS_ROUTE_PATH,
  type CollectionTemplate,
  type EntryDesignItem,
  type EntryFrame,
  type EntryDesignsResponse,
  type TemplateState,
} from "./entry-designs-contract";
import { frameDocumentOf } from "./entry-frame";
import { readEntryFrame } from "./entry-frame-read";
import { addressSegments } from "./template-addresses";
import {
  COLLECTION_TEMPLATES_PAGE,
  templateCollectionProblem,
  type TemplateGuardSetup,
} from "./template-guard";
import {
  PICK_ENTRY_FIELD,
  PICK_TEMPLATE_FIELD,
} from "./template-picks-contract";
import { servedAddressOf, TEMPLATE_ADDRESS_FIELD } from "./template-routing";

/**
 * The filter the Direct API's `find` takes, as the plugin SDK's own handle
 * types it: derived from the SDK's surface rather than imported from core.
 */
type FindWhere = NonNullable<
  Parameters<Awaited<ReturnType<typeof getCachedNextly>>["find"]>[0]["where"]
>;
/**
 * The most pages of own design rows one read goes through looking for those
 * the caller may read: {@link ENTRY_DESIGNS_MAX} rows each. Own designs are the
 * exception in a collection, so a collection past this many is far outside
 * what the surfaces are for, and the read stops rather than walk every row of
 * it; `meta.hasNext` then says the list is not the whole.
 */
export const ENTRY_DESIGNS_SCAN_PAGES = 10;

/** One slug or id as a query carries it. */
const QUERY_ID = z.string().trim().min(1).max(512);

/**
 * Entry ids as a query carries them: comma-separated, each trimmed, blanks
 * dropped and repeats folded, so `a,,a, b` names two entries. At least one
 * and at most {@link ENTRY_DESIGNS_ENTRIES_MAX}: more is refused rather than
 * cut, since a cut list answers for entries other than the ones asked about.
 */
const QUERY_IDS = z
  .string()
  .transform(value => [
    ...new Set(
      value
        .split(",")
        .map(id => id.trim())
        .filter(id => id !== "")
    ),
  ])
  .pipe(z.array(QUERY_ID).min(1).max(ENTRY_DESIGNS_ENTRIES_MAX));

/**
 * The route's query: the collection whose own designs are listed, with one
 * of its entries, or some of them, to answer for alone, or a template whose
 * collection is meant. A collection or a template, never both; an entry or
 * entries only with a collection, and never both.
 */
/**
 * The route's query once read: the names are `ENTRY_DESIGNS_PARAMS`' values.
 * Stated rather than inferred, so the parser's exported signature carries a
 * declared type.
 */
export interface EntryDesignsQuery {
  readonly collection?: string;
  readonly entry?: string;
  readonly entries?: string[];
  readonly template?: string;
  /** `"1"`: answer the entry's frame too (`meta.frame`). */
  readonly frame?: "1";
  /** The language the frame is read in; only with `frame`. */
  readonly locale?: string;
}

const ENTRY_DESIGNS_QUERY: z.ZodType<
  EntryDesignsQuery,
  Record<string, string>
> = z
  .object({
    [ENTRY_DESIGNS_PARAMS.collection]: QUERY_ID.optional(),
    [ENTRY_DESIGNS_PARAMS.entry]: QUERY_ID.optional(),
    [ENTRY_DESIGNS_PARAMS.entries]: QUERY_IDS.optional(),
    [ENTRY_DESIGNS_PARAMS.template]: QUERY_ID.optional(),
    [ENTRY_DESIGNS_PARAMS.frame]: z.literal("1").optional(),
    [ENTRY_DESIGNS_PARAMS.locale]: QUERY_ID.optional(),
  })
  .refine(
    query =>
      (query[ENTRY_DESIGNS_PARAMS.collection] === undefined) !==
      (query[ENTRY_DESIGNS_PARAMS.template] === undefined),
    { message: "Name a collection or a template, and only one." }
  )
  .refine(
    query =>
      query[ENTRY_DESIGNS_PARAMS.entry] === undefined ||
      query[ENTRY_DESIGNS_PARAMS.collection] !== undefined,
    { message: "Name an entry only with its collection." }
  )
  .refine(
    query =>
      query[ENTRY_DESIGNS_PARAMS.entries] === undefined ||
      (query[ENTRY_DESIGNS_PARAMS.collection] !== undefined &&
        query[ENTRY_DESIGNS_PARAMS.entry] === undefined),
    { message: "Name entries only with their collection, and not an entry." }
  )
  .refine(
    query =>
      query[ENTRY_DESIGNS_PARAMS.frame] === undefined ||
      query[ENTRY_DESIGNS_PARAMS.entry] !== undefined,
    { message: "Ask for a frame only with one entry." }
  )
  .refine(
    query =>
      query[ENTRY_DESIGNS_PARAMS.locale] === undefined ||
      query[ENTRY_DESIGNS_PARAMS.frame] !== undefined,
    { message: "Name a language only with a frame." }
  );

/** The route's query, read from `url`, or a validation error naming it. */
export function parseEntryDesignsQuery(url: string | URL): EntryDesignsQuery {
  return parseRouteQuery(
    url,
    Object.values(ENTRY_DESIGNS_PARAMS),
    ENTRY_DESIGNS_QUERY,
    "entry designs route"
  );
}

/** What the read is built with: the template guard's own lookups. */
export interface EntryDesignsSetup {
  readonly guard: () => TemplateGuardSetup;
  /**
   * Where component definitions are stored, and the bounds the published
   * renderer discovers them under: what an entry's frame's placements are
   * drawn with. Absent, a frame is answered without them.
   */
  readonly components?: {
    readonly store: ComponentStore;
    readonly limits: () => DocumentLimits;
  };
}

/** The slice of the route context the read uses. */
type EntryDesignsContext = Pick<
  PluginRouteContext,
  "caller" | "services" | "self" | "dialect" | "config"
>;

/** What one read is about: a collection, and perhaps some entries of it. */
export interface EntryDesignsAsk {
  readonly collection: string;
  /** One entry to answer for alone; the collection's list when absent. */
  readonly entry?: string;
  /**
   * Entries to answer for alone, at most {@link ENTRY_DESIGNS_ENTRIES_MAX};
   * never beside `entry`. The collection's list when absent.
   */
  readonly entries?: readonly string[];
  /**
   * Answer `entry`'s frame too: the published design the site draws it
   * with (`meta.frame`). Only with `entry`.
   */
  readonly frame?: boolean;
  /** The language the frame is read in, the site's default where absent. */
  readonly locale?: string;
}

/** What the read needs to find templates, injected so it is tested alone. */
export interface EntryDesignsReads {
  /** Whether the caller may `action` on `slug`, of any entry. */
  can(action: "read" | "create" | "update", slug: string): Promise<boolean>;
  /**
   * Whether the caller may pick the template of `entry` of `collection`: may
   * update that entry, its row filter included; without an entry, whether
   * they may update the collection's entries at all.
   */
  mayPick(collection: string, entry?: string): Promise<boolean>;
  /**
   * Which alternate each of `entries` of `collection` picked, by entry id,
   * read as the system: picks are closed to every reader, so the route asks
   * which entries the caller may read itself.
   */
  picks(
    collection: string,
    entries: readonly string[]
  ): Promise<ReadonlyMap<string, string>>;
  /** One template row by id, as the caller reads it, or null. */
  template(id: string): Promise<Record<string, unknown> | null>;
  /** Template rows matching `where`, as the caller reads them. */
  templates(args: {
    // The Direct API's own filter type, so the read hands `find` exactly what
    // it takes: a filter typed here is checked where it is built.
    where: FindWhere;
    limit: number;
    select: Record<string, true>;
    sort?: string[];
    /** Which page of `limit` rows, from 1; the first when absent. */
    page?: number;
  }): Promise<{ rows: Record<string, unknown>[]; hasNext: boolean }>;
  /** Which of `ids` the caller may read in `collection`, in one read. */
  readableEntries(
    collection: string,
    ids: readonly string[]
  ): Promise<ReadonlySet<string>>;
  /**
   * Core's list of the site's types with no public address
   * (`typesWithoutAddress`), read by {@link servedBySiteAmong}, the one
   * answer to whether the site's own route shows a collection.
   */
  typesWithoutAddress(): Promise<readonly AddresslessType[]>;
  /**
   * `entry`'s path where the site's own route shows it (`publicAddressOf`),
   * read as the caller, or null for one with no value yet to fill it.
   */
  entryAddress(collection: string, entry: string): Promise<string | null>;
  /**
   * `entry` as the caller reads it, its working copy included, with only the
   * `fields` named, or null where they may not read it or it does not exist.
   */
  entryRow(
    collection: string,
    entry: string,
    fields: readonly string[]
  ): Promise<Record<string, unknown> | null>;
  /**
   * The document holding the address `path` in the site's default language,
   * from the address store the content route serves by, or null for none.
   */
  addressHolder(path: string): Promise<Holder | null>;
  /**
   * The published design the site draws `entry` of `collection` with, read
   * as a visitor reads it (`readEntryFrame`), or null for none. Asked only
   * once the caller is known to read the entry. Absent, no frame is read.
   */
  frame?(
    collection: string,
    entry: string,
    locale: string | undefined
  ): Promise<EntryFrame | null>;
}

/** A row's id as text, or undefined. */
function idOf(row: Record<string, unknown>): string | undefined {
  const id = row.id;
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/** A row's state; anything but published is not live. */
function stateOf(row: Record<string, unknown>): TemplateState {
  return row.status === "published" ? "published" : "draft";
}

/** A row's title, or its id where it has none. */
function titleOf(row: Record<string, unknown>, id: string): string {
  return typeof row.title === "string" && row.title.trim() !== ""
    ? row.title
    : id;
}

/** When a row was last saved, as an ISO string, or null. */
function updatedOf(row: Record<string, unknown>): string | null {
  const value = row.updatedAt;
  if (typeof value === "string" && value !== "") return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return null;
}

/** A collection's names: its labels, or its slug where it has none. */
function namesOf(
  record: Record<string, unknown> | null,
  slug: string
): { singular: string; plural: string } {
  if (record === null) return { singular: slug, plural: slug };
  const labels = record.labels;
  const singular =
    typeof labels === "object" &&
    labels !== null &&
    typeof (labels as { singular?: unknown }).singular === "string" &&
    (labels as { singular: string }).singular.trim() !== ""
      ? (labels as { singular: string }).singular
      : labelOf(record, slug);
  return { singular, plural: pluralLabelOf(record).pluralLabel ?? singular };
}

/**
 * The answer of a read that withheld the collection's templates: nothing
 * listed, no template, and nothing offered.
 */
function withheldAnswer(
  ask: EntryDesignsAsk,
  templatesCollection: string,
  names: { singular: string; plural: string },
  templateAllowed: boolean
): EntryDesignsResponse {
  return {
    items: [],
    meta: {
      total: 0,
      page: 1,
      limit: ENTRY_DESIGNS_MAX,
      totalPages: 0,
      hasNext: false,
      hasPrev: false,
      template: null,
      templateReadable: false,
      templateAllowed,
      mayCreateTemplate: false,
      alternates: [],
      picks: {},
      mayPick: false,
      mayMakeTemplate: false,
      servedBySite: null,
      // Withheld with the template, which is where a stored one is read.
      address: null,
      entryPage: null,
      hasPages: false,
      entry: ask.entry ?? null,
      templatesCollection,
      names,
      collection: ask.collection,
    },
  };
}

/**
 * What a template is about: the collection it draws, or, for an entry's own
 * design, that entry and its collection. Read as the caller, so a template
 * they may not read names nothing; an empty collection then, which every
 * read answers withheld.
 */
export async function askOfTemplate(
  id: string,
  reads: EntryDesignsReads
): Promise<EntryDesignsAsk> {
  const row = await reads.template(id);
  // A default or an alternate is about the collection it draws.
  const base = templateCollectionOf(row);
  if (base !== null) return { collection: base };
  const collection = row?.[TEMPLATE_ENTRY_COLLECTION_FIELD];
  const entry = row?.[TEMPLATE_ENTRY_ID_FIELD];
  return typeof collection === "string" && typeof entry === "string"
    ? { collection, entry }
    : { collection: "" };
}

/**
 * The own design rows `ask` is about, from the indexed field or the unique
 * keys of the entries asked about. Each entry has at most one own design, so
 * a read of the keys holds them all in one page.
 */
function designsQuery(
  ask: EntryDesignsAsk
): Parameters<EntryDesignsReads["templates"]>[0] {
  const select: Record<string, true> = {
    id: true,
    title: true,
    status: true,
    updatedAt: true,
    [TEMPLATE_ENTRY_ID_FIELD]: true,
  };
  if (ask.entries !== undefined) {
    return {
      where: {
        [TEMPLATE_ENTRY_FIELD]: {
          in: ask.entries.map(id => entryDesignKey(ask.collection, id)),
        },
      },
      limit: ask.entries.length,
      select,
      sort: ["-updatedAt", "id"],
    };
  }
  return ask.entry === undefined
    ? {
        where: {
          [TEMPLATE_ENTRY_COLLECTION_FIELD]: { equals: ask.collection },
        },
        limit: ENTRY_DESIGNS_MAX,
        select,
        sort: ["-updatedAt", "id"],
      }
    : {
        where: {
          [TEMPLATE_ENTRY_FIELD]: {
            equals: entryDesignKey(ask.collection, ask.entry),
          },
        },
        limit: 1,
        select,
      };
}

/** An own design row as the surfaces read it, or nothing for a malformed one. */
function designItemOf(row: Record<string, unknown>): EntryDesignItem[] {
  const id = idOf(row);
  const entryId = row[TEMPLATE_ENTRY_ID_FIELD];
  if (id === undefined || typeof entryId !== "string" || entryId === "") {
    return [];
  }
  return [
    {
      id,
      entryId,
      title: titleOf(row, id),
      status: stateOf(row),
      updatedAt: updatedOf(row),
    },
  ];
}

/** The collection's template row as the surfaces name it, or null. */
function templateOf(
  row: Record<string, unknown> | undefined
): CollectionTemplate | null {
  const id = row === undefined ? undefined : idOf(row);
  return row === undefined || id === undefined
    ? null
    : { id, title: titleOf(row, id), status: stateOf(row) };
}

/**
 * The collection's alternates as the surfaces name them, by name, then by
 * id, so the picker's order is the same on every read.
 */
function alternatesOf(
  rows: readonly Record<string, unknown>[]
): CollectionTemplate[] {
  return rows
    .flatMap(row => {
      const template = templateOf(row);
      return template === null ? [] : [template];
    })
    .sort(
      (a, b) =>
        a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
}

/**
 * The collection's alternates the caller may read, by name; which of them
 * each entry `ask` names picked, only a pick naming one listed (an alternate
 * the caller may not read, or one deleted since, is no pick); and whether
 * the caller may pick for the entry asked about.
 */
function pickingOf(
  rows: readonly Record<string, unknown>[],
  picks: Readonly<Record<string, string>>,
  mayPick: boolean
): {
  alternates: CollectionTemplate[];
  picks: Readonly<Record<string, string>>;
  mayPick: boolean;
} {
  const alternates = alternatesOf(rows);
  const listed = new Set(alternates.map(alternate => alternate.id));
  return {
    alternates,
    picks: Object.fromEntries(
      Object.entries(picks).filter(([, id]) => listed.has(id))
    ),
    mayPick,
  };
}

/**
 * What the read says of picking: the alternates, the picks, whether the
 * caller may pick (only once there is a default, which every pick falls
 * back to), and whether they may make an own design a template.
 */
function pickingMeta(
  picking: ReturnType<typeof pickingOf>,
  facts: { readonly hasDefault: boolean; readonly mayMake: boolean }
): Pick<
  EntryDesignsResponse["meta"],
  "alternates" | "picks" | "mayPick" | "mayMakeTemplate"
> {
  return {
    alternates: picking.alternates,
    picks: picking.picks,
    mayPick: picking.mayPick && facts.hasDefault,
    mayMakeTemplate: facts.mayMake,
  };
}

/**
 * Whether the caller may pick the template of the entry `ask` names, asked
 * only where the collection has a default, which every pick falls back to:
 * without one the answer is no whatever the caller may do, and asking it of
 * one entry reads that entry.
 */
function mayPickWhereDefault(
  hasDefault: boolean,
  ask: EntryDesignsAsk,
  reads: EntryDesignsReads
): Promise<boolean> {
  return hasDefault
    ? reads.mayPick(ask.collection, ask.entry)
    : Promise.resolve(false);
}

/** A collection's templates as one read finds them: its default, its alternates. */
interface CollectionTemplateRows {
  /** The default's row, the one naming the collection, or undefined. */
  readonly base: Record<string, unknown> | undefined;
  /** Every alternate's row, in the read's order. */
  readonly alternates: Record<string, unknown>[];
}

/**
 * The collection's default template and every alternate of it the caller may
 * read, in one query, a page at a time until the read says there are no
 * more: a read answers at most a page, and a pick of an alternate past the
 * first must still be answered. One query for both rather than one each, as
 * each query is a page and its count, and the entry's Design section asks
 * this on every load of the entry's screen. A row is the default where it
 * names the collection, and an alternate where it names it as `alternateOf`.
 */
async function readCollectionTemplates(
  collection: string,
  reads: EntryDesignsReads
): Promise<CollectionTemplateRows> {
  const rows: Record<string, unknown>[] = [];
  for (let page = 1; ; page += 1) {
    const found = await reads.templates({
      where: {
        or: [
          { [TEMPLATE_COLLECTION_FIELD]: { equals: collection } },
          { [TEMPLATE_ALTERNATE_OF_FIELD]: { equals: collection } },
        ],
      },
      limit: COLLECTION_TEMPLATES_PAGE,
      page,
      select: {
        id: true,
        title: true,
        status: true,
        [TEMPLATE_ADDRESS_FIELD]: true,
        [TEMPLATE_COLLECTION_FIELD]: true,
        [TEMPLATE_ALTERNATE_OF_FIELD]: true,
      },
      sort: ["id"],
    });
    rows.push(...found.rows);
    if (!found.hasNext || found.rows.length === 0) break;
  }
  return {
    base: rows.find(row => {
      const named = row[TEMPLATE_COLLECTION_FIELD];
      return typeof named === "string" && named !== "";
    }),
    alternates: rows.filter(row => isAlternate(row)),
  };
}

/**
 * Which alternate each entry `ask` names picked, for those the caller may
 * read: none for the collection's list, which names no entry.
 */
async function readablePicks(
  ask: EntryDesignsAsk,
  reads: EntryDesignsReads
): Promise<Readonly<Record<string, string>>> {
  const ids = ask.entry !== undefined ? [ask.entry] : [...(ask.entries ?? [])];
  if (ids.length === 0) return {};
  const picked = await reads.picks(ask.collection, ids);
  // Asked only of the entries with a pick: most pick none.
  if (picked.size === 0) return {};
  const readable = await reads.readableEntries(ask.collection, [
    ...picked.keys(),
  ]);
  return Object.fromEntries(
    [...picked].filter(([entry]) => readable.has(entry))
  );
}

/** The own designs a read found that the caller may read, and if more may. */
interface ReadableDesigns {
  readonly items: EntryDesignItem[];
  readonly hasNext: boolean;
}

/**
 * The own designs `ask` is about whose entries the caller may read, newest
 * edit first: read a page at a time and filtered as each page lands, until
 * the bound is filled, the rows run out or the page ceiling is reached. An
 * own design a page repeats, as one edited mid-read can move between pages,
 * is listed once.
 */
async function readableDesigns(
  ask: EntryDesignsAsk,
  reads: EntryDesignsReads
): Promise<ReadableDesigns> {
  const query = designsQuery(ask);
  const items: EntryDesignItem[] = [];
  const seen = new Set<string>();
  for (let page = 1; ; page += 1) {
    const designs = await reads.templates({ ...query, page });
    const found = designs.rows
      .flatMap(designItemOf)
      .filter(item => !seen.has(item.id));
    for (const item of found) seen.add(item.id);
    const readable = await reads.readableEntries(
      ask.collection,
      found.map(item => item.entryId)
    );
    items.push(...found.filter(item => readable.has(item.entryId)));
    // Past the bound, the rest are cut: more exist.
    if (items.length > query.limit) {
      return { items: items.slice(0, query.limit), hasNext: true };
    }
    if (!designs.hasNext) return { items, hasNext: false };
    // Rows remain unread, so whether any of them is readable is not known:
    // the list is honest only as "these, and perhaps more".
    if (items.length === query.limit || page >= ENTRY_DESIGNS_SCAN_PAGES) {
      return { items, hasNext: true };
    }
  }
}

/**
 * {@link readEntryDesigns}, with the asked entry's frame (`meta.frame`) where
 * `ask.frame` asks for it: what the route answers.
 */
export async function readEntryDesignsWithFrame(
  ask: EntryDesignsAsk,
  guard: TemplateGuardSetup,
  reads: EntryDesignsReads
): Promise<EntryDesignsResponse> {
  const answer = await readEntryDesigns(ask, guard, reads);
  if (ask.frame !== true) return answer;
  // Asked after the rest, behind the same first gate: nothing of the frame
  // is read for a caller the read withheld the collection from.
  const frame =
    answer.meta.collection === "" || ask.entry === undefined
      ? null
      : await frameFor(ask.collection, ask.entry, ask.locale, reads);
  return { ...answer, meta: { ...answer.meta, frame } };
}

/**
 * The frame of `entry`, for a caller who may read that entry, its row filter
 * included, and null for anyone else, so the answer says nothing of which
 * design draws an entry the caller cannot open. The frame itself is the
 * published design, which the site shows to anyone.
 */
async function frameFor(
  collection: string,
  entry: string,
  locale: string | undefined,
  reads: EntryDesignsReads
): Promise<EntryFrame | null> {
  if (reads.frame === undefined) return null;
  if (!(await reads.can("read", collection))) return null;
  const readable = await reads.readableEntries(collection, [entry]);
  if (!readable.has(entry)) return null;
  return reads.frame(collection, entry, locale);
}

/** Answer one read for `ask`, as the module docblock describes. */
export async function readEntryDesigns(
  ask: EntryDesignsAsk,
  guard: TemplateGuardSetup,
  reads: EntryDesignsReads
): Promise<EntryDesignsResponse> {
  const templates = guard.templatesCollection;
  const { collection } = ask;
  const unknown = { singular: collection, plural: collection };
  // A template the caller may not read names no collection.
  if (collection === "") {
    return withheldAnswer(ask, templates, unknown, false);
  }
  // Preconditions first, asked together: nothing about the collection is
  // read for a caller who may not read it.
  const [mayReadCollection, mayReadTemplates] = await Promise.all([
    reads.can("read", collection),
    reads.can("read", templates),
  ]);
  if (!mayReadCollection) {
    return withheldAnswer(ask, templates, unknown, false);
  }
  const record = await guard.readCollection(collection);
  const names = namesOf(record, collection);
  const [problem, mayCreate, mayUpdate] = await Promise.all([
    templateCollectionProblem(
      collection,
      () => Promise.resolve(record),
      guard.ownCollections()
    ),
    reads.can("create", templates),
    reads.can("update", templates),
  ]);
  const templateAllowed = problem === null;
  if (!mayReadTemplates) {
    return withheldAnswer(ask, templates, names, templateAllowed);
  }

  const [rows, designs, picks] = await Promise.all([
    readCollectionTemplates(collection, reads),
    // Only the own designs of entries the caller may read, page by page.
    readableDesigns(ask, reads),
    readablePicks(ask, reads),
  ]);
  const template = templateOf(rows.base);
  const picking = pickingOf(
    rows.alternates,
    picks,
    await mayPickWhereDefault(template !== null, ask, reads)
  );
  const { items } = designs;
  // The page builder serves the entries only at a template address, declared
  // in code (which wins) or stored on the template. Without one, a collection
  // that declares a public address is shown by the site's own route, so the
  // card must not say its entries are off the site for want of a template.
  const address = servedAddressOf(
    guard.declaredAddresses,
    collection,
    rows.base?.[TEMPLATE_ADDRESS_FIELD]
  );
  // Asked only where the page builder has no address for the entries, of
  // the one answer the Pages panel reads too.
  const servedBySite =
    address !== null ||
    !(
      await servedBySiteAmong(
        [{ slug: collection, siteType: isSiteType(record) }],
        () => reads.typesWithoutAddress()
      )
    ).has(collection)
      ? null
      : {
          address:
            ask.entry === undefined
              ? null
              : await reads.entryAddress(collection, ask.entry),
        };

  // The asked entry's own page, where the page builder serves it now: by
  // the runtime's own rule, at the collection's address while its template
  // or the entry's own design is published.
  const entry = ask.entry;
  const served =
    address === null || entry === undefined
      ? null
      : await servedAt({
          address: addressSegments(address),
          templatePublished: template?.status === "published",
          ownDesignPublished: () =>
            items.some(
              item => item.entryId === entry && item.status === "published"
            ),
        });
  const lifecycle = record?.status === true;
  const page =
    served === null || entry === undefined
      ? null
      : entryPageOf(
          // Only what the page is made of: its slug, and its status where
          // the collection has drafts, so a large document is not read.
          await reads.entryRow(
            collection,
            entry,
            lifecycle ? [ENTRY_SLUG_FIELD, "status"] : [ENTRY_SLUG_FIELD]
          ),
          served,
          lifecycle
        );
  // Only once the entry holds that address: another published page may hold
  // it still, and the site serves that page there meanwhile.
  const holder = page === null ? null : await reads.addressHolder(page);
  const entryPage =
    holder !== null && holder.collection === collection && holder.id === entry
      ? page
      : null;

  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: ENTRY_DESIGNS_MAX,
      totalPages: items.length === 0 ? 0 : 1,
      hasNext: designs.hasNext,
      hasPrev: false,
      template,
      templateReadable: true,
      templateAllowed,
      mayCreateTemplate: mayCreate && templateAllowed && template === null,
      ...pickingMeta(picking, {
        hasDefault: template !== null,
        mayMake: mayCreate && mayUpdate && templateAllowed,
      }),
      servedBySite,
      address,
      entryPage,
      // From what this read already holds: a template address in code, the
      // site's own route, or the template itself. No read of its own.
      hasPages: collectionHasPages(collection, {
        declared: guard.declaredAddresses,
        servedBySite: servedBySite !== null,
        templated: template !== null,
      }),
      entry: ask.entry ?? null,
      templatesCollection: templates,
      names,
      collection,
    },
  };
}

/**
 * The entry's own page where the page builder serves it at `address` (its
 * collection's address, as segments): by the page builder's own rule for
 * what an entry holds (`entryAddresses`, the address and the entry's slug),
 * so only while it is published, in a collection with a Draft/Published
 * `lifecycle` or without one. `row` is the entry as the caller reads it,
 * null where they may not, so a page is never named for a document its
 * reader cannot open, nor one the site does not serve yet.
 */
function entryPageOf(
  row: Record<string, unknown> | null,
  address: readonly string[],
  lifecycle: boolean
): string | null {
  if (row === null) return null;
  // One language's address is enough to name the path, which every
  // language shares; the language itself goes unused here.
  const held = entryAddresses(row, address, ["page"], lifecycle);
  if (held === NO_ADDRESS || held[0] === undefined) return null;
  return pathOf(held[0]);
}

/** Whether `value` is a row: an object, not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Rows a caller-scoped find answered, or none. */
function rowsOf(found: unknown): {
  rows: Record<string, unknown>[];
  hasNext: boolean;
} {
  const answer =
    typeof found === "object" && found !== null
      ? (found as { items?: unknown; meta?: { hasNext?: unknown } })
      : {};
  const rows = Array.isArray(answer.items)
    ? answer.items.filter(
        (row): row is Record<string, unknown> =>
          typeof row === "object" && row !== null
      )
    : [];
  return { rows, hasNext: answer.meta?.hasNext === true };
}

/** The reads the route binds: the caller's rights, and core's find as them. */
function directEntryDesignsReads(
  ctx: EntryDesignsContext,
  templates: string,
  picks: string,
  components?: EntryDesignsSetup["components"]
): EntryDesignsReads {
  // One entry as the caller reads it: their read rule decides, a filter
  // included, and anything they may not read is no row.
  const readEntryRow = async (
    collection: string,
    entry: string,
    fields?: readonly string[]
  ): Promise<Record<string, unknown> | null> => {
    const row = await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection,
        id: entry,
        ...(fields === undefined
          ? {}
          : {
              select: Object.fromEntries(
                ["id", ...fields].map(field => [field, true])
              ),
            }),
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
      })
    );
    return isRecord(row) ? row : null;
  };
  return {
    // No caller is no reader: the route is authenticated, so this guards a
    // caller the dispatcher could not resolve, and it lists nothing.
    can: (action, slug) =>
      ctx.caller === null
        ? Promise.resolve(false)
        : ctx.caller.can(action, slug, { anyEntry: true }),
    mayPick: async (collection, entry) => {
      const caller = ctx.caller;
      if (caller === null) return false;
      if (entry === undefined) {
        return caller.can("update", collection, { anyEntry: true });
      }
      return mayWriteEntry(await caller.identity(), {
        collection,
        id: entry,
      }).catch(() => false);
    },
    picks: async (collection, entries) => {
      const keys = new Map(
        entries.map(entry => [entryDesignKey(collection, entry), entry])
      );
      const found = await ctx.services.ownCollections.listEntries(picks, {
        where: { [PICK_ENTRY_FIELD]: { in: [...keys.keys()] } },
        pagination: { limit: keys.size },
        depth: 0,
      });
      const picked = new Map<string, string>();
      for (const value of found.data) {
        if (!isRecord(value)) continue;
        // Compared again exactly: a database may compare the key loosely.
        const entry = keys.get(String(value[PICK_ENTRY_FIELD]));
        const template = value[PICK_TEMPLATE_FIELD];
        if (entry !== undefined && typeof template === "string") {
          picked.set(entry, template);
        }
      }
      return picked;
    },
    template: async id => {
      const found = await readOrNull(async () =>
        (await getCachedNextly()).findByID({
          collection: templates,
          id,
          ...(await readingAsUser(ctx)),
          status: "all",
          depth: 0,
          select: {
            id: true,
            [TEMPLATE_COLLECTION_FIELD]: true,
            [TEMPLATE_ALTERNATE_OF_FIELD]: true,
            [TEMPLATE_ENTRY_COLLECTION_FIELD]: true,
            [TEMPLATE_ENTRY_ID_FIELD]: true,
          },
        })
      );
      return typeof found === "object" && found !== null
        ? (found as Record<string, unknown>)
        : null;
    },
    templates: async ({ where, limit, select, sort, page }) =>
      rowsOf(
        await readOrNull(async () =>
          (await getCachedNextly()).find({
            collection: templates,
            where,
            limit,
            ...(page === undefined ? {} : { page }),
            select,
            ...(sort === undefined ? {} : { sort }),
            ...(await readingAsUser(ctx)),
            status: "all",
            depth: 0,
          })
        )
      ),
    // The collection's own read, as the caller: its read rule, a filter
    // included, decides which of the entries come back.
    readableEntries: async (collection, ids) => {
      if (ids.length === 0) return new Set<string>();
      const { rows } = rowsOf(
        await readOrNull(async () =>
          (await getCachedNextly()).find({
            collection,
            where: { id: { in: [...ids] } },
            limit: ids.length,
            select: { id: true },
            ...(await readingAsUser(ctx)),
            status: "all",
            depth: 0,
          })
        )
      );
      return new Set(rows.flatMap(row => idOf(row) ?? []));
    },
    typesWithoutAddress: async () => typesWithoutAddress(),
    // Core's one answer for where an entry is shown, filled from the entry
    // as the caller reads it.
    entryAddress: async (collection, entry) => {
      const row = await readEntryRow(collection, entry);
      if (row === null) return null;
      const found = await publicAddressOf(
        { kind: "collection", slug: collection },
        row
      );
      return found.status === "resolved" ? found.path : null;
    },
    entryRow: readEntryRow,
    addressHolder: async path => {
      const locales = claimLocales(
        ctx.config.localization?.locales.map(locale => locale.code) ?? [],
        ctx.config.localization?.defaultLocale
      );
      const wanted = ctx.config.localization?.defaultLocale;
      const locale =
        wanted !== undefined && locales.includes(wanted) ? wanted : locales[0];
      const address = locale === undefined ? null : servedAddress(locale, path);
      if (address === null) return null;
      const claims: Claims = {
        services: ctx.services,
        slug: ctx.self.collections[ADDRESS_CLAIMS_SLUG] ?? ADDRESS_CLAIMS_SLUG,
        dialect: ctx.dialect,
      };
      const { rows } = await committedClaims(
        claims,
        { claimKey: { equals: storedKey(claimKey("address", address)) } },
        { limit: 1 }
      );
      return rows[0]?.holder ?? null;
    },
    // The design the site draws the entry with, read as the site reads it.
    // The design the site draws the entry with, read as the site reads it,
    // with the PUBLISHED definitions of what it places, as the caller reads
    // them, by the discovery a layout's regions are drawn with.
    frame: async (collection, entry, locale) => {
      const nextly = await getCachedNextly();
      const found = await readEntryFrame(
        nextly as unknown as PageBuilderContentDirectApi,
        { templates, picks },
        { collection, id: entry },
        locale
      );
      if (found === null || components === undefined) return found;
      const definitions = await publishedDefinitionsOf(
        nextly as never,
        {
          collection:
            components.store.collection ??
            ctx.self.collections[COMPONENTS_SLUG] ??
            COMPONENTS_SLUG,
          field: components.store.field,
          locale,
        },
        [frameDocumentOf(found.document)].filter(
          (document): document is BlockDocument => document !== null
        ),
        { reading: await readingAsUser(ctx), limits: components.limits() }
      );
      return { ...found, definitions };
    },
  };
}

/**
 * The route declaration. Authenticated (no `public: true`) with no permission
 * of its own: what it lists is asked of the caller above, collection,
 * templates and entries alike.
 */
export function entryDesignsRoute(setup: EntryDesignsSetup): {
  method: "GET";
  checksAccess: true;
  path: string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: ENTRY_DESIGNS_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    handler: async (req, ctx) => {
      const query = parseEntryDesignsQuery(req.url);
      const guard = setup.guard();
      const reads = directEntryDesignsReads(
        ctx,
        guard.templatesCollection,
        guard.picks.picks,
        setup.components
      );
      const collection = query[ENTRY_DESIGNS_PARAMS.collection];
      const entry = query[ENTRY_DESIGNS_PARAMS.entry];
      const entries = query[ENTRY_DESIGNS_PARAMS.entries];
      const template = query[ENTRY_DESIGNS_PARAMS.template];
      const frame = query[ENTRY_DESIGNS_PARAMS.frame] === "1";
      const locale = query[ENTRY_DESIGNS_PARAMS.locale];
      const ask: EntryDesignsAsk =
        collection !== undefined
          ? {
              collection,
              ...(entry === undefined ? {} : { entry }),
              ...(entries === undefined ? {} : { entries }),
              ...(frame ? { frame } : {}),
              ...(locale === undefined ? {} : { locale }),
            }
          : template === undefined
            ? { collection: "" }
            : await askOfTemplate(template, reads);
      const answer = await readEntryDesignsWithFrame(ask, guard, reads);
      return respondList([...answer.items], answer.meta);
    },
  };
}
