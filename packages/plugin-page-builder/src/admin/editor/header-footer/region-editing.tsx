"use client";

/**
 * Editing the site header or footer in place, wired: the plugin's side of
 * the builder's editing target.
 *
 * The builder edits a region in place given its document and words, and
 * knows nothing of where the region comes from. This is where it comes from:
 * the component a header & footer set names for the area, opened through a
 * session on that component (`useDocumentSession`), which reads its latest
 * version, holds its lock, saves it as a draft or publishes it, and records
 * a recovery point for it, each the admin's own.
 *
 * - **In**: "Edit header" on the region's card, a double-click on the region
 *   or Enter on it while it is selected. The editing starts once the
 *   component is read, its lock is held and its reach is counted; while a
 *   colleague holds it, nothing starts and the author is told who.
 * - **The bar**: "Editing the site header · changes show on N pages", N the
 *   component's reach, the number its own view says, with "Unpublished
 *   changes from <when>" when the version edited is newer than the live one.
 * - **Save and Publish**: the top bar's act on the header ("Save header",
 *   "Publish header"), a publish confirming its reach first. A failure keeps
 *   the editing and the changes, and says so with "Try again". The page's
 *   own Save waits until Done: a store of the page asked meanwhile (the save
 *   shortcut) saves the header instead.
 * - **Done**: at once when nothing is unsaved, else the question with its
 *   four answers (three without the right to publish). Leaving draws the
 *   header from its published version again and gives focus back to it.
 * - **Guarded**: unsaved header work is reported to the admin's leave guard,
 *   as the page's is, and recorded as the component's own recovery point.
 *
 * @module admin/editor/header-footer/region-editing
 */
import {
  isComponentDocument,
  type BlockDocument,
  type DefinitionsById,
  type RegionArea,
} from "@nextlyhq/blocks-engine";
import {
  canvasEditingOf,
  INLINE_EDIT_UNCHANGED,
  type ComponentFieldsHost,
  type ComponentVariantsHost,
  type EditingTargetState,
  type EditorState,
  type InlineEditOutcome,
  type RegionSelection,
} from "@nextlyhq/builder/shell";
import {
  useBeforeDocumentAction,
  useDocumentLocale,
  useDocumentSession,
  type DocumentLifecycle,
  type DocumentSaveState,
  type DocumentSession,
  type DocumentSessionOutcome,
} from "@nextlyhq/plugin-sdk/admin";
import { toast } from "@nextlyhq/ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";

import { FACTS_PENDING, useComponentFacts } from "../../component-facts-client";
import { sayFillNotices, type BuilderSets } from "../../filled-default-notice";
import {
  madeHeaderOf,
  siteRegionName,
  unsavedChoiceJoins,
  useUnsavedPageChoice,
  type RegionCardFacts,
} from "../../page-layout";
import { useComponentEditing } from "../../pattern-capability-client";
import { usePublishQuestion, type PublishQuestion } from "../../publish-offer";
import {
  useRemovalQuestion,
  type RemovalQuestion,
} from "../../removal-hold-client";
import { documentFrom } from "../mount/stored-document";
import { finishInlineEdit } from "../mount/use-host-commit";

import {
  RegionDoneDialog,
  RegionPublishDialog,
  type DoneAnswer,
  type RegionBar,
} from "./region-done-dialog";
import {
  clearRegionAsk,
  setEditedRegionSet,
  useRegionAsk,
} from "./region-edit-asks";
import {
  BACK_TO_THE_PAGE,
  couldNotOpen,
  DONE,
  editingWords,
  heldSettingRefused,
  lockedBy,
  publishLabel,
  saveFailed,
  saveLabel,
  savedElsewhere,
  storedWords,
  storeRefused,
  TRY_AGAIN,
  type RegionReach,
} from "./region-editing-words";

/** The editor's inline typing, which is finished before a store. */
interface InlineTyping {
  readonly commit: () => InlineEditOutcome;
  readonly editing: unknown;
  readonly editingRich: unknown;
  /** End whichever passage is open, its words discarded. */
  readonly cancel?: () => void;
  /** A passage open in an inspector field, whose words are not yet written. */
  readonly inspecting?: boolean;
}

/** No passage open: what the page types while a region is edited in place. */
const NO_PAGE_PASSAGE: InlineTyping = {
  commit: () => INLINE_EDIT_UNCHANGED,
  editing: null,
  editingRich: null,
};

/**
 * The page's own inline typing: none while a region is edited in place,
 * since the passage open then is the region's, and finishing it into the
 * page (as the page's handover does when the editor goes away) would put
 * the header's document in the page's place.
 */
export function pageInlineOf<T extends InlineTyping>(
  area: RegionArea | undefined,
  inline: T
): T | InlineTyping {
  return area === undefined ? inline : NO_PAGE_PASSAGE;
}

/**
 * The regions drawn around the page as their bindings are read: the one
 * edited in place as it is now, so a source only its edits name is read for
 * it, and the others as published.
 */
export function useRegionsAsEdited<
  R extends {
    readonly area: RegionArea;
    readonly document: BlockDocument;
    readonly definitions?: DefinitionsById;
  },
>(
  regions: readonly R[],
  editing: Pick<EditingTargetState, "target" | "active">
): readonly R[] {
  const edited = canvasEditingOf(editing);
  const area = edited?.area;
  const document = edited?.document;
  const definitions = edited?.definitions;
  return useMemo(() => {
    if (area === undefined || document === undefined) return regions;
    return regions.map(region =>
      region.area === area
        ? {
            ...region,
            document,
            ...(definitions === undefined ? {} : { definitions }),
          }
        : region
    );
  }, [regions, area, document, definitions]);
}

