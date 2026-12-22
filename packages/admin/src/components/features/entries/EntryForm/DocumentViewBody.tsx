"use client";

/**
 * A plugin's document view, drawn as the body of the document's own editor.
 *
 * The entry and Single editors render this in place of their form body when
 * the route names a document view, and nothing else about them changes: the
 * unsaved-work guard, the lock claim, the recovery offer, the save shortcut and
 * the entry contexts are the editor's own and stay mounted around it. The view
 * draws what the author works on; the admin keeps every fact about the
 * document.
 *
 * ## No `<form>` above the view
 *
 * The editor's form body sits inside `EntryFormProvider`'s
 * `<form onSubmit={save}>`. React dispatches a synthetic `submit` along the
 * React tree, portals included, so any `<form>` a plugin renders below that
 * element — a search box, a settings dialog — would save the document when it
 * submits. This body is therefore a SIBLING of that element rather than inside
 * it, and gives the view the document form through react-hook-form's own
 * `FormProvider`, which renders no element at all.
 *
 * @module components/features/entries/EntryForm/DocumentViewBody
 */

import type { FieldConfig } from "nextly/config";
import type { JSX, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormProvider, useWatch, type UseFormReturn } from "react-hook-form";

import type { ViewedVersion } from "@admin/components/features/versions/document-history-context";
import {
  DocumentViewHistoryProvider,
  type DocumentViewHistoryProviderProps,
} from "@admin/components/features/versions/document-view-history";
import { useSuppressAdminChrome } from "@admin/components/layout/ChromeSuppression";
import { PluginSlot } from "@admin/components/shared/plugin-slot";
import type { PlaceTabEntry } from "@admin/components/shared/target-slot";
import { useRoutedPathname } from "@admin/context/RoutedPathnameContext";
import type { UseAutosaveRecoveryResult } from "@admin/hooks/useAutosaveRecovery";
import { useSearchParams } from "@admin/hooks/useSearchParams";
import { scrollToField } from "@admin/lib/errors/error-mapping";
import { setSearchParam, setSearchParams } from "@admin/lib/navigation";
import type { DocumentViewProps } from "@admin/lib/plugins/component-registry";
import {
  DOCUMENT_DETAILS_VIEW,
  DOCUMENT_VIEW_PARAM,
  resolveViewField,
  rowContainerRoots,
  viewFieldCandidates,
  viewFieldPathIn,
  type ViewFieldResolution,
  type ViewFieldValues,
} from "@admin/lib/plugins/document-view-registry";

import { CopyFromLanguageScope } from "../CopyFromLanguageScope";

import {
  liveRecoveryOffer,
  LiveDocumentRecoveryOffer,
} from "./AutosaveRecoveryBanner";
import { DOCUMENT_TAB_PARAM } from "./document-tab-address";
import { useConditionValues } from "./document-view-field-gate";
import {
  viewFieldRefusal,
  type ViewFieldRefusal,
} from "./document-view-field-refusal";
import {
  DocumentViewUnsavedContext,
  type DocumentViewUnsaved,
} from "./document-view-unsaved";
import {
  SaveActionFormProvider,
  useOfferPendingRecovery,
} from "./DocumentActionsContext";
import { DocumentLockBanner } from "./DocumentLockBanner";
import { DocumentPlaceExtraTabs } from "./DocumentPlaceTabs";
import {
  DocumentRestoreProvider,
  type DocumentRestoreHandler,
  type DocumentRestoreRegistry,
} from "./DocumentRestoreContext";
import { DocumentViewFieldChooser } from "./DocumentViewFieldChooser";
import { DocumentViewFieldRefused } from "./DocumentViewFieldRefused";
import { useEntryFieldsLayout } from "./EntryFormContext";
import { FieldRevealScope, type FieldReveal } from "./field-reveal";
import { FormErrorSummary } from "./FormErrorSummary";
import { MissingDocumentViewComponent } from "./MissingDocumentViewComponent";
import { useOpenViewCopy } from "./open-view-copy";
import {
  RecoveryOfferProvider,
  useRecoveryOfferHost,
  type HostedRecoveryOffer,
} from "./RecoveryOfferContext";
import type { KeepOutcome, PendingRecovery } from "./useDocumentActionBindings";
import type { DocumentLockSurface } from "./useDocumentLockSurface";
import type { VersionConflictState } from "./useVersionConflict";
import { useDocumentViewRestore } from "./view-version-restore";

export {
  useDocumentViewUnsaved,
  type DocumentViewUnsaved,
} from "./document-view-unsaved";

/** How the form's body, shown by a view, treats the field the view edits. */
export interface ViewFieldInDetails {
  /** The view's own field, where it is a top-level one. */
  readonly omitted: string | undefined;
  /**
   * Whether the body draws that field all the same: the view says so where
   * the field's editor has something to show there (a line, with the way back
   * to the view). A past version's fields leave it out either way.
   */
  readonly drawn: boolean;
}

