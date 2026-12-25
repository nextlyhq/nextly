/**
 * The Pages panel's writes: create a page, duplicate one, rename one, delete
 * one, without leaving the editor; and the New page dialog's read of what a
 * new page would get before it is made.
 *
 * ## Which collections they write
 *
 * Only a page collection, by the reading the pages search lists pages by
 * (`findPageCollection`): a collection with an addressable Page Builder field
 * that holds pages, whose schema is live, and that is not one of the plugin's
 * composition stores. Any other slug is refused with the generic refusal the
 * read routes give, the same for a collection that does not exist, so the
 * answer never says which it was.
 *
 * ## Who decides what the caller may write
 *
 * Core, and nothing here. Every write runs through the Direct API AS THE
 * CALLER (`readingAsUser`): `overrideAccess: false` with the identity the
 * dispatcher resolved, so each collection's create, update and delete rules,
 * row filters and field rules apply exactly as to the caller's own writes, and
 * a refusal is core's, answered as core answered it. The routes declare no
 * permission and make no access decision of their own. The collection check
 * runs first, before anything is read or written.
 *
 * ## What a new page holds
 *
 * Its title; the address the author typed, refused when another page holds
 * it, or else a slug made from the title, made unique where the collection
 * requires it; the Draft status where the collection has the lifecycle; the
 * header & footer choice and other fields the author gave; and the Page
 * Builder field's own empty document (`emptyBlockDocument`, the value the
 * field type seeds an entry with) or a starter page's, so the editor opens on
 * a document its field accepts.
 *
 * @module pages-write-route
 */
import { charactersOf, firstCharacters } from "@nextlyhq/blocks-engine";
import {
  NextlyError,
  respondMutation,
  slugLettersOf,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { slugWithin } from "@nextlyhq/plugin-sdk/routing";
import { slugAsStored } from "nextly";
import { textLength } from "nextly/config";
import { readPublicSiteSettings, requireNextly } from "nextly/runtime";
import { z } from "nextly/zod";

import { readBodyWith } from "./composition-route-kit";
import { PAGE_PART_NONE_FIELDS } from "./default-layout/part-fields";
import { withVersionFrom } from "./document-version";
import {
  entryOf,
  findAsCaller,
  type AsCallerFindArgs,
  type AsCallerPage,
} from "./entry-reads";
import { emptyBlockDocument } from "./fields/blocks-document";
import {
  DEFAULT_COMPONENT_STORE,
  readingAsUser,
  type ComponentStore,
} from "./library-route";
import { pageCollections } from "./pages-search-collections";
import type { PageItem, PageReference } from "./pages-search-contract";
import { directPagesSearchReads } from "./pages-search-handler";
import { pathOf } from "./pages-search-items";
import {
  findPageCollection,
  pageItemOf,
  type PageCollection,
  type PageCollectionsContext,
} from "./pages-search-route";
import {
  NEW_PAGE_PARAMS,
  NEW_PAGE_ROUTE_PATH,
  PAGE_DUPLICATE_ROUTE_PATH,
  PAGE_ROUTE_PATH,
  PAGE_SLUG_MAX,
  PAGE_TITLE_MAX,
  PAGE_TITLE_READ_MAX,
  PAGE_TITLE_STORED_MAX,
  PAGES_ROUTE_PATH,
  pageSlugOfTitle,
  pageTitleProblem,
  pageSlugOfTyped,
  type CreatedPageItem,
  type CreatePageRequest,
  type NewPageAddress,
  type NewPageCollection,
  type NewPageFacts,
  type NewPageStarter,
  type RenamePageRequest,
} from "./pages-write-contract";
import { optionalText, parseRouteParams, parseRouteQuery } from "./route-query";
import type { StarterPagesSource } from "./starter-pages/starter-pages-route";

/** The status a new or duplicated page starts in, where the collection has the lifecycle. */
const DRAFT = "draft";

/** What a duplicate's title starts with. */
const COPY_PREFIX = "Copy of ";

/** How many slugs, the base and `-2` up to this, one write considers. */
const SLUG_CANDIDATES = 20;

/**
 * How many of the free slugs a write tries before it gives up. A slug the
 * caller cannot see may still be taken, and core's unique rule then refuses
 * it; the write moves to the next, a bounded number of times.
 */
const WRITE_ATTEMPTS = 3;

/** The longest collection slug or id a path or body may name. */
const NAME_MAX = 200;

/** A collection slug or an id, trimmed and bounded. */
const name = z.string().trim().min(1).max(NAME_MAX);

/**
 * A title as a page may be given it: trimmed, then judged by the one title
 * rule, so a blank one and one over 200 characters as people see them are
 * refused on `title` with the words every title field shows.
 */
const title = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const problem = pageTitleProblem(value);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  });

