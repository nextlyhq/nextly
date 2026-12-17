/**
 * What an unbind keeps in a prop's place, decided on the server, for the
 * inspector and the page actions API alike: one decision, so an author and
 * an API client are kept to the same value and told the same reason.
 *
 * The value kept is what a visitor sees now, read as the published page reads
 * it: published entries and the fields the public may read, through the
 * page's own binding pipeline. A value a visitor can't see is never copied
 * in: the binding's fallback is kept, or the prop's own value, and the answer
 * says why. An image a visitor saw by its address goes to the block's
 * declared address prop, since the media prop holds a library id only; a
 * block declaring none refuses the unbind rather than drop what visitors see.
 *
 * @module unbind-kept
 */
import {
  addressPropOf,
  bindingRefsFor,
  checkBinding,
  COLLECTION_LIST_TYPE,
  DEFAULT_BINDING_SOURCE,
  DOCUMENT_FORMAT_VERSION,
  ENTRY_LINK_PROPS,
  findNode,
  imageValueOf,
  isPlainRecord,
  LIST_ENTRY_SLOT,
  readListQuery,
  resolveNodeBindings,
  runDrawsImageField,
  sameJsonValue,
  visitorUnreadableBindings,
  walkNodes,
  type BindingRun,
  type BindingSchemaRef,
  type BindingScope,
  type BlockDocument,
  type BlockNode,
  type BlockRegistryReader,
  type BoundValue,
  type NamedQuerySource,
  type PropSchema,
} from "@nextlyhq/blocks-engine";
import type { KeptProps, UnbindKeep } from "@nextlyhq/builder/ops";
import { getCachedNextly } from "@nextlyhq/plugin-sdk";

import type { UnbindAnswer } from "./composition-actions-contract";
import { publicSourceReader } from "./entry-reads";
import { currentBindingProblems } from "./fields/binding-judgement";

/** What a visitor sees of one bound prop, as the published page fills it. */
export interface VisitorView {
  /** The block's props as the visitor's pass fills them. */
  readonly filled: Readonly<Record<string, unknown>>;
  /** How the prop was filled; absent when the pass left it as stored. */
  readonly bound: BoundValue | undefined;
  /** Set when the binding reads a field the public may not read. */
  readonly unreadable?: { readonly fallback?: { readonly value: unknown } };
  /**
   * `false` when the bound image is a library id a visitor's read of the
   * media library finds no image for: the renderer then draws the binding's
   * fallback, or nothing.
   */
  readonly drawn?: false;
}

/** The unbind's plan: the props kept, and the answer, or why it is refused. */
export type UnbindPlan =
  | { readonly kept: KeptProps; readonly answer: UnbindAnswer }
  | { readonly refusal: string };

/** The block's props as its definition declares them, for the address pairing. */
type DeclaredProps = Readonly<Partial<Record<string, PropSchema>>> | undefined;

/**
 * The plan when visitors can't read the bound field: its fallback kept where
 * the prop keeps such a value, or the block's own value where it has none.
 * Apart from {@link unbindPlan} so each of the two readings stays one
 * decision.
 */
function unreadablePlan(
  prop: string,
  path: string,
  fallback: { readonly value: unknown } | undefined,
  declared: DeclaredProps
): UnbindPlan {
  const unread = `Visitors can't read “${path}”, so its value wasn't copied in.`;
  if (fallback === undefined) {
    // A private image shows the block's own image, as any image bound to
    // nothing does.
    if (isMediaProp(declared, prop)) return ownImagePlan(prop, declared);
    return {
      kept: { set: {} },
      answer: {
        kept: "own",
        reason: `${unread} The block keeps its own value.`,
      },
    };
  }
  // An image's fallback is a media id or an address. A media id stays in
  // the media prop, the typed address the bound image never drew emptied;
  // an address, which the media prop can't hold, goes where the image's
  // own address is kept, as any address does.
  if (isMediaProp(declared, prop)) {
    const image = imageValueOf(fallback.value);
    if (image?.holds === "media") {
      return {
        kept: {
          set: { [prop]: image.value },
          ...typedAddressEmptied(prop, declared),
        },
        answer: {
          kept: "fallback",
          value: image.value,
          reason: `${unread} The fallback is kept.`,
        },
      };
    }
    return addressPlan(
      prop,
      fallback.value,
      "fallback",
      declared,
      `${unread} The fallback is kept in the image's address.`
    );
  }
  return {
    kept: { set: { [prop]: fallback.value } },
    answer: {
      kept: "fallback",
      value: fallback.value,
      reason: `${unread} The fallback is kept.`,
    },
  };
}

