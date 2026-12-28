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
import { withinBytes } from "./page-cap";
import { withRichTextAsMarkdown } from "./rich-text";

/** The most entries `--all` lists, following the pages: past it, the next page's cursor is given. */
const LIST_ALL_MOST = 1_000;

/** What every read asks for whatever it reads: links as IDs, and no hidden field. */
const PLAINLY = { depth: 0, showHiddenFields: false } as const;

/**
 * The site's content as the run path hands it. Both operations are judged on what they name, so
 * the run path always hands it; a door that gave none is a fault of the door, not of the person.
 */
function contentOf(context: OperationContext) {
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

/**
 * The language a read is asked for, where one is: one the site has. The read services take a code
 * they don't know as the site's own language, which would answer one language as another.
 */
function languageOf(locale: string | undefined): { locale?: string } {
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
function asJson(item: object): ContentItem {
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
  const most = input.all === true ? LIST_ALL_MOST : start.size;
  // With `--all`, read in the largest pages whatever size a cursor holds: only the last cursor
  // is handed out, so smaller ones would be more reads for the same entries.
  const size = input.all === true ? PAGE_MOST : start.size;
  const read: ContentItem[] = [];
  /**
   * How many of the list's rows were asked for so far. The place in the list is counted in these,
   * never in the entries handed back: a read hook may drop rows of a page once it is read, even
   * all of them, so an empty page is not the end either.
   */
  let passed = 0;
  let more: boolean;
  let total: number | null;
  // One page, or with `--all` every page in turn. It ends at the stated most of rows passed as
  // well as of entries, so a list whose entries a hook drops is not read to its end in one run.
  do {
    const limit = Math.min(size, most - passed);
    const found = await page(start.offset + passed, limit);
    passed += limit;
    read.push(...found.items.map(asJson));
    // A total the services counted only so far is no total.
    total = found.meta.totalCapped === true ? null : found.meta.total;
    more = found.meta.hasNext;
  } while (input.all === true && more && passed < most && read.length < most);

  // Judged where the list begins. A field a rule shows on some entries alone is on one page and
  // not on the next, so a later page leaves out a name none of its entries carries, whatever the
  // name is: an unknown, a hidden and a withheld one are left out alike.
  if (input.after === undefined) {
    await assertFieldsReadable(names, input.fields, read, withheld);
  }
  const whole = await shown(read, names, input);
  const items = input.all === true ? whole : withinBytes(whole);
  const truncated = items.length < whole.length;
  // A page cut at its size goes on after the entries kept. Where a hook dropped rows from among
  // them, that is before the first one left out, never after it: an entry may come twice, and
  // none is passed over.
  const reached = truncated ? Math.min(items.length, passed) : passed;
  return {
    items,
    meta: {
      limit: most,
      next:
        more || truncated
          ? cursorOf({
              o: start.offset + reached,
              l: start.size,
              f: listFingerprint(input),
            })
          : null,
      total,
      truncated,
    },
  };
}

/** The codes a read answers with for an entry it can't hand this person. */
const NOT_THEIRS: ReadonlySet<string> = new Set(["NOT_FOUND", "FORBIDDEN"]);

/**
 * The one answer for content that isn't there and content the person may not read: the same words
 * and code for both, so asking for an ID never tells whether an entry has it.
 */
function noSuchContent(input: GetInput): NextlyError {
  return NextlyError.notFound({
    message:
      input.single === undefined
        ? `\`${input.collection ?? ""}\` has no entry with this ID that you may read.`
        : `\`${input.single}\` has no content that you may read.`,
    logContext: { reason: "content-not-found" },
  });
}

/** Whether `error` is a read's own answer that this person gets nothing, not a fault on the way. */
function isNotTheirs(error: unknown): boolean {
  return (
    NextlyError.is(error) &&
    NOT_THEIRS.has(error.code) &&
    error.logContext?.reason !== "operation-handle-boundary"
  );
}

/** Reads the entry, or the Single, that `input` names. */
export async function getContent(
  context: OperationContext,
  input: GetInput
): Promise<ContentItem> {
  const nextly = contentOf(context);
  const { collection, single, id } = input;
  const names = await declaredNames(
    single === undefined
      ? { kind: "collection", slug: collection ?? "" }
      : { kind: "single", slug: single }
  );
  const select = selectionOf(names, input.fields);
  const asked = {
    ...PLAINLY,
    ...languageOf(input.locale),
    status: input.status ?? ("published" as const),
    ...(select === undefined ? {} : { select }),
  };
  let found: object | null;
  try {
    found =
      single === undefined
        ? await nextly.findByID({
            ...asked,
            collection: collection ?? "",
            id: id ?? "",
          })
        : await nextly.findSingle({
            ...asked,
            slug: single,
            createIfMissing: false,
          });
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
  const [whole] = await shown([item], names, input);
  return whole;
}