/** The most other fields one create may fill. */
const FIELDS_MAX = 50;

/** A top-level field's name: no path, no dot, nothing a key could hide. */
const FIELD_NAME = /^[A-Za-z_$][\w$]{0,63}$/;

const CreateBody = z.strictObject({
  collection: name,
  title,
  slug: z.string().trim().min(1).max(PAGE_SLUG_MAX).optional(),
  // No `layout`: a page no longer names a header & footer set, so a create
  // that names one is refused rather than accepted and lost.
  noHeaderFooter: z.boolean().optional(),
  starter: name.optional(),
  fields: z
    .record(z.string().regex(FIELD_NAME), z.unknown())
    .refine(fields => Object.keys(fields).length <= FIELDS_MAX, {
      message: `At most ${FIELDS_MAX} fields.`,
    })
    .optional(),
});
const RenameBody = z.strictObject({ title, rev: z.string().min(1).optional() });
const PageParams = z.object({ collection: name, id: name });

/** One page as the route's path names it, checked at the boundary. */
export function parsePageParams(
  params: Readonly<Record<string, string>> | undefined
): PageReference {
  return parseRouteParams(params, PageParams, "pages route");
}

/** A create's body, checked at the boundary. */
export async function readCreateBody(req: Request): Promise<CreatePageRequest> {
  return readBodyWith(req, CreateBody, "create page");
}

/**
 * A rename's body, checked at the boundary: its title, and the version of the
 * page it was made from.
 */
export async function readRenameBody(req: Request): Promise<RenamePageRequest> {
  return readBodyWith(req, RenameBody, "rename page");
}

/**
 * What the writes read and write with, injected so the decisions below can be
 * tested without a server. Every call but `collection` runs AS THE CALLER.
 */
export interface PagesWrites {
  /** The page collection `slug` names, or `undefined` for none. */
  collection(slug: string): Promise<PageCollection | undefined>;
  find(args: AsCallerFindArgs): Promise<AsCallerPage>;
  /** Each answers the row core wrote, as core returns it to this caller. */
  create(collection: string, data: Record<string, unknown>): Promise<unknown>;
  duplicate(
    collection: string,
    id: string,
    overrides: Record<string, unknown>
  ): Promise<unknown>;
  update(
    collection: string,
    id: string,
    data: Record<string, unknown>
  ): Promise<unknown>;
  remove(collection: string, id: string): Promise<void>;
  /**
   * Whether the caller may `action` entries of `collection` at all, as core
   * judges the type-level question: a rule's row filter counts as yes. What
   * to offer, never the write's authority: core judges each write on its
   * entry.
   */
  may(action: "create" | "update", collection: string): Promise<boolean>;
  /**
   * `slug` as `collection` stores it, by core's rule, or `slug` as given
   * where it can't be stored, for the write to refuse in core's words.
   */
  storedSlug(collection: string, slug: string): string;
  /**
   * Which letters `collection`'s new addresses keep (`db.slugLetters`), so
   * an address made from a title is made as core makes it; every script's
   * where this is absent.
   */
  slugLetters?(collection: string): "any" | "latin";
  /**
   * The document the starter page `id` gives a new page of `source`; the
   * sentence refusing it, where the site can't hold that starter now; or
   * `undefined` where none is offered under that id.
   */
  starter(
    source: PageCollection,
    id: string
  ): Promise<
    | { readonly document: unknown }
    | { readonly unavailable: string }
    | undefined
  >;
}

/**
 * The generic refusal, the same for every slug the routes will not write. The
 * slug goes to the log and nowhere else, as the entries route's does.
 */
function refusal(collection: string): NextlyError {
  return NextlyError.forbidden({
    logContext: { route: PAGES_ROUTE_PATH, collection },
  });
}

/** The page collection `slug` names, or the generic refusal. Runs before any write. */
async function pageSource(
  writes: PagesWrites,
  slug: string
): Promise<PageCollection> {
  const source = await writes.collection(slug);
  if (source === undefined) throw refusal(slug);
  return source;
}

