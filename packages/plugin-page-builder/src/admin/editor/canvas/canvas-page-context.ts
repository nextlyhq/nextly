/**
 * The page context the editor's canvas draws under.
 *
 * The canvas renders the page in the browser, and a block reads what it draws
 * through its page context: an image resolves its media item there. Without a
 * context of its own the canvas drew under the renderer's stand-in, whose
 * media resolver answers nothing, so an image chosen from the media library
 * drew no picture at all while the published page showed it.
 *
 * ONE object for the editor's life. The renderer keeps an async block's
 * output per context, so the page drawn again for a selection does not run an
 * image or a button again and blink; a context made afresh per render would
 * be a different one each time and keep nothing. A host makes a copy of it
 * for a new round of picked forms (`useRenewedForForms`), when the author comes
 * back to a page drawing one, so a form changed in its own tab is drawn as it
 * now is. The one exception is the set of lists an author chose to see empty:
 * choosing is a deliberate act, and the page is drawn again under a context
 * naming them, while none being chosen is the editor's one object again,
 * with everything it kept.
 *
 * A collection list draws the entries the person editing may read, their
 * drafts included (the list entries route reads as them), in the
 * language being edited through the reads the inspector's count shares
 * (`canvasListReadsIn`), and, since an author is looking, says what it could
 * not do as stored (`diagnostics`): a sort that fell back to id order, a read
 * that failed. Its reads are bounded per draw as a published page's are
 * (`queries`), so lists nested in lists cannot read without end.
 *
 * @module canvas-page-context
 */
import {
  COLLECTION_LIST_TYPE,
  isPlainRecord,
  LIST_ENTRY_SLOT,
  readListQuery,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  createQueryBudget,
  createStandaloneContext,
  type NamedQueryHost,
  type PageContext,
  type QueryBudget,
  type ResolvedIcon,
  type ResolvedMedia,
} from "@nextlyhq/blocks-react";
import { listShownCount, readList } from "@nextlyhq/blocks-react/blocks";
import { useCurrentUserId, useMediaResolver } from "@nextlyhq/plugin-sdk/admin";
import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { rowPreviews } from "../../../binding-preview";
import type { ListEntriesVisitor } from "../../../list-entries-contract";
import { canvasListReadsIn } from "../../list-entries-client";
import { canvasNamedQueriesIn } from "../../named-queries-client";

import { useCanvasEntryIdentity } from "./canvas-entry";
import { canvasForms } from "./canvas-forms";
import { canvasEntryLinksIn } from "./site-pages-client";

/**
 * An icon as the canvas draws it, from the set a published page draws with.
 * The set is reached through a dynamic `import()`, so it is a chunk of its
 * own, fetched when the canvas first draws an icon rather than with the
 * editor; the set's own resolver loads its data once and keeps it.
 */
async function resolveCanvasIcon(id: string): Promise<ResolvedIcon | null> {
  const { resolveLucideIcon } = await import(
    "@nextlyhq/blocks-react/icons/lucide"
  );
  return resolveLucideIcon(id);
}

/** What a media item read through the admin gives a block to draw. */
interface MediaItem {
  readonly url: string;
  readonly altText?: string | null;
  readonly width?: number | null;
  readonly height?: number | null;
}

/** A media item as a block draws it, or `null` for none. */
function drawnMedia(item: MediaItem | null): ResolvedMedia | null {
  if (item === null) return null;
  return {
    url: item.url,
    ...(item.altText ? { alt: item.altText } : {}),
    ...(item.width ? { width: item.width } : {}),
    ...(item.height ? { height: item.height } : {}),
  };
}

/** Resolve a media id as the canvas draws it, through the admin's read. */
function canvasMediaResolver(
  readMedia: (id: string) => Promise<MediaItem | null>
): (id: string) => Promise<ResolvedMedia | null> {
  return async id => drawnMedia(await readMedia(id));
}

/**
 * The context saved section pictures draw with: media and icons resolved as
 * the canvas resolves them, read-only, and nothing listed or queried. One
 * object for as long as the admin's media read is the same.
 */
