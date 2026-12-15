"use client";

/**
 * What a collection entry's document view is told of the entry's history:
 * the same facts the entry form's bar hands its History panel, and how a
 * restore made from the view is read back.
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
import { DOCUMENT_VERSION_KEY } from "@admin/lib/document-version";

import type { DocumentViewHistoryInput } from "./DocumentViewBody";
import type { EntryFormMode } from "./useEntryForm";

export interface EntryViewHistoryFacts {
  mode: EntryFormMode;
  /** The entry's schema payload, which says whether and how it keeps versions. */
  collection: {
    name: string;
    localized?: boolean;
    status?: boolean;
    draftsEnabled?: boolean;
  };
  fields: FieldConfig[];
  /** The saved entry's id, or "" before its first save. */
  entryId: string;
  /** The language being edited. */
  editingLocale: string | null;
  /** Whether the person may change the entry now, removal from code included. */
  mayEdit: boolean;
  /** The collection was removed from code: its writes are refused. */
  writesRefused: boolean;
  /** The form expects the next copy read to be the author's own change. */
  expectOwnChange: () => void;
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
  const takeOwnChange = useCallback(async () => {
    expectOwnChange();
    await refreshAfterEntryChange(queryClient, slug, entryId);
  }, [expectOwnChange, queryClient, slug, entryId]);
  const scope = useMemo(
    () =>
      entryId === "" ? null : { kind: "collection" as const, slug, entryId },
    [slug, entryId]
  );
  const retention = historyRetentionFrom(collection);
  return {
    scope,
    slug,
    facts: {
      mode: facts.mode,
      documentId: entryId === "" ? undefined : entryId,
      fields: facts.fields,
      enabled: historyEnabledFrom(collection),
    },
    localized: collection.localized === true,
    lifecycle: collection.status === true,
    ...(retention === undefined ? {} : { retention }),
    editingLocale: facts.editingLocale,
    // A restore writes the working draft, which only content with drafts
    // keeps: the server refuses it elsewhere, so it is not offered there.
    mayRestore: facts.mayEdit && collection.draftsEnabled === true,
    // Naming a version writes the history, on the same permission.
    mayName: facts.mayEdit,
    writesRefused: facts.writesRefused,
    takeOwnChange,
    readVersion: versionOf(facts.entry),
  };
}

/** The version an entry was read at, where the read says. */
function versionOf(
  entry: Readonly<Record<string, unknown>> | null | undefined
): string | undefined {
  const version = entry?.[DOCUMENT_VERSION_KEY];
  return typeof version === "string" ? version : undefined;
}
