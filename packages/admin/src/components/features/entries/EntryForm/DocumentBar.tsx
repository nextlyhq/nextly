"use client";

/**
 * The document bar: one sticky band across the top of the editor, field column
 * and panel alike, holding where the document stands and everything a person
 * acts on.
 *
 * At the left, what the document IS: its status in the language being edited,
 * its save state, and the language code when that language is not the default.
 * At the right, what can be DONE, in one row and one order: a feature's
 * toolbar controls, History, the languages control, the one main button
 * (whose menu holds saving, scheduling, the preview and the ways into the
 * document's other views, such as "Open in builder"), the one secondary step
 * where the reviewer may ask for changes, More, and the panel toggle at the
 * far end.
 *
 * The title is not here. It is the first thing in the editor's column, under
 * the bar and its banners, so no action ever takes its width; and the way back
 * to the list is the top bar's trail, so the bar draws none of its own.
 *
 * The entry and Single editors both draw this, and differ only by what they
 * pass: one bar, one set of rules for when each control shows.
 *
 * @module components/features/entries/EntryForm/DocumentBar
 */

import { Button } from "@nextlyhq/ui";
import type { FieldConfig } from "nextly/config";
import type { JSX } from "react";
import { useState } from "react";
import { useFormContext } from "react-hook-form";

import { useHistoryAddress } from "@admin/components/features/versions/history-address";
import { useHistoryOffered } from "@admin/components/features/versions/history-offered";
import { LazyVersionHistorySheet } from "@admin/components/features/versions/LazyVersionHistorySheet";
import { PastVersionActions } from "@admin/components/features/versions/PastVersionActions";
import { useVersionActions } from "@admin/components/features/versions/version-actions";
import {
  Globe,
  History,
  PanelRight,
  PanelRightClose,
} from "@admin/components/icons";
import { barFolds } from "@admin/components/layout/header/bar-fold";
import { DOCUMENT_ACTIONS_ATTRIBUTE } from "@admin/components/layout/header/HeaderTrail";
import {
  TopBarPlace,
  useInTopBar,
  useTopBarWidth,
} from "@admin/components/layout/header/TopBarPlaces";
import { useCan } from "@admin/hooks/useCan";
import { useLocalization } from "@admin/hooks/useLocalization";
import { navigateTo } from "@admin/lib/navigation";
import type { WayIn } from "@admin/lib/navigation/document-address";
import { useViewsToOpenIn } from "@admin/lib/navigation/useDocumentAddress";
import { cn } from "@admin/lib/utils";
import type { PreviewLinkDocument } from "@admin/services/previewLinkApi";

import { useEntryLocale } from "../EntryLocaleContext";
import { SharePreviewPopover } from "../PreviewShare/SharePreviewPopover";
import { translationCounts } from "../translation-meta";

import {
  BAR_CONTROLS_GAP,
  BAR_ICON_CONTROL,
  PANEL_TOGGLE_RULE,
} from "./bar-controls";
import { actionsAt } from "./document-actions";
import { useDocumentBarHeight } from "./document-bar-height";
import type { DocumentPanelMode } from "./document-panel-mode";
import {
  DocumentActionBar,
  WIDE_ONLY,
  type NarrowMenuItem,
} from "./DocumentActionBar";
import { useHostedDocumentActions } from "./DocumentActionsContext";
import { DOCUMENT_PANEL_TOGGLE_ATTRIBUTE } from "./DocumentSidePanel";
import { DocumentStatusLive } from "./DocumentStatusLive";
import { DocumentStatusPill } from "./DocumentStatusPill";
import { STATE_COMPACT_ATTRIBUTE } from "./narrow-bar";
import { previewChoices, type PreviewActionsProps } from "./PreviewActions";
import { SaveStateIndicator } from "./SaveStateIndicator";
import { useBarShowsPill } from "./title-in-view";
import { TOOLBAR_CONTAINER, ToolbarLabel } from "./toolbar-density";
import type { EntryData, EntryFormMode } from "./useEntryForm";

/**
 * The bar's one-row height: 3.25rem is 52px. A bar that wraps to a second row
 * is taller, and the bar measures and publishes its real height
 * (`useDocumentBarHeight`) for the document panel, which sticks under it.
 */
const DOCUMENT_BAR_MIN_HEIGHT = "min-h-13";

