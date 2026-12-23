/**
 * `core/collection-loop` — repeat a slot template over queried entries.
 *
 * The dynamic third of the DX gate: an async render, so a block that reads data
 * is an ordinary server component rather than a second rendering mode. This is
 * the whole reason the render contract is one function. Gutenberg's dynamic
 * blocks re-render through a REST round trip per change, a mechanism its own
 * docs now disown as legacy, and Elementor V3 asks for a PHP `render()` plus a
 * duplicate JS template for live preview. Here the canvas and the page run the
 * same function.
 *
 * Failure is contained rather than fatal: a query that throws draws the list's
 * empty state and the page survives, and an author looking (the editor, a
 * preview) is told what failed. That is the "strict at publish, forgiving at
 * render" half of the migration policy applied to data — a page that cannot
 * reach its database should degrade, not disappear. How the stored query
 * becomes reads is `list-read`'s.
 *
 * The template is drawn once per entry rather than drawn once and copied, with
 * the entry named on the context each time. That is the whole reason a slot is
 * something a block DRAWS rather than something it receives finished: handed
 * finished output, a repeater could only stamp the same picture, and nothing
 * inside it could show its own entry's fields.
 *
 * @module blocks/library/collection-loop
 */
import {
  type BlockDefinition,
  type BlockNode,
  blockTypeClassName,
  CHILD_GAP_CLASS,
  COLLECTION_LIST_TYPE,
  defineBlock,
  NAMED_QUERY_TEXT,
  type ListFilter,
  type ListNamedQuery,
  type ListRelation,
  toOneParagraph,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

import type { BlockRenderArgs, ListPageContext, PageContext } from "../context";
import { LIST_ACTION_ATTRIBUTE, LIST_REF_ATTRIBUTE } from "../editor-markers";
import type { LinkComponent } from "../link-element";
import { registeredBlocks } from "../resolver";

import { COLLECTIONS } from "./categories";
import {
  CONTAINER_CHILD_GAP,
  CONTAINER_SUPPORTS,
  containerContentModel,
  CONTENT_WIDTH_PROPS,
  type ContainerProps,
  rootTagOf,
  withContentWidth,
} from "./container";
import { htmlTagProp } from "./html-tags";
import { withReadAhead } from "./list-batch";
import { withListEntry } from "./list-entries";
import { ListPages } from "./list-pages";
import {
  listPagesOf,
  listPageWindow,
  namedListBase,
  readList,
  wholeCount,
  type ListOutcome,
} from "./list-read";
import { readNamedList, refuseBlockedRun } from "./named-read";
import { readClaimOf } from "./props";

export interface CollectionLoopProps
  extends Pick<ContainerProps, "as" | "contained" | "contentWidth"> {
  /** The collection queried, or the collection a related source's entries are in. */
  collection?: string;
  /** How many entries at most: 1 to 100. */
  limit?: number;
  /**
   * Sort keys, comma-separated, `-field` descending. The id breaks ties, and
   * empty values come last either way. A key the reader refuses lists in id
   * order instead, and an author is told.
   */
  sort?: string;
  /** Filter rows, all of which an entry must meet. */
  filters?: ListFilter[];
  /** How many matching entries to skip, from 0. */
  offset?: number;
  /** The to-many relation of the page's entry or the outer item to list. */
  relation?: ListRelation;
  /**
   * Split into pages of `limit` entries, each at its own address
   * (`/news/page/2`), with links between them. One list on a page may be.
   */
  paginate?: boolean;
  /**
   * A custom source: a named query a developer registered, and a literal for
   * each of its inputs. The list's whole source, so `collection`,
   * `relation`, `filters` and `sort` are absent beside it.
   *
   * @experimental
   */
  namedQuery?: ListNamedQuery;
}

/**
 * The key for one iteration.
 *
 * The row's own key when it has one, of either type a database hands back,
 * and its position otherwise: an entry's id, or the field a named query
 * declares its rows keyed by. Falling back for a numeric key would give every
 * row in a numerically-keyed collection a positional key, which is exactly
 * the case where reordering silently reuses the wrong DOM node.
 */
export function listItemKey(
  item: Readonly<Record<string, unknown>>,
  index: number,
  keyField = "id"
): string | number {
  const key = item[keyField];
  return typeof key === "string" || typeof key === "number" ? key : index;
}

/**
 * This block's registered name, used for the definition and for the class each
 * entry's wrapper wears. The engine's, so the validator and the renderer name
 * one block.
 */
const COLLECTION_LOOP_BLOCK = COLLECTION_LIST_TYPE;

/**
 * The classes an entry's wrapper wears: the block-type class and the gap
 * marker, and only those.
 *
 * The loop spaces its children by its `childGap`, written as a rule on the
 * block-type class and the gap marker together. On the loop itself that
 * separates one entry from the next; worn by each entry's wrapper, the same
 * rule spaces the blocks inside an entry exactly as it spaces the template
 * when no collection is configured. The node class stays on the loop alone,
 * so an author's styling of the loop (a flex row of entries, say) applies to
 * the loop and not to every entry.
 */
const ENTRY_CLASS = `${blockTypeClassName(COLLECTION_LOOP_BLOCK)} ${CHILD_GAP_CLASS}`;

/**
 * The note an author sees about a list's read, and a visitor never: drawn
 * only when the context says an author is looking. Unstyled here; the
 * editor's chrome styles it by its data attribute.
 */
function diagnosticNote(
  outcome: ListOutcome,
  ctx: PageContext
): ReactElement | null {
  if (ctx.diagnostics !== true || outcome.diagnostic === undefined) return null;
  const { kind, message, ref } = outcome.diagnostic;
  // One action, on the editor's canvas only: a sort that fell back is fixed
  // by choosing another field, which the canvas takes the author to. A failed
  // read has no one fix, so its note stays words alone, except that the log
  // reference a failed run names can be copied, to quote to a developer.
  const offersChoice = ctx.listNoteActions === true && kind === "sort-fallback";
  const offersCopy = ctx.listNoteActions === true && ref !== undefined;
  return (
    <div role="status" data-nx-list-diagnostic={kind}>
      <span>
        <NoteWords message={message} reference={ref} /> Only you see this
        message.
      </span>
      {offersChoice ? (
        <button
          type="button"
          {...{ [LIST_ACTION_ATTRIBUTE]: "choose-sort-field" }}
        >
          Choose a field
        </button>
      ) : null}
      {offersCopy ? (
        <button
          type="button"
          aria-label={`${NAMED_QUERY_TEXT.copyRef} ${ref}`}
          {...{
            [LIST_ACTION_ATTRIBUTE]: "copy-ref",
            [LIST_REF_ATTRIBUTE]: ref,
          }}
        >
          {/* Both words drawn, one shown: the canvas marks the button copied
              for a moment, and its sheet shows the second word then. */}
          <span data-nx-list-copy="ready">{NAMED_QUERY_TEXT.copyRef}</span>
          <span data-nx-list-copy="done">{NAMED_QUERY_TEXT.copiedRef}</span>
        </button>
      ) : null}
    </div>
  );
}

/**
 * A note's words, the log reference among them set apart as code, so it
 * reads as the exact text to quote and selects as one word.
 */
function NoteWords({
  message,
  reference,
}: {
  message: string;
  reference: string | undefined;
}): ReactElement {
  const at = reference === undefined ? -1 : message.indexOf(reference);
  if (reference === undefined || at < 0) return <>{message}</>;
  return (
    <>
      {message.slice(0, at)}
      <code data-nx-list-ref="">{reference}</code>
      {message.slice(at + reference.length)}
    </>
  );
}

/**
 * The marks on a list's root an editor tags it with, while an author is
 * looking: that its author chose a new source that waits for an input, and
 * that it draws what a visitor reads, each with the tag's words.
 */
function tagMarks(ctx: PageContext, nodeId: string): Record<string, string> {
  if (ctx.diagnostics !== true) return {};
  const still = ctx.listsStillShowing?.get(nodeId);
  const visitors = ctx.listsShowingVisitors?.get(nodeId);
  return {
    ...(still === undefined ? {} : { "data-nx-list-still": still }),
    ...(visitors === undefined ? {} : { "data-nx-list-visitors": visitors }),
  };
}

/**
 * Tell an editor that asks how many entries a list drew, only while an
 * author is looking, and only for a list drawn once: one inside another
 * list's entries is drawn once per entry, under one id, which no single
 * count describes. A throw from the editor's handler is contained, so it
 * never fails the list.
 */
function reportShown(ctx: PageContext, nodeId: string, shown: number): void {
  if (ctx.diagnostics !== true || ctx.listShown === undefined) return;
  if (ctx.item !== undefined) return;
  try {
    ctx.listShown(nodeId, shown);
  } catch {
    // The editor's own concern; the list is drawn regardless.
  }
}

/**
 * Why a list an author is looking at draws its empty state: they chose to
 * see it, no entry matched, or the read failed. Written on the list's root
 * for the editor's chrome, which tags the list with it, and only while an
 * author is looking.
 */
type EmptyBecause = "chosen" | "none" | "failed";

/** The marks on a list's root saying it draws its empty state, and why. */
function emptyMarks(
  ctx: PageContext,
  because: EmptyBecause | undefined
): Record<string, string> {
  return ctx.diagnostics === true && because !== undefined
    ? { "data-nx-list-shows": "empty", "data-nx-list-empty-because": because }
    : {};
}

/**
 * The context a list's template is drawn with when the list reads nothing:
 * with NO item, not the item of a list around this one. What this list's
 * item decides inside it would otherwise be judged, and shown, by an
 * unrelated entry; with none, it fails closed instead.
 */
function withoutItem(ctx: PageContext): PageContext {
  const {
    item: _outerItem,
    itemSource: _outerSource,
    itemQuery: _outerQuery,
    itemFollowed: _outerRows,
    itemPosition: _outerPosition,
    ...rest
  } = ctx;
  return rest;
}

/**
 * The entries a list draws, and the context each is drawn with: the list's
 * read for a collection or a relation, or its named query's run.
 */
interface ListRead {
  readonly outcome: ListOutcome;
  readonly itemContext: (item: Record<string, unknown>) => PageContext;
  /** The field each row is keyed by; an entry's id when absent. */
  readonly rowKey?: string;
  /** How many entries match before the window, where the read says. */
  readonly matching?: number;
  /**
   * The collection the entries are entries of, when they are one's: what
   * their item bindings' relations are read ahead in.
   */
  readonly entriesOf?: string;
}

/**
 * The page this render draws of the list `nodeId`, when the route pages it:
 * the one list it names, so no other list on the page is paged by its
 * address.
 */
function pagingOf(
  props: CollectionLoopProps,
  ctx: PageContext,
  nodeId: string
): ListPageContext | undefined {
  return props.paginate === true && ctx.listPage?.nodeId === nodeId
    ? ctx.listPage
    : undefined;
}

/**
 * A list whose source is a named query, read; `undefined` for any other
 * list. Claims nothing up front: each read the query makes claims its own.
 * Where the route pages the list, its run is asked for the page drawn, and
 * must say how many rows match, which its links are counted from.
 */
async function readNamedSource(
  props: CollectionLoopProps,
  ctx: PageContext,
  nodeId: string,
  paging: ListPageContext | undefined
): Promise<ListRead | "template" | undefined> {
  const base = namedListBase(props);
  if (base === undefined) return undefined;
  if (ctx.namedQueries === undefined) return "template";
  const itemOf =
    (rowsCollection: string | undefined, query: string) =>
    (item: Record<string, unknown>): PageContext => ({
      ...ctx,
      item,
      itemQuery: query,
      // A collection's entries bind as that collection's; rows of a declared
      // schema bind as the query's, never as the outer list's collection.
      itemSource: rowsCollection,
    });
  if ("blocking" in base) {
    refuseBlockedRun(ctx.namedQueries, props.namedQuery, nodeId);
    return {
      outcome: {
        items: [],
        failed: true,
        diagnostic: {
          kind: "query-failed",
          message: `This list couldn't load its entries, so visitors see its empty state. ${base.blocking}`,
        },
      },
      itemContext: item => ({ ...ctx, item }),
    };
  }
  const outcome = await readNamedList(
    base.named,
    listPageWindow(
      { limit: base.limit, offset: base.offset },
      paging?.page ?? 1
    ),
    { ...ctx, namedQueries: ctx.namedQueries },
    nodeId,
    { counted: paging !== undefined }
  );
  return {
    outcome,
    itemContext: itemOf(outcome.rowsCollection, base.named.name),
    ...(outcome.rowsCollection === undefined
      ? {}
      : { entriesOf: outcome.rowsCollection }),
    ...(outcome.rowKey === undefined ? {} : { rowKey: outcome.rowKey }),
    ...(outcome.total === undefined ? {} : { matching: outcome.total }),
  };
}

/**
 * The links between a list's pages, under its entries, when the route pages
 * it and its read succeeded: counted by the route where it served this page
 * by a count, and otherwise from the read's own count of matching entries.
 */
function pageLinks(
  paging: ListPageContext | undefined,
  read: Pick<ListRead, "outcome" | "matching">,
  props: CollectionLoopProps,
  partClass: BlockRenderArgs<CollectionLoopProps>["partClass"],
  linkComponent: LinkComponent | undefined
): ReactElement | null {
  if (paging === undefined || read.outcome.failed) return null;
  return (
    <ListPages
      {...(linkComponent === undefined ? {} : { linkComponent })}
      page={paging.page}
      pages={
        // The route's own count where it served this page by one, so the
        // links never depend on a total this read may not report.
        paging.pages ??
        (read.matching === undefined ? 1 : listPagesOf(props, read.matching))
      }
      href={paging.href}
      parts={{
        nav: partClass("pages"),
        link: partClass("page-link"),
        current: partClass("current-page"),
        gap: partClass("page-gap"),
      }}
    />
  );
}

export async function renderCollectionLoop({
  props,
  node,
  renderSlot,
  className: ownClassName,
  partClass,
  ctx,
}: BlockRenderArgs<CollectionLoopProps>): Promise<ReactElement> {
  // Boxed or full width, as every container is, and its own tag: an unknown
  // stored one falls back to a `div`, as every container's does.
  const className = withContentWidth(ownClassName, props);
  const Tag = rootTagOf(props);
  // An author asked to design what visitors see when nothing matches: the
  // empty state alone, with nothing read. Only where an author is looking.
  if (
    ctx.diagnostics === true &&
    ctx.listsShowingEmpty?.has(node.id) === true
  ) {
    return (
      <Tag
        className={className}
        {...emptyMarks(ctx, "chosen")}
        {...tagMarks(ctx, node.id)}
      >
        {renderSlot("empty")}
      </Tag>
    );
  }
  // The page this render draws, when the route pages this list.
  const paging = pagingOf(props, ctx, node.id);
  // A custom source runs the developer's named query, as the page builder
  // registered it, with a reader limited to what it declares.
  const named = await readNamedSource(props, ctx, node.id, paging);
  if (named === "template") {
    // No host runs named queries here, as no data source answers a
    // collection: the template, once, so an author still sees it, with no
    // item, as an unconfigured list draws it.
    return (
      <Tag className={className} {...tagMarks(ctx, node.id)}>
        {renderSlot("children", withoutItem(ctx))}
      </Tag>
    );
  }
  if (named !== undefined) {
    // Rows that are a collection's entries read ahead as a list of that
    // collection's entries does, drawn with the query's own item context.
    return drawList(
      await withReadAhead(named, node, ctx, named.entriesOf),
      {
        className,
        Tag,
        renderSlot,
        ctx,
        nodeId: node.id,
        hasItem: hasItem(node),
      },
      pageLinks(paging, named, props, partClass, ctx.link)
    );
  }
  // A cleared text field persists as an empty string, which is a collection
  // nobody named rather than a collection called "". Querying for it fails, the
  // failure is swallowed below, and the block renders empty instead of showing
  // its template the way an unconfigured loop is supposed to.
  const collection =
    typeof props.collection === "string" && props.collection.trim() !== ""
      ? props.collection.trim()
      : undefined;
  const { data } = ctx;
  if (collection === undefined || data === undefined) {
    // Nothing to query against, so the block renders its template once rather
    // than vanishing: an author placing a loop before choosing a collection
    // still sees what they are building.
    return (
      <Tag className={className} {...tagMarks(ctx, node.id)}>
        {renderSlot("children", withoutItem(ctx))}
      </Tag>
    );
  }
  // A loop inside a loop runs once per entry of the outer one, so depth in a
  // document becomes multiplication in queries. Claiming from a shared
  // allowance before reading is what keeps a page bounded; without one the
  // renderer is not counting, which is the editor drawing a single block.
  // The list a route pages had its first read claimed for it before any
  // block was drawn, so it does not claim again.
  // Past the allowance the list draws what visitors see when nothing
  // matches, its designed empty state, as a list whose data is missing does,
  // with no item: not the item of a list around this one.
  const claim = { ...readClaimOf(node), kind: "entries" } as const;
  if (paging?.claimed !== true && ctx.queries?.take(claim) === false) {
    // Refused its read, it draws no entry, and says so as a list that drew.
    reportShown(ctx, node.id, 0);
    return (
      <Tag
        className={className}
        {...emptyMarks(ctx, "none")}
        {...tagMarks(ctx, node.id)}
      >
        {renderSlot("empty", withoutItem(ctx))}
      </Tag>
    );
  }
  // The count of matching entries, as the read reports it, for the links.
  let matching: number | undefined;
  // Never throws: a page that cannot reach its data draws the list's empty
  // state rather than failing, and an author is told why.
  const outcome = await readList(
    props,
    collection,
    ctx,
    {
      find: async query => {
        const result = await data.find(query);
        // A provider's own answer, held to what a count can be, as the
        // route's count holds it: anything else draws no links, rather than
        // links to `/page/NaN` the route would never serve.
        matching = wholeCount(result.total);
        return Array.isArray(result.items) ? [...result.items] : [];
      },
      claim: () => ctx.queries?.take(claim) !== false,
    },
    paging?.page
  );
  // What the entries' template reads, read ahead for all of them at once, so
  // the list's cost does not grow with its length.
  // An ordinary entry: the item is no named query's row, whatever the list
  // around this one shows. Read ahead and drawn with the same context, so the
  // read-ahead asks only for what each entry draws.
  const contextOf = (item: Record<string, unknown>): PageContext => ({
    ...ctx,
    item,
    itemSource: collection,
    itemQuery: undefined,
  });
  // Where an author is looking at a collection with nothing to show, the
  // item is drawn with sample entries instead, read ahead as entries are so
  // its bindings fill from them. A failed read keeps its empty state.
  const samples = samplesFor(outcome, props, paging, ctx, collection, node);
  const read = await withReadAhead(
    {
      outcome: samples === undefined ? outcome : { ...outcome, items: samples },
      itemContext: contextOf,
    },
    node,
    ctx,
    collection
  );
  // The links between pages, under the entries, when the route pages this
  // list and its read said how many entries it matches.
  const pages = pageLinks(
    paging,
    { outcome, ...(matching === undefined ? {} : { matching }) },
    props,
    partClass,
    ctx.link
  );
  return drawList(
    read,
    {
      className,
      Tag,
      renderSlot,
      ctx,
      nodeId: node.id,
      hasItem: hasItem(node),
      sampled: samples !== undefined,
    },
    pages
  );
}

/**
 * Whether a list's read asks for the collection's entries from the first,
 * unnarrowed: no filters, no related source, none skipped, its first page.
 * Only then does an empty read mean the collection has nothing visitors can
 * read, which is when samples stand in; a narrowed read that matched nothing
 * shows its empty state, so the author sees that nothing matched.
 */
function readsEveryEntry(
  props: CollectionLoopProps,
  paging: { readonly page?: number | undefined } | undefined
): boolean {
  return (
    (props.filters ?? []).length === 0 &&
    props.relation === undefined &&
    (props.offset ?? 0) === 0 &&
    (paging?.page ?? 1) <= 1
  );
}

/**
 * The sample entries a read that came back empty is drawn with for an
 * author: only for an unnarrowed read that did not fail, else none.
 */
function samplesFor(
  outcome: { readonly items: readonly unknown[]; readonly failed: boolean },
  props: CollectionLoopProps,
  paging: { readonly page?: number | undefined } | undefined,
  ctx: PageContext,
  collection: string,
  node: BlockNode
): readonly Record<string, unknown>[] | undefined {
  if (outcome.items.length > 0 || outcome.failed) return undefined;
  return readsEveryEntry(props, paging)
    ? sampleItems(ctx, collection, node)
    : undefined;
}

/**
 * The field kind a sample gives a value bound into a prop of `type`: the
 * kinds `sampleValue` draws a value for, so one rule says what a sample holds.
 * A picture, a link or a reference gets none, and draws its own empty state.
 */
const SAMPLE_KIND_OF_PROP: Readonly<Record<string, string>> = {
  text: "text",
  textarea: "text",
  email: "text",
  code: "text",
  select: "text",
  radio: "text",
  number: "number",
  date: "date",
  checkbox: "checkbox",
};

/**
 * The fields the list's item binds, each with the kind of the prop it fills:
 * what a sample entry needs where the page knows no fields of its own, as on
 * an editor's canvas. Read from the blocks registered where the item is drawn
 * (`registeredBlocks`): the editor's own registry on its canvas, the only
 * place samples are drawn. A list inside the item binds its own entries, so
 * its blocks are left out.
 */
function boundItemFields(
  node: BlockNode
): readonly { readonly name: string; readonly type: string }[] {
  const found = new Map<string, string>();
  const blocks = registeredBlocks();
  const visit = (nodes: readonly BlockNode[]): void => {
    for (const child of nodes) {
      const props = blocks.get(child.type)?.props;
      for (const [prop, binding] of Object.entries(child.bindings ?? {})) {
        const kind = SAMPLE_KIND_OF_PROP[props?.[prop]?.type ?? ""];
        if (
          kind !== undefined &&
          binding.source === "item" &&
          binding.list === undefined &&
          !found.has(binding.$bind)
        ) {
          found.set(binding.$bind, kind);
        }
      }
      if (child.type === COLLECTION_LIST_TYPE) continue;
      for (const slot of Object.values(child.slots ?? {})) visit(slot);
    }
  };
  visit(node.slots?.children ?? []);
  return [...found].map(([name, type]) => ({ name, type }));
}

/** How many sample items a list with nothing to show draws for an author. */
const SAMPLE_COUNT = 3;

/**
 * The attribute on a sample item, which the editor's canvas greys and tags
 * "Sample". Spelled again in the editor's canvas sheet, whose test draws this
 * block to find it, so the two cannot drift apart unseen.
 */
const LIST_SAMPLE_ATTRIBUTE = "data-nx-list-sample";

/** A sample value for a field, by its kind, numbered for its item. */
function sampleValue(
  field: { readonly name: string; readonly type: string },
  index: number
): unknown {
  const number = index + 1;
  switch (field.type) {
    case "text":
    case "email":
    case "url":
      return `Sample ${field.name} ${String(number)}`;
    case "textarea":
      return "A few words about this entry, so the item can be designed.";
    case "number":
      return number;
    case "checkbox":
      return true;
    case "date":
      return new Date(Date.UTC(2026, 0, number)).toISOString();
    default:
      // Pictures, relations and the rest draw their own empty state.
      return null;
  }
}

/**
 * The sample entries an author designs the item with while the collection
 * shows nothing: one value per field by its kind, from the fields the page
 * knows the collection has. Only where an author is looking; `undefined`
 * on a page a visitor is served, which never draws a sample.
 */
function sampleItems(
  ctx: PageContext,
  collection: string,
  node: BlockNode
): readonly Record<string, unknown>[] | undefined {
  if (ctx.diagnostics !== true) return undefined;
  // The page's own knowledge of the collection's fields where it has it,
  // else what the item binds, by the props it fills: an editor's canvas
  // carries no field shapes outside its visitor view.
  const shapes = ctx.fieldShapes?.fieldsOf({ collection });
  const fields = shapes ?? boundItemFields(node);
  return Array.from({ length: SAMPLE_COUNT }, (_, index) => ({
    id: `sample-${String(index + 1)}`,
    ...Object.fromEntries(
      fields.map(field => [field.name, sampleValue(field, index)])
    ),
  }));
}

/** Whether a list's item holds any block: its stored `children` slot. */
function hasItem(node: BlockNode): boolean {
  return (node.slots?.children?.length ?? 0) > 0;
}

/**
 * A list drawn from its read: each entry with the template, or the empty
 * state, then the links between its pages when it has them.
 */
function drawList(
  read: ListRead,
  args: Pick<
    BlockRenderArgs<CollectionLoopProps>,
    "className" | "renderSlot" | "ctx"
  > & {
    readonly nodeId: string;
    readonly Tag: ReturnType<typeof rootTagOf>;
    /** The entries are samples, drawn for an author over an empty read. */
    readonly sampled?: boolean;
    /** Whether the item holds any block to draw per entry. */
    readonly hasItem: boolean;
  },
  pages: ReactElement | null = null
): ReactElement {
  const { outcome, itemContext } = read;
  const { className, Tag, renderSlot, ctx } = args;
  // How many entries this list drew, told to an editor that asks, so what
  // it says of the list is of what is drawn, never of a read made again.
  // Samples are no entries: the list drew none of the collection's.
  const sampled = args.sampled === true;
  reportShown(ctx, args.nodeId, sampled ? 0 : outcome.items.length);
  // An item with no blocks yet draws nothing for any entry. Where an author
  // is looking, the list then holds nothing at all, so the editor treats it
  // as the empty container it is, with a box and a "+" to fill it, rather
  // than a row of empty entries no taller than a line. A visitor's page is
  // drawn as before.
  const itemless = ctx.diagnostics === true && !args.hasItem;
  const note = diagnosticNote(outcome, ctx);
  const marks = {
    ...emptyMarks(
      ctx,
      outcome.items.length > 0 ? undefined : outcome.failed ? "failed" : "none"
    ),
    ...tagMarks(ctx, args.nodeId),
  };
  // Nothing matched, or the read failed: the designable empty state, as a
  // visitor sees it. Otherwise each entry, drawn with the template.
  const content =
    outcome.items.length === 0
      ? renderSlot("empty")
      : itemless
        ? null
        : outcome.items.map((item, index) => (
            <div
              key={listItemKey(item, index, read.rowKey)}
              className={ENTRY_CLASS}
              // A sample, which the editor greys and tags "Sample".
              {...(sampled ? { [LIST_SAMPLE_ATTRIBUTE]: "" } : {})}
            >
              {/* Drawn again per entry, with this entry on the context, so
                anything inside the template reads its own values rather than
                the first entry's. Its source goes with it, so an item
                binding is checked against that source's fields. */}
              {renderSlot(
                "children",
                // Recorded among the entries of the lists around what it
                // draws, for a binding inside naming this list.
                withListEntry(
                  {
                    ...itemContext(item),
                    // Its place among the entries, after the places of the
                    // entries around it: what tells its blocks' copies apart.
                    itemPosition:
                      ctx.itemPosition === undefined
                        ? String(index)
                        : `${ctx.itemPosition}-${index}`,
                  },
                  args.nodeId
                )
              )}
            </div>
          ));
  // The note, when an author is looking, goes above what visitors see.
  return (
    <Tag className={className} {...marks}>
      {note}
      {content}
      {pages}
    </Tag>
  );
}

/** A page link's own colours, in both themes, from the site's tokens. */
const PAGE_LINK_BORDER = {
  width: {
    blockStart: "1px",
    blockEnd: "1px",
    inlineStart: "1px",
    inlineEnd: "1px",
  },
  style: "solid",
} as const;

/** How a link to one of a list's pages looks: a box a finger can hit, its border, its colours. */
const PAGE_LINK_LOOK = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  boxSizing: "border-box",
  minWidth: "2.5rem",
  minHeight: "2.5rem",
  padding: { inlineStart: "0.75rem", inlineEnd: "0.75rem" },
  borderRadius: "6px",
  border: {
    ...PAGE_LINK_BORDER,
    color: { $token: "color.border-strong" },
  },
  backgroundColor: { $token: "color.background" },
  color: { $token: "color.text" },
  textDecoration: "none",
} as const;

