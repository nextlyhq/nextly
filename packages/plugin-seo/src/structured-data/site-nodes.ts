/**
 * Nodes a site adds to each page's graph from its own code, such as a
 * product and its offer read from a catalogue Nextly does not hold.
 *
 * The site gives one function (`structuredData.nodes`). It is asked once for
 * each page the plugin writes a graph for, with the page and the `@id`s of
 * the plugin's own nodes, and answers the nodes to add, which name the
 * plugin's by `@id`: one graph, one script element, as WordPress SEO
 * plugins do with their schema graph filters.
 *
 * What it answers is checked before it reaches the page: a node that is not
 * plain JSON (a date object, a class, a number that is not finite, a cycle)
 * is left out, and so is a node whose `@id` the plugin's own graph or an
 * earlier added node already uses, since the plugin's nodes are the ones
 * every page agrees on. Each one left out is logged. A function that throws
 * is logged too, and the page is served with the plugin's graph alone. The
 * nodes are written into the page by the same code as the plugin's, which
 * escapes every character that could end the script element.
 *
 * @module structured-data/site-nodes
 */
import {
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
   * Asked once for each page the plugin writes a graph for, and kept with
   * the page's head, so it is asked again when the page's head is. A node
   * that is not plain JSON, or whose `@id` the graph already uses, is left
   * out and logged; a function that throws is logged, and the page keeps
   * the plugin's graph.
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

/** Why `value` is not plain JSON, at the path given; nothing where it is. */
class NotJson extends Error {
  constructor(readonly at: string) {
    super(`not plain JSON at ${at}`);
  }
}

/**
 * `value` as plain JSON: keys holding `undefined` left out of an object, as
 * `JSON.stringify` leaves them out, and anything else that JSON cannot hold
 * the same way back refused.
 */
function plainJson(value: unknown, at: string, holding: Set<object>): Json {
  return typeof value === "object" && value !== null
    ? plainContainer(value, at, holding)
    : plainScalar(value, at);
}

/** A string, a finite number, a boolean or null; anything else refused. */
function plainScalar(value: unknown, at: string): Json {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new NotJson(at);
}

/** A list or a plain object, each value in it plain JSON. */
function plainContainer(value: object, at: string, holding: Set<object>): Json {
  // A node that holds itself has no JSON form.
  if (holding.has(value)) throw new NotJson(at);
  holding.add(value);
  try {
    if (Array.isArray(value)) {
      // Every index, a hole included, which JSON would write as null.
      return Array.from(value as unknown[], (each, index) => {
        if (each === undefined) throw new NotJson(`${at}[${index}]`);
        return plainJson(each, `${at}[${index}]`, holding);
      });
    }
    if (!isPlainObject(value)) throw new NotJson(at);
    // Built with `fromEntries`, so a key named `__proto__` stays a key.
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, inner]) => inner !== undefined)
        .map(([key, inner]) => [key, plainJson(inner, `${at}.${key}`, holding)])
    );
  } finally {
    holding.delete(value);
  }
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
 * The site's nodes that may join `graph`: each plain JSON with an `@id` no
 * node before it uses, in the order given. Each one left out is logged.
 */
function siteNodesFor(
  ctx: Pick<PluginContext, "logger">,
  graph: readonly StructuredDataNode[],
  given: unknown,
  path: string | undefined
): StructuredDataNode[] {
  if (given === undefined) return [];
  if (!Array.isArray(given)) {
    ctx.logger.warn(
      "structuredData.nodes must answer a list of nodes; none were added",
      { path }
    );
    return [];
  }
  const taken = new Set(
    graph.map(each => each["@id"]).filter(id => typeof id === "string")
  );
  const added: StructuredDataNode[] = [];
  given.forEach((each: unknown, index) => {
    const node = `structuredData.nodes[${index}]`;
    if (!isPlainObject(each)) {
      ctx.logger.warn(`${node} is not an object, so it was left out`, {
        path,
      });
      return;
    }
    let plain: Json;
    try {
      plain = plainJson(each, node, new Set());
    } catch (error) {
      // A getter that throws is the node's own fault too: the page is
      // served with the rest either way.
      ctx.logger.warn(
        error instanceof NotJson
          ? `${node} holds a value JSON cannot state (${error.at}), so it was left out`
          : `${node} could not be read, so it was left out`,
        { path, ...(error instanceof NotJson ? {} : { error }) }
      );
      return;
    }
    const written = plain as StructuredDataNode;
    const id = written["@id"];
    if (typeof id === "string" && taken.has(id)) {
      ctx.logger.warn(
        `${node} uses the @id "${id}", which the page's graph already has, so it was left out`,
        { path }
      );
      return;
    }
    if (typeof id === "string") taken.add(id);
    added.push(written);
  });
  return added;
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
  let given: unknown;
  try {
    given = await nodes({
      ...page,
      ...pageLinksOf(graph),
      // A copy, so the function cannot change the plugin's own nodes.
      graph: structuredClone(graph),
    });
  } catch (error) {
    ctx.logger.error(
      "structuredData.nodes failed, so the page's graph was served without the site's own nodes",
      { path: page.path, error }
    );
    return graph;
  }
  let added: StructuredDataNode[];
  try {
    added = siteNodesFor(ctx, graph, given, page.path);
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
