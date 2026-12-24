/**
 * The blocks page's route config, which every factory builds on: it reads
 * the entry's document and what it embeds under the page's budget, renders it
 * with its site styles and Layout regions, derives its metadata, and logs a
 * page's read overruns and the bindings it could not use. It also holds what
 * every route shares: the Cache Components check and how a miss is answered.
 *
 * Reachable only from `next.ts`, because its reads go through
 * `nextly/runtime`: the package root stays usable with no CMS behind it.
 *
 * @module next-blocks-route
 */
import {
  compileSiteTokenSheet,
  hashId,
  mayPaginateList,
  type BlockDocument,
  type DefinitionsById,
  type NamedClass,
  type SiteSheetInput,
  type StoredPageParts,
  type StyleCompileContext,
} from "@nextlyhq/blocks-engine";
import {
  cacheComponentsEnabled,
  cachedFind,
  isDraftModeRequest,
  nextlyTags,
  releaseBoundedRevalidate,
  nextlySingleTags,
} from "nextly/runtime";
import type {
  ContentEntry,
  ContentRouteConfig,
  RenderContext,
} from "nextly/runtime";
import type { ReactElement, ReactNode } from "react";
import { createElement, Fragment } from "react";

import { listEntryCount, listPagesOf, listWillRead } from "./blocks/list-read";
import {
  createQueryBudget,
  createStandaloneContext,
  isBindingIssue,
} from "./context";
import type {
  BindingIssuesHandler,
  PageIssue,
  PageContext,
  QueryBudget,
  ReadClaim,
} from "./context";
import type { PageForms } from "./forms-context";
import { resolveLucideIcon } from "./icons/lucide";
import {
  hasDefaultColumnGap,
  imageSizingFor,
  imageBaseShaped,
  siteSizesBlocks,
  type ImageCopies,
} from "./image-slot";
import type { LinkComponent } from "./link-element";
import { routeCustomCss } from "./next-custom-css";
import {
  drawnDocumentOf,
  embeddedDraftsFor,
  emptyDocument,
  fittedFor,
} from "./next-documents";
import {
  listPageSlug,
  linkLanguageOf,
  entryPathResolver,
} from "./next-entry-paths";
import { withFontVersions } from "./next-font-versions";
import { routedFormsFor } from "./next-forms";
import { checkedLayoutsProvider } from "./next-layouts";
import { nextLinkFor, withBasePath } from "./next-link";
import {
  MEDIA_TAG_COLLECTION,
  inRequestLanguage,
  mediaResolver,
  type MediaReadCache,
} from "./next-media";
import {
  namedQueryHostFor,
  namedListPages,
  type NamedQueryFailedRuns,
} from "./next-named-queries";
import {
  type SiteStylesInput,
  isSiteStylesProvider,
  type SiteStylesProvider,
  type BlocksPageConfig,
  type DerivedPageSeo,
} from "./next-page-config";
import {
  warnOfUnknownTimeZone,
  readTermsOf,
  routeReadSources,
  listBatchReads,
} from "./next-read-sources";
import {
  readerFor,
  dataFor,
  ownPlugins,
  routeMaxQueries,
  siteBlocks,
  siteBoundConfig,
  siteRenderedConfig,
} from "./next-readers";
import { metadataValuesOf, derivePageSeo } from "./next-seo";
import {
  ownMainTarget,
  skipLinkWords,
  withMainLandmark,
  type MainLandmark,
  type SkipLinkLabel,
} from "./page-landmarks";
import {
  effectiveLimits,
  listDayInputs,
  pagedListOf,
  readPageInputs,
  readPageStages,
  stagedContext,
  drawWithRegions,
  type DrawnRegion,
  type EntrySource,
  type PageRendererElementProps,
  type SharedRendererProps,
} from "./page-read-stages";
import { PageRenderer, sharedStyleInputs } from "./page-renderer";
import { pageBindingRun } from "./prepare-document";
import { routeSiteStyles } from "./route-site-styles";
import type { PageStyles } from "./styles";

/**
 * Keys the CMS sets on the row it returns.
 *
 * Read rather than asked of the caller: both are decided by the read that
 * produced the entry, so requiring a route to restate them is requiring it to
 * guess at something it was already told.
 */
const WORKING_DRAFT_KEY = "_isWorkingDraft";

/**
 * The page's overrun, said in the server log: the page, its cap, how many
 * reads it was refused and which blocks were drawn as if their data were
 * missing, by id. Never a value.
 *
 * Once per render, when its refusals first go quiet: they come as the page
 * streams, block by block, so the line waits for a short quiet rather than
 * for a render end it cannot see; reads refused after it are not added. And
 * at most once per page, language and page of its list per process in
 * {@link OVERRUN_INTERVAL_MS}, so a
 * page over its cap that is rendered on every visit says so once in a while,
 * not on every visit.
 */
function overrunLog(
  context: RenderContext,
  /** Which page of its list the render draws, once that is known. */
  listPage: () => number | undefined,
  /** The route's cache scope: two sites served by one process count apart. */
  cacheScope: string | undefined
): {
  refused(budget: QueryBudget): void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let said = false;
  return {
    refused: budget => {
      if (said) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        said = true;
        const report = budget.report?.();
        // Each scope, language and page of a list said apart: they read apart.
        const page = [
          cacheScope ?? "",
          context.collection,
          context.slug,
          context.locale ?? "",
          String(listPage() ?? 1),
        ].join("\u0000");
        if (report === undefined || !overrunMayBeSaid(page, Date.now())) {
          return;
        }
        // Each block once, whatever it missed.
        const ids = [...new Set(report.unread.map(block => block.nodeId))];
        const blocks =
          ids.length === 0
            ? "no block could be named"
            : `${String(ids.length)} block(s) drawn as if their data were missing: ${ids.join(", ")}`;
        console.warn(
          `[blocks] "${context.collection}" page "${context.slug}" needed more than its ${String(report.cap)} reads: at least ${String(report.refused)} read(s) refused; ${blocks}.`
        );
      }, OVERRUN_QUIET_MS);
      // Never what keeps a process alive.
      if (typeof timer === "object" && "unref" in timer) timer.unref();
    },
  };
}