/**
 * The plan for unbinding `prop`, from what a visitor sees of it. Pure: the
 * reading is {@link visitorViewOf}'s.
 */
export function unbindPlan(
  prop: string,
  path: string,
  view: VisitorView,
  declared: DeclaredProps
): UnbindPlan {
  if (view.unreadable !== undefined) {
    return asUnreadable(
      unreadablePlan(prop, path, view.unreadable.fallback, declared)
    );
  }
  const bound = view.bound;

  const value = view.filled[prop];
  if (bound === undefined) {
    return {
      kept: { set: {} },
      answer: {
        kept: "own",
        reason:
          "The connection fills nothing for visitors now, so the block keeps its own value.",
      },
    };
  }
  if (bound.kind === "image") {
    return view.drawn === false
      ? undrawnImagePlan(prop, bound, declared)
      : imagePlan(prop, value, bound, declared);
  }
  const kept = bound.kind === "fallback" ? "fallback" : "visitor";
  return {
    kept: { set: { [prop]: value } },
    answer: {
      kept,
      value,
      reason:
        kept === "fallback"
          ? "Visitors see the fallback here, so it's kept."
          : "The prop keeps what visitors saw.",
    },
  };
}

/** The plan's answer marked as kept in place of a field visitors can't read. */
function asUnreadable(plan: UnbindPlan): UnbindPlan {
  return "refusal" in plan
    ? plan
    : { ...plan, answer: { ...plan.answer, unreadable: true } };
}

/**
 * An image's plan: a library id stays; an address goes to the address prop.
 *
 * A bound image draws only what its binding filled and the binding's
 * fallback, never the block's typed address; unbound, the block falls to that
 * address when its library image is missing. So the address prop is emptied
 * wherever the plan does not write the address into it, and the block shows
 * after the unbind what visitors saw before it.
 */
function imagePlan(
  prop: string,
  value: unknown,
  bound: Extract<BoundValue, { kind: "image" }>,
  declared: DeclaredProps
): UnbindPlan {
  const kept = bound.from === "fallback" ? "fallback" : "visitor";
  if (bound.from === "own") return ownImagePlan(prop, declared);
  if (bound.holds === "media") {
    return {
      kept: { set: { [prop]: value }, ...typedAddressEmptied(prop, declared) },
      answer: { kept, value, reason: "The image keeps what visitors saw." },
    };
  }
  return addressPlan(
    prop,
    value,
    kept,
    declared,
    "Visitors saw an image address, not a library image, so it's kept in the image's address."
  );
}

/**
 * A bound library image visitors are drawn none of: they see the binding's
 * fallback, an address, or no image, and the block keeps the same.
 */
function undrawnImagePlan(
  prop: string,
  bound: Extract<BoundValue, { kind: "image" }>,
  declared: DeclaredProps
): UnbindPlan {
  const fallback = bound.fallback;
  if (fallback !== undefined) {
    return fallback.holds === "address"
      ? addressPlan(
          prop,
          fallback.value,
          "fallback",
          declared,
          "The connected image can't be found, so visitors see the fallback; it's kept in the image's address."
        )
      : {
          kept: {
            set: { [prop]: fallback.value },
            ...typedAddressEmptied(prop, declared),
          },
          answer: {
            kept: "fallback",
            value: fallback.value,
            reason:
              "The connected image can't be found, so visitors see the fallback; it's kept.",
          },
        };
  }
  const address = addressPropOf(declared, prop);
  return {
    kept: {
      set: {},
      empty: [prop, ...(address === undefined ? [] : [address])],
    },
    answer: {
      kept: "visitor",
      reason:
        "The connected image can't be found, so visitors see no image here; the image is left empty.",
    },
  };
}

