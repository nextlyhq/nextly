/**
 * The pages the site lists for search engines, each decided from its one
 * answer: the outputs that list addresses (the sitemap, and `llms.txt`) read
 * them here, so none decides inclusion beside the page's head.
 *
 * A page is listed where its answer lets search engines index it and its
 * canonical is its own declared address, and only where the address record
 * says the page holds that address. A page whose address another page holds,
 * or that no page holds yet, is left out and returned as a problem instead.
 *
 * On a site with several languages, each version of a page is listed in its
 * own right, in every language the record says the page is published in,
 * and carries the page's language links.
 *
 * Every page is read as the system, published versions only: a working draft
 * changes nothing listed until it is published.
 *
 * @module outputs/listing
 */
import {
  publicAddressOf,
  publicAddressesOf,
  withSiteRootsRead,
  type AddressHolder,
  type PageMetadataImage,
  type PublicAddress,
  type PluginContext,
  type PublicAddressType,
} from "@nextlyhq/plugin-sdk";

import {
  addressHolders,
  withAddressHolders,
} from "../address-record/participant";
import { codePages, heldByDocuments } from "../code-pages/answers";
import { codePagesSlug } from "../code-pages/collection";
import type { CodeRoute, ReadCodeRoutes } from "../code-pages/routes";
import { lastChangedOf } from "../content-dates/last-changed";
import { readContentDates, readContentDatesOf } from "../content-dates/store";
import { languageLinks } from "../languages/links";
import {
  absolute,
  documentsIn,
  heldLanguages,
  heldLanguagesOf,
  holderKeyOf,
  onceEach,
  otherLanguages,
  resolveIn,
  servedAt,
  singleIn,
  standingOf,
  type HeldLanguages,
} from "../languages/versions";
import { singleKey } from "../problems/page-types";
import type { SeoAnswer } from "../resolver/order";
import type { ReadRules } from "../resolver/provider";
import { isSeoOff } from "../settings/seo-off";
import { publishedWhere } from "../sitemap";
import { mappedImageOf } from "../structured-data/graph";
import type { ReadStructuredDataRules } from "../structured-data/rules";

import type { SitemapPage } from "./sitemap-files";

/** A listed page, and which document it is. */
export interface ListedPage extends SitemapPage {
  holder: AddressHolder;
  /** The page's own address, from the site's root. */
  path: string;
  /** The language this version of the page is in, as the site spells it. */
  language: string;
}

/**
 * A page left out although it would be listed: its address is held by
 * another page (`held-by-another`, naming it), or by none yet
 * (`not-recorded`, until the record catches up).
 */
export interface ListingProblem {
  kind: "held-by-another" | "not-recorded";
  holder: AddressHolder;
  path: string;
  /** The language of the version left out. */
  language: string;
  heldBy?: AddressHolder;
}

/**
 * The SEO plugin's `listedPages` service: the pages the site lists, made
 * absolute against `origin`, and the pages left out as problems.
 */
export interface ListedPagesService {
  list(
    origin: string
  ): Promise<{ pages: ListedPage[]; problems: ListingProblem[] }>;
}

/** What the listing reads with. */
export interface ListingOptions {
  /** The site's origin, every listed address made absolute against it. */
  origin: string;
  /** The site's rules, as the page's head reads them. */
  readRules?: ReadRules;
  /**
   * Structured data's rules, where a content type maps a field its pages'
   * structured data reads an image from: that image is listed too.
   */
  readStructuredDataRules?: ReadStructuredDataRules;
  /** Only these collections, where given; Singles are listed either way. */
  collections?: readonly string[];
  /**
   * The pages the site's routes render from their own code. Each whose
   * route calls the plugin's metadata function is listed as an entry is,
   * from the same answer as its head; the others are not, since nothing
   * here would reach their head and the two could disagree.
   */
  codeRoutes?: ReadCodeRoutes;
  /**
   * Stop once at least this many pages are listed, where given: a reader
   * that shows only the first pages reads no more of the site than that.
   */
  limit?: number;
}

/** How many documents one read takes. */
const PAGE_SIZE = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One document of a type, with the key its address is held under. */
export interface Candidate {
  type: PublicAddressType;
  holder: AddressHolder;
  document: Record<string, unknown>;
}

/**
 * The language the listed pages are read in, as the address record keys it:
 * core's answer, the site's default language.
 */