export function usePictureContext(): PageContext {
  const readMedia = useMediaResolver();
  return useMemo(
    () =>
      createStandaloneContext({
        resolveMedia: canvasMediaResolver(readMedia),
        resolveIcon: resolveCanvasIcon,
      }),
    [readMedia]
  );
}

/**
 * A read budget the canvas renews for each draw: one object, so the context
 * holding it stays the editor's one object, whose allowance is a published
 * page's (`createQueryBudget`) and is begun afresh by `renew`. That is the
 * site's page data limit where it sets one (`Infinity` for none), the one
 * its page routes render under, so a block past the limit comes up empty on
 * the canvas as on the live page; the default otherwise.
 */
interface CanvasQueryBudget extends QueryBudget {
  renew(): void;
}

function canvasQueryBudget(limit: number | undefined): CanvasQueryBudget {
  let current = createQueryBudget(limit);
  return {
    take: () => current.take(),
    remaining: () => current.remaining?.() ?? 0,
    // Each draw's own, so a named query's run is kept for one draw only.
    generation: () => current,
    renew: () => {
      current = createQueryBudget(limit);
    },
  };
}

/**
 * The collection a document is an entry of, as its lists judge a related
 * source: the collection's slug for an entry (for a template, the entry of
 * its collection it is previewed with, which the editor hands the canvas as
 * its identity); `null` for a Single, whose
 * page has no entry a related list could read, so the inspector refuses
 * such a list as the save does; nothing while no document is known, nor for
 * a component, which is drawn on the pages placing it and judged with each
 * of them as the entry, as its save judges it.
 */
export function listEntryCollectionOf(
  identity: { readonly kind: string; readonly slug: string } | null,
  document?: unknown
): string | null | undefined {
  if (identity === null) return undefined;
  if (isPlainRecord(document) && document.kind === "component") {
    return undefined;
  }
  if (identity.kind === "single") return null;
  return identity.kind === "collection" ? identity.slug : undefined;
}

/**
 * The canvas's page context: its images resolve through the admin's media
 * read, which caches each item by id and shares a read in flight, its icons
 * from the published page's icon set, and its lists read in `locale`, the
 * language being edited.
 */