/** How long a page's refusals must go quiet before its overrun is logged. */
const OVERRUN_QUIET_MS = 50;

/** How long one page's overrun stays said, per process: ten minutes. */
const OVERRUN_INTERVAL_MS = 10 * 60 * 1000;

/** How many pages' last overrun line a process remembers, oldest dropped. */
const OVERRUN_PAGES_KEPT = 1000;

/** When each page's overrun was last said in this process, oldest first. */
const overrunSaid = new Map<string, number>();

/**
 * Whether a page's overrun may be said now, recording it when it may: not
 * within {@link OVERRUN_INTERVAL_MS} of the last time. The record is bounded,
 * so a site of many pages over their caps cannot grow it without end; a page
 * dropped from it may be said again early, which is the safe direction.
 */
function overrunMayBeSaid(page: string, now: number): boolean {
  const last = overrunSaid.get(page);
  if (last !== undefined && now - last < OVERRUN_INTERVAL_MS) return false;
  // Moved to the end, so the oldest page is the first one dropped.
  overrunSaid.delete(page);
  overrunSaid.set(page, now);
  if (overrunSaid.size > OVERRUN_PAGES_KEPT) {
    const oldest = overrunSaid.keys().next().value;
    if (oldest !== undefined) overrunSaid.delete(oldest);
  }
  return true;
}

/**
 * How a route reports the bindings a render could not use: one warning per
 * report, naming the page and counting each problem, never a value.
 */
function bindingIssueLog(context: RenderContext): BindingIssuesHandler {
  return (issues: readonly PageIssue[]) => {
    const page = `on "${context.collection}" page "${context.slug}"`;
    const bindings = issues.filter(isBindingIssue);
    const conditionIssues = issues.filter(issue => !isBindingIssue(issue));
    // Blocks, not issues: one block can hold several conditions it can't use.
    const conditions = new Set(conditionIssues.map(issue => issue.nodeId)).size;
    if (bindings.length > 0) {
      console.warn(
        `[blocks] ${String(bindings.length)} binding(s) ${page} ` +
          `could not be used as stored and show a fallback or the prop's own value: ${codeSummary(bindings)}.`
      );
    }
    if (conditions > 0) {
      console.warn(
        `[blocks] ${String(conditions)} block(s) ${page} ` +
          `have visibility conditions that could not be checked, so they are left out: ${codeSummary(conditionIssues)}.`
      );
    }
  };
}

/** Each code in a report, with how many times it appears; never a value. */
function codeSummary(issues: readonly PageIssue[]): string {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1);
  }
  return [...counts]
    .map(([code, count]) => `${code} x${String(count)}`)
    .join(", ");
}

/**
 * The site style inputs the config states, for one render.
 *
 * Resolved per render when the config states a provider, so style inputs
 * living in storage reach the next page view rather than the next deploy; a
 * plain value passes through unchanged. A public route caches the provider's
 * read, tagged with the Singles it names, as it caches its other reads: the
 * page is prerendered, and under Cache Components a prerender refuses a read
 * outside the cache that takes the current time, as a Single's read does.
 *
 * A render the route's draft gate grants the drafts of what the page embeds
 * (a preview) is told so, and its read is never cached: the site style as it
 * is being edited must not reach a cache another visitor is served from.
 * Asked only after the cheaper answers, so a visit reads nothing more.
 */
async function configuredSiteStylesFor(
  config: BlocksPageConfig,
  isPublic: boolean,
  window: number | false | undefined,
  drafts: () => Promise<boolean>
): Promise<SiteStylesInput | undefined> {
  const provider = config.siteStyles;
  if (!isSiteStylesProvider(provider)) return provider;
  if (await drafts()) return await provider.read({ drafts: true });
  if (!isPublic) return await provider.read({ drafts: false });
  // `null` stands for "none" inside the cache, which keeps values as JSON.
  const read = await cachedFind(
    async () => (await provider.read({ drafts: false })) ?? null,
    {
      tags: provider.singles.flatMap(slug => nextlySingleTags(slug)),
      keyParts: siteStylesKey(config, provider),
      revalidate: await releaseBoundedRevalidate(window),
    }
  );
  return read ?? undefined;
}

/**
 * The site's font faces as their own stylesheet, and the name of its bytes,
 * as a published page of the route `config` builds draws them: the site
 * style read as that route reads it, each self-hosted font at its file's
 * current version, through the one emitter the site sheet uses. For the
 * stylesheet's own route (`fontsStylesheet`), which serves these bytes by
 * that name. Empty where the site self-hosts no font.
 *
 * @experimental
 */
export async function siteFontsSheet(
  config: BlocksPageConfig
): Promise<{ readonly css: string; readonly contentHash: string }> {
  const site = await withFontVersions(
    await configuredSiteStylesFor(config, true, undefined, () =>
      Promise.resolve(false)
    ),
    config,
    readerFor(config),
    { window: undefined }
  );
  return (
    compileSiteTokenSheet({ fonts: site?.fonts ?? [] }).fonts ?? {
      css: "",
      contentHash: "",
    }
  );
}

/**
 * The read terms a page is drawn under: with the site's styles reconciled as
 * the renderer reconciles them, so the preparation it reuses has each
 * component copy wearing the block style its style property names.
 */
function drawnTermsOf(
  terms: ReturnType<typeof readTermsOf>,
  styleContext: StyleCompileContext | undefined,
  siteStyles: SiteSheetInput | undefined
): ReturnType<typeof readTermsOf> & {
  readonly namedClasses?: readonly NamedClass[];
} {
  const namedClasses = sharedStyleInputs(styleContext, siteStyles).namedClasses;
  return namedClasses === undefined || namedClasses === null
    ? terms
    : { ...terms, namedClasses };
}