/**
 * Carry out what is asked of in-place editing from outside: an edit starts
 * once a region of that header & footer is drawn and nothing is edited; an
 * end leaves the region (asking first, as Done does, when work is unsaved)
 * when the region edited is that header & footer's.
 */
export function useRegionAsks({
  cards,
  area,
  requestEdit,
  done,
}: {
  cards: readonly RegionCardFacts[];
  /** The region edited, or `undefined` while the page is. */
  area: RegionArea | undefined;
  requestEdit: ((area: RegionArea) => void) | undefined;
  done: () => void;
}): void {
  const ask = useRegionAsk();
  // The header & footer of the region being edited, as it was when the
  // editing started: a deleted one is no longer drawn, so its cards are gone.
  const editedSet = useRef<string | undefined>(undefined);
  const drawnSet = cards.find(card => card.area === area)?.setId;
  useEffect(() => {
    if (area === undefined) editedSet.current = undefined;
    else editedSet.current ??= drawnSet;
    setEditedRegionSet(editedSet.current);
  }, [area, drawnSet]);
  useEffect(() => () => setEditedRegionSet(undefined), []);
  useEffect(() => {
    if (ask === null) return;
    if (ask.kind === "edit") {
      if (area !== undefined || requestEdit === undefined) return;
      const card = cards.find(
        each => each.setId === ask.setId && each.area === ask.area
      );
      if (card === undefined) return;
      clearRegionAsk();
      requestEdit(card.area);
      return;
    }
    clearRegionAsk();
    if (area !== undefined && editedSet.current === ask.setId) done();
  }, [ask, area, cards, requestEdit, done]);
}

/**
 * The region an author asked to edit: its area, the component filling it,
 * and the header & footer it comes from.
 */
interface Opening {
  readonly area: RegionArea;
  readonly componentId: string;
  readonly source: Pick<RegionCardFacts, "setId" | "setTitle" | "isDefault">;
}

/**
 * What the top bar draws while a region is edited: the buttons' own shape,
 * so what is handed and what is drawn are one type.
 */
export type RegionTopBar = RegionBar;

/**
 * Preview while a region is edited: the page's own save waits for Done, so
 * Preview saves the region's draft instead, before the preview opens with it.
 */
export interface RegionPreview {
  /** Whether the region keeps drafts, so a save of it never publishes it. */
  readonly draftable: boolean;
  /**
   * Whether a save or publish of the region is under way: Preview waits, as
   * it does while the page is saved, so a second store never races it.
   */
  readonly busy: boolean;
  /**
   * Saves the region's draft, never publishing it, and answers whether the
   * preview may open; a failure is said by the region's own Save. Absent
   * with nothing unsaved, and where the region keeps no drafts.
   */
  readonly saveFirst: (() => Promise<boolean>) | undefined;
}

/** The editor's side of editing a region in place. */
export interface RegionEditingHost {
  /** The region being edited, or `undefined` while the page is. */
  readonly area: RegionArea | undefined;
  /** Edit a region in place; absent for someone who may not edit components. */
  readonly requestEdit: ((area: RegionArea) => void) | undefined;
  /** Done, and Escape with nothing selected inside: asks when work is unsaved. */
  readonly done: () => void;
  /**
   * Leave the region, asking first as Done does, then run `next`: the way
   * out of the editor while a region is edited, so the header's work is
   * never dropped by leaving the builder.
   */
  readonly leaveThen: (next: () => void) => void;
  /** The top bar's Save and Publish while a region is edited. */
  readonly topBar: RegionTopBar | undefined;
  /** The top bar's Preview while a region is edited; absent while the page is. */
  readonly preview: RegionPreview | undefined;
  /** Whether the region edited holds work not saved. */
  readonly dirty: boolean;
  /** The questions, to be drawn anywhere inside the editor. */
  readonly dialogs: JSX.Element;
  /**
   * The edited component's live facts, while a region is edited: the ids a
   * new field must never reuse and how far a change reaches, as its own view
   * is told.
   */
  readonly componentFacts: ComponentFieldsHost | undefined;
  /** The id of the component edited in place, or `undefined` while the page is. */
  readonly componentId: string | undefined;
}

/**
 * The pages the component reaches, once its facts have answered; and the
 * open page among them while its unsaved choice is what puts it there (a
 * header made for this page reaches it, though no saved page names it yet).
 */
function reachOf(
  facts: ReturnType<typeof useComponentFacts>,
  addsOpenPage: boolean
): {
  known: boolean;
  reach: RegionReach;
} {
  if (facts === undefined) return { known: false, reach: undefined };
  const reserved = facts.reserved;
  const pending =
    reserved !== undefined &&
    "unavailable" in reserved &&
    reserved.unavailable === FACTS_PENDING;
  const pages = facts.pages;
  return {
    known: !pending,
    reach:
      pages === undefined || !addsOpenPage
        ? pages
        : { ...pages, count: pages.count + 1 },
  };
}

/** The region edited in place, or nothing while the page is edited. */
function editedAreaOf(
  editing: Pick<EditingTargetState, "target">
): RegionArea | undefined {
  return editing.target.kind === "region" ? editing.target.area : undefined;
}

/** Whether the component read can be saved as a draft without going live. */
function draftableOf(session: Pick<DocumentSession, "open">): boolean {
  return session.open.status === "ready" && session.open.draftable;
}