/** A write this collection's pages cannot take, said plainly. */
function cannot(message: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path: "collection", code: "INVALID", message }],
  });
}

/** Title field types that take any words an author types. */
const FREE_TEXT_TITLE_TYPES: ReadonlySet<string> = new Set([
  "text",
  "textarea",
]);

/**
 * The title field's name, where a page's title is free text. A title field of
 * a constrained kind (an email, a URL, a slug) is searched as text but would
 * refuse "About us", so a write leaves it alone.
 */
function textTitleOf(source: PageCollection): string | undefined {
  const title = source.title;
  if (title === undefined || title.kind !== "text") return undefined;
  return title.type === undefined || FREE_TEXT_TITLE_TYPES.has(title.type)
    ? title.name
    : undefined;
}

/**
 * A typed address as `source` will store it: read as {@link pageSlugOfTyped},
 * the dialog's own reading,
 * then by the collection's own rule, core's, so the address the dialog is
 * shown, the one checked for a holder and the one written are what core
 * stores. A collection without `db.slugPaths` drops the `/`.
 */
function typedAsStored(
  source: PageCollection,
  typed: string,
  writes: Pick<PagesWrites, "storedSlug">
): string {
  const sent = pageSlugOfTyped(typed);
  return sent === "" ? "" : writes.storedSlug(source.slug, sent);
}

/** The slugs a write considers, in the order it tries them: `base`, `base-2`, … */
function slugCandidates(base: string): string[] {
  return [
    base,
    ...Array.from(
      { length: SLUG_CANDIDATES - 1 },
      (_, index) => `${base}-${index + 2}`
    ),
  ];
}

/**
 * The candidates for `base` no page this caller can see holds, in order: one
 * read, of the candidates only, as the caller.
 *
 * A caller core lets see none of them (it may not read the collection, or
 * filter on its slug) learns nothing taken; core's unique rule still refuses
 * a taken slug, and the write moves to the next.
 */
async function freeSlugs(
  source: SlugTarget,
  field: string,
  base: string,
  writes: Pick<PagesWrites, "find">
): Promise<string[]> {
  const candidates = slugCandidates(base);
  let rows: readonly unknown[] = [];
  try {
    rows = (
      await writes.find({
        collection: source.slug,
        where: { [field]: { in: candidates } },
        select: { id: true, [field]: true },
        limit: candidates.length,
      })
    ).items;
  } catch (error) {
    if (!NextlyError.isForbidden(error) && !NextlyError.isValidation(error)) {
      throw error;
    }
  }
  const taken = new Set(
    rows.flatMap(row => {
      const value = (row as Record<string, unknown> | null)?.[field];
      return typeof value === "string" ? [value] : [];
    })
  );
  return candidates.filter(candidate => !taken.has(candidate));
}

/** Room kept at the end of an address for a suffix that frees it (`-51`). */
const SUFFIX_ROOM = 4;

/**
 * The slug a page made from `text` starts from: beneath `parent` where the
 * page sits beneath another and the address leaves room for a name, cut so
 * the whole address, its freeing suffix included, fits the column; at the
 * top level otherwise.
 */
function nestedSlugBase(
  text: string,
  parent: string | undefined,
  letters: "any" | "latin"
): string {
  const own = pageSlugOfTitle(text, letters);
  if (parent === undefined || parent === "") return own;
  const room = PAGE_SLUG_MAX - parent.length - 1 - SUFFIX_ROOM;
  if (room < 1) return own;
  // Cut at a whole character, never apart from its marks.
  const cut = slugWithin(own, { length: room });
  return cut === "" ? own : `${parent}/${cut}`;
}

/**
 * The address a stored page sits beneath: its slug up to the last `/`, or
 * nothing for a page at the top level or one whose slug was not read.
 */
function parentOf(
  row: unknown,
  slugName: string | undefined
): string | undefined {
  if (slugName === undefined) return undefined;
  const slug = (row as Record<string, unknown> | null)?.[slugName];
  if (typeof slug !== "string") return undefined;
  const at = slug.lastIndexOf("/");
  return at <= 0 ? undefined : slug.slice(0, at);
}

/**
 * The collection a slug is made for: its slug, and its slug field where it has
 * one. A page collection is one; so is the header & footer sets collection,
 * whose copies are written through the same slug rule.
 */