/**
 * What names a public route's cached site style read: the route, by its scope
 * and the content it serves, and the provider, by the Singles it declares and
 * the source text of its `read`. Every part is the same on every server
 * instance of one build, which a function's identity is not, and two
 * providers that read differently differ in at least one part, unless one
 * function made both over different inputs; such routes over the same
 * content set their own `cacheScope`.
 */
function siteStylesKey(
  config: BlocksPageConfig,
  provider: SiteStylesProvider
): string[] {
  return [
    "nextly-public-site-styles",
    config.cacheScope ?? "",
    JSON.stringify([config.collections, config.field]),
    JSON.stringify([...provider.singles].sort()),
    hashId(String(provider.read)),
  ];
}

/**
 * The image-copy lookups one render may make: `limit` of them, claimed one per
 * lookup, refused after. Their own bound, beside the page's reads.
 */
function copyLookups(limit: number): { take(): boolean } {
  let left = limit;
  return {
    take: () => {
      if (left <= 0) return false;
      left -= 1;
      return true;
    },
  };
}

/**
 * The site's copies of an image, kept on a public page per image and width
 * bound until a write to that media item expires them, since asking for them
 * reads the item. An author's preview asks each time. `undefined` where the
 * site offers no copies.
 */
function cachedImageCopies(
  config: BlocksPageConfig,
  isPublic: boolean,
  window: number | false | undefined
): ImageCopies | undefined {
  const copies = config.imageCopies;
  if (copies === undefined) return undefined;
  // Their own allowance, not the page's: the page's reads are what the
  // editor counts a published render against, and copies are not among
  // them. One lookup per image the page draws, so no more than it has nodes,
  // claimed by the lookups a kept answer does not cover: every one on a
  // preview, and a public page's on a miss.
  const budget = copyLookups(effectiveLimits(config).maxNodes);
  if (!isPublic) return async (source, upTo) => copies(source, upTo, budget);
  const media = config.mediaCollection ?? MEDIA_TAG_COLLECTION;
  return async (source, upTo) => {
    const named = "id" in source ? `id:${source.id}` : `url:${source.url}`;
    return await cachedFind(
      async () => [...(await copies(source, upTo, budget))],
      {
        tags: "id" in source ? nextlyTags(media, source.id) : nextlyTags(media),
        // Under the route's cache scope, as its other kept reads are: two sites
        // served from one process keep their own answers for the same id.
        keyParts: [
          "page-builder-image-copies",
          config.cacheScope ?? "",
          media,
          named,
          String(upTo),
        ],
        revalidate: await releaseBoundedRevalidate(window),
      }
    );
  };
}

export function blocksRouteConfig(
  given: BlocksPageConfig,
  isPublic: boolean,
  /**
   * How long the page's list reads may live: the route's own `revalidate`.
   * Its own argument because a Single's config withholds `revalidate` from
   * the page config it borrows, and its lists must not outlive it either.
   */
  listWindow: number | false | undefined = given.revalidate,
  /** A Single's page reads its entry as a Single, not from a collection. */
  entrySource: EntrySource = "collection"
): ContentRouteConfig<ReactElement> {
  return blocksRouteParts(given, isPublic, listWindow, entrySource).route;
}

/**
 * What the site frame draws in place of an entry's page: a page written in
 * code, as its React children, inside the header and footer it chose.
 */
export interface FrameDrawing {
  readonly children: ReactNode;
  /** The header and footer the frame chose, as a page would store them. */
  readonly parts: StoredPageParts;
  /** The main landmark and skip link, or none where the site draws its own. */
  readonly main: MainLandmark | undefined;
  /** The page's own address, so a menu marks its link as the current page. */
  readonly path?: string;
  /**
   * What a failed run of a named query in the header or footer does, read
   * after the frame's own catch has returned (`NamedQueryFailedRuns`).
   */
  readonly failedRuns?: NamedQueryFailedRuns;
}

/**
 * The route's config, and the one function that draws a page inside its
 * Layout, which the route's `render` and the site frame both call: what a page
 * reads, how its header and footer are chosen, read and drawn, and the site
 * styles, fonts, custom CSS and forms around them come from one place.
 */