/** The region's document, read from the component's stored values. */
function regionDocumentOf(
  session: DocumentSession,
  field: string
): BlockDocument | undefined {
  if (session.open.status !== "ready") return undefined;
  const document = documentFrom(session.open.values[field], ["component"]);
  return isComponentDocument(document) ? document : undefined;
}

/**
 * Where the history stood when the region's document was last stored: an
 * undo depth, or `"unreachable"` once an undo went below it. Each editing
 * session starts from the stored version, at depth 0.
 *
 * A store names the document it sent, and moves the point only while that is
 * still the document edited. An edit or an undo made while the store was on
 * its way left what was stored behind, so no point in the history is known
 * to be stored, and the header stays unsaved until the next store.
 */
function useRegionSavePoint(
  active: Pick<EditorState, "undoDepth" | "document">,
  editingArea: RegionArea | undefined,
  inline: InlineTyping
): {
  dirty: boolean;
  stored: (sent: BlockDocument) => void;
} {
  const [savedAt, setSavedAt] = useState<number | "unreachable">(0);
  const [session, setSession] = useState(editingArea);
  const [sent, stored] = useState<BlockDocument | null>(null);
  if (session !== editingArea) {
    setSession(editingArea);
    setSavedAt(0);
  }
  if (sent !== null) {
    stored(null);
    setSavedAt(sent === active.document ? active.undoDepth : "unreachable");
  }
  if (typeof savedAt === "number" && active.undoDepth < savedAt) {
    setSavedAt("unreachable");
  }
  const dirty =
    editingArea !== undefined &&
    (savedAt !== active.undoDepth || passageOpen(inline));
  return { dirty, stored };
}

/** Whether a passage is open, on the canvas or in an inspector field. */
function passageOpen(inline: InlineTyping): boolean {
  return (
    inline.editing !== null ||
    inline.editingRich !== null ||
    inline.inspecting === true
  );
}

/**
 * Whether the opening of a region is refused: a colleague holds it, said by
 * name, or it could not be read, said with "Try again", which asks again as
 * the author asks (never while something is edited).
 */
function openingRefused(
  session: DocumentSession,
  area: RegionArea,
  retry: React.RefObject<((area: RegionArea) => void) | undefined>
): boolean {
  if (session.lock.status === "held-by-other") {
    toast.error(lockedBy(area, session.lock.holder));
    return true;
  }
  if (session.open.status === "failed") {
    toast.error(couldNotOpen(area), {
      action: { label: TRY_AGAIN, onClick: () => retry.current?.(area) },
    });
    return true;
  }
  return false;
}

/** The region's document once it is read, locked and counted, else nothing. */
function enterable(
  session: DocumentSession,
  field: string,
  reach: { known: boolean }
): BlockDocument | undefined {
  if (session.lock.status !== "held" || !reach.known) return undefined;
  return regionDocumentOf(session, field);
}

/** When the version opened was changed, where it is newer than the live one. */
function unpublishedFromOf(session: DocumentSession): string | undefined {
  if (session.open.status !== "ready") return undefined;
  const { published, unpublishedChanges, changedAt } = session.open;
  return published && unpublishedChanges ? (changedAt ?? undefined) : undefined;
}

/** A publish the region's lock refuses, in the author's words. */
function lockRefusal(
  area: RegionArea,
  session: Pick<DocumentSession, "lock">
): string {
  return session.lock.status === "held-by-other"
    ? lockedBy(area, session.lock.holder)
    : saveFailed(area, "publish", null);
}

/**
 * The inspector's binding identities: the page's own, or, while a header or
 * footer is edited in place, a component's: no entry of its own, since its
 * bindings read each placing page's, so none is offered and no unbind is
 * planned against the page, and its lists judged as a component's.
 */
export function inspectedBindingsOf<
  T extends {
    readonly entryCollection: string | null | undefined;
    readonly bindingEntry: unknown;
    readonly editedDocument: unknown;
  },
>(
  area: RegionArea | undefined,
  page: T
):
  | T
  | {
      readonly entryCollection: undefined;
      readonly bindingEntry: null;
      readonly editedDocument: null;
    } {
  if (area === undefined) return page;
  return {
    entryCollection: undefined,
    bindingEntry: null,
    editedDocument: null,
  };
}

/**
 * The inspector's variants host: the page's own, or, while a header or footer
 * is edited in place, one keeping them to the component's own view. The
 * canvas previews the page's open variant, never one of the header's, so
 * a variant opened or added here could never be shown or edited.
 *
 * The way there is the editor's own "Edit component" opener, run once the
 * region is left as Done leaves it, so unsaved work in it is asked about
 * first. An author the editor offers no opener is told where, without it.
 */
export function inspectedVariantsOf(
  region: Pick<RegionEditingHost, "area" | "componentId" | "leaveThen">,
  page: ComponentVariantsHost,
  open: ((componentId: string) => void) | undefined
): ComponentVariantsHost {
  if (region.area === undefined) return page;
  const { componentId, leaveThen } = region;
  if (open === undefined || componentId === undefined) {
    return { editedInOwnView: true };
  }
  return {
    editedInOwnView: true,
    onOpenOwnView: () => leaveThen(() => open(componentId)),
  };
}

/** Why a store was refused, alone: what the button says after "Not saved:". */
function refusalReason(
  area: RegionArea,
  outcome: Extract<DocumentSessionOutcome, { ok: false }>
): string {
  if (outcome.reason === "stale") {
    return savedElsewhere(area, outcome.changedBy);
  }
  return outcome.message ?? storeRefused(area);
}

