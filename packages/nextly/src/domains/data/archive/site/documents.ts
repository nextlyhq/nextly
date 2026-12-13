/**
 * Entries and Singles as the archive writes them: read through the site's own
 * content services, one page at a time, then turned into documents with every
 * language.
 *
 * The services are the only reader that knows how each database stores a
 * collection (its own table, a translations table beside it, field groups in
 * tables of their own), so the archive asks them rather than reading rows: a
 * read of every status, references as ids (`depth: 0`), every language's
 * values beside the read's own (`translations: "all"`), and each language's
 * own status (`translationStatus`). Two things such a read leaves out on
 * purpose, the archive reads beside it: who made each entry (its owner
 * column, which no read discloses) and its pending changes not yet published
 * (its working drafts, kept with its versions).
 *
 * @module domains/data/archive/site/documents
 */
import { NextlyError } from "../../../../errors/nextly-error";
import type { WhereFilter } from "../../../collections/query/query-operators";
import type { UserContext } from "../../../collections/services/collection-types";
import type { OutgoingFilter } from "../../secrets/outgoing-filter";

import {
  byColumnName,
  coreTable,
  everyProperty,
  instantOf,
  jsonOf,
  type ArchiveDb,
  type Row,
} from "./core-rows";

/** Who the archive reads content as: trusted, or one person, as the caller decides. */
export type ReadAs =
  | { readonly overrideAccess: true }
  | { readonly overrideAccess: false; readonly user: UserContext };

/** What a content read answers: a page of documents, or why not. */
interface ServiceAnswer {
  success: boolean;
  statusCode?: number;
  message?: string;
  data?: unknown;
}

/** The collection read the archive pages through (`collectionsHandler`). */
export interface EntryListing {
  listEntries(params: {
    collectionName: string;
    limit: number;
    sort: string;
    where?: WhereFilter;
    status: "all";
    depth: number;
    translations: "all";
    translationStatus: boolean;
    overrideAccess?: boolean;
    user?: UserContext;
  }): Promise<ServiceAnswer>;
}

/** The Single read the archive asks (`singleEntryService`). */
export interface SingleReading {
  get(
    slug: string,
    options: {
      status: "all";
      depth: number;
      translations: "all";
      translationStatus: boolean;
      createIfMissing: false;
      overrideAccess?: boolean;
      user?: UserContext;
    }
  ): Promise<ServiceAnswer>;
}

/** The site's languages, as the archive writes each document's. */
export interface SiteLanguages {
  readonly default: string;
  readonly all: readonly string[];
}