export function blocksRouteParts(
  given: BlocksPageConfig,
  isPublic: boolean,
  listWindow: number | false | undefined = given.revalidate,
  entrySource: EntrySource = "collection"
): {
  route: ContentRouteConfig<ReactElement>;
  drawPage: (
    entry: ContentEntry,
    context: RenderContext,
    frame?: FrameDrawing
  ) => Promise<ReactElement>;
} {
  // Site-bound blocks and named queries, read through the started instance
  // where their page builder did not start in this module copy. Each page,
  // its metadata and its list's pages are drawn under `siteRenderedConfig` of
  // this, read per render once the site has started, so the page builder's
  // `remotePatterns` and `limits` reach a route that states none of its own.
  const bound = siteBoundConfig(given);
  const {
    field,
    blocks,
    styles,
    styleContext,
    data,
    blockFallback,
    // Read per render from `siteRenderedConfig`, where the page builder's
    // fills a route that states none.
    limits: _limits,
    metadata,
    // Consumed by the resolvers built below rather than forwarded: passing them
    // on would hand `createContentRoute` options it does not define.
    mediaCollection: _mediaCollection,
    resolveMedia: _resolveMedia,
    imageCopies: _imageCopies,
    resolveEntryPath: _resolveEntryPath,
    layouts: _layouts,
    timeZone: _timeZone,
    // Read off `bound` where the page is drawn, never forwarded.
    main: _main,
    skipLinkLabel: _skipLinkLabel,
    links: _links,
    linkPrefetch: _linkPrefetch,
    // Read off `bound` where the page is drawn, never forwarded.
    fontsStylesheet: _fontsStylesheet,
    notFound,
    ...routeConfig
  } = bound;
  const missHandler = perRequestNotFound(notFound, isPublic);
  if (data !== undefined && typeof data !== "function") {
    throw new Error(
      "createBlocksPage: `data` takes a function from the route's public reader " +
        "to a provider, such as `reader => createDefaultDataProvider(reader)`, " +
        "not a provider: a page's lists read only through that reader."
    );
  }
  // Checked when the route is built, not when the first page is requested: a
  // provider of the wrong shape would otherwise surface as stale regions on a
  // cached page, long after the deploy that introduced it.
  const layoutsProvider = checkedLayoutsProvider(bound.layouts);
  // One resolver object for the route, handed to both the preparation and the
  // renderer: the renderer reuses a preparation only for the very resolver it
  // was made with.
  const resolver = blocks ?? siteBlocks();
  warnOfUnknownTimeZone(bound.timeZone);
  // A public route reads its images inside the cache, as it reads the rest of
  // the page, within the page's own window; an access-enforced one reads them
  // per request, as it reads the rest.
  const mediaCache: MediaReadCache | undefined = isPublic
    ? { window: listWindow }
    : undefined;

  // One page's derivation, shared by `buildMetadata` and `derivedMetadata`:
  // the content route asks both of the same entry and context, and the walk
  // spends reads, so it runs once for the pair.
  const derivations = new WeakMap<
    ContentEntry,
    WeakMap<RenderContext, Promise<DerivedPageSeo>>
  >();
  const derivedOf = (
    entry: ContentEntry,
    context: RenderContext
  ): Promise<DerivedPageSeo> => {
    let byContext = derivations.get(entry);
    if (byContext === undefined) {
      byContext = new WeakMap();
      derivations.set(entry, byContext);
    }
    let derivation = byContext.get(context);
    if (derivation === undefined) {
      derivation = derivePageSeoOf(entry, context);
      byContext.set(context, derivation);
    }
    return derivation;
  };
  /** What the page's blocks say about it, for its head. */
  async function derivePageSeoOf(
    entry: ContentEntry,
    context: RenderContext
  ): Promise<DerivedPageSeo> {
    // Under the values the page itself is drawn under.
    const config = siteRenderedConfig(bound);
    // The page as it is drawn, so its title, description and image
    // come from the entry's own content where a template draws it.
    const document = drawnDocumentOf(entry, field, context, config);
    // Its own budget: metadata generation and the render are separate
    // invocations, so sharing one counter would let the page's reads
    // starve the preview image, or the reverse. Shared BETWEEN the two
    // reads this invocation makes, because they are one page's cost.
    const budget = createQueryBudget(routeMaxQueries(config));
    // The same reads, in the same order, as the render: the
    // components the page inlines (without them every instance would
    // be a placeholder, and a page built from components would publish
    // a title its HTML contradicts), the Layout's regions, then what
    // the bindings read. The same order spends the budget alike, so a
    // bound title cannot differ between the page and its metadata.
    const inputs = await readPageInputs({
      terms: readTermsOf(config, resolver),
      sources: routeReadSources({
        config,
        entry,
        context,
        entrySource,
        layoutsProvider,
        window: listWindow,
        budget,
      }),
      document,
      // Fitted to the components it places, as the render is.
      fit: fittedFor(entry, field, context, config),
      entrySource,
      onIssues: bindingIssueLog(context),
      regionsOnlyWhenBound: true,
    });
    const derived = await derivePageSeo(
      inputs.document,
      resolver,
      mediaResolver(
        inRequestLanguage(config, context),
        readerFor(config),
        budget,
        mediaCache
      ).resolve,
      // A later page of the page's list is its own address, so its
      // canonical names it rather than the list's first page.
      listPageSlug(context.slug, context.page),
      config.limits,
      styleContext,
      config.hostPolicy?.remotePatterns,
      inputs.definitions,
      inputs.bindings,
      context.locale,
      inputs.page.prepared ?? undefined,
      bindingIssueLog(context)
    );
    return derived;
  }

  const route: ContentRouteConfig<ReactElement> = {
    ...routeConfig,
    ...(missHandler === undefined ? {} : { notFound: missHandler }),
    // The page is tagged for the records its BLOCKS read, not only for the
    // collection it was resolved from. The media and entry-path resolvers read
    // through plain `findByID`, which contributes no tag, so without this a
    // page cached under `overrideAccess` kept a stale image URL or alt text
    // until something else invalidated it. A site whose blocks reference OTHER
    // collections adds those tags itself through `tags`, which is why these are
    // merged rather than replacing what the caller passed.
    tags: [
      ...(routeConfig.tags ?? []),
      ...nextlyTags(bound.mediaCollection ?? MEDIA_TAG_COLLECTION),
      // The media library's, where a site style may draw fonts from it: a
      // font's address names its file's version, so replacing the file
      // expires the page even on a route drawing images from a collection of
      // its own.
      ...(bound.siteStyles === undefined
        ? []
        : nextlyTags(MEDIA_TAG_COLLECTION)),
      ...routeConfig.collections.flatMap(collection => nextlyTags(collection)),
      // The singles a `siteStyles` provider reads, for the same reason the
      // media collection is above: that read goes through the Direct API and
      // contributes no tag of its own, so a write to the single would otherwise
      // invalidate nothing this page carries.
      ...(isSiteStylesProvider(bound.siteStyles)
        ? bound.siteStyles.singles
        : []
      ).flatMap(slug => nextlySingleTags(slug)),
      // The singles the site's custom CSS is read from, for the same reason.
      ...(bound.customCss?.singles ?? []).flatMap(slug =>
        nextlySingleTags(slug)
      ),
    ],
    // Supplied only when asked for, so a route without it keeps whatever
    // `buildMetadata` the caller passed straight through to the content route.
    ...(metadata
      ? {
          buildMetadata: async (entry, context) =>
            metadata(entry, context, await derivedOf(entry, context)),
        }
      : {}),
    // What the blocks offer for the head, for a plugin that provides page
    // metadata. The content route asks only where one is started, so a site
    // without one reads nothing more for it.
    derivedMetadata: async (entry, context) =>
      metadataValuesOf(await derivedOf(entry, context)),
    // The route serves the pages of the one list a page splits into pages,
    // counted as the list itself reads: the same provider, language and
    // terms for comparing days, so the route never serves a page the list's
    // own links do not name, nor refuses one they do.
    listPages: async (entry, context) => {
      // Under the values the page itself is drawn under.
      const config = siteRenderedConfig(bound);
      // The page as it is drawn: a list split into pages inside the entry's
      // own content, which a template draws, is the page's list.
      const document = drawnDocumentOf(entry, field, context, config);
      // Nothing is read for a page whose drawn document neither splits a
      // list into pages nor binds a list's split: composing it with its
      // components cannot add one its own nodes do not hold.
      if (
        mayPaginateList(document.nodes, effectiveLimits(config).maxNodes) ===
        undefined
      ) {
        return null;
      }
      // Counted under the page's read allowance, spent in the render's own
      // order up to the list: the page's inputs (its components, its Layout's
      // regions, what its bindings read), then the terms its lists compare
      // days by, then the list's own read. A page whose allowance runs out
      // before the list (`maxQueries: 0`, or spent on those reads) has no
      // later pages, since its list draws none.
      const budget = createQueryBudget(routeMaxQueries(config));
      const terms = readTermsOf(config, resolver);
      const sources = routeReadSources({
        config,
        entry,
        context,
        entrySource,
        layoutsProvider,
        window: listWindow,
        budget,
      });
      const inputs = await readPageInputs({
        terms,
        sources,
        document,
        // Fitted to the components it places, as the render is.
        fit: fittedFor(entry, field, context, config),
        entrySource,
        onIssues: bindingIssueLog(context),
      });
      const { page, bindings, presented } = inputs;
      // The list as the render draws it: composed with its components'
      // definitions, repaired and held to the caps.
      const list = pagedListOf(
        inputs.document,
        page,
        effectiveLimits(config).maxNodes,
        bindings === undefined
          ? undefined
          : pageBindingRun(bindings, context.locale, resolver)
      );
      if (list === undefined) return null;
      // A list that makes no read shows one page, and claims nothing.
      if (!listWillRead(list.props)) return 1;
      const days = await listDayInputs({
        terms,
        sources,
        documents: presented,
        bindings,
        where: context,
      });
      // A custom source counts its pages from its run's total, as the
      // render runs it. Its reads claim from the allowance as they are
      // made, so nothing is claimed ahead of the run.
      const namedPages = await namedListPages(
        list,
        namedQueryHostFor({
          config,
          locale: context.locale,
          window: listWindow,
          budget,
          context,
        }),
        budget,
        context.locale
      );
      if (namedPages !== undefined) return namedPages;
      // The list's first read, claimed where the render claims it: after
      // the page's inputs and day terms, before any block is drawn.
      const claim: ReadClaim = { kind: "entries", nodeId: list.id };
      if (!budget.take(claim)) return 1;
      const counted = await listEntryCount(
        list.props,
        { locale: context.locale, ...days },
        dataFor(data, config, context.locale, listWindow),
        () => budget.take(claim)
      ).catch(() => undefined);
      // A list whose read cannot say how many entries it matches shows its
      // first page alone, as a list that fails to read shows its empty state.
      return counted === undefined
        ? 1
        : listPagesOf(list.props, counted.matching);
    },
    render: async (entry, context) => await drawPage(entry, context),
  };
  return { route, drawPage };

  /**
   * One page drawn inside its Layout: the entry's, or, given `frame`, the
   * frame's children in its place, with no entry of their own (blocks in the
   * header bound to the page draw nothing).
   */
  async function drawPage(
    entry: ContentEntry,
    context: RenderContext,
    frame?: FrameDrawing
  ): Promise<ReactElement> {
    {
      // The page builder's `remotePatterns` and `limits` where the route
      // states none, read now that the route's entry read has started the
      // site.
      const config = siteRenderedConfig(bound);
      // The page as it is drawn: a template's with the entry's own blocks
      // content composed in (`drawnDocumentOf`), fitted below to the
      // components it places once their definitions are read. The frame's
      // page is its children: no document of its own.
      /** What an entry's page is drawn from: its own document and styles. */
      const entryDrawing = (): PageDrawing => ({
        document: drawnDocumentOf(entry, field, context, config),
        fit: fittedFor(entry, field, context, config),
        styles: async () => (styles ? await styles(entry, context) : undefined),
        parts: undefined,
        path: undefined,
      });
      const drawn = frame === undefined ? entryDrawing() : frameDrawing(frame);
      const drawnFirst = drawn.document;
      const resolved = await drawn.styles();

      // Built from the reader the ROUTE resolved this entry through, handed
      // over in the context. A page and the records it embeds then always come
      // from one instance, which on a per-tenant setup is one database.
      // Created before the resolvers, because they claim from it too: a loop
      // over N entries whose template holds one link performs about 3N reads
      // through `resolveEntryPath`, which is exactly the amplification this
      // bounds — and a budget only the loop claimed from would have counted the
      // one read that multiplies while ignoring the ones it multiplies INTO.
      // It says when it is outrun, so the page's overrun is logged once,
      // naming the page, the cap and the blocks drawn without their data.
      // Which page of its list this render draws is known only once the
      // list's first read is claimed, below.
      const drawnPage: { number?: number | undefined } = {};
      const overrun = overrunLog(
        context,
        () => drawnPage.number,
        config.cacheScope
      );
      const budget = createQueryBudget(routeMaxQueries(config), {
        onRefused: () => overrun.refused(budget),
      });
      const media = mediaResolver(
        inRequestLanguage(config, context),
        readerFor(config),
        budget,
        mediaCache
      );
      // The one provider this render's lists read through: their entries,
      // and what they read ahead for them.
      const listData = dataFor(data, config, context.locale, listWindow);
      const entryPaths = entryPathResolver(
        config,
        isPublic,
        readerFor(config),
        budget,
        // Links are formed in the language the page is drawn in.
        linkLanguageOf(config.locale, context.locale)
      );

      // `isWorkingDraft` is surfaced, not acted on: the renderer draws the
      // pending content either way, and a host that wants to say so on the page
      // has to be told which one it got.
      // Where the page's forms post, and the forms a provider describes,
      // from the page builder: with none, the page's forms are left unsent.
      const forms = await routedFormsFor({
        ...ownPlugins(config.nextly),
        entry,
        field,
        route: context,
        language: linkLanguageOf(config.locale, context.locale),
        // The frame's page is served at its own `path`, as given: forms in
        // its header and footer come back there, never to an address made
        // again from a slug.
        ...(drawn.path === undefined ? {} : { servedAt: drawn.path }),
        cacheScope: config.cacheScope,
        revalidate: await releaseBoundedRevalidate(listWindow),
      });
      const pageContext: PageContext = createStandaloneContext({
        entry,
        // So a list of the entry's related entries reads the relation as the
        // public reads this entry. A Single's page has no collection entry,
        // and the provider reads no Single.
        ...(entrySource === "collection"
          ? { entryCollection: context.collection }
          : {}),
        // Reported by the route, not read off the row: the companion overlay
        // copies localized values onto the entry without stamping which locale
        // produced them, so inferring it here finds nothing on exactly the
        // localized pages that need it.
        locale: context.locale,
        isWorkingDraft: entry[WORKING_DRAFT_KEY] === true,
        // A working draft is served only to an author previewing it, so a
        // list there tells that author what it could not read as stored. A
        // published page never does.
        diagnostics: entry[WORKING_DRAFT_KEY] === true,
        data: listData,
        // Fresh for THIS render. `core/collection-loop` claims from it before
        // each read, and an absent budget reads as unlimited — the loop's own
        // check is `ctx.queries?.take() === false` — so a routed page without
        // one is unbounded by construction.
        queries: budget,
        resolveMedia: media.resolve,
        resolveEntryPath: entryPaths.resolve,
        // Many links at once with their entries' titles, read as a visitor
        // reads the entries: one read per collection for a whole menu.
        resolveEntryLinks: entryPaths.links,
        // The published page draws the Lucide set, vendored with this package.
        resolveIcon: resolveLucideIcon,
        // Links to the site's own pages move without a reload where the site
        // turned it on (`softLinkOf`).
        ...(await softLinkOf(bound, () => showsDrafts(config, entry, context))),
        // A list whose source is a named query runs it as a visitor reads.
        namedQueries: namedQueryHostFor({
          config,
          locale: context.locale,
          window: listWindow,
          budget,
          context,
          failedRuns: frame?.failedRuns,
        }),
        // The page of its list this address draws, and where the others are.
        forms: forms?.page,
        // The frame's page has no entry to name its address: its own `path`.
        pageAddress: drawn.path,
      });

      // Each self-hosted font drawn at its file's current version, read
      // outside the site style's own cached read, under the media tags.
      const configuredSiteStyles = await withFontVersions(
        await configuredSiteStylesFor(
          config,
          isPublic,
          listWindow,
          // A preview granted the drafts of what this page embeds draws the
          // site's style as it is being edited too.
          async () =>
            (await embeddedDraftsFor(config, entry, context)).kind !==
            "published"
        ),
        config,
        readerFor(config),
        mediaCache
      );
      // The host's custom CSS checker and the site's CSS, read for this
      // render; none without a source.
      const customCss = await routeCustomCss(config, isPublic, listWindow);
      // Derived ONCE, from the breakpoints the site already stated. A second
      // answer to "what are this site's breakpoints" is how the shared sheet
      // and the page sheet come to disagree about which at-rules a tier is
      // emitted under — and the disagreement is invisible, because each sheet
      // is internally consistent. A route emits the site sheet by DEFAULT:
      // without it every `{ $token }` resolves to nothing.
      const siteStyles = routeSiteStyles(configuredSiteStyles, styleContext);
      const siteBreakpoints = siteStyles.breakpoints;

      // Everything the page reads before it draws, in the route's order, by
      // the stages the editor's count runs too: the components it places,
      // its Layout's regions, what its bindings and conditions read, the
      // terms its lists compare days by (the site's zone and the public's
      // field shapes, read only when a list on the page compares days), then
      // the paginated list's first read, claimed before any block is drawn,
      // which is the order the route counted its pages in. Only where the
      // route serves later pages (a Single's gives no addresses, so its list
      // shows one page and claims its own read); a list whose read cannot be
      // claimed draws no links, as the route serves none of its later pages.
      const terms = drawnTermsOf(
        readTermsOf(config, resolver),
        styleContext,
        siteStyles
      );
      const staged = await readPageStages({
        terms,
        sources: routeReadSources({
          config,
          entry,
          context,
          entrySource,
          layoutsProvider,
          window: listWindow,
          budget,
          parts: drawn.parts,
        }),
        document: drawnFirst,
        // Fitted to the components it places: the entry's content is cut to
        // the room their expansion leaves, so every placement resolves.
        fit: drawn.fit,
        entrySource,
        where: context,
        budget,
        onIssues: bindingIssueLog(context),
      });
      const {
        document,
        definitions,
        page,
        regions,
        regionDefinitions,
        bindings,
      } = staged;
      drawnPage.number = staged.listPage?.page;
      // What a list reads ahead for its entries, through the page's own
      // reads: relations as the public reads them, links as the blocks drawn
      // inside the entries would read them one by one.
      const listReads = listBatchReads({
        data: listData,
        shapes: bindings?.fieldShapes,
        budget,
        entryPaths,
        media,
      });
      // What every document drawn on this page shares: the context (so the
      // regions spend the page's ONE budget and read in its locale), the
      // blocks, the caps, the host's posture and the page's bindings.
      const shared: SharedRendererProps = {
        context: {
          ...stagedContext(pageContext, staged, terms, listReads),
          // Sized images: the site's copies, kept per image until a media
          // write expires them, the slot each device draws at the top of the
          // page, and the first top-level block, whose images load first.
          // The first block as the page draws it: composed and gated, so
          // a component's hero or a page whose first stored block is hidden
          // still has its first drawn section found.
          ...imageSizingFor(
            cachedImageCopies(config, isPublic, listWindow),
            siteBreakpoints,
            (page.prepared?.presented ?? document).nodes,
            // Columns divide an image's slot only under the gap the bound
            // knows; a site with its own leaves their images the row's width.
            hasDefaultColumnGap(siteStyles?.tokens),
            // A block's own width bounds its images only where no class or
            // block default of the site's can draw it wider.
            siteSizesBlocks(siteStyles),
            // A picture's own height bounds it only where the site's Image
            // defaults set no size or proportion of their own.
            imageBaseShaped(siteStyles)
          ),
        },
        blocks: resolver,
        styleContext,
        ...customCss,
        blockFallback,
        limits: config.limits,
        // Spread conditionally: `PageRenderer` distinguishes an absent policy
        // from one present and undefined, and passing the second would state a
        // posture the site never chose.
        ...(config.hostPolicy === undefined
          ? {}
          : { hostPolicy: config.hostPolicy }),
        ...(bindings === undefined
          ? {}
          : { bindings, onBindingIssues: bindingIssueLog(context) }),
        // The site's fonts from their own stylesheet, where the route links
        // them (`fontsStylesheetOf`).
        ...(await fontsStylesheetOf(bound, () =>
          showsDrafts(config, entry, context)
        )),
      };
      const main = routeMainLandmark(bound, context.locale, () =>
        ownMainTarget(document, page.prepared, definitions)
      );
      const pageProps: PageRendererElementProps = {
        ...shared,
        // A page whose own blocks draw its `main`, where the route draws the
        // skip link: that `main` takes the link's target id. Handed to the
        // page's content alone, never to the header's or footer's blocks.
        ...withMainLandmarkId(shared.context, main?.ownMainId),
        document,
        styles: resolved,
        // Spread conditionally: a page holding no instance resolves to an
        // empty map, and handing `PageRenderer` an empty map rather than
        // nothing states that definitions WERE fetched and none was found —
        // which is the honest answer for a page that references none, and the
        // wrong one for a caller that never asked.
        ...(definitions.size === 0 ? {} : { definitions }),
        // Prepared once above, for the reads; the renderer reuses it.
        ...(page.prepared === null ? {} : { prepared: page.prepared }),
      };

      if (frame !== undefined) {
        return drawFrame({
          frame,
          regions,
          pageProps,
          shared,
          siteStyles,
          regionDefinitions,
          formsFor: forms?.region,
        });
      }
      // What the route draws around the page (the page's own code, from
      // the page builder), asked of the page's own stored value.
      const surroundings = await surroundingsOf(config, entry, field, context);
      return withSurroundings(
        // The structured data the route worked out for this page, from the
        // same answer as its head, placed with the page it describes.
        withStructuredData(
          drawRoutePage({
            regions,
            pageProps,
            shared,
            siteStyles,
            regionDefinitions,
            formsFor: forms?.region,
            main,
          }),
          context.structuredData
        ),
        surroundings
      );
    }
  }
}

