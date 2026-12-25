/**
 * The Drafts View: across every collection and Single the reader's Content
 * menu lists, the documents each list's Draft filter counts as drafts, newest
 * edit first, each with who edited it last and when.
 *
 * ## The list's own read, as the reader
 *
 * A collection's drafts are read through the entry list's door
 * (`listEntries`) with the filter its toolbar's Draft choice sends: every
 * lifecycle state asked (`status: "all"`), narrowed by `status` equal to
 * `draft`. The collection's read gate, its read rule and its field rules
 * therefore decide the rows exactly as the list does, and a draft the reader
 * could not open in the list is never one of them. A Single's draft is its
 * heading's status, read as the reader (`readableHeadings`).
 *
 * ## The number is bounded
 *
 * Counted through the dashboard's bounded count across collections
 * (`boundedCollectionCounts`): at most twenty collections, each to 99, a few
 * at a time; a Single's draft adds one, of at most twenty Singles. Past
 * either bound the number is a floor (`atLeast`), shown "N+".
 *
 * ## Pages
 *
 * Ordered by the last edit, newest first, then by the type and the id, so a
 * position names one place in the order. Each page asks every collection
 * that keeps drafts for the rows after the previous page's last, one read per
 * collection, a few at a time, and keeps the newest.
 *
 * @module domains/content-views/drafts
 * @experimental
 */

import { z } from "zod";

import { authorizationGroups } from "../../auth/entity-read-access";
import { getService } from "../../di/service-access";
import { getNextlyLogger } from "../../observability/logger";
import {
  savedDocumentKeyOf,
  type SavedDocument,
} from "../../services/dashboard/activity-log-service";
import {
  ATTENTION_MAX_COLLECTIONS,
  boundedCollectionCounts,
} from "../../services/dashboard/attention-source";
import { LIST_DRAFT_FILTER } from "../../services/dashboard/list-draft-filter";
import {
  bootedHeadingRegistries,
  headingKey,
  readableHeadings,
  type DocumentRef,
} from "../../services/dashboard/readable-headings";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import type { WhereFilter } from "../collections/query/query-operators";

import {
  changerOf,
  CONTENT_VIEWS_SOURCE,
  decodePosition,
  encodePosition,
  type ContentViewPage,
  type ContentViewRow,
  type ViewTypes,
} from "./view-rows";

/**
 * The list's own Draft filter, as its toolbar sends it: the `where` of the one
 * definition the dashboard counts by, so the View and the list cannot drift.
 */
const DRAFT_FILTER: WhereFilter = LIST_DRAFT_FILTER.where;

/** A View's count: the number, and whether it is a floor. */
export interface ViewCount {
  count: number;
  atLeast: boolean;
}

/**
 * Where a page of drafts ended: the last row's edit instant, its type (kind
 * and slug) and its id. The order is the instant descending, then the type
 * ascending, then the id descending.
 */
const draftPosition = z.object({
  at: z.string().datetime(),
  kind: z.enum(["collection", "single"]),
  slug: z.string().min(1).max(255),
  id: z.string().max(255),
});
type DraftPosition = z.infer<typeof draftPosition>;

/** A draft found, before its heading and who edited it are added. */
interface FoundDraft {
  kind: "collection" | "single";
  slug: string;
  entryId: string;
  at: string;
}

/** Where a type sorts among the others at one instant. */
function typeKey(kind: string, slug: string): string {
  return `${kind}:${slug}`;
}

/** Newest edit first, then the type ascending, then the id descending. */
function byDraftOrder(a: FoundDraft, b: FoundDraft): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  const ta = typeKey(a.kind, a.slug);
  const tb = typeKey(b.kind, b.slug);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.entryId === b.entryId) return 0;
  return a.entryId < b.entryId ? 1 : -1;
}

/**
 * The rows of collection `slug` that come after `after` in the order: older
 * edits, or, at the same instant, a later type, or the same type and a
 * smaller id.
 */
function afterPosition(slug: string, after: DraftPosition): WhereFilter {
  const here = typeKey("collection", slug);
  const there = typeKey(after.kind, after.slug);
  const sameInstant: WhereFilter[] =
    here > there
      ? [{ updatedAt: { equals: after.at } }]
      : here === there
        ? [
            {
              and: [
                { updatedAt: { equals: after.at } },
                { id: { less_than: after.id } },
              ],
            },
          ]
        : [];
  return { or: [{ updatedAt: { less_than: after.at } }, ...sameInstant] };
}

/** An instant as an ISO string, from the Date or string a driver returns. */
function isoOf(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value !== "string" || value === "") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/**
 * The newest `take` drafts of one collection after `after`, as the reader
 * reads them through the list. A refused or failed read answers none for
 * this collection alone, and is logged.
 */
async function collectionDrafts(
  caller: ReadCaller,
  slug: string,
  take: number,
  after: DraftPosition | undefined
): Promise<FoundDraft[]> {
  const result = await getService("collectionsHandler").listEntries({
    collectionName: slug,
    // The reader, roles included, so the read gate, the read rule and the
    // field rules are asked as the list asks them.
    user: caller.user,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
    where: after
      ? { and: [DRAFT_FILTER, afterPosition(slug, after)] }
      : DRAFT_FILTER,
    select: { updatedAt: true },
    sort: ["-updatedAt", "-id"],
    limit: take,
    depth: 0,
    // What the list asks by default: every lifecycle state, narrowed by the
    // Draft filter above.
    status: "all",
  });
  if (result?.success !== true || result.data === null) {
    getNextlyLogger().warn({
      kind: "content-view-type-skipped",
      source: CONTENT_VIEWS_SOURCE,
      collection: slug,
    });
    return [];
  }
  const docs = (result.data.docs ?? []) as Record<string, unknown>[];
  return docs.flatMap(doc => {
    const at = isoOf(doc.updatedAt);
    const id = doc.id;
    return at === undefined ||
      (typeof id !== "string" && typeof id !== "number")
      ? []
      : [{ kind: "collection" as const, slug, entryId: String(id), at }];
  });
}