function recordLanguage(ctx: PluginContext): Promise<string> {
  return ctx.publicAddresses.defaultLanguage();
}

/** A Single's page, where it has a published one; null where it has none. */
async function singleCandidate(
  type: PublicAddressType
): Promise<Candidate | null> {
  const document = await singleIn(type.slug, undefined);
  if (document === null) return null;
  const holder = { collection: `single:${type.slug}`, id: String(document.id) };
  return { type, holder, document };
}

/** A Single's page, where it has a published one. */
async function* singlePages(
  type: PublicAddressType
): AsyncGenerator<Candidate[]> {
  const candidate = await singleCandidate(type);
  if (candidate !== null) yield [candidate];
}

/**
 * The pages of a run of Singles, as one batch: each Single's document is
 * read at once, since each is a type of its own with no read shared, and
 * the batch is listed with one read of the record for them all.
 */
async function* singlesPages(
  types: readonly PublicAddressType[]
): AsyncGenerator<Candidate[]> {
  const found = await Promise.all(types.map(singleCandidate));
  const batch = found.filter(
    (candidate): candidate is Candidate => candidate !== null
  );
  if (batch.length > 0) yield batch;
}

/** A collection's published pages, a read at a time. */
async function* collectionPages(
  ctx: PluginContext,
  type: PublicAddressType
): AsyncGenerator<Candidate[]> {
  const where = await publishedWhere(ctx.services, type.slug);
  for (let page = 1; ; page++) {
    const result = await ctx.services.collections.listEntries(
      type.slug,
      {
        where,
        // Images populated, so a page's own is read with it, not looked up.
        depth: 1,
        // Stable, so consecutive pages neither overlap nor skip a row.
        sort: { field: "id", direction: "asc" },
        pagination: { limit: PAGE_SIZE, page },
      },
      { as: "system" }
    );
    yield (result.data as unknown[]).filter(isRecord).map(document => ({
      type,
      holder: { collection: type.slug, id: String(document.id) },
      document,
    }));
    if (!result.pagination.hasMore) return;
  }
}

/** Whether `type` is one the listing covers: public, and not narrowed away. */
async function covered(
  type: PublicAddressType,
  options: ListingOptions,
  language: string,
  rules: { readonly typesWithSeoOff?: readonly string[] } | undefined
): Promise<boolean> {
  // A type whose SEO is switched off lists none of its pages, in the full
  // listing and in a lookup of one page (a plain-text copy) alike, though
  // they keep their addresses.
  const key = type.kind === "single" ? singleKey(type.slug) : type.slug;
  if (rules !== undefined && isSeoOff(rules, key)) return false;
  const narrowedAway =
    type.kind === "collection" &&
    options.collections !== undefined &&
    !options.collections.includes(type.slug);
  // A type that declares no address has no page to list, asked in the
  // language the record keeps addresses in, as a page's own is.
  return (
    !narrowedAway &&
    (await publicAddressOf(type, undefined, language)).status !== "none"
  );
}

/** The types the listing covers, in the site's order of types. */
async function coveredTypes(
  ctx: PluginContext,
  options: ListingOptions
): Promise<PublicAddressType[]> {
  // Read once for every type: which types' SEO is switched off.
  const language = await recordLanguage(ctx);
  const rules = await options.readRules?.(ctx, language);
  const types: PublicAddressType[] = [];
  for (const type of await ctx.publicAddresses.types()) {
    if (await covered(type, options, language, rules)) types.push(type);
  }
  return types;
}

/** Every page of the site that may be listed, a read at a time, one type to a read. */
export async function* candidates(
  ctx: PluginContext,
  options: ListingOptions
): AsyncGenerator<Candidate[]> {
  for (const type of await coveredTypes(ctx, options)) {
    yield* type.kind === "single"
      ? singlePages(type)
      : collectionPages(ctx, type);
  }
}

/**
 * A part of the listing read apart from the rest: one collection's pages,
 * or a run of Singles next to each other in the site's order of types,
 * listed together so the record is read once for the run, not once a
 * Single.
 */
type ListingPart =
  | { kind: "collection"; type: PublicAddressType }
  | { kind: "singles"; types: PublicAddressType[] };

