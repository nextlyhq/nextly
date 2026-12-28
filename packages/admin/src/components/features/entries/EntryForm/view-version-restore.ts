"use client";

/**
 * "Restore as draft" for a document view: the server restores the version
 * into the working draft, and the view is drawn afresh over it.
 *
 * A view may keep its own working copy of what it edits, read once as it
 * mounts (the page builder does), so a restore made on the server reaches it
 * only through a new mount, as a recovery restore does. In order:
 *
 * 1. Unsaved work is saved as a draft first, through the document's own Save
 *    (which commits what the view holds), when the author chose to keep it;
 *    a save that fails stops here and nothing is restored.
 * 2. The view goes, handing over anything it still holds.
 * 3. The server restores the version (`versionApi.restore`), judged as an
 *    update from the version the editor's copy started from: the draft it
 *    replaces is kept as "Before restore", and nothing published moves.
 * 4. Work the author chose to discard is dropped, and the restored draft is
 *    read back as the author's own change.
 * 5. A fresh view is drawn once the form holds the restored values; one that
 *    has not arrived after a while is drawn anyway, over what the form holds.
 *
 * A restore the server refuses draws the view again over the form as it was.
 *
 * @module components/features/entries/EntryForm/view-version-restore
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";

import { useDocumentHistory } from "@admin/components/features/versions/document-history-context";
import type { RestoreAsDraftOutcome } from "@admin/components/features/versions/document-view-history";
import type { RestoreAsDraftChoice } from "@admin/components/features/versions/RestoreAsDraftDialog";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { DOCUMENT_VERSION_KEY } from "@admin/lib/document-version";
import { versionApi, type VersionScope } from "@admin/services/versionApi";

import { useHostedDocumentActions } from "./DocumentActionsContext";
import type { DocumentActionOutcome } from "./useDocumentActionBindings";

/** How long a fresh view waits for the restored draft to reach the form. */
const READ_BACK_WAIT_MS = 5000;

export interface ViewVersionRestoreDeps {
  form: UseFormReturn<Record<string, unknown>>;
  /** The document's Save where it stores without publishing; absent where it would publish. */
  saveDraft: (() => Promise<DocumentActionOutcome>) | undefined;
  /** The version the editor's copy started from, in a language. */
  versionFor:
    | ((locale: string | null) => Promise<string | undefined>)
    | undefined;
  /**
   * Read the document back, as the author's own change: the version the
   * restore made, where its answer said, is theirs and no other.
   */
  takeOwnChange: ((made?: string) => Promise<void>) | undefined;
  /**
   * The document's version as the editor last read it (`_rev`): the view is
   * drawn again once the read-back of the restore's own version has reached
   * the form, and not on an earlier read (a save's) landing meanwhile.
   */
  readVersion: string | undefined;
}

export interface ViewVersionRestore {
  /** The view is away for the restore. */
  withdrawn: boolean;
  /** Counts the restores, so the view is drawn afresh after each. */
  generation: number;
  restoreAsDraft: (args: {
    scope: VersionScope;
    versionNo: number;
    locale: string | null;
    choice: RestoreAsDraftChoice | null;
  }) => Promise<RestoreAsDraftOutcome>;
}

/**
 * Whether the restored draft has reached the form: the form started again
 * from a read, and that read is of the restore's own version, where the
 * restore said which.
 */
function readBack(
  awaiting: { before: unknown; version: string | undefined },
  defaults: unknown,
  readVersion: string | undefined
): boolean {
  if (defaults === awaiting.before) return false;
  return awaiting.version === undefined || readVersion === awaiting.version;
}

export function useViewVersionRestore(
  deps: ViewVersionRestoreDeps
): ViewVersionRestore {
  const [withdrawn, setWithdrawn] = useState(false);
  const [generation, setGeneration] = useState(0);
  // The form's starting values the read-back replaces, while it is awaited.
  const [awaiting, setAwaiting] = useState<{
    before: unknown;
    version: string | undefined;
  } | null>(null);
  const latest = useRef(deps);
  latest.current = deps;
  // Resolved once the view has gone, after the commit that withdrew it.
  const gone = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!withdrawn) return;
    gone.current?.();
    gone.current = null;
  }, [withdrawn]);

  const drawAgain = useCallback(() => {
    setAwaiting(null);
    setWithdrawn(false);
    setGeneration(count => count + 1);
  }, []);

  // The form takes the restored draft in on its own render; the view is drawn
  // again on the one after, so it reads the restored values.
  const defaults = deps.form.formState.defaultValues;
  const { readVersion } = deps;
  useEffect(() => {
    if (awaiting === null) return;
    if (readBack(awaiting, defaults, readVersion)) {
      drawAgain();
      return;
    }
    const timer = setTimeout(drawAgain, READ_BACK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaiting, defaults, readVersion, drawAgain]);

  const restoreAsDraft = useCallback<ViewVersionRestore["restoreAsDraft"]>(
    async ({ scope, versionNo, locale, choice }) => {
      const { saveDraft } = latest.current;
      if (choice === "save") {
        if (saveDraft === undefined) {
          return {
            ok: false,
            message:
              "Your changes can't be saved as a draft here, so nothing was restored.",
          };
        }
        const saved = await saveDraft();
        if (!saved.ok) {
          return {
            ok: false,
            message: `Your changes weren't saved, so nothing was restored. ${saved.message}`,
          };
        }
      }
      await new Promise<void>(resolve => {
        gone.current = resolve;
        setWithdrawn(true);
      });
      const { form, versionFor, takeOwnChange } = latest.current;
      let restored: string | undefined;
      let left: readonly string[];
      try {
        const version = await versionFor?.(locale);
        const answer = await versionApi.restore(scope, versionNo, version);
        restored = answer[DOCUMENT_VERSION_KEY];
        left = answer.droppedFields;
      } catch (error) {
        drawAgain();
        return {
          ok: false,
          message: apiErrorMessage(error, "The version could not be restored."),
        };
      }
      // Work the author chose not to keep goes, so the read-back replaces it.
      if (choice === "discard") form.reset();
      setAwaiting({ before: form.formState.defaultValues, version: restored });
      await takeOwnChange?.(restored);
      return { ok: true, left };
    },
    [drawAgain]
  );

  return { withdrawn, generation, restoreAsDraft };
}

/**
 * The restore as a document view's body uses it: saving through the
 * document's own Save where it stores without publishing, from the version
 * the editor's copy started from, and asking the document's own answer to
 * whether work is unsaved.
 */
export function useDocumentViewRestore(
  form: UseFormReturn<Record<string, unknown>>,
  /** How the restored draft is read back; absent, the view has no history. */
  history:
    | {
        takeOwnChange: (made?: string) => Promise<void>;
        readVersion: string | undefined;
      }
    | undefined
): ViewVersionRestore & { unsaved: () => boolean } {
  const actions = useHostedDocumentActions();
  const restore = useViewVersionRestore({
    form,
    saveDraft: actions.saveWithoutPublishing,
    versionFor: useDocumentHistory().versionFor,
    takeOwnChange: history?.takeOwnChange,
    readVersion: history?.readVersion,
  });
  // Read when the restore asks, not when it was drawn.
  const dirty = useRef(actions.dirty);
  dirty.current = actions.dirty;
  const unsaved = useCallback(() => dirty.current, []);
  // A discarded working draft puts the live values in the form from outside
  // the view, as a restore does, so the view is drawn afresh then too.
  return {
    ...restore,
    generation: restore.generation + actions.discards,
    unsaved,
  };
}
