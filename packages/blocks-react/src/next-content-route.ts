/**
 * The site's one content route: every path the address store holds, a page's
 * or a collection entry's drawn with its own design or its collection's
 * template, and the design metadata an entry's page gives outside a route.
 *
 * Reachable only from `next.ts`, because its reads go through
 * `nextly/runtime`: the package root stays usable with no CMS behind it.
 *
 * @module next-content-route
 */
import type { Metadata } from "next";
import {
  cachedFind,
  contentPageMetadata,
  contentPageStructuredData,
  createContentRoute,
  createPublicContentRoute,
  deferToRequest,
  draftLanguage,
  isDraftModeRequest,
  isReadRefusal,
  nextlyTags,
  releaseBoundedRevalidate,
  confirmedLanguage,
  requestLanguage,
  servedAddress,
  LIST_PAGE_SEGMENT,
  listPageNumber,
  listPageOf,
  slugToPath,
  resolveContent,
} from "nextly/runtime";
import type {
  ContentEntry,
  ContentRoute,
  ContentRouteArgs,
  ContentStaticParamsArgs,
  StaticContentRoute,
  ContentRouteConfig,
  PageMetadataValues,
  RenderContext,
  RequestLanguage,
} from "nextly/runtime";
import type { ReactElement } from "react";

import { blocksRouteConfig, perRequestNotFound } from "./next-blocks-route";
import { linkLanguageOf, withServedPaths } from "./next-entry-paths";
import { FORM_DOCUMENT_KEY } from "./next-forms";
import type {
  BlocksPageConfig,
  ContentAddressHolder,
  ContentTemplate,
  ContentPageConfig,
} from "./next-page-config";
import { GRANTED_DRAFT_KEY } from "./next-read-sources";
import { publicReaderFor, readerFor as readerOf } from "./next-readers";

/**
 * The key an entry's template document is handed to the shared render under:
 * a name no collection's field can take, so an entry's own field of the
 * same name is never drawn in its place.
 */
const TEMPLATE_DOCUMENT_KEY = "__nextlyTemplateDocument";

/** What a request path is served as. */
type ContentAnswer =
  | { readonly kind: "page" }
  | {
      readonly kind: "entry";
      readonly entry: ContentEntry;
      readonly context: RenderContext;
      readonly route: ContentRouteConfig<ReactElement>;
    }
  /**
   * The first page of an entry's list under a second spelling, or the home
   * page's own address, which answers with its home root.
   */
  | { readonly kind: "redirect"; readonly path: string }
  /** The home page, at its language's home root. */
  | { readonly kind: "home"; readonly collection: string; readonly id: string }
  /** The home root while there is no home page to draw: the site's fallback. */
  | { readonly kind: "fallback" };

/** Where on a document's page a path falls: its address, and a list page. */
interface ListPlace {
  /** The segments of the address the list is on. */
  readonly segments: readonly string[];
  /** The page of its list, absent for the address itself. */
  readonly page?: number;
}

/**
 * The page of a list `segments` names (`…/page/<n>`), as the route reads a
 * page number, or null where it names none: no `page/<n>` ending, or a
 * number written another way (`page/02`, `page/0`).
 */
function listPlaceOf(segments: readonly string[]): Required<ListPlace> | null {
  const later = listPageOf(segments.join("/"));
  const page = later === null ? null : listPageNumber(later.segment);
  return page === null ? null : { segments: segments.slice(0, -2), page };
}

/**
 * Where on an entry's page a path the store answers for it falls: its own
 * address (`segments`), or a later page of its list (`…/page/<n>`), which
 * the store answers as the entry's list space. Null for a path in the space
 * that names no page (`page/02`, `page/0`), which answers not found.
 */
function entryPlaceOf(
  segments: readonly string[],
  holder: ContentAddressHolder
): ListPlace | null {
  return holder.kind === "space" ? listPlaceOf(segments) : { segments };
}

/** The segments of page `page` of the list on the page at `segments`. */
function listPageSegments(
  segments: readonly string[],
  page: number
): readonly string[] {
  return page <= 1 ? segments : [...segments, LIST_PAGE_SEGMENT, String(page)];
}

/** A content route's draft gate, as a function. */
type DraftDecision = Extract<
  NonNullable<ContentRouteConfig<ReactElement>["draft"]>,
  (...args: never[]) => unknown
>;

/** A draft gate's grant that names one document. */
type NamedGrant = Extract<
  Awaited<ReturnType<DraftDecision>>,
  { entryId: string }
>;

/**
 * The grant a draft gate answered, where it names one document, or null.
 * Read as runtime input: the gate is a site's code, and its declared type is
 * no guarantee. An id that is empty names nothing and grants nothing, and so
 * does a grant decided in another language than `routed`, the one this route
 * draws. Its `locale` is the language to read the draft in.
 */
function grantedEntryOf(
  grant: unknown,
  routed: string | undefined
): NamedGrant | null {
  if (typeof grant !== "object" || grant === null) return null;
  const { entryId, readAs, at } = grant as Record<string, unknown>;
  if (typeof entryId !== "string" || entryId === "") return null;
  const language = draftLanguage(grant, routed);
  if (language === null) return null;
  return {
    entryId,
    ...language,
    ...(typeof readAs === "object" && readAs !== null
      ? { readAs: readAs as NonNullable<NamedGrant["readAs"]> }
      : {}),
    ...(typeof at === "string" ? { at } : {}),
  };
}

/**
 * A site-relative path spelled as the route spells an address
 * (`slugToPath`): each segment decoded once and encoded once, no trailing
 * slash, no query or fragment, the root as `/`. Null for no path.
 */
