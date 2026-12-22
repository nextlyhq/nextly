/**
 * The translation queue endpoint — one language's missing and out-of-date FIELDS, one
 * document at a time.
 *
 *   GET /api/translations/fields?locale=es&state=missing&limit=50&cursor=
 *
 * The worklist (`GET /api/translations`) answers for a LANGUAGE — which documents are
 * untranslated, unreviewed — and its paging holds only while nobody translates. This
 * endpoint answers for a document's FIELDS, and pages by a cursor that survives a save:
 * a document translated mid-run leaves the list without shifting the page under the
 * reader, and there is no cap past which work silently stops being listed.
 *
 * Read-only, authenticated like the worklist, and answered only for what the caller may
 * read: the coarse read gate narrows the sources before anything is queried, each
 * collection's own read rules run per row inside `listEntries`, and a field whose read
 * rule refuses it in a language is absent from that language's values (`_allLocales` is
 * stripped per language), so the queue names no field its caller may not see. A held
 * draft's record is used only for a document the caller may update in the language, as a
 * read is given a held draft only there: for any other document the live record stands.
 *
 * The pure parts — the cursor, the merge order, the per-field classification — live in
 * `domains/i18n/services/translation-queue-service`. This module is the fan-out around
 * them, on the same shape as the worklist's: parse, authorize, delegate, respond.
 *
 * @module api/translation-queue
 */

import { container, getService } from "../di";
import { getAdapterFromDI } from "../dispatcher/helpers/di";
import { isBlank } from "../domains/i18n/blank-value";
import { COMPANION_UPDATED_AT_COLUMN } from "../domains/i18n/companion-columns";
import { appLocalization } from "../domains/i18n/configured-locales";
import {
  mayUpdateInEach,
  type TranslatedDocument,
} from "../domains/i18n/pipeline/document-access";
import { translationUnits } from "../domains/i18n/pipeline/units";
import {
  documentLanguageKey,
  fieldProvenanceOf,
  provenanceFieldsOf,
} from "../domains/i18n/provenance/field-status";
import { translationProvenancePresent } from "../domains/i18n/provenance/record-provenance";
import { buildCompanionSchema } from "../domains/i18n/runtime/companion-io";
import { resolveCompanionColumn } from "../domains/i18n/runtime/companion-readiness";
import {
  byQueueOrder,
  classifyQueueFields,
  decodeQueueCursor,
  encodeQueueCursor,
  fieldsHeldToUnits,
  hasNestedTexts,
  QUEUE_COUNT_CAP,
  QUEUE_COUNT_PAGE,
  QUEUE_PAGE_READ_BUDGET,
  queueUnitsOf,
  readableInRead,
  tallyQueueUnits,
  type QueueCursor,
} from "../domains/i18n/services/translation-queue-service";
import {
  AUTHORIZATION_CONCURRENCY,
  countIsTrustworthy,
  classifyForWorklist,
  hasTranslatableFields,
  inBoundedBatches,
  notConsultedSources,
  planWorklistFanOut,
  worklistId,
  worklistTitle,
  worklistTotalPages,
  worklistUpdatedAt,
  type LocalizedCollectionRef,
} from "../domains/i18n/services/translation-worklist-service";
import {
  TRANSLATION_QUEUE_WORK,
  type QueueCounts,
  type QueueDocument,
  type TranslationQueueResponse,
  type TranslationQueueWork,
} from "../domains/i18n/translation-queue-states";
import { resolveSingleDocumentId } from "../domains/singles/services/single-document-access";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import type { CollectionsHandler } from "../services/collections-handler";
import type { ReadCaller } from "../services/dashboard/readable-resources";
import {
  anyFieldGroupHasAccessRule,
  hasFieldAccessRule,
} from "../shared/lib/field-level-registry";
import { rowsReadOf } from "../types/pagination";

import { readCaller, PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { respondList, type PaginationMeta } from "./response-shapes";
import {
  assertConfiguredLocale,
  authenticatedLocaleRead,
  localizedCollections,
  parseLimit,
  readableLocalizedSources,
} from "./translations";
import { withErrorHandler } from "./with-error-handler";

/**
 * The work asked for, from `?state=`. Defaulted rather than required: "what is
 * missing" is the question the queue exists for, as it is for the worklist.
 */
function parseWork(raw: string | null): TranslationQueueWork {
  if (raw === null || raw === "") return "missing";
  const match = TRANSLATION_QUEUE_WORK.find(work => work === raw);
  if (match === undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: "state",
          code: "invalid_state",
          message: `Unknown queue state "${raw}". Expected one of: ${TRANSLATION_QUEUE_WORK.join(", ")}.`,
        },
      ],
    });
  }
  return match;
}

/**
 * The seek predicate for one collection's next page: rows standing strictly after
 * `position` in the queue's order. The read is sorted `-updatedAt` and the id breaks
 * the ties the sort key leaves (`sort-order.ts` appends it, ascending), so "after" is
 * an earlier updatedAt, or the same one with a greater id. Spelled as a compound
 * filter rather than an offset, because an offset counts ROWS and a saved document is
 * one fewer row — everything after it would shift up one place and the next page
 * would step over it. A position names a row, and the seek asks for the rows past
 * that row, however many remain.
 */
function seekAfter(
  position: readonly [string, string]
): Record<string, unknown> {
  const [updatedAt, id] = position;
  return {
    or: [
      { updatedAt: { less_than: updatedAt } },
      {
        and: [
          { updatedAt: { equals: updatedAt } },
          { id: { greater_than: id } },
        ],
      },
    ],
  };
}

/** The values every language holds beside a row, where the read carried them. */
function perLanguageOf(
  row: Record<string, unknown>
): Record<string, Record<string, unknown>> {
  const every = row._allLocales;
  const out: Record<string, Record<string, unknown>> = {};
  if (typeof every !== "object" || every === null) return out;
  for (const [name, values] of Object.entries(
    every as Record<string, unknown>
  )) {
    if (
      typeof values === "object" &&
      values !== null &&
      !Array.isArray(values)
    ) {
      out[name] = values as Record<string, unknown>;
    }
  }
  return out;
}

/**
 * The row a collection document's title is read from. The read is in the worked-on
 * language with no fallback, so a title that language does not hold yet reads blank,
 * and a document with missing work is the one most likely to lack it. Each blank field
 * takes the default language's value from the values beside the row, which hold only
 * what the caller may read in that language.
 */
