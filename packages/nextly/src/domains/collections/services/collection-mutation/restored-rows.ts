/**
 * The rows a restore writes back: the entry and its events as they are restored, and the
 * context a restored version is promoted in.
 */

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { restorableRowOf } from "../../../../lib/immutable-system-fields";
import { restoredChangerColumns } from "../../../data/restore-write/restored-columns";
import type { RestoredDocument } from "../../../data/restore-write/restored-documents";
import {
  type HeldRevisions,
  restoredRevision,
} from "../../../data/restore-write/restored-rows";
import type { RestoredEntry } from "../../../data/restore-write/types";
import { hasLifecycle } from "../../../versions/recorded-status";
import type {
  ComponentSchemas,
  RestoreSchemaContext,
} from "../../../versions/restore-snapshot";

/**
 * How a promoted working draft is restored onto the live row: which system
 * columns the row has, and how its components and languages are read.
 */
export function promoteRestoreContext(args: {
  collection: unknown;
  fields: FieldDefinition[];
  collectionHasStatus: boolean;
  splitComponentSchemas: ComponentSchemas | null;
  documentLocalized: boolean;
}): RestoreSchemaContext {
  const isPlugin =
    (
      (args.collection as Record<string, unknown>).admin as
        | Record<string, unknown>
        | undefined
    )?.isPlugin === true;
  return {
    hasStatus: args.collectionHasStatus,
    hasSlug: !isPlugin || args.fields.some(f => f.name === "slug"),
    hasTitle: !isPlugin || args.fields.some(f => f.name === "title"),
    componentSchemas: args.splitComponentSchemas ?? undefined,
    documentLocalized: args.documentLocalized,
    // A working draft always knows which language it holds: it is keyed by
    // that language, and a write that cannot name one does not store a draft
    // at all. So the snapshot's locale is never the unknown one here, and its
    // translatable values need not be held back.
    localeUnknown: false,
  };
}

/** The only things that differ between the two create entry points. */
/**
 * What a restore wrote of an entry: its own row as stored, and each language's
 * translated values as written to that language's row (keyed by language;
 * null for an entry with no languages), which its versions are recorded from.
 */
export interface RestoredRows {
  row: Record<string, unknown>;
  languageValues: ReadonlyMap<string | null, Record<string, unknown>>;
}

/**
 * A restored entry's own row: its values as a create shapes them, and every
 * system column as given. The status and its first-publication marker are
 * columns only where the collection has the Draft and Published lifecycle.
 */
export function restoredEntryRow(
  args: {
    entry: RestoredEntry;
    id: string;
    collection: unknown;
    fields: FieldDefinition[];
    tableName: string;
    /** The entry's counters as held, where the collection holds it. */
    heldRevisions: HeldRevisions | undefined;
  },
  /** The entry's values, shaped as a create shapes them for its row. */
  data: Record<string, unknown>
): Record<string, unknown> {
  const { entry } = args;
  return {
    ...restorableRowOf(data, "collection", args.tableName, args.fields),
    id: args.id,
    created_at: entry.createdAt,
    updated_at: entry.updatedAt,
    created_by: entry.createdBy ?? null,
    // Past the held counter where the restore writes over the entry.
    _revision: restoredRevision(entry.revision, args.heldRevisions?.main),
    ...restoredChangerColumns(entry.changedBy),
    _changed_at: entry.changedAt,
    ...(hasLifecycle(args.collection)
      ? {
          status: entry.status ?? null,
          first_published_at: entry.firstPublishedAt,
        }
      : {}),
  };
}

/**
 * A restored entry's row as its events read it in one language: its own row,
 * that language's translated values, and that language's own status where its
 * row keeps one (a status given where none is kept is refused,
 * `restoredStatusIssues`).
 */
export function restoredEventRow(
  written: RestoredRows,
  document: RestoredDocument | undefined
): Record<string, unknown> {
  const locale = document?.locale ?? null;
  const status = document?.language?.status;
  return {
    ...written.row,
    ...written.languageValues.get(locale),
    ...(typeof status === "string" ? { status } : {}),
  };
}