export interface DocumentBarProps {
  /** Form mode — create mode offers no history, menu or panel toggle. */
  mode: EntryFormMode;
  /** Whether the form is currently submitting. Disables buttons + spinner. */
  isSubmitting?: boolean;
  /**
   * The editor's WHOLE unsaved-work state — form dirtiness plus state a
   * field holds outside the form (the page builder commits on exit). The
   * restore confirmation must reflect both: restoring replaces the live
   * document, and the refresh that follows discards work in either place.
   */
  hasUnsavedWork?: boolean;
  /**
   * Whether recording is possible for this document at all. False for an entry
   * that has never been saved, which has no id for the endpoint to address.
   */
  autosaveEnabled?: boolean;
  /** When the server last stored a recovery point, by the server's clock. */
  autosaveLastSavedAt?: Date | null;
  /**
   * When a recovery point NEWER than the stored document was made, while it is
   * still on offer. Its edits live in the recovery point only, so the save
   * indicator says the work is not stored, whatever the form says.
   */
  pendingRecoveryAt?: Date | null;
  /** Entry data; needed for the history panel's address and the live region. */
  entry?: EntryData | null;
  /** Collection or Single slug. */
  collectionSlug: string;
  /** Whether the entity is localized. Forwarded to the version-history panel as
   *  the authoritative signal for its locale filter (shared writes can produce
   *  null-locale versions, so the rows alone are not conclusive). */
  localized?: boolean;

  /**
   * Whether the document has the Draft/Published lifecycle, which decides
   * whether there is a status to show.
   */
  hasStatus?: boolean;
  /**
   * The document's status in the language being edited, and whether a
   * published document has a working draft pending. Read by the status pill;
   * absent means there is no status to show.
   */
  documentStatus?: { status: string; hasWorkingDraft: boolean } | undefined;

  /* Preview. Independent actions drawn as rows of the main button's menu —
     see `previewChoices`, which lists those that are available and none when
     neither is. */

  /** Whether a preview URL can be built for this entry. */
  isPreviewAvailable?: boolean;
  /** Opens the preview using the editor's own session. May be asynchronous. */
  onPreview?: () => void | Promise<void>;
  /**
   * What this entry's preview is called, where it is not called "Preview".
   * Names both the open-in-a-tab action and the pane toggle, which are one
   * thing to an author.
   */
  previewLabel?: string;
  /**
   * Opens and closes the preview PANE, a different action from opening the
   * preview in a tab. Absent means the surface offers no pane at all.
   */
  onTogglePreviewPane?: () => void;
  /** Whether that pane is currently open, for the control's pressed state. */
  previewPaneOpen?: boolean;
  /**
   * Whether there is a saved document for a link to name. Deliberately not
   * ANDed with `update-{slug}`: the mint endpoint authorizes against the
   * collection's real access rules, which the flat permission list may not
   * carry.
   */
  isLinkAvailable?: boolean;
  /**
   * The document a shared link names. Absent means nothing can be shared yet:
   * an unsaved entry has no id to name.
   */
  shareDocument?: PreviewLinkDocument;

  /**
   * Resource scope for the history panel's address.
   *
   * @default "collection"
   */
  scope?: "collection" | "single";
  /**
   * Whether a colleague's claim withholds writing, which withholds restoring a
   * past version as it withholds every other write.
   */
  documentLocked?: boolean;
  /**
   * Whether the server refuses every write to the document whoever asks (its
   * collection or Single was removed from code): the history panel offers no
   * restore and no version naming, whatever the user's permissions.
   */
  writesRefused?: boolean;

  /** Whether the document panel is out of the way (folded, or not opened). */
  isRailCollapsed?: boolean;
  /** Shows or hides the document panel. Absent, no toggle is drawn. */
  onToggleRail?: () => void;
  /**
   * How the document panel sits at the editor's width (`document-panel-mode`).
   * As a sheet, on a phone, History, the preview and the panel toggle fold
   * into the document's menu as rows, so the bar keeps to one row.
   *
   * @default "docked"
   */
  panelMode?: DocumentPanelMode;
  /**
   * Plugin-contributed toolbar controls, rendered first in the bar's action
   * group. Kept as an opaque node so the bar stays plugin-agnostic — the
   * caller builds it from `entryFormToolbarSlot`.
   */
  toolbarSlot?: React.ReactNode;
  /**
   * The document's languages control, drawn right after History. Drawn only
   * where the site has two languages or more: a one-language site shows no
   * language control at all. Kept as an opaque node so the bar owns where it
   * sits and the languages feature owns what it is.
   */
  languagesControl?: React.ReactNode;
  /**
   * Current schema fields, used to render a stored version in the history
   * panel. Absent means the caller cannot show history, so the control hides.
   */
  historyFields?: FieldConfig[];
  /**
   * Whether this entity captures versions. Undefined means the caller could not
   * determine it, in which case the control is still offered and the panel
   * reports honestly.
   */
  historyEnabled?: boolean;
  /** How many versions the entity keeps, which the history states. */
  historyRetention?: number | false;
  /**
   * Whether the entity has the Draft/Published lifecycle, which decides what
   * the history pins as published and as the current draft.
   */
  historyLifecycle?: boolean;
}