function titleRowOf(
  row: Record<string, unknown>,
  defaultLocale: string
): Record<string, unknown> {
  const named: Record<string, unknown> = { ...row };
  for (const [name, values] of Object.entries(perLanguageOf(row))) {
    const own = named[name];
    const blank =
      own === undefined ||
      own === null ||
      (typeof own === "string" && own.trim() === "");
    if (blank && values[defaultLocale] !== undefined) {
      named[name] = values[defaultLocale];
    }
  }
  return named;
}

/** One language's overview entry, where the read carried one. */
interface FieldAnswer {
  origin?: string;
  sourceLocale?: string;
  outOfDate?: boolean;
  /** Each text's record by its path, where a held draft records a field's texts one by one. */
  texts?: Record<string, FieldAnswer>;
}

function overviewOf(
  row: Record<string, unknown>,
  locale: string
):
  | {
      stale?: boolean;
      pendingChange?: boolean;
      fields?: Record<string, FieldAnswer>;
    }
  | undefined {
  const all = row._translations;
  if (typeof all !== "object" || all === null) return undefined;
  const mine = (all as Record<string, unknown>)[locale];
  if (typeof mine !== "object" || mine === null) return undefined;
  return mine;
}

/** A field's label as its schema names it, or its name where it names none. */
function labelOfField(
  fields: readonly unknown[] | undefined,
  name: string
): string {
  const field = (fields ?? []).find(
    f =>
      typeof f === "object" &&
      f !== null &&
      (f as { name?: unknown }).name === name
  );
  const label =
    typeof field === "object" && field !== null
      ? (field as { label?: unknown }).label
      : undefined;
  return typeof label === "string" && label.trim() !== "" ? label : name;
}

/**
 * Where no held draft of `locale` was read for a document, which is every
 * document on an installation whose table of where values came from is not
 * there yet, the language's own overview says whether a saved change is
 * waiting in it (`pendingChange`, read from the saved versions and not from
 * that table). Where one is, a field the language holds no value of may stand
 * in that draft, so none of them is called missing work: offered, a
 * translator would write over text someone has waiting.
 *
 * Only the blank fields are held back, and nothing is called out of date by
 * this: the record says no more than the overview did.
 */
function draftedByPendingChange(
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  locale: string,
  overview: { pendingChange?: boolean } | undefined
): Record<string, FieldAnswer> | undefined {
  if (overview?.pendingChange !== true) return undefined;
  const drafted: Record<string, FieldAnswer> = {};
  for (const [name, values] of Object.entries(perLanguage)) {
    if (name !== "id" && isBlank(values[locale])) drafted[name] = {};
  }
  return drafted;
}

/**
 * The fields of `locale` a draft stands in for, in the document: its held drafts where they were
 * read, else the fields its language's pending change leaves blank. One answer for the fields and
 * the units alike, so a text a draft holds is missing work for neither.
 */
function draftedFieldsOf(
  doc: Record<string, unknown>,
  locale: string,
  drafted: Record<string, FieldAnswer> | undefined
): Record<string, FieldAnswer> | undefined {
  return (
    drafted ??
    draftedByPendingChange(perLanguageOf(doc), locale, overviewOf(doc, locale))
  );
}

/**
 * One document's fields that are the work asked for, judged from what its read
 * carried: every language's values and the overview beside them, and this
 * language's held-draft records where they were read. The one place a
 * collection's row and a Single's document are classified, so neither drifts
 * from the other.
 */
function fieldsOfDocument(args: {
  work: TranslationQueueWork;
  locale: string;
  defaultLocale: string;
  /** The document, as the read carried it. */
  doc: Record<string, unknown>;
  /**
   * The held drafts of `locale` in the document, by field. Undefined where
   * none were read, and then the language's own answer stands in for them; an
   * empty record where a draft was read but its check refused the caller — no
   * record of it is used, and the language's own answer does not stand in for
   * a draft the caller may not see.
   */
  drafted: Record<string, FieldAnswer> | undefined;
  /** Each field's label, by name, from its schema. */
  labelOf: (name: string) => string;
}): ReturnType<typeof classifyQueueFields> {
  const { work, locale, defaultLocale, doc, drafted, labelOf } = args;
  const perLanguage = perLanguageOf(doc);
  const overview = overviewOf(doc, locale);
  return classifyQueueFields({
    work,
    locale,
    defaultLocale,
    perLanguage,
    // The read's own verdict on each field in each language, made on this
    // row: what it kept beside the row is what the caller may read.
    mayRead: readableInRead(perLanguage),
    provenance: overview?.fields,
    drafted: draftedFieldsOf(doc, locale, drafted),
    documentOutOfDate: overview?.stale === true,
    labelOf,
  });
}

/**
 * Whether a collection's own count of its queue work may be shown to its caller.
 *
 * The count is the queue condition's answer, and the condition compares every
 * translatable column whatever the caller may read. A field read rule can hide a
 * field from the caller — in a language, on a row, or outright — and the count
 * would still find a document whose only work is in that field, so the total
 * would tell its caller what the field holds. Only where no field of the
 * collection, and no field of any field group, carries a read rule does every
 * document the count finds hold work the caller is shown.
 */
function countShowsOnlyReadableWork(slug: string): boolean {
  return (
    !hasFieldAccessRule("collection", slug, "read") &&
    !anyFieldGroupHasAccessRule("read")
  );
}

/**
 * One source's page answer, carried so the cut below can place its cursor: its slug,
 * the documents it classified, whether its read failed (named, and cursorless), how
 * many rows the read returned, and how many documents remain for it where its count ran.
 */
interface SourceAnswer {
  slug: string;
  failed: boolean;
  documents: QueueDocument[];
  /** Rows the read returned, against `limit` — the exhausted test. */
  readCount: number;
  /**
   * Whether the source was read to its end, where a page read it more than once
   * ({@link QUEUE_PAGE_READ_BUDGET}) and `readCount` no longer says so alone.
   */
  exhausted?: boolean;
  /** Documents left for this source after this page, where its count ran. */
  remaining: number | null;
  /**
   * Where the read's last row stands, `[updatedAt, id]`, whether or not that
   * row held work. Absent where the read returned no rows.
   */
  lastRead?: [string, string];
}

/**
 * Whether a collection's translations table can be asked where its values came from,
 * built the way the source-review pipeline builds its own — from the registry record,
 * so a collection held in the registry rather than declared in configuration answers
 * too. `null` where the collection keeps no per-language values at all.
 */
function companionFor(
  record: {
    slug: string;
    tableName: string;
    fields: readonly unknown[];
    hasStatus: boolean;
  },
  dialect: Parameters<typeof buildCompanionSchema>[0]["dialect"]
) {
  return buildCompanionSchema({
    slug: record.slug,
    tableName: record.tableName,
    fields: record.fields as Parameters<
      typeof buildCompanionSchema
    >[0]["fields"],
    dialect,
    status: record.hasStatus,
  });
}