/** Whether a draft comes after `after` in the order. */
function isAfter(draft: FoundDraft, after: DraftPosition | undefined): boolean {
  if (!after) return true;
  return (
    byDraftOrder(draft, {
      kind: after.kind,
      slug: after.slug,
      entryId: after.id,
      at: after.at,
    }) > 0
  );
}

/**
 * The Singles of `slugs` whose document is a draft someone saved, as the
 * reader reads them. A Single nobody has saved yet stores `draft` by default,
 * but no one drafted anything in it, so it is left out: the trail's record of
 * a save (`singlesWithRecordedSaves`, one read for all of them) tells the two
 * apart, as it does for the dashboard's setup steps.
 */
async function singleDrafts(
  caller: ReadCaller,
  slugs: readonly string[]
): Promise<FoundDraft[]> {
  if (slugs.length === 0) return [];
  const refs: DocumentRef[] = slugs.map(slug => ({
    kind: "single",
    slug,
    entryId: "",
  }));
  const [headings, saved] = await Promise.all([
    readableHeadings(refs, caller, bootedHeadingRegistries()),
    getService("activityLogService").singlesWithRecordedSaves(slugs),
  ]);
  return refs.flatMap(ref => {
    const heading = headings.get(headingKey(ref));
    if (heading?.status !== "draft" || !saved.has(ref.slug)) return [];
    const at = isoOf(heading.updatedAt);
    return at === undefined
      ? []
      : [{ kind: "single" as const, slug: ref.slug, entryId: "", at }];
  });
}

/**
 * How many drafts the reader has across their types: bounded, a floor past
 * the bounds.
 *
 * @experimental
 */
export async function draftsCount(
  caller: ReadCaller,
  types: ViewTypes,
  now: Date
): Promise<ViewCount> {
  const singles = types.draftSingles.slice(0, ATTENTION_MAX_COLLECTIONS);
  const [inCollections, drafted] = await Promise.all([
    boundedCollectionCounts(
      caller,
      types.draftCollections,
      { where: DRAFT_FILTER },
      { now, source: CONTENT_VIEWS_SOURCE }
    ),
    singleDrafts(caller, singles),
  ]);
  return {
    count:
      inCollections.parts.reduce((sum, part) => sum + part.count, 0) +
      drafted.length,
    atLeast:
      inCollections.more ||
      inCollections.parts.some(part => part.atLeast) ||
      types.draftSingles.length > singles.length,
  };
}

/**
 * One page of the reader's drafts, newest edit first, after `before` when it
 * is given.
 *
 * @experimental
 */
export async function draftsPage(
  caller: ReadCaller,
  types: ViewTypes,
  options: { limit: number; before?: string }
): Promise<ContentViewPage> {
  const after =
    options.before === undefined
      ? undefined
      : decodePosition(options.before, draftPosition);
  // One past the page, from every type, so "there is more" is observed.
  const take = options.limit + 1;
  const found: FoundDraft[] = [];
  for (const group of authorizationGroups(types.draftCollections)) {
    const reads = await Promise.all(
      group.map(slug => collectionDrafts(caller, slug, take, after))
    );
    found.push(...reads.flat());
  }
  found.push(
    ...(await singleDrafts(caller, types.draftSingles)).filter(draft =>
      isAfter(draft, after)
    )
  );
  found.sort(byDraftOrder);
  const page = found.slice(0, options.limit);
  const rows = await draftRows(caller, page);
  const last = page[page.length - 1];
  return {
    rows,
    ...(found.length > options.limit && last
      ? {
          next: encodePosition({
            at: last.at,
            kind: last.kind,
            slug: last.slug,
            id: last.entryId,
          } satisfies DraftPosition),
        }
      : {}),
  };
}

/**
 * The page's drafts as rows: each under its heading read now as the reader,
 * and with who edited it last from the trail. A draft whose heading cannot be
 * read now (deleted, or no longer readable since its list read) is left out.
 */
async function draftRows(
  caller: ReadCaller,
  page: readonly FoundDraft[]
): Promise<ContentViewRow[]> {
  const refs: DocumentRef[] = page.map(draft => ({
    kind: draft.kind,
    slug: draft.slug,
    entryId: draft.entryId,
  }));
  const saved: SavedDocument[] = page.map(draft => ({
    kind: draft.kind,
    slug: draft.slug,
    entryId: draft.entryId,
  }));
  const [headings, saves] = await Promise.all([
    readableHeadings(refs, caller, bootedHeadingRegistries()),
    getService("activityLogService").latestSavesOf(saved, caller),
  ]);
  return page.flatMap((draft, index) => {
    const heading = headings.get(headingKey(refs[index]));
    if (heading === undefined) return [];
    const save = saves.get(savedDocumentKeyOf(saved[index]));
    return [
      {
        kind: draft.kind,
        slug: draft.slug,
        entryId: draft.entryId,
        locale: null,
        title: heading.title,
        ...(heading.status === undefined ? {} : { status: heading.status }),
        at: draft.at,
        by: save ? changerOf(save) : null,
      },
    ];
  });
}