export function DocumentBar(props: DocumentBarProps): JSX.Element | null {
  const {
    mode,
    autosaveEnabled = false,
    autosaveLastSavedAt = null,
    pendingRecoveryAt = null,
    entry,
    collectionSlug,
    hasStatus = false,
    documentStatus,
    toolbarSlot,
  } = props;
  const form = useFormContext();
  // The share popover, opened by the preview control on a wide screen and by
  // the document menu's row on a narrow one.
  const [shareOpen, setShareOpen] = useState(false);
  const entryLocale = useEntryLocale();
  // The document's actions and what each runs, decided once by the editor
  // hosting the form (`DocumentActionsHost`) for every surface that offers
  // one; this bar draws them.
  const documentActions = useHostedDocumentActions();

  // Read before anything returns early, and the address opens history only
  // when it is offered, so a link naming it on a document without it opens
  // nothing.
  const historyOffered = useHistoryOffered(collectionSlug, {
    mode: props.mode,
    documentId: props.entry?.id,
    fields: props.historyFields,
    enabled: props.historyEnabled,
  });
  const { open: historyOpen, setOpen: setHistoryOpen } =
    useHistoryAddress(historyOffered);
  // Its real height, for the panel that sticks under it. Called before the
  // early return below, as every hook is.
  const measureBar = useDocumentBarHeight();
  // Inside the admin's shell the document's controls are drawn in its one top
  // bar; a bar of the document's own is drawn only where there is no shell.
  const inTopBar = useInTopBar();

  if (!form) {
    return null;
  }

  // The bar's content, drawn in the admin's one top bar inside the shell, or
  // in a bar of its own where there is no shell (a page rendered alone).
  const content = (
    <>
      <DocumentBarState
        mode={mode}
        hasStatus={hasStatus}
        documentStatus={documentStatus}
        languageCode={
          entryLocale.isNonDefaultLocale ? entryLocale.locale : undefined
        }
        saveState={
          <SaveStateIndicator
            saveState={documentActions.saveState}
            recovery={{
              enabled: autosaveEnabled,
              storedAt: autosaveLastSavedAt,
              pendingOfferAt: pendingRecoveryAt,
            }}
            // The indicator reserves the width of its widest state so that
            // nothing after it moves as the state changes. On a bar as
            // narrow as the one where the preview's and History's words
            // step aside, that reserve is width the actions need, and kept
            // it wraps the bar onto a second row, so there it takes only
            // what it shows.
            className="@max-[51rem]/toolbar:min-w-0"
          />
        }
      />

      {/* Every action, right-aligned, in the bar's one order: a feature's
        controls, the ways into its views, History, Preview, the document's
        own verbs, then the panel toggle at the far end.

        On a phone (the panel's sheet mode) History, the preview and the
        panel toggle fold into the document's menu as rows, so the actions
        stay one row. The group also wraps inside itself, never past
        the editor's edge: a preview pane can narrow the editor on a wide
        screen, and a feature's contributed controls, which this cannot size,
        must never push the bar's own off it. */}
      <div
        className={cn(
          // Positioned, for the share popover's anchor at its end
          // (`ShareAnchor`), which takes no place among the controls.
          "relative ml-auto flex min-w-0 max-w-full items-center justify-end",
          BAR_CONTROLS_GAP,
          // The admin's bar is one row tall, so there the controls give up
          // their words rather than wrap.
          inTopBar ? "flex-nowrap" : "flex-wrap"
        )}
        // Marks the controls in the admin's bar, whose way back is then its
        // icon alone on a phone, so the controls have the room they need.
        {...(inTopBar ? { [DOCUMENT_ACTIONS_ATTRIBUTE]: "" } : {})}
      >
        {/* What a feature contributes, such as a takeover's mode switch:
          first, so the document's own verbs keep their place at the end. It
          stays while a past version is on screen, showing that version's
          own mode. */}
        {toolbarSlot}
        <DocumentBarActions
          {...props}
          historyOffered={historyOffered}
          historyOpen={historyOpen}
          onOpenHistory={() => setHistoryOpen(true)}
          documentActions={documentActions}
          shareOpen={shareOpen}
          onShareOpenChange={setShareOpen}
        />
      </div>
      <DocumentBarLive
        saveState={documentActions.saveState}
        pendingRecovery={pendingRecoveryAt !== null}
        entry={entry}
        localized={props.localized === true}
      />

      {/* Mounted at the bar's root so the panel survives whichever set of
          actions is drawn. */}
      {props.historyFields && entry?.id ? (
        <DocumentBarHistory
          {...props}
          entryId={String(entry.id)}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          liveStatus={documentActions.effectiveStatus}
          editingLocale={entryLocale.locale}
        />
      ) : null}
    </>
  );

  if (inTopBar) {
    return (
      <TopBarPlace name="end">
        {/* After the trail, set apart from it; the document's state, then its
            actions at the bar's right end, on the bar's one row. The bar is
            the toolbar container these controls size themselves against. */}
        <div
          data-testid="document-bar"
          className="flex min-w-0 flex-1 flex-nowrap items-center gap-x-3"
        >
          <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
          {content}
        </div>
      </TopBarPlace>
    );
  }

  return (
    <div
      ref={measureBar}
      data-testid="document-bar"
      className={cn(
        TOOLBAR_CONTAINER,
        // Sticky at the top of the editor's scroll area, above the panel
        // (which sticks under it) and above every field.
        "sticky top-0 z-30 border-b border-border bg-background"
      )}
    >
      <div
        className={cn(
          DOCUMENT_BAR_MIN_HEIGHT,
          "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 @lg/toolbar:px-6"
        )}
      >
        {content}
      </div>
    </div>
  );
}