/**
 * The queue's page travels as {@link TranslationQueueResponse} from
 * `translation-queue-states` — the wire shape the admin reads, kept beside the
 * work vocabulary it is phrased in — sent as the canonical list envelope, whose
 * paging fields its meta carries beside the queue's own. A source read to its
 * limit is left ACTIVE in the cursor whether or not more followed it, and the
 * next page settles that — so "maybe more" never has to be a third state on
 * the wire, and a confirming empty page is the way a run ends.
 */

/**
 * One document's queue units: its translation units, read as the caller by the units read, that
 * are the work asked for. The same reading the translation page lists a document's texts by, so a
 * text inside a group, a row or a component is a unit of its own and one the caller may not read
 * is none. `null` where the read failed: the source is then named as not consulted, as any failed
 * read of it is, and no document of it reads as having no work.
 */
async function unitsOfDocument(args: {
  document: TranslatedDocument;
  caller: ReadCaller;
  request: Request;
  locale: string;
  work: TranslationQueueWork;
  defaultLocale: string;
  /** The queue's own read of the document, every language beside it. */
  doc: Record<string, unknown>;
  fields: readonly unknown[] | undefined;
  /** The fields a draft stands in for ({@link draftedFieldsOf}). */
  drafted: Record<string, FieldAnswer> | undefined;
}): Promise<ReturnType<typeof queueUnitsOf> | null> {
  try {
    const { units } = await translationUnits(
      args.document,
      {
        user: args.caller.user,
        ...(args.caller.authenticatedScope === undefined
          ? {}
          : { authenticatedScope: args.caller.authenticatedScope }),
        request: args.request,
      },
      { locale: args.locale }
    );
    return queueUnitsOf({
      units,
      work: args.work,
      defaultLocale: args.defaultLocale,
      perLanguage: perLanguageOf(args.doc),
      fields: args.fields,
      drafted: args.drafted,
    });
  } catch {
    return null;
  }
}

/**
 * One document's work as the queue shows it: its fields, each held to the texts in it the caller
 * may read ({@link fieldsHeldToUnits}), and its queue units. The one reading for a collection's
 * document and a Single, so neither judges a document apart from the other. `null` where its
 * units could not be read; both lists empty where the caller is shown no work in it.
 */
async function documentWork(args: {
  document: TranslatedDocument;
  caller: ReadCaller;
  request: Request;
  locale: string;
  work: TranslationQueueWork;
  defaultLocale: string;
  /** The queue's own read of the document, every language beside it. */
  doc: Record<string, unknown>;
  /** The kind's schema fields. */
  fields: readonly unknown[] | undefined;
  /** This language's held-draft records the caller is shown, where read. */
  drafted: Record<string, FieldAnswer> | undefined;
}): Promise<
  | (Pick<QueueDocument, "fields"> & {
      units: NonNullable<QueueDocument["units"]>;
    })
  | null
> {
  const fields = fieldsOfDocument({
    work: args.work,
    locale: args.locale,
    defaultLocale: args.defaultLocale,
    doc: args.doc,
    drafted: args.drafted,
    labelOf: name => labelOfField(args.fields, name),
  });
  const units = await unitsOfDocument({
    document: args.document,
    caller: args.caller,
    request: args.request,
    locale: args.locale,
    work: args.work,
    defaultLocale: args.defaultLocale,
    doc: args.doc,
    fields: args.fields,
    drafted: draftedFieldsOf(args.doc, args.locale, args.drafted),
  });
  if (units === null) return null;
  return {
    fields: fieldsHeldToUnits(
      fields,
      args.fields,
      units.byField,
      units.readableFields
    ),
    units: units.units,
  };
}

/**
 * How many documents a collection's source has left after this page, as the
 * page reports it. The collection's own count, where every document it finds
 * holds work the caller is shown and this page kept every row it read: a row
 * the read's own rules left no readable field of is left out here while the
 * count still finds it, and its count would say work is left that no page
 * offers. Otherwise the documents this page found, which the caller is shown:
 * the count would also find documents whose only work is in a field the
 * caller may not read. The rest of such a collection's work is counted as
 * each later page finds it. A count whose condition asks held drafts is
 * refused the same way, whatever the caller: its condition matches a document
 * through a held draft alone, and a held draft is shown only to a caller who
 * may update the document — one standing on a later page is beyond these
 * equalities, and counted, the total would name work no page offers this
 * caller. A kind read without the queue's condition counts every document its
 * read finds, work or none, so its total is never shown: this page's
 * documents stand in for it, as they do for a count refused.
 */
function sourceRemaining(args: {
  totalDocs: unknown;
  /** Whether the collection's own count may be shown at all. */
  countShown: boolean;
  shown: number;
  returned: number;
  rowsRead: number;
}): number | null {
  if (typeof args.totalDocs !== "number") return null;
  const everyRowShown =
    args.shown === args.returned && args.returned === args.rowsRead;
  return args.countShown && everyRowShown ? args.totalDocs : args.shown;
}

/**
 * What the count reads and whether it can be exact. It reads every collection the `all` filter
 * reads, whatever the page's own filter, and is exact only where every collection the caller
 * may read is among them and can tell both halves: a collection whose staleness probe failed is
 * left out of every read, and one with no stamp column cannot be asked for its out-of-date half,
 * so either leaves the numbers a floor.
 */
function countPlan<T extends LocalizedCollectionRef>(
  capability: { collections: T[]; probeFailed: string[] } | null,
  localized: readonly T[],
  readable: ReadonlySet<string>
): { sources: T[]; complete: boolean } {
  const known = capability?.collections ?? localized;
  const silentOnStaleness = classifyForWorklist(
    known,
    "stale",
    readable
  ).unanswerable;
  return {
    sources: classifyForWorklist(known, "missing", readable).eligible,
    complete:
      capability !== null &&
      capability.probeFailed.length === 0 &&
      silentOnStaleness.length === 0,
  };
}

/** A localized collection as the registry describes it, with what its reads need. */
type LocalizedSource = Awaited<ReturnType<typeof localizedCollections>>[number];

/** Where a source's read starts: after a row already read, or from its start. */
type SourcePosition = NonNullable<QueueCursor["collections"][string]>;

/**
 * What every read of a source shares within one request: the caller and the language,
 * each localized collection's record by slug, and the store held drafts are read from,
 * where values' origins are recorded at all.
 */
interface SourceReadContext {
  handler: CollectionsHandler;
  caller: ReadCaller;
  request: Request;
  locale: string;
  defaultLocale: string;
  bySlug: ReadonlyMap<string, LocalizedSource>;
  adapter: ReturnType<typeof getAdapterFromDI>;
  drizzle: Parameters<typeof fieldProvenanceOf>[0] | undefined;
  provenancePresent: boolean;
}