/** A refusal of a save or publish, in the author's words. */
function refusalWords(
  area: RegionArea,
  intent: "save" | "publish",
  outcome: Extract<DocumentSessionOutcome, { ok: false }>
): string {
  if (outcome.reason === "stale")
    return savedElsewhere(area, outcome.changedBy);
  return saveFailed(area, intent, outcome.message);
}

/**
 * The opening of a region: asked for, then entered once the component is
 * read, locked and counted, or refused with the holder's name.
 */
function useRegionOpening({
  editing,
  inline,
  definitions,
  field,
  cards,
  opening,
  setOpening,
  session,
  reach,
  onEntered,
}: {
  editing: EditingTargetState;
  inline: InlineTyping;
  definitions: DefinitionsById;
  field: string | undefined;
  cards: readonly RegionCardFacts[];
  opening: Opening | null;
  setOpening: (opening: Opening | null) => void;
  session: DocumentSession;
  reach: { known: boolean; reach: RegionReach };
  onEntered: () => void;
}): ((area: RegionArea) => void) | undefined {
  const { enter } = editing;
  const inRegion = editing.target.kind === "region";
  // The way in as it is now, which a failed opening's "Try again" takes.
  const retry = useRef<((area: RegionArea) => void) | undefined>(undefined);
  useEffect(() => {
    if (opening === null || inRegion || field === undefined) return;
    const { area } = opening;
    if (openingRefused(session, area, retry)) {
      setOpening(null);
      return;
    }
    const document = enterable(session, field, reach);
    if (document === undefined) return;
    // The page's own passage, if one is open, ends here, in the page; one
    // that could not be written keeps the page, with the words in it.
    if (inline.commit().status === "refused") {
      setOpening(null);
      return;
    }
    const unpublishedFrom = unpublishedFromOf(session);
    enter({
      area,
      document,
      definitions,
      label: siteRegionName(area),
      words: {
        ...editingWords(area, reach.reach, unpublishedFrom, {
          title: opening.source.setTitle,
          isDefault: opening.source.isDefault !== false,
        }),
        done: DONE,
        left: BACK_TO_THE_PAGE,
      },
    });
    onEntered();
  }, [
    opening,
    inRegion,
    field,
    session,
    reach,
    inline,
    enter,
    definitions,
    setOpening,
    onEntered,
  ]);
  const requestEdit = useMemo(() => {
    if (field === undefined) return undefined;
    return (area: RegionArea) => {
      if (inRegion) return;
      const card = cards.find(facts => facts.area === area);
      if (card !== undefined) {
        setOpening({
          area,
          componentId: card.componentId,
          source: {
            setId: card.setId,
            setTitle: card.setTitle,
            isDefault: card.isDefault,
          },
        });
      }
    };
  }, [field, inRegion, cards, setOpening]);
  retry.current = requestEdit;
  return requestEdit;
}

/** Something that happened while one opening of a region was edited. */
interface OfOpening<T> {
  readonly opening: Opening | null;
  readonly value: T;
}

/**
 * What happened in the opening edited now, or `null` for one that happened
 * in another: the buttons say the region open now, not the last one.
 */
export function ofOpening<T>(
  held: OfOpening<T> | null,
  opening: Opening | null
): T | null {
  return held !== null && opening !== null && held.opening === opening
    ? held.value
    : null;
}

/** A save or publish of the region, carried out and said. */
export interface RegionStore {
  /** A save or publish is under way. */
  readonly busy: boolean;
  /** Which store is under way, for the buttons to say: a save or a publish. */
  readonly storing: "save" | "publish" | null;
  /**
   * The last store's refusal until another store has an outcome: its reason
   * alone, which the button says after its own "Not saved:".
   */
  readonly failure: {
    readonly intent: "save" | "publish";
    readonly reason: string;
  } | null;
  /** The last store that went through this time, and when. */
  readonly lastStored: {
    readonly intent: "save" | "publish";
    readonly at: Date;
  } | null;
  /** Store the region's document; answers whether it was stored. */
  readonly store: (intent: "save" | "publish") => Promise<boolean>;
}

/**
 * Saving and publishing the region through its session. It waits first for
 * the writes the page's view tracks (a shared style changed meanwhile), as
 * the page's own Save does, and stores nothing, asking about no part, while
 * one failed. A failure keeps the
 * editing and the changes and says why, with "Try again"; a store reads the
 * regions again, so the canvas draws what is published now, and a publish
 * says the fill toast when it filled the site's default.
 */
/** The page's held component settings written, `false` when one was refused. */
type HeldSettingsWrite = () => true | Promise<boolean>;