/** The block's own image kept, the typed address a bound image never drew emptied. */
function ownImagePlan(prop: string, declared: DeclaredProps): UnbindPlan {
  return {
    kept: { set: {}, ...typedAddressEmptied(prop, declared) },
    answer: {
      kept: "own",
      reason: "Visitors see the block's own image here, so the block keeps it.",
    },
  };
}

/** The address prop emptied, where the block declares one for `prop`. */
function typedAddressEmptied(
  prop: string,
  declared: DeclaredProps
): { readonly empty?: readonly string[] } {
  const into = addressPropOf(declared, prop);
  return into === undefined ? {} : { empty: [into] };
}

/** Whether the block declares `prop` as an image from the media library. */
function isMediaProp(declared: DeclaredProps, prop: string): boolean {
  const type = declared?.[prop]?.type;
  return type === "media" || type === "upload";
}

/**
 * An image address kept in the block's declared address prop, the media prop
 * emptied: it holds a library id only. Refused where the block declares none.
 */
function addressPlan(
  prop: string,
  value: unknown,
  kept: "visitor" | "fallback" | "value",
  declared: DeclaredProps,
  reason: string
): UnbindPlan {
  const into = addressPropOf(declared, prop);
  if (into === undefined) {
    return {
      refusal: `Visitors see this image by its address, which “${prop}” can't hold, and the block has no address prop to keep it in.`,
    };
  }
  return {
    kept: { set: { [into]: value }, empty: [prop] },
    answer: { kept, value, into, reason },
  };
}

/** Where an unbind reads what a visitor sees. */
export interface UnbindSource {
  /**
   * The document the page stores the block in, its id and its language. A
   * Single's page names the Single as `collection`, its slug as `id` too.
   */
  readonly collection: string;
  readonly id: string;
  /** Set where the page is a Single's document, whose entry is the Single. */
  readonly kind?: "single";
  readonly locale?: string;
  /** The collection a template draws its entries from, for a template. */
  readonly templateTarget?: string;
  /** The site's block registry, whose blocks the page is drawn with. */
  readonly blocks: BlockRegistryReader;
  /**
   * The site's named queries, whose declared rows a list's item bindings
   * read; absent, a field gone from one can't be told.
   */
  readonly namedQueries?: NamedQuerySource;
}

/** Why the visitor's value can't be read here, and what to give instead. */
export interface UnbindNeeds {
  readonly needs: string;
}

/** The keep a visitor's value is read for: all but a value given. */
type ReadKeep = Exclude<UnbindKeep, { value: unknown }>;

/**
 * The list a node is drawn in, as its entries slot holds it; none for a
 * page's own. The nearest one: a list inside another list's entries draws
 * the node with its own items, and the walk reaches an outer list before the
 * lists inside it, so the last list holding the node is the nearest.
 */
export function listOf(
  document: BlockDocument,
  nodeId: string
): BlockNode | undefined {
  let found: BlockNode | undefined;
  walkNodes(document.nodes, node => {
    if (node.type !== COLLECTION_LIST_TYPE) return;
    const entries = node.slots?.[LIST_ENTRY_SLOT] ?? [];
    let inside = false;
    walkNodes(entries, child => {
      if (child.id === nodeId) inside = true;
    });
    if (inside) found = node;
  });
  return found;
}

/**
 * The list an item binding reads the entry of: the one it names (`list`),
 * where that list holds the node in its entries, or else the nearest.
 * `undefined` where the named list does not hold the node.
 */
function readListOf(
  document: BlockDocument,
  nodeId: string,
  named: string | undefined
): BlockNode | undefined {
  if (named === undefined) return listOf(document, nodeId);
  const list = findNode(document.nodes, named);
  if (list?.type !== COLLECTION_LIST_TYPE) return undefined;
  let inside = false;
  walkNodes(list.slots?.[LIST_ENTRY_SLOT] ?? [], child => {
    if (child.id === nodeId) inside = true;
  });
  return inside ? list : undefined;
}

/** A list's entry an unbind reads: its collection and id, and the list named. */
export interface ItemRead {
  readonly collection: string;
  readonly id: string;
  /** The enclosing list the binding names (`list`), when it names one. */
  readonly list?: string;
}

