/**
 * What `content.list` and `content.get` do: each reads through the handle the run path gives,
 * which is the Direct API as the person or key the run acts as, and answers only what it answered,
 * the total and the cursor included. Nobody is named here, and no check is made of who they are.
 *
 * Every read says what it asks for rather than leaving it to a default: published entries unless
 * a status was given, links as IDs, hidden fields left out, and a Single that has no document yet
 * never made by reading it. Nothing here writes.
 *
 * Loaded when one of the two runs, never with the command line.
 *
 * @module operations/core/content/read
 * @experimental
 */
import { getService } from "../../../di/service-access";
import { parseWhereParam } from "../../../dispatcher/helpers/validation";
import { parseSortKeys } from "../../../domains/collections/query/filter-shape";
import { queryRefusalProblems } from "../../../domains/collections/services/collection-query/refusals";
import { isLocaleSelector } from "../../../domains/i18n/locale-selector";
import { isValidLocale } from "../../../domains/i18n/resolve-locale";
import { NextlyError } from "../../../errors/nextly-error";
import type { WhereFilter } from "../../../services/collections/query-operators";
import { filterKeys } from "../../../shared/lib/filterable-fields";
import type { OperationContext } from "../../definition";

import {
  cursorOf,
  cursorRead,
  listFingerprint,
  PAGE_DEFAULT,
  PAGE_MOST,
} from "./cursor";
import {
  assertFieldsReadable,
  declaredNames,
  filterRefused,
  pickedFields,
  queryRefusal,
  refusesAName,
  selectionOf,
  type DeclaredNames,
} from "./field-names";
import type { ContentItem, GetInput, ListInput, ListOutput } from "./input";
import { howManyFit } from "./page-cap";
import { withRichTextAsMarkdown } from "./rich-text";
import {
  gottenEntry,
  isDraftShown,
  LISTED_WITHOUT_DRAFTS,
  listedEntries,
  SHOWS_DRAFT,
} from "./waiting-drafts";

/** The most entries `--all` lists, following the pages: past it, the next page's cursor is given. */
const LIST_ALL_MOST = 1_000;

/** What every read asks for whatever it reads: links as IDs, and no hidden field. */
export const PLAINLY = { depth: 0, showHiddenFields: false } as const;

/** What a read by ID asks for to show the draft: an entry never published is its own draft. */
export const THE_DRAFT = { draft: true, status: "all" } as const;

/**
 * The site's content as the run path hands it. Both operations are judged on what they name, so
 * the run path always hands it; a door that gave none is a fault of the door, not of the person.
 */
export function contentOf(context: OperationContext) {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "content-operation-without-site",
        door: context.door,
      },
    });
  }
  return context.site.nextly;
}

export type Content = ReturnType<typeof contentOf>;

/**
 * The language a read is asked for, where one is: one the site has. The read services take a code
 * they don't know as the site's own language, which would answer one language as another.
 */
export function languageOf(locale: string | undefined): { locale?: string } {
  if (locale === undefined) return {};
  const languages = getService("config").localization;
  if (
    languages !== undefined &&
    !isLocaleSelector(locale) &&
    isValidLocale(languages, locale)
  ) {
    return { locale };
  }
  throw NextlyError.invalidInput({
    message:
      languages === undefined
        ? "This site keeps its content in one language, so no other can be asked for. Leave --locale out."
        : `The language asked for is not one of this site's: ${languages.locales.map(each => each.code).join(", ")}.`,
    logContext: { reason: "content-language-unknown" },
  });
}

/** `where` as the REST API reads it: refused, in its own words, where it is not a filter. */
function filterOf(where: string | undefined): WhereFilter | undefined {
  try {
    return parseWhereParam(where);
  } catch (error) {
    const problems = queryRefusalProblems(error);
    throw problems === undefined ? error : filterRefused(problems);
  }
}

/** `item` as JSON holds it, the same on every door: a time as ISO 8601 text. */
export function asJson(item: object): ContentItem {
  return JSON.parse(JSON.stringify(item)) as ContentItem;
}

/** What a run was asked to show of `items`, once each was read: only its fields, as it asked. */
async function shown(
  items: readonly ContentItem[],
  names: DeclaredNames,
  input: Pick<ListInput, "fields" | "richText">
): Promise<ContentItem[]> {
  const picked = items.map(item => pickedFields(item, input.fields));
  return input.richText === "markdown"
    ? withRichTextAsMarkdown(picked, names.fields)
    : picked;
}

/**
 * Where a list starts, and the size of its pages. A cursor says where; `limit` says the size, on
 * any page, and without it the pages go on in the size the cursor was given with.
 */
function startOf(input: ListInput): { offset: number; size: number } {
  const cursor =
    input.after === undefined ? undefined : cursorRead(input.after);
  return {
    offset: cursor?.o ?? 0,
    size:
      input.limit ??
      cursor?.l ??
      (input.all === true ? PAGE_MOST : PAGE_DEFAULT),
  };
}