/**
 * A source that could not be consulted: named, with no documents and no cursor, so one
 * failure does not empty the page for every source that answered.
 */
function failedSource(slug: string): SourceAnswer {
  return { slug, failed: true, documents: [], readCount: 0, remaining: null };
}

/**
 * The read options of one page of a source, as the worklist's read states them.
 */
function sourceListParams(
  ctx: SourceReadContext,
  args: {
    slug: string;
    position: SourcePosition | undefined;
    work: TranslationQueueWork;
    limit: number;
    nested: boolean;
  }
): Parameters<CollectionsHandler["listEntries"]>[0] {
  return {
    collectionName: args.slug,
    user: ctx.caller.user,
    ...(ctx.caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: ctx.caller.authenticatedScope }),
    // The coarse read gate was already decided for this collection, by
    // `canReadEntity` — attesting it here elides only that redundant
    // re-check, as the worklist's read does. The read that follows still
    // applies the collection's field-level rules against the real user.
    routeAuthorized: true,
    // The queue's own condition, which no caller's filter can carry. A
    // kind whose texts nest is read without it: the condition compares
    // each top-level value whole and cannot see a text missing inside
    // one, so each document's units decide its work instead.
    ...(args.nested
      ? {}
      : { translationQueueFilter: { locale: ctx.locale, work: args.work } }),
    ...(args.position === undefined
      ? {}
      : { where: seekAfter(args.position) as never }),
    limit: args.limit,
    sort: "-updatedAt",
    depth: 0,
    // The lifecycle scope is stated, as the worklist states it: a
    // document still in draft is absent from no state, because it is
    // precisely the document a translator needs before it is published.
    status: "all" as const,
    // The language being worked on, with no fallback: a field it holds
    // no value of reads as absent, which is what "missing" means here —
    // and no other language's text stands in for it.
    locale: ctx.locale,
    fallbackLocale: false,
    // Every language's values beside each row, each language withheld
    // where a read rule refuses it there — the source and the current
    // value of every field, in one read.
    translations: "all",
    // The per-language overview, whose staleness answer and per-field
    // records the classification reads.
    translationStatus: true,
  };
}

/**
 * One page of a source's rows, as the read returned them. `null` where the source could
 * not be consulted: a FAILED read is not an empty collection, as on the worklist, and a
 * count that contradicts its own rows did not run, so its rows are left out and
 * `notConsulted` keeps ONE meaning.
 */
async function readSourceRows(
  ctx: SourceReadContext,
  args: Parameters<typeof sourceListParams>[1]
): Promise<{
  docs: Record<string, unknown>[];
  rowsRead: ReturnType<typeof rowsReadOf>;
  totalDocs: unknown;
} | null> {
  const result = await ctx.handler
    .listEntries(sourceListParams(ctx, args))
    .catch(() => null);
  if (result?.success !== true || result.data === null) return null;
  const docs = (result.data.docs ?? []) as Record<string, unknown>[];
  if (!countIsTrustworthy(result.data.totalDocs, docs.length)) return null;
  // The rows the query returned, before the read's hooks had them. Where
  // the next page starts and whether the read filled its limit are read
  // off these, so a hook that turns the page around or hands back fewer
  // rows moves neither.
  const rowsRead = result.data.rowsRead ?? rowsReadOf(docs);
  return { docs, rowsRead, totalDocs: result.data.totalDocs };
}

/**
 * The held-draft records of a page's documents, read together. Where values' origins are
 * recorded, the held drafts are too, so a field drafted text stands in is left out of the
 * missing work, and the draft is judged by its own answer rather than by the live value
 * still shown. None where origins are not recorded or the collection keeps no
 * per-language values; `null` where they could not be read, which is not "no held
 * drafts": every drafted field would be offered as missing work.
 */
async function heldDraftsOf(
  ctx: SourceReadContext,
  record: LocalizedSource | undefined,
  ids: readonly string[]
): Promise<Map<string, Record<string, FieldAnswer>> | null> {
  const { adapter, drizzle } = ctx;
  if (adapter === undefined || drizzle === undefined || record === undefined)
    return new Map();
  const companion = companionFor(record, adapter.dialect);
  if (companion === null) return new Map();
  return fieldProvenanceOf(
    drizzle,
    adapter.dialect,
    {
      scopeKind: "collection",
      scopeSlug: record.slug,
      ...provenanceFieldsOf(companion.localizedFields),
    },
    ids,
    "draft"
  ).catch(() => null);
}

/**
 * The held-draft records of a page's documents the caller is shown. A held draft is
 * shown only to a caller who may update the document in this language, so its record
 * is used only there; for any other document the live record stands. `null` where
 * either half could not be had.
 */
async function heldDraftsShown(
  ctx: SourceReadContext,
  slug: string,
  record: LocalizedSource | undefined,
  docs: readonly Record<string, unknown>[]
): Promise<Map<string, Record<string, FieldAnswer>> | null> {
  const ids = docs.map(doc => worklistId(doc));
  const drafted = await heldDraftsOf(ctx, record, ids);
  if (drafted === null) return null;
  return draftsShownTo(
    { kind: "collection", slug },
    ctx.caller,
    ctx.locale,
    ids,
    drafted
  );
}

/** One row of a collection as the queue lists it, with the work found in it. */
function collectionQueueDocument(
  ctx: SourceReadContext,
  coll: LocalizedCollectionRef,
  record: LocalizedSource | undefined,
  doc: Record<string, unknown>,
  found: NonNullable<Awaited<ReturnType<typeof documentWork>>>
): QueueDocument {
  return {
    kind: "collection",
    collection: coll.slug,
    collectionLabel: coll.label,
    id: worklistId(doc),
    title: worklistTitle(
      titleRowOf(doc, ctx.defaultLocale),
      record?.useAsTitle
    ),
    updatedAt: worklistUpdatedAt(doc.updatedAt ?? doc.updated_at),
    fields: found.fields,
    units: found.units,
  };
}

/**
 * The documents of a page's rows that hold work the caller is shown. A document whose
 * only work is in texts the caller may not read has no work here, and is not counted
 * either (see {@link sourceRemaining}). `null` where a document's units could not be
 * read, which is not "no units": the source is named as unconsulted, as a failed read is.
 */