/**
 * Whether History, the preview and the panel toggle are menu rows rather than
 * buttons: on a phone (the panel's sheet mode), and in an admin bar too narrow
 * for every control on one row beside a trail (`bar-fold`), decided by the
 * bar's own width, as the editor's outline decides it, before the first paint.
 */
function useFoldedIntoMenu(panelMode: DocumentPanelMode | undefined): boolean {
  const barWidth = useTopBarWidth();
  if (panelMode === "sheet") return true;
  return barFolds(barWidth);
}

/**
 * The bar's actions after a feature's controls, in one row: History, the
 * languages control, then either the live document's one main button (its
 * menu holding saving, scheduling, the preview and the document's other
 * views), its one secondary step and More, or, while a past version is on
 * screen, that version's own actions; then the panel toggle, and the anchor
 * the share popover hangs from.
 */
function DocumentBarActions({
  historyOffered,
  historyOpen,
  onOpenHistory,
  documentActions,
  shareOpen,
  onShareOpenChange,
  ...props
}: DocumentBarProps & {
  historyOffered: boolean;
  historyOpen: boolean;
  onOpenHistory: () => void;
  documentActions: HostedActions;
  shareOpen: boolean;
  onShareOpenChange: (open: boolean) => void;
}) {
  const pending = props.isSubmitting === true;
  // On a phone, History, the preview and the panel toggle are menu rows.
  const folded = useFoldedIntoMenu(props.panelMode);
  const panel = panelToggleFor(props, historyOpen);
  // What the version on screen offers in place of the document's own verbs.
  // A colleague's claim or a submit in flight withholds restoring, as it
  // withholds every other write.
  const versionActions = useVersionActions(
    props.documentLocked === true || pending
  );
  // What the preview control is given, once: the control draws from it on a
  // wide screen, and the menu lists the same choices on a narrow one.
  const previewProps = previewPropsFor(props, () => onShareOpenChange(true));
  const viewsToOpenIn = useBarViewsToOpenIn(props);
  const languagesShown = useLanguagesControlShown(props.languagesControl);
  return (
    <>
      {/* A button at every width, pressed while history is open: on a narrow
          bar it keeps only its icon rather than folding into a menu, so the
          person always sees which state the document is in. */}
      {historyOffered ? (
        <HistoryButton
          open={historyOpen}
          onOpen={onOpenHistory}
          iconOnly={folded}
          besideLanguages={languagesShown}
        />
      ) : null}
      {languagesShown ? props.languagesControl : null}
      {versionActions ? (
        <VersionOnScreenActions
          versionActions={versionActions}
          documentActions={documentActions}
          pending={pending}
        />
      ) : (
        <DocumentVerbs
          documentActions={documentActions}
          pending={pending}
          mainMenuItems={mainMenuItemsFor({ viewsToOpenIn, previewProps })}
          narrowItems={narrowItemsFor({ folded, panel })}
          panelMode={props.panelMode}
        />
      )}
      {panel && !folded ? (
        <PanelToggle collapsed={panel.collapsed} onToggle={panel.toggle} />
      ) : null}
      <ShareAnchor
        document={props.shareDocument}
        open={shareOpen}
        onOpenChange={onShareOpenChange}
      />
    </>
  );
}

