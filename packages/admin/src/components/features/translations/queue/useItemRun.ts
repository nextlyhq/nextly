/**
 * The run a queue item is part of: its save that moves on, its Save anyway,
 * and its translation kept as it stands, each moving the run on only where
 * something of the item's text was written, and what the item says otherwise.
 *
 * @module components/features/translations/queue/useItemRun
 */

import { useState } from "react";

import { nestedPayload } from "@admin/components/features/translations/page/nested-text";
import type { TranslationField } from "@admin/components/features/translations/page/translation-fields";
import { changedRows } from "@admin/components/features/translations/page/translation-save";
import type { useTranslationForm } from "@admin/components/features/translations/page/useTranslationForm";

type Editing = ReturnType<typeof useTranslationForm>;

/** What the run reads of the item. */
interface ItemRunArgs {
  editing: Editing;
  /** The field the item writes, or none. */
  rows: readonly TranslationField[];
  /** The one container the item writes, or none. */
  nested: readonly TranslationField[];
  /** The save's own claim about each text, for the save's own rule of a change. */
  claimOf: Parameters<typeof nestedPayload>[3];
  /** Whether the form still holds the item's text, after a save over a newer document. */
  stillThere: () => boolean;
  /** The item's guard's own way of leaving without asking. */
  leaveGuard: { current: (() => void) | undefined };
  /** The save took: the screen moves on and drops the item. */
  onSaved: () => void;
}

/** Whether any of the item's words are unsaved: typed since a save was made. */
function typedSince({ editing, rows, nested }: ItemRunArgs): boolean {
  return [...rows, ...nested].some(
    ({ name }) => editing.form.getFieldState(name).isDirty
  );
}

/**
 * Whether a save now would change nothing, by the save's own rule for both
 * kinds of text: one typed and put back, or cleared to the empty it began
 * as, is no change, as the save sends nothing.
 */
function nothingToSave({
  editing,
  rows,
  nested,
  claimOf,
}: ItemRunArgs): boolean {
  const { form } = editing;
  const startedFrom = form.formState.defaultValues ?? {};
  return (
    changedRows(rows, form.getValues(), startedFrom).length === 0 &&
    Object.keys(
      nestedPayload(nested, form.getValues(), startedFrom, claimOf).values
    ).length === 0
  );
}

export function useItemRun(args: ItemRunArgs): {
  /** A save of the item, or the form's own, is on its way. */
  busy: boolean;
  /**
   * A Save and next found nothing changed, and nothing has changed since: the
   * item stays, and says so until the translator changes something.
   */
  unchangedShown: boolean;
  /** A Save anyway was made over a document without the text's row. */
  omitted: boolean;
  saveAndNext: () => Promise<void>;
  saveAnywayAndNext: () => Promise<void>;
  keptAndMoveOn: () => void;
} {
  const [saving, setSaving] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const [omitted, setOmitted] = useState(false);

  // The save answered the guard's question, and the move it makes comes in
  // this same breath: said first, because the guard still reads the form as
  // the dirty one it last drew, and would hold the move to ask.
  const moveOn = () => {
    args.leaveGuard.current?.();
    args.onSaved();
  };

  const saveAndNext = async () => {
    setSaving(true);
    setUnchanged(false);
    try {
      // Asked before the save, of the values it is about to read: a form
      // with nothing changed answers true without sending anything, and an
      // item nothing was saved for is still work, so it stays.
      const nothingChanged = nothingToSave(args);
      // False is a save that did not happen: fields held to their rules, or
      // words typed while it was on its way. The item stays; the form has
      // said what is wrong.
      const settled = await args.editing.save();
      if (!settled) return;
      if (nothingChanged) {
        setUnchanged(true);
        return;
      }
      moveOn();
    } finally {
      setSaving(false);
    }
  };

  // Save anyway makes the refused save over the newer version, so a write
  // that took moves on as Save and next does. One that failed throws, and the
  // dialog says why; words typed since the refusal are still unsaved, and the
  // item stays for them. Made over the newer document, a container's save
  // keeps only the rows still there: where the text's own row is gone, its
  // words went nowhere, and the item stays to say so.
  const saveAnywayAndNext = async () => {
    await args.editing.saveAnyway();
    if (typedSince(args)) return;
    if (!args.stillThere()) {
      setOmitted(true);
      return;
    }
    moveOn();
  };

  // A translation kept as it stands is marked reviewed: the field is no
  // longer out of date, and the run moves on as a save makes it. The field
  // stays editable while the request is on its way, so it may no longer be
  // clean once it is answered: words typed since are unsaved, and the item
  // stays for them, as it does after Save anyway.
  const keptAndMoveOn = () => {
    if (typedSince(args)) return;
    moveOn();
  };

  return {
    busy: args.editing.isSaving || saving,
    unchangedShown: unchanged && !args.editing.isDirty,
    omitted,
    saveAndNext,
    saveAnywayAndNext,
    keptAndMoveOn,
  };
}