export interface SlugTarget {
  readonly slug: string;
  readonly slugField?: { readonly name: string; readonly unique: boolean };
  /**
   * Whether another top-level field must be unique too, so core's DUPLICATE
   * on a write may be that field's rather than the address's.
   */
  readonly uncopyable?: true;
}

/**
 * Whether core's DUPLICATE on a write at `slug` is the address's. Core names
 * no field in it, so: always, where no other field must be unique; else only
 * where a page the caller can read holds the address now. A clash on another
 * field is core's to word, and is passed through as it came.
 */
async function duplicateIsAddress(
  source: SlugTarget,
  field: string,
  slug: string,
  writes: Pick<PagesWrites, "find">
): Promise<boolean> {
  if (source.uncopyable !== true) return true;
  return (await freeSlugs(source, field, slug, writes))[0] !== slug;
}

/**
 * Write an entry whose slug is made from `text`: once with the slug where the
 * collection's slugs need not be unique, and otherwise with each free slug in
 * turn, at most {@link WRITE_ATTEMPTS} times, until core does not refuse it as
 * taken. A collection without a slug field is written without one.
 */
export async function writeWithSlug(
  source: SlugTarget,
  text: string,
  writes: Pick<PagesWrites, "find" | "slugLetters">,
  write: (slug: Record<string, unknown>) => Promise<unknown>,
  /**
   * The address the page sits beneath (`docs` for `docs/install`), so a
   * copy of a nested page lands beside it rather than at the top level.
   */
  parent?: string
): Promise<unknown> {
  const field = source.slugField;
  if (field === undefined) return write({});
  const base = nestedSlugBase(
    text,
    parent,
    writes.slugLetters?.(source.slug) ?? "any"
  );
  if (!field.unique) return write({ [field.name]: base });
  const free = await freeSlugs(source, field.name, base, writes);
  for (const slug of free.slice(0, WRITE_ATTEMPTS)) {
    try {
      return await write({ [field.name]: slug });
    } catch (error) {
      if (!NextlyError.isCode(error, "DUPLICATE")) throw error;
      if (!(await duplicateIsAddress(source, field.name, slug, writes))) {
        throw error;
      }
    }
  }
  throw NextlyError.conflict({
    message: "Every slug this title could take is in use.",
    logContext: {
      reason: "page-slug-taken",
      collection: source.slug,
      considered: SLUG_CANDIDATES,
    },
  });
}

/**
 * `data` with `value` stored at a form path, every group along it kept:
 * `hero.body` sets `hero`'s `body` and leaves its `eyebrow` as given.
 */
function withAt(
  data: Record<string, unknown>,
  path: string,
  value: unknown
): Record<string, unknown> {
  const [head = path, ...rest] = path.split(".");
  if (rest.length === 0) return { ...data, [head]: value };
  const inner = data[head];
  const group =
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? (inner as Record<string, unknown>)
      : {};
  return { ...data, [head]: withAt(group, rest.join("."), value) };
}

/** The page core wrote, as the search lists it. */
function writtenItem(row: unknown, source: PageCollection): PageItem {
  const item = pageItemOf(row, source);
  if (item === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "page-write-without-id", collection: source.slug },
    });
  }
  return item;
}

/** The lifecycle field a new or duplicated page starts as a draft with. */
function draftOf(source: PageCollection): Record<string, unknown> {
  return source.lifecycle ? { status: DRAFT } : {};
}

/** The words a taken address is refused with, naming its page where it may. */
function addressTaken(holder: string | undefined): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "slug",
        code: "TAKEN",
        message: `That address is used by ${holder ?? "another page"}`,
      },
    ],
  });
}

/**
 * The title of the page holding `slug` in `source`, where the caller may
 * read it; `undefined` where no page they can read holds it. Core's unique
 * rule still refuses an address held by a page they can't read.
 */