/**
 * The panel toggle the bar offers: outside create mode (no handler is given
 * there), and not while history is open, which takes the panel's place.
 */
function panelToggleFor(
  props: DocumentBarProps,
  historyOpen: boolean
): { collapsed: boolean; toggle: () => void } | undefined {
  if (!props.onToggleRail || historyOpen) return undefined;
  return {
    collapsed: props.isRailCollapsed === true,
    toggle: props.onToggleRail,
  };
}

/**
 * What the share popover hangs from: the end of the bar's row, which stays on
 * screen at every width, unlike the preview control that folds into the
 * document menu on a phone.
 */
function ShareAnchor({
  document,
  open,
  onOpenChange,
}: {
  document: PreviewLinkDocument | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (document === undefined) return null;
  return (
    <SharePreviewPopover
      document={document}
      open={open}
      onOpenChange={onOpenChange}
    >
      {/* Out of the row's flow, at its bottom right corner: a point with
          no width still took a gap after the last control, which left the
          bar's controls short of its right end, where the editor's outline
          draws them. */}
      <span className="absolute right-0 bottom-0 h-0 w-0" aria-hidden="true" />
    </SharePreviewPopover>
  );
}

/** What the preview control is given, from the bar's props. */
function previewPropsFor(
  props: DocumentBarProps,
  openShare: () => void
): PreviewActionsProps {
  const { onPreview, previewLabel, onTogglePreviewPane } = props;
  return {
    isPreviewAvailable: props.isPreviewAvailable === true,
    ...(onPreview === undefined ? {} : { onPreview }),
    ...(previewLabel === undefined ? {} : { previewLabel }),
    ...(onTogglePreviewPane === undefined ? {} : { onTogglePreviewPane }),
    previewPaneOpen: props.previewPaneOpen === true,
    isLinkAvailable: props.isLinkAvailable === true,
    ...(props.shareDocument === undefined ? {} : { onShareLink: openShare }),
    disabled: props.isSubmitting === true,
  };
}

/**
 * The views the document, open here as its form, may be opened in, as the bar
 * offers them beside History: worded by each view, by the admin's one rule. A
 * Single is offered them as a collection's entry is. None while creating,
 * which has no saved entry to open.
 */
function useBarViewsToOpenIn(props: DocumentBarProps): WayIn[] {
  const viewsToOpenIn = useViewsToOpenIn();
  const entryLocale = useEntryLocale();
  const id = props.entry?.id;
  if (props.mode !== "edit") return [];
  // A view edits the default language only, so the rule offers none in
  // another one.
  const options = entryLocale.isNonDefaultLocale
    ? { locale: entryLocale.locale }
    : {};
  if (props.scope === "single") {
    return viewsToOpenIn(
      { kind: "single", slug: props.collectionSlug },
      options
    );
  }
  return id == null
    ? []
    : viewsToOpenIn(
        { kind: "collection", slug: props.collectionSlug, id: String(id) },
        options
      );
}

/**
 * The bar's own rows on the main button's menu, at every width: the preview's
 * choices (the pane, a new tab, a share link), then the ways into the
 * document's other views ("Open in builder"). They are destinations beside
 * the main act, so they sit with it rather than as buttons of their own.
 */
function mainMenuItemsFor({
  viewsToOpenIn,
  previewProps,
}: {
  viewsToOpenIn: readonly WayIn[];
  previewProps: PreviewActionsProps;
}): NarrowMenuItem[] {
  return [
    ...previewChoices(previewProps).map(choice => ({
      id: `preview-${choice.id}`,
      label: choice.label,
      onSelect: choice.run,
      disabled: choice.disabled,
    })),
    ...viewsToOpenIn.map((way, index) => ({
      id: `open-in-view-${index}`,
      label: way.label,
      href: way.address,
      onSelect: () => navigateTo(way.address),
    })),
  ];
}

/**
 * The panel toggle as a row of More, for an editor too narrow to keep it
 * beside the document's verbs (`folded`; none otherwise).
 */
function narrowItemsFor({
  folded,
  panel,
}: {
  folded: boolean;
  panel: { collapsed: boolean; toggle: () => void } | undefined;
}): NarrowMenuItem[] {
  if (!folded) return [];
  return [
    ...(panel
      ? [
          {
            id: "panel",
            label: panelToggleLabel(panel.collapsed),
            onSelect: panel.toggle,
            togglesPanel: true,
          },
        ]
      : []),
  ];
}

/** What the panel toggle is called, as a button and as a menu row. */
function panelToggleLabel(collapsed: boolean): string {
  return collapsed ? "Show document panel" : "Hide document panel";
}

function HistoryButton({
  open,
  onOpen,
  iconOnly,
  besideLanguages,
}: {
  open: boolean;
  onOpen: () => void;
  /** Whether the bar is too narrow for its word, which it then only speaks. */
  iconOnly: boolean;
  /** Whether the languages control sits beside it, which widens the cluster its word fits in. */
  besideLanguages: boolean;
}) {
  return (
    <Button
      type="button"
      variant={open ? "secondary" : "outline"}
      size="sm"
      className="gap-1.5"
      // Pressed while history is open, so the control says which state the
      // document is in as well as offering to change it.
      aria-pressed={open}
      onClick={onOpen}
      // Named for a pointer once its word has stepped aside for the icon.
      title="History"
    >
      <History className="h-4 w-4" aria-hidden="true" />
      {/* A supporting action, so its word gives way on a narrow bar: with
          history open beside the editor the bar is narrow, and the version's
          own actions need the room. */}
      {iconOnly ? (
        <span className="sr-only">History</span>
      ) : (
        <ToolbarLabel
          priority={besideLanguages ? "cluster-with-languages" : "cluster"}
        >
          History
        </ToolbarLabel>
      )}
    </Button>
  );
}

/**
 * Whether the document's languages control is drawn: there is one, and the site
 * has two languages or more. It sits right after History, and History's word
 * reads the same answer to know how wide its cluster is.
 */
function useLanguagesControlShown(control: React.ReactNode): boolean {
  const { locales } = useLocalization();
  return control !== undefined && control !== null && locales.length >= 2;
}

type HostedActions = ReturnType<typeof useHostedDocumentActions>;

/**
 * While a past version is on screen, its own actions take the document's
 * place: Compare, Back to current, and Restore… where the primary action
 * sits. Save and
 * Publish act on the LIVE document, which is not what is being read, so they
 * are replaced rather than greyed. On a phone these two sit in the bar at the
 * bottom instead, under the thumb.
 */
function VersionOnScreenActions({
  versionActions,
  documentActions,
  pending,
}: {
  versionActions: NonNullable<ReturnType<typeof useVersionActions>>;
  documentActions: HostedActions;
  pending: boolean;
}) {
  return (
    <>
      {/* The version's own actions: Compare, Back to current, and Restore…
          where the primary action sits; the confirmation that follows says
          what happens to the live document. */}
      <PastVersionActions
        versionActions={versionActions}
        buttonClassName={WIDE_ONLY}
      />
      {/* The menu stays, with only its own rows: View API response reads what
        the server returns and is most useful while reading a version; each
        writing row carries the model's reason it is held. The primary and
        toolbar verbs are what the version's actions above replace. */}
      <DocumentActionBar
        actions={actionsAt(documentActions.actions, "menu")}
        bindings={documentActions.bindings}
        pending={pending}
      />
    </>
  );
}

/**
 * The live document's verbs: the one secondary step where there is one, the
 * main button with its menu, and More, each drawn where the model said it
 * belongs. The preview's choices and the ways into the document's views are
 * rows of the main button's menu: checking how something reads is part of
 * deciding to publish it. They follow the submit buttons' `disabled`:
 * minting a link and opening a preview both act on what is already saved, so
 * a submit in flight is a race with them.
 */
function DocumentVerbs({
  documentActions,
  pending,
  mainMenuItems,
  narrowItems,
  panelMode,
}: {
  documentActions: HostedActions;
  pending: boolean;
  mainMenuItems: NarrowMenuItem[];
  narrowItems: NarrowMenuItem[];
  /** Where a held Publish's "Ready to publish?" opens, by the editor's width. */
  panelMode: DocumentPanelMode | undefined;
}) {
  return (
    <DocumentActionBar
      actions={documentActions.actions}
      bindings={documentActions.bindings}
      pending={pending}
      mainMenuItems={mainMenuItems}
      narrowItems={narrowItems}
      {...(panelMode === undefined ? {} : { panelMode })}
    />
  );
}

/**
 * The panel toggle, at the far end after a thin divider. On a phone it is a
 * row of the document's menu instead.
 *
 * Named for what it will do, and `aria-expanded` for whether the panel is
 * open, which a screen reader says beside the name.
 */
function PanelToggle({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const label = panelToggleLabel(collapsed);
  return (
    <>
      <span className={PANEL_TOGGLE_RULE} aria-hidden="true" />
      <Button
        type="button"
        {...BAR_ICON_CONTROL}
        onClick={onToggle}
        aria-label={label}
        title={label}
        aria-expanded={!collapsed}
        {...{ [DOCUMENT_PANEL_TOGGLE_ATTRIBUTE]: "" }}
      >
        {collapsed ? (
          <PanelRightClose className="h-4 w-4" />
        ) : (
          <PanelRight className="h-4 w-4" />
        )}
      </Button>
    </>
  );
}

/**
 * The spoken half of the save state. Rendered unconditionally, because a live
 * region has to be PRESENT BEFORE the text it will announce changes: mounting
 * a region and populating it in the same commit is not reliably announced.
 */
function DocumentBarLive({
  saveState,
  pendingRecovery,
  entry,
  localized,
}: {
  saveState: HostedActions["saveState"];
  pendingRecovery: boolean;
  entry: EntryData | null | undefined;
  /** Whether the collection or Single is translated. */
  localized: boolean;
}) {
  const { locales } = useLocalization();
  // Present when the entry was fetched with `?translation-status=1`; undefined
  // otherwise, which the region treats as "nothing to report" rather than as
  // zero progress.
  const entryTranslations = entry?._translations as
    | Record<string, { translated: boolean; status?: string }>
    | undefined;
  const counts = translationCounts(
    entryTranslations,
    locales.map(l => l.code)
  );
  // A language count only for a translated collection or Single. Translation
  // metadata on the entry does not settle that on its own, and a count on a
  // document that is not translated tells a screen-reader user about languages
  // it does not have.
  const announceCount = localized && entryTranslations !== undefined;
  return (
    <DocumentStatusLive
      saveState={saveState}
      pendingRecovery={pendingRecovery}
      {...(announceCount
        ? { translatedCount: counts.translated, localeCount: counts.total }
        : {})}
    />
  );
}

/** The version history panel, addressed by the document it belongs to. */
function DocumentBarHistory({
  entryId,
  open,
  onOpenChange,
  liveStatus,
  editingLocale,
  ...props
}: DocumentBarProps & {
  entryId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  liveStatus: HostedActions["effectiveStatus"];
  editingLocale: string | undefined;
}) {
  const { defaultLocale } = useLocalization();
  // Both collections and singles authorize a document write as `update-{slug}`.
  const canUpdateDocument = useCan(`update-${props.collectionSlug}`);
  const busy = props.documentLocked === true || props.isSubmitting === true;
  return (
    <LazyVersionHistorySheet
      open={open}
      onOpenChange={onOpenChange}
      scope={
        props.scope === "single"
          ? { kind: "single", slug: props.collectionSlug, documentId: entryId }
          : { kind: "collection", slug: props.collectionSlug, entryId }
      }
      // Authoritative localized signal for the panel's locale filter.
      entityLocalized={props.localized}
      // Restore reuses the ordinary edit permission, so a caller who may only
      // read history is not offered a write that would be refused. Naming a
      // version rides the same answer, so a removed entity's history offers
      // neither.
      canRestore={canUpdateDocument && props.writesRefused !== true}
      // Nor is a version it shows marked seen: that mark is a write too.
      writesRefused={props.writesRefused === true}
      // The restore's confirmation must disclose what happens to unsaved work
      // in the live editor — the WHOLE unsaved-work state, not just form
      // dirtiness: state a field holds outside the form is lost the same way.
      liveDirty={props.hasUnsavedWork === true}
      // A claim arriving while the confirmation is open: the trigger removes
      // itself, and the open dialog must refuse as well.
      restoreRefused={busy}
      // The live document's status, which is what a restore changes — the
      // selected version's own status describes the past.
      liveStatus={liveStatus}
      lifecycle={props.historyLifecycle === true}
      editingLocale={editingLocale ?? defaultLocale ?? null}
      {...(props.historyRetention !== undefined
        ? { retention: props.historyRetention }
        : {})}
    />
  );
}

/**
 * The language code as the bar draws it: small, boxed and in capitals, beside
 * the status, both for the language being edited and, on a phone, the language
 * a new document starts in.
 */
const LANGUAGE_CODE_CHIP =
  "rounded border border-border px-1.5 font-mono text-[11px] uppercase text-muted-foreground";

/**
 * Below this bar width the words "Creating in English" give way to the
 * language's code. 30rem is a phone's bar: there, the status pill, Save draft
 * and the primary action leave too little room for the words, and keeping
 * them would wrap the sticky bar onto a second row.
 */
const CREATING_IN_WORDS = "@max-[30rem]/toolbar:sr-only";
const CREATING_IN_CODE = "hidden @max-[30rem]/toolbar:inline";
const CREATING_IN_ICON = "@max-[30rem]/toolbar:hidden";

/**
 * The bar's left group: where the document stands. The status pill, then the
 * save state, then the language code off the default language; and while a
 * document is being created in a localized site, the language it is being
 * created in, since it has no translations yet to switch between.
 *
 * Never narrower than what it holds (no `min-w-0`): where the actions leave it
 * too little room, the row wraps rather than letting the actions draw over the
 * status.
 */
function DocumentBarState({
  mode,
  hasStatus,
  documentStatus,
  languageCode,
  saveState,
}: {
  mode: EntryFormMode;
  hasStatus: boolean;
  documentStatus: DocumentBarProps["documentStatus"];
  languageCode: string | undefined;
  saveState: React.ReactNode;
}) {
  // Each part decides its own case and draws nothing where it does not apply.
  // In the admin's top bar, which is one row tall, the parts stay on that row.
  const inTopBar = useInTopBar();
  return (
    <div
      className={cn(
        "flex flex-1 items-center gap-x-3 gap-y-1 text-[13px] leading-[18px] text-muted-foreground",
        inTopBar ? "min-w-0 flex-nowrap @max-lg/toolbar:gap-x-2" : "flex-wrap"
      )}
      // In the one-row bar each part draws its words only where there is
      // room for them beside the verbs.
      {...(inTopBar ? { [STATE_COMPACT_ATTRIBUTE]: "" } : {})}
    >
      <BarStatusPill documentStatus={hasStatus ? documentStatus : undefined} />
      {saveState}
      <EditingLanguageChip code={languageCode} />
      <CreatingInLanguageNote mode={mode} />
    </div>
  );
}

/**
 * The status pill, where the document has a status to show, and only while
 * the title's own pill is out of view (`title-in-view`), so it shows once.
 */
function BarStatusPill({
  documentStatus,
}: {
  documentStatus: DocumentBarProps["documentStatus"];
}) {
  const shown = useBarShowsPill();
  if (!documentStatus || !shown) return null;
  return (
    <DocumentStatusPill
      status={documentStatus.status}
      hasWorkingDraft={documentStatus.hasWorkingDraft}
    />
  );
}

/**
 * The code of the language being edited, titled with its name. Absent on the
 * default language.
 */
function EditingLanguageChip({ code }: { code: string | undefined }) {
  const { getLocale } = useLocalization();
  if (!code) return null;
  return (
    <span
      className={LANGUAGE_CODE_CHIP}
      title={`Editing ${getLocale(code)?.label ?? code}`}
    >
      {code}
    </span>
  );
}

/**
 * The language a new document is being created in, on a site with two
 * languages or more only: it has no translations yet to switch between. A
 * one-language site speaks no language words.
 */
function CreatingInLanguageNote({ mode }: { mode: EntryFormMode }) {
  const { enabled, locales, defaultLocale, getLocale } = useLocalization();
  if (!enabled || locales.length < 2 || mode !== "create") return null;
  return (
    <CreatingInLanguage
      code={defaultLocale}
      label={getLocale(defaultLocale)?.label ?? defaultLocale}
    />
  );
}

/**
 * Which language a new document starts in, said as fully as the bar has room
 * for: the whole sentence on a wide bar, "Creating in English" on a narrower
 * one, and the language's code on a phone, so the sticky bar stays one row.
 * A screen reader hears the whole sentence at every width, and a pointer finds
 * it in the tooltip.
 */
function CreatingInLanguage({ code, label }: { code: string; label: string }) {
  const explanation = "— other languages can be added after the first save";
  return (
    <span
      data-testid="document-bar-creating-in"
      className="inline-flex items-center gap-1.5 text-xs"
      title={`Creating in ${label} ${explanation}`}
    >
      <Globe
        className={cn("h-3.5 w-3.5 shrink-0", CREATING_IN_ICON)}
        aria-hidden="true"
      />
      <span className={CREATING_IN_WORDS}>Creating in {label}</span>
      {/* The same width at which the preview's and History's words step
          aside: the explanation is the first thing the bar gives up. */}
      <ToolbarLabel priority="secondary"> {explanation}</ToolbarLabel>
      <span
        className={cn(LANGUAGE_CODE_CHIP, CREATING_IN_CODE)}
        aria-hidden="true"
      >
        {code}
      </span>
    </span>
  );
}
