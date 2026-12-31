"use client";

/**
 * Duplicate, for a saved entry's editor: the server's own copy of the entry
 * (`POST …/entries/:id/duplicate`, which clears the unique fields such as the
 * slug and marks the title as a copy), kept a draft where the collection has
 * a lifecycle, then opened where a click on it opens it: the form, or the
 * view its collection opens in (the page editor, for a page).
 *
 * Offered to someone who may create entries of the collection, as the
 * route's own gate asks (a duplicate is a create); the route also reads the
 * source as the caller, so what they may not read is not copied.
 *
 * @module components/features/entries/EntryForm/useDuplicateDocument
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { toast } from "@admin/components/ui";
import { refreshAfterCreate } from "@admin/hooks/queries/useCreateEntry";
import { useCan } from "@admin/hooks/useCan";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { navigateTo } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { entryApi } from "@admin/services/entryApi";

import type { DocumentActionOutcome } from "./useDocumentActionBindings";

/** What the editor's actions are handed for Duplicate. */
export interface DuplicateDocument {
  /**
   * Makes the copy and opens it, answering with what it came to; absent
   * where Duplicate is not offered.
   */
  onDuplicate?: () => Promise<DocumentActionOutcome>;
}

export function useDuplicateDocument(
  /** The entry's collection: its slug, and whether it has a lifecycle. */
  collection: { name: string; status?: boolean | undefined },
  /** The saved entry's id; empty while it is being created. */
  entryId: string
): DuplicateDocument {
  const collectionSlug = collection.name;
  const hasStatus = collection.status === true;
  // The route's gate: a duplicate is a create.
  const mayCreate = useCan(`create-${collectionSlug}`);
  const addressOf = useDocumentAddress();
  const queryClient = useQueryClient();
  const duplicate = useCallback(async (): Promise<DocumentActionOutcome> => {
    try {
      // A copy starts as a draft, whatever its source is: it goes live
      // only when someone publishes it.
      const copy = await entryApi.duplicate(
        collectionSlug,
        entryId,
        hasStatus ? { status: "draft" } : undefined
      );
      // The copy is a new entry: its collection's lists and counts are
      // read again, so going back to the list shows it.
      refreshAfterCreate(queryClient, collectionSlug);
      toast.success("Duplicated");
      navigateTo(
        addressOf({
          kind: "collection",
          slug: collectionSlug,
          id: String(copy.id),
        })
      );
      return { ok: true, item: { id: String(copy.id) } };
    } catch (error) {
      // The refused field's own words where the server names one ("…already
      // has a template named …"), rather than "Validation failed." alone.
      const message = apiErrorMessage(error, "The copy couldn't be made.");
      toast.error("Couldn't duplicate", { description: message });
      // Said already, in the toast.
      return { ok: false, reason: "failed", message, reported: true };
    }
  }, [addressOf, collectionSlug, entryId, hasStatus, queryClient]);
  if (entryId === "" || !mayCreate) return {};
  return { onDuplicate: duplicate };
}