/** The entry a page's bindings read: a collection's entry, or a Single. */
interface EntryRead {
  readonly collection: string;
  readonly id?: string;
  /** Set where it is a Single, named as `collection`. */
  readonly single?: true;
}

/** Where the node's bindings read: its entry, and its list item when it has one. */
function readsOf(
  source: UnbindSource,
  document: BlockDocument,
  node: BlockNode,
  prop: string,
  keep: ReadKeep
):
  | {
      readonly entry: EntryRead;
      readonly item?: ItemRead;
    }
  | UnbindNeeds {
  const binding = node.bindings?.[prop];
  const kind = binding?.source ?? DEFAULT_BINDING_SOURCE;
  const entry = entryOf(source, keep, kind);
  if ("needs" in entry) return entry;
  if (kind !== "item") return { entry };
  const named =
    binding !== undefined && "list" in binding ? binding.list : undefined;
  const item = itemOf(document, node.id, keep, named);
  return "needs" in item ? item : { entry, item };
}

/** Whether `prop`'s binding reads a field the public may not, and its fallback. */
function unreadableOf(
  alone: BlockDocument,
  run: BindingRun,
  nodeId: string,
  prop: string
): VisitorView["unreadable"] {
  // Judged against the public's shapes, as the inspector marks it; nothing
  // judged where the shapes are not known.
  if (run.schema === undefined) return undefined;
  const marked = visitorUnreadableBindings(alone, {
    schema: run.schema,
    ...(run.entryRef === undefined ? {} : { entryRef: run.entryRef }),
    props: run.props,
  })
    .get(nodeId)
    ?.find(binding => binding.prop === prop);
  if (marked === undefined) return undefined;
  return marked.fallback === undefined ? {} : { fallback: marked.fallback };
}

/**
 * Whether a visitor is drawn the bound image: a library id the default
 * renderer's read of the media library finds, as it resolves one. Anything
 * else the binding filled is drawn, as far as this route can tell.
 */
async function drawnFor(
  bound: BoundValue | undefined,
  value: unknown
): Promise<boolean> {
  if (bound?.kind !== "image" || bound.from !== "value") return true;
  if (bound.holds !== "media") return true;
  if (typeof value !== "string" && typeof value !== "number") return false;
  const nextly = await getCachedNextly();
  // Read as the server, as the renderer reads the images a page draws,
  // whatever the Public role holds: otherwise a site that took `read-media`
  // off it would have a drawn image read here as missing.
  const record: unknown = await nextly.media
    .findByID({ id: String(value), disableErrors: true, overrideAccess: true })
    .catch(() => null);
  if (!isPlainRecord(record)) return false;
  // Drawn only where the renderer's own address filter lets its url be
  // requested; no host image rules, which are a page route's own.
  const { fetchableUrl } = await import("@nextlyhq/blocks-react");
  return fetchableUrl(record.url, undefined) !== undefined;
}

/**
 * Whether the field `prop` is connected to is gone from its source, by the
 * judgement the report of missing fields lists it by: the declared fields,
 * the ones visitors may not read included. `false` where they can't be read.
 */
async function fieldIsGone(
  source: UnbindSource,
  document: BlockDocument,
  nodeId: string,
  prop: string
): Promise<boolean> {
  const { declaredFieldShapes } = await import("nextly/runtime");
  const { found } = await currentBindingProblems(
    document,
    source.kind === "single"
      ? { single: source.collection }
      : { collection: source.templateTarget ?? source.collection },
    {
      shapesOf: declaredFieldShapes,
      blocks: source.blocks,
      ...(source.namedQueries === undefined
        ? {}
        : { namedQueries: source.namedQueries }),
    }
  );
  return found.some(
    problem =>
      problem.nodeId === nodeId &&
      problem.code === "binding-field-missing" &&
      problem.path.endsWith(`/bindings/${prop}`)
  );
}

/**
 * What every entry, or every item of the list, shows of a prop whose field is
 * gone: none has a value for it, so each shows its fallback, or the block's
 * own value. Filled by the visitor's own pass, over an item with no values.
 */