/**
 * The link component a page's blocks draw links to the site's own pages
 * with, where the route turned soft links on (`links: "soft"`), prefetching
 * as `linkPrefetch` says. A page that shows drafts (`showsDrafts`) never
 * prefetches: it is drawn for its author alone, so each prefetch would be a
 * render for that one person.
 */
async function softLinkOf(
  bound: Pick<BlocksPageConfig, "links" | "linkPrefetch">,
  drafts: () => Promise<boolean>
): Promise<{ readonly link?: LinkComponent }> {
  if (bound.links !== "soft") return {};
  return {
    link: nextLinkFor(
      (await drafts()) ? false : (bound.linkPrefetch ?? "auto")
    ),
  };
}

/**
 * Where the page links the site's fonts from (`fontsStylesheet`), the app's
 * base path included, since a `<link>` the page draws gets none from Next.js.
 * None for a page that shows drafts (`showsDrafts`): the stylesheet serves
 * the published fonts, so a draft's keep to the inline sheet.
 */
async function fontsStylesheetOf(
  bound: Pick<BlocksPageConfig, "fontsStylesheet">,
  drafts: () => Promise<boolean>
): Promise<{ readonly fontsStylesheet?: (contentHash: string) => string }> {
  const href = bound.fontsStylesheet;
  if (href === undefined || (await drafts())) return {};
  return { fontsStylesheet: contentHash => withBasePath(href(contentHash)) };
}