function useRegionStore({
  area,
  field,
  inline,
  active,
  session,
  removal,
  stored,
  rereadRegions,
  sets,
  writeHeldSettings,
}: {
  area: RegionArea | undefined;
  field: string | undefined;
  /** The component edited, and the hold its publish takes first. */
  removal: RegionRemoval;
  inline: InlineTyping;
  active: Pick<EditorState, "document">;
  session: DocumentSession;
  stored: (sent: BlockDocument) => void;
  rereadRegions: () => void;
  sets: BuilderSets;
  /**
   * The held component settings' write: a setting made on a placement in the
   * header is made by the header's Save, as the page's is by the page's.
   */
  writeHeldSettings: HeldSettingsWrite;
}): RegionStore {
  // Which store is under way; busy while either is.
  const [storing, setStoring] = useState<RegionStore["storing"]>(null);
  const busy = storing !== null;
  const setBusy = useCallback(
    (on: boolean, intent: "save" | "publish" = "save") =>
      setStoring(on ? intent : null),
    []
  );
  // Each kept with the opening it happened in: another opening (the footer
  // after the header, the header opened again) starts from its own version.
  const [failure, setFailure] = useState<OfOpening<
    NonNullable<RegionStore["failure"]>
  > | null>(null);
  const [lastStored, setLastStored] = useState<OfOpening<
    NonNullable<RegionStore["lastStored"]>
  > | null>(null);
  // "Try again" stores the header as it is when it is clicked, through the
  // latest store, not the one whose attempt failed; only while the opening
  // it failed in is still the one edited.
  const latest = useRef<RegionStore["store"]>(() => Promise.resolve(false));
  const editedNow = useRef<Opening | null>(null);
  editedNow.current = area === undefined ? null : removal.opening;
  // The session as it is now, whose lock a publish asks about as it goes.
  const sessionNow = useRef(session);
  sessionNow.current = session;
  const store = useCallback(
    async (intent: "save" | "publish"): Promise<boolean> => {
      if (area === undefined || field === undefined) return false;
      const finished = finishInlineEdit(inline, active.document);
      if (!finished.mayClose) return false;
      // Stored without them, the header would bind a setting never made. A
      // refusal is said where it happened, with the binding taken off, and
      // the header stays unsaved. Busy from here, so the bar's Save and
      // Publish and Done's Discard wait for the write as for the store.
      // The last refusal stays said until this store has an outcome of its
      // own: a publish whose question is dismissed changes nothing.
      setBusy(true, intent);
      if (!(await writeHeldSettings())) {
        setBusy(false);
        // Its reason is said where the setting is; the button says the save
        // didn't happen, as for any refusal. A save's failure whichever
        // button asked: a write the region depends on, which reads as
        // "Retry save" under a Publish too, as a page's does.
        setFailure({
          opening: removal.opening,
          value: { intent: "save", reason: heldSettingRefused(area) },
        });
        return false;
      }
      // Said with "Try again", which stores the header as it is then, only
      // while the opening it failed in is still the one edited.
      // `failedAs` is the store the button reads as failed: a write the
      // region depends on reads as a save's failure under a Publish too.
      const refuse = (
        outcome: Extract<DocumentSessionOutcome, { ok: false }>,
        failedAs: "save" | "publish" = intent
      ): false => {
        setBusy(false);
        const origin = removal.opening;
        const message = refusalWords(area, intent, outcome);
        // Said on the button too, until the next store: "Retry save", with
        // the reason alone after its own "Not saved:".
        setFailure({
          opening: origin,
          value: { intent: failedAs, reason: refusalReason(area, outcome) },
        });
        toast.error(message, {
          action: {
            label: TRY_AGAIN,
            onClick: () => {
              if (origin !== null && editedNow.current === origin) {
                void latest.current(intent);
              }
            },
          },
        });
        return false;
      };
      // The header is drawn with the site's shared styles: a change to one
      // still on its way, or failed, would leave what is stored unlike what
      // is edited, so it is waited for, before any part is published with it.
      const blocked = await session.writesSettled();
      if (blocked !== null) return refuse(blocked, "save");
      const ready =
        intent !== "publish" ||
        (await readyToPublish(removal, finished.document, {
          held: () => sessionNow.current.lock.status === "held",
          refusal: () => lockRefusal(area, sessionNow.current),
        }));
      if (!ready) {
        setBusy(false);
        return false;
      }
      const changes = { [field]: finished.document };
      const outcome = await (intent === "publish"
        ? session.publish(changes)
        : session.saveDraft(changes));
      if (!outcome.ok) return refuse(outcome);
      setBusy(false);
      // An outcome of its own: the last refusal is no longer the news.
      setFailure(null);
      setLastStored({
        opening: removal.opening,
        value: { intent, at: new Date() },
      });
      stored(finished.document);
      toast.success(storedWords(area, intent));
      // The regions are drawn from the published set and components: a
      // publish changes them, and a draft adds "Draft changes not live".
      rereadRegions();
      if (intent === "publish") void sayFillNotices(sets);
      return true;
    },
    [
      area,
      field,
      inline,
      active.document,
      session,
      removal,
      stored,
      rereadRegions,
      sets,
      writeHeldSettings,
      setBusy,
    ]
  );
  latest.current = store;
  return {
    busy,
    storing,
    failure: ofOpening(failure, removal.opening),
    lastStored: ofOpening(lastStored, removal.opening),
    store,
  };
}

/**
 * What a publish of the region asks first, as the component's own view
 * asks it: the unpublished parts it places, offered to publish with it, then
 * the fields it removes, held at the count told and asked again while that
 * grew. Answers whether the publish may go ahead; called off, nothing is
 * said, and a check that could not be had says why.
 */
async function readyToPublish(
  removal: RegionRemoval,
  document: BlockDocument,
  lock: {
    /** Whether the session holds the component's lock now. */
    readonly held: () => boolean;
    /** What is said when it does not. */
    readonly refusal: () => string;
  }
): Promise<boolean> {
  if (removal.componentId === undefined) return false;
  // Nothing is asked or put live for a publish the lock already refuses.
  if (!lock.held()) {
    toast.error(lock.refusal());
    return false;
  }
  try {
    await removal.offer([document], lock.held);
    await removal.hold(removal.componentId, () => document, removal.locale);
    return true;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
    return false;
  }
}

/** Leaving the region, and the questions Done and Publish ask first. */
interface RegionLeaving {
  readonly asking: "done" | "publish" | null;
  readonly ask: (question: "done" | "publish" | null) => void;
  readonly done: () => void;
  readonly leaveThen: (next: () => void) => void;
  readonly answer: (choice: DoneAnswer) => Promise<void>;
  /** A Discard is on its way: nothing else is answered until it lands. */
  readonly discarding: boolean;
}