function addressOf(path: string): string | null {
  const bare = path.split(/[?#]/)[0] ?? "";
  if (!bare.startsWith("/")) return null;
  const segments: string[] = [];
  for (const segment of bare.split("/")) {
    if (segment === "") continue;
    try {
      segments.push(decodeURIComponent(segment));
    } catch {
      return null;
    }
  }
  return slugToPath(segments.join("/"));
}

/**
 * A granted draft as the route draws it: marked, so the template's bindings
 * read this entry's own fields from it, as the person who shared it may read
 * them, rather than from the published row. Only this entry: everything else
 * the template reads stays published.
 */
function grantedDraft(entry: ContentEntry | null): ContentEntry | null {
  return entry === null ? null : { ...entry, [GRANTED_DRAFT_KEY]: true };
}

/**
 * An entry as its design draws it: the design's document under a key no
 * field can take, and what a form on the page posts back with (the entry,
 * and `returnTo`, its own address as this route serves it).
 */
function drawnEntry(
  collection: string,
  id: string,
  entry: ContentEntry,
  template: { readonly document: unknown },
  returnTo: string
): ContentEntry {
  return {
    ...entry,
    [TEMPLATE_DOCUMENT_KEY]: template.document,
    // The entry drawn by its design: a form on the design, or in the
    // entry's own blocks the design draws, posts naming the entry, which
    // the receiver draws as this page does.
    [FORM_DOCUMENT_KEY]: {
      collection,
      id,
      field: "",
      design: true,
      // The entry's own address as this route serves it, its mount
      // included, which a visitor sending a form comes back to.
      returnTo,
    },
  };
}

/**
 * Answer not found: with the route's own `notFound` where the site passed
 * one, then through the App Router's own boundary, so a handler that returns
 * still leaves the request answered not found.
 */
async function contentNotFound(
  handler: ContentPageConfig["notFound"]
): Promise<never> {
  if (handler !== undefined) await handler();
  const { notFound } = await import("next/navigation");
  return notFound();
}

/** Redirect permanently to `path`, through the App Router. */
async function contentRedirect(path: string): Promise<never> {
  const { permanentRedirect } = await import("next/navigation");
  return permanentRedirect(path);
}

/**
 * The site's handler a content route answers its misses with: the route's
 * own, else its pages route's.
 */
export function contentMissHandler(
  config: ContentPageConfig
): ContentPageConfig["notFound"] {
  return config.notFound ?? config.pages.notFound;
}

/**
 * How the home page is read: as the pages route reads a page, at its
 * posture, depth, tags and cache scope. A public route reads trusted,
 * bounded to its own collections, as the pages route under it does; an
 * access-enforced one reads as the visitor.
 */
function homeReadOptions(
  route: ContentRouteConfig<ReactElement>,
  slugField: string,
  locale: string | undefined,
  isPublic: boolean
): Parameters<typeof resolveContent>[2] {
  const read = {
    ...(route.nextly === undefined ? {} : { nextly: route.nextly }),
    slugField,
    ...(locale === undefined ? {} : { locale }),
    ...(route.status === undefined ? {} : { status: route.status }),
    // The posture's own depth, as each factory defaults it.
    depth: route.depth ?? (isPublic ? 0 : 1),
    ...homeCacheOptions(route),
  };
  return isPublic
    ? {
        ...read,
        overrideAccess: true,
        trustedCollections: route.trustedCollections ?? route.collections,
      }
    : read;
}

/** How the home page's read is cached: as the pages route caches a page. */
function homeCacheOptions(
  route: ContentRouteConfig<ReactElement>
): Pick<
  ContentRouteConfig<ReactElement>,
  "tags" | "revalidate" | "cacheScope"
> {
  return {
    ...(route.tags === undefined ? {} : { tags: route.tags }),
    ...(route.revalidate === undefined ? {} : { revalidate: route.revalidate }),
    ...(route.cacheScope === undefined ? {} : { cacheScope: route.cacheScope }),
  };
}

export function buildContentRoute(
  config: ContentPageConfig,
  isPublic: boolean
): StaticContentRoute<ReactElement> {
  const { templates } = config;
  const entryPath = config.entryPath;
  /**
   * How the route answers a miss: the site's handler, where it passed one
   * and the route answers misses per request.
   */
  const notFound = perRequestNotFound(contentMissHandler(config), isPublic);
  /**
   * The tags a cached read of the address store carries: every collection
   * whose writes change who holds an address (the pages', the templates', and
   * each the store names), so any write that moves an address refreshes it.
   */
  const addressTags = async (): Promise<string[]> => {
    const collections = [
      ...config.pages.collections,
      templates.collection,
      ...((await config.addressCollections?.()) ?? []),
    ];
    return [...new Set(collections)].flatMap(slug => nextlyTags(slug));
  };
  /**
   * The entry `id` of `collection` as a visitor reads it: published, with
   * the fields the public may read, or null where the public may read none.
   * The one read that decides whether an entry is served, and whether a link
   * to it is drawn.
   */
  const publicRead = async (
    collection: string,
    id: string,
    select?: readonly string[],
    locale: string | undefined = config.pages.locale
  ): Promise<ContentEntry | null> => {
    const { items } = await publicReaderFor(
      config.pages,
      locale,
      config.pages.revalidate
    ).find({
      collection,
      filters: [{ field: "id", op: "equals", value: id }],
      limit: 1,
      ...(select === undefined ? {} : { select }),
    });
    return items[0] ?? null;
  };
  // A link to a page or an entry names the address it is served at, from the
  // same store that routes, so a post's link to another post carries its
  // collection's address. Cached on a public route, under the store's tags.
  // Drawn only to a target the public may read, as the route serves it: a
  // restricted entry's address is never published in a link.
  // What the provider draws around every page and entry (the page
  // builder's page code), unless the site set its own for its pages.
  const ownPages: BlocksPageConfig =
    config.around === undefined || config.pages.around !== undefined
      ? config.pages
      : { ...config.pages, around: config.around };
  /**
   * The address the store holds for an entry, at the address the route
   * serves it at in the language a page is drawn in, as the route's own
   * redirects and head are: cached on a public route under the store's tags.
   * Asked only of an entry the public may read.
   */
  const servedPathOf = async (
    held: NonNullable<typeof entryPath>,
    collection: string,
    id: string,
    drawnIn: string | undefined
  ): Promise<string | null> => {
    const locale = drawnIn ?? config.pages.locale;
    const language = linkLanguageOf(config.pages.locale, drawnIn);
    const read = async () => {
      const path = await held(collection, id, locale);
      return path === null ? null : await servedAddress(path, language);
    };
    if (!isPublic) return await read();
    return await cachedFind(read, {
      tags: await addressTags(),
      keyParts: [
        "nextly-content-entry-path",
        config.pages.cacheScope ?? "",
        locale ?? "",
        // Formed for a segment's request, or left as the path.
        language.fromSegment ? "formed" : "",
        collection,
        id,
      ],
      revalidate: await releaseBoundedRevalidate(config.pages.revalidate),
    });
  };
  /**
   * The addresses the store holds for many entries of `collection`, in one
   * read of it, each as {@link servedPathOf} gives one: cached on a public
   * route under the store's tags, by the whole batch. Asked only of entries
   * the public may read.
   */
  const servedPathsOf = async (
    held: NonNullable<ContentPageConfig["entryPaths"]>,
    collection: string,
    ids: readonly string[],
    drawnIn: string | undefined
  ): Promise<ReadonlyMap<string, string | null>> => {
    const locale = drawnIn ?? config.pages.locale;
    const language = linkLanguageOf(config.pages.locale, drawnIn);
    // A record, not a map: the cache keeps values as JSON.
    const read = async (): Promise<Record<string, string | null>> => {
      const paths = await held(collection, ids, locale);
      const served: Record<string, string | null> = {};
      for (const id of ids) {
        const path = paths.get(id) ?? null;
        served[id] = path === null ? null : await servedAddress(path, language);
      }
      return served;
    };
    const served = !isPublic
      ? await read()
      : await cachedFind(read, {
          tags: await addressTags(),
          keyParts: [
            "nextly-content-entry-paths",
            config.pages.cacheScope ?? "",
            locale ?? "",
            language.fromSegment ? "formed" : "",
            collection,
            // The batch by its ids in one order, so the same links in
            // another order are the same batch.
            ...[...ids].sort(),
          ],
          revalidate: await releaseBoundedRevalidate(config.pages.revalidate),
        });
    return new Map(ids.map(id => [id, served[id] ?? null]));
  };
  // The batch, beside the `entryPath` it answers as: a site that replaced
  // the `entryPath` a batch names has each link asked of its own.
  const entryPaths =
    config.entryPaths?.batchOf === undefined ||
    config.entryPaths.batchOf === entryPath
      ? config.entryPaths
      : undefined;
  /** The route's link resolver: an entry the public may read, at its address. */
  const resolveThroughStore = (
    held: NonNullable<typeof entryPath>
  ): NonNullable<BlocksPageConfig["resolveEntryPath"]> => {
    const resolve = async (
      collection: string,
      id: string,
      drawnIn?: string
    ): Promise<string | null> => {
      // Read in the language the page is drawn in: a target is
      // published, and holds its address, per language.
      const locale = drawnIn ?? config.pages.locale;
      // A read the public is refused outright (a collection it may
      // not read at all, or one that no longer exists) is no target
      // either: a link resolver answers null where there is no path
      // to draw.
      const target = await publicRead(collection, id, ["id"], locale).catch(
        () => null
      );
      if (target === null) return null;
      return await servedPathOf(held, collection, id, drawnIn);
    };
    // Kept with the store's batch where it has one, so a batch of links
    // that read their entries as the public does asks the store once.
    return entryPaths === undefined
      ? resolve
      : withServedPaths(resolve, (collection, ids, drawnIn) =>
          servedPathsOf(entryPaths, collection, ids, drawnIn)
        );
  };
  const pages: BlocksPageConfig =
    ownPages.resolveEntryPath !== undefined || entryPath === undefined
      ? ownPages
      : { ...ownPages, resolveEntryPath: resolveThroughStore(entryPath) };
  // A page is served by the pages route itself, so it is drawn exactly as
  // `createBlocksPage` draws it: its draft gate, its list's later pages, its
  // tags and metadata.
  //
  // Its misses are answered as the route's own are, by the one handler.
  const pagesConfig: BlocksPageConfig =
    notFound === undefined ? pages : { ...pages, notFound };
  const pagesRoute: ContentRoute<ReactElement> &
    Partial<Pick<StaticContentRoute<ReactElement>, "generateStaticParams">> =
    isPublic
      ? createPublicContentRoute<ReactElement>(
          blocksRouteConfig(pagesConfig, true)
        )
      : createContentRoute<ReactElement>(blocksRouteConfig(pagesConfig, false));
  const pageCollections = new Set(pages.collections);
  const mountPath = pages.mountPath ?? "";
  const mountSegments = mountPath.split("/").filter(part => part !== "");
  const window = pages.revalidate;
  // An entry is drawn by the same render as a page, over its collection, with
  // the design serving it as the document. A page's stored sheet is not an
  // entry's.
  const { styles: _styles, ...entryOptions } = pages;
  const entryRoutes = new Map<string, ContentRouteConfig<ReactElement>>();
  const entryRouteOf = (
    collection: string
  ): ContentRouteConfig<ReactElement> => {
    let route = entryRoutes.get(collection);
    if (route === undefined) {
      route = blocksRouteConfig(
        {
          ...entryOptions,
          collections: [collection],
          field: TEMPLATE_DOCUMENT_KEY,
        },
        isPublic
      );
      entryRoutes.set(collection, route);
    }
    return route;
  };

  /**
   * Who holds `path` in `locale`: read per request, or cached on a public
   * route.
   */
  async function holderOf(
    path: string,
    locale: string | undefined
  ): Promise<ContentAddressHolder | null> {
    const read = () => config.resolveAddress(locale, path);
    if (!isPublic) {
      // Read at request time, after the request: under Cache Components a
      // prerender refuses an uncached read, which takes the current time.
      await deferToRequest();
      return await read();
    }
    // `null` stands for "nobody" inside the cache, which keeps values as JSON.
    return await cachedFind(async () => (await read()) ?? null, {
      tags: await addressTags(),
      keyParts: [
        "nextly-content-address",
        pages.cacheScope ?? "",
        locale ?? "",
        path,
      ],
      revalidate: await releaseBoundedRevalidate(window),
    });
  }

  /**
   * `collection`'s published template in `locale`, cached and tagged with
   * templates.
   */
  async function templateOf(
    collection: string,
    locale: string | undefined
  ): Promise<ContentTemplate | null> {
    return await cachedFind(
      async () => (await templates.read(collection, locale)) ?? null,
      {
        tags: nextlyTags(templates.collection),
        keyParts: [
          "nextly-content-template",
          pages.cacheScope ?? "",
          locale ?? "",
          collection,
        ],
        revalidate: await releaseBoundedRevalidate(window),
      }
    );
  }

  /**
   * What draws the entry `id` of `collection`: its own published design, or
   * else its collection's published template, as the provider's `readFor`
   * answers. Cached per entry, since two entries of one collection may be
   * drawn with different designs, and tagged with templates, so publishing,
   * unpublishing or removing an own design or the template refreshes it, and
   * with any collection the provider names in `readForCollections`, so an
   * entry's pick of a template refreshes it too.
   *
   * Published only, on a route whose draft gate grants previews too, as a
   * collection's template is: the gate speaks for pages, and a design's
   * working draft is previewed in the editor, which draws it itself. A
   * provider without `readFor` draws every entry with its collection's
   * template.
   */
  async function designOf(
    collection: string,
    id: string,
    locale: string | undefined
  ): Promise<ContentTemplate | null> {
    const readFor = templates.readFor;
    if (readFor === undefined) return await templateOf(collection, locale);
    return await cachedFind(
      async () => (await readFor(collection, id, locale)) ?? null,
      {
        // Tagged too with each collection the provider says `readFor` reads,
        // so a write there (an entry's pick of a template) refreshes it.
        tags: [
          templates.collection,
          ...(templates.readForCollections ?? []),
        ].flatMap(slug => nextlyTags(slug)),
        keyParts: [
          "nextly-content-design",
          pages.cacheScope ?? "",
          locale ?? "",
          collection,
          id,
        ],
        revalidate: await releaseBoundedRevalidate(window),
      }
    );
  }

  /**
   * Whether the pages route's draft gate grants this path to the request: a
   * page's working draft holds no address, so a preview of one reaches the
   * pages route only through its gate. A grant naming one page is taken only
   * where it answers this path ({@link grantAnswersPath}): the gate names its
   * link's page whatever path it is asked about, and taking that as this
   * path's page served every path of the site as the previewed page for as
   * long as the preview lasted, a published post's included.
   */
  async function draftGranted(
    segments: readonly string[],
    language: RequestLanguage,
    holder: ContentAddressHolder | null
  ): Promise<boolean> {
    const decision = pages.draft;
    if (decision === undefined || decision === false) return false;
    if (decision === true) return true;
    // The public route asks its gate only on a draft-mode request, as the
    // pages route under it does, so an ordinary visit reads no cookie and its
    // answer stays static and cached.
    if (isPublic && !(await isDraftModeRequest())) return false;
    for (const collection of pageCollections) {
      const grant = await decision({
        collection,
        slug: segments.join("/"),
        ...(language.locale === undefined ? {} : { locale: language.locale }),
      });
      if (grant === true) return true;
      const named = grantedEntryOf(grant, language.locale);
      if (
        named !== null &&
        (await grantAnswersPath(named, collection, segments, language, holder))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether a grant naming one document answers this path: the path holds
   * that document, or its working draft is served here (`at`, where its
   * preview link sends its holder). A grant that says no path, from a site's
   * own gate, is taken only where no document holds the path, as before, so
   * it never takes over another document's address.
   */
  async function grantAnswersPath(
    grant: NamedGrant,
    collection: string,
    segments: readonly string[],
    language: RequestLanguage,
    holder: ContentAddressHolder | null
  ): Promise<boolean> {
    if (
      holder !== null &&
      holder.collection === collection &&
      holder.id === grant.entryId
    ) {
      return true;
    }
    if (grant.at === undefined) return holder === null;
    return await isThisPath(grant.at, segments, language);
  }

  /**
   * Whether `at`, a site-relative path, names the path this request is for,
   * read the way the route spells an address: without a trailing slash,
   * query or fragment, each segment encoded once, with or without the
   * language prefix the route serves it under.
   */
  async function isThisPath(
    at: string,
    segments: readonly string[],
    language: RequestLanguage
  ): Promise<boolean> {
    const granted = addressOf(at);
    if (granted === null) return false;
    const own = pathOf(segments);
    const served = await servedAddress(own, language);
    return [own, served].some(path => addressOf(path) === granted);
  }

  /**
   * A draft-mode request for a path a collection's entry is served at,
   * granted by the same gate for that entry: its working draft, drawn with
   * the design serving it, read as the person who shared it. Only the entry
   * the grant names, and only at the path its draft is served at; null for
   * every other request, which is served as published.
   */
  async function entryDraftAnswer(
    segments: readonly string[],
    language: RequestLanguage,
    holder: ContentAddressHolder | null
  ): Promise<ContentAnswer | null> {
    const decision = pages.draft;
    if (typeof decision !== "function") return null;
    if (isPublic && !(await isDraftModeRequest())) return null;
    for (const collection of await entryCollectionsFor(holder)) {
      const grant = await entryGrantHere(
        decision,
        collection,
        segments,
        language,
        holder
      );
      if (grant === null) continue;
      // Placed as the published entry is, so its list's pages route alike:
      // the path's holder where it holds the entry (its address or its
      // list's space), else the address its draft is served at.
      const target = holder ?? {
        collection,
        id: grant.entryId,
        kind: "address" as const,
      };
      const place = entryPlaceOf(segments, target);
      if (place === null) return null;
      return await entryAnswer(target, place, language, async () =>
        grantedDraft(await entryDraftOf(collection, grant))
      );
    }
    return null;
  }

  /**
   * The collections whose entries a draft may be served for at a path: those
   * the site's templates draw, and the collection of the entry holding the
   * path, which a route that lists none still knows. Never a page's.
   */
  async function entryCollectionsFor(
    holder: ContentAddressHolder | null
  ): Promise<string[]> {
    const listed = (await config.addressCollections?.()) ?? [];
    const held = holder === null ? [] : [holder.collection];
    return [...new Set([...listed, ...held])].filter(
      collection => !pageCollections.has(collection)
    );
  }

  /**
   * The grant the gate answers for `collection` at this path, where it names
   * one entry and that entry is this path's: the path holds it (its address,
   * or its list's later pages), or its draft is served here (`at`). A grant
   * that says no path draws an entry only where the path holds it, so it
   * never draws an entry's draft anywhere else.
   */
  async function entryGrantHere(
    decision: DraftDecision,
    collection: string,
    segments: readonly string[],
    language: RequestLanguage,
    holder: ContentAddressHolder | null
  ): Promise<NamedGrant | null> {
    const grant = grantedEntryOf(
      await decision({
        collection,
        slug: segments.join("/"),
        ...(language.locale === undefined ? {} : { locale: language.locale }),
      }),
      language.locale
    );
    if (grant === null) return null;
    const holdsIt =
      holder !== null &&
      holder.collection === collection &&
      holder.id === grant.entryId;
    if (holdsIt) return grant;
    if (holder !== null || grant.at === undefined) return null;
    return (await isThisPath(grant.at, segments, language)) ? grant : null;
  }

  /**
   * The working draft of the entry a grant names, read as the pages route
   * reads a granted page (`resolveContent`, by the granted id, trusted for
   * the row and judged field by field as the person who shared it, in the
   * language the grant names), or null where it is gone or has no slug to
   * read it by.
   */
  async function entryDraftOf(
    collection: string,
    grant: NamedGrant
  ): Promise<ContentEntry | null> {
    const { locale } = grant;
    const route = entryRouteOf(collection);
    const slugField = route.slugField ?? "slug";
    const nextly = readerOf(pages);
    // The draft's own slug, which the read below confirms the entry by.
    const row: Record<string, unknown> | null = await nextly.findByID({
      collection,
      id: grant.entryId,
      draft: true,
      status: "all",
      depth: 0,
      overrideAccess: true,
      ...(locale === undefined ? {} : { locale }),
    });
    const slug = row?.[slugField];
    if (typeof slug !== "string") return null;
    return await resolveContent(collection, slug, {
      nextly,
      slugField,
      ...(locale === undefined ? {} : { locale }),
      draft: true,
      entryId: grant.entryId,
      depth: route.depth ?? 0,
      overrideAccess: true,
      callerOverrideAccess: false,
      trustedCollections: [collection],
      ...(grant.readAs === undefined
        ? {}
        : { draftFieldAccessAs: grant.readAs }),
    });
  }

  /**
   * The home page: the page holding the site's root in `locale`, or null
   * where none does. Only a route at the site's root has one: under a mount
   * (`/site`), the mount's own path is an ordinary address.
   */
  async function homeOf(
    locale: string | undefined
  ): Promise<ContentAddressHolder | null> {
    if (mountPath !== "") return null;
    const root = await holderOf(pathOf([]), locale);
    return root !== null &&
      root.kind === "address" &&
      pageCollections.has(root.collection)
      ? root
      : null;
  }

  /** What `segments` is served as in `language`, or null for not found. */
  async function answer(
    segments: readonly string[],
    language: RequestLanguage
  ): Promise<ContentAnswer | null> {
    // The address store's own answer to which paths it holds, asked of the
    // whole path a visitor requested, mount included: a reserved path, or a
    // segment URL resolution removes, is never looked up.
    const served = [...mountSegments, ...segments].join("/");
    if (slugToPath(served) === null) return null;
    if (segments.length === 0 && mountPath === "") {
      return await homeRootAnswer(language);
    }
    const holder = await holderOf(pathOf(segments), language.locale);
    if (holder !== null && pageCollections.has(holder.collection)) {
      return await pageAnswer(holder, segments, language);
    }
    // A page's draft holds no address, so a preview of one is asked of the
    // pages route's gate before any other holder is served: the preview
    // shows the page, and its publish is what a clash refuses.
    if (await draftGranted(segments, language, holder)) return { kind: "page" };
    // An entry's draft its preview link grants, at the path it is served at.
    const draft = await entryDraftAnswer(segments, language, holder);
    if (draft !== null) return draft;
    if (holder === null) return await firstListPage(segments, language);
    const place = entryPlaceOf(segments, holder);
    return place === null ? null : await entryAnswer(holder, place, language);
  }

  /**
   * What the home root of `language` is served as: the home page, drawn at
   * the root, while a page holds it; else the site's fallback where it gives
   * one; else not found.
   */
  async function homeRootAnswer(
    language: RequestLanguage
  ): Promise<ContentAnswer | null> {
    const home = await homeOf(language.locale);
    if (home !== null) {
      return { kind: "home", collection: home.collection, id: home.id };
    }
    return config.home?.fallback === undefined ? null : { kind: "fallback" };
  }

  /**
   * What a path a page holds is served as: the page, or, where the page is
   * the home page and this is its own address, a permanent redirect to its
   * language's home root, so the page has one address and every link to its
   * old one still lands. A preview of the page is served where it is asked
   * for: the redirect is the published page's, and the draft gate speaks for
   * the request that holds a preview.
   */
  async function pageAnswer(
    holder: ContentAddressHolder,
    segments: readonly string[],
    language: RequestLanguage
  ): Promise<ContentAnswer> {
    // Answered by the same read that found the holder, so a page's own
    // address costs no second lookup to learn it is not the homepage's.
    if (holder.home !== true || mountPath !== "") return { kind: "page" };
    if (await draftGranted(segments, language, holder)) return { kind: "page" };
    return {
      kind: "redirect",
      path: await servedAddress(pathOf([]), language),
    };
  }

  /**
   * What `segments` is served as where the store holds it for no one, when
   * it is the first page of a list under a second spelling (`…/page/1`):
   * no claim holds it, since a list's first page is its document's own
   * address and the list's space starts at page 2. So it is answered as the
   * document at that address answers it: a page by the pages route, which
   * redirects there, an entry by its list's own pages; anything else, or
   * any other path, is not found.
   */
  async function firstListPage(
    segments: readonly string[],
    language: RequestLanguage
  ): Promise<ContentAnswer | null> {
    const place = listPlaceOf(segments);
    if (place === null || place.page !== 1) return null;
    const holder = await holderOf(pathOf(place.segments), language.locale);
    if (holder === null || holder.kind === "space") return null;
    if (pageCollections.has(holder.collection)) return { kind: "page" };
    return await entryAnswer(holder, place, language);
  }

  /**
   * Whether the store gives the entry `holder` the later pages of its list
   * on the page at `segments`: one lookup of the list's second page, which
   * the store answers with the space's holder, as it answers every later
   * page. Until it does (a document is published among them, and the entry
   * waits for it), the entry's list is drawn unpaged.
   */
  async function holdsLaterPages(
    holder: ContentAddressHolder,
    segments: readonly string[],
    locale: string | undefined
  ): Promise<boolean> {
    const second = await holderOf(
      pathOf(listPageSegments(segments, 2)),
      locale
    );
    return (
      second?.kind === "space" &&
      second.collection === holder.collection &&
      second.id === holder.id
    );
  }

  /**
   * What `place`, held by a collection's entry, is served as: the entry
   * drawn with the design serving it, at its own address or on a page of its
   * list; or null for not found.
   */
  async function entryAnswer(
    holder: ContentAddressHolder,
    place: ListPlace,
    language: RequestLanguage,
    readEntry: () => Promise<ContentEntry | null> = async () =>
      await publicRead(holder.collection, holder.id, undefined, language.locale)
  ): Promise<ContentAnswer | null> {
    const template = await designOf(
      holder.collection,
      holder.id,
      language.locale
    );
    if (template === null) return null;
    // An entry the public may not read answers not found, as an unpublished
    // one does, so the answer never tells a visitor what access hides. Any
    // other failure throws: answered as not found, a fault would be cached as
    // a missing page.
    const entry = await readEntry().catch((error: unknown) => {
      if (isReadRefusal(error)) return null;
      throw error;
    });
    if (entry === null) return null;
    const route = entryRouteOf(holder.collection);
    // A later page's lookup was answered with the entry's space; its own
    // address, and the first page's second spelling, ask the store.
    const paged =
      holder.kind === "space" ||
      (await holdsLaterPages(holder, place.segments, language.locale));
    // The entry's own address in the request's language, which its list's
    // later pages extend.
    const first = await servedAddress(pathOf(place.segments), language);
    const drawn = drawnEntry(
      holder.collection,
      holder.id,
      entry,
      template,
      first
    );
    // The addresses of the entry's list pages, as this route serves them, so
    // the list's links name exactly the pages the store gives the entry, and
    // none while it gives the entry none: the list is then drawn unpaged.
    const context: RenderContext = {
      collection: holder.collection,
      slug: place.segments.join("/"),
      ...(language.locale === undefined ? {} : { locale: language.locale }),
      ...(paged
        ? {
            listPagePath: (page: number) =>
              page <= 1
                ? first
                : `${first === "/" ? "" : first}/${LIST_PAGE_SEGMENT}/${String(page)}`,
          }
        : {}),
    };
    if (place.page === undefined) {
      return { kind: "entry", route, entry: drawn, context };
    }
    if (!paged) return null;
    return await entryListPage(
      route,
      drawn,
      context,
      { segments: place.segments, page: place.page },
      language
    );
  }

  /**
   * The path `segments` (under this route's mount) is served at, as the
   * address store keys it: the mount, then each segment percent-encoded as
   * a request carries it. The path a lookup asks for, and the one an
   * entry's list links to and redirects to.
   */
  function pathOf(segments: readonly string[]): string {
    const own = segments.map(encodeURIComponent).join("/");
    return own === "" ? mountPath || "/" : `${mountPath}/${own}`;
  }

  /**
   * Page `page` of the list on an entry's page, drawn with the design
   * serving the entry, as a page's later pages are: counted as the list
   * itself counts, so the route serves exactly the pages the list's links
   * name. Page 1 under this spelling redirects to the entry's own address,
   * and a page past the last, or of a design that splits no list, answers
   * not found.
   */
  async function entryListPage(
    route: ContentRouteConfig<ReactElement>,
    entry: ContentEntry,
    context: RenderContext,
    place: { readonly segments: readonly string[]; readonly page: number },
    language: RequestLanguage
  ): Promise<ContentAnswer | null> {
    const { page } = place;
    const count = (await route.listPages?.(entry, context)) ?? null;
    if (count === null || page > count) return null;
    if (page === 1) {
      return {
        kind: "redirect",
        path: await servedAddress(pathOf(place.segments), language),
      };
    }
    return {
      kind: "entry",
      route,
      entry,
      context: { ...context, page, listPages: count },
    };
  }

  /**
   * The path a request names, its language (from a `[locale]` segment where
   * the route sits under one), and the params the pages route is handed; null
   * where the segment names none of the site's languages.
   */
  async function requestOf(args: ContentRouteArgs): Promise<{
    segments: string[];
    language: RequestLanguage;
    params: { slug: string[]; locale?: string };
  } | null> {
    const params = await args.params;
    const segments = params.slug ?? [];
    const language = await requestLanguage(
      params.locale,
      pages.locale,
      pages.nextly === undefined
        ? undefined
        : () => Promise.resolve(pages.nextly)
    );
    if (language === null) return null;
    return {
      segments,
      language,
      params: {
        slug: segments,
        ...(params.locale === undefined ? {} : { locale: params.locale }),
      },
    };
  }

  /**
   * What `segments` is served as in `language`, or null for not found,
   * including where a language read before Nextly had started turns out,
   * once the lookup has started it, not to be one of the site's.
   */
  async function answered(
    segments: readonly string[],
    language: RequestLanguage
  ): Promise<ContentAnswer | null> {
    const found = await answer(segments, language);
    return (await confirmedLanguage(language)) ? found : null;
  }

  /**
   * What a request is served as, with its path, language and params; not
   * found, through the route's handler, where it names nothing the route
   * serves. The page and its head ask alike: a crawler is answered once its
   * head is ready, so the head answering not found is what gives it a 404
   * rather than a 200 carrying a not-found body.
   */
  async function servedFor(args: ContentRouteArgs): Promise<{
    found: ContentAnswer;
    segments: string[];
    language: RequestLanguage;
    params: { slug: string[]; locale?: string };
  }> {
    const request = await requestOf(args);
    if (request === null) return await contentNotFound(notFound);
    const found = await answered(request.segments, request.language);
    if (found === null) return await contentNotFound(notFound);
    return { ...request, found };
  }

  /**
   * The home page `found` names, read as the pages route reads a page and
   * drawn at its language's home root, with what drawing it there needs: the
   * pages route's own render over the page's collection, and a context
   * naming the root as the page's address, so its canonical link and its
   * structured data say the root rather than its own address. Null where the
   * public may not read it now: unpublished, which keeps it the home page and
   * leaves the root to the fallback.
   *
   * Found by id in the store and read by its slug, through the same read the
   * pages route makes (`resolveContent`, at the route's posture, depth and
   * tags), so the page drawn at the root is the page drawn at its own
   * address: its Layout, its fields and its cache tags alike. Its slug is
   * read at the route's posture too ({@link homeSlugOf}), so a page the
   * route serves at its own address is served at the root.
   */
  async function homeDrawn(
    found: { readonly collection: string; readonly id: string },
    language: RequestLanguage
  ): Promise<{
    readonly route: ContentRouteConfig<ReactElement>;
    readonly entry: ContentEntry;
    readonly context: RenderContext;
    readonly address: string;
  } | null> {
    const route = homeRouteOf(found.collection);
    const slugField = route.slugField ?? "slug";
    const slug = await homeSlugOf(found, slugField, language.locale);
    if (slug === null) return null;
    const entry = await resolveContent(
      found.collection,
      slug,
      homeReadOptions(route, slugField, language.locale, isPublic)
    );
    // Matched again by id: a slug is the store's way in, the id is the page.
    if (entry === null || String(entry.id) !== found.id) return null;
    const address = await servedAddress(pathOf([]), language);
    return {
      route,
      entry,
      context: {
        collection: found.collection,
        // The page drawn as the root's: an empty slug is the address `/`.
        slug: "",
        ...(language.locale === undefined ? {} : { locale: language.locale }),
        ...(route.listPages === undefined
          ? {}
          : {
              listPagePath: await homeListPagePath(slug, address, language),
            }),
      },
      address,
    };
  }

  /**
   * The addresses of the home page's list pages: the first is the root it
   * is drawn at, and the later ones are under the page's own address
   * (`<own>/page/<n>`), the space the store gives the page and the pages
   * route serves, as they are for any page. Under the root they would name
   * addresses no claim holds.
   */
  async function homeListPagePath(
    slug: string,
    root: string,
    language: RequestLanguage
  ): Promise<(page: number) => string> {
    const own = await servedAddress(pathOf(slug.split("/")), language);
    return page =>
      page <= 1
        ? root
        : `${own === "/" ? "" : own}/${LIST_PAGE_SEGMENT}/${String(page)}`;
  }

  /**
   * The home page's slug, read as the pages route reads a page: on a public
   * route trusted and published only, as it reads every page whatever the
   * anonymous API may see, cached under the collection's tags; on an
   * access-enforced one as the visitor. Null where it is not published, or
   * the visitor may not read it.
   */
  async function homeSlugOf(
    found: { readonly collection: string; readonly id: string },
    slugField: string,
    locale: string | undefined
  ): Promise<string | null> {
    if (!isPublic) {
      const listed = await publicRead(
        found.collection,
        found.id,
        ["id", slugField],
        locale
      ).catch((error: unknown) => {
        if (isReadRefusal(error)) return null;
        throw error;
      });
      const slug = listed?.[slugField];
      return typeof slug === "string" ? slug : null;
    }
    const read = async (): Promise<string | null> => {
      const { items } = await readerOf(pagesConfig).find({
        collection: found.collection,
        where: { id: { equals: found.id } },
        select: { id: true, [slugField]: true },
        status: "published",
        overrideAccess: true,
        depth: 0,
        limit: 1,
        ...(locale === undefined ? {} : { locale }),
      });
      const row = (items as Readonly<Record<string, unknown>>[]).find(
        item => String(item.id) === found.id
      );
      const slug = row?.[slugField];
      return typeof slug === "string" ? slug : null;
    };
    return await cachedFind(read, {
      tags: nextlyTags(found.collection),
      keyParts: [
        "nextly-content-home-slug",
        pagesConfig.cacheScope ?? "",
        locale ?? "",
        found.collection,
        found.id,
      ],
      revalidate: await releaseBoundedRevalidate(pagesConfig.revalidate),
    });
  }

  /** The pages route's render over `collection`, drawing the home page. */
  const homeRoutes = new Map<string, ContentRouteConfig<ReactElement>>();
  function homeRouteOf(collection: string): ContentRouteConfig<ReactElement> {
    let route = homeRoutes.get(collection);
    if (route === undefined) {
      // Narrowed to the homepage's collection for its read, while what it
      // embeds keeps the route's own trust: the public route's default is
      // every collection it serves, as the pages route under it trusts.
      const trusted =
        pagesConfig.trustedCollections ??
        (isPublic ? pagesConfig.collections : undefined);
      route = blocksRouteConfig(
        {
          ...pagesConfig,
          collections: [collection],
          ...(trusted === undefined ? {} : { trustedCollections: trusted }),
        },
        isPublic
      );
      homeRoutes.set(collection, route);
    }
    return route;
  }

  /** The head of the site's fallback for the home root. */
  async function fallbackMetadata(): Promise<Metadata> {
    const metadata = config.home?.metadata;
    if (metadata === undefined) return {};
    return typeof metadata === "function" ? await metadata() : metadata;
  }

  /** The site's fallback for the home root, or not found where it has none. */
  async function fallbackPage(): Promise<ReactElement> {
    const fallback = config.home?.fallback;
    if (fallback === undefined) return await contentNotFound(notFound);
    return await fallback();
  }

  async function ContentPage(args: ContentRouteArgs): Promise<ReactElement> {
    const { found, segments, language, params } = await servedFor(args);
    if (found.kind === "page") {
      return await pagesRoute.ContentPage({ params });
    }
    if (found.kind === "redirect") return await contentRedirect(found.path);
    if (found.kind === "fallback") return await fallbackPage();
    if (found.kind === "home") {
      const drawn = await homeDrawn(found, language);
      if (drawn === null) return await fallbackPage();
      const homeData = await contentPageStructuredData(
        drawn.route,
        drawn.entry,
        drawn.context,
        drawn.address
      );
      return await drawn.route.render(
        drawn.entry,
        homeData === undefined
          ? drawn.context
          : { ...drawn.context, structuredData: homeData }
      );
    }
    // An entry is served here rather than by a content route, so its
    // structured data is asked as its head is (`generateMetadata` below),
    // at the address it was served at, and handed to the render as a
    // content route hands it.
    const structuredData = await contentPageStructuredData(
      found.route,
      found.entry,
      found.context,
      await servedAddress(pathOf(segments), language)
    );
    return await found.route.render(
      found.entry,
      structuredData === undefined
        ? found.context
        : { ...found.context, structuredData }
    );
  }

  async function generateMetadata(args: ContentRouteArgs): Promise<Metadata> {
    // Not found here as in the page (`servedFor`).
    const { found, segments, language, params } = await servedFor(args);
    // A redirect's metadata is never read: the page answers with it.
    if (found.kind === "redirect") return {};
    if (found.kind === "page") {
      return await pagesRoute.generateMetadata({ params });
    }
    if (found.kind === "fallback") return await fallbackMetadata();
    if (found.kind === "home") {
      const drawn = await homeDrawn(found, language);
      // Unpublished: the fallback's head, or not found where there is none,
      // as the page answers.
      if (drawn === null) {
        if (config.home?.fallback === undefined) {
          return await contentNotFound(notFound);
        }
        return await fallbackMetadata();
      }
      return await contentPageMetadata(
        drawn.route,
        drawn.entry,
        drawn.context,
        drawn.address
      );
    }
    // Asked as the pages route asks for a page, so an entry served here gets
    // the page-metadata provider's answer, told the address it was served at.
    return await contentPageMetadata(
      found.route,
      found.entry,
      found.context,
      await servedAddress(pathOf(segments), language)
    );
  }

  async function generateStaticParams(
    args?: ContentStaticParamsArgs
  ): Promise<Array<{ slug: string[] }>> {
    // The pages' own params, as the pages route builds them: its pages and
    // their lists' later pages, which the store holds as one space each and
    // cannot enumerate. Under a `[locale]` segment, in the language its
    // layout hands here.
    const own = (await pagesRoute.generateStaticParams?.(args)) ?? [];
    // A non-positive limit pre-renders nothing more, the root included.
    const limit = pages.staticParamsLimit ?? 1000;
    if (limit <= 0) return own;
    const language = await requestLanguage(
      (await args?.params)?.locale,
      pages.locale,
      pages.nextly === undefined
        ? undefined
        : () => Promise.resolve(pages.nextly)
    );
    if (language === null) return own;
    const listed = new Set(own.map(param => param.slug.join("/")));
    // The home root, where it draws something: the home page, or the site's
    // fallback while there is none. Asked before the entries' addresses, so
    // a site listing none of them still builds its home page.
    const root =
      mountPath !== "" ||
      listed.has("") ||
      (config.home?.fallback === undefined &&
        (await homeOf(language.locale)) === null)
        ? []
        : [{ slug: [] as string[] }];
    listed.add("");
    const held =
      config.addresses === undefined
        ? []
        : await config.addresses(language.locale, limit, mountSegments);
    // A language read before Nextly had started builds none of its own
    // addresses if it is not one of the site's.
    if (!(await confirmedLanguage(language))) return own;
    // Then the entries' addresses under this route's mount, as the route
    // serves them, each listed once.
    const entries = held.flatMap(segments => {
      if (!mountSegments.every((part, at) => segments[at] === part)) return [];
      const slug = segments.slice(mountSegments.length);
      const key = slug.join("/");
      if (listed.has(key)) return [];
      listed.add(key);
      return [{ slug }];
    });
    return [...own, ...root, ...entries];
  }

  return { ContentPage, generateMetadata, generateStaticParams };
}

/**
 * What one entry's page says about itself through its blocks: the title,
 * description and image a Page Builder route hands a page-metadata provider
 * as the page's design level, asked outside a route.
 *
 * Worked out by the route's own derivation, so an admin screen or a check
 * that asks reads the same values the published page is answered with:
 * `field` names the entry's own blocks field a page draws, or `document` is
 * the design drawing the entry (its collection's template, or its own
 * design), as `createContentPage` draws one. The page is read as an
 * access-enforced route reads it, through `config.nextly`.
 *
 * @experimental Settles with the page-metadata contract.
 */
export async function designMetadataFor(args: {
  readonly config: Omit<BlocksPageConfig, "collections" | "field">;
  readonly collection: string;
  readonly entry: ContentEntry;
  readonly locale?: string;
  readonly field?: string;
  readonly document?: unknown;
}): Promise<PageMetadataValues> {
  const drawsDesign = args.document !== undefined;
  const field = drawsDesign ? TEMPLATE_DOCUMENT_KEY : args.field;
  if (field === undefined) return {};
  const route = blocksRouteConfig(
    { ...args.config, collections: [args.collection], field },
    false
  );
  // The design handed to the shared derivation under the key no field can
  // take, as the content route hands an entry's design to its render.
  const entry = drawsDesign
    ? { ...args.entry, [TEMPLATE_DOCUMENT_KEY]: args.document }
    : args.entry;
  const slug = args.entry.slug;
  return (
    (await route.derivedMetadata?.(entry, {
      collection: args.collection,
      slug: typeof slug === "string" ? slug : "",
      ...(args.locale === undefined ? {} : { locale: args.locale }),
    })) ?? {}
  );
}