/** The view the route names, as the page hands it to the editor. */
export interface DocumentViewMount {
  /** Component path of the view, resolved through the component registry. */
  component: string;
  /** Navigate to the document's own edit address. */
  onExit: () => void;
  /** For a view offered on a field type: that type, whose field it edits. */
  fieldType?: string;
  /**
   * The document's own form body (its tabs, plugins' among them, its fields,
   * and the document panel beside them), for the view to show in place of its
   * own surface: what the editor draws on its edit screen, built for the
   * field the view edits. Absent, the view has no second view to show.
   */
  details?: (field: ViewFieldInDetails) => ReactNode;
  /**
   * The document's history, for the view to place in its own layout
   * (`useDocumentViewHistory`); absent, the view offers none.
   */
  history?: DocumentViewHistoryInput;
}

/** Which document the view is of, in the props the view receives. */
export type DocumentViewTarget = Pick<
  DocumentViewProps,
  "collectionSlug" | "singleSlug" | "entryId"
>;

export interface DocumentViewBodyProps {
  view: DocumentViewMount;
  target: DocumentViewTarget;
  /** The editor's own form: what the view writes is what the editor saves. */
  form: UseFormReturn<Record<string, unknown>>;
  /**
   * The editor's own claim on the document, and whether the current version
   * is replacing the copy on screen: the view is away while it does.
   */
  lock: DocumentLockSurface & { readonly loadingCurrent: boolean };
  /** The version the editor's saves name, which is the view's copy's. */
  version: Pick<
    VersionConflictState,
    "viewOpened" | "awaitingRead" | "documents"
  >;
  /** The editor's own recovery state. */
  recovery: UseAutosaveRecoveryResult;
  /** The past version on screen, which withholds the recovery offer. */
  viewingVersion: ViewedVersion | null;
  /** The document's top-level fields, from which a field-type view's is chosen. */
  fields?: readonly FieldConfig[];
  /**
   * Whether a refused publish's recovery is taking the live values: the view
   * is read-only through the lock meanwhile, and marked busy for assistive
   * technology. The recovery's own toast says so to everyone.
   */
  recovering?: boolean;
  /**
   * A strip about the whole document, such as its scheduled release, drawn
   * first among the view's banners: inside the frame that shares the screen
   * between them and the view, so the view keeps the rest of the height.
   */
  banner?: ReactNode;
}

/** What the editor tells the view's history; the rest is the view body's own. */
export type DocumentViewHistoryInput = Omit<
  DocumentViewHistoryProviderProps,
  "unsaved" | "restoreAsDraft" | "writesHeld" | "children"
> & {
  /** Read the document back as the author's own change, after a restore. */
  takeOwnChange: (made?: string) => Promise<void>;
  /** The document's version (`_rev`) as the editor last read it. */
  readVersion: string | undefined;
};

/**
 * A document view's second view: the document's own form body, shown in
 * place of the view's own surface while the address says so
 * (`?view=details`), so Back, a reload and a shared link open the same one.
 */
export interface DocumentDetails {
  /** Whether the form's body shows rather than the view's own surface. */
  readonly shown: boolean;
  /**
   * Show the form's body, or the view's own surface again, as a new entry in
   * the browser's history. It moves within the document: nothing is saved,
   * and the unsaved-work question is not asked. `tab` opens the body at one
   * of its tabs (a tab's id, or null for the form's own fields).
   */
  readonly show: (shown: boolean, at?: { tab?: string | null }) => void;
}

/** The second view's state, for every part of the view that offers it. */
const DocumentDetailsContext = createContext<DocumentDetails | null>(null);

/**
 * The form's body, drawn where the view places it: with the view's own field
 * among the others, or without it.
 */
const DocumentDetailsBodyContext = createContext<
  ((drawsField: boolean) => ReactNode) | null
>(null);

/** The attribute on the element the form's body is drawn in. */
const DETAILS_BODY_ATTRIBUTE = "data-document-details";

/**
 * Where a view says it offers the second view, answering the withdrawal: a
 * refused field's "Show me" opens the form's body only while one does.
 */
const DocumentDetailsOfferContext = createContext<(() => () => void) | null>(
  null
);

/**
 * The view's second view, the document's own form body, or null where the
 * editor gives the view none (an editor that draws the view without its
 * form, or outside a document view).
 *
 * `offer: true` says the caller offers it to the author (it draws the way to
 * it, such as a switch), for as long as it is mounted with it: a refused
 * field's "Show me" then opens the body at the field. A view that never
 * offers it keeps "Show me" its own.
 */
export function useDocumentDetails(options?: {
  offer?: boolean;
}): DocumentDetails | null {
  const register = useContext(DocumentDetailsOfferContext);
  const offering = options?.offer === true;
  useEffect(
    () => (offering && register !== null ? register() : undefined),
    [offering, register]
  );
  return useContext(DocumentDetailsContext);
}

/**
 * The document's own form body, for a view to draw where its own surface
 * is. Keep it drawn while the surface shows (hidden, never unmounted), so
 * the form keeps its place, its open tab and whatever its fields hold.
 * `tabs` are the view's own place's tabs (`usePlaceTabs`), drawn after the
 * form's in the same row; one the form's place already has is drawn once.
 * The view's own field is left out, as the view draws it; `drawsField` draws
 * it in its place among the others, for a field whose editor knows it is
 * inside its own view (`useDocumentViewUnsaved`) and shows no second editor
 * there. Draws nothing outside a view given a body.
 */