async function documentsOfRows(
  ctx: SourceReadContext,
  args: {
    coll: LocalizedCollectionRef;
    record: LocalizedSource | undefined;
    work: TranslationQueueWork;
    docs: readonly Record<string, unknown>[];
    shown: ReadonlyMap<string, Record<string, FieldAnswer>>;
  }
): Promise<QueueDocument[] | null> {
  const documents: QueueDocument[] = [];
  for (const doc of args.docs) {
    const id = worklistId(doc);
    const found = await documentWork({
      document: { kind: "collection", slug: args.coll.slug, id },
      caller: ctx.caller,
      request: ctx.request,
      locale: ctx.locale,
      work: args.work,
      defaultLocale: ctx.defaultLocale,
      doc,
      fields: args.record?.fields,
      drafted: args.shown.get(documentLanguageKey(id, ctx.locale)),
    });
    if (found === null) return null;
    if (found.fields.length === 0 && found.units.length === 0) continue;
    documents.push(
      collectionQueueDocument(ctx, args.coll, args.record, doc, found)
    );
  }
  return documents;
}

/**
 * Whether a collection's own count may stand for what it has left (see
 * {@link sourceRemaining}). Never for a kind read without the queue's condition, nor
 * where the count could name work the caller is not shown. A count can name a document
 * whose only match is a held draft where the queue's condition asks held drafts, which
 * it does wherever origins are recorded and the work is not `missing`. Such a match is
 * work the caller is shown only where they may update the document, and one standing on
 * a later page is beyond what this page's equalities can see — so there the count is
 * refused and this page's documents stand in for it.
 */
function collectionCountShown(
  ctx: SourceReadContext,
  slug: string,
  nested: boolean,
  work: TranslationQueueWork
): boolean {
  const countMayNameHeldDrafts = work !== "missing" && ctx.provenancePresent;
  return !nested && countShowsOnlyReadableWork(slug) && !countMayNameHeldDrafts;
}

/**
 * One page of one collection's work: read from `position` for `pageWork`, at most
 * `pageLimit` rows. The page a request serves reads each source once from the cursor;
 * the count reads each from its start, page by page, through this same function, so the
 * two cannot judge a document apart.
 */
async function readSource(
  ctx: SourceReadContext,
  coll: LocalizedCollectionRef,
  position: QueueCursor["collections"][string] | undefined,
  pageWork: TranslationQueueWork,
  pageLimit: number
): Promise<SourceAnswer> {
  // Read to its end on an earlier page: nothing is asked again, and its
  // remaining count stays what it was — nothing.
  if (position === null) {
    return {
      slug: coll.slug,
      failed: false,
      documents: [],
      readCount: 0,
      remaining: 0,
    };
  }
  const record = ctx.bySlug.get(coll.slug);
  const nested = hasNestedTexts(record?.fields);
  const rows = await readSourceRows(ctx, {
    slug: coll.slug,
    position,
    work: pageWork,
    limit: pageLimit,
    nested,
  });
  if (rows === null) return failedSource(coll.slug);
  const shown = await heldDraftsShown(ctx, coll.slug, record, rows.docs);
  if (shown === null) return failedSource(coll.slug);
  const documents = await documentsOfRows(ctx, {
    coll,
    record,
    work: pageWork,
    docs: rows.docs,
    shown,
  });
  if (documents === null) return failedSource(coll.slug);
  return {
    slug: coll.slug,
    failed: false,
    documents,
    readCount: rows.rowsRead.count,
    remaining: sourceRemaining({
      totalDocs: rows.totalDocs,
      countShown: collectionCountShown(ctx, coll.slug, nested, pageWork),
      shown: documents.length,
      returned: rows.docs.length,
      rowsRead: rows.rowsRead.count,
    }),
    ...lastReadOf(rows.rowsRead.last),
  };
}

/** Where a read's last row stands, `[updatedAt, id]`; nothing where it returned none. */
function lastReadOf(
  last: ReturnType<typeof rowsReadOf>["last"]
): Pick<SourceAnswer, "lastRead"> {
  if (last === undefined) return {};
  return {
    lastRead: [worklistUpdatedAt(last.updatedAt), worklistId({ id: last.id })],
  };
}

/**
 * GET /api/translations/fields
 *
 * Query params:
 *   - locale: required. The language being worked on.
 *   - state:  one of missing | outOfDate | all (default: missing)
 *   - limit:  1..200 (default: 50) — at most this many documents per source per page
 *   - cursor: the previous answer's `meta.nextCursor`, as it was given
 *
 * Each document carries `units`: its translation units, at any depth, that are the work asked
 * for, read as the caller. A page reads a source on until it holds `limit` documents with work,
 * reaches the source's end, or has read QUEUE_PAGE_READ_BUDGET rows; a page can so come back
 * short, or empty, with a cursor that goes on. The first page of a run (no cursor) carries
 * `meta.counts`, counted from those units and read over at most QUEUE_COUNT_CAP documents.
 *
 * Where `meta.counts.exact` is false a count is a floor, not a total: it can be `{ all: 0 }`
 * while work exists further back. A screen shows such a count as not fully counted, never as
 * nothing to do.
 *
 * @experimental `units` and `meta.counts` may change until the queue screen reads them.
 */