/** Lists the entries of the collection `input` names. */
export async function listContent(
  context: OperationContext,
  input: ListInput
): Promise<ListOutput> {
  const nextly = contentOf(context);
  const { collection } = input;
  const names = await declaredNames({ kind: "collection", slug: collection });
  const where = filterOf(input.where);
  // A collection that keeps no times has no newest; its entries come in the order of their IDs.
  const sort = input.sort ?? (names.dated ? "-createdAt" : undefined);
  const asked = {
    collection,
    ...PLAINLY,
    ...languageOf(input.locale),
    status: input.status ?? ("published" as const),
  };
  const select = selectionOf(names, input.fields);
  const given = [
    ...(input.fields ?? []),
    ...filterKeys(where),
    ...parseSortKeys(input.sort).map(key => key.field),
  ];

  /** Whether the read services refuse one of `suspects` by its name, in a filter or an order. */
  const refuses = async (suspects: readonly string[]) => {
    try {
      await nextly.find({
        ...asked,
        where: { and: suspects.map(name => ({ [name]: { exists: true } })) },
        limit: 1,
        select: { id: true },
      });
      return false;
    } catch (error) {
      return refusesAName(error);
    }
  };
  /** Whether the read services withhold the field `name` from this person. */
  const withheld = async (name: string) => {
    try {
      await nextly.find({
        ...asked,
        sort: name,
        limit: 1,
        select: { id: true },
      });
      return false;
    } catch (error) {
      if (refusesAName(error)) return true;
      throw error;
    }
  };
  const page = async (offset: number, limit: number) => {
    try {
      return await nextly.find({
        ...asked,
        ...(where === undefined ? {} : { where }),
        ...(sort === undefined ? {} : { sort }),
        ...(select === undefined ? {} : { select }),
        unknownSort: "refuse",
        offset,
        limit,
      });
    } catch (error) {
      throw await queryRefusal(names, error, given, refuses);
    }
  };

  const start = startOf(input);
  /** The entries of `read` as the run asked to see them, each marked that has a draft waiting. */
  const listed = (read: readonly ContentItem[]) =>
    listedEntries(
      names.source,
      read,
      input.locale,
      items => shown(items, names, input),
      id => showsDraft(nextly, { collection, id }, input.locale)
    );
  /**
   * Refuses a name in `fields` that is no field the person may read, by what the first read of
   * the run answered. Only where the list begins: a field a rule shows on some entries alone is
   * on one page and not on the next, so a later page leaves out a name none of its entries
   * carries, whatever the name is: an unknown, a hidden and a withheld one are left out alike.
   */
  const judgeFields = async (read: readonly ContentItem[]) => {
    if (input.after !== undefined) return;
    await assertFieldsReadable(names, input.fields, read, withheld);
  };

  /**
   * What was read: the entries to show, how many of the list's rows were asked for, and what the
   * last read says of the rest. The place in the list is counted in the rows asked for, never in
   * the entries handed back: a read hook may drop rows of a page once it is read, even all of
   * them, or add some, or turn the page around, and the next page still starts right after it.
   */
  interface Reached {
    readonly items: ContentItem[];
    readonly passed: number;
    readonly last: Awaited<ReturnType<typeof page>>["meta"];
  }

  /**
   * One page. One over the size a page is held to is not cut, since a hook may have moved its
   * entries: it is read again from the same place with fewer rows, until what comes back fits.
   * The rows asked for shrink every time, so this ends whatever a hook adds, and one row alone is
   * answered whole however large.
   */
  const onePage = async (): Promise<Reached> => {
    let limit = start.size;
    let found = await page(start.offset, limit);
    const read = found.items.map(asJson);
    // Before the page is read again, so a refusal never depends on its size.
    await judgeFields(read);
    let items = await listed(read);
    let fit = howManyFit(items);
    while (fit < items.length && limit > 1) {
      limit = Math.max(1, Math.min(fit, limit - 1));
      found = await page(start.offset, limit);
      items = await listed(found.items.map(asJson));
      fit = howManyFit(items);
    }
    return { items, passed: limit, last: found.meta };
  };

  /**
   * Every page in turn, in the largest there are, whatever size a cursor holds: only the last
   * cursor is handed out, so smaller ones would be more reads for the same entries. It ends at
   * the stated most of rows passed as well as of entries, so a list whose entries a hook drops is
   * not read to its end in one run. A page to which a hook added more entries than there is room
   * for is read again with fewer rows, and left to the next run where not even one row's fit. One
   * row alone is answered whole, whatever a hook adds to it, so a run always gets on.
   */
  const everyPage = async (): Promise<Reached> => {
    const read: ContentItem[] = [];
    let passed = 0;
    // Set by the first page, which is always kept.
    let last!: Reached["last"];
    do {
      const room = LIST_ALL_MOST - read.length;
      let limit = Math.min(PAGE_MOST, LIST_ALL_MOST - passed);
      let found = await page(start.offset + passed, limit);
      while (found.items.length > room && limit > 1) {
        // As many rows as would fit if each brought what these did, and always fewer than now.
        limit = Math.max(
          1,
          Math.min(limit - 1, Math.floor((limit * room) / found.items.length))
        );
        found = await page(start.offset + passed, limit);
      }
      // The last page kept says that there is more, and its cursor starts at this one.
      if (found.items.length > room && read.length > 0) break;
      passed += limit;
      read.push(...found.items.map(asJson));
      last = found.meta;
    } while (
      last.hasNext &&
      passed < LIST_ALL_MOST &&
      read.length < LIST_ALL_MOST
    );
    await judgeFields(read);
    return { items: await listed(read), passed, last };
  };

  const all = input.all === true;
  const { items, passed, last } = await (all ? everyPage() : onePage());
  return {
    items,
    meta: {
      limit: all ? LIST_ALL_MOST : start.size,
      next: last.hasNext
        ? cursorOf({
            o: start.offset + passed,
            // The size that was asked for, also where this page was read with fewer rows.
            l: start.size,
            f: listFingerprint(input),
          })
        : null,
      // A total the services counted only so far is no total.
      total: last.totalCapped === true ? null : last.total,
      // The page ended early at its size, and the next one goes on from there.
      truncated: !all && passed < start.size && last.hasNext,
    },
    ...(items.some(item => item._draft === "waiting")
      ? { _note: LISTED_WITHOUT_DRAFTS }
      : {}),
  };
}