/**
 * Whether the page drawn shows drafts: a published page's pending changes
 * (its working draft), a page never published, a page drawing the drafts of
 * what it embeds, or any page drawn in a draft-mode request.
 */
async function showsDrafts(
  config: BlocksPageConfig,
  entry: ContentEntry,
  context: RenderContext
): Promise<boolean> {
  if (entry[WORKING_DRAFT_KEY] === true || entry.status === "draft") {
    return true;
  }
  if ((await embeddedDraftsFor(config, entry, context)).kind !== "published") {
    return true;
  }
  return await isDraftModeRequest();
}

/**
 * The route's main landmark and skip link, where it asks for them. A page
 * whose own blocks draw a `main` (`ownMainIdOf`, `ownMainTarget`) keeps
 * it, and the skip link points at its rendered id, the author's where it has
 * one; no second one is drawn.
 */
function routeMainLandmark(
  bound: { readonly main?: boolean; readonly skipLinkLabel?: SkipLinkLabel },
  locale: string | undefined,
  ownMainIdOf: () => string | undefined
): MainLandmark | undefined {
  if (bound.main !== true) return undefined;
  // Asked only where the route draws the landmark: a walk of the page.
  const ownMainId = ownMainIdOf();
  return {
    skipLinkWords: skipLinkWords(bound.skipLinkLabel, locale),
    ...(ownMainId === undefined ? {} : { ownMainId }),
  };
}