/**
 * Done, at once when nothing is unsaved, else after its question; leaving
 * draws the regions again, chooses the region again and gives it focus.
 */
function useRegionLeaving({
  area,
  dirty,
  busy,
  inline,
  editing,
  session,
  store,
  release,
  selection,
  canvas,
  rereadRegions,
}: {
  area: RegionArea | undefined;
  dirty: boolean;
  /** A store is on its way, whose outcome the question waits for. */
  busy: boolean;
  inline: Pick<InlineTyping, "cancel">;
  editing: Pick<EditingTargetState, "leave">;
  session: Pick<DocumentSession, "discard">;
  store: RegionStore["store"];
  /** Let the component go: its session ends and its lock is released. */
  release: () => void;
  selection: RegionSelection;
  canvas: HTMLElement | null;
  rereadRegions: () => void;
}): RegionLeaving {
  const [asking, ask] = useState<"done" | "publish" | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const leaving = useRef<(() => void) | null>(null);
  const { leave: leaveTarget } = editing;
  const leave = useCallback(() => {
    if (area === undefined) return;
    leaveTarget();
    release();
    rereadRegions();
    // The region chosen before, chosen again, with focus back on it.
    selection.select(area);
    const next = leaving.current;
    leaving.current = null;
    requestAnimationFrame(() => {
      canvas?.querySelector<HTMLElement>(`[data-nx-region="${area}"]`)?.focus();
      next?.();
    });
  }, [area, leaveTarget, release, rereadRegions, selection, canvas]);
  const done = useCallback(() => {
    if (area === undefined) return;
    if (dirty || busy) ask("done");
    else leave();
  }, [area, dirty, busy, leave]);
  const leaveThen = useCallback(
    (next: () => void) => {
      leaving.current = next;
      done();
    },
    [done]
  );
  const answer = useCallback(
    async (choice: DoneAnswer) => {
      if (choice === "keep") {
        leaving.current = null;
        ask(null);
        return;
      }
      // Discarded, a passage still open in the header (one its cap refused,
      // say) ends with it, never to be written into the page left for; and
      // nothing else is answered until the recovery point is emptied.
      if (choice === "discard") {
        inline.cancel?.();
        setDiscarding(true);
      }
      const left =
        choice === "discard"
          ? await session.discard().then(
              () => true,
              // The point could not be emptied: the author still chose to
              // throw the changes away, so the header is left all the same.
              () => true
            )
          : await store(choice);
      setDiscarding(false);
      if (!left) return;
      ask(null);
      leave();
    },
    [inline, session, store, leave]
  );
  return { asking, ask, done, leaveThen, answer, discarding };
}

/** The top bar's Save and Publish for the region, while one is edited. */
function regionTopBar(
  area: RegionArea | undefined,
  facts: {
    mayPublish: boolean;
    draftable: boolean;
    dirty: boolean;
    busy: boolean;
  },
  store: RegionStore,
  opened: DocumentSession["open"],
  ask: RegionLeaving["ask"]
): RegionTopBar | undefined {
  if (area === undefined) return undefined;
  return {
    area,
    saveLabel: saveLabel(area),
    publishLabel: publishLabel(area),
    ...facts,
    ...regionStanding(facts.dirty, store, opened),
    save: () => void store.store("save"),
    publish: () => ask("publish"),
  };
}

/**
 * Where the region stands, for its buttons to say as a page's do: saving,
 * a failed save with its reason, or saved with when (the last store this
 * time, else the stored version's own time); a publish under way; and its
 * lifecycle, which a document's Publish is read from: whether a version is
 * live, and whether saved changes wait beside it. A store this time decides
 * that (a publish puts it live with nothing beside it, a draft leaves
 * changes beside it); before one, the opened version says it.
 */
export function regionStanding(
  dirty: boolean,
  store: RegionStore,
  opened: DocumentSession["open"]
): Pick<RegionTopBar, "saveState" | "publishing" | "lifecycle"> {
  const ready = opened.status === "ready" ? opened : null;
  const at =
    store.lastStored?.at ??
    (ready?.changedAt == null ? null : new Date(ready.changedAt));
  const saveState: DocumentSaveState =
    store.storing === "save"
      ? { kind: "saving" }
      : store.failure?.intent === "save"
        ? { kind: "failed", message: store.failure.reason }
        : dirty
          ? { kind: "unsaved" }
          : { kind: "saved", at };
  const stored = store.lastStored?.intent ?? null;
  const live = stored === "publish" || (ready?.published ?? false);
  const lifecycle: DocumentLifecycle = {
    hasStatus: true,
    // A component keeps a draft beside its live version unless the session
    // says it can't be stored as one.
    draftsEnabled: ready?.draftable ?? true,
    // Publish is drawn only for someone who may publish (`mayPublish`).
    canPublish: true,
    status: live ? "published" : "draft",
    everPublished: live,
    hasWorkingDraft:
      stored === null
        ? (ready?.unpublishedChanges ?? false)
        : stored === "save",
    // Not said: the region's Published reads its own words, without when.
    liveSince: null,
  };
  return {
    saveState,
    publishing: store.storing === "publish",
    lifecycle,
  };
}

