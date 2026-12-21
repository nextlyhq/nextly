/**
 * Whether saved changes wait beside the live version, from the moment a save
 * is stored.
 *
 * The page's own copy says so (`_isWorkingDraft`) only once it has been read
 * again. Until then a live page with a change just saved looked as if nothing
 * waited: Publish read "Published" and did nothing, then "Publish changes"
 * once more. What the save or the publish came to is known at once, so it
 * answers until a newer copy does.
 *
 * Only of a store that went through, and only while the same copy is on
 * screen: a refused save changes nothing here, and whatever is read next, a
 * colleague's publish included, is the document's own word.
 *
 * @module components/features/entries/EntryForm/saved-pending
 */
import { useRef, useState } from "react";

import type { DocumentActionOutcome } from "./useDocumentActionBindings";

/** A store as the editor's host hands it: one that says nothing answers nothing. */
type Store<Args extends unknown[]> = (
  ...args: Args
) => void | Promise<DocumentActionOutcome>;

export interface SavedPending {
  /** Whether changes wait, as far as is known now. */
  pending: boolean;
  /**
   * `store`, noting what it leaves: `leaves` says whether a store that goes
   * through leaves changes waiting. One that published nothing in the end but
   * saved the work on the way (`stored`) leaves them waiting.
   */
  noting: <Args extends unknown[]>(
    leaves: boolean,
    store: Store<Args> | undefined
  ) => Store<Args> | undefined;
}

export function useSavedPending(
  /** The copy of the document on screen: a new object for each read. */
  document: unknown,
  /** What that copy says. */
  read: boolean
): SavedPending {
  const [stored, setStored] = useState<{
    over: unknown;
    pending: boolean;
  } | null>(null);
  const shown = useRef(document);
  shown.current = document;
  const note = (
    over: unknown,
    leaves: boolean,
    outcome: DocumentActionOutcome
  ) => {
    const pending = outcome.ok ? leaves : outcome.stored;
    if (pending !== undefined) setStored({ over, pending });
  };
  return {
    pending:
      stored !== null && stored.over === document ? stored.pending : read,
    noting: (leaves, store) =>
      store &&
      ((...args) => {
        // The copy the store was made from. One that replaces it before the
        // answer, read again or another document's, has the last word.
        const over = shown.current;
        const running = store(...args);
        return running?.then(outcome => {
          note(over, leaves, outcome);
          return outcome;
        });
      }),
  };
}
