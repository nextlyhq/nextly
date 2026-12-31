/**
 * The admin's search of entries and Singles by title, answered as the person
 * asking.
 *
 * Which types are searched is the Content menu's own answer for this reader
 * (`readContentMenu`): the collections and Singles they may read, none of them
 * internal, less any the menu hides. Each collection is then read through the
 * list's own read path (`listEntries`, with no access decided here), so its
 * read gate, the read rule's row filter and field read rules all apply exactly
 * as they do to the list, and nothing the list would not show can be found.
 * A Single is read through the Single's own read gate the same way.
 *
 * A type whose read is refused, or fails for any other reason, is left out:
 * one broken collection does not fail the search, and why it failed is logged
 * on the server, never told to the person searching.
 *
 * The title is the field the list shows (`entryTitleField`), in the site's
 * default content language. Titles starting with the text rank above those
 * that only contain it.
 *
 * @module domains/admin-search/admin-search
 */

import { foldCase } from "@nextlyhq/adapter-drizzle/text-match";

import {
  AUTHORIZATION_CONCURRENCY,
  readAccessCaller,
} from "../../auth/entity-read-access";
import { getService } from "../../di/service-access";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { entryTitleField, readableTitleText } from "../collections/entry-title";
import { readContentMenu } from "../content-menu/content-menu";

/** The fewest characters searched: one matches too much to be useful. */
export const ADMIN_SEARCH_MIN_LENGTH = 2;

/** The longest text searched, a bound on what a request may ask for. */
export const ADMIN_SEARCH_MAX_LENGTH = 100;

/** The most rows one answer holds. */
export const ADMIN_SEARCH_LIMIT = 8;

/**
 * The most rows one collection is asked for: its titles that contain the
 * text, in the list's order, all of them ranked against every other type's.
 * Many more than the answer holds, so the best title in a collection is among
 * them unless more than this many of its titles contain the text.
 */
const ADMIN_SEARCH_PER_COLLECTION = 50;

/**
 * The most collections one answer reads, a bound on its work on a site with
 * very many; the menu's order decides which come first.
 */
const ADMIN_SEARCH_MAX_COLLECTIONS = 50;

/**
 * The most Singles one answer reads, counted apart from the collections, so a
 * site with many collections still has its Singles searched.
 */
const ADMIN_SEARCH_MAX_SINGLES = 25;

/** One entry or Single found by its title. */
export interface AdminSearchRow {
  kind: "entry" | "single";
  /** The collection's or the Single's slug. */
  slug: string;
  /** The collection's plural label, or the Single's name. */
  label: string;
  id: string;
  title: string;
  /** The entry's or Single's status, only where it keeps drafts. */
  status?: string;
}

/** A content type as the menu answers it, read loosely: rows are records. */
type MenuRow = Record<string, unknown>;

/** A type to search: its row, and the field its documents are titled by. */
interface SearchableType {
  kind: "entry" | "single";
  slug: string;
  label: string;
  titleField: string;
  keepsDrafts: boolean;
}