/**
 * The links between a list's pages, named so a site styles them as it
 * styles the list. They must read as controls in a host whose reset strips
 * a link of everything but its text, so each states a box, a border a person
 * can see (`color.border-strong`, the one that clears 3:1 against the page)
 * and a size a finger can hit; the current page is filled with the primary
 * colour. Colours are tokens, so both themes hold.
 */
const COLLECTION_LOOP_PARTS = {
  pages: {
    baseStyles: {
      base: {
        base: {
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "0.5rem",
          margin: { blockStart: "2rem" },
        },
      },
    },
  },
  "page-link": {
    baseStyles: {
      base: { base: PAGE_LINK_LOOK },
      hover: {
        base: { backgroundColor: { $token: "color.surface" } },
      },
    },
  },
  // The current page is a part of its own, which it alone wears, rather than a state laid over a
  // plain link's look: two parts' rules weigh the same and are written in their names' order, so
  // the plain link's would win. It takes the link's whole look, filled with the primary colour.
  "current-page": {
    baseStyles: {
      base: {
        base: {
          ...PAGE_LINK_LOOK,
          border: { ...PAGE_LINK_BORDER, color: { $token: "color.primary" } },
          backgroundColor: { $token: "color.primary" },
          color: { $token: "color.background" },
        },
      },
      // Kept filled under the pointer.
      hover: {
        base: { backgroundColor: { $token: "color.primary" } },
      },
    },
  },
  "page-gap": {
    baseStyles: {
      base: {
        base: {
          // In the text colour around it, so a pager inside a coloured
          // container shows its gap in that colour.
          padding: { inlineStart: "0.25rem", inlineEnd: "0.25rem" },
        },
      },
    },
  },
} as const;