/** Done's question and Publish's, for the region being edited. */
function RegionQuestions({
  area,
  reach,
  store,
  leaving,
  mayPublish,
  draftable,
  removal,
}: {
  area: RegionArea | undefined;
  reach: RegionReach;
  store: RegionStore;
  leaving: RegionLeaving;
  mayPublish: boolean;
  draftable: boolean;
  /** The removal's question, asked again while its count grew. */
  removal: JSX.Element;
}): JSX.Element {
  const shown = area ?? "header";
  const { asking, ask, answer, discarding } = leaving;
  return (
    <>
      <RegionDoneDialog
        open={asking === "done" && area !== undefined}
        area={shown}
        reach={reach}
        busy={store.busy || discarding}
        mayPublish={mayPublish}
        draftable={draftable}
        onAnswer={choice => void answer(choice)}
      />
      <RegionPublishDialog
        open={asking === "publish" && area !== undefined}
        area={shown}
        reach={reach}
        busy={store.busy}
        onCancel={() => ask(null)}
        onPublish={() => {
          void store.store("publish").then(ok => {
            if (ok) ask(null);
          });
        }}
      />
      {removal}
    </>
  );
}

/**
 * The header's work, recorded as the component's own recovery point while
 * it is unsaved, and handed to it as the editor goes away (see
 * `useRegionHandover`); the editor reports it to the leave guard with the
 * page's.
 */
function useRecordedRegion({
  session,
  field,
  active,
  dirty,
  area,
  inline,
}: {
  session: Pick<DocumentSession, "record" | "discard">;
  field: string | undefined;
  active: Pick<EditorState, "document">;
  dirty: boolean;
  area: RegionArea | undefined;
  inline: InlineTyping;
}): void {
  const { record, discard } = session;
  const { document } = active;
  useRegionHandover({ area, field, dirty, inline, active, record });
  useEffect(() => {
    if (field !== undefined && dirty) record({ [field]: document });
  }, [field, dirty, document, record]);
  // Back to what is stored while still edited (an undo to it, say): the
  // point recorded for the work since is emptied, so it is never offered.
  const wasDirty = useRef(dirty);
  useEffect(() => {
    if (wasDirty.current && !dirty && area !== undefined) void discard();
    wasDirty.current = dirty;
  }, [dirty, area, discard]);
}

/**
 * The header's work handed to its own recovery point when the editor goes
 * away while it is edited: a colleague taking over the page unmounts the
 * editor mid-edit, and the recording made as the editing pauses would be
 * dropped with it. The open passage is finished first, as leaving finishes
 * it, so the words being typed are in what is recorded; the session records
 * it as it goes, before it lets the header's lock go. Never into the page,
 * whose own handover leaves the header's passage alone (`pageInlineOf`).
 *
 * A LAYOUT effect's cleanup, as the page's handover is, because it runs while
 * the canvas is still in the page and the passage can still answer.
 */
function useRegionHandover({
  area,
  field,
  dirty,
  inline,
  active,
  record,
}: {
  area: RegionArea | undefined;
  field: string | undefined;
  dirty: boolean;
  inline: InlineTyping;
  active: Pick<EditorState, "document">;
  record: DocumentSession["record"];
}): void {
  const latest = useRef({ area, field, dirty, inline, active, record });
  latest.current = { area, field, dirty, inline, active, record };
  useLayoutEffect(
    () => () => {
      const held = latest.current;
      if (held.area === undefined || held.field === undefined) return;
      if (!held.dirty) return;
      const { document } = finishInlineEdit(held.inline, held.active.document);
      held.record({ [held.field]: document });
    },
    []
  );
}

/**
 * A store of the page asked while the header is edited (the save shortcut)
 * saves the header instead: the page's Save waits until Done.
 */
function usePageStoreWaits(
  area: RegionArea | undefined,
  store: RegionStore["store"]
): void {
  useBeforeDocumentAction(() => {
    if (area === undefined) return;
    void store("save");
    throw new DOMException("The page is saved after Done.", "AbortError");
  });
}

/**
 * What is asked of the region from around it while it is edited: a store
 * of the page saves the header instead, and an edit or an end asked from
 * the Pages panel is carried out.
 */
function useAsksOfTheRegion(
  asks: Parameters<typeof useRegionAsks>[0],
  store: RegionStore
): void {
  usePageStoreWaits(asks.area, store.store);
  useRegionAsks(asks);
}

/**
 * The session on the component a region asked for, and how far it reaches:
 * in the language the page is edited in, as its regions are drawn.
 */
function useOpenedComponent(opening: Opening | null): {
  store: ReturnType<typeof useComponentEditing>;
  session: DocumentSession;
  facts: ComponentFieldsHost | undefined;
  reach: { known: boolean; reach: RegionReach };
  locale: string | undefined;
} {
  const store = useComponentEditing();
  const locale = useDocumentLocale()?.code ?? null;
  const session = useDocumentSession(
    opening === null || store === undefined
      ? null
      : {
          collection: store.collection,
          id: opening.componentId,
          ...(locale === null ? {} : { locale }),
        }
  );
  const facts = useComponentFacts(opening?.componentId);
  const unsaved = useUnsavedPageChoice();
  const source = opening?.source;
  // Only a header made for this page: a part the page's saved header &
  // footer shares (the same footer) already counts it.
  const addsOpenPage =
    source !== undefined &&
    madeHeaderOf(source.setId) === opening?.componentId &&
    unsavedChoiceJoins(
      unsaved,
      source.setId,
      source.isDefault === true ? source.setId : null
    );
  const reach = useMemo(
    () => reachOf(facts, addsOpenPage),
    [facts, addsOpenPage]
  );
  return { store, session, facts, reach, locale: locale ?? undefined };
}

/** `value` while a region is edited, else nothing. */
function whileEdited<T>(
  area: RegionArea | undefined,
  value: T | undefined
): T | undefined {
  return area === undefined ? undefined : value;
}