/** A found row, with how well its title matches. */
interface Match {
  row: AdminSearchRow;
  startsWith: boolean;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function slugOf(row: MenuRow): string | undefined {
  return textOf(row.slug) ?? textOf(row.name);
}

/** The names of a type's fields, in either shape the registry gives them. */
function fieldNamesOf(row: MenuRow): string[] {
  const schema = row.schemaDefinition as { fields?: unknown } | undefined;
  const fields = Array.isArray(row.fields)
    ? row.fields
    : Array.isArray(schema?.fields)
      ? schema.fields
      : [];
  return fields
    .map(field => textOf((field as { name?: unknown } | null)?.name))
    .filter((name): name is string => name !== undefined);
}

function adminOf(row: MenuRow): { useAsTitle?: string; hidden?: boolean } {
  const admin = row.admin;
  return typeof admin === "object" && admin !== null ? admin : {};
}

/** What the admin calls a collection's entries: its plural label. */
function collectionLabel(row: MenuRow, slug: string): string {
  const labels = row.labels as { plural?: unknown } | undefined;
  return textOf(labels?.plural) ?? textOf(row.label) ?? slug;
}

/** What the admin calls a Single: its label, in either shape it is given. */
function singleLabel(row: MenuRow, slug: string): string {
  const label = row.label as { singular?: unknown } | string | undefined;
  return typeof label === "string"
    ? (textOf(label) ?? slug)
    : (textOf(label?.singular) ?? slug);
}

/** The Content menu's headings, each listing the types under it. */
type MenuHeadings = readonly {
  items: readonly { kind: string; slug: string }[];
}[];

/**
 * A menu row as a type to search, or nothing where it cannot be searched by
 * title: hidden from the menu, or with no field its documents are titled by.
 */
function searchableType(
  kind: SearchableType["kind"],
  row: MenuRow
): SearchableType | undefined {
  const slug = slugOf(row);
  const admin = adminOf(row);
  if (slug === undefined || admin.hidden === true) return undefined;
  const titleField = entryTitleField(admin.useAsTitle, fieldNamesOf(row));
  if (titleField === undefined) return undefined;
  return {
    kind,
    slug,
    label:
      kind === "entry" ? collectionLabel(row, slug) : singleLabel(row, slug),
    titleField,
    keepsDrafts: row.status === true,
  };
}

/**
 * `types` in the menu's own order, headings and all, so each cap leaves out
 * the types furthest down the menu; a type the headings do not list keeps its
 * place after them.
 */
function inMenuOrder(
  types: readonly SearchableType[],
  headings: MenuHeadings
): SearchableType[] {
  const place = new Map<string, number>();
  for (const item of headings.flatMap(heading => heading.items)) {
    const key = `${item.kind}:${item.slug}`;
    if (!place.has(key)) place.set(key, place.size);
  }
  const placeOf = (type: SearchableType) =>
    place.get(
      `${type.kind === "entry" ? "collection" : "single"}:${type.slug}`
    ) ?? Number.POSITIVE_INFINITY;
  return types
    .map((type, index) => ({ type, index }))
    .sort((a, b) => placeOf(a.type) - placeOf(b.type) || a.index - b.index)
    .map(({ type }) => type);
}

/**
 * The first types of each kind up to its cap, counted apart, so a site with
 * many collections still has its Singles searched.
 */
function withinCaps(types: readonly SearchableType[]): SearchableType[] {
  const collections = types.filter(type => type.kind === "entry");
  const singles = types.filter(type => type.kind === "single");
  const kept = new Set([
    ...collections.slice(0, ADMIN_SEARCH_MAX_COLLECTIONS),
    ...singles.slice(0, ADMIN_SEARCH_MAX_SINGLES),
  ]);
  return types.filter(type => kept.has(type));
}

/**
 * The types the reader's menu lists that can be searched by title, in the
 * menu's order, within each kind's cap.
 */
function searchableTypes(menu: {
  collections: MenuRow[];
  singles: MenuRow[];
  groups: MenuHeadings;
}): SearchableType[] {
  const types = [
    ...menu.collections.map(row => searchableType("entry", row)),
    ...menu.singles.map(row => searchableType("single", row)),
  ].filter((type): type is SearchableType => type !== undefined);
  return withinCaps(inMenuOrder(types, menu.groups));
}

/** A found row, or nothing where the document's title does not contain `q`. */
function matchOf(
  type: SearchableType,
  document: Record<string, unknown>,
  q: string
): Match | undefined {
  const title = readableTitleText(document[type.titleField]);
  const id = document.id;
  if (
    title === undefined ||
    (typeof id !== "string" && typeof id !== "number")
  ) {
    return undefined;
  }
  // Folded as the database's `contains` folds case (`foldCase`), so a title
  // it matched is never dropped here, nor ranked by another rule: a whole-
  // string `toLowerCase()` keeps "İ" as two characters and a typed final
  // sigma as "ς", where the database reads "i" and "σ".
  const folded = foldCase(title);
  const asked = foldCase(q);
  if (!folded.includes(asked)) return undefined;
  const status = textOf(document.status);
  return {
    row: {
      kind: type.kind,
      slug: type.slug,
      label: type.label,
      id: String(id),
      title,
      ...(type.keepsDrafts && status !== undefined ? { status } : {}),
    },
    startsWith: folded.startsWith(asked),
  };
}

/**
 * Starts-with before contains, then the shorter title (the closer match), then
 * the title's alphabetical order, so one answer always ranks the same way.
 */
function byBestMatch(a: Match, b: Match): number {
  if (a.startsWith !== b.startsWith) return a.startsWith ? -1 : 1;
  if (a.row.title.length !== b.row.title.length) {
    return a.row.title.length - b.row.title.length;
  }
  return a.row.title.localeCompare(b.row.title);
}

/**
 * The kind of failure that left a type out: a thrown error's class, or a
 * failed answer's code. Never its message, which may repeat the text searched
 * for or a title, and the log is no place for either.
 */
function failureClassOf(reason: unknown): string {
  if (reason instanceof Error) return reason.name || "Error";
  const code = (reason as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : "failed";
}

/**
 * What the server's log is told when a type is left out: its slug and the
 * kind of failure, and nothing else, whatever the failure carried.
 */
export function skipLogContext(
  slug: string,
  reason: unknown
): { slug: string; errorClass: string } {
  return { slug, errorClass: failureClassOf(reason) };
}

/** That a type was left out, for the server's log only. */
function logSkipped(slug: string, reason: unknown): void {
  getService("logger").warn(
    "The admin search left out a content type",
    skipLogContext(slug, reason)
  );
}

/** The site's default content language, where the site has languages. */
function defaultContentLocale(): string | undefined {
  return getService("config").localization?.defaultLocale;
}

/** The entries of one collection whose title contains `q`, as the reader. */
async function searchCollection(
  type: SearchableType,
  q: string,
  caller: ReadCaller,
  locale: string | undefined
): Promise<Match[]> {
  const result = await getService("collectionsHandler").listEntries({
    collectionName: type.slug,
    // The reader, roles included, so the collection's read gate, its read
    // rule and its field rules are all asked as the list asks them.
    user: caller.user,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
    where: { [type.titleField]: { contains: q } },
    select: {
      [type.titleField]: true,
      ...(type.keepsDrafts ? { status: true } : {}),
    },
    limit: ADMIN_SEARCH_PER_COLLECTION,
    depth: 0,
    // What the admin's list shows: drafts as well as published entries.
    status: "all",
    ...(locale === undefined ? {} : { locale }),
  });
  // A refused or failed read answers no rows for this type alone.
  if (result?.success !== true || result.data === null) {
    logSkipped(type.slug, result);
    return [];
  }
  const docs = (result.data.docs ?? []) as Record<string, unknown>[];
  return docs
    .map(document => matchOf(type, document, q))
    .filter((match): match is Match => match !== undefined);
}

/** The Single, where its title contains `q`, as the reader. */
async function searchSingle(
  type: SearchableType,
  q: string,
  caller: ReadCaller,
  locale: string | undefined
): Promise<Match[]> {
  const result = await getService("singleEntryService").get(type.slug, {
    // The reader, so the Single's own read gate is asked for them.
    user: caller.user,
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
    // A search reads; it never makes a Single's first document, as a read of
    // one nobody has saved yet would by default.
    createIfMissing: false,
    select: {
      [type.titleField]: true,
      ...(type.keepsDrafts ? { status: true } : {}),
    },
    depth: 0,
    status: "all",
    ...(locale === undefined ? {} : { locale }),
  });
  if (result.success !== true) {
    logSkipped(type.slug, result);
    return [];
  }
  // A Single nobody has saved holds no title to find.
  if (result.data === undefined) return [];
  const match = matchOf(type, result.data, q);
  return match === undefined ? [] : [match];
}

/**
 * Up to {@link ADMIN_SEARCH_LIMIT} entries and Singles whose title contains
 * `q`, best match first, that `caller` may open.
 *
 * `q` is the text as asked, already within its length bounds. Types are
 * searched a bounded number at a time, every one of them up to the cap: a
 * shorter title in a later type can still rank above every title found so
 * far, so the search never stops early.
 */
export async function searchAdminTitles(
  q: string,
  caller: ReadCaller
): Promise<AdminSearchRow[]> {
  const menu = await readContentMenu(readAccessCaller(caller));
  const types = searchableTypes(menu);
  const locale = defaultContentLocale();
  const found: Match[] = [];
  for (
    let start = 0;
    start < types.length;
    start += AUTHORIZATION_CONCURRENCY
  ) {
    const batch = types.slice(start, start + AUTHORIZATION_CONCURRENCY);
    const answers = await Promise.all(
      batch.map(async type => {
        try {
          return type.kind === "entry"
            ? await searchCollection(type, q, caller, locale)
            : await searchSingle(type, q, caller, locale);
        } catch (error) {
          // Refused or broken, this type alone is left out, and the reason
          // stays on the server.
          logSkipped(type.slug, error);
          return [];
        }
      })
    );
    for (const matches of answers) found.push(...matches);
  }
  return found
    .sort(byBestMatch)
    .slice(0, ADMIN_SEARCH_LIMIT)
    .map(match => match.row);
}