async function goneFieldView(
  source: UnbindSource,
  node: BlockNode,
  prop: string
): Promise<VisitorView> {
  const visitor = await visitorRun(source, node, {
    entry: {
      collection: source.templateTarget ?? source.collection,
      ...(source.kind === "single" ? { single: true as const } : {}),
    },
  });
  if (visitor === undefined) return { filled: node.props, bound: undefined };
  const binding = node.bindings?.[prop];
  const list =
    binding !== undefined && "list" in binding ? binding.list : undefined;
  const scope: BindingScope =
    binding?.source !== "item"
      ? { phase: "page" }
      : list === undefined
        ? { phase: "item", item: {} }
        : { phase: "item", lists: new Map([[list, { item: {} }]]) };
  const result = resolveNodeBindings(node, visitor.run, scope);
  return { filled: result.props, bound: result.bound?.[prop] };
}

/** Where a node's bindings read, as {@link readsOf} names it. */
type NodeReads = Exclude<ReturnType<typeof readsOf>, UnbindNeeds>;

/**
 * The visitor's binding pass over the node alone, read through the published
 * page's own pipeline with the public reader; `undefined` where the node's
 * bindings read nothing.
 */
async function visitorRun(
  source: UnbindSource,
  node: BlockNode,
  reads: NodeReads
): Promise<
  | {
      readonly run: BindingRun;
      readonly reader: Awaited<ReturnType<typeof publicSourceReader>>;
      readonly alone: BlockDocument;
    }
  | undefined
> {
  const [next, react, reader] = await Promise.all([
    import("@nextlyhq/blocks-react/next"),
    import("@nextlyhq/blocks-react"),
    publicSourceReader(source.locale),
  ]);
  const alone: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  };
  const bindings = await next.readBindingSources({
    documents: [alone],
    entrySource: reads.entry.single === true ? "single" : "collection",
    slug: reads.entry.collection,
    ...(reads.entry.id === undefined ? {} : { entryId: reads.entry.id }),
    page: source.collection,
    ...(source.locale === undefined ? {} : { locale: source.locale }),
    ...(reads.item === undefined ? {} : { lists: [reads.item.collection] }),
    reader,
    budget: react.createQueryBudget(),
  });
  if (bindings === undefined) return undefined;
  return {
    run: react.pageBindingRun(bindings, source.locale, source.blocks),
    reader,
    alone,
  };
}

/**
 * What a visitor sees of `prop` on block `nodeId`, read as the published page
 * reads it: through its own binding pipeline, with the public reader. `keep`
 * names the entry, or the list item, a value varies by; a page's own entry is
 * the page itself, and a template's has to be named, unless the field is gone
 * from its source: then every entry and item shows the same.
 */
async function visitorViewOf(
  source: UnbindSource,
  document: BlockDocument,
  nodeId: string,
  prop: string,
  keep: ReadKeep
): Promise<VisitorView | UnbindNeeds> {
  const node = findNode(document.nodes, nodeId);
  if (node === undefined) return { needs: `There is no block “${nodeId}”.` };
  const reads = readsOf(source, document, node, prop, keep);
  if ("needs" in reads) {
    return keep === "visitor" &&
      (await fieldIsGone(source, document, nodeId, prop))
      ? goneFieldView(source, node, prop)
      : reads;
  }
  const visitor = await visitorRun(source, node, reads);
  // Nothing to read for a visitor: the binding fills nothing on the page.
  if (visitor === undefined) return { filled: node.props, bound: undefined };
  const { run, reader, alone } = visitor;
  const scope = await scopeOf(reader, reads.item);
  if ("needs" in scope) return scope;
  const unreachable = outOfReachOf(node, prop, run, scope);
  if (unreachable !== undefined) return unreachable;
  const result = resolveNodeBindings(node, run, scope);
  const unreadable = unreadableOf(alone, run, nodeId, prop);
  const bound = result.bound?.[prop];
  const drawn = await drawnFor(bound, result.props[prop]);
  return {
    filled: result.props,
    bound,
    ...(unreadable === undefined ? {} : { unreadable }),
    ...(drawn ? {} : { drawn: false as const }),
  };
}