/** The page's context with its own main's target id, where it has one. */
function withMainLandmarkId(
  context: PageContext | undefined,
  ownMainId: string | undefined
): { context?: PageContext } {
  if (ownMainId === undefined || context === undefined) return {};
  return { context: { ...context, mainLandmarkId: ownMainId } };
}

/** What one page is drawn from, an entry's or the site frame's. */
interface PageDrawing {
  readonly document: BlockDocument;
  readonly fit: ((definitions: DefinitionsById) => BlockDocument) | undefined;
  readonly styles: () => Promise<PageStyles | undefined>;
  /** The header and footer chosen in place of the entry's, for the frame. */
  readonly parts: StoredPageParts | undefined;
  /** The page's own address where no entry names it, for the frame. */
  readonly path: string | undefined;
}

/**
 * What the site frame's page is drawn from: no document of its own (its
 * children stand in for it), no stored styles, its chosen parts and path.
 */
function frameDrawing(frame: FrameDrawing): PageDrawing {
  return {
    document: emptyDocument(),
    fit: undefined,
    styles: () => Promise.resolve(undefined),
    parts: frame.parts,
    path: frame.path,
  };
}

/**
 * An entry's page inside its Layout: alone where no region is drawn, as it
 * always was, or inside the main landmark with the skip link first where
 * one is asked for; between its header and footer otherwise.
 */