async function holderOf(
  source: PageCollection,
  field: string,
  slug: string,
  writes: Pick<PagesWrites, "find">
): Promise<string | undefined> {
  const titleName = textTitleOf(source);
  try {
    const read = await writes.find({
      collection: source.slug,
      where: { [field]: { equals: slug } },
      select: {
        id: true,
        [field]: true,
        ...(titleName === undefined ? {} : { [titleName]: true }),
      },
      limit: 1,
    });
    const row = read.items[0];
    if (row === undefined) return undefined;
    return entryOf(row, titleName)?.title ?? "another page";
  } catch (error) {
    if (NextlyError.isForbidden(error) || NextlyError.isValidation(error)) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Write an entry at the address the author typed: refused, naming the page,
 * where a page they can read holds it, and refused as "another page" where
 * core's unique rule finds one they can't. Never moved on to a free one: a
 * typed address is a choice.
 */
async function writeAtTyped(
  source: PageCollection,
  typed: string,
  writes: Pick<PagesWrites, "find">,
  write: (slug: Record<string, unknown>) => Promise<unknown>
): Promise<unknown> {
  const field = source.slugField;
  if (field === undefined) return write({});
  if (field.unique) {
    const holder = await holderOf(source, field.name, typed, writes);
    if (holder !== undefined) throw addressTaken(holder);
  }
  try {
    return await write({ [field.name]: typed });
  } catch (error) {
    // An address that need not be unique is never what core found taken.
    if (!NextlyError.isCode(error, "DUPLICATE") || !field.unique) throw error;
    if (source.uncopyable !== true) throw addressTaken(undefined);
    // Another field must be unique too: the address's only where a page the
    // caller can read holds it now, named.
    const holder = await holderOf(source, field.name, typed, writes);
    if (holder === undefined) throw error;
    throw addressTaken(holder);
  }
}

/** The document a new page starts with: a starter's, or the field's own empty one. */
async function startingDocument(
  source: PageCollection,
  starter: string | undefined,
  writes: Pick<PagesWrites, "starter">
): Promise<unknown> {
  if (starter === undefined) return emptyBlockDocument(source.kinds);
  const offered = await writes.starter(source, starter);
  if (offered === undefined || "unavailable" in offered) {
    throw NextlyError.validation({
      errors: [
        {
          path: "starter",
          code: "INVALID",
          // Why this site can't hold it, in the words the picker showed, or,
          // for an id no starter has, that it isn't offered.
          message:
            offered === undefined
              ? "That starter page isn't offered here any more."
              : offered.unavailable,
        },
      ],
    });
  }
  return offered.document;
}

/** The header & footer choice as the page stores it, where one was sent. */
function headerFooterOf(request: CreatePageRequest): Record<string, unknown> {
  // The one switch for both parts, kept as each part's own None: the page
  // stores no switch, so a page made without them keeps neither.
  return request.noHeaderFooter === true
    ? {
        [PAGE_PART_NONE_FIELDS.header]: true,
        [PAGE_PART_NONE_FIELDS.footer]: true,
      }
    : {};
}

/**
 * Create a page: titled, a draft where the collection has the lifecycle,
 * with the Page Builder field's own empty document or a starter's, and the
 * header & footer choice and other fields the author gave.
 *
 * Its address is the one typed, refused when taken; else one made from the
 * title, moved on to the first free one. Everything else is core's to
 * judge, as the caller: a required field left empty is refused by core,
 * whose refusal names the field, so the dialog can ask for it.
 */
export async function createPage(
  request: CreatePageRequest,
  writes: PagesWrites
): Promise<CreatedPageItem> {
  const source = await pageSource(writes, request.collection);
  const titleName = textTitleOf(source);
  const document = await startingDocument(source, request.starter, writes);
  const write = (slug: Record<string, unknown>) =>
    writes.create(
      source.slug,
      withAt(
        {
          // The other fields first, so a name the route writes itself is the
          // route's: the title, the address, the status and the page.
          ...request.fields,
          ...headerFooterOf(request),
          ...(titleName === undefined ? {} : { [titleName]: request.title }),
          ...slug,
          ...draftOf(source),
        },
        source.field,
        document
      )
    );
  const typed =
    request.slug === undefined
      ? undefined
      : typedAsStored(source, request.slug, writes);
  const row =
    typed === undefined || typed === ""
      ? await writeWithSlug(source, request.title, writes, write)
      : await writeAtTyped(source, typed, writes, write);
  return {
    ...writtenItem(row, source),
    mayUpdate: await writes.may("update", source.slug),
  };
}

/** What the New page read is asked: a collection, and a title and typed address to check. */
export interface NewPageRequest {
  readonly collection: string;
  readonly title?: string;
  readonly slug?: string;
}

const newPageQuerySchema = z.object({
  [NEW_PAGE_PARAMS.collection]: name,
  // Bounded only as a title is read: the read makes an address from any
  // title, and the create judges it.
  [NEW_PAGE_PARAMS.title]: optionalText(PAGE_TITLE_READ_MAX),
  [NEW_PAGE_PARAMS.slug]: optionalText(PAGE_SLUG_MAX),
});

/** The New page read's query, or a refusal naming the parameter. */
export function parseNewPageQuery(url: string | URL): NewPageRequest {
  const query = parseRouteQuery(
    url,
    Object.values(NEW_PAGE_PARAMS),
    newPageQuerySchema,
    "new page"
  );
  const { title: asked, slug } = {
    title: query[NEW_PAGE_PARAMS.title],
    slug: query[NEW_PAGE_PARAMS.slug],
  };
  return {
    collection: query[NEW_PAGE_PARAMS.collection],
    ...(asked === undefined ? {} : { title: asked }),
    ...(slug === undefined ? {} : { slug }),
  };
}

/** What the New page read reads beyond the writes'. */
export interface NewPageReads extends PagesWrites {
  /** Every collection that holds pages, by the search's reading. */
  pageCollections(): Promise<readonly PageCollection[]>;
  /** The plugin's own Pages, as the site resolved its slug. */
  pagesCollection(): string;
  /** Where the plugin's own Pages are served (`/{slug}`), if the host said. */
  pagePath(): string | undefined;
  /** The site's address, or null while it is unset. */
  site(): Promise<string | null>;
  /** The starter pages a new page of `source` may start from. */
  starters(source: PageCollection): Promise<readonly NewPageStarter[]>;
}

/** A page collection as the dialog names it. */
function namedCollection(source: PageCollection): NewPageCollection {
  return { slug: source.slug, label: source.label };
}

/** Stands in for the address while the path is filled, to find what is around it. */
const ADDRESS_MARK = "nextlynewpagemark";

/**
 * The path either side of a page's own address: the plugin's own Pages
 * through where the host serves them, any other collection's left empty,
 * since its path is the host's own code.
 */
function aroundAddress(
  source: PageCollection,
  reads: Pick<NewPageReads, "pagesCollection" | "pagePath">
): { before: string; after: string } {
  const template = reads.pagePath();
  if (template === undefined || source.slug !== reads.pagesCollection()) {
    return { before: "", after: "" };
  }
  const field = source.slugField?.name ?? "slug";
  const path = pathOf(
    { [field]: ADDRESS_MARK },
    { ...source, pathTemplate: template }
  ).path;
  const at = path?.indexOf(ADDRESS_MARK) ?? -1;
  if (path === undefined || at < 0) return { before: "", after: "" };
  return {
    before: path.slice(0, at),
    after: path.slice(at + ADDRESS_MARK.length),
  };
}

/** The address part of the New page read's answer. */
async function newPageAddress(
  source: PageCollection,
  request: NewPageRequest,
  reads: NewPageReads
): Promise<NewPageAddress | null> {
  const field = source.slugField;
  if (field === undefined) return null;
  const around = { site: await reads.site(), ...aroundAddress(source, reads) };
  const typed =
    request.slug === undefined
      ? ""
      : typedAsStored(source, request.slug, reads);
  if (typed !== "") {
    const holder = field.unique
      ? await holderOf(source, field.name, typed, reads)
      : undefined;
    return {
      ...around,
      slug: typed,
      ...(holder === undefined ? {} : { takenBy: holder }),
    };
  }
  if (request.title === undefined) return { ...around, slug: "" };
  const wanted = pageSlugOfTitle(
    request.title,
    reads.slugLetters?.(source.slug) ?? "any"
  );
  const slug = field.unique
    ? ((await freeSlugs(source, field.name, wanted, reads))[0] ?? wanted)
    : wanted;
  return { ...around, slug, ...(slug === wanted ? {} : { wanted }) };
}

/**
 * What a new page in a collection would get, for the New page dialog: its
 * name, whether it is a draft, whether it has the header & footer choice,
 * whether the author may change it once made, the starters offered, and
 * the address it would take, every read as the caller. Never a promise that
 * the address is free: the create decides.
 */
export async function readNewPageFacts(
  request: NewPageRequest,
  reads: NewPageReads
): Promise<NewPageFacts> {
  const source = await pageSource(reads, request.collection);
  const all = await reads.pageCollections();
  const creatable = await Promise.all(
    all.map(async candidate =>
      (await reads.may("create", candidate.slug)) ? [candidate] : []
    )
  );
  return {
    collection: namedCollection(source),
    collections: creatable.flat().map(namedCollection),
    drafts: source.lifecycle,
    headerFooter: source.slug === reads.pagesCollection(),
    mayUpdate: await reads.may("update", source.slug),
    starters: await reads.starters(source),
    address: await newPageAddress(source, request, reads),
  };
}

/**
 * The site's address as a link can use it, from the site's public settings,
 * or null while it is unset or is no web address.
 */
async function siteAddress(): Promise<string | null> {
  const configured = (await readPublicSiteSettings()).siteUrl?.trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * A copy's title, "Copy of" its source's, shortened where it would pass the
 * limit (200 characters as people see them) or what a title column holds
 * (255 code points), always at a whole character, never inside one.
 */
function copyTitle(source: string): string {
  const parts = charactersOf(
    firstCharacters(`${COPY_PREFIX}${source}`, PAGE_TITLE_MAX)
  );
  let codePoints = textLength(parts.join(""));
  while (codePoints > PAGE_TITLE_STORED_MAX && parts.length > 0) {
    codePoints -= textLength(parts.pop() ?? "");
  }
  return parts.join("");
}

/**
 * Duplicate a page through core's own duplicate, titled "Copy of" its title,
 * with a slug of its own and as a draft.
 *
 * The page is read first, as the caller, for its title: a page this caller
 * cannot read is not found, the answer core's duplicate gives it too.
 */
export async function duplicatePage(
  page: PageReference,
  writes: PagesWrites
): Promise<PageItem> {
  const source = await pageSource(writes, page.collection);
  const titleName = textTitleOf(source);
  const read = await writes.find({
    collection: source.slug,
    where: { id: { equals: page.id } },
    select: {
      id: true,
      ...(titleName === undefined ? {} : { [titleName]: true }),
      ...(source.slugField === undefined
        ? {}
        : { [source.slugField.name]: true }),
    },
    limit: 1,
  });
  const original = entryOf(read.items[0], titleName);
  if (original === undefined) {
    throw NextlyError.notFound({
      logContext: { route: PAGE_DUPLICATE_ROUTE_PATH, collection: source.slug },
    });
  }
  // After the read, so a page this caller cannot see is still not found.
  if (source.uncopyable === true) {
    throw cannot(
      "Pages of this kind hold a value that must be unique, so they can't be copied here."
    );
  }
  const copy = copyTitle(original.title);
  const row = await writeWithSlug(
    source,
    copy,
    writes,
    slug =>
      writes.duplicate(source.slug, page.id, {
        ...(titleName === undefined ? {} : { [titleName]: copy }),
        ...slug,
        ...draftOf(source),
      }),
    parentOf(read.items[0], source.slugField?.name)
  );
  return writtenItem(row, source);
}

/**
 * Rename a page: its title field and nothing else. A collection whose pages
 * have no text title cannot be renamed, which is refused as invalid.
 */
export async function renamePage(
  page: PageReference,
  newTitle: string,
  writes: PagesWrites,
  /** The page's version the rename was made from, sent back with the write. */
  rev?: string
): Promise<PageItem> {
  const source = await pageSource(writes, page.collection);
  const titleName = textTitleOf(source);
  if (titleName === undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: "title",
          code: "INVALID",
          message: "This collection's pages have no title to change.",
        },
      ],
    });
  }
  const row = await writes.update(
    source.slug,
    page.id,
    withVersionFrom({ [titleName]: newTitle }, rev)
  );
  return writtenItem(row, source);
}