/**
 * Why what a visitor sees of `prop` can't be told here, where it depends on
 * what this route can't reach; `undefined` when it can be. The value to keep
 * then has to be given. Three cases:
 *
 * - An image bound to an upload field of a collection other than the media
 *   library: the site's pages may be set to draw images from it
 *   (`mediaCollection`), a setting in their own code.
 * - A date and time shown as text: the pages may be set to show it in a time
 *   zone of their own (`timeZone`), likewise out of reach, and a day or an
 *   hour apart is a different text.
 * - A list item's binding that follows a relation: the list reads where it
 *   leads ahead for each item, which a read of the one item does not.
 */
export function outOfReachOf(
  node: BlockNode,
  prop: string,
  run: BindingRun,
  scope: BindingScope
): UnbindNeeds | undefined {
  const props = run.props.get(node.type)?.props;
  const refs = bindingRefsFor(run, scope);
  const check = checkBinding({
    nodeId: node.id,
    prop,
    binding: node.bindings?.[prop],
    ...(props === undefined ? {} : { props }),
    ...(run.schema === undefined ? {} : { schema: run.schema }),
    refs,
  });
  if (check.outcome !== "resolve") return undefined;
  const binding = check.binding;
  const field = binding.field;
  if (
    binding.kind === "image" &&
    field?.relationTo !== undefined &&
    !runDrawsImageField(run, field)
  ) {
    return {
      needs: `This image is read from “${[field.relationTo].flat().join(", ")}”, which the site's pages may be set to draw images from: give the value to keep.`,
    };
  }
  if (
    field?.type === "date" &&
    field.dateOnly !== true &&
    field.monthOnly !== true &&
    binding.kind !== "date"
  ) {
    return {
      needs:
        "This date and time is shown in the time zone the site's pages are set to, which can't be read here: give the value to keep.",
    };
  }
  // The named list's schema for a binding naming the list it reads, as the
  // check itself judged it by.
  const itemRef =
    binding.list === undefined ? refs.item : refs.lists?.get(binding.list);
  if (binding.source === "item" && followsRelation(binding, run, itemRef)) {
    return {
      needs:
        "This connection reads through a relation of the list's items, which the list reads ahead: give the value to keep.",
    };
  }
  return undefined;
}

/** Whether a binding's path leaves its source through a relation. */
function followsRelation(
  binding: { readonly segments: readonly string[] },
  run: BindingRun,
  ref: BindingSchemaRef | undefined
): boolean {
  if (binding.segments.length < 2 || ref === undefined) return false;
  const first = run.schema
    ?.fieldsOf(ref)
    ?.find(shape => shape.name === binding.segments[0]);
  // A source whose fields aren't known can't say: as a relation, so the value
  // is asked for rather than guessed.
  if (first === undefined) return true;
  return first.type === "relationship" || first.type === "upload";
}

/** The pass the node is filled in: the page's, or its list item's, read as a visitor. */
export async function scopeOf(
  reader: Parameters<typeof publicItem>[0],
  item: ItemRead | undefined
): Promise<BindingScope | UnbindNeeds> {
  if (item === undefined) return { phase: "page" };
  const row = await publicItem(reader, item);
  if ("needs" in row) return row;
  const itemRef = { collection: item.collection };
  // A binding naming the list it reads reads that list's entry, so the item
  // read is given as that list's, the one entry this unbind reads.
  return item.list === undefined
    ? { phase: "item", item: row.item, itemRef }
    : {
        phase: "item",
        lists: new Map([[item.list, { item: row.item, itemRef }]]),
      };
}

/** The entry a page's bindings read: the page's own, a named one, or none needed. */
function entryOf(
  source: UnbindSource,
  keep: ReadKeep,
  kind: string
): EntryRead | UnbindNeeds {
  const named =
    typeof keep === "object" && "entry" in keep ? keep.entry : undefined;
  // A Single's page reads the Single itself, whichever entry is named.
  if (source.kind === "single") {
    return { collection: source.collection, single: true };
  }
  if (source.templateTarget !== undefined) {
    // A template's entries differ: whose value to keep has to be named.
    if (named === undefined && kind === "entry") {
      return {
        needs:
          "A template's entries each show their own value: name the entry whose value to keep, or give the value.",
      };
    }
    return {
      collection: source.templateTarget,
      ...(named === undefined ? {} : { id: named }),
    };
  }
  return { collection: source.collection, id: named ?? source.id };
}

