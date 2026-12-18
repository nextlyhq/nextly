/**
 * Nodes a site adds to each page's graph from its own code, such as a
 * product and its offer read from a catalogue Nextly does not hold.
 *
 * The site gives one function (`structuredData.nodes`). It is asked for
 * each page the plugin writes a graph for, with the page and the `@id`s of
 * the plugin's own nodes, and answers the nodes to add, which name the
 * plugin's by `@id`: one graph, one script element, as WordPress SEO
 * plugins do with their schema graph filters.
 *
 * What it answers is checked before it reaches the page: a node that is not
 * plain JSON (a date object, a class, a number that is not finite, a cycle,
 * nesting past 32 levels) is left out, and so is a node that describes an
 * `@id` the plugin's own graph or an earlier added node already describes,
 * since the plugin's nodes are the ones every page agrees on. Each one left out is logged. A function that throws
 * is logged too, and the page is served with the plugin's graph alone. The
 * nodes are written into the page by the same code as the plugin's, which
 * escapes every character that could end the script element.
 *
 * @module structured-data/site-nodes
 */
import {
  failRenderWhenUnavailable,
  NextlyError,
  type PageMetadataSource,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import type { StructuredDataNode } from "./graph";
import type { StructuredDataOptions } from "./rules";

/** A JSON value, as a node holds it. */
type Json = StructuredDataNode[string];

/** The `@id`s of the plugin's own nodes on a page, where the page has them. */
export interface StructuredDataPageIds {
  /** The page itself (`<address>#webpage`). */
  page?: string;
  /** The website (`<home>#website`). */
  website?: string;
  /**
   * Whoever runs the site, which the website names as its publisher: the
   * organisation (`<home>#organization`), or on a person's site the person.
   */
  owner?: string;
  /** What the page is mainly about, where the plugin describes it. */
  mainEntity?: string;
}

/** The page a site's own nodes are asked for. */
export interface StructuredDataPage {
  /** The address the route served the page at, from `/`, where it knows it. */
  path?: string;
  /** The page's absolute address, where it has a canonical. */
  url?: string;
  /** The language the route read the page in, where it names one. */
  locale?: string;
  /** The entry or Single the route resolved the page to. */
  source: PageMetadataSource;
  /** The `@id`s of the plugin's own nodes, to link the site's nodes to. */
  ids: StructuredDataPageIds;
  /** The plugin's own nodes for the page, to read, not to change. */
  graph: readonly StructuredDataNode[];
}

/** One node as a site writes it: a key with an `undefined` value is left out. */
export type SiteStructuredDataNode = Readonly<Record<string, unknown>>;

/**
 * The nodes a site adds to a page's graph: none (`[]` or `undefined`) for
 * a page it adds nothing to.
 */
export type SiteStructuredDataNodes = (
  page: StructuredDataPage
) =>
  | readonly SiteStructuredDataNode[]
  | undefined
  | Promise<readonly SiteStructuredDataNode[] | undefined>;

/** The structured data options, with the site's own nodes. */
export interface SeoStructuredDataOptions extends StructuredDataOptions {
  /**
   * @experimental The nodes the site adds to each page's graph, such as a
   * product read from a catalogue Nextly does not hold, linked to the
   * plugin's nodes by the `@id`s it is given:
   *
   * ```ts
   * structuredData: {
   *   nodes: async ({ path, ids }) => {
   *     const product = path?.startsWith("/shop/") ? await productAt(path) : undefined;
   *     if (product === undefined || ids.page === undefined) return [];
   *     return [
   *       {
   *         "@type": "Product",
   *         "@id": ids.page.replace(/#webpage$/, "#product"),
   *         mainEntityOfPage: { "@id": ids.page },
   *         name: product.name,
   *         brand: ids.owner === undefined ? undefined : { "@id": ids.owner },
   *       },
   *     ];
   *   },
   * }
   * ```
   *
   * Asked each time the plugin works out a page's answer, for every page it
   * writes a graph for. The answer, these nodes included, is kept until the
   * page or the SEO settings change, or the route's revalidation time
   * passes. A node that is not plain JSON, or that describes an `@id` the
   * graph already describes, is left out and logged; a function that throws
   * is logged, and that answer keeps the plugin's graph alone.
   */
  nodes?: SiteStructuredDataNodes;
}

/**
 * `structuredData.nodes` as given, checked when the plugin is created so a
 * value that is not a function fails at start rather than on every page.
 *
 * @throws NextlyError when it is given and is not a function.
 */
export function checkedSiteNodes(
  value: unknown
): SiteStructuredDataNodes | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return value as SiteStructuredDataNodes;
  throw NextlyError.invalidInput({
    message:
      "seoPlugin: structuredData.nodes must be a function that answers a page's own nodes.",
  });
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

/**
 * How deep a site's node may nest lists and objects. Far past any real
 * description, and far below what would exhaust the stack of the code that
 * checks and writes the page's answer after this, which would otherwise
 * fail the page's whole head rather than the one node.
 */
const MAX_DEPTH = 32;

/** Why a node is not plain JSON, and where in it. */
class NotJson extends Error {
  constructor(
    readonly at: string,
    readonly reason = "holds a value JSON cannot state"
  ) {
    super(`${reason} (${at})`);
  }
}

/** Where a value sits in the node being read, and what holds it. */
interface Place {
  at: string;
  depth: number;
  holding: Set<object>;
}

/**
 * `value` as plain JSON: keys holding `undefined` left out of an object, as
 * `JSON.stringify` leaves them out, and anything else that JSON cannot hold
 * the same way back refused.
 */
function plainJson(value: unknown, place: Place): Json {
  return typeof value === "object" && value !== null
    ? plainContainer(value, place)
    : plainScalar(value, place.at);
}

/** The place of a value held at `key` (a list's index, or an object's key). */
function inside(place: Place, key: string | number): Place {
  return {
    ...place,
    at: typeof key === "number" ? `${place.at}[${key}]` : `${place.at}.${key}`,
    depth: place.depth + 1,
  };
}

/** A string, a finite number, a boolean or null; anything else refused. */
function plainScalar(value: unknown, at: string): Json {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new NotJson(at);
}

/** A list or a plain object, each value in it plain JSON. */
function plainContainer(value: object, place: Place): Json {
  const { at, holding } = place;
  if (place.depth > MAX_DEPTH) {
    throw new NotJson(at, `nests deeper than ${MAX_DEPTH} levels`);
  }
  // A node that holds itself has no JSON form.
  if (holding.has(value)) throw new NotJson(at);
  holding.add(value);
  try {
    if (Array.isArray(value)) {
      // Every index, a hole included, which JSON would write as null.
      return Array.from(value as unknown[], (each, index) => {
        if (each === undefined) throw new NotJson(`${at}[${index}]`);
        return plainJson(each, inside(place, index));
      });
    }
    if (!isPlainObject(value)) throw new NotJson(at);
    // Built with `fromEntries`, so a key named `__proto__` stays a key.
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, inner]) => inner !== undefined)
        .map(([key, inner]) => [key, plainJson(inner, inside(place, key))])
    );
  } finally {
    holding.delete(value);
  }
}