/** Delete a page, as core's delete rule for this caller allows or refuses. */
export async function deletePage(
  page: PageReference,
  writes: PagesWrites
): Promise<PageReference> {
  const source = await pageSource(writes, page.collection);
  await writes.remove(source.slug, page.id);
  return { collection: source.slug, id: page.id };
}

/** The route context the writes need: who is asking, and what decides page collections. */
type PagesWriteRouteContext = PageCollectionsContext &
  Pick<PluginRouteContext, "caller">;

/**
 * The writes the routes bind: the shared page-collection lookup, the shared
 * as-caller read, and the Direct API's writes, each AS THE CALLER.
 */
function directPagesWrites(
  ctx: PagesWriteRouteContext,
  store: ComponentStore,
  starters: StarterPagesSource
): PagesWrites {
  // Resolved per call: the caller resolves its own identity once per request.
  const asUser = () => readingAsUser(ctx);
  return {
    collection: slug => findPageCollection(ctx, store, slug),
    find: args => findAsCaller(ctx, args),
    create: async (collection, data) =>
      (await requireNextly().create({ collection, data, ...(await asUser()) }))
        .item,
    duplicate: async (collection, id, overrides) =>
      (
        await requireNextly().duplicate({
          collection,
          id,
          overrides,
          ...(await asUser()),
        })
      ).item,
    update: async (collection, id, data) =>
      (
        await requireNextly().update({
          collection,
          id,
          data,
          ...(await asUser()),
        })
      ).item,
    remove: async (collection, id) => {
      await requireNextly().delete({ collection, id, ...(await asUser()) });
    },
    may: async (action, collection) =>
      (await ctx.caller?.can(action, collection, { anyEntry: true })) === true,
    storedSlug: (collection, slug) => {
      const read = slugAsStored(collection, slug);
      return "slug" in read ? read.slug : slug;
    },
    slugLetters: collection => slugLettersOf(collection),
    // A copy of a starter the site offers this page now, with new ids, or
    // why the site can't hold it; either way the create says what it gets.
    starter: async (source, id) => starters.copy(id, source.kinds),
  };
}

