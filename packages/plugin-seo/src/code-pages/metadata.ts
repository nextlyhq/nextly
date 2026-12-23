/**
 * The one line a page built in code adds so the SEO set for its address
 * reaches it:
 *
 * ```ts
 * import { seoMetadata } from "@nextlyhq/plugin-seo";
 *
 * export const generateMetadata = () =>
 *   seoMetadata("/pricing", { metadata: { title: "Pricing" } });
 * ```
 *
 * The page is answered by the same order of who wins as every page with an
 * entry: what a person set for the address on Pages wins, the route's own
 * title, description and social values come
 * next, then the site's title pattern and defaults. Its canonical is its own
 * address. It is hidden where the screen hides it or its route's own
 * metadata does; the route can hide it, never list one the screen hides.
 *
 * `seoStructuredData` reads the page's structured data from the same answer,
 * for the page to place in its body.
 *
 * @module code-pages/metadata
 */
import {
  failRenderWhenUnavailable,
  getCachedNextly,
  NextlyError,
  pluginCacheTag,
  type PageStructuredDataHints,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import type { contentPageMetadata } from "nextly/runtime";
import type * as NextlyRuntime from "nextly/runtime";

import { keptSeoContext } from "../not-found/report";
import { textOf } from "../plain-values";
import { SEO_PLUGIN_NAME } from "../settings/contract";

import { isNextBuild } from "./building";
import { CODE_PAGES_CACHE_PART, codePagesSlug } from "./collection";
import { recordBuiltCodePage } from "./connections";
import {
  codeAddressOf,
  codePageDocument,
  nameOfAddress,
  readCodePage,
  statedDateOf,
  type CodePageRow,
} from "./store";

/** A route's metadata, as Next.js reads it from `generateMetadata`. */
export type RouteMetadata = Awaited<ReturnType<typeof contentPageMetadata>>;

/** What a page built in code tells {@link seoMetadata} besides its address. */
export interface SeoMetadataOptions {
  /**
   * The route's own metadata. Its title, description and social values are
   * used where nobody set one for the address. Its `noindex` hides the page,
   * and leaves it out of the sitemap; its canonical is never used, since the
   * page's own address is. Anything else it sets, such as keywords or
   * Google's preview limits, is kept.
   */
  metadata?: RouteMetadata;
  /**
   * What the page is called, which `{Title}` stands for in the site's title
   * pattern. Taken from the address where not given: `/thank-you` is
   * "Thank you".
   */
  name?: string;
  /** The language the route serves the page in, where it serves several. */
  locale?: string;
  /**
   * What the page shows that structured data cannot read elsewhere: what
   * kind of page it is (such as `"aboutPage"`), its own name, the entries it
   * lists and the questions it answers. Read by `seoStructuredData` only;
   * the head is the same with or without it.
   */
  structuredDataHints?: PageStructuredDataHints;
}

/**
 * The started plugin's context, starting Nextly first where nothing has;
 * none where Nextly runs without the SEO plugin.
 */
export async function startedSeoContext(): Promise<PluginContext | undefined> {
  const kept = keptSeoContext();
  if (kept !== undefined) return kept;
  // A start that fails throws, so the read is not kept as "no plugin": the
  // render fails in production, or the route serves its own metadata this
  // once elsewhere, and the next request starts Nextly again.
  await getCachedNextly();
  return keptSeoContext();
}

/** The row of an address, and the collection it is read from. */
interface CodePageRead {
  collection: string;
  row: CodePageRow | null;
}

/**
 * The row holding `address`'s SEO, and the collection it is read from; null
 * where the SEO plugin is not running. Plain data, so the site's cache can
 * keep it.
 */
async function readRow(address: string): Promise<CodePageRead | null> {
  const ctx = await startedSeoContext();
  if (ctx === undefined) return null;
  const row = await readCodePage(ctx, address);
  return { collection: codePagesSlug(ctx), row: row ?? null };
}

/** `nextly/runtime`, as the page loads it. */
type Runtime = typeof NextlyRuntime;

/**
 * Record, while `next build` renders the site, the page built in code at
 * `address` as one this build has (`code-pages/connections`), starting Nextly
 * first where nothing in the build worker has; nothing while the site is
 * served.
 *
 * Under Cache Components this runs inside a cached read. Next.js waits for
 * cached reads while it prerenders, never for a query awaited outside one:
 * once none is pending it ends the prerender, and a cached read started after
 * that is refused. Awaited outside, the start and the record outlasted the
 * prerender, so the page's SEO was read after it ended and its route was
 * built as dynamic. The read is keyed by this build process as well as the
 * address, so each process records each page it renders once, whatever a
 * cache kept from an earlier build, and answers the same page's next render
 * from memory. Without Cache Components nothing ends a prerender early, and
 * the record is made directly, so no cache keeps an entry for it.
 */
async function recordWhileBuilt(
  runtime: Runtime,
  address: string
): Promise<void> {
  if (!isNextBuild()) return;
  const record = async (): Promise<null> => {
    const ctx = await startedSeoContext();
    if (ctx !== undefined) await recordBuiltCodePage(ctx, address);
    return null;
  };
  if (!runtime.cachedReadRegistered()) {
    await record();
    return;
  }
  await runtime.cachedFind(record, {
    // The process's start time is the same through its life and differs
    // between processes: Next.js lets a prerender read it, as it does not
    // the clock.
    keyParts: [
      "nextly-seo-built-code-page",
      String(performance.timeOrigin),
      address,
    ],
    tags: [],
  });
}

/**
 * Whether this build process has said why a page could not be recorded: once
 * explains every page the build's record then misses, where a warning per
 * page would fill the build's log with one cause.
 */
let recordFailureWarned = false;

/**
 * Say, once for this build process, that the page at `address` could not be
 * recorded as one this build has, for a reason other than Nextly being
 * unavailable (which fails the build instead). The page is still built with
 * its SEO; only the build's record misses it, so the running site lists it
 * where its build files confirm it.
 */
function warnRecordFailed(address: string, error: unknown): void {
  if (recordFailureWarned) return;
  recordFailureWarned = true;
  const message =
    "A page built in code could not be recorded as one this build has, so the running site lists the pages this build misses only where its build files confirm them";
  const logger = keptSeoContext()?.logger;
  if (logger !== undefined) {
    logger.warn(message, { path: address, error });
    return;
  }
  // Nextly did not start, so the plugin has no logger of its own yet.
  console.warn(
    `[nextly-seo] ${message} (${address}): ${error instanceof Error ? error.message : String(error)}`
  );
}

/** The arguments `contentPageMetadata` and `contentPageStructuredData` take. */
type CodePageAsk = Parameters<typeof contentPageMetadata>;

/**
 * What the site's page-metadata provider is asked about the page built in
 * code at `path`, so the head and the structured data are asked alike and
 * read one answer. Null where Nextly or the SEO plugin is not running, or the
 * address's SEO cannot be read.
 */
async function codePageAsk(
  path: string,
  options: SeoMetadataOptions,
  caller: string
): Promise<CodePageAsk | null> {
  const address = codeAddressOf(path);
  if (address === undefined) {
    throw NextlyError.invalidInput({
      message: `${caller}: "${path}" is not an address from the site's root, such as "/pricing".`,
      logContext: { path },
    });
  }
  const runtime = await import("nextly/runtime");
  // While the site is built, the page is recorded as one this build has,
  // here rather than where its head is answered: a build may reuse a head a
  // cache kept from an earlier one, and the page is this build's all the same.
  try {
    await recordWhileBuilt(runtime, address);
  } catch (error) {
    // Nextly unavailable fails the build, as below; anything else costs the
    // record alone, and is said once for the build so a page its record
    // misses can be explained.
    failRenderWhenUnavailable(error);
    warnRecordFailed(address, error);
  }
  // A worker whose cache already holds the row reads nothing that would
  // start Nextly, and the page's head is asked of the SEO plugin only once
  // it has started: so a start not made yet is awaited here.
  if (keptSeoContext() === undefined) {
    try {
      await getCachedNextly();
    } catch (error) {
      // Nextly could not be started: in production the render fails, so the
      // page is never cached or built without its SEO, and Next.js keeps
      // serving its last good render. Elsewhere the route's own head is
      // served this once.
      failRenderWhenUnavailable(error);
      return null;
    }
  }
  // The plugin's own tag, which a save on the screen expires.
  const tags = [pluginCacheTag(SEO_PLUGIN_NAME, CODE_PAGES_CACHE_PART)];
  let found: CodePageRead | null;
  try {
    // Read through the site's cache, as a content route reads its entry, so
    // a page built ahead of time reads it while it is built, Nextly started
    // inside the read where nothing has started it, and is expired by a
    // save. Whether the route is connected is recorded as its head is
    // answered (`code-pages/connections`).
    found = await runtime.cachedFind(() => readRow(address), {
      keyParts: ["nextly-seo-code-page", address],
      tags,
    });
  } catch (error) {
    // The database unreachable or busy fails the render in production, as a
    // failed start does; a read that failed any other way is the page's own,
    // and the route's head is served in its place.
    failRenderWhenUnavailable(error);
    keptSeoContext()?.logger.error(
      "The SEO of a page built in code could not be read",
      { path: address, error }
    );
    return null;
  }
  // Nextly or the SEO plugin is not running here.
  if (found === null) return null;
  const row = found.row ?? undefined;
  const own = options.metadata;
  return [
    {
      ...(own === undefined ? {} : { buildMetadata: () => own }),
      ...(options.structuredDataHints === undefined
        ? {}
        : { structuredDataHints: () => options.structuredDataHints }),
      // A save on the screen expires these, so the page serves it from its
      // next visit, a page built ahead of time included.
      tags,
    },
    // Named as the route names it now, never as a call once recorded it,
    // and dated only where the route states a date.
    codePageDocument(
      address,
      row,
      textOf(options.name) ?? nameOfAddress(address),
      statedDateOf(own)
    ),
    {
      collection: found.collection,
      slug: address.slice(1),
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    },
    address,
  ];
}

/**
 * The head of the page built in code at `path`, from the SEO set for its
 * address and the route's own metadata.
 *
 * Where Nextly or the SEO plugin is not running, or the address's SEO cannot
 * be read, it is the route's own metadata unchanged, so the page is served
 * whatever happens to its SEO. The one exception is Nextly being unavailable (its
 * start failed, or the database could not be reached or was busy) while the
 * page is rendered for production, `next build` included: the render then
 * fails, so Next.js keeps serving the page's last good render and a build
 * fails rather than shipping the page without its SEO. In development the
 * route's own metadata is served then too.
 *
 * @throws NextlyError when `path` is not an address from the site's root.
 */
export async function seoMetadata(
  path: string,
  options: SeoMetadataOptions = {}
): Promise<RouteMetadata> {
  const ask = await codePageAsk(path, options, "seoMetadata");
  if (ask === null) return options.metadata ?? {};
  const { contentPageMetadata } = await import("nextly/runtime");
  return contentPageMetadata(...ask);
}

/**
 * The structured data of the page built in code at `path`, as JSON-LD text
 * written so that no value can end its script element: read from the same
 * answer as {@link seoMetadata} when given the same options, so the page's
 * body describes the page its head does. Place it with `jsonLdScriptProps`
 * from `nextly/runtime`:
 *
 * ```tsx
 * import { jsonLdScriptProps } from "nextly/runtime";
 * import { seoStructuredData } from "@nextlyhq/plugin-seo";
 *
 * const own = { title: "Pricing" };
 * export const generateMetadata = () => seoMetadata("/pricing", { metadata: own });
 *
 * export default async function PricingPage() {
 *   const structuredData = await seoStructuredData("/pricing", { metadata: own });
 *   return (
 *     <>
 *       {structuredData && <script {...jsonLdScriptProps(structuredData)} />}
 *       <h1>Pricing</h1>
 *     </>
 *   );
 * }
 * ```
 *
 * Nothing where Nextly or the SEO plugin is not running, or the answer has
 * no structured data. Where Nextly is unavailable, a production render fails,
 * as {@link seoMetadata}'s does.
 *
 * @throws NextlyError when `path` is not an address from the site's root.
 */
export async function seoStructuredData(
  path: string,
  options: SeoMetadataOptions = {}
): Promise<string | undefined> {
  const ask = await codePageAsk(path, options, "seoStructuredData");
  if (ask === null) return undefined;
  const { contentPageStructuredData } = await import("nextly/runtime");
  return contentPageStructuredData(...ask);
}