/** `types`, in their order, as the parts the listing reads them in. */
function partsOf(types: readonly PublicAddressType[]): ListingPart[] {
  const parts: ListingPart[] = [];
  for (const type of types) {
    const last = parts[parts.length - 1];
    if (type.kind !== "single") parts.push({ kind: "collection", type });
    else if (last?.kind === "singles") last.types.push(type);
    else parts.push({ kind: "singles", types: [type] });
  }
  return parts;
}

/**
 * The pages of `part`, a read at a time: a run of Singles read `together`
 * as one batch, else a Single at a time, so a listing that stops short
 * reads no Single past where it stops.
 */
async function* batchesOf(
  ctx: PluginContext,
  part: ListingPart,
  together: boolean
): AsyncGenerator<Candidate[]> {
  if (part.kind === "collection") {
    yield* collectionPages(ctx, part.type);
  } else if (together) {
    yield* singlesPages(part.types);
  } else {
    for (const type of part.types) yield* singlePages(type);
  }
}

/**
 * A version left out because it does not hold its own address in its
 * language: which page holds it instead, where one does.
 */
async function problemOf(
  ctx: PluginContext,
  holder: AddressHolder,
  path: string,
  language: string
): Promise<ListingProblem> {
  const heldBy = (await addressHolders(ctx, path, language)).find(
    other => other.collection !== holder.collection || other.id !== holder.id
  );
  const page = { collection: holder.collection, id: holder.id };
  return heldBy === undefined
    ? { kind: "not-recorded", holder: page, path, language }
    : { kind: "held-by-another", holder: page, path, language, heldBy };
}

/** What a listing finds: the pages it lists, and the problems that left any out. */
export interface Found {
  pages: ListedPage[];
  problems: ListingProblem[];
}

/**
 * `parts` appended to `found`, in their order, an item at a time: a part
 * holds every page of its type, and spread into one call a large type's
 * pages would pass more arguments than a call may take.
 */
export function joinParts(found: Found, parts: readonly Found[]): void {
  for (const part of parts) {
    for (const page of part.pages) found.pages.push(page);
    for (const problem of part.problems) found.problems.push(problem);
  }
}

/**
 * Every part of `parts` listed into `found`, read at once, each into its
 * own list, the lists joined in the parts' order: the listing a part at a
 * time would give, in the time its slowest part takes, not all of theirs
 * added up.
 */
async function listAtOnce(
  ctx: PluginContext,
  parts: readonly ListingPart[],
  reading: ListingOptions & { language: string },
  found: Found
): Promise<void> {
  const listed = await Promise.all(
    parts.map(async part => {
      const into: Found = { pages: [], problems: [] };
      for await (const batch of batchesOf(ctx, part, true)) {
        await listBatch(ctx, batch, reading, into);
      }
      return into;
    })
  );
  joinParts(found, listed);
}

/**
 * The parts of `parts` listed into `found` a part at a time, until at least
 * `limit` pages are: a listing stopped short reads nothing past it.
 */
async function listUntil(
  ctx: PluginContext,
  parts: readonly ListingPart[],
  reading: ListingOptions & { language: string },
  found: Found,
  limit: number
): Promise<void> {
  for (const part of parts) {
    for await (const batch of batchesOf(ctx, part, false)) {
      await listBatch(ctx, batch, reading, found);
      if (found.pages.length >= limit) return;
    }
  }
}

/**
 * The site's listable pages, in type order, then by id, then by language,
 * the default language first, and the versions left out because they do
 * not hold their own address: one whose answer has no canonical although
 * its type declares it an address, or one the record does not give the
 * address it is listed at.
 */
export async function listPages(
  ctx: PluginContext,
  options: ListingOptions
): Promise<{ pages: ListedPage[]; problems: ListingProblem[] }> {
  const found = { pages: [] as ListedPage[], problems: [] as ListingProblem[] };
  const language = await recordLanguage(ctx);
  // The site's rules are read once per language for the whole listing, not
  // once a page; nothing is kept past it, so the next listing reads afresh.
  const readRules =
    options.readRules === undefined ? undefined : onceEach(options.readRules);
  const readStructuredDataRules =
    options.readStructuredDataRules === undefined
      ? undefined
      : onceEach(options.readStructuredDataRules);
  const reading = {
    ...options,
    language,
    ...(readRules === undefined ? {} : { readRules }),
    ...(readStructuredDataRules === undefined
      ? {}
      : { readStructuredDataRules }),
  };
  const parts = partsOf(await coveredTypes(ctx, reading));
  await (options.limit === undefined
    ? listAtOnce(ctx, parts, reading, found)
    : listUntil(ctx, parts, reading, found, options.limit));
  // Read only where a limit still leaves room for them.
  const room =
    options.limit === undefined || found.pages.length < options.limit;
  if (options.codeRoutes !== undefined && room) {
    await listCodePages(
      ctx,
      await options.codeRoutes(ctx),
      { origin: options.origin, language, readRules },
      found
    );
  }
  return found;
}