function drawRoutePage(args: {
  regions: readonly DrawnRegion[];
  pageProps: PageRendererElementProps;
  shared: SharedRendererProps;
  siteStyles: SiteSheetInput | undefined;
  regionDefinitions: DefinitionsById;
  formsFor: ((componentId: string) => PageForms) | undefined;
  main: MainLandmark | undefined;
}): ReactElement {
  const { regions, pageProps, siteStyles, main } = args;
  if (regions.length === 0) {
    const drawn = createElement(PageRenderer, { ...pageProps, siteStyles });
    if (main === undefined) return drawn;
    return createElement(
      Fragment,
      null,
      ...withMainLandmark(
        [createElement(Fragment, { key: "page" }, drawn)],
        0,
        main
      )
    );
  }
  return createElement(
    Fragment,
    null,
    ...drawWithRegions({
      regions,
      content: { page: pageProps },
      shared: args.shared,
      siteStyles,
      definitions: args.regionDefinitions,
      ...(args.formsFor === undefined ? {} : { formsFor: args.formsFor }),
      ...(main === undefined ? {} : { main }),
    })
  );
}

/**
 * The frame's children inside the header and footer drawn for it. With
 * neither part to draw, the site sheet is still placed, by an empty page
 * render, so the site's variables and fonts reach the children all the same.
 */
function drawFrame(args: {
  frame: FrameDrawing;
  regions: readonly DrawnRegion[];
  pageProps: PageRendererElementProps;
  shared: SharedRendererProps;
  siteStyles: SiteSheetInput | undefined;
  regionDefinitions: DefinitionsById;
  formsFor: ((componentId: string) => PageForms) | undefined;
}): ReactElement {
  const { frame, regions, pageProps, shared, siteStyles } = args;
  if (regions.length === 0) {
    return createElement(
      Fragment,
      null,
      createElement(PageRenderer, {
        ...pageProps,
        siteStyles,
        key: "site-sheet",
      }),
      ...withMainLandmark(
        [createElement(Fragment, { key: "page" }, frame.children)],
        0,
        frame.main
      )
    );
  }
  return createElement(
    Fragment,
    null,
    ...drawWithRegions({
      regions,
      content: { children: frame.children },
      shared,
      siteStyles,
      definitions: args.regionDefinitions,
      ...(args.formsFor === undefined ? {} : { formsFor: args.formsFor }),
      ...(frame.main === undefined ? {} : { main: frame.main }),
    })
  );
}

/**
 * Whether this app builds with Cache Components on.
 *
 * Read here, in code the app bundles, because Next.js inlines
 * `process.env.__NEXT_CACHE_COMPONENTS` only into that; nextly, loaded as a
 * server external, cannot see it. The value is a build-time constant, so the
 * factories decide once, when they build a route.
 */
export function underCacheComponents(): boolean {
  return cacheComponentsEnabled(process.env.__NEXT_CACHE_COMPONENTS);
}

/**
 * The site's `notFound` for a route, where the route answers its misses per
 * request: always for an access-enforced route, and for a public one only
 * under Cache Components. Without them a public route renders a path once
 * (at build, or on its first request) and keeps the answer, and Next.js
 * refuses a render it keeps that reads the request, so the handler, which
 * may read it, is left out there and the miss is answered by `notFound()`.
 */
export function perRequestNotFound<H>(
  handler: H | undefined,
  isPublic: boolean
): H | undefined {
  return isPublic && !underCacheComponents() ? undefined : handler;
}

/**
 * The page with its structured data placed before it, as the body of one
 * JSON-LD script element, so it is in the HTML a crawler receives; the page
 * as it is where the route handed none.
 *
 * The text is placed exactly as handed: the content and Single routes write
 * it so that no value can end its element, and a second escaping here would
 * change what it says.
 */
function withStructuredData(
  page: ReactElement,
  structuredData: string | undefined
): ReactElement {
  if (structuredData === undefined || structuredData === "") return page;
  return createElement(
    Fragment,
    null,
    createElement("script", {
      type: "application/ld+json",
      dangerouslySetInnerHTML: { __html: structuredData },
    }),
    page
  );
}

/** What `config.around` draws around the page, or nothing where it is unset. */
async function surroundingsOf(
  config: BlocksPageConfig,
  entry: ContentEntry,
  field: string,
  context: RenderContext
): Promise<
  { readonly before?: ReactNode; readonly after?: ReactNode } | undefined
> {
  if (config.around === undefined) return undefined;
  return config.around({ entry, field, document: entry[field], context });
}

/**
 * The page with what the route draws around it: `before` ahead of it and
 * `after` behind it, as `BlocksPageConfig.around` answered; the page as it is
 * where it answered nothing.
 */
function withSurroundings(
  page: ReactElement,
  surroundings:
    | { readonly before?: ReactNode; readonly after?: ReactNode }
    | undefined
): ReactElement {
  if (surroundings === undefined) return page;
  const { before, after } = surroundings;
  if (before === undefined && after === undefined) return page;
  return createElement(Fragment, null, before ?? null, page, after ?? null);
}