export function DocumentDetailsBody({
  tabs,
  unsaved,
  drawsField = false,
}: {
  tabs?: readonly PlaceTabEntry[];
  /** Draws the view's own field too, in its place among the others. */
  drawsField?: boolean;
  /**
   * The view's own field as the view holds it, not yet in the form: read by
   * the body's tabs in place of the form's value (`useDocumentViewUnsaved`),
   * never written to the form.
   */
  unsaved?: DocumentViewUnsaved;
}): ReactNode {
  const body = useContext(DocumentDetailsBodyContext);
  return (
    <DocumentPlaceExtraTabs.Provider value={tabs}>
      <DocumentViewUnsavedContext.Provider value={unsaved ?? null}>
        {/* Where "Show me" looks for the field it focuses. */}
        <div {...{ [DETAILS_BODY_ATTRIBUTE]: "" }}>{body?.(drawsField)}</div>
      </DocumentViewUnsavedContext.Provider>
    </DocumentPlaceExtraTabs.Provider>
  );
}

/**
 * Whether the address shows the form's body, and the way to change that:
 * pushed, so Back returns to the other view. A view given no body reads the
 * key as absent, so a stale address never hides its surface.
 */
function useDetailsAddress(available: boolean): DocumentDetails | null {
  const params = useSearchParams();
  const shown =
    available && params[DOCUMENT_VIEW_PARAM] === DOCUMENT_DETAILS_VIEW;
  const show = useCallback((next: boolean, at?: { tab?: string | null }) => {
    setSearchParams({
      [DOCUMENT_VIEW_PARAM]: next ? DOCUMENT_DETAILS_VIEW : null,
      ...(at?.tab === undefined ? {} : { [DOCUMENT_TAB_PARAM]: at.tab }),
    });
  }, []);
  return useMemo(
    () => (available ? { shown, show } : null),
    [available, shown, show]
  );
}

/**
 * The view's own field, as the form's body can leave it out: a top-level field
 * only, since one inside a group or a row is drawn among others the body
 * keeps. `undefined` where the view edits no field or one below the top.
 */
function omittedField(
  editing: ViewFieldResolution<FieldConfig>
): string | undefined {
  if (editing.kind !== "field" || editing.formPath !== undefined) {
    return undefined;
  }
  return editing.name.includes(".") ? undefined : editing.name;
}

/**
 * The view's second view, where the editor gives one: its state, the form's
 * body, built with the view's own field or without it, and "Show me" for the
 * other fields, which the body draws.
 */
function useSecondView(
  details: DocumentViewMount["details"],
  editing: ViewFieldResolution<FieldConfig>
): {
  state: DocumentDetails | null;
  body: (drawsField: boolean) => ReactNode;
  reveal: FieldReveal | undefined;
  offer: () => () => void;
} {
  const state = useDetailsAddress(details !== undefined);
  const omitted = omittedField(editing);
  // How many parts of the view offer the body now: "Show me" opens it only
  // while one does.
  const [offers, setOffers] = useState(0);
  const offer = useCallback(() => {
    setOffers(count => count + 1);
    return () => setOffers(count => count - 1);
  }, []);
  const reveal = useDetailsReveal(offers > 0 ? state : null, omitted);
  const body = (drawn: boolean) => details?.({ omitted, drawn });
  return { state, body, reveal, offer };
}

/**
 * The second view's state and the form's body, for the view below: the body
 * inside its own Save form, so Enter in a field saves as it does on the edit
 * screen. The view's own forms are not inside that element, so none of them
 * saves the document.
 */
function DetailsProviders({
  state,
  body,
  offer,
  form,
  recovering,
  children,
}: {
  state: DocumentDetails | null;
  body: (drawsField: boolean) => ReactNode;
  offer: () => () => void;
  form: UseFormReturn<Record<string, unknown>>;
  recovering: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <DocumentDetailsOfferContext.Provider value={offer}>
      <DocumentDetailsContext.Provider value={state}>
        <DocumentDetailsBodyContext.Provider
          value={
            state === null
              ? null
              : drawsField => (
                  <SaveActionFormProvider form={form} recovering={recovering}>
                    <CopyFromLanguageScope>
                      {body(drawsField)}
                    </CopyFromLanguageScope>
                  </SaveActionFormProvider>
                )
          }
        >
          {children}
        </DocumentDetailsBodyContext.Provider>
      </DocumentDetailsContext.Provider>
    </DocumentDetailsOfferContext.Provider>
  );
}

/** How many frames "Show me" waits for the body to draw its field. */
const DETAILS_FOCUS_TRIES = 30;

/** What can take the focus inside a field's wrapper. */
const FOCUSABLE =
  "input:not([type=hidden]), textarea, select, button, [tabindex]:not([tabindex='-1']), [contenteditable='true']";

/**
 * Bring the field at `path` into view in the form's body and focus it: its
 * control where it marks one, else the first thing in it that takes the
 * focus, else the input of that name. Looked for in the body alone, so a
 * field of the same name elsewhere on the page is never the one focused.
 * Answers whether the focus landed on it.
 */