/**
 * Whether the route serving a page built in code calls the metadata
 * function: its call is recorded, or the page is declared to: by a route
 * wrapped in `seoStaticParams`, which counts before it renders, since the
 * build may list it first; by the build being served, which recorded it as
 * it rendered; or by the plugin's `codeAddresses`. The one answer the
 * sitemap and the Pages screen give.
 */
export function callsMetadata(
  route: CodeRoute,
  row: { connected?: boolean } | undefined
): boolean {
  return row?.connected === true || route.declared === true;
}

/**
 * The pages built in code whose route calls the metadata function, listed
 * into `found` in the site's language where their answer lets search
 * engines index them at their own address. An address an entry already
 * holds is the entry's.
 */
async function listCodePages(
  ctx: PluginContext,
  routes: readonly CodeRoute[],
  options: { origin: string; language: string; readRules?: ReadRules },
  found: { pages: ListedPage[]; problems: ListingProblem[] }
): Promise<void> {
  const connected = await codePages(ctx, routes, options.readRules);
  const siteImage = await siteImageIn(ctx, options.readRules, options.language);
  // Who holds each address, read once per language for every connected one.
  const held = await heldByDocuments(
    ctx,
    connected.flatMap(({ route, row }) =>
      callsMetadata(route, row) ? [route.path] : []
    ),
    options.origin
  );
  for (const { route, row, answer } of connected) {
    if (!callsMetadata(route, row)) continue;
    // An entry holds it in its language, hidden from search or not: the
    // address is the entry's.
    if (held.has(route.path)) continue;
    const at = standingOf(answer, options.origin, route.path);
    if (at === null || at === "lost") continue;
    found.pages.push({
      loc: at.loc,
      path: route.path,
      language: options.language,
      // A declared page not recorded yet is known by its address alone.
      holder: { collection: codePagesSlug(ctx), id: row?.id ?? route.path },
      images: ownImages(
        answer,
        options.origin,
        siteImage === undefined ? {} : { siteImage }
      ),
      // Only the date its route states: a page built in code is never given
      // the time it was built or asked for.
      ...(row?.lastModified === undefined
        ? {}
        : { lastModified: row.lastModified }),
    });
  }
}

/** Each page's versions that stand for themselves, by its key (`holderKeyOf`). */
type Standing = Map<string, ListedPage[]>;

/**
 * The documents of `candidates` as `language` serves them, by each page's
 * key (`holderKeyOf`): one read for each type among them, the types read at
 * once.
 */
async function documentsOfIn(
  ctx: PluginContext,
  candidates: readonly Candidate[],
  language: string
): Promise<Map<string, Record<string, unknown>>> {
  const byType = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const list = byType.get(candidate.holder.collection) ?? [];
    list.push(candidate);
    byType.set(candidate.holder.collection, list);
  }
  const found = new Map<string, Record<string, unknown>>();
  const read = await Promise.all(
    [...byType].map(async ([collection, list]) => ({
      collection,
      documents: await documentsIn(
        ctx,
        list[0]?.type ?? { kind: "collection", slug: collection },
        list.map(candidate => candidate.holder.id),
        language
      ),
    }))
  );
  for (const { collection, documents } of read) {
    for (const [id, document] of documents) {
      found.set(holderKeyOf({ collection, id }), document);
    }
  }
  return found;
}

/**
 * `problems`, found for `batch`, a type at a time in the order the batch
 * holds its types; within a type, in the order they were found (a stable
 * sort).
 */
function inTypeOrder(
  batch: readonly Candidate[],
  problems: ListingProblem[]
): ListingProblem[] {
  const typeOrder = new Map<string, number>();
  for (const { holder } of batch) {
    if (!typeOrder.has(holder.collection)) {
      typeOrder.set(holder.collection, typeOrder.size);
    }
  }
  return problems.sort(
    (a, b) =>
      (typeOrder.get(a.holder.collection) ?? 0) -
      (typeOrder.get(b.holder.collection) ?? 0)
  );
}

