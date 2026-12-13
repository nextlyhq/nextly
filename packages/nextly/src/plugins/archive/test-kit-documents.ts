/**
 * The plugins' collections and Singles as the site's archive holds them, for
 * the archive test kit.
 *
 * Read through the archive's own document reader
 * (`domains/data/archive/site/documents`), composed as its writer composes
 * it, so the kit and the archive answer "what does an archive hold of this
 * entry" one way: every status, every language beside the default one,
 * references as ids, its pending changes, its maker, and never a password.
 * Then each document is labelled by the outgoing filter: the entry's own
 * values (its id, dates, status, maker) decide whether it leaves at all, and
 * its values in every language and in each pending change are labelled field
 * by field.
 *
 * @experimental With the archive test kit.
 * @module plugins/archive/test-kit-documents
 */

import type { ArchiveDb } from "../../domains/data/archive/site/core-rows";
import {
  documentOf,
  entryPages,
  singleDocument,
  snapshotRedaction,
  workingDraftsOf,
  type EntryListing,
  type ReadAs,
  type SingleReading,
  type SiteLanguages,
} from "../../domains/data/archive/site/documents";
import type {
  OutgoingEntity,
  OutgoingFilter,
} from "../../domains/data/secrets/outgoing-filter";
import { NextlyError } from "../../errors/nextly-error";

/** A collection or Single as its registry records it, as far as a read needs it. */
interface EntityRecord {
  readonly slug: string;
  readonly tableName: string;
  readonly status?: boolean | null;
}

/** What the kit reads entries through: the site's own services, as its archive does. */
export interface DocumentSource {
  readonly db: ArchiveDb;
  readonly dialect: string;
  /** The collection read (`collectionsHandler`). */
  readonly entries: EntryListing;
  /** The Single read (`singleEntryService`). */
  readonly singles: SingleReading;
  /** The site's languages; `null` where it has none set up. */
  readonly languages: SiteLanguages | null;
  readonly collections: ReadonlyMap<string, EntityRecord>;
  readonly singleRecords: ReadonlyMap<string, EntityRecord>;
}

/** The kit reads as trusted server code, as a site's own archive does. */
const TRUSTED: ReadAs = { overrideAccess: true };

/** How many entries one content read asks for. */
const ENTRY_PAGE = 100;

/** An entry or Single as the archive writes it, before the labels. */
type ArchiveDocument = ReturnType<typeof documentOf> & {
  readonly createdBy?: string | null;
  readonly workingDrafts: ReadonlyArray<{ snapshot: unknown }>;
};

/**
 * A read the archive's own reader refuses only for a reader who is not
 * trusted; the kit reads as trusted, so a refusal is the reader's fault and
 * it throws rather than telling this.
 */
const NEVER_REFUSED = (): void => undefined;

/** Every entry of one collection, as the archive's writer composes each. */
async function collectionDocuments(
  source: DocumentSource,
  filter: OutgoingFilter,
  record: EntityRecord
): Promise<ArchiveDocument[]> {
  const redact = snapshotRedaction(TRUSTED);
  const out: ArchiveDocument[] = [];
  for await (const page of entryPages({
    entries: source.entries,
    db: source.db,
    collection: record.slug,
    table: record.tableName,
    readAs: TRUSTED,
    pageSize: ENTRY_PAGE,
    refused: NEVER_REFUSED,
  })) {
    const drafts = await workingDraftsOf({
      db: source.db,
      dialect: source.dialect,
      filter,
      scopeKind: "collection",
      scopeSlug: record.slug,
      ids: page.docs.map(doc => String(doc.id)),
      redact,
    });
    for (const doc of page.docs) {
      const document = documentOf(
        doc,
        source.languages,
        record.status === true
      );
      out.push({
        ...document,
        createdBy: page.owners.get(document.id) ?? null,
        workingDrafts: drafts.get(document.id) ?? [],
      });
    }
  }
  return out;
}

/** A Single's document, or none when nobody has saved it. */
async function singleDocuments(
  source: DocumentSource,
  filter: OutgoingFilter,
  record: EntityRecord
): Promise<ArchiveDocument[]> {
  const doc = await singleDocument({
    singles: source.singles,
    slug: record.slug,
    readAs: TRUSTED,
    refused: NEVER_REFUSED,
  });
  if (doc === undefined) return [];
  const document = documentOf(doc, source.languages, record.status === true);
  const drafts = await workingDraftsOf({
    db: source.db,
    dialect: source.dialect,
    filter,
    scopeKind: "single",
    scopeSlug: record.slug,
    ids: [document.id],
    redact: snapshotRedaction(TRUSTED),
  });
  return [{ ...document, workingDrafts: drafts.get(document.id) ?? [] }];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A document as the labels let it leave, or `null` when the entry itself
 * does not: its own values (id, dates, status, maker) are core's, labelled
 * as the entity's label says, and the rest field by field.
 */
function labelled(
  filter: OutgoingFilter,
  entity: OutgoingEntity,
  document: ArchiveDocument
): Record<string, unknown> | null {
  const { values, languages, workingDrafts, ...own } = document;
  const kept = filter.entry(entity, own);
  if (kept === null) return null;
  const valuesOf = (each: Record<string, unknown>) =>
    filter.entry(entity, each) ?? {};
  return {
    ...kept,
    values: valuesOf(values),
    languages: Object.fromEntries(
      Object.entries(languages).map(([code, language]) => [
        code,
        { ...language, values: valuesOf(language.values) },
      ])
    ),
    workingDrafts: workingDrafts.map(draft => ({
      ...draft,
      snapshot: isRecord(draft.snapshot)
        ? valuesOf(draft.snapshot)
        : draft.snapshot,
    })),
  };
}

/**
 * The documents of one of a plugin's collections or Singles, as an archive
 * holds them and as the labels let them leave.
 */
export async function entityDocuments(
  source: DocumentSource,
  filter: OutgoingFilter,
  entity: OutgoingEntity
): Promise<Record<string, unknown>[]> {
  const record =
    entity.kind === "collection"
      ? source.collections.get(entity.slug)
      : source.singleRecords.get(entity.slug);
  if (record === undefined) {
    // A plugin's entity the site's registry does not hold: the kit was handed
    // a site its plugins did not boot on, said in the log.
    throw NextlyError.internal({
      logContext: { reason: "archive-kit-unknown-entity", ...entity },
    });
  }
  const documents =
    entity.kind === "collection"
      ? await collectionDocuments(source, filter, record)
      : await singleDocuments(source, filter, record);
  return documents.flatMap(document => {
    const kept = labelled(filter, entity, document);
    return kept === null ? [] : [kept];
  });
}