/** An `@id` as a whole address, as a reader of the page resolves it. */
type ResolveId = (id: string) => string;

/**
 * `@id`s resolved as JSON-LD resolves them in a page: against the page's own
 * address, so `/#organization` and the site's whole `#organization` address
 * name one node. A blank node (`_:b0`) stays as written.
 */
function resolverFor(base: string | undefined): ResolveId {
  return id => {
    if (base === undefined || id.startsWith("_:")) return id;
    try {
      return new URL(id, base).href;
    } catch {
      return id;
    }
  };
}

/**
 * The keys a node's identifier is written under in the page's graph:
 * `@id`, and `id`, which schema.org's context, the one the graph is read
 * in, makes another name for it.
 */
const ID_KEYS = ["@id", "id"] as const;

/**
 * Every `@id` `value` describes rather than only names, resolved: one on an
 * object that says more than its identifier, at any depth. A bare
 * `{ "@id": ... }` is a reference, which any node may make.
 */
function describedIds(
  value: Json,
  resolve: ResolveId,
  into: Set<string> = new Set()
): Set<string> {
  if (Array.isArray(value)) {
    for (const each of value) describedIds(each, resolve, into);
    return into;
  }
  if (typeof value !== "object" || value === null) return into;
  const says = Object.keys(value).some(
    key => !(ID_KEYS as readonly string[]).includes(key)
  );
  for (const key of ID_KEYS) {
    const id = value[key];
    if (says && typeof id === "string") into.add(resolve(id));
  }
  for (const inner of Object.values(value)) {
    describedIds(inner, resolve, into);
  }
  return into;
}