/**
 * One read's pages, of one type or a run of Singles, listed into `found` in
 * every language each is published in: the record read once for the whole
 * batch, in every language, and each other language's documents read once
 * a type. Each version carries the language links of its page, built from
 * every version that stands for itself, those on another of the site's
 * addresses included, so each names all the others. Its problems are given
 * a type at a time, each type's in the order its languages were read, as
 * they would be were each type its own batch.
 */
async function listBatch(
  ctx: PluginContext,
  batch: readonly Candidate[],
  options: ListingOptions & { language: string },
  found: { pages: ListedPage[]; problems: ListingProblem[] }
): Promise<void> {
  if (batch.length === 0) return;
  const held = await heldLanguagesOf(
    ctx,
    batch.map(candidate => candidate.holder)
  );
  const standing: Standing = new Map();
  const problems: ListingProblem[] = [];
  await listIn(
    ctx,
    batch,
    options.language,
    held,
    options,
    { problems },
    standing
  );
  for (const language of otherLanguages(held.values(), options.language)) {
    // Only the pages the record says are published in it: a page read in a
    // language it has no published version in is served another's values.
    const asked = batch.filter(
      candidate =>
        held.get(holderKeyOf(candidate.holder))?.has(language) === true
    );
    const documents = await documentsOfIn(ctx, asked, language);
    const versions = asked.flatMap(candidate => {
      const document = documents.get(holderKeyOf(candidate.holder));
      return document === undefined ? [] : [{ ...candidate, document }];
    });
    await listIn(
      ctx,
      versions,
      language,
      held,
      options,
      { problems },
      standing
    );
  }
  for (const problem of inTypeOrder(batch, problems)) {
    found.problems.push(problem);
  }
  const site = new URL(options.origin).origin;
  for (const candidate of batch) {
    const versions = standing.get(holderKeyOf(candidate.holder)) ?? [];
    const { links } = languageLinks(
      versions.map(page => ({ language: page.language, href: page.loc })),
      options.language
    );
    for (const page of versions) {
      // A version on another of the site's addresses, such as a language's
      // own domain, is listed in that address's sitemap: a sitemap lists its
      // own origin's pages alone. It is still one of the links of the rest.
      if (new URL(page.loc).origin !== site) continue;
      found.pages.push(
        links.length > 0 ? { ...page, alternates: links } : page
      );
    }
  }
}

/**
 * The public address of each of `candidates` in `language`, in their order:
 * one read for each type among them, so what a type's entries share (its
 * declaration, the entry served at the home root) is read once for the
 * batch, never once a page.
 */
async function addressesOf(
  candidates: readonly Candidate[],
  language: string
): Promise<PublicAddress[]> {
  const byType = new Map<string, number[]>();
  for (const [at, { type }] of candidates.entries()) {
    const key = `${type.kind}:${type.slug}`;
    const list = byType.get(key) ?? [];
    list.push(at);
    byType.set(key, list);
  }
  const owns: PublicAddress[] = candidates.map(() => ({
    status: "unavailable",
  }));
  await Promise.all(
    [...byType.values()].map(async positions => {
      const first = candidates[positions[0] ?? 0];
      if (first === undefined) return;
      const answers = await publicAddressesOf(
        first.type,
        positions.map(at => candidates[at]?.document ?? {}),
        language
      );
      for (const [index, at] of positions.entries()) {
        owns[at] = answers[index] ?? { status: "unavailable" };
      }
    })
  );
  return owns;
}

/**
 * The versions of `candidates` in `language`, each read in it: those that
 * stand for themselves and hold their address there into `standing`, and a
 * problem for each that would be listed but does not hold its address. Who
 * holds each version's own address is read once for them all.
 */