/** The codes a read answers with for an entry it can't hand this person. */
const NOT_THEIRS: ReadonlySet<string> = new Set(["NOT_FOUND", "FORBIDDEN"]);

/**
 * The one answer for content that isn't there and content the person may not read: the same words
 * and code for both, so asking for an ID never tells whether an entry has it.
 */
export function noSuchContent(input: Named): NextlyError {
  return NextlyError.notFound({
    message:
      input.single === undefined
        ? `\`${input.collection ?? ""}\` has no entry with this ID that you may read.`
        : `\`${input.single}\` has no content that you may read.`,
    logContext: { reason: "content-not-found" },
  });
}

/** Whether `error` is a read's own answer that this person gets nothing, not a fault on the way. */
export function isNotTheirs(error: unknown): boolean {
  return (
    NextlyError.is(error) &&
    NOT_THEIRS.has(error.code) &&
    error.logContext?.reason !== "operation-handle-boundary"
  );
}

/** What a read by ID names: an entry of a collection, or a Single. */
export type Named = Pick<GetInput, "collection" | "single" | "id">;

/** What a read by ID asks for beside what it names. */
type AskedOfOne = Omit<Parameters<Content["findByID"]>[0], "collection" | "id">;

/** The entry, or the Single, that `named` names, as the read services answer it. */
export function readOne(
  nextly: Content,
  { collection, single, id }: Named,
  asked: AskedOfOne
): Promise<object | null> {
  return single === undefined
    ? nextly.findByID({ ...asked, collection: collection ?? "", id: id ?? "" })
    : nextly.findSingle({ ...asked, slug: single, createIfMissing: false });
}

/** Whether the draft of what `named` names is shown to the person who reads, by the read itself. */
async function showsDraft(
  nextly: Content,
  named: Named,
  locale: string | undefined
): Promise<boolean> {
  try {
    return isDraftShown(
      await readOne(nextly, named, {
        ...PLAINLY,
        ...languageOf(locale),
        ...THE_DRAFT,
        select: { id: true, [SHOWS_DRAFT]: true },
      })
    );
  } catch (error) {
    if (isNotTheirs(error)) return false;
    throw error;
  }
}

/** Reads the entry, or the Single, that `input` names. */
export async function getContent(
  context: OperationContext,
  input: GetInput
): Promise<ContentItem> {
  const nextly = contentOf(context);
  const { collection, single } = input;
  const names = await declaredNames(
    single === undefined
      ? { kind: "collection", slug: collection ?? "" }
      : { kind: "single", slug: single }
  );
  const select = selectionOf(names, input.fields);
  const asked = {
    ...PLAINLY,
    ...languageOf(input.locale),
    ...(input.draft === true
      ? THE_DRAFT
      : { status: input.status ?? ("published" as const) }),
    ...(select === undefined
      ? {}
      : { select: { ...select, [SHOWS_DRAFT]: true } }),
  };
  let found: object | null;
  try {
    found = await readOne(nextly, input, asked);
  } catch (error) {
    throw isNotTheirs(error) ? noSuchContent(input) : error;
  }
  if (found === null) throw noSuchContent(input);
  const item = asJson(found);
  // Judged once the entry is read, so an ID that names none is answered before any field is. A
  // field with a read rule that this entry doesn't carry is one the rule withheld.
  await assertFieldsReadable(names, input.fields, [item], () =>
    Promise.resolve(true)
  );
  return gottenEntry(
    names.source,
    item,
    input,
    items => shown(items, names, input),
    () => showsDraft(nextly, input, input.locale)
  );
}