/** The keys a read answers that are the document's own, not its fields. */
const DOCUMENT_KEYS = new Set([
  "id",
  "status",
  "createdAt",
  "updatedAt",
  "firstPublishedAt",
  "createdBy",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A refusal of a read the services would not answer. */
function readRefused(what: string, answer: ServiceAnswer): NextlyError {
  return NextlyError.internal({
    logContext: {
      reason: "archive-content-read-refused",
      what,
      statusCode: answer.statusCode,
      message: answer.message,
    },
  });
}

/** One language's status and translated values, as a read answered them. */
interface LanguageRead {
  translated?: boolean;
  status?: string;
}

/** One language of a document: its own status, and its translated values. */
interface DocumentLanguage {
  status: string | null;
  values: Record<string, unknown>;
}

/** The values every language shares: what the read answered, but its own keys and the translated fields. */
function sharedValues(
  doc: Record<string, unknown>,
  translated: ReadonlySet<string>
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    const own = key.startsWith("_") || DOCUMENT_KEYS.has(key);
    if (!own && !translated.has(key)) values[key] = jsonOf(value);
  }
  return values;
}

/**
 * Whether the document holds a language: the default one always, since the
 * document exists in it; another when it has a row of its own there.
 */
function holdsLanguage(
  code: string,
  read: LanguageRead,
  defaultCode: string
): boolean {
  return (
    code === defaultCode ||
    read.translated === true ||
    typeof read.status === "string"
  );
}

/** Each language the document holds, with its status and translated values. */
function languagesOf(
  allLocales: Record<string, unknown>,
  reads: Record<string, unknown>,
  languages: SiteLanguages
): Record<string, DocumentLanguage> {
  const fields = Object.keys(allLocales);
  const out: Record<string, DocumentLanguage> = {};
  for (const code of languages.all) {
    const read: LanguageRead = isRecord(reads[code]) ? reads[code] : {};
    if (!holdsLanguage(code, read, languages.default)) continue;
    out[code] = {
      status: typeof read.status === "string" ? read.status : null,
      values: Object.fromEntries(
        fields.map(field => {
          const each = allLocales[field];
          return [field, jsonOf(isRecord(each) ? each[code] : null)];
        })
      ),
    };
  }
  return out;
}

/**
 * A document as the archive writes it, from what a read answered: the values
 * every language shares, and each language's own values and status. Keys the
 * read adds for itself (`_rev`, `_allLocales`, `_translations`) are not
 * values.
 */
export function documentOf(
  doc: Record<string, unknown>,
  languages: SiteLanguages | null
): {
  id: string;
  status: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  firstPublishedAt: string | null;
  values: Record<string, unknown>;
  languages: Record<string, DocumentLanguage>;
} {
  const allLocales = isRecord(doc._allLocales) ? doc._allLocales : undefined;
  const reads = isRecord(doc._translations) ? doc._translations : {};
  return {
    id: String(doc.id),
    status: typeof doc.status === "string" ? doc.status : null,
    createdAt: instantOf(doc.createdAt),
    updatedAt: instantOf(doc.updatedAt),
    firstPublishedAt: instantOf(doc.firstPublishedAt),
    values: sharedValues(
      doc,
      new Set(allLocales ? Object.keys(allLocales) : [])
    ),
    languages:
      allLocales && languages ? languagesOf(allLocales, reads, languages) : {},
  };
}

/** The read options for who the archive reads as. */
function accessOf(readAs: ReadAs): {
  overrideAccess: boolean;
  user?: UserContext;
} {
  return readAs.overrideAccess
    ? { overrideAccess: true }
    : { overrideAccess: false, user: readAs.user };
}

/**
 * Every document of a collection, `pageSize` at a time in id order. Each page
 * is read after the last id of the one before, so an entry added or removed
 * while the archive is made moves no other entry in or out of a page.
 */
export async function* entryPages(args: {
  readonly entries: EntryListing;
  readonly collection: string;
  readonly readAs: ReadAs;
  readonly pageSize: number;
}): AsyncGenerator<Array<Record<string, unknown>>> {
  let after: string | undefined;
  for (;;) {
    const answer = await args.entries.listEntries({
      collectionName: args.collection,
      limit: args.pageSize,
      sort: "id",
      ...(after === undefined
        ? {}
        : { where: { id: { greater_than: after } } }),
      status: "all",
      depth: 0,
      translations: "all",
      translationStatus: true,
      ...accessOf(args.readAs),
    });
    const docs =
      answer.success && isRecord(answer.data) && Array.isArray(answer.data.docs)
        ? answer.data.docs.filter(isRecord)
        : undefined;
    if (docs === undefined) throw readRefused(args.collection, answer);
    if (docs.length > 0) yield docs;
    if (docs.length < args.pageSize) return;
    after = String(docs[docs.length - 1].id);
  }
}

/** A Single's document, or `undefined` when nobody has saved it yet. */
export async function singleDocument(args: {
  readonly singles: SingleReading;
  readonly slug: string;
  readonly readAs: ReadAs;
}): Promise<Record<string, unknown> | undefined> {
  const answer = await args.singles.get(args.slug, {
    status: "all",
    depth: 0,
    translations: "all",
    translationStatus: true,
    // A read must not write: a Single nobody has saved has no document to
    // carry, and the site it goes to makes its own default.
    createIfMissing: false,
    ...accessOf(args.readAs),
  });
  if (answer.success && answer.data === undefined) return undefined;
  if (!answer.success || !isRecord(answer.data)) {
    throw readRefused(args.slug, answer);
  }
  return answer.data;
}

/**
 * Who made each of these entries, by id, from the collection's owner column:
 * a read never answers it, so a document readable by people other than its
 * maker does not disclose it, and the archive reads it here.
 */
export async function ownersOf(args: {
  readonly db: ArchiveDb;
  readonly table: string;
  readonly ids: readonly string[];
}): Promise<Map<string, string | null>> {
  if (args.ids.length === 0) return new Map();
  const rows = await args.db.select<Row>(args.table, {
    columns: ["id", "created_by"],
    where: { and: [{ column: "id", op: "IN", value: [...args.ids] }] },
  });
  return new Map(
    rows.map(row => [
      String(row.id),
      typeof row.created_by === "string" ? row.created_by : null,
    ])
  );
}

/** The table versions and working drafts are kept in. */
const VERSIONS_TABLE = "nextly_versions";

/**
 * The working drafts (pending changes not yet published) of these entries or
 * Singles, by entry id: each through the outgoing filter, as every row that
 * leaves the site goes.
 */
export async function workingDraftsOf(args: {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly scopeKind: "collection" | "single";
  readonly scopeSlug: string;
  readonly ids: readonly string[];
}): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  if (args.ids.length === 0) return out;
  const table = coreTable(args.dialect, VERSIONS_TABLE);
  const rows = await args.db.select<Row>(VERSIONS_TABLE, {
    columns: everyProperty(table),
    where: {
      and: [
        { column: "scopeKind", op: "=", value: args.scopeKind },
        { column: "scopeSlug", op: "=", value: args.scopeSlug },
        { column: "entryId", op: "IN", value: [...args.ids] },
        { column: "versionNo", op: "IS NULL" },
        { column: "isAutosave", op: "=", value: false },
      ],
    },
    orderBy: [{ column: "id", direction: "asc" }],
  });
  for (const row of rows) {
    const kept = args.filter.row(VERSIONS_TABLE, byColumnName(table, row));
    if (kept === null) continue;
    const entryId = String(kept.entry_id);
    const drafts = out.get(entryId) ?? [];
    drafts.push(workingDraftLine(kept));
    out.set(entryId, drafts);
  }
  return out;
}

/**
 * A working draft's row, by column name, as the entry line carries it;
 * checked against the line's schema when the line is written.
 */
function workingDraftLine(row: Row): Row {
  return {
    locale: row.locale ?? null,
    snapshot: jsonOf(row.snapshot),
    createdBy: row.created_by ?? null,
    createdAt: instantOf(row.created_at),
    updatedAt: instantOf(row.updated_at),
    changedLocales: row.changed_locales ?? null,
    sharedChanged: row.shared_changed ?? null,
  };
}