export function useCanvasPageContext(
  listsShowingEmpty?: ReadonlySet<string>,
  locale?: string,
  /** The document being edited, whose kind decides whether it is an entry. */
  document?: unknown,
  /** The list the page splits into pages, which draws its first page's links. */
  pagedList?: string,
  /** The lists whose new source waits for an input, with each one's tag. */
  listsStillShowing?: ReadonlyMap<string, string>,
  /**
   * The document being edited while its visibility conditions are applied,
   * with the blocks it draws: its lists are then read as a visitor reads
   * them, published entries and public fields only, so each item's
   * conditions are judged as the published page judges them; and a list a
   * visitor sees fewer entries of says so.
   */
  asVisitor?: VisitorLists,
  /**
   * The site's page data limit (`readPageDataLimit`): `Infinity` for none,
   * the default when absent. Each draw's reads are bounded by it.
   */
  pageDataLimit?: number
): PageContext {
  const visitor = asVisitor?.visitor;
  const readMedia = useMediaResolver();
  // The site's limit is the client config's, so it holds for the editor's
  // life, and the context stays its one object.
  const budget = useMemo(
    () => canvasQueryBudget(pageDataLimit),
    [pageDataLimit]
  );
  // Renewed once each draw has been committed, so the next draw has the
  // whole allowance and one draw's reads stay within it.
  useEffect(() => {
    budget.renew();
  });
  // The entry the document is stored on, by its collection and id, so a list
  // of its related entries reads the relation as the canvas reads the entry:
  // again, through the canvas's reader, never from the form's values. For a
  // template, the entry of its collection being previewed.
  const identity = useCanvasEntryIdentity();
  const entryCollection =
    listEntryCollectionOf(identity, document) ?? undefined;
  const entryId =
    identity?.kind === "collection" ? identity.documentId : undefined;
  // The person's and language's one set of list reads, which the inspector's
  // count shares: the rows are read as the person signed in.
  const userId = useCurrentUserId();
  const lists = canvasListReadsIn(locale, userId, visitor);
  // The site's named queries, whose runs the server makes as that person:
  // until they are read, a list whose source is one draws its template, as
  // with no host.
  const namedQueries = useCanvasNamedHost(locale, userId, visitor);
  // How many entries each list drew as a visitor reads it, told by the
  // lists as they draw, which the tags compare.
  const drawn = useVisitorDrawnCounts(visitor);
  const visitorNotes = useVisitorListNotes(
    asVisitor,
    locale,
    userId,
    { entryCollection, entryId },
    drawn.seen
  );
  // A Menu's picked pages, read as visitors read them, kept for this canvas.
  const entryLinks = useMemo(() => canvasEntryLinksIn(locale), [locale]);
  const base = useMemo(
    () =>
      createStandaloneContext({
        resolveMedia: canvasMediaResolver(readMedia),
        resolveIcon: resolveCanvasIcon,
        ...lists.terms,
        data: lists.data,
        queries: budget,
        diagnostics: true,
        // The canvas acts on a note's action: see `onListSortField`.
        listNoteActions: true,
        // Blocks are selected by a click here: see `PageContext.canvas`.
        canvas: true,
        ...(entryCollection === undefined || entryId === undefined
          ? {}
          : { entry: { id: entryId }, entryCollection }),
        ...(namedQueries === undefined ? {} : { namedQueries }),
        ...(drawn.report === undefined ? {} : { listShown: drawn.report }),
        // A picked form, as the person editing reads it.
        forms: canvasForms(locale, userId),
        // A Menu's picked pages, so its links draw with their titles.
        resolveEntryLinks: entryLinks,
      }),
    [
      entryLinks,
      locale,
      userId,
      readMedia,
      entryCollection,
      entryId,
      lists,
      budget,
      namedQueries,
      drawn.report,
    ]
  );
  return useMemo(() => {
    const empty =
      listsShowingEmpty === undefined || listsShowingEmpty.size === 0
        ? undefined
        : listsShowingEmpty;
    const still =
      listsStillShowing === undefined || listsStillShowing.size === 0
        ? undefined
        : listsStillShowing;
    // The editor's one object again whenever nothing is chosen, waiting,
    // paged or drawn as a visitor sees fewer of.
    if (
      empty === undefined &&
      still === undefined &&
      pagedList === undefined &&
      visitorNotes === undefined
    ) {
      return base;
    }
    return {
      ...base,
      ...(empty === undefined ? {} : { listsShowingEmpty: empty }),
      ...(still === undefined ? {} : { listsStillShowing: still }),
      ...(visitorNotes === undefined
        ? {}
        : { listsShowingVisitors: visitorNotes }),
      // The links lead nowhere on the canvas: a click there selects the
      // list, and the pages after the first are the published route's to
      // draw.
      ...(pagedList === undefined
        ? {}
        : {
            listPage: { nodeId: pagedList, page: 1, href: canvasPageHref },
          }),
    };
  }, [base, listsShowingEmpty, listsStillShowing, pagedList, visitorNotes]);
}

/**
 * What the canvas reads through (its page context and its bindings' values),
 * as the canvas draws with them. The first are drawn at once, the async
 * blocks drawing their waiting marks. Later ones (the kept reads dropped by
 * a save, a new round of picked forms, another language) are drawn in the
 * background: what the canvas shows stays until every block reading through
 * them has answered, so a header's links or a list never blink back to
 * waiting after a save. Only these reads wait; the document an author edits
 * is never held back by them.
 */
export function useDrawnCanvasReads<Reads>(reads: Reads): Reads {
  return useDeferredValue(reads);
}

/**
 * The canvas's context for a round of picked forms (`useFormsShownAgain`):
 * the same object in round 0, and a copy of it made once for each later
 * round. The renderer keeps a Form's drawn output per context, so a copy
 * draws the Forms again from what their providers now say, while a context
 * that has not changed keeps everything it kept.
 */
export function useRenewedForForms(
  context: PageContext | undefined,
  formsRound: number
): PageContext | undefined {
  return useMemo(
    () =>
      formsRound === 0 || context === undefined ? context : { ...context },
    [context, formsRound]
  );
}