/** The New page read's reads: the writes', the search's collections, and the site's address. */
function directNewPageReads(
  ctx: PluginRouteContext,
  store: ComponentStore,
  pagePath: string | undefined,
  starters: StarterPagesSource
): NewPageReads {
  const search = directPagesSearchReads(ctx, store, pagePath);
  return {
    ...directPagesWrites(ctx, store, starters),
    pageCollections: async () =>
      pageCollections(await search.collections(), search.stores()),
    pagesCollection: () => search.pagesCollection(),
    pagePath: () => pagePath,
    site: siteAddress,
    starters: source => starters.list(source.kinds),
  };
}

/** No starter pages: the list is empty, and one asked for by id is refused. */
const NO_STARTER_PAGES: StarterPagesSource = {
  list: () => Promise.resolve([]),
  copy: () => Promise.resolve(undefined),
};

/** One of the routes, as the plugin declares it. */
interface PagesWriteRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  checksAccess?: true;
  path: string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
}

/**
 * The route declarations, thin on purpose: the New page read, then the four
 * writes. No `public`, which makes each
 * authenticated, and no `requiredPermission`: the permission is core's to
 * judge on the write itself, per collection.
 *
 * `store` is where component definitions live, so a store the host pointed the
 * plugin at is never written as a page, as the search never lists it.
 */
