/**
 * The words of the shared-changes notice and its discard: what the notice
 * says, what the confirmation promises in each layout, and what the editor is
 * told the discard did. Kept apart from the components so each sentence has
 * one home and its tests read it directly.
 *
 * @module components/features/entries/shared-changes/shared-changes-copy
 */
import { fieldList } from "@admin/hooks/useSharedFieldsRecovery";
import type {
  DiscardedSharedChanges,
  KeptSharedChangeReason,
} from "@admin/services/versionApi";

/** The status line's words while a language's change holds shared changes. */
export const SHARED_CHANGES_NOTICE =
  "Shared changes wait for a publish that includes Shared.";

/** The action that discards them, on the notice and in the publish dialog. */
export const DISCARD_SHARED_CHANGES = "Discard shared changes";

/** Said in the action's place while unsaved edits hold it. */
export const SAVE_FIRST = "Save or discard your unsaved changes first.";

/**
 * What the editor offers for its shared changes, told to the publish dialog
 * so it offers what the status line does: the discard, or why it waits.
 * Absent where the editor offers nothing: no shared changes in its read, or
 * an author who may not change the document.
 */
export type SharedDiscardOffer =
  | { readonly offered: true }
  | { readonly offered: false; readonly reason: string };

/** The editor's offer, from what its status line reads. */
export function sharedDiscardOfferOf(state: {
  pending: boolean;
  mayDiscard: boolean;
  unsaved: boolean;
}): SharedDiscardOffer | undefined {
  if (!state.pending || !state.mayDiscard) return undefined;
  return state.unsaved
    ? { offered: false, reason: SAVE_FIRST }
    : { offered: true };
}

/**
 * Where a language's shared changes wait, as the editor's read says: in the
 * language's own change, kept whole, or in the shared draft every language
 * saves into, kept by part. The discard does different things in each, so
 * its confirmation says different things.
 */
export type SharedChangesKept = "whole" | "by-part";

/** What the confirmation says the discard will do, in each layout. */
export function discardSharedChangesDescription(
  kept: SharedChangesKept,
  language: string
): string {
  return kept === "whole"
    ? `Resets the shared fields you can edit in ${language}'s pending change back to their live values. Its other changes stay.`
    : "Discards the shared changes you can edit, including ones saved from other languages. Each language's own changes stay.";
}

/** Why a shared field's change stays, in plain words. */
const KEPT_BECAUSE: Readonly<Record<KeptSharedChangeReason, string>> = {
  "may-not-write": "you can't edit this field",
  "copy-by-hand": "kept per language",
};

/**
 * What the editor is told the discard did: the fields put back, then each
 * kept field with why, named where the caller may read it and counted
 * otherwise.
 */
export function sharedChangesDiscardedMessage(
  result: DiscardedSharedChanges,
  labelOf: (name: string) => string
): string {
  const sentences: string[] = [];
  const hiddenDiscarded = result.hiddenDiscarded ?? 0;
  if (result.discarded.length > 0 || hiddenDiscarded > 0) {
    sentences.push(
      `Put back the live ${fieldList(result.discarded.map(labelOf), hiddenDiscarded)}.`
    );
  }
  const hiddenKept = result.hiddenKept ?? 0;
  if (result.kept.length > 0 || hiddenKept > 0) {
    sentences.push(
      `Kept ${fieldList(
        result.kept.map(
          each => `${labelOf(each.field)} (${KEPT_BECAUSE[each.reason]})`
        ),
        hiddenKept
      )}.`
    );
  }
  return sentences.join(" ") || "There were no shared changes to discard.";
}

/**
 * What the editor's read says about the shared changes of the language it
 * shows: none, or where they wait. Read from the two keys the read adds to
 * the document, which are its own and never stored.
 */
export function sharedChangesKeptOf(
  document: unknown
): SharedChangesKept | null {
  if (typeof document !== "object" || document === null) return null;
  const read = document as {
    _sharedChangesPending?: unknown;
    _sharedChangesKeptWhole?: unknown;
  };
  if (read._sharedChangesPending !== true) return null;
  return read._sharedChangesKeptWhole === true ? "whole" : "by-part";
}