/**
 * The list item a list child's value is read from: named, of a collection
 * list, the one the binding names (`list`) or else the nearest.
 */
export function itemOf(
  document: BlockDocument,
  nodeId: string,
  keep: ReadKeep,
  namedList: string | undefined
): ItemRead | UnbindNeeds {
  const named =
    typeof keep === "object" && "item" in keep ? keep.item : undefined;
  if (named === undefined) {
    return {
      needs:
        "Each item of the list shows its own value: name the item whose value to keep, or give the value.",
    };
  }
  const list = readListOf(document, nodeId, namedList);
  if (list === undefined && namedList !== undefined) {
    return {
      needs:
        "This connection reads the entries of a list this block isn't inside: give the value to keep.",
    };
  }
  const collection =
    list === undefined ? undefined : readListQuery(list.props).query.collection;
  if (collection === undefined) {
    return {
      needs: "This list's items can't be read by id: give the value to keep.",
    };
  }
  return {
    collection,
    id: named,
    ...(namedList === undefined ? {} : { list: namedList }),
  };
}

/** One published item, with the fields the public may read. */
async function publicItem(
  reader: {
    find(query: {
      collection: string;
      filters: readonly { field: string; op: "equals"; value: string }[];
      limit: number;
    }): Promise<{ items: readonly unknown[] }>;
  },
  item: { readonly collection: string; readonly id: string }
): Promise<{ readonly item: Readonly<Record<string, unknown>> } | UnbindNeeds> {
  const found = await reader.find({
    collection: item.collection,
    filters: [{ field: "id", op: "equals", value: item.id }],
    limit: 1,
  });
  const row = found.items[0];
  return isPlainRecord(row)
    ? { item: row }
    : {
        needs: `No published item “${item.id}” is there for a visitor to see: give the value to keep.`,
      };
}

/**
 * The unbind's answer, when the document as written holds it: the binding
 * gone and the value it names kept where it says. A collection hook may store
 * something other than the plan, and then no answer is given rather than one
 * telling of a write that did not happen.
 */
export function unboundAsWritten(
  answer: UnbindAnswer,
  document: BlockDocument | undefined,
  nodeId: string,
  prop: string
): { readonly unbound?: UnbindAnswer } {
  const node =
    document === undefined ? undefined : findNode(document.nodes, nodeId);
  if (node === undefined || node.bindings?.[prop] !== undefined) return {};
  // The block's own value: nothing was written in the binding's place.
  if (answer.kept === "own") return { unbound: answer };
  const at = answer.into ?? prop;
  return sameJsonValue(node.props[at], answer.value) ? { unbound: answer } : {};
}

/**
 * The plan for unbinding `prop` of block `nodeId` in `document`: the one
 * decision the page actions API and the editor's inspector both take, so an
 * author and an API client are kept to the same value and told the same
 * reason. A given value is kept as given; otherwise what a visitor sees is
 * read, by `keep`'s entry or item where one is named.
 */
export async function planUnbind(
  source: UnbindSource,
  document: BlockDocument,
  nodeId: string,
  prop: string,
  keep: UnbindKeep,
  reads: UnbindReads = {}
): Promise<UnbindPlan> {
  const node = findNode(document.nodes, nodeId);
  if (node === undefined) {
    return { refusal: `There is no block "${nodeId}" on this page.` };
  }
  const binding = node.bindings?.[prop];
  if (binding === undefined) {
    return {
      refusal: `"${prop}" of block "${nodeId}" is not connected to a field.`,
    };
  }
  const declared = source.blocks.get(node.type)?.props;
  if (typeof keep === "object" && "value" in keep) {
    return pairedBindingRefusal(
      node,
      prop,
      givenPlan(prop, keep.value, declared)
    );
  }
  const view = await visitorViewOf(source, document, nodeId, prop, keep);
  if ("needs" in view) return { refusal: view.needs };
  const plan = pairedBindingRefusal(
    node,
    prop,
    unbindPlan(prop, binding.$bind ?? prop, view, declared)
  );
  if ("refusal" in plan) return plan;
  const answer = await entryLinkAnswer(node, prop, plan.answer, source, reads);
  return {
    ...plan,
    answer: { ...answer, reason: `${answer.reason} ${DEFAULT_RENDERER_NOTE}` },
  };
}

