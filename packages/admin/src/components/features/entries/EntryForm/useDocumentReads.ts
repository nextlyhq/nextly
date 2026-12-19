/**
 * How an editor's form takes in each read of its document: one rule for the
 * entry editor and the Single's.
 *
 * A read arrives for many reasons the author did not ask for: the window got
 * the focus back, another part of the page changed, a colleague's save was
 * noticed. How far it resets the form is `resetDecision`'s. This carries the
 * decision out, and keeps the two things that outrank it: a form held on a
 * change until the author chooses, and a current version the author asked to
 * load, which the next newer read brings.
 *
 * Somebody else's newer version read over unsaved work is held off. The form
 * keeps its values and the version they began from, so a save of any kind, and
 * a recovery point, is still judged from there; and the editor is told, to
 * offer the choice (`useHeldDocumentChange`).
 *
 * @module components/features/entries/EntryForm/useDocumentReads
 */
import { useCallback, useRef, useState, type RefObject } from "react";
import type { UseFormReturn } from "react-hook-form";

import { copiedValuesFor } from "@admin/components/features/entries/copied-values";
import { versionOf } from "@admin/lib/document-version";

import {
  isSameCopy,
  isVersionMade,
  ownChangeEnds,
  resetDecision,
  type EntryIdentity,
  type OwnWrites,
} from "./entry-reset";
import { unsavedFields } from "./open-view-copy";
import type { EntryData } from "./useEntryForm";
import type { VersionConflictState } from "./useVersionConflict";

type Values = Record<string, unknown>;

/**
 * A reset that keeps what is unsaved: the fields the author changed keep their
 * values and every other field takes the arriving one, and the form keeps the
 * errors it shows, what was touched, and that it was submitted, so a failed
 * save's field errors and re-validation survive the rollback that follows it.
 */
const KEEP_UNSAVED = {
  keepDirtyValues: true,
  keepDirty: true,
  keepErrors: true,
  keepTouched: true,
  keepIsSubmitted: true,
  keepSubmitCount: true,
} as const;

/** A document as read, and what the form takes from it. */
export interface DocumentRead {
  document: EntryData;
  identity: EntryIdentity;
  /** The document's values as the form holds them. */
  values: Values;
}

export interface DocumentReads {
  /** Take `read` in, as far as the author's work allows; whether it was. */
  take: (read: DocumentRead) => boolean;
  /**
   * Load `read`, the current version a refused or told change was about, on
   * the author's choice. False, and awaited instead, where it is still the
   * version their edits began from.
   */
  load: (read: DocumentRead | null) => boolean;
  /** The author keeps editing after all: no read is awaited any more. */
  stopAwaiting: () => void;
  /**
   * Let go of a hold with nothing unsaved left to keep. A read held off
   * meanwhile is taken in then: read again unchanged, it would not arrive.
   */
  release: () => void;
  /** Moves as `release` asks for the read on hand to be taken again. */
  retakes: number;
  /** The copy the form last took in or held off, which a newer one is judged from. */
  shown: RefObject<EntryIdentity | undefined>;
}

/** Whether a published document is no longer, as `next` has it. */
function tookDown(last: EntryData | null, next: EntryData): boolean {
  return last?.status === "published" && next.status === "draft";
}

/**
 * The fields the document was read with before and not now: the author may no
 * longer read them, so what they held leaves the screen with the read.
 */
function withheldSince(last: EntryData | null, next: EntryData): string[] {
  if (last === null) return [];
  return Object.keys(last).filter(name => !(name in next));
}