/** The `@id` of the node `value` names by reference, where it names one. */
function idIn(value: Json | undefined): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const id = value["@id"];
  return typeof id === "string" ? id : undefined;
}

/**
 * The page's address and the `@id`s of the plugin's own nodes on it, read
 * from its graph: the page's node (`<address>#webpage`), where it has a
 * canonical, and the website, which names whoever runs the site.
 */
function pageLinksOf(
  graph: readonly StructuredDataNode[]
): Pick<StructuredDataPage, "url" | "ids"> {
  const website = graph.find(each => each["@type"] === "WebSite");
  const page = graph.find(
    each => typeof each["@id"] === "string" && each["@id"].endsWith("#webpage")
  );
  const ids: StructuredDataPageIds = {
    page: idIn(page),
    website: idIn(website),
    owner: idIn(website?.publisher),
    mainEntity: idIn(page?.mainEntity),
  };
  const url = page?.url;
  return {
    ...(typeof url === "string" ? { url } : {}),
    ids: Object.fromEntries(
      Object.entries(ids).filter(([, id]) => id !== undefined)
    ) as StructuredDataPageIds,
  };
}

/**
 * Whether `value` sets a context of its own anywhere in it. A context can
 * rename `@id`, or change the address ids resolve against, so a node
 * could describe the plugin's nodes under a name no check here reads; the
 * graph's own schema.org context is the only one a node is read in.
 */
function holdsContext(value: Json): boolean {
  if (Array.isArray(value)) return value.some(holdsContext);
  if (typeof value !== "object" || value === null) return false;
  return (
    Object.hasOwn(value, "@context") || Object.values(value).some(holdsContext)
  );
}

/** A site's node as it may join the graph, or why it may not. */
type Checked =
  | { node: StructuredDataNode; ids: Set<string> }
  | { refused: string; error?: unknown };

/**
 * The site's node `each` as plain JSON, refused where it is not an object,
 * JSON cannot state it, or it describes a node the graph already holds.
 */
function checkedNode(
  each: unknown,
  at: string,
  taken: { ids: Set<string>; resolve: ResolveId }
): Checked {
  if (!isPlainObject(each)) return { refused: `${at} is not an object` };
  let plain: Json;
  try {
    plain = plainJson(each, { at, depth: 0, holding: new Set() });
  } catch (error) {
    // A getter that throws is the node's own fault too: the page is served
    // with the rest either way.
    return error instanceof NotJson
      ? { refused: `${at} ${error.reason} (${error.at})` }
      : { refused: `${at} could not be read`, error };
  }
  if (holdsContext(plain)) {
    return { refused: `${at} sets an @context of its own` };
  }
  const ids = describedIds(plain, taken.resolve);
  const clash = [...ids].find(id => taken.ids.has(id));
  return clash === undefined
    ? { node: plain as StructuredDataNode, ids }
    : {
        refused: `${at} describes "${clash}", which the page's graph already has`,
      };
}

