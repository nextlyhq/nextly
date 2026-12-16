/**
 * The history panel's restore side: what a restore is offered for, the chosen
 * fields put into the editor as unsaved edits, and the notice of it at the
 * panel's foot.
 *
 * Beside the document the panel stays open after a restore, back on its list,
 * and says what came back at its foot; over the document, as a page, it steps
 * away so the restored fields are seen, and the notice is a toast.
 *
 * @module components/features/versions/panel-restore
 */

import { RotateCcw, X } from "lucide-react";
import type { JSX, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@admin/components/ui";
import { setSearchParams } from "@admin/lib/navigation";

import {
  useDocumentHistory,
  type EditorRestoreSurface,
} from "./document-history-context";
import type { EditorRestore } from "./editor-restore";
import { RESTORE_PARAM, restoreAsked } from "./history-address";
import { restoreIntoEditor, type RestoreNotice } from "./restore-into-editor";
import { restoresInEditor, type RestoreRow } from "./restore-plan";

/** What a restore undone from the panel's notice says. */
const RESTORE_UNDONE = "Restore undone. Your earlier values are back.";

/** What can take focus in a restored field, its control first. */
const FIELD_CONTROL =
  'input:not([type="hidden"]), textarea, select, [contenteditable="true"], button, [tabindex]:not([tabindex="-1"])';

/** A control that cannot take the person's edit, which focus passes over. */
const NOT_EDITABLE = ':disabled, [readonly], [aria-disabled="true"]';

/**
 * A restored field's control the person can edit: a copy of the field in a
 * read-only pane, or a control that is disabled, is passed over.
 */
function editableControlOf(name: string | undefined): HTMLElement | undefined {
  for (const field of document.querySelectorAll<HTMLElement>(
    "[data-restored-field]"
  )) {
    if (field.dataset.restoredField !== name) continue;
    const control = [
      ...field.querySelectorAll<HTMLElement>(FIELD_CONTROL),
    ].find(node => !node.matches(NOT_EDITABLE));
    if (control) return control;
  }
  return undefined;
}

/** A restore's notice at the panel's foot, and whether it was undone. */
interface PanelRestoreNotice extends RestoreNotice {
  /** Told apart from the one before, so each is said and focused once. */
  id: number;
  undone: boolean;
}

/**
 * The restore's notice at the panel's foot: how many fields came back and
 * from which version, not saved yet, with Undo. Its live region is always
 * there, so what it says is announced as it changes; a region rather than a
 * second status, so the panel's own loading status stays the one there is. After Undo it says so, and
 * focus goes to its dismiss, the Undo having gone.
 */
export function RestoreNoticeFoot({
  notice,
  onUndo,
  onDismiss,
  undoRef,
  dismissRef,
}: {
  notice: PanelRestoreNotice | null;
  onUndo: () => void;
  onDismiss: () => void;
  undoRef: RefObject<HTMLButtonElement | null>;
  dismissRef: RefObject<HTMLButtonElement | null>;
}): JSX.Element {
  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      data-restore-notice=""
      className={notice ? "p-3" : "sr-only"}
    >
      {notice ? (
        <div className="flex items-center gap-3 rounded-lg border border-border bg-popover p-3.5 text-sm text-popover-foreground shadow-lg">
          <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {notice.undone ? (
              RESTORE_UNDONE
            ) : (
              <>
                <b className="font-semibold">{notice.lead}</b>
                {notice.rest}
              </>
            )}
          </span>
          {notice.undone ? null : (
            <Button
              ref={undoRef}
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={onUndo}
            >
              Undo
            </Button>
          )}
          <Button
            ref={dismissRef}
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 shrink-0 p-0"
            aria-label="Dismiss"
            onClick={onDismiss}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The panel's restore notice: shown for a restore made beside the document,
 * gone once none of its fields holds what it put there unsaved (they were
 * saved, or the form was reset under them), or when it is dismissed. Focus
 * goes to the first restored field the document marks, trying each restored
 * field in turn — the title, which the document never marks, among them — or
 * else to the notice's Undo, after the restore dialog's own focus return;
 * after Undo, to the notice's dismiss, the Undo having gone.
 */
export function useRestoreNotice(restore: EditorRestore | undefined): {
  /** Shows a restore's notice; nothing for a restore that put nothing in. */
  show: (notice: RestoreNotice | undefined) => void;
  clear: () => void;
  foot: Parameters<typeof RestoreNoticeFoot>[0];
} {
  const [notice, setNotice] = useState<PanelRestoreNotice | null>(null);
  const ids = useRef(0);
  const undoRef = useRef<HTMLButtonElement>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const show = useCallback((next: RestoreNotice | undefined) => {
    if (!next) return;
    ids.current += 1;
    setNotice({ ...next, id: ids.current, undone: false });
  }, []);
  const clear = useCallback(() => setNotice(null), []);
  useEffect(() => {
    const markOf = restore?.markOf;
    if (!notice || notice.undone || !restore?.subscribe || !markOf) return;
    return restore.subscribe(() => {
      if (notice.names.every(name => markOf(name) === undefined)) {
        setNotice(current => (current?.id === notice.id ? null : current));
      }
    });
  }, [notice, restore]);
  const shownId = notice?.undone === false ? notice.id : null;
  const restoredNames = notice?.names;
  useEffect(() => {
    if (shownId === null) return;
    const timer = window.setTimeout(() => {
      // Each restored field in turn: the first named may be one the document
      // never marks (the title), so the first marked one takes focus, and
      // Undo takes it only when none of them is marked.
      let control: HTMLElement | undefined;
      for (const name of restoredNames ?? []) {
        control = editableControlOf(name);
        if (control) break;
      }
      (control ?? undoRef.current)?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [shownId, restoredNames]);
  const undo = useCallback(() => {
    if (!notice) return;
    notice.undo();
    setNotice({ ...notice, undone: true });
    window.setTimeout(() => dismissRef.current?.focus(), 0);
  }, [notice]);
  return {
    show,
    clear,
    foot: { notice, onUndo: undo, onDismiss: clear, undoRef, dismissRef },
  };
}

/** A version a restore comes from, as the history list names it. */
export interface RestoredVersionAbout {
  /** The version's own name, which names it when it has one. */
  label?: string | null;
  /** When the version was saved, which names it when it has no name. */
  createdAt?: string | null;
  /** The version's own language, which a shared-field ask is judged against. */
  locale?: string | null;
}

/** Another language's version handed over for one shared field. */
export interface HandedOver {
  versionNo: number;
  name: string;
}

/** The ask the address names for a restore list: every field, or one by name. */
type AddressAsk = NonNullable<ReturnType<typeof restoreAsked>>;

/** The version an ask can be answered for, or none: the panel is closed, nothing is chosen, or the chosen read is not in. */
function askableVersion(input: {
  open: boolean;
  selected: number | null;
  versionLoaded: boolean;
}): number | null {
  return input.open && input.selected !== null && input.versionLoaded
    ? input.selected
    : null;
}

/** The ask the address names for a restore list, or none. */
function askInAddress(): AddressAsk | null {
  return restoreAsked(
    new URLSearchParams(window.location.search).get(RESTORE_PARAM)
  );
}

/**
 * Whether a shared-field ask is answered here even though a whole restore is
 * not offered: the field changes every language, so it is restored here; its
 * translated fields stay listed and can't be chosen.
 */
function sharedHandOff(
  asked: AddressAsk,
  canRestore: boolean,
  editor: EditorRestoreSurface | undefined
): boolean {
  return (
    canRestore &&
    editor !== undefined &&
    asked.kind === "field" &&
    !editor.translatable?.has(asked.name)
  );
}

/** The field an ask names, when it names one. */
function askedField(asked: AddressAsk): string | undefined {
  return asked.kind === "field" ? asked.name : undefined;
}

/** The hand-off an ask stands up: the shared field it named, for the version it asks about, when no whole restore is on offer for it. */
function askedHandOver(
  asked: AddressAsk,
  offersRestore: boolean,
  versionNo: number
): HandedOver | undefined {
  return !offersRestore && asked.kind === "field"
    ? { versionNo, name: asked.name }
    : undefined;
}

/**
 * What a restore is offered for, and the field a hand-off asked for.
 *
 * A translation page hands over another language's version for one shared
 * field; the comparison page's "Restore…" asks through the address, which is
 * answered here and the ask taken out of it as it is answered, so going back
 * or reloading does not ask again.
 *
 * @param input.open - Whether the panel is open, which an ask is answered under.
 * @param input.selected - The version on screen, which an ask names.
 * @param input.versionLoaded - The chosen version's read has arrived, which an ask is answered with.
 * @param input.canRestore - Whether this caller may write the document.
 * @param input.about - The version on screen, whose language a shared-field ask is judged against.
 * @param input.handedOver - The hand-off still standing, if one is.
 * @param input.setHandedOver - Stands up and clears the hand-off.
 * @param input.onAskedField - Chooses the one field an ask named when the list opens.
 * @param input.onConfirming - Opens the restore confirmation.
 * @returns Whether a restore is offered for the version on screen, and the field a hand-off named.
 */
export function useRestoreOffer(input: {
  open: boolean;
  selected: number | null;
  versionLoaded: boolean;
  canRestore: boolean;
  about: RestoredVersionAbout | null;
  handedOver: HandedOver | undefined;
  setHandedOver: (handedOver: HandedOver | undefined) => void;
  onAskedField: (only: string | undefined) => void;
  onConfirming: (confirming: boolean) => void;
}): {
  /** Whether a restore is offered for the version on screen. */
  restoreOffered: boolean;
  /** The field a hand-off named, which the list opens with chosen alone. */
  handedOverName: string | undefined;
} {
  const {
    open,
    selected,
    versionLoaded,
    canRestore,
    about,
    handedOver,
    setHandedOver,
    onAskedField,
    onConfirming,
  } = input;
  const { editor } = useDocumentHistory();
  // Whether a restore is offered at all: the editor is what one is put into,
  // and only a version in the editor's own language is offered for it.
  const offersRestore =
    canRestore &&
    editor !== undefined &&
    restoresInEditor(about?.locale, editor.locale);
  const forVersion = askableVersion({ open, selected, versionLoaded });
  useEffect(() => {
    if (forVersion === null) return;
    const asked = askInAddress();
    if (!asked) return;
    setSearchParams({ [RESTORE_PARAM]: null }, { replace: true });
    const offered = offersRestore || sharedHandOff(asked, canRestore, editor);
    if (!offered) return;
    const handOver = askedHandOver(asked, offersRestore, forVersion);
    if (handOver) setHandedOver(handOver);
    onAskedField(askedField(asked));
    onConfirming(true);
  }, [
    forVersion,
    offersRestore,
    canRestore,
    editor,
    setHandedOver,
    onAskedField,
    onConfirming,
  ]);
  // Offered for the version a hand-off named, until another is on screen:
  // leaving it forgets the hand-off, so coming back to it does not offer it.
  useEffect(() => {
    if (handedOver !== undefined && handedOver.versionNo !== selected) {
      setHandedOver(undefined);
    }
  }, [handedOver, selected, setHandedOver]);
  const handedOverName =
    handedOver !== undefined && handedOver.versionNo === selected
      ? handedOver.name
      : undefined;
  return {
    restoreOffered:
      offersRestore || (canRestore && handedOverName !== undefined),
    handedOverName,
  };
}

/**
 * Put the chosen fields into the editor as unsaved edits. Nothing is
 * stored: the person's own save or publish is the only write, and the toast
 * offers to take the restore back.
 *
 * Beside the document the panel stays open, back on its list, and says what
 * came back at its foot; over the document, as a page, it steps away so the
 * restored fields are seen, and the notice is a toast.
 */
export function usePanelRestoreChosen(input: {
  /** The fields a restore would put back, judged against the form as it stands. */
  rows: readonly RestoreRow[];
  /** The version being restored from, which the notice names. */
  about: RestoredVersionAbout | null;
  /** The version chosen, which the restore puts back. */
  selected: number | null;
  /** Clears the panel's own selection, for the restore that stays beside. */
  setSelected: (version: number | null) => void;
  /** Whether the window holds the panel beside the document. */
  beside: boolean;
  /** Shows the notice at the panel's foot, when the restore is made beside it. */
  showNotice: (notice: RestoreNotice | undefined) => void;
  /** Steps the panel away, for the restore that closes it. */
  onOpenChange: (open: boolean) => void;
  /** Closes the restore confirmation, once the restore is chosen. */
  setConfirming: (confirming: boolean) => void;
}): (names: string[]) => void {
  const {
    rows,
    about,
    selected,
    setSelected,
    beside,
    showNotice,
    onOpenChange,
    setConfirming,
  } = input;
  const { editor } = useDocumentHistory();
  return useCallback(
    (names: string[]) => {
      if (!editor || selected === null) return;
      setConfirming(false);
      if (beside) setSelected(null);
      else onOpenChange(false);
      const restored = restoreIntoEditor({
        editor,
        rows,
        names,
        versionNo: selected,
        savedAt: about?.createdAt,
        label: about?.label,
        notice: beside ? "caller" : "toast",
      });
      if (beside) showNotice(restored);
    },
    [
      editor,
      selected,
      rows,
      about,
      beside,
      showNotice,
      setSelected,
      onOpenChange,
      setConfirming,
    ]
  );
}
