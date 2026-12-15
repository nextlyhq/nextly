/**
 * Put a version's chosen fields into the editor, and say so with an Undo.
 *
 * One answer for "Restore…" in the history and "Restore this field" on a
 * changed field: only fields that may be restored go in, as unsaved edits,
 * each marked with the version it came from until it is saved, undone or
 * edited. The notice names how many fields and the version, by its name or
 * else its time, as the history list names it, and offers Undo. It is a toast
 * unless the caller draws it itself (the history panel, at its foot).
 *
 * @module components/features/versions/restore-into-editor
 */

import { toast } from "@admin/components/ui";

import { announce } from "./announce";
import type { EditorRestoreSurface } from "./document-history-context";
import { versionName } from "./history-story-text";
import type { RestoreRow } from "./restore-plan";
import { formFieldsOf } from "./snapshot-to-form-values";

/** A restore's notice: what it says, and its Undo. */
export interface RestoreNotice {
  /** The fields put in, by name. */
  names: string[];
  /** "2 fields restored from “Launch copy”. Not saved yet." */
  message: string;
  /** How many fields, and from which version, for the notice's bold lead. */
  lead: string;
  /** The rest of the message after the lead. */
  rest: string;
  /** Takes the restore back; said aloud here unless the caller says it. */
  undo: () => void;
}

/** The words a restore undone is said in. */
export function undoneMessage(count: number): string {
  const fields = count === 1 ? "1 field" : `${count} fields`;
  return `Restore undone: ${fields} put back as they were`;
}

export function restoreIntoEditor(args: {
  editor: EditorRestoreSurface;
  rows: readonly RestoreRow[];
  /** The fields chosen; a disabled one is never restored. */
  names: readonly string[];
  versionNo: number;
  /** When the version was saved, which names it when it has no name. */
  savedAt?: string | null;
  /** The version's own name, which names it when it has one. */
  label?: string | null;
  /**
   * Who shows the notice: a toast (the default), or the caller, which is
   * handed it back and announces it through its own live region.
   */
  notice?: "toast" | "caller";
}): RestoreNotice | undefined {
  const chosen = new Set(args.names);
  const values = Object.fromEntries(
    args.rows
      .filter(row => chosen.has(row.name) && !row.disabled)
      .map(row => [row.name, row.value])
  );
  const names = Object.keys(values);
  const count = names.length;
  if (count === 0) return undefined;
  // Each field's type, read from the fields the restore list was judged over,
  // so the restore asks "is it still the restored value?" as that list asked
  // "does it differ?".
  const types = new Map(
    formFieldsOf(args.editor.fields).map(field => [field.name, field.type])
  );
  // The version as the history list names it: its name, else its time.
  const source = versionName({
    versionNo: args.versionNo,
    label: args.label ?? null,
    createdAt: args.savedAt ?? null,
  });
  const applied = args.editor.restore.apply(
    values,
    args.versionNo,
    name => types.get(name),
    source
  );
  // On a translated document, the language the fields went into, as the
  // restore's list named it before.
  const into = args.editor.language ? ` into ${args.editor.language}` : "";
  const fields = count === 1 ? "1 field" : `${count} fields`;
  const lead = `${fields} restored`;
  const rest = `${into} from ${source}. Not saved yet.`;
  const message = `${lead}${rest}`;
  // A caller that draws the notice says its Undo through the same region.
  const undo = () => {
    applied.undo();
    if (args.notice !== "caller") announce(undoneMessage(count));
  };
  if (args.notice === "caller") {
    return { names, message, lead, rest, undo };
  }
  toast.success(message, { action: { label: "Undo", onClick: undo } });
  // Said aloud as well as shown: a toast alone may never reach a screen reader.
  announce(message);
  return { names, message, lead, rest, undo };
}