export const getTranslationQueue = withErrorHandler(async (req: Request) => {
  const { auth, searchParams, requested } = await authenticatedLocaleRead(
    req,
    "queue"
  );
  const work = parseWork(searchParams.get("state"));
  const limit = parseLimit(searchParams.get("limit"));
  const cursor = decodeQueueCursor(searchParams.get("cursor"));

  await getCachedNextly();
  const locale = assertConfiguredLocale(requested);
  // The locale check above threw if the app has no localization, so the config
  // is here — the default language is what every missing field is missing from.
  const defaultLocale = appLocalization()?.defaultLocale ?? locale;
  const handler = container.get<CollectionsHandler>("collectionsHandler");
  const caller = await readCaller(auth);
  const adapter = getAdapterFromDI();

  const localized = await localizedCollections();
  // The staleness half of the question is only answerable where the translations
  // table records when each language was written. Resolved for the states that
  // read it, and its cost left unpaid for `missing`.
  const { readable, staleCapability } = await readableLocalizedSources(
    caller,
    locale,
    localized,
    work !== "missing"
  );
  const withCapability = staleCapability?.collections ?? localized;

  // The same classification the worklist applies. Only `outOfDate` is asked
  // as the staleness question, which drops a source that cannot answer it.
  // `all` is asked as the missing question, so it keeps every readable source
  // — its missing half is answerable everywhere, and the query's out-of-date
  // arm answers nothing where the stamp column is absent — and the ones whose
  // staleness half cannot be told are named in `unanswerable` below, without
  // dropping their rows.
  const { eligible, unanswerable } = classifyForWorklist(
    withCapability,
    work === "outOfDate" ? "stale" : "missing",
    readable
  );
  const { queried } = planWorklistFanOut(eligible, Number.POSITIVE_INFINITY);
  // Every localized source by slug: the count below reads sources the page's
  // own classification may have left out, and each is described the same way.
  const bySlug = new Map(withCapability.map(c => [c.slug, c]));

  const provenancePresent =
    adapter !== undefined ? await translationProvenancePresent(adapter) : false;
  const drizzle =
    adapter !== undefined && provenancePresent
      ? adapter.getDrizzle<never>()
      : undefined;
  // What every read of a source below shares, the page's and the count's alike.
  const sourceReads: SourceReadContext = {
    handler,
    caller,
    request: req,
    locale,
    defaultLocale,
    bySlug,
    adapter,
    drizzle,
    provenancePresent,
  };

  // One source's part of this page: read on, `limit` rows at a time, until it
  // holds `limit` documents with work, is read to its end, or has read
  // QUEUE_PAGE_READ_BUDGET rows. A kind whose texts nest is read without the
  // queue's SQL condition, so its rows may hold no work at all; reading on
  // spares the reader pages of nothing, and the budget bounds what one page
  // costs. Where the budget stops it, the cursor goes on from the last row read.
  const readSourcePage = async (
    coll: (typeof queried)[number]
  ): Promise<SourceAnswer> => {
    let position = cursor?.collections[coll.slug];
    const documents: QueueDocument[] = [];
    let read = 0;
    let answer: SourceAnswer | undefined;
    for (;;) {
      const step = await readSource(sourceReads, coll, position, work, limit);
      if (step.failed) return step;
      const first = answer === undefined;
      answer = step;
      documents.push(...step.documents);
      read += step.readCount;
      const exhausted = step.readCount < limit || step.lastRead === undefined;
      if (exhausted) {
        return first
          ? step
          : {
              ...step,
              documents,
              readCount: read,
              exhausted,
              remaining: documents.length,
            };
      }
      if (documents.length >= limit || read >= QUEUE_PAGE_READ_BUDGET) {
        return first
          ? step
          : {
              ...step,
              documents,
              readCount: read,
              exhausted: false,
              remaining: documents.length,
            };
      }
      position = step.lastRead;
    }
  };

  const perCollection = await inBoundedBatches(
    queried,
    AUTHORIZATION_CONCURRENCY,
    readSourcePage
  );

  // Each Single the caller may read, one document apiece, classified per field
  // like a collection's rows.
  const singles = await singleWork({
    locale,
    work,
    caller,
    defaultLocale,
    done: cursor?.singlesDone ?? [],
    adapter,
    provenancePresent,
    request: req,
  });

  // One source's part of the count, from its start, page by page, into
  // `counts`, with `read` rows already read before it. Whether it was counted
  // to its end comes back as `exact`.
  const countSource = async (
    coll: (typeof queried)[number],
    readBefore: number,
    counts: { missing: number; outOfDate: number }
  ): Promise<{ read: number; exact: boolean }> => {
    let read = readBefore;
    let position: QueueCursor["collections"][string] | undefined;
    for (;;) {
      if (read >= QUEUE_COUNT_CAP) {
        // At the cap, one more row tells a source read to its end from one
        // with work left: only the second makes the count a floor.
        const beyond = await readSource(sourceReads, coll, position, "all", 1);
        return { read, exact: !beyond.failed && beyond.readCount === 0 };
      }
      const step = Math.min(QUEUE_COUNT_PAGE, QUEUE_COUNT_CAP - read);
      const answer = await readSource(sourceReads, coll, position, "all", step);
      if (answer.failed) return { read, exact: false };
      tallyQueueUnits(counts, answer.documents);
      read += answer.readCount;
      if (answer.readCount < step || answer.lastRead === undefined) {
        return { read, exact: true };
      }
      position = answer.lastRead;
    }
  };
  // Each filter's count, on the first page of a run: every candidate of every
  // source read through the same `readSource` and `singleWork` the pages use,
  // and only the units those reads give the caller counted. A document or a
  // text the caller may not read is never read for them, so it adds nothing;
  // no count taken from SQL is used, since one counts whatever the columns
  // hold. Past QUEUE_COUNT_CAP documents read, or where a source cannot be
  // read, the numbers are a floor and say so.
  const countQueueWork = async (): Promise<QueueCounts | undefined> => {
    // Counted on the first page of a run only: a page reached by its cursor
    // carries none.
    if (cursor !== null) return undefined;
    const counts = { missing: 0, outOfDate: 0 };
    let read = 0;
    // A page whose filter asks no staleness probed none, so the count probes
    // for itself (see `countPlan`).
    const plan = countPlan(
      staleCapability ??
        (await readableLocalizedSources(caller, locale, localized, true))
          .staleCapability,
      localized,
      readable
    );
    let exact = plan.complete;
    const { queried: countSources } = planWorklistFanOut(
      plan.sources,
      Number.POSITIVE_INFINITY
    );
    for (const coll of countSources) {
      const counted = await countSource(coll, read, counts);
      read = counted.read;
      if (!counted.exact) exact = false;
    }
    const singleCounts = await singleWork({
      locale,
      work: "all",
      caller,
      defaultLocale,
      done: [],
      adapter,
      provenancePresent,
      request: req,
    });
    tallyQueueUnits(counts, singleCounts.documents);
    // A Single that failed, or cannot tell its out-of-date half, leaves the
    // numbers a floor as a collection does.
    const singlesComplete =
      singleCounts.failed.length + singleCounts.unanswerable.length === 0;
    return {
      all: counts.missing + counts.outOfDate,
      missing: counts.missing,
      outOfDate: counts.outOfDate,
      exact: exact && singlesComplete,
    };
  };
  const counts = await countQueueWork();

  // A collection whose stamp-column probe failed was not read, and nothing was
  // learned about its schema: it is named as not consulted, as a failed read
  // is, and not as unanswerable, whose remedy is a migration it may not need.
  const probeFailed = staleCapability?.probeFailed ?? [];
  const notConsulted = notConsultedSources(
    perCollection.filter(r => r.failed).map(r => r.slug),
    probeFailed,
    singles.failed
  );
  // For `all`, a source that cannot compare stamps keeps its rows (its missing
  // half is honest) and is named here, so the out-of-date half it cannot answer
  // is not read as "nothing to review there". For `outOfDate` it was excluded
  // by the classification above, and named there.
  const unanswerableSources = notConsultedSources(
    unanswerable,
    work === "all"
      ? withCapability
          .filter(c => c.canAnswerStaleness === false)
          .map(c => c.slug)
      : [],
    singles.unanswerable
  );

  // Merged across sources, then cut. The order is the seek order, so the next
  // page starts exactly where this one ends, whatever each source contributed.
  const merged = [
    ...perCollection.flatMap(r => r.documents),
    ...singles.documents,
  ].sort((a, b) => byQueueOrder(a, b));
  const items = merged.slice(0, limit);
  const includedKeys = new Set(items.map(d => `${d.collection}:${d.id}`));

  // Where each source's next page starts: the last row of its own that made the
  // page. A source whose rows all sort past the cut keeps the position it read
  // from, and its rows are asked again next page — re-read rather than skipped,
  // which is the whole difference from the offset paging this cursor replaces.
  const nextCollections: QueueCursor["collections"] = {};
  let anyActive = false;
  for (const answer of perCollection) {
    if (answer.failed) {
      // A source whose read failed this page keeps the position it was read
      // from, so a later page resumes it there rather than from its start.
      // It is named as not consulted for this page, and does not by itself
      // keep the walk going.
      const position = positionOf(cursor, answer.slug);
      if (position !== undefined) {
        nextCollections[answer.slug] = position as [string, string];
      }
      continue;
    }
    const served = answer.documents.filter(d =>
      includedKeys.has(`${d.collection}:${d.id}`)
    );
    const exhaustedRead = answer.exhausted ?? answer.readCount < limit;
    const everyDocumentServed = served.length === answer.documents.length;
    if (exhaustedRead && everyDocumentServed) {
      // Read to its end, and everything it held is on this page: there is
      // nothing after the last row it served.
      nextCollections[answer.slug] = null;
      continue;
    }
    if (everyDocumentServed && answer.lastRead !== undefined) {
      // The read filled its limit and everything it kept is on this page —
      // possibly nothing, where every row it read held no work this caller
      // may see. The next page starts after the last row READ: the rows past
      // the last one served held no work, and a page whose rows were all left
      // out would otherwise be read again from the same place on every page.
      nextCollections[answer.slug] = answer.lastRead;
      anyActive = true;
      continue;
    }
    const last = served[served.length - 1];
    if (last !== undefined) {
      nextCollections[answer.slug] = [last.updatedAt, last.id];
      anyActive = true;
    } else if (positionOf(cursor, answer.slug) !== undefined) {
      // Nothing served, rows still owed: the read position stands, and the
      // source is asked again from it.
      nextCollections[answer.slug] = positionOf(cursor, answer.slug) as [
        string,
        string,
      ];
      anyActive = true;
    } else if (!exhaustedRead) {
      // Nothing served, position unset, the read filled its limit, and its
      // documents all sorted past the cut: they are asked again from the
      // start, and rows may follow them, which only the next page can settle.
      anyActive = true;
    }
    // Nothing served, position unset, read short: the source held fewer rows
    // than one page and none of them served, which cannot be — they were all
    // candidates, so they are all either served or cut. A cut that leaves a
    // short read entirely unserved is one whose limit was filled elsewhere,
    // and `merged.length > items.length` below says there is a next page; this
    // source is asked again from its start, as the missing entry says.
  }
  // A collection whose probe failed was not read this page, so it keeps its
  // cursor entry as a failed read does: a later page resumes it there, or
  // leaves it finished where it was read to its end, rather than starting it
  // over. It does not by itself keep the walk going.
  for (const slug of probeFailed) {
    const held = cursor?.collections[slug];
    if (held !== undefined) nextCollections[slug] = held;
  }
  const singlesDone = [
    ...new Set([
      ...(cursor?.singlesDone ?? []),
      ...singles.documents
        .filter(d => includedKeys.has(`${d.collection}:${d.id}`))
        .map(d => d.collection),
    ]),
  ];
  const more =
    merged.length > items.length ||
    anyActive ||
    singles.documents.some(d => !includedKeys.has(`${d.collection}:${d.id}`));

  // Each source's own count of what remains for it, summed — including this
  // page's rows, which are still work until they are served. A count that did
  // not run contributed a `notConsulted` name instead of a zero. A collection
  // with a field read rule contributes only what this page found in it, so
  // where one has work past this page the sum is a floor, never more than the
  // work the caller will be shown.
  const total = [
    ...perCollection.map(r => r.remaining ?? 0),
    ...singles.remaining,
  ].reduce((sum, n) => sum + n, 0);

  // The canonical list meta, with the queue's own fields beside it. A cursor
  // walk has no page numbers: each answer is the first page of the work still
  // left, so `totalPages` is derived from that `total`, and `hasNext` says
  // what the presence of `nextCursor` says.
  const meta: TranslationQueueResponse["meta"] & PaginationMeta = {
    total,
    ...(counts === undefined ? {} : { counts }),
    page: 1,
    limit,
    totalPages: worklistTotalPages(total, limit),
    hasNext: more,
    hasPrev: cursor !== null,
    ...(more
      ? {
          nextCursor: encodeQueueCursor({
            v: 1,
            collections: nextCollections,
            singlesDone,
          }),
        }
      : {}),
    ...(notConsulted.length === 0 ? {} : { notConsulted }),
    ...(unanswerableSources.length === 0
      ? {}
      : {
          unanswerable: unanswerableSources,
          unanswerableRemedy:
            process.env.NODE_ENV === "production"
              ? ("migrate" as const)
              : ("sync" as const),
        }),
  };
  return respondList(items, meta, { headers: PRIVATE_NO_STORE_HEADERS });
});