/** What an unbind reads beyond the visitor's view, where its caller can. */
export interface UnbindReads {
  /**
   * An entry's title as a visitor reads it, or `undefined` for none: named
   * where a link keeps going to that entry. Absent, no title is named.
   */
  readonly entryTitle?: (
    entry: { readonly collection: string; readonly id: string },
    locale: string | undefined
  ) => Promise<string | undefined>;
}

/**
 * The entry a link keeps going to after its entry id is unbound: the id
 * visitors saw, kept beside the link's stored collection. `undefined` for an
 * unbind of any other prop, or one that keeps no such id.
 */
function keptEntryOf(
  node: BlockNode,
  prop: string,
  answer: UnbindAnswer
): { readonly collection: string; readonly id: string } | undefined {
  if (prop !== ENTRY_LINK_PROPS.id || answer.kept !== "visitor") {
    return undefined;
  }
  const collection = node.props[ENTRY_LINK_PROPS.collection];
  const id = answer.value;
  if (typeof collection !== "string" || collection === "") return undefined;
  return typeof id === "string" || typeof id === "number"
    ? { collection, id: String(id) }
    : undefined;
}

/**
 * The answer for a link's entry id bound to a related entry, where visitors
 * saw that entry: the id kept beside the link's stored collection, so the
 * link keeps going to the entry's page, by reference, which a change of its
 * address does not break. Said so, with the entry's title where a visitor
 * may read it. Any other answer is returned as it is.
 */
async function entryLinkAnswer(
  node: BlockNode,
  prop: string,
  answer: UnbindAnswer,
  source: UnbindSource,
  reads: UnbindReads
): Promise<UnbindAnswer> {
  const entry = keptEntryOf(node, prop, answer);
  if (entry === undefined) return answer;
  const title = await reads.entryTitle?.(entry, source.locale);
  return {
    ...answer,
    entry: title === undefined ? {} : { title },
    reason: `The link keeps going to ${title === undefined ? "the page visitors saw" : `${title}'s page`}, by the entry's reference.`,
  };
}

/**
 * A given value's plan. An image address given for a media prop goes where
 * the block keeps its image's address, as any address does: the media prop
 * holds a library id only. A library id empties the typed address, which
 * the bound image never drew.
 */
export function givenPlan(
  prop: string,
  value: unknown,
  declared: DeclaredProps
): UnbindPlan {
  const reason = "The value given is kept.";
  if (isMediaProp(declared, prop) && imageValueOf(value)?.holds === "address") {
    return addressPlan(prop, value, "value", declared, reason);
  }
  return {
    kept: {
      set: { [prop]: value },
      ...(isMediaProp(declared, prop)
        ? typedAddressEmptied(prop, declared)
        : {}),
    },
    answer: { kept: "value", value, reason },
  };
}

/**
 * The plan, refused where it writes or empties another prop that is bound
 * too, such as an image's address prop: that prop's binding would fill it
 * again on the next render, and visitors would not see what was kept.
 */
export function pairedBindingRefusal(
  node: BlockNode,
  prop: string,
  plan: UnbindPlan
): UnbindPlan {
  if ("refusal" in plan) return plan;
  const touched = [...Object.keys(plan.kept.set), ...(plan.kept.empty ?? [])];
  const bound = touched.find(
    name => name !== prop && node.bindings?.[name] !== undefined
  );
  return bound === undefined
    ? plan
    : {
        refusal: `“${bound}” is connected as well, and its connection would fill it again: disconnect it first.`,
      };
}

/**
 * What a visitor's value was read as, said with every answer read so: the
 * site's default page renderer. A page route giving `createBlocksPage` its
 * own options (another Nextly instance, a query allowance, a media
 * collection, a time zone, image address rules) may show another value, and
 * none of them reach this route; there the value to keep is given.
 */
const DEFAULT_RENDERER_NOTE =
  "Read as the site's default page renderer shows it; a page with its own renderer options can give the value to keep.";
