/**
 * Discard the shared changes waiting in the language an editor shows, then
 * read the document again: the answer carries no document, and the editor's
 * form starts again from the read, as it does after a restore.
 *
 * @module components/features/entries/shared-changes/useSharedChangesNote
 */
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import { toast } from "@admin/components/ui";
import { reloadDocument } from "@admin/hooks/useSharedFieldsRecovery";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import {
  DISCARD_CHANGED_SINCE,
  staleVersionOf,
} from "@admin/lib/document-version";
import { versionApi, type VersionScope } from "@admin/services/versionApi";

import {
  sharedChangesDiscardedMessage,
  sharedChangesKeptOf,
  sharedDiscardOfferOf,
  type SharedDiscardOffer,
} from "./shared-changes-copy";
import type { SharedChangesNoteProps } from "./SharedChangesNote";

function useDiscardSharedChanges(args: {
  /** The document; null while it has no id yet, when there is nothing to discard. */
  scope: VersionScope | null;
  /** The language being edited; absent means the default. */
  locale?: string;
  /** The document's detail key, which every read of it in the editor sits under. */
  queryKey: QueryKey;
  /** The version the editor's copy started from, read when the discard is asked. */
  version: () => string | undefined;
  /** The document's fields, whose labels the editor is told the outcome in. */
  fields: readonly { name?: unknown; label?: unknown }[];
}): () => Promise<void> {
  const { scope, locale, queryKey, version, fields } = args;
  const queryClient = useQueryClient();
  // A field by its label where it has one, else by its name.
  const labelOf = useCallback(
    (name: string): string => {
      const label = fields.find(field => field.name === name)?.label;
      return typeof label === "string" && label !== "" ? label : name;
    },
    [fields]
  );

  return useCallback(async () => {
    if (scope === null) return;
    try {
      const { item } = await versionApi.discardSharedChanges(
        scope,
        locale,
        version()
      );
      toast.success(sharedChangesDiscardedMessage(item, labelOf));
    } catch (error) {
      // Changed since the editor's copy: read again, so a second try starts
      // from the version on screen, as a draft discard's refusal does.
      const stale = staleVersionOf(error) !== undefined;
      if (stale) void queryClient.invalidateQueries({ queryKey });
      toast.error(
        stale
          ? DISCARD_CHANGED_SINCE
          : `Couldn't discard the shared changes: ${apiErrorMessage(error)}`
      );
      throw error;
    }
    // After the toast: a reload that fails is said on its own, the discard
    // having been done.
    try {
      await reloadDocument(queryClient, queryKey, locale);
    } catch {
      toast.error(
        "The shared changes were discarded, but the page couldn't be read again. Reload it to see the current values."
      );
    }
  }, [scope, locale, queryKey, version, labelOf, queryClient]);
}

/**
 * What an editor's status line shows about the shared changes of the language
 * it edits: where they wait, as the editor's read says, and their discard,
 * offered to an author who may make it, on a document they hold. A discard
 * starts the form again from the read that follows it, so unsaved edits are
 * saved or dropped first. One answer for the entry and the Single forms.
 */
export function useSharedChangesNote(args: {
  /** The document as the editor read it. */
  document: unknown;
  /** The language being edited, by its name; absent for the default. */
  language: string | undefined;
  /** Whether the author may change the document now. */
  mayDiscard: boolean;
  /** Whether the form holds edits not yet saved. */
  unsaved: boolean;
  discard: Parameters<typeof useDiscardSharedChanges>[0];
  /** See `SharedChangesNoteProps.askedToConfirm`. */
  asked?: number;
  /** Told what the note offers, and told again when that changes. */
  onOffer?: (offer: SharedDiscardOffer | undefined) => void;
}): Omit<SharedChangesNoteProps, "className"> {
  const onDiscard = useDiscardSharedChanges(args.discard);
  const kept = sharedChangesKeptOf(args.document);
  const { onOffer, mayDiscard, unsaved } = args;
  const pending = kept !== null;
  // The note and the publish dialog offer the same thing, from one judgement.
  const offer = sharedDiscardOfferOf({ pending, mayDiscard, unsaved });
  useEffect(() => {
    if (onOffer === undefined) return undefined;
    onOffer(sharedDiscardOfferOf({ pending, mayDiscard, unsaved }));
    return () => onOffer(undefined);
  }, [onOffer, pending, mayDiscard, unsaved]);
  return {
    kept,
    language: args.language ?? "this language",
    onDiscard: offer === undefined ? undefined : onDiscard,
    unavailable: offer?.offered === false ? offer.reason : undefined,
    askedToConfirm: args.asked,
  };
}