function focusDetailsField(path: string): boolean {
  const root = document.querySelector<HTMLElement>(
    `[${DETAILS_BODY_ATTRIBUTE}]`
  );
  if (root === null) return false;
  const escaped = path.replace(/["\\]/g, "\\$&");
  const wrapper = root.querySelector<HTMLElement>(`[data-field="${escaped}"]`);
  const target =
    wrapper?.querySelector<HTMLElement>("[data-field-control]") ??
    wrapper?.querySelector<HTMLElement>(FOCUSABLE) ??
    root.querySelector<HTMLElement>(`[name="${escaped}"]`);
  if (target === null || target === undefined) {
    // A field the body draws in a closed group: the usual way to it.
    scrollToField(path);
    return false;
  }
  target.scrollIntoView({ block: "center" });
  target.focus();
  return document.activeElement === target;
}

/**
 * "Show me" for a field the form's body draws: the body is shown, at the tab
 * holding the field, and the field is brought into view and focused once it
 * is drawn there. The view's own field, which is edited in the view whether
 * or not the body draws it, and a field the form does not draw, are not
 * answered here.
 */
function useDetailsReveal(
  details: DocumentDetails | null,
  omitted: string | undefined
): FieldReveal | undefined {
  const layout = useEntryFieldsLayout();
  const [pending, setPending] = useState<string | null>(null);
  const shown = details?.shown === true;
  useEffect(() => {
    if (!shown || pending === null) return;
    // Tried on each frame until the body has drawn the field, for a short
    // while: the body is drawn the first time it is shown.
    let frame = 0;
    let tries = 0;
    const attempt = (): void => {
      tries += 1;
      if (focusDetailsField(pending) || tries >= DETAILS_FOCUS_TRIES) {
        setPending(null);
        return;
      }
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [shown, pending]);
  if (details === null) return undefined;
  return path => {
    const first = path.split(".")[0] ?? path;
    if (omitted !== undefined && first === omitted) return null;
    const where = layout?.tabOf(path) ?? null;
    if (where === null) return null;
    return () => {
      setPending(path);
      details.show(true, { tab: where.kind === "tab" ? where.id : null });
    };
  };
}

/**
 * Keep the address naming the field being edited.
 *
 * Where the document has one field the view could edit, a missing or stale
 * `?field=` still opens it — the author's intent is unambiguous — and the
 * address is corrected IN PLACE, so a reload or a shared link then reaches
 * exactly what is on screen, and Back does not return to the stale address.
 *
 * Only the view's own address is corrected: the one the admin's router drew
 * this view for, which moves with the router when one view of the document
 * gives way to another. Under Cache Components a visited page stays mounted
 * but hidden, and Back shows it again with its effects before its router has
 * read the address Back went to; the bar then holds that page's address, and
 * writing the view's field onto it put the reader back on an address that
 * names the view's field (`?field=`) but not the view.
 */
function useFieldInAddress(
  editing: ReturnType<typeof resolveViewField>,
  requested: string | string[] | undefined
): void {
  const named = editing.kind === "field" ? editing.name : undefined;
  const routed = useRoutedPathname();
  useEffect(() => {
    if (routed !== undefined && window.location.pathname !== routed) return;
    if (named !== undefined && named !== requested) {
      setSearchParam("field", named, { replace: true });
    }
  }, [named, requested, routed]);
}

/**
 * The recovery offer as the view body presents it, with a restore that also
 * draws the view afresh.
 *
 * A restore replaces the document's values from outside the view, and a view
 * may keep a working copy of what it edits, read once when it mounts — the Page
 * Builder keeps its own document state. Nothing tells such a view the form
 * changed under it, so it would go on showing, and then saving, the work the
 * author just chose to replace. Counting restores and keying the view by the
 * count gives it a new mount that reads the restored values.
 *
 * In three steps rather than one: the view goes, then the values are replaced,
 * then a fresh view comes. A view may hand its unsaved work to the form as it
 * unmounts — the Page Builder does, so a takeover keeps it — and replacing the
 * values first would let that hand-over write the old copy over the restored
 * one. Gone first, its hand-over lands before the restore and is replaced by
 * it.
 */
function useRestoreRemount(
  recovery: UseAutosaveRecoveryResult,
  restoreInView: () => boolean
): {
  recovery: UseAutosaveRecoveryResult;
  /** The checked restore as Save keeps an offer with it; see `PendingRecovery`. */
  keep: PendingRecovery["restoreChecked"];
  generation: number;
  /** True for the one commit between the view leaving and the restore. */
  withdrawn: boolean;
} {
  const [generation, setGeneration] = useState(0);
  const [withdrawn, setWithdrawn] = useState(false);
  const { take, restoreChecked } = recovery;
  // Told once a fresh view is drawn over the restored values, so a checked
  // restore answers only when the restore has reached the view.
  const redrawn = useRef<(() => void) | null>(null);
  // Whether this body is still drawn: the editor can leave the view while a
  // restore is being checked, and nothing here is drawn afresh after that.
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
      redrawn.current?.();
      redrawn.current = null;
    };
  }, []);
  useEffect(() => {
    if (!withdrawn) return;
    take();
    setGeneration(count => count + 1);
    setWithdrawn(false);
    redrawn.current?.();
    redrawn.current = null;
  }, [withdrawn, take]);
  // Once the offer is confirmed (see `restore`), the view's own restore
  // first, as an edit it can undo; drawn afresh only when it has none or
  // declines, and then `redrawn` (if given) is told once it is. Nothing
  // changes before then. Both restores below take these steps.
  const applyHere = useCallback(
    (redrawnThen?: () => void) => {
      if (restoreInView()) {
        redrawnThen?.();
        return;
      }
      redrawn.current = redrawnThen ?? null;
      setWithdrawn(true);
    },
    [restoreInView]
  );
  // The checked restore answers once the restore has reached the view. It
  // writes nothing where `stillWanted` says no (answering `edited`), and
  // answers `unchecked` where the view went away before it could land.
  const keep = useCallback(
    async (stillWanted: () => boolean): Promise<KeepOutcome> => {
      let reached: Promise<void> = Promise.resolve();
      // Where the restore went, set by the steps below once it is confirmed.
      const landing: { at: "here" | "edited" | "gone" } = { at: "here" };
      const outcome = await restoreChecked(() => {
        if (!stillWanted()) {
          landing.at = "edited";
          return;
        }
        if (!drawn.current) {
          landing.at = "gone";
          return;
        }
        reached = new Promise(resolve => applyHere(resolve));
      });
      await reached;
      if (outcome !== "restored") return outcome;
      if (landing.at === "edited") return "edited";
      // Gone before the restore could reach it, or while it was drawn afresh.
      return landing.at === "gone" || !drawn.current ? "unchecked" : "restored";
    },
    [restoreChecked, applyHere]
  );
  const offered = useMemo(
    () => ({
      ...recovery,
      restore: () => recovery.restore(() => applyHere()),
    }),
    [recovery, applyHere]
  );
  return { recovery: offered, keep, generation, withdrawn };
}

/**
 * How Restore reaches the view: through the handler the view registers, as an
 * edit it can undo, and otherwise by drawing it afresh over the restored
 * values. Returns the offer with that restore, and where the view registers.
 */
function useViewRestore(
  recovery: UseAutosaveRecoveryResult,
  form: UseFormReturn<Record<string, unknown>>,
  fieldPath: FieldPathIn | undefined
): ReturnType<typeof useRestoreRemount> & {
  restoreRegistry: DocumentRestoreRegistry;
} {
  const restoreRegistry = useRef<DocumentRestoreHandler | null>(null);
  const remount = useRestoreRemount(
    recovery,
    useRestoreInView(recovery, form, fieldPath, restoreRegistry)
  );
  return { ...remount, restoreRegistry };
}

/**
 * Where the view's field sits in a copy of the document's values — the form's
 * own as they are at that moment when none is given: its form path, except in
 * a repeater's row, which is found by its id in each copy, so a recovery point
 * holding the rows in another order still gives this row's value. `undefined`
 * where the row is not in that copy.
 */
type FieldPathIn = (values?: Record<string, unknown>) => string | undefined;

/**
 * Restore through the view's own handler: the view applies its field's
 * recovered value as an edit it can undo, and every OTHER field is reset to
 * the recovery point here. False when the view has no handler, there is no
 * field or no offer, the field's row is missing from the recovery point or
 * the form, or the view declines; nothing has changed then.
 */
function useRestoreInView(
  recovery: UseAutosaveRecoveryResult,
  form: UseFormReturn<Record<string, unknown>>,
  fieldPath: FieldPathIn | undefined,
  registry: DocumentRestoreRegistry
): () => boolean {
  const { offer, take } = recovery;
  return useCallback(() => {
    const handler = registry.current;
    if (handler === null || offer === null || fieldPath === undefined) {
      return false;
    }
    const snapshot = offer.snapshot as Record<string, unknown>;
    const inSnapshot = fieldPath(snapshot);
    const inForm = fieldPath();
    if (inSnapshot === undefined || inForm === undefined) return false;
    const held = form.getValues(inForm);
    if (!handler(valueAtPath(snapshot, inSnapshot))) return false;
    // The recovery's own take, so a view and the form accept an offer the
    // same way; then the view's field takes back what the view holds, since
    // the view writes the restored value through its own edit. Its place is
    // read again after the take, which replaced the values: a row stands
    // where the recovery point holds it now.
    take();
    const after = fieldPath();
    if (after !== undefined) {
      form.setValue(after, held, { shouldDirty: true });
    }
    return true;
  }, [registry, offer, fieldPath, form, take]);
}

/** The value at a dotted form path (`hero.body`, `sections.0.body`), if any. */
function valueAtPath(record: Record<string, unknown>, path: string): unknown {
  let at: unknown = record;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** The offer as Save can keep it, while it is `offered`; else null. */
function useKeepableOffer(
  keep: PendingRecovery["restoreChecked"],
  offered: boolean
): PendingRecovery | null {
  return useMemo(
    () => (offered ? { restoreChecked: keep } : null),
    [offered, keep]
  );
}

/**
 * The offer the save chip may make, as the banner would make it: and Save with
 * it, which keeps the changes the chip offers. None for changes that would
 * empty fields, so the banner above the view makes that offer, with how many,
 * and only Restore takes them in.
 */
function useChipRecoveryOffer(
  recovery: UseAutosaveRecoveryResult,
  viewingVersion: ViewedVersion | null
): HostedRecoveryOffer | null {
  const offer = liveRecoveryOffer(recovery, viewingVersion);
  const { restore, dismiss, discard } = recovery;
  return useMemo(
    () =>
      offer === null || offer.emptiedFields !== undefined
        ? null
        : {
            savedAt: offer.savedAt,
            olderVersion: offer.olderVersion,
            restore,
            dismiss,
            discard,
          },
    [offer, restore, dismiss, discard]
  );
}

/**
 * Which field the view edits, from the address, and whether it may.
 *
 * Read here rather than by the view, so the rule the admin applies to the
 * address is the one answer. With it, the view's second view, built for the
 * field the view edits. The gates are the field's own and those of the
 * groups around it, as the form applies them: an address reaches a field the
 * form would not let the author edit, and the view is refused rather than
 * trusted to refuse.
 */
function useViewField(
  fieldType: string | undefined,
  fields: readonly FieldConfig[] | undefined,
  form: UseFormReturn<Record<string, unknown>>,
  details: DocumentViewMount["details"]
) {
  const requested = useSearchParams().field;
  const values = useRowValues(fieldType, fields, form);
  // Every field the view could edit has its condition watched, not only the
  // one open: which fields the question offers depends on them all.
  const valueAt = useConditionValues(
    fieldType === undefined
      ? []
      : viewFieldCandidates(fieldType, fields, values),
    form.control
  );
  const editing = resolveViewField(
    fieldType,
    fields,
    typeof requested === "string" ? requested : undefined,
    candidate => viewFieldRefusal(candidate, valueAt) === null,
    values
  );
  useFieldInAddress(editing, requested);
  const refusal =
    editing.kind === "field" ? viewFieldRefusal(editing, valueAt) : null;
  // For a field in a row, where it sits in any copy of the values, found by
  // its row's id each time it is asked; the one resolution its address was
  // read by.
  const address = editing.kind === "field" ? editing.name : undefined;
  const inRow = editing.kind === "field" && editing.formPath !== undefined;
  const pathIn = useMemo<FieldPathIn | undefined>(() => {
    if (address === undefined || fieldType === undefined) return undefined;
    if (!inRow) return () => address;
    return snapshot =>
      viewFieldPathIn(fieldType, fields, address, snapshot ?? form.getValues());
  }, [address, inRow, fieldType, fields, form]);
  const second = useSecondView(details, editing);
  return { editing, refusal, pathIn, second };
}

/**
 * The values a row's address is read in: the top-level fields holding a row
 * of the view's field type, watched so a row is found again wherever it
 * moves, and the values as last loaded or stored, where a row's id is saved.
 * The rest of the document is not watched: nothing else moves a row.
 */
function useRowValues(
  fieldType: string | undefined,
  fields: readonly FieldConfig[] | undefined,
  form: UseFormReturn<Record<string, unknown>>
): ViewFieldValues {
  const roots = useMemo(
    () => rowContainerRoots(fieldType, fields),
    [fieldType, fields]
  );
  const watched: unknown[] = useWatch({
    control: form.control,
    name: roots,
    disabled: roots.length === 0,
  });
  const saved = form.formState.defaultValues;
  return useMemo(
    () => ({
      current: Object.fromEntries(
        roots.map((root, index) => [root, watched?.[index]])
      ),
      saved,
    }),
    [roots, watched, saved]
  );
}

/**
 * What fills the view's area: the question of which field, the reason a field
 * may not be edited, or the view itself — absent for the one commit a restore
 * withdraws it, and keyed by the restore count so it reads restored values, and
 * by the loads of a gained document's latest version so it reads those.
 */
function ViewArea({
  editing,
  refusal,
  withdrawn,
  generation,
  reloads,
  documents,
  component,
  viewProps,
  copy,
}: {
  editing: ViewFieldResolution<FieldConfig>;
  refusal: ViewFieldRefusal | null;
  withdrawn: boolean;
  /** The recovery restores and the version restores, each drawing it afresh. */
  generation: string;
  reloads: number;
  /** The documents and languages the form moved to, each drawing it afresh. */
  documents: number;
  component: string;
  viewProps: DocumentViewProps;
  copy: OpenViewCopyArgs;
}): React.JSX.Element | null {
  if (editing.kind === "choose") {
    return <DocumentViewFieldChooser candidates={editing.candidates} />;
  }
  // An address through a repeater's row that opens no row: said, with the
  // way back, rather than opening whichever row now stands where it stood.
  if (editing.kind === "refused") {
    return (
      <DocumentViewFieldRefused
        reason={editing.reason}
        onExit={viewProps.exit}
      />
    );
  }
  if (refusal !== null) {
    return (
      <DocumentViewFieldRefused reason={refusal} onExit={viewProps.exit} />
    );
  }
  if (withdrawn) return null;
  return (
    <OpenView
      key={`${generation}:${reloads}:${documents}`}
      copy={copy}
      component={component}
      viewProps={viewProps}
    />
  );
}

/** What ties the version a save names to the view: see `useOpenViewCopy`. */
type OpenViewCopyArgs = Parameters<typeof useOpenViewCopy>;

/**
 * The view itself, mounted afresh for each copy it is to read, which the
 * version a save names follows from then on.
 */
function OpenView({
  copy,
  component,
  viewProps,
}: {
  copy: OpenViewCopyArgs;
  component: string;
  viewProps: DocumentViewProps;
}): React.JSX.Element {
  useOpenViewCopy(...copy);
  return (
    <PluginSlot
      path={component}
      props={viewProps}
      fallback={<MissingDocumentViewComponent path={component} />}
    />
  );
}

/**
 * Drops what a view handed over as the form moved to another document or
 * language: as it closes it gives back its unsaved copy of the document left,
 * which by then would land in the one moved to. Whether to leave that work was
 * asked before the move.
 */
function useCopyLeftBehind(
  form: UseFormReturn<Record<string, unknown>>,
  documents: number
): void {
  const shown = useRef(documents);
  // After the view left has closed and before the next can be typed in.
  useLayoutEffect(() => {
    if (shown.current === documents) return;
    shown.current = documents;
    form.reset();
  }, [form, documents]);
}

/**
 * Whether the view is away for a load of the current version, and for the one
 * commit after it: the form takes the version read in an effect of the commit
 * that brings it, and a view drawn in that commit would read the copy from
 * before.
 */
function useAwayForLoad(
  lock: DocumentViewBodyProps["lock"],
  version: DocumentViewBodyProps["version"]
): boolean {
  const loading = lock.loadingCurrent || version.awaitingRead;
  const [away, setAway] = useState(loading);
  useEffect(() => {
    setAway(loading);
  }, [loading]);
  return loading || away;
}

/**
 * What a view is told about the field it edits: its declaration, where it sits
 * in the form now, its address, where it sits in words, and for a field in a
 * repeater's row, how to find that row again in any copy of the values.
 */
function fieldViewProps(
  editing: ViewFieldResolution<FieldConfig>,
  pathIn: FieldPathIn | undefined
): Partial<DocumentViewProps> {
  // Nothing where the view edits no one field, or the question is open.
  if (editing.kind !== "field") return {};
  return {
    field: editing.declaration,
    fieldPath: editing.formPath ?? editing.name,
    fieldAddress: editing.name,
    ...(editing.location === undefined
      ? {}
      : { fieldLocation: editing.location }),
    ...(editing.formPath === undefined || pathIn === undefined
      ? {}
      : { fieldPathIn: pathIn }),
  };
}

/**
 * Why the view is read-only for as long as it is open, where it is: a
 * reader's view draws the document for reading rather than waiting for edits
 * to come back, as it waits out a colleague's claim.
 */
function lastingReadOnly(
  lock: Pick<DocumentLockSurface, "readOnlyBecause">
): Pick<DocumentViewProps, "readOnlyBecause"> {
  return lock.readOnlyBecause === undefined
    ? {}
    : { readOnlyBecause: lock.readOnlyBecause };
}

/**
 * The document's history around the view, where the editor gives it one: the
 * restore it offers is the view body's own, which draws the view afresh, so
 * the view is away while either kind of restore runs and is drawn again
 * after each.
 */
function ViewHistory({
  history,
  writesHeld,
  form,
  recovery,
  away,
  area,
}: {
  history: DocumentViewHistoryInput | undefined;
  writesHeld: boolean;
  form: UseFormReturn<Record<string, unknown>>;
  recovery: { withdrawn: boolean; generation: number };
  /** The current version is replacing the copy the view reads. */
  away: boolean;
  /** What fills the view's area, apart from whether it is away. */
  area: Omit<Parameters<typeof ViewArea>[0], "withdrawn" | "generation">;
}): JSX.Element {
  // A version restored as the draft is drawn afresh too, as a recovery
  // restore is: the view may keep its own copy of what it edits.
  const restore = useDocumentViewRestore(form, history);
  const scope = history?.scope ?? null;
  const { restoreAsDraft } = restore;
  const restoreHere = useCallback<
    DocumentViewHistoryProviderProps["restoreAsDraft"]
  >(
    args =>
      scope === null
        ? Promise.resolve({
            ok: false,
            message: "This document isn't saved yet.",
          })
        : restoreAsDraft({ ...args, scope }),
    [scope, restoreAsDraft]
  );
  const drawn = (
    <ViewArea
      {...area}
      withdrawn={recovery.withdrawn || restore.withdrawn || away}
      generation={`${recovery.generation}:${restore.generation}`}
    />
  );
  if (history === undefined) return drawn;
  const { takeOwnChange: _readBack, readVersion: _read, ...props } = history;
  return (
    <DocumentViewHistoryProvider
      {...props}
      writesHeld={writesHeld}
      unsaved={restore.unsaved}
      restoreAsDraft={restoreHere}
    >
      {drawn}
    </DocumentViewHistoryProvider>
  );
}

/** The recovery offer above the view, unless the view's own save chip makes it. */
function UnclaimedRecoveryOffer({
  claimed,
  ...offer
}: {
  claimed: boolean;
} & Pick<
  Parameters<typeof LiveDocumentRecoveryOffer>[0],
  "recovery" | "viewingVersion"
>): JSX.Element | null {
  if (claimed) return null;
  return <LiveDocumentRecoveryOffer {...offer} className="mx-6 mt-3" />;
}

/** What happens to the view between two copies of its document; whether it is away. */
function useViewBetweenCopies(
  form: UseFormReturn<Record<string, unknown>>,
  lock: DocumentViewBodyProps["lock"],
  version: DocumentViewBodyProps["version"]
): boolean {
  useCopyLeftBehind(form, version.documents);
  return useAwayForLoad(lock, version);
}

export function DocumentViewBody({
  view,
  target,
  form,
  lock,
  recovery,
  viewingVersion,
  fields,
  recovering = false,
  banner,
  version,
}: DocumentViewBodyProps): JSX.Element {
  const away = useViewBetweenCopies(form, lock, version);
  /*
   * The view takes the window, less the primary rail. `canExit` is false
   * because this body renders no way back of its own — the view is handed
   * `exit` and decides where to draw it, which nothing here can verify — so the
   * admin keeps its navigation. A view that does render an exit asks for the
   * rail itself.
   */
  useSuppressAdminChrome({
    layers: ["subSidebar", "header", "pageFrame"],
    canExit: false,
  });

  /*
   * Leaving the view for the edit screen is not leaving the document: both
   * addresses render the same page component, so the editor and its form stay
   * mounted. The guard knows that move stays on the document and lets it
   * through, so nothing is switched off for it — a suppression would also wave
   * through whatever navigation came next, with the work still unsaved.
   */
  const exit = view.onExit;
  // The view's field, and the form's body as the view's second view.
  const { editing, refusal, pathIn, second } = useViewField(
    view.fieldType,
    fields,
    form,
    view.details
  );
  const { restoreRegistry, ...offered } = useViewRestore(
    recovery,
    form,
    pathIn
  );
  // Handed to the save chip the view draws, which makes the offer there; the
  // banner below is for a view that draws no chip.
  const recoveryOffer = useRecoveryOfferHost(
    useChipRecoveryOffer(offered.recovery, viewingVersion)
  );
  // And to the document's Save, which keeps the changes on offer while the
  // view draws the save chip that makes the offer (the host applies it only
  // then). A view that leaves the offer to the banner has its Save wait for
  // an edit, as the entry page's does.
  useOfferPendingRecovery(
    useKeepableOffer(offered.keep, recoveryOffer.value.offer !== null)
  );

  const { errors, submitCount } = form.formState;
  const viewProps: DocumentViewProps = {
    ...target,
    control: form.control,
    readOnly: lock.readOnly,
    ...lastingReadOnly(lock),
    exit,
    ...fieldViewProps(editing, pathIn),
  };

  return (
    <FormProvider {...form}>
      {/* The view draws some fields out of sight (a closed dialog): it says
          here how to show one, so a refused save's message offers "Show me". */}
      <FieldRevealScope fallback={second.reveal}>
        <div
          data-testid="document-view-frame"
          // The content area's height, handed down by the split around the
          // form, rather than the window's: below the desktop breakpoint the
          // admin keeps a header above that area, and a frame the window's
          // height was that header taller than the area, which then scrolled.
          className="flex h-full min-h-0 flex-col bg-background"
        >
          {/* Above the view, in the editor's order: a document somebody else is
            in changes what the view's edits mean, so it is read before the
            offer to restore work into it. A save the shortcut attempted and
            validation refused is said here too, since none of the fields it
            names are on screen to say it themselves. */}
          <div className="shrink-0">
            {banner}
            <DocumentLockBanner
              notice={lock.notice}
              onTakeOver={lock.takeOver}
              onRequestAccess={lock.requestAccess}
              onRetry={lock.retryLoad}
              onChoose={lock.answerChange}
            />
            <UnclaimedRecoveryOffer
              claimed={recoveryOffer.claimed}
              recovery={offered.recovery}
              viewingVersion={viewingVersion}
            />
            <FormErrorSummary
              errors={errors}
              submitCount={submitCount}
              className="mx-6 mt-3"
            />
          </div>
          {/* The view fills what is left. Boxed so a view rooted in bare text
            or `display: contents` still has an element taking the height. */}
          <div className="min-h-0 flex-1" aria-busy={recovering || undefined}>
            <RecoveryOfferProvider value={recoveryOffer.value}>
              <DocumentRestoreProvider registry={restoreRegistry}>
                <DetailsProviders
                  state={second.state}
                  body={second.body}
                  offer={second.offer}
                  form={form}
                  recovering={recovering}
                >
                  <ViewHistory
                    history={view.history}
                    writesHeld={lock.actionsDisabled}
                    form={form}
                    recovery={offered}
                    away={away}
                    area={{
                      copy: [version, form, pathIn, lock.held],
                      editing,
                      refusal,
                      reloads: lock.reloads,
                      documents: version.documents,
                      component: view.component,
                      viewProps,
                    }}
                  />
                </DetailsProviders>
              </DocumentRestoreProvider>
            </RecoveryOfferProvider>
          </div>
        </div>
      </FieldRevealScope>
    </FormProvider>
  );
}