/**
 * Preview while the region is edited: its draft saved first where it holds
 * unsaved work and keeps drafts, so the save never publishes it.
 */
function regionPreviewOf(
  draftable: boolean,
  dirty: boolean,
  store: RegionStore
): RegionPreview {
  return {
    draftable,
    busy: store.busy,
    saveFirst: draftable && dirty ? () => savedForPreview(store) : undefined,
  };
}

/**
 * The region's draft saved for a preview: whether the preview may open. A
 * store that throws rather than answering closes the preview's tab, as a
 * failed one does, instead of leaving the press on an unhandled rejection.
 */
async function savedForPreview(store: RegionStore): Promise<boolean> {
  try {
    return await store.store("save");
  } catch {
    return false;
  }
}

/** The component a region's publish asks about first, and its checks. */
interface RegionRemoval {
  /** The opening of it a store belongs to. */
  readonly opening: Opening | null;
  readonly componentId: string | undefined;
  readonly locale: string | undefined;
  readonly hold: RemovalQuestion["hold"];
  readonly offer: PublishQuestion["offer"];
}

/**
 * The fields a publish of the region removes, held first: told as each one
 * left the header while it was edited, for this opening of it.
 */
function useRegionRemoval(
  editing: BlockDocument,
  facts: ComponentFieldsHost | undefined,
  opening: Opening | null,
  locale: string | undefined
): { removal: RegionRemoval; dialog: JSX.Element } {
  const question = useRemovalQuestion(editing, () => facts?.reach, opening);
  const parts = usePublishQuestion("component");
  const componentId = opening?.componentId;
  const { hold } = question;
  const { offer } = parts;
  const removal = useMemo(
    () => ({ opening, componentId, locale, hold, offer }),
    [opening, componentId, locale, hold, offer]
  );
  return {
    removal,
    dialog: (
      <>
        {parts.dialog}
        {question.dialog}
      </>
    ),
  };
}

/**
 * The editor's side of editing a header or footer in place, for the
 * editor's body to hand to the canvas, the panels, the top bar and the strip.
 */
export function useRegionEditing({
  editing,
  inline,
  definitions,
  cards,
  selection,
  canvas,
  requestLayers,
  sets,
  page,
}: {
  editing: EditingTargetState;
  inline: InlineTyping;
  /** The definitions the region's placements are drawn from. */
  definitions: DefinitionsById;
  /** The regions drawn around the page, with the component filling each. */
  cards: readonly RegionCardFacts[];
  /** The page's region selection, which is the region again on leaving. */
  selection: RegionSelection;
  /** The canvas, whose region takes focus back on leaving. */
  canvas: HTMLElement | null;
  /** Open Layers, where focus moves on entering. */
  requestLayers: () => void;
  /** The builder's way to its sets, for the toast a filling publish says. */
  sets: BuilderSets;
  /** What the page around the region does for it. */
  page: {
    /** Read the regions drawn around the page again. */
    readonly rereadRegions: () => void;
    /** The held component settings' write, which a Save of the region runs first. */
    readonly writeHeldSettings: HeldSettingsWrite;
  };
}): RegionEditingHost {
  const { rereadRegions, writeHeldSettings } = page;
  const [opening, setOpening] = useState<Opening | null>(null);
  const {
    store: place,
    session,
    facts: componentFacts,
    reach,
    locale,
  } = useOpenedComponent(opening);
  const field = place?.field;
  const area = editedAreaOf(editing);
  const { active } = editing;
  const savePoint = useRegionSavePoint(active, area, inline);
  const requestEdit = useRegionOpening({
    editing,
    inline,
    definitions,
    field,
    cards,
    opening,
    setOpening,
    session,
    reach,
    onEntered: requestLayers,
  });
  useRecordedRegion({
    session,
    field,
    active,
    dirty: savePoint.dirty,
    area,
    inline,
  });
  const { removal, dialog: removalDialog } = useRegionRemoval(
    active.document,
    componentFacts,
    opening,
    locale
  );
  const store = useRegionStore({
    area,
    field,
    inline,
    active,
    session,
    removal,
    stored: savePoint.stored,
    rereadRegions,
    sets,
    writeHeldSettings,
  });
  const release = useCallback(() => setOpening(null), []);
  const leaving = useRegionLeaving({
    area,
    dirty: savePoint.dirty,
    busy: store.busy,
    inline,
    editing,
    session,
    store: store.store,
    release,
    selection,
    canvas,
    rereadRegions,
  });
  useAsksOfTheRegion({ cards, area, requestEdit, done: leaving.done }, store);

  const draftable = draftableOf(session);
  const facts = {
    mayPublish: session.mayPublish,
    draftable,
    dirty: savePoint.dirty,
    busy: store.busy,
  };
  return {
    area,
    requestEdit,
    done: leaving.done,
    leaveThen: leaving.leaveThen,
    topBar: regionTopBar(area, facts, store, session.open, leaving.ask),
    preview: whileEdited(
      area,
      regionPreviewOf(draftable, savePoint.dirty, store)
    ),
    dirty: savePoint.dirty,
    componentFacts: whileEdited(area, componentFacts),
    // The opened component, for the inspector's way to its own view.
    componentId: whileEdited(area, opening?.componentId),
    dialogs: (
      <RegionQuestions
        area={area}
        reach={reach.reach}
        store={store}
        leaving={leaving}
        mayPublish={session.mayPublish}
        draftable={draftable}
        removal={removalDialog}
      />
    ),
  };
}
