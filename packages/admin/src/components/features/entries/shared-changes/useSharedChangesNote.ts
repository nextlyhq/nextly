/**
 * Discard the shared changes waiting in the language an editor shows, then
 * read the document again: the answer carries no document, and the editor's
 * form starts again from the read, as it does after a restore.
 *
 * @module components/features/entries/shared-changes/useSharedChangesNote
 */
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toast } from "@admin/components/ui";
import { reloadDocument } from "@admin/hooks/useSharedFieldsRecovery";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import {
  DISCARD_CHANGED_SINCE,
  staleVersionOf,
} from "@admin/lib/document-version";
import { versionApi, type VersionScope } from "@admin/services/versionApi";

import {
  fieldLabelIn,
  sharedChangesDiscardedMessage,
  sharedChangesKeptOf,
  sharedDiscardOfferOf,
  type SharedDiscardOffer,
} from "./shared-changes-copy";
import type {
  SharedChangesConfirmProps,
  SharedChangesNoteProps,
} from "./SharedChangesNote";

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
  /**
   * Told once a discard has landed. It keeps the pending change and its
   * timestamps, so nothing the preview reads moves: the editor counts it as a
   * save, as it counts a recovery's rewrite, and the preview reloads.
   */
  onDiscarded?: () => void;
}): () => Promise<void> {
  const { scope, locale, queryKey, version, fields, onDiscarded } = args;
  const queryClient = useQueryClient();
  // A field by its label where it has one, else by its name.
  const labelOf = useMemo(() => fieldLabelIn(fields), [fields]);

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
    // The discard landed: the editor counts it, so its preview reloads.
    onDiscarded?.();
    // After the toast: a reload that fails is said on its own, the discard
    // having been done.
    try {
      await reloadDocument(queryClient, queryKey, locale);
    } catch {
      toast.error(
        "The shared changes were discarded, but the page couldn't be read again. Reload it to see the current values."
      );
    }
  }, [scope, locale, queryKey, version, labelOf, queryClient, onDiscarded]);
}

/**
 * What an editor shows about the shared changes of the language it edits: the
 * status line's note, where they wait as the editor's read says, and their
 * discard, offered to an author who may make it, on a document they hold; and
 * the discard's confirmation, which the form mounts where its other dialogs
 * are, so a publish refused over these changes reaches it whatever the page
 * draws. A discard starts the form again from the read that follows it, so
 * unsaved work is saved or dropped first. One answer for the entry and the
 * Single forms.
 */
export function useSharedChangesNote(args: {
  /** The document as the editor read it. */
  document: unknown;
  /** The language being edited, by its name; absent for the default. */
  language: string | undefined;
  /** Whether the author may change the document now. */
  mayDiscard: boolean;
  /** Whether the form holds work not yet saved, its own fields' or not. */
  unsaved: boolean;
  discard: Parameters<typeof useDiscardSharedChanges>[0];
  /**
   * Requests for the confirmation from elsewhere, such as a publish refused
   * over these changes: each new number opens it, where the discard is offered.
   */
  asked?: number;
  /** Told what the note offers, and told again when that changes. */
  onOffer?: (offer: SharedDiscardOffer | undefined) => void;
}): {
  note: Omit<SharedChangesNoteProps, "className">;
  confirm: SharedChangesConfirmProps;
} {
  const onDiscard = useDiscardSharedChanges(args.discard);
  const kept = sharedChangesKeptOf(args.document);
  const { onOffer, mayDiscard, unsaved, asked } = args;
  const pending = kept !== null;
  // The note and the publish dialog offer the same thing, from one judgement.
  const offer = sharedDiscardOfferOf({ pending, mayDiscard, unsaved });
  const offered = offer?.offered === true;
  useEffect(() => {
    if (onOffer === undefined) return undefined;
    onOffer(sharedDiscardOfferOf({ pending, mayDiscard, unsaved }));
    return () => onOffer(undefined);
  }, [onOffer, pending, mayDiscard, unsaved]);

  const [confirming, setConfirming] = useState(false);
  // Opened by a request from elsewhere only where the note's action is
  // offered, and only by a new request: the action becoming available opens
  // nothing.
  const handled = useRef(asked ?? 0);
  useEffect(() => {
    const request = asked ?? 0;
    if (request === handled.current) return;
    handled.current = request;
    if (offered) setConfirming(true);
  }, [asked, offered]);

  return {
    note: {
      kept,
      onAsk: offer === undefined ? undefined : () => setConfirming(true),
      unavailable: offer?.offered === false ? offer.reason : undefined,
    },
    confirm: {
      kept,
      language: args.language ?? "this language",
      open: confirming && offered,
      onOpenChange: setConfirming,
      onDiscard,
    },
  };
}