/** A new list's order: newest first, by the date every entry is created on. */
const NEWEST_FIRST = "-createdAt";

/** What a new list's empty state says until the author writes their own. */
const NOTHING_HERE_YET = "Nothing here yet.";

// Defined against the ENGINE's `defineBlock`, not the plugin SDK's: the engine
// declares the contract and the SDK re-exports it for third parties. The
// context is named rather than augmented, so a block compiled against the
// published types is typed the same as one compiled here. See `./index.ts`.
export const collectionLoop: BlockDefinition<CollectionLoopProps, PageContext> =
  defineBlock({
    name: COLLECTION_LOOP_BLOCK,
    version: 1,
    // What an author reads, in the Add panel and the block card: one plain
    // line. What the block does, for whoever maintains it: Repeats its children
    // once per entry in a collection. Renders its template once while no
    // collection is chosen, and renders empty when the data source cannot be
    // reached.
    description: "Repeats its contents for each entry in a collection.",
    // Palette metadata. The category is imported rather than spelled here so
    // nineteen blocks cannot drift into nineteen headings; keywords are what
    // let a search for a word the description never uses still find this.
    // Named "Collection list" for authors; the stored type keeps its old
    // name, so pages already saved still name this block, and "loop" stays a
    // keyword so a search for the old name finds it.
    editor: {
      label: "Collection list",
      icon: "loop",
      category: COLLECTIONS,
      keywords: ["repeat", "query", "entries", "dynamic", "loop"],
    },
    props: {
      // Still text, as stored: `display` asks the editor to offer the site's
      // collections, and the sort keys of the collection `collectionProp`
      // names, rather than a field to type a slug or a key into. The editor
      // draws all of a list's query as one group where `collection` sits,
      // asked for by `display: "listFilters"`; the shapes are the engine's
      // `readListQuery`, which every reader shares.
      collection: {
        label: "Show entries from",
        section: "Entries",
        type: "text",
        display: "collection",
      },
      relation: {
        label: "Related entries",
        section: "Entries",
        type: "object",
        display: "listRelation",
        collectionProp: "collection",
      },
      filters: {
        label: "Filters",
        section: "Entries",
        type: "array",
        display: "listFilters",
        collectionProp: "collection",
      },
      sort: {
        label: "Sort",
        section: "Entries",
        type: "text",
        display: "sort",
        collectionProp: "collection",
      },
      limit: {
        label: "How many",
        section: "Entries",
        type: "number",
        min: 1,
        max: 100,
      },
      offset: { label: "Skip", section: "Entries", type: "number", min: 0 },
      // A custom source: a named query a developer registered, and a value
      // for each of its inputs, `{ name, params }`. Drawn by the same group
      // as the rest of the query, in its Source menu and Inputs.
      namedQuery: {
        label: "Custom source",
        section: "Entries",
        type: "object",
        display: "listNamedQuery",
      },
      paginate: {
        label: "Split into pages",
        section: "Entries",
        type: "checkbox",
      },
      // The element the list renders, as every container chooses one. Left
      // out, a `div`, as every list stored before it was offered renders.
      as: htmlTagProp(["div", "section", "article"]),
      ...CONTENT_WIDTH_PROPS,
    },
    // A new list shows six entries, newest first: `createdAt` is the date
    // every collection keeps unless it turns timestamps off, and where it
    // doesn't the reader lists in creation order and the author is told.
    defaultProps: {
      as: "div",
      limit: 6,
      sort: NEWEST_FIRST,
      contained: false,
    },
    // No source: a block is placed with its example's props, and a new list
    // starts by asking on the canvas which entries it shows.
    example: { props: {} },
    slots: {
      // The template repeated per entry, structurally editable.
      //
      // It declares no starting children, and `contentOnly` would forbid exactly
      // the edits that fill it: an author could never insert the blocks the loop
      // repeats, so the loop could never show an entry. Locking is worth having
      // once there is a way to lock a FINISHED body; locking an empty one only
      // prevents it from being written.
      //
      // Nor could a default supply that body. What one entry should look like is
      // a property of the collection being looped, which this block cannot see
      // from its own declaration.
      children: {},
      // Drawn in place of the entries when none match, or when the read
      // failed, so a visitor sees a designed "nothing here yet" rather than
      // a gap. A new list starts it with a Text saying so; emptied, the list
      // shows nothing, as it always did.
      empty: {
        defaultBlock: [
          {
            type: "core/text",
            props: { text: toOneParagraph(NOTHING_HERE_YET).value },
          },
        ],
      },
    },
    parts: COLLECTION_LOOP_PARTS,
    // Spaces one entry from the next, as any container spaces its blocks.
    childGap: CONTAINER_CHILD_GAP,
    // The same style capabilities as every container, from the one list.
    supports: CONTAINER_SUPPORTS,
    // What it is as HTML follows the tag it renders.
    contentModel: containerContentModel,
    // The children are drawn once per entry, so a query returning nothing draws
    // them ZERO times. A reader of the stored document sees the template either
    // way and cannot tell which happened without running the query, so it is told
    // here instead — otherwise an empty loop's heading speaks for the page.
    //
    // The empty state is the other half: drawn only when no entry is.
    conditionalSlots: ["children", "empty"],
    render: renderCollectionLoop,
  });