/** Where the request's cursor had `slug`, or `undefined` where it had none. */
function positionOf(
  cursor: ReturnType<typeof decodeQueueCursor>,
  slug: string
): readonly [string, string] | undefined {
  return cursor?.collections[slug] ?? undefined;
}

/**
 * `read`, the held drafts of `locale` in the documents of `source`, kept to
 * the documents the caller may update in that language. A held draft is shown
 * only to such a caller, as `showsHeldDraft` decides for the source change
 * shown beside a field; a draft whose check refused the caller is answered
 * with an empty record — no record of it is used, and the language's own
 * pending-change answer must not stand in for what it may not see, so the
 * live record stands for the document as it would had no draft been read.
 *
 * Asked only of the documents a draft stands in, so a page with none asks
 * nothing, and asked together, so a page's answers cost a pair of reads
 * rather than a pair a document. Null where the answer could not be had: an
 * undecidable caller is not one who may see every draft.
 */
async function draftsShownTo(
  source: Pick<TranslatedDocument, "kind" | "slug">,
  caller: ReadCaller,
  locale: string,
  ids: readonly string[],
  read: ReadonlyMap<string, Record<string, FieldAnswer>>
): Promise<Map<string, Record<string, FieldAnswer>> | null> {
  const shown = new Map<string, Record<string, FieldAnswer>>();
  const withDraft = ids.filter(id => read.has(documentLanguageKey(id, locale)));
  try {
    const mayUpdate = await mayUpdateInEach(source, caller, locale, withDraft);
    for (const id of withDraft) {
      const key = documentLanguageKey(id, locale);
      const record = read.get(key);
      if (mayUpdate.get(id) === true && record !== undefined)
        shown.set(key, record);
      else shown.set(key, {});
    }
    return shown;
  } catch {
    return null;
  }
}

