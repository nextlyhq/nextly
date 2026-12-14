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
import {
  currentRedactionSchema,
  readableHistoryLocales,
  redactSnapshotForUser,
  type RedactionSchema,
} from "../../../../api/versions-access";
import { NextlyError } from "../../../../errors/nextly-error";
import type { WhereFilter } from "../../../collections/query/query-operators";
import type { UserContext } from "../../../singles/types";
import { stripPasswordsThroughComponents } from "../../../versions/tag-component-types";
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
  "createdAt",
  "updatedAt",
  "firstPublishedAt",
  "createdBy",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a read was refused because the reader may not read it: a person who
 * is not trusted and lacks the permission, or a rule that answered no. The
 * archive leaves such a collection or Single out, and names it, rather than
 * stopping; a trusted read is never refused, so for it a refusal is a fault.
 */
function refusedToReader(answer: ServiceAnswer, readAs: ReadAs): boolean {
  // A refusal may be answered as "not found", so that it tells the reader
  // nothing about what is there.
  return (
    !readAs.overrideAccess &&
    (answer.statusCode === 403 || answer.statusCode === 404)
  );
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
  translated: ReadonlySet<string>,
  lifecycle: boolean
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    // `status` is the document's own only where the lifecycle keeps it;
    // without one, a field of that name is a value like any other.
    const own =
      key.startsWith("_") ||
      DOCUMENT_KEYS.has(key) ||
      (lifecycle && key === "status");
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
  languages: SiteLanguages | null,
  /** Whether the collection or Single has the Draft/Published lifecycle. */
  lifecycle: boolean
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
    status: lifecycle && typeof doc.status === "string" ? doc.status : null,
    createdAt: instantOf(doc.createdAt),
    updatedAt: instantOf(doc.updatedAt),
    firstPublishedAt: instantOf(doc.firstPublishedAt),
    values: sharedValues(
      doc,
      new Set(allLocales ? Object.keys(allLocales) : []),
      lifecycle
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

/** One page of a collection's entries: their documents, and who made each. */
interface EntryPage {
  readonly docs: Array<Record<string, unknown>>;
  /** The maker of each entry on the page, by id, from its owner column. */
  readonly owners: ReadonlyMap<string, string | null>;
}

/**
 * Every document of a collection, `pageSize` at a time in id order.
 *
 * Each page's ids are read from the collection's own table, after the last id
 * of the page before, and only then are those entries read through the
 * collection read. The read runs the collection's read hooks, which may
 * reorder or drop what they hand back; paging by what they hand back would
 * then repeat or stop early, so where the next page starts is taken from the
 * table alone. Reading after the last id rather than by offset means an
 * entry added or removed while the archive is made moves no other entry in or
 * out of a page. The owner column, which no read answers, comes with the ids.
 */
async function* entryPages(args: {
  readonly entries: EntryListing;
  readonly db: ArchiveDb;
  readonly collection: string;
  /** The collection's table, as its registry records it. */
  readonly table: string;
  readonly readAs: ReadAs;
  readonly pageSize: number;
  /** Told when the reader may not read the collection: nothing of it is written. */
  readonly refused: () => void;
}): AsyncGenerator<EntryPage> {
  let after: string | undefined;
  for (;;) {
    const rows = await args.db.select<Row>(args.table, {
      columns: ["id", "created_by"],
      ...(after === undefined
        ? {}
        : { where: { and: [{ column: "id", op: ">", value: after }] } }),
      orderBy: [{ column: "id", direction: "asc" }],
      limit: args.pageSize,
    });
    if (rows.length === 0) return;
    const ids = rows.map(row => String(row.id));
    const answer = await args.entries.listEntries({
      collectionName: args.collection,
      limit: ids.length,
      sort: "id",
      where: { id: { in: ids } },
      status: "all",
      depth: 0,
      translations: "all",
      translationStatus: true,
      ...accessOf(args.readAs),
    });
    if (refusedToReader(answer, args.readAs)) {
      args.refused();
      return;
    }
    const docs =
      answer.success && isRecord(answer.data) && Array.isArray(answer.data.docs)
        ? answer.data.docs.filter(isRecord)
        : undefined;
    if (docs === undefined) throw readRefused(args.collection, answer);
    yield {
      docs,
      owners: new Map(
        rows.map(row => [
          String(row.id),
          typeof row.created_by === "string" ? row.created_by : null,
        ])
      ),
    };
    if (rows.length < args.pageSize) return;
    after = ids[ids.length - 1];
  }
}

/**
 * A Single's document; `undefined` when nobody has saved it yet, or when the
 * reader may not read it (then `refused` is told).
 */
async function singleDocument(args: {
  readonly singles: SingleReading;
  readonly slug: string;
  readonly readAs: ReadAs;
  readonly refused: () => void;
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
  if (refusedToReader(answer, args.readAs)) {
    args.refused();
    return undefined;
  }
  if (answer.success && answer.data === undefined) return undefined;
  if (!answer.success || !isRecord(answer.data)) {
    throw readRefused(args.slug, answer);
  }
  return answer.data;
}

/** The table versions and working drafts are kept in. */
const VERSIONS_TABLE = "nextly_versions";

/**
 * Judges one stored snapshot (a pending change, a version) for the reader:
 * `false` when the reader may not read the document in the snapshot's
 * language, so the snapshot does not go; otherwise `true`, with what the
 * reader may not read taken out of it in place. A snapshot is stored whole,
 * whoever may read which of its languages and fields, so a reader who is not
 * trusted gets each one through the same rules the versions API applies
 * (`snapshotRedaction`).
 */
export type SnapshotRedaction = (
  version: { snapshot: unknown; locale: string | null; entryId: string },
  scopeKind: "collection" | "single",
  slug: string
) => Promise<boolean>;

/** An answer read once per key, then handed out again. */
function once<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  read: () => Promise<T>
): Promise<T> {
  let found = cache.get(key);
  if (found === undefined) {
    found = read();
    cache.set(key, found);
  }
  return found;
}

/**
 * A snapshot without what the current schema marks a password, in place: the
 * first step of the versions API's redaction (`redactSnapshotForUser`), by the
 * same walk. Capture leaves passwords out, but a snapshot taken before a field
 * became a password still holds that field's value as it was then.
 */
function withoutStoredPasswords(
  snapshot: unknown,
  schema: RedactionSchema
): void {
  if (typeof snapshot !== "object" || snapshot === null) return;
  if (schema.fields.length > 0) {
    stripPasswordsThroughComponents(
      snapshot,
      schema.fields,
      schema.componentFields
    );
  }
}

/**
 * The judging of stored snapshots for who the archive reads as. A trusted
 * reader may read every language and field, so each snapshot goes, but never
 * with a password in it. For a person, the languages they may read each
 * document in (`readableHistoryLocales`), then the versions API's redaction,
 * which strips passwords and the fields the person may not read, each judged
 * in the snapshot's language. The current schema is read once per collection
 * or Single.
 */
export function snapshotRedaction(readAs: ReadAs): SnapshotRedaction {
  const schemas = new Map<string, Promise<RedactionSchema>>();
  const schemaOf = (scopeKind: "collection" | "single", slug: string) =>
    once(schemas, `${scopeKind}:${slug}`, () =>
      currentRedactionSchema(scopeKind, slug)
    );
  if (readAs.overrideAccess) {
    return async (version, scopeKind, slug) => {
      withoutStoredPasswords(version.snapshot, await schemaOf(scopeKind, slug));
      return true;
    };
  }
  const user = readAs.user;
  // Per document: its languages take a read of it in each language.
  const languages = new Map<string, Promise<ReadonlySet<string>>>();
  return async (version, scopeKind, slug) => {
    if (version.locale !== null && version.locale !== "") {
      const readable = await once(
        languages,
        `${scopeKind}:${slug}:${version.entryId}`,
        () =>
          readableHistoryLocales(
            scopeKind,
            slug,
            version.entryId,
            user,
            undefined
          )
      );
      if (!readable.has(version.locale)) return false;
    }
    await redactSnapshotForUser(
      version,
      scopeKind,
      slug,
      user,
      undefined,
      await schemaOf(scopeKind, slug)
    );
    return true;
  };
}

/**
 * The working drafts (pending changes not yet published) of these entries or
 * Singles, by entry id: each through the outgoing filter, as every row that
 * leaves the site goes.
 */
async function workingDraftsOf(args: {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly scopeKind: "collection" | "single";
  readonly scopeSlug: string;
  readonly ids: readonly string[];
  readonly redact?: SnapshotRedaction;
}): Promise<Map<string, DraftLine[]>> {
  const out = new Map<string, DraftLine[]>();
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
    const line = workingDraftLine(kept);
    const goes = args.redact
      ? await args.redact({ ...line, entryId }, args.scopeKind, args.scopeSlug)
      : true;
    if (goes) drafts.push(line);
    out.set(entryId, drafts);
  }
  return out;
}

/** A working draft as the entry line carries it, before its schema checks it. */
export interface DraftLine extends Row {
  locale: string | null;
  snapshot: unknown;
}

/**
 * A working draft's row, by column name, as the entry line carries it;
 * checked against the line's schema when the line is written.
 */
function workingDraftLine(row: Row): DraftLine {
  return {
    locale: typeof row.locale === "string" ? row.locale : null,
    snapshot: jsonOf(row.snapshot),
    createdBy: row.created_by ?? null,
    createdAt: instantOf(row.created_at),
    updatedAt: instantOf(row.updated_at),
    changedLocales: row.changed_locales ?? null,
    sharedChanged: row.shared_changed ?? null,
  };
}

/**
 * An entry or Single as the archive writes it, before the labels: its
 * document, its maker (an entry's, where the reader may know it) and its
 * pending changes.
 */
export type ArchiveDocument = ReturnType<typeof documentOf> & {
  readonly createdBy?: string | null;
  readonly workingDrafts: DraftLine[];
};

/** A collection or Single as its registry records it, as far as a read needs it. */
export interface DocumentRecord {
  readonly slug: string;
  /** Its table, for a collection's paging. */
  readonly tableName: string;
  /** Whether it has the Draft/Published lifecycle. */
  readonly status?: boolean | null;
}

/** What the archive's document reads are made through. */
export interface DocumentReading {
  readonly db: ArchiveDb;
  readonly dialect: string;
  /** Every pending change goes through it, as every row that leaves does. */
  readonly filter: OutgoingFilter;
  readonly languages: SiteLanguages | null;
  readonly readAs: ReadAs;
  readonly redact: SnapshotRedaction;
}

/**
 * Every entry of a collection, a page at a time in id order, as the archive
 * writes each (`ArchiveDocument`), before the labels. Who made an entry is
 * never disclosed to a reader who is not trusted (a read leaves it out for
 * anyone but its maker), so it goes only with a trusted read.
 */
export async function* collectionDocuments(
  reading: DocumentReading & {
    readonly entries: EntryListing;
    readonly collection: DocumentRecord;
    readonly pageSize: number;
    /** Told when the reader may not read the collection. */
    readonly refused: () => void;
  }
): AsyncGenerator<ArchiveDocument[]> {
  const { collection } = reading;
  for await (const page of entryPages({
    entries: reading.entries,
    db: reading.db,
    collection: collection.slug,
    table: collection.tableName,
    readAs: reading.readAs,
    pageSize: reading.pageSize,
    refused: reading.refused,
  })) {
    const owners: ReadonlyMap<string, string | null> = reading.readAs
      .overrideAccess
      ? page.owners
      : new Map();
    const drafts = await workingDraftsOf({
      db: reading.db,
      dialect: reading.dialect,
      filter: reading.filter,
      scopeKind: "collection",
      scopeSlug: collection.slug,
      ids: page.docs.map(doc => String(doc.id)),
      redact: reading.redact,
    });
    yield page.docs.map(doc => {
      const document = documentOf(
        doc,
        reading.languages,
        collection.status === true
      );
      return {
        ...document,
        createdBy: owners.get(document.id) ?? null,
        workingDrafts: drafts.get(document.id) ?? [],
      };
    });
  }
}

/**
 * A Single as the archive writes it, before the labels; `undefined` when
 * nobody has saved it, or the reader may not read it (then `refused` is told).
 */
export async function singleArchiveDocument(
  reading: DocumentReading & {
    readonly singles: SingleReading;
    readonly single: DocumentRecord;
    readonly refused: () => void;
  }
): Promise<ArchiveDocument | undefined> {
  const doc = await singleDocument({
    singles: reading.singles,
    slug: reading.single.slug,
    readAs: reading.readAs,
    refused: reading.refused,
  });
  if (doc === undefined) return undefined;
  const document = documentOf(
    doc,
    reading.languages,
    reading.single.status === true
  );
  const drafts = await workingDraftsOf({
    db: reading.db,
    dialect: reading.dialect,
    filter: reading.filter,
    scopeKind: "single",
    scopeSlug: reading.single.slug,
    ids: [document.id],
    redact: reading.redact,
  });
  return { ...document, workingDrafts: drafts.get(document.id) ?? [] };
}