export function useDocumentReads({
  form,
  version,
  ownSave,
  fieldWork,
  recovering,
}: {
  form: UseFormReturn<Values>;
  version: VersionConflictState;
  ownSave: RefObject<OwnWrites>;
  /**
   * Whether a field holds unsaved work the form's values lack, such as an
   * open page builder, asked as a read arrives.
   */
  fieldWork: () => boolean;
  /** Whether a refused publish is being recovered, whose reads are its own. */
  recovering: () => boolean;
}): DocumentReads {
  const shown = useRef<EntryIdentity | undefined>(undefined);
  const shownDocument = useRef<EntryData | null>(null);
  const heldOff = useRef(false);
  const [retakes, setRetakes] = useState(0);
  // Set when the author chose to load the current version before the read
  // that brings it arrived: the next one newer than their edits replaces them.
  const awaiting = useRef(false);
  const asked = useRef({ fieldWork, recovering });
  asked.current = { fieldWork, recovering };
  const {
    pinned,
    refusedFrom,
    release: letGo,
    adoptRead,
    setAwaitingRead,
    startedFrom,
    holdForRead,
  } = version;

  const stopAwaiting = useCallback(() => {
    awaiting.current = false;
    setAwaitingRead(false);
  }, [setAwaitingRead]);

  /** The form starts again from `read`, nothing of its own kept. */
  const startFrom = useCallback(
    ({ document, identity, values }: DocumentRead, another: boolean) => {
      shown.current = identity;
      shownDocument.current = document;
      heldOff.current = false;
      ownSave.current.replaces = false;
      adoptRead(document, { values, another });
      form.reset(values);
      // Nothing a copy put into the form is in it any more.
      copiedValuesFor(form.control).clear();
    },
    [adoptRead, form, ownSave]
  );

  /**
   * Leave the form as it is, and say so. The read is noted as the one seen,
   * so it is not taken for a newer one once the author has chosen.
   */
  const holdOff = useCallback(
    ({ document, identity }: DocumentRead) => {
      for (const name of withheldSince(shownDocument.current, document)) {
        if (form.getValues(name) !== undefined) form.setValue(name, undefined);
      }
      const unpublished = tookDown(shownDocument.current, document);
      shown.current = identity;
      shownDocument.current = document;
      heldOff.current = true;
      if (identity.rev !== undefined) {
        holdForRead({ currentVersion: identity.rev, unpublished });
      }
    },
    [form, holdForRead]
  );

  const take = useCallback(
    (read: DocumentRead): boolean => {
      const { document, identity, values } = read;
      const last = shown.current;
      const another = last !== undefined && last.scope !== identity.scope;
      if (another && (pinned() || awaiting.current)) {
        // A read of another document or language: the hold was about the one
        // left, and keeping it would leave the form showing and saving that
        // document's values.
        stopAwaiting();
        letGo();
      } else if (awaiting.current) {
        // The read the author asked for is newer than the version their edits
        // began from, which are kept as a recovery point.
        if (versionOf(document) === refusedFrom()) return false;
        stopAwaiting();
        letGo();
        startFrom(read, false);
        return true;
      } else if (pinned()) {
        holdOff(read);
        return false;
      }
      const own = ownSave.current;
      const fieldWork = asked.current.fieldWork();
      const decision = resetDecision(
        last,
        identity,
        asked.current.recovering() ? { ...own, replaces: true } : own,
        {
          startedFrom: startedFrom(),
          unsaved: hasUnsavedWork(form, values, fieldWork),
        }
      );
      const ownChange = isVersionMade(own.ownChange?.made, identity.rev);
      // Taken in once: a later newer version is someone else's again.
      if (ownChangeEnds(own.ownChange, identity, decision)) {
        own.ownChange = undefined;
      }
      if (decision === "hold") {
        holdOff(read);
        return false;
      }
      if (decision === "full") {
        startFrom(read, another);
        return true;
      }
      shown.current = identity;
      shownDocument.current = document;
      // The author's own change is a read too: its version is what the copy
      // starts from, where the edits kept over it are not older than it. The
      // echo of their own save keeps the version that save answered.
      if (decision === "own-change") {
        adoptRead(document, { values, keeps: unsavedFields(form), ownChange });
      }
      // The copy on screen read again, while a field holds work the form
      // lacks: there is nothing to take, and a new value for that field would
      // start it again under the author.
      const nothingNew =
        fieldWork && last !== undefined && isSameCopy(last, identity);
      if (!nothingNew) form.reset(values, KEEP_UNSAVED);
      return true;
    },
    [
      adoptRead,
      form,
      holdOff,
      letGo,
      ownSave,
      pinned,
      refusedFrom,
      startFrom,
      startedFrom,
      stopAwaiting,
    ]
  );

  const load = useCallback(
    (read: DocumentRead | null): boolean => {
      if (read === null || versionOf(read.document) === refusedFrom()) {
        // The read that brings the current version is still on its way.
        awaiting.current = true;
        setAwaitingRead(true);
        return false;
      }
      letGo();
      startFrom(read, false);
      return true;
    },
    [letGo, refusedFrom, setAwaitingRead, startFrom]
  );

  const release = useCallback(() => {
    letGo();
    if (!heldOff.current) return;
    shown.current = undefined;
    setRetakes(count => count + 1);
  }, [letGo]);

  return { take, load, stopAwaiting, release, retakes, shown };
}

/**
 * Whether the form holds work of the author's own that `values` would
 * replace. Not a field the form filled by itself, which never marks it
 * changed, nor one that already holds what was read.
 */
function hasUnsavedWork(
  form: UseFormReturn<Values>,
  values: Values,
  fieldWork: boolean
): boolean {
  if (fieldWork) return true;
  if (!form.formState.isDirty) return false;
  const now = form.getValues();
  return unsavedFields(form).some(
    name => JSON.stringify(now[name]) !== JSON.stringify(values[name])
  );
}
