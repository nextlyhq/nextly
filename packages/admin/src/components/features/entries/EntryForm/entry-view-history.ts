"use client";

/**
 * What a document view is told of the document's history: the same facts the
 * form's bar hands its History panel, and how a restore made from the view is
 * read back. One builder for both kinds of document, so a collection entry's
 * page editor and a Single's offer History by the same rules: only the scope
 * the history is read at and how the restored draft is read back differ.
 *
 * @module components/features/entries/EntryForm/entry-view-history
 */

import { useQueryClient } from "@tanstack/react-query";
import type { FieldConfig } from "nextly/config";
import { useCallback, useMemo } from "react";

import {
  historyEnabledFrom,
  historyRetentionFrom,
} from "@admin/components/features/versions/history-enabled";
import { refreshAfterEntryChange } from "@admin/hooks/queries/entry-cache";
import { refreshAfterSingleDocumentChange } from "@admin/hooks/queries/useSingles";
import { DOCUMENT_VERSION_KEY } from "@admin/lib/document-version";
import type { VersionScope } from "@admin/services/versionApi";

import type { DocumentViewHistoryInput } from "./DocumentViewBody";
import type { EntryFormMode } from "./useEntryForm";

/** The schema payload's facts that say whether and how a document keeps versions. */
interface VersionedSchema {
  localized?: boolean;
  status?: boolean;
  draftsEnabled?: boolean;
}

/** What a document view's history needs from the form, whichever document it is. */
interface ViewHistoryFacts {
  mode: EntryFormMode;
  schema: VersionedSchema;
  fields: FieldConfig[];
  /** The saved document's id, or "" before its first save. */
  documentId: string;
  /** The language being edited. */
  editingLocale: string | null;
  /** Whether the person may change the document now, removal from code included. */
  mayEdit: boolean;
  /** The collection or Single was removed from code: its writes are refused. */
  writesRefused: boolean;
  /** The document as last read, whose version (`_rev`) a restore waits for. */
  document: Readonly<Record<string, unknown>> | null | undefined;
}

export interface EntryViewHistoryFacts {
  mode: EntryFormMode;
  /** The entry's schema payload, which says whether and how it keeps versions. */
  collection: VersionedSchema & { name: string };
  fields: FieldConfig[];
  /** The saved entry's id, or "" before its first save. */
  entryId: string;
  /** The language being edited. */
  editingLocale: string | null;
  /** Whether the person may change the entry now, removal from code included. */
  mayEdit: boolean;
  /** The collection was removed from code: its writes are refused. */
  writesRefused: boolean;
  /**
   * The form expects the copy at the version the change made to be the
   * author's own.
   */
  expectOwnChange: (made: string) => void;
  /** The entry as last read, whose version (`_rev`) a restore waits for. */
  entry: Readonly<Record<string, unknown>> | null | undefined;
}

export function useEntryViewHistory(
  facts: EntryViewHistoryFacts
): DocumentViewHistoryInput {
  const queryClient = useQueryClient();
  const { collection, entryId, expectOwnChange } = facts;
  const slug = collection.name;
  // The restored draft is read back as the author's own: their form takes it
  // in, rather than saying someone else changed the entry.
  const takeOwnChange = useCallback(
    async (made?: string) => {
      // Only by the version it made: with none answered, the copy read back
      // is judged as anyone's, and a save over it is refused, not guessed.
      if (made !== undefined) expectOwnChange(made);
      await refreshAfterEntryChange(queryClient, slug, entryId);
    },
    [expectOwnChange, queryClient, slug, entryId]
  );
  const scope = useMemo(
    () =>
      entryId === "" ? null : { kind: "collection" as const, slug, entryId },
    [slug, entryId]
  );
  return viewHistory(scope, slug, takeOwnChange, {
    mode: facts.mode,
    schema: collection,
    fields: facts.fields,
    documentId: entryId,
    editingLocale: facts.editingLocale,
    mayEdit: facts.mayEdit,
    writesRefused: facts.writesRefused,
    document: facts.entry,
  });
}

export interface SingleViewHistoryFacts {
  /** The Single's schema payload, which says whether and how it keeps versions. */
  single: VersionedSchema & { slug: string };
  fields: FieldConfig[];
  /** The Single's document id, or "" while it has none. */
  documentId: string;
  /** The language being edited. */
  editingLocale: string | null;
  /** Whether the person may change the Single now, removal from code included. */
  mayEdit: boolean;
  /** The Single was removed from code: its writes are refused. */
  writesRefused: boolean;
  /** The form expects the copy at the version the change made to be its own. */
  expectOwnChange: (made: string) => void;
  /** The Single's document as last read, whose version (`_rev`) a restore waits for. */
  document: Readonly<Record<string, unknown>> | null | undefined;
}

/**
 * A Single's history as its document view places it. A Single has one
 * document, addressed by its slug, so the history is read at the Single's own
 * address; the restored draft is read back as the Single's update reads it,
 * as the author's own change.
 */
export function useSingleViewHistory(
  facts: SingleViewHistoryFacts
): DocumentViewHistoryInput {
  const queryClient = useQueryClient();
  const { single, documentId, expectOwnChange } = facts;
  const slug = single.slug;
  const takeOwnChange = useCallback(
    (made?: string) => {
      if (made !== undefined) expectOwnChange(made);
      return refreshAfterSingleDocumentChange(queryClient, slug);
    },
    [expectOwnChange, queryClient, slug]
  );
  const scope = useMemo(
    () =>
      documentId === "" ? null : { kind: "single" as const, slug, documentId },
    [slug, documentId]
  );
  return viewHistory(scope, slug, takeOwnChange, {
    mode: "edit",
    schema: single,
    fields: facts.fields,
    documentId,
    editingLocale: facts.editingLocale,
    mayEdit: facts.mayEdit,
    writesRefused: facts.writesRefused,
    document: facts.document,
  });
}

/** The history a document view places, from the form's facts about it. */
function viewHistory(
  scope: VersionScope | null,
  slug: string,
  takeOwnChange: (made?: string) => Promise<void>,
  facts: ViewHistoryFacts
): DocumentViewHistoryInput {
  const { schema } = facts;
  const retention = historyRetentionFrom(schema);
  return {
    scope,
    slug,
    facts: {
      mode: facts.mode,
      documentId: facts.documentId === "" ? undefined : facts.documentId,
      fields: facts.fields,
      enabled: historyEnabledFrom(schema),
    },
    localized: schema.localized === true,
    lifecycle: schema.status === true,
    ...(retention === undefined ? {} : { retention }),
    editingLocale: facts.editingLocale,
    // A restore writes the working draft, which only content with drafts
    // keeps: the server refuses it elsewhere, so it is not offered there.
    mayRestore: facts.mayEdit && schema.draftsEnabled === true,
    // Naming a version writes the history, on the same permission.
    mayName: facts.mayEdit,
    writesRefused: facts.writesRefused,
    takeOwnChange,
    readVersion: versionOf(facts.document),
  };
}

/** The version a document was read at, where the read says. */
function versionOf(
  document: Readonly<Record<string, unknown>> | null | undefined
): string | undefined {
  const version = document?.[DOCUMENT_VERSION_KEY];
  return typeof version === "string" ? version : undefined;
}