/** The document a canvas reads its lists as a visitor of, and its blocks. */
export interface VisitorLists {
  readonly visitor: ListEntriesVisitor;
  /** The blocks the canvas draws, whose lists are counted both ways. */
  readonly nodes: readonly BlockNode[];
}

/** A list the page draws once: its id and what it stores. */
interface DrawnList {
  readonly id: string;
  readonly props: Readonly<Record<string, unknown>>;
}

/**
 * The lists a page draws once each: every collection list but one inside
 * another list's entries, which is drawn once per entry and counts nothing
 * as one list. A list's other slots, its empty state among them, are drawn
 * once, so the lists inside them count.
 */
export function drawnListsOf(nodes: readonly BlockNode[]): DrawnList[] {
  const found: DrawnList[] = [];
  const stack: unknown[] = [...nodes].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isPlainRecord(node) || typeof node.id !== "string") continue;
    const list = node.type === COLLECTION_LIST_TYPE;
    if (list) found.push({ id: node.id, props: propsOf(node.props) });
    stack.push(
      ...childrenOf(node.slots, list ? LIST_ENTRY_SLOT : undefined).reverse()
    );
  }
  return found;
}

/** A stored block's props, or none where it stores something else. */
function propsOf(props: unknown): Readonly<Record<string, unknown>> {
  return isPlainRecord(props) ? props : {};
}

/** A stored block's children, slot by slot, in order, but those of `skipped`. */
function childrenOf(slots: unknown, skipped: string | undefined): unknown[] {
  if (!isPlainRecord(slots)) return [];
  return Object.entries(slots).flatMap(([slot, children]) =>
    slot !== skipped && Array.isArray(children) ? (children as unknown[]) : []
  );
}

/**
 * What a list read as a visitor reads it says, where a visitor sees fewer
 * of its entries than the person editing: "Showing what visitors see: 4 of
 * 6 entries". Nothing where either count is not known, or nothing shrank.
 */
export function visitorListWords(
  own: number | undefined,
  seen: number | undefined
): string | undefined {
  if (own === undefined || seen === undefined || seen >= own) {
    return undefined;
  }
  const noun = own === 1 ? "entry" : "entries";
  return `Showing what visitors see: ${String(seen)} of ${String(own)} ${noun}`;
}

/** The entry the canvas draws, which a related list reads its ids from. */
export interface CanvasEntry {
  readonly entryCollection: string | undefined;
  readonly entryId: string | undefined;
}

/**
 * How many rows a list draws as the person editing reads it: from the same
 * reads the canvas draws it with, kept a while, for every source kind, a
 * related list and a custom source saying no total among them.
 */
function ownShown(
  props: Readonly<Record<string, unknown>>,
  locale: string | undefined,
  userId: string | null,
  { entryCollection, entryId }: CanvasEntry
): Promise<number | undefined> {
  if (props.namedQuery !== undefined && props.namedQuery !== null) {
    return canvasNamedQueriesIn(locale, userId)
      .shown(props)
      .catch(() => undefined);
  }
  const { reads, ctx } = ownListReads(locale, userId, {
    entryCollection,
    entryId,
  });
  // A count that can't be taken says nothing, as the inspector's does.
  return listShownCount(props, ctx, reads.data).catch(() => undefined);
}

/**
 * The reads the canvas draws a collection list with as the person editing,
 * and the page context they are made under: the one place both are built,
 * so a count and a sample read exactly the rows the canvas draws.
 */
function ownListReads(
  locale: string | undefined,
  userId: string | null,
  { entryCollection, entryId }: CanvasEntry
): {
  readonly reads: ReturnType<typeof canvasListReadsIn>;
  readonly ctx: PageContext;
} {
  const reads = canvasListReadsIn(locale, userId);
  const ctx = createStandaloneContext({
    ...reads.terms,
    data: reads.data,
    ...(entryCollection === undefined || entryId === undefined
      ? {}
      : { entry: { id: entryId }, entryCollection }),
  });
  return { reads, ctx };
}