async function listIn(
  ctx: PluginContext,
  candidates: readonly Candidate[],
  language: string,
  held: ReadonlyMap<string, HeldLanguages>,
  options: ListingOptions,
  found: { problems: ListingProblem[] },
  standing: Standing
): Promise<void> {
  // Asked in the language the record keeps it in, so the address compared
  // with the record is the one the record was made from.
  const owns = await addressesOf(candidates, language);
  const paths = owns.flatMap(own =>
    own.status === "resolved" ? [own.path] : []
  );
  // When each page's content last changed in this language: one read for
  // the batch.
  const dates = await contentDatesOf(ctx, candidates, language);
  // Each page's head is read through the resolver, which asks its address
  // one page at a time: the entry served at the home root is read once for
  // them all.
  await withAddressHolders(ctx, language, paths, () =>
    withSiteRootsRead(async () => {
      for (const [at, candidate] of candidates.entries()) {
        const own = owns[at];
        const outcome =
          own === undefined
            ? null
            : await listed(
                ctx,
                candidate,
                own,
                language,
                options,
                dates.get(holderKeyOf(candidate.holder))
              );
        if (outcome === null) continue;
        const { holder, path } =
          "lost" in outcome ? outcome.lost : outcome.page;
        const key = holderKeyOf(holder);
        const holds = held.get(key)?.get(language)?.has(path) === true;
        if ("page" in outcome && holds) {
          const versions = standing.get(key) ?? [];
          versions.push(outcome.page);
          standing.set(key, versions);
        } else {
          found.problems.push(await problemOf(ctx, holder, path, language));
        }
      }
    })
  );
}

/**
 * The page's own images as absolute addresses, each once: its share image,
 * and the image its structured data reads from a mapped field. Never the
 * site's default share image, whichever level names it: a route handing its
 * page the site's card, or a page set to it, is no image of the page's own.
 */
function ownImages(
  answer: SeoAnswer,
  origin: string,
  also: { siteImage?: string; mapped?: PageMetadataImage }
): string[] {
  const site =
    also.siteImage === undefined ? null : absolute(also.siteImage, origin);
  // A card the plugin cut from the page's picture is listed as the picture
  // itself: the page's own image, at the address the page shows it at.
  const share =
    answer.image?.from === "site"
      ? undefined
      : (answer.image?.madeFrom ?? answer.image?.value);
  const urls = [share, also.mapped].map(image =>
    image === undefined ? null : absolute(image.url, origin)
  );
  return [
    ...new Set(
      urls.filter((url): url is string => url !== null && url !== site)
    ),
  ];
}

/** The site's default share image in `language`, where its rules name one. */
async function siteImageIn(
  ctx: PluginContext,
  readRules: ReadRules | undefined,
  language: string
): Promise<string | undefined> {
  return (await readRules?.(ctx, language))?.image?.url;
}

/** The images `candidate` is listed with in `language`, from its `answer`. */
async function entryImages(
  ctx: PluginContext,
  candidate: Candidate,
  answer: SeoAnswer,
  language: string,
  options: ListingOptions
): Promise<string[]> {
  const { type, document } = candidate;
  const rules = await options.readStructuredDataRules?.(ctx, language);
  const key = type.kind === "single" ? singleKey(type.slug) : type.slug;
  const mapped =
    rules === undefined
      ? undefined
      : await mappedImageOf(ctx, key, document, rules);
  const siteImage = await siteImageIn(ctx, options.readRules, language);
  return ownImages(answer, options.origin, {
    ...(siteImage === undefined ? {} : { siteImage }),
    ...(mapped === undefined ? {} : { mapped }),
  });
}

/** The content dates of `candidates` in `language`, by id. */
async function contentDatesOf(
  ctx: PluginContext,
  candidates: readonly Candidate[],
  language: string
): Promise<Map<string, string>> {
  if (candidates.length === 0) return new Map();
  return readContentDatesOf(
    ctx,
    candidates.map(candidate => candidate.holder),
    language
  );
}

/**
 * The version `candidate` is in `language`, as it would be listed, the
 * address it lost where it lost its own, or null where it is not listed at
 * all: hidden, with no declared address, or naming another page.
 *
 * Its date is when its published content last changed (`contentDate`), so
 * a save that changed only its SEO, or nothing, leaves it. A page saved
 * before its content dates were kept has none yet, and takes its own last
 * save until its next one: nothing is written while a sitemap is read.
 */
async function listed(
  ctx: PluginContext,
  candidate: Candidate,
  own: PublicAddress,
  language: string,
  options: ListingOptions,
  contentDate?: string
): Promise<
  | { page: ListedPage }
  | { lost: { holder: AddressHolder; path: string } }
  | null