export function pagesWriteRoutes(
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  /** Where the plugin's own pages are served (`pagePreviewPath`), if stated. */
  pagePath?: string,
  /** The starter pages the site offers; none where it registers none. */
  starters: StarterPagesSource = NO_STARTER_PAGES
): PagesWriteRoute[] {
  const writesFor = (ctx: PluginRouteContext) =>
    directPagesWrites(ctx, store, starters);
  return [
    {
      method: "GET",
      path: NEW_PAGE_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) =>
        Response.json(
          await readNewPageFacts(
            parseNewPageQuery(req.url),
            directNewPageReads(ctx, store, pagePath, starters)
          )
        ),
    },
    {
      method: "POST",
      path: PAGES_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) =>
        respondMutation<CreatedPageItem>(
          "The page was created.",
          await createPage(await readCreateBody(req), writesFor(ctx))
        ),
    },
    {
      method: "POST",
      path: PAGE_DUPLICATE_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (_req, ctx) =>
        respondMutation<PageItem>(
          "The page was duplicated.",
          await duplicatePage(parsePageParams(ctx.params), writesFor(ctx))
        ),
    },
    {
      method: "PATCH",
      path: PAGE_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) => {
        // The path first, then the body, so a bad address is refused before
        // anything else is read.
        const page = parsePageParams(ctx.params);
        const rename = await readRenameBody(req);
        return respondMutation<PageItem>(
          "The page was renamed.",
          await renamePage(page, rename.title, writesFor(ctx), rename.rev)
        );
      },
    },
    {
      method: "DELETE",
      path: PAGE_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (_req, ctx) =>
        respondMutation<PageReference>(
          "The page was deleted.",
          await deletePage(parsePageParams(ctx.params), writesFor(ctx))
        ),
    },
  ];
}