/**
 * Each field's value in one entry a collection list shows (the one the
 * author clicked, `at`, else the first), as the person editing reads it, by
 * the field's path: the binding picker's samples beside the list item's
 * fields. Read through the list's own read and the canvas's provider, whose
 * answers are kept a while, so it is the canvas's own row and reads nothing
 * new while that is held. `undefined` for a list fed by a named query, one
 * naming no collection, one with no entry, or one whose read fails.
 *
 * @param props - the list's stored props
 * @param locale - the language being edited
 * @param userId - the signed-in person, whose reads these are
 * @param entry - the entry the canvas draws, for a list of related entries
 * @param at - the clicked row's place among those the list shows
 * @returns the samples by path, or `undefined`
 */
export async function canvasListSample(
  props: Readonly<Record<string, unknown>>,
  locale: string | undefined,
  userId: string | null,
  entry: CanvasEntry,
  /** The entry's place among those the list shows; the first if absent. */
  at?: number
): Promise<ReturnType<typeof rowPreviews> | undefined> {
  if (props.namedQuery !== undefined && props.namedQuery !== null) {
    return undefined;
  }
  const collection = readListQuery(props).query.collection;
  if (collection === undefined) return undefined;
  const { reads, ctx } = ownListReads(locale, userId, entry);
  const outcome = await readList(props, collection, ctx, {
    find: async query => (await reads.data.find(query)).items,
    claim: () => true,
  });
  // The entry the author clicked, else the first: one the list no longer
  // shows (it changed since the click) reads the first.
  const sampled = outcome.items[at ?? 0] ?? outcome.items[0];
  return sampled === undefined ? undefined : rowPreviews(sampled);
}

/** No list drawn yet. */
const NONE_DRAWN: ReadonlyMap<string, number> = new Map();

/**
 * How many entries each list drew as a visitor of `visitor`'s document reads
 * it, by its node id, told by the lists as they draw (`listShown`), so a tag
 * says what is drawn, the page's allowance and a related list's reads
 * included, never a read made again. Nothing is told while the lists read as
 * the person editing.
 */
function useVisitorDrawnCounts(visitor: ListEntriesVisitor | undefined): {
  readonly report: ((nodeId: string, shown: number) => void) | undefined;
  readonly seen: ReadonlyMap<string, number>;
} {
  const visitorKey =
    visitor === undefined
      ? undefined
      : JSON.stringify([visitor.collection, visitor.id]);
  const [told, setTold] = useState<{
    readonly key: string | undefined;
    readonly counts: ReadonlyMap<string, number>;
  }>({ key: undefined, counts: NONE_DRAWN });
  const report = useMemo(
    () =>
      visitorKey === undefined
        ? undefined
        : (nodeId: string, shown: number) => {
            // Told as a list draws, which may be inside a render: kept on
            // the next turn, and only when it changed, so drawing again with
            // the same count settles.
            queueMicrotask(() => {
              setTold(current => {
                const counts =
                  current.key === visitorKey ? current.counts : NONE_DRAWN;
                if (counts.get(nodeId) === shown) return current;
                const next = new Map(counts);
                next.set(nodeId, shown);
                return { key: visitorKey, counts: next };
              });
            });
          },
    [visitorKey]
  );
  return {
    report,
    seen: told.key === visitorKey ? told.counts : NONE_DRAWN,
  };
}

/**
 * The words each list read as a visitor wears, by its id, where a visitor
 * sees fewer of its entries: what the list drew as a visitor reads it,
 * beside how many rows the person editing reads, from the same reads the
 * canvas draws with. Asked again when what the lists store, or what they
 * drew, changes.
 */