/**
 * One language's outstanding work in Singles, classified per field like a
 * collection's: read in the worked-on language with every language's values and
 * the overview beside them, judged, and either offered or remembered as served.
 * A Single with no document isn't listed, and must not be created by the read.
 * One already served on an earlier page of the same run is not asked again.
 */
async function singleWork(args: {
  locale: string;
  work: TranslationQueueWork;
  caller: ReadCaller;
  defaultLocale: string;
  /** Singles already served on an earlier page of this run. */
  done: readonly string[];
  adapter: ReturnType<typeof getAdapterFromDI>;
  provenancePresent: boolean;
  /** The request asked, which the units read is asked with. */
  request: Request;
}): Promise<{
  documents: QueueDocument[];
  failed: string[];
  unanswerable: string[];
  /** One count per document offered, for the sum. */
  remaining: number[];
}> {
  const {
    locale,
    work,
    caller,
    defaultLocale,
    done,
    adapter,
    provenancePresent,
    request,
  } = args;
  const registry = getService("singleRegistryService");
  const singleEntries = getService("singleEntryService");
  const localized = (
    (await registry.getAllSinglesForRead()) as readonly {
      slug: string;
      label: string;
      localized?: boolean;
      fields?: readonly unknown[];
      status?: unknown;
      tableName?: string;
    }[]
  ).filter(
    single =>
      single.localized === true &&
      hasTranslatableFields(single.fields ?? []) &&
      !done.includes(single.slug)
  );
  // The coarse read gate, decided as a collection's is, before anything is
  // asked of a Single: one the caller may not read is not looked up, so a
  // lookup that fails cannot name it.
  const { readable } = await readableLocalizedSources(
    caller,
    locale,
    localized.map(single => ({
      slug: single.slug,
      label: single.label,
      hasStatus: single.status === true,
      tableName: single.tableName ?? single.slug,
    })),
    false
  );
  const failed: string[] = [];
  const unanswerable: string[] = [];
  const drizzle =
    adapter !== undefined && provenancePresent
      ? adapter.getDrizzle<never>()
      : undefined;
  const found = await inBoundedBatches(
    localized.filter(single => readable.has(single.slug)),
    AUTHORIZATION_CONCURRENCY,
    async (single): Promise<QueueDocument | "failed" | null> => {
      // A lookup that fails is this Single's answer missing, not the queue's:
      // named as not consulted, as a Single whose read fails is.
      let id: string | null;
      try {
        id = await resolveSingleDocumentId(single.slug);
      } catch {
        failed.push(single.slug);
        return "failed";
      }
      if (id === null) return null;
      const result = await singleEntries
        .get(single.slug, {
          user: caller.user,
          ...(caller.authenticatedScope === undefined
            ? {}
            : { authenticatedScope: caller.authenticatedScope }),
          overrideAccess: false,
          routeAuthorized: false,
          locale,
          translationStatus: true,
          translations: "all" as const,
          fallbackLocale: false,
          depth: 0,
          status: "all" as const,
        })
        .catch(() => null);
      if (!result?.success) {
        if (result && result.statusCode !== 403 && result.statusCode !== 404) {
          failed.push(single.slug);
        }
        return null;
      }
      // A Single whose translations table predates the stamp column cannot
      // answer its staleness half: named as unanswerable, as a collection is.
      // Nothing was learned about its schema, so a FAILED probe names it as
      // not consulted instead of unanswerable. Asked only after the read
      // above admitted the caller, as a collection's probe is asked only of
      // a readable collection: a Single the caller may not read is neither
      // probed nor named.
      if (work !== "missing" && adapter !== undefined) {
        try {
          const answers = await resolveCompanionColumn(
            adapter,
            `${single.tableName}_locales`,
            COMPANION_UPDATED_AT_COLUMN
          );
          if (!answers) {
            unanswerable.push(single.slug);
            if (work === "outOfDate") return null;
          }
        } catch {
          failed.push(single.slug);
          return "failed";
        }
      }
      const doc = (result.data ?? {}) as Record<string, unknown>;
      const companion =
        adapter !== undefined && drizzle !== undefined
          ? companionFor(
              {
                slug: single.slug,
                tableName: single.tableName ?? single.slug,
                fields: single.fields ?? [],
                hasStatus: single.status === true,
              },
              adapter.dialect
            )
          : null;
      const drafted =
        adapter !== undefined && companion !== null && drizzle !== undefined
          ? await fieldProvenanceOf(
              drizzle,
              adapter.dialect,
              {
                scopeKind: "single",
                scopeSlug: single.slug,
                ...provenanceFieldsOf(companion.localizedFields),
              },
              [id],
              "draft"
            ).catch(() => null)
          : new Map<string, Record<string, FieldAnswer>>();
      // As for a collection: unread held drafts name the Single as not
      // consulted rather than offering its drafted fields as missing work.
      if (drafted === null) {
        failed.push(single.slug);
        return "failed";
      }
      // And a draft's record is used only where the caller may update the
      // Single in this language, as for a collection's document.
      const shown = await draftsShownTo(
        { kind: "single", slug: single.slug },
        caller,
        locale,
        [id],
        drafted
      );
      if (shown === null) {
        failed.push(single.slug);
        return "failed";
      }
      const found = await documentWork({
        document: { kind: "single", slug: single.slug },
        caller,
        request,
        locale,
        work,
        defaultLocale,
        doc,
        fields: single.fields,
        drafted: shown.get(documentLanguageKey(id, locale)),
      });
      if (found === null) {
        failed.push(single.slug);
        return "failed";
      }
      if (found.fields.length === 0 && found.units.length === 0) return null;
      return {
        kind: "single",
        collection: single.slug,
        collectionLabel: single.label,
        id,
        title: single.label,
        updatedAt: worklistUpdatedAt(doc.updatedAt ?? doc.updated_at),
        fields: found.fields,
        units: found.units,
      };
    }
  );
  const documents = found.filter(
    (row): row is QueueDocument => row !== null && row !== "failed"
  );
  return {
    documents,
    failed,
    unanswerable,
    // A Single in the answer is one document of remaining work; a refused,
    // missing, or finished one is none.
    remaining: documents.map(() => 1),
  };
}