/**
 * The site's nodes that may join `graph`: each plain JSON that describes no
 * `@id` a node before it describes, in the order given. Each one left out
 * is logged.
 */
function siteNodesFor(
  ctx: Pick<PluginContext, "logger">,
  graph: readonly StructuredDataNode[],
  given: unknown,
  page: { path?: string; base?: string }
): StructuredDataNode[] {
  const { path } = page;
  if (given === undefined) return [];
  if (!Array.isArray(given)) {
    ctx.logger.warn(
      "structuredData.nodes must answer a list of nodes; none were added",
      { path }
    );
    return [];
  }
  // The plugin's own nodes win: an `@id` any of them describes, nested ones
  // such as an article's author included, is taken.
  const resolve = resolverFor(page.base);
  const taken = { ids: describedIds([...graph], resolve), resolve };
  const added: StructuredDataNode[] = [];
  given.forEach((each: unknown, index) => {
    const checked = checkedNode(each, `structuredData.nodes[${index}]`, taken);
    if ("refused" in checked) {
      ctx.logger.warn(`${checked.refused}, so it was left out`, {
        path,
        ...(checked.error === undefined ? {} : { error: checked.error }),
      });
      return;
    }
    for (const id of checked.ids) taken.ids.add(id);
    added.push(checked.node);
  });
  return added;
}

/**
 * Whether `error` is a signal Next.js or React throws through a render to
 * stop or defer it, such as a redirect, a not-found or dynamic data during
 * a prerender: each carries a string `digest`, or is React's postpone. It
 * is passed on, never taken as the site's function failing.
 */
function isRenderSignal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const signal = error as { digest?: unknown; $$typeof?: unknown };
  return (
    typeof signal.digest === "string" ||
    signal.$$typeof === Symbol.for("react.postpone")
  );
}

/** The address the page's `@id`s resolve against: its own, else the site's home. */
function baseOf(
  links: Pick<StructuredDataPage, "url" | "ids">
): string | undefined {
  return links.url ?? links.ids.website;
}

/**
 * `graph` with the nodes the site's function adds to it. The plugin's own
 * graph unchanged where the function adds none, or throws: the page is
 * served either way.
 */
export async function withSiteNodes(
  ctx: Pick<PluginContext, "logger">,
  graph: StructuredDataNode[],
  page: Omit<StructuredDataPage, "url" | "ids" | "graph">,
  nodes: SiteStructuredDataNodes | undefined
): Promise<StructuredDataNode[]> {
  // A page with no graph has no site address, so nothing can be linked.
  if (nodes === undefined || graph.length === 0) return graph;
  const links = pageLinksOf(graph);
  let given: unknown;
  try {
    given = await nodes({
      ...page,
      ...links,
      // A copy, so the function cannot change the plugin's own nodes.
      graph: structuredClone(graph),
    });
  } catch (error) {
    // A render stopped or deferred on purpose, or Nextly unavailable while
    // a page is rendered for production, fails this render as it would
    // anywhere else in it: neither is kept as the page's answer.
    if (isRenderSignal(error)) throw error;
    failRenderWhenUnavailable(error);
    ctx.logger.error(
      "structuredData.nodes failed, so the page's graph was served without the site's own nodes",
      { path: page.path, error }
    );
    return graph;
  }
  const base = baseOf(links);
  let added: StructuredDataNode[];
  try {
    // A script's `@id`s resolve against the page it is in; a graph with no
    // page node is the site's alone, whose ids are the home's.
    added = siteNodesFor(ctx, graph, given, {
      ...(page.path === undefined ? {} : { path: page.path }),
      ...(base === undefined ? {} : { base }),
    });
  } catch (error) {
    // What was answered could not even be walked, such as a list behind a
    // proxy that throws: nothing of it is served.
    ctx.logger.error(
      "structuredData.nodes answered nodes that could not be read, so none were added",
      { path: page.path, error }
    );
    return graph;
  }
  return added.length === 0 ? graph : [...graph, ...added];
}