function useVisitorListNotes(
  asVisitor: VisitorLists | undefined,
  locale: string | undefined,
  userId: string | null,
  { entryCollection, entryId }: CanvasEntry,
  /** How many entries each list drew as a visitor reads it, by its id. */
  seen: ReadonlyMap<string, number>
): ReadonlyMap<string, string> | undefined {
  const lists = useMemo(
    () =>
      JSON.stringify(
        asVisitor === undefined ? [] : drawnListsOf(asVisitor.nodes)
      ),
    [asVisitor]
  );
  const collection = asVisitor?.visitor.collection;
  const id = asVisitor?.visitor.id;
  const key = JSON.stringify([
    lists,
    locale ?? "",
    userId,
    collection,
    id,
    entryCollection ?? null,
    entryId ?? null,
    [...seen],
  ]);
  const [found, setFound] = useState<{
    readonly key: string;
    readonly notes: ReadonlyMap<string, string>;
  }>();
  useEffect(() => {
    if (collection === undefined || id === undefined) return;
    const drawn = JSON.parse(lists) as DrawnList[];
    if (drawn.length === 0) return;
    let live = true;
    const entry = { entryCollection, entryId };
    void Promise.all(
      drawn.map(async list => {
        // What the list drew as a visitor reads it, as it told it; nothing
        // is said of a list that has not drawn yet.
        const shown = seen.get(list.id);
        if (shown === undefined) return [list.id, undefined] as const;
        const own = await ownShown(list.props, locale, userId, entry);
        return [list.id, visitorListWords(own, shown)] as const;
      })
    ).then(counted => {
      if (!live) return;
      const notes = new Map<string, string>();
      for (const [list, words] of counted) {
        if (words !== undefined) notes.set(list, words);
      }
      setFound({ key, notes });
    });
    return () => {
      live = false;
    };
  }, [
    key,
    lists,
    locale,
    userId,
    collection,
    id,
    entryCollection,
    entryId,
    seen,
  ]);
  return found?.key === key && found.notes.size > 0 ? found.notes : undefined;
}

/** Where a page link points on the canvas: an anchor naming the page. */
function canvasPageHref(page: number): string {
  return `#page-${String(page)}`;
}

/** How long the canvas waits before asking again for queries it could not read. */
const RETRY_FIRST_MS = 2000;
/** The longest it waits between asks, however many have failed. */
const RETRY_MOST_MS = 60_000;

/** The wait before ask number `attempt` (from 1), doubling to its cap. */
export function namedHostRetryDelay(attempt: number): number {
  return Math.min(
    RETRY_FIRST_MS * 2 ** Math.max(0, attempt - 1),
    RETRY_MOST_MS
  );
}

/**
 * The canvas's host for named queries in `locale`, once the site's queries
 * are read; `undefined` until then, so a list whose source is one draws its
 * template rather than a failure. A read that fails is asked again, after a
 * wait that grows to a cap, so one failed request never leaves the canvas
 * without its queries for the rest of the session.
 */
function useCanvasNamedHost(
  locale: string | undefined,
  userId: string | null,
  visitor: ListEntriesVisitor | undefined
): NamedQueryHost | undefined {
  const [found, setFound] = useState<{
    readonly locale: string | undefined;
    readonly userId: string | null;
    readonly visitorKey: string | undefined;
    readonly host: NamedQueryHost;
  }>();
  // The visitor by its parts, so a new object naming the same document asks
  // for nothing again.
  const visitorCollection = visitor?.collection;
  const visitorId = visitor?.id;
  const visitorKey =
    visitorCollection === undefined || visitorId === undefined
      ? undefined
      : JSON.stringify([visitorCollection, visitorId]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    canvasNamedQueriesIn(
      locale,
      userId,
      visitorCollection === undefined || visitorId === undefined
        ? undefined
        : { collection: visitorCollection, id: visitorId }
    )
      .host()
      .then(
        host => {
          if (live) setFound({ locale, userId, visitorKey, host });
        },
        () => {
          // The shared read keeps no failure, so the next ask reads again.
          if (!live) return;
          retry = setTimeout(
            () => setAttempt(count => count + 1),
            namedHostRetryDelay(attempt + 1)
          );
        }
      );
    return () => {
      live = false;
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [locale, userId, visitorCollection, visitorId, visitorKey, attempt]);
  // The host for THIS person, language and visitor only, so one never draws
  // another's.
  return found !== undefined &&
    found.locale === locale &&
    found.userId === userId &&
    found.visitorKey === visitorKey
    ? found.host
    : undefined;
}