> {
  const { type, document, holder } = candidate;
  if (own.status !== "resolved") return null;
  // Read in the version's language as the live language list names it: the
  // page is listed where that language serves it, which on a site with no
  // other language is the page's own path.
  const answer = await resolveIn(
    ctx,
    type,
    document,
    language,
    options.readRules
  );
  const at = standingOf(
    answer,
    options.origin,
    await servedAt(own.path, language)
  );
  if (at === null) return null;
  if (at === "lost") return { lost: { holder, path: own.path } };
  const lastModified = lastChangedOf(contentDate, document);
  return {
    page: {
      loc: at.loc,
      path: own.path,
      language,
      holder,
      images: await entryImages(ctx, candidate, answer, language, options),
      ...(lastModified === undefined ? {} : { lastModified }),
    },
  };
}

/** The type a holder's documents are of, where it is one the site lists. */
export async function typeOf(
  ctx: PluginContext,
  holder: AddressHolder
): Promise<PublicAddressType | undefined> {
  const single = holder.collection.startsWith("single:")
    ? holder.collection.slice("single:".length)
    : undefined;
  return (await ctx.publicAddresses.types()).find(type =>
    single === undefined
      ? type.kind === "collection" && type.slug === holder.collection
      : type.kind === "single" && type.slug === single
  );
}

/**
 * The version of `holder`'s page at `path` in `language`, as the listing
 * would list it, or null where it is not listed there.
 */
async function listedVersionOf(
  ctx: PluginContext,
  holder: AddressHolder,
  at: { path: string; language: string; recordIn: string },
  options: ListingOptions
): Promise<ListedPage | null> {
  const { path, language } = at;
  const type = await typeOf(ctx, holder);
  const rules = await options.readRules?.(ctx, at.recordIn);
  if (
    type === undefined ||
    !(await covered(type, options, at.recordIn, rules))
  ) {
    return null;
  }
  // Read at once: the page, when its content last changed, and the record's
  // word on what it holds, as the listing reads it. None needs another.
  const [documents, dates, held] = await Promise.all([
    documentsIn(ctx, type, [holder.id], language),
    readContentDates(ctx, holder.collection, [holder.id], language),
    heldLanguages(ctx, holder.collection, [holder.id]),
  ]);
  const document = documents.get(holder.id);
  if (document === undefined) return null;
  const own = await publicAddressOf(type, document, language);
  // Held exactly at `path`: a page holding a range above it is not the page
  // at `path`.
  if (own.status !== "resolved" || own.path !== path) return null;
  const outcome = await listed(
    ctx,
    { type, holder, document },
    own,
    language,
    options,
    dates.get(holder.id)
  );
  if (outcome === null || "lost" in outcome) return null;
  if (held.get(holder.id)?.get(language)?.has(path) !== true) return null;
  // Only a version on the site's own origin, as the listing keeps.
  const site = new URL(options.origin).origin;
  return new URL(outcome.page.loc).origin === site ? outcome.page : null;
}

/**
 * The page listed at `path` in `language`, as {@link listPages} would list
 * it, or null where no page listed there holds it: one read of who holds the
 * address and one of that page, rather than the whole listing. Decided by
 * the same steps as the listing, so a page is found here exactly where the
 * listing lists it. `served` is the address as the site serves it, its
 * language prefix and all, which is how a page built in code is known.
 */
export async function listedPageAt(
  ctx: PluginContext,
  {
    path,
    language,
    served,
  }: { path: string; language: string; served: string },
  options: ListingOptions
): Promise<ListedPage | null> {
  const at = { path, language, recordIn: await recordLanguage(ctx) };
  for (const holder of await addressHolders(ctx, path, language)) {
    const page = await listedVersionOf(ctx, holder, at, options);
    if (page !== null) return page;
  }
  // A page built in code, found by the path its route serves, which keeps
  // any language prefix, and listed in the site's language as the listing
  // lists every such page: only that route is read.
  const routes = (await options.codeRoutes?.(ctx))?.filter(
    route => route.path === served
  );
  if (routes === undefined || routes.length === 0) return null;
  const found = { pages: [] as ListedPage[], problems: [] as ListingProblem[] };
  await listCodePages(
    ctx,
    routes,
    {
      origin: options.origin,
      language: at.recordIn,
      ...(options.readRules === undefined
        ? {}
        : { readRules: options.readRules }),
    },
    found
  );
  return found.pages[0] ?? null;
}
