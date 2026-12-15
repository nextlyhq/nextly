/**
 * Entry Form Component
 *
 * Main entry form component that orchestrates all form parts:
 * - useEntryForm hook for state management
 * - EntryFormProvider for form context
 * - DocumentTrail for the editor's place in the admin's top bar
 * - DocumentBar for the status, save state, actions, menu and rail toggle
 * - DocumentBanners for the document's banners under the bar, in one order
 * - DocumentTitleBlock for the title and, on an entry, the slug under it
 * - EntryMetaStrip for the document id where the panel is not on screen
 * - EntryFormContent for field rendering (Builder-defined fields only)
 * - EntryFormSidebar for the document panel's sections, framed docked,
 *   floating or as a sheet by DocumentSidePanel
 *
 * Supports both standalone (page) and embedded (modal) modes.
 *
 * @module components/entries/EntryForm/EntryForm
 * @since 1.0.0
 */

import type { JSX, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  autosaveEnabledFor,
  autosaveIntervalFrom,
} from "@admin/components/features/versions/autosave-interval";
import { DocumentHistoryContext } from "@admin/components/features/versions/document-history-context";
import {
  historyEnabledFrom,
  historyRetentionFrom,
} from "@admin/components/features/versions/history-enabled";
import { useEditorRestoreSurface } from "@admin/components/features/versions/useEditorRestoreSurface";
import { PREVIOUS_VERSION } from "@admin/components/features/versions/version-search-params";
import { versionsHref } from "@admin/components/features/versions/versions-href";
import {
  mayRecordRecovery,
  useViewedVersion,
  writeActionsHeld,
  ViewedVersionBody,
  versionAwareToolbarSlots,
} from "@admin/components/features/versions/viewed-version-host";
import { CONTENT_MEASURE_LENGTH } from "@admin/components/layout/content-measure";
import { useEditorRevealHold } from "@admin/components/shared/loading-frame/delayed-reveal";
import { toast } from "@admin/components/ui";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import type { DocumentLatest } from "@admin/hooks/queries/useStoredReferences";
import { useAutosaveRecovery } from "@admin/hooks/useAutosaveRecovery";
import { useAutoSlug } from "@admin/hooks/useAutoSlug";
import { useCan } from "@admin/hooks/useCan";
import { useCanRequest } from "@admin/hooks/useCanRequest";
import {
  autosaveScopeFor,
  documentRecordingKey,
  useDocumentAutosave,
} from "@admin/hooks/useDocumentAutosave";
import { documentApiAddress } from "@admin/hooks/useEntryJSON";
import { previewMessage, useEntryPreview } from "@admin/hooks/useEntryPreview";
import { useLocalization } from "@admin/hooks/useLocalization";
import { useTakeoverLayout } from "@admin/hooks/useTakeoverLayout";
import { editsOffered, useUpdateAnswer } from "@admin/hooks/useUpdateAnswer";
import { conditionFieldNames } from "@admin/lib/builder/takeoverLayout";
import { collectionSingularLabel } from "@admin/lib/collection-label";
import {
  versionForLanguage,
  type ShownCopy,
  type ShownCopyHandle,
} from "@admin/lib/document-version";
import { readsHeldDraft } from "@admin/lib/held-draft";
import { FieldTypeCompanions } from "@admin/lib/plugins/field-type-companions";
import { cn } from "@admin/lib/utils";
import { entryApi } from "@admin/services/entryApi";
import type { PreviewLinkDocument } from "@admin/services/previewLinkApi";

import {
  DocumentLanguagesButton,
  type DocumentLanguagesButtonProps,
} from "../../languages-menu/DocumentLanguagesButton";
import { DocumentLanguagesScope } from "../../languages-menu/DocumentLanguagesScope";
import { CopyFromLanguageScope } from "../CopyFromLanguageScope";
import { collectionSourceFetcher } from "../entry-locale-source";
import { EntryLocaleProvider } from "../EntryLocaleContext";
import { PreviewPanes } from "../PreviewMode/PreviewPanes";
import { previewRevisionOf } from "../PreviewMode/previewRevision";
import { smartPublishHandler } from "../publish-parts/smart-publish-handler";
import type { SmartPublish } from "../publish-parts/useSmartPublish";
import { isRemovedFromCode } from "../removed-from-code-notice";
import { RemovedFromCodeNotice } from "../RemovedFromCodeNotice";
import { RemovedStageNote } from "../review/RemovedStageNote";
import { storedStampOf } from "../review/review-words";
import { ReviewChanges } from "../review/ReviewChanges";
import { ReviewStatusLine } from "../review/ReviewStatusLine";
import { StepRefusalNote } from "../review/StepRefusalNote";
import { useEditorReview } from "../review/useEditorReview";
import { TranslationPanes } from "../TranslationMode/TranslationPanes";
import { useTranslationSource } from "../TranslationMode/useTranslationSource";
import { useEntryLocaleContext } from "../useEntryLocaleContext";

import { HISTORY_REASON } from "./document-actions";
import { pluginDocumentLock } from "./document-lock-affordances";
import {
  topLevelFieldNames,
  useContentFields,
  useFieldsTakenByTab,
  useWithoutWithheldFields,
  useDocumentPanelParts,
  useDocumentPlace,
} from "./document-place";
import { DocumentFormSource } from "./document-values";
import type { ContributedAction } from "./DocumentActionBar";
import {
  DocumentActionsHost,
  DocumentSaveShortcuts,
  NoDocumentActions,
  SaveWithoutPublishingBridge,
  SaveActionFormProvider,
} from "./DocumentActionsContext";
import { DocumentBanners } from "./DocumentBanners";
import { DocumentBar } from "./DocumentBar";
import {
  DOCUMENT_COLUMN_INSET,
  DocumentEditorLayout,
} from "./DocumentEditorLayout";
import { DocumentLockBanner } from "./DocumentLockBanner";
import { DocumentPlaceTabs } from "./DocumentPlaceTabs";
import { DocumentSidePanel } from "./DocumentSidePanel";
import { DocumentTitleBlock } from "./DocumentTitleBlock";
import { DocumentTrail } from "./DocumentTrail";
import { DocumentViewBody, type DocumentViewMount } from "./DocumentViewBody";
import {
  editedLanguageUntranslated,
  effectiveEntryStatus,
  isSlugPerLocale,
  previewLinkLocale,
  useHasPublicAddress,
} from "./entry-address";
import type { EntryDetailsTarget } from "./entry-details-read";
import { entryFieldsLayout } from "./entry-fields-layout";
import { fieldsBesidePanel, type EntryFieldsOptions } from "./EntryFieldsPanel";
import { EntryFormActions } from "./EntryFormActions";
import { EntryFormContent } from "./EntryFormContent";
import {
  EntryFormContextProvider,
  hasPendingWorkingDraft,
} from "./EntryFormContext";
import { EntryFormPlace } from "./EntryFormPlace";
import { EntryFormProvider } from "./EntryFormProvider";
import { EntryFormSidebar } from "./EntryFormSidebar";
import { EntryMetaStrip } from "./EntryMetaStrip";
import { FormErrorSummary } from "./FormErrorSummary";
import { PanelSectionsAboveForm } from "./panels";
import { PublicUrlChangeNotice } from "./PublicUrlChangeNotice";
import { readerStatusWrite } from "./reader-status-write";
import type { RecoveryPointState } from "./SaveStateIndicator";
import { deleteHeld, submitHeld } from "./submit-outcome";
import { TitlePillProvider } from "./title-in-view";
import { UnsavedChangesGuard } from "./UnsavedChangesGuard";
import { UnsavedWorkProvider, useFormUnsavedWork } from "./UnsavedWorkContext";
import {
  storingHandlers,
  type DocumentActionBindings,
  type DocumentActionBindingsInput,
} from "./useDocumentActionBindings";
import { useDocumentLockSurface } from "./useDocumentLockSurface";
import { useDocumentPanel } from "./useDocumentPanel";
import {
  useEntryForm,
  getCollectionFields,
  type EntryFormCollection,
  type EntryData,
  type EntryFormMode,
} from "./useEntryForm";
import { useLockWithHeldChange } from "./useHeldDocumentChange";
import { usePluginDocumentSurfaces } from "./usePluginDocumentSurfaces";
import {
  heldLocaleChange,
  heldWhileRecovering,
  offerHeldWhileRecovering,
  quickEditSave,
} from "./useRefusedForm";
import { useResetOnReload } from "./useResetOnReload";
import { VersionConflictDialog } from "./VersionConflictDialog";

// ============================================================================
// Types
// ============================================================================

export interface EntryFormProps {
  /** Collection configuration with field schema */
  collection: EntryFormCollection;
  /** Existing entry data (for edit mode) */
  entry?: EntryData | null;
  /** Form mode - 'create' or 'edit' */
  mode: EntryFormMode;
  /** Callback when form is successfully submitted */
  onSuccess?: (entry: EntryData) => void;
  /** Callback when form submission fails */
  onError?: (error: unknown) => void;
  /** Callback when entry is deleted (edit mode only) */
  onDelete?: () => void;
  /** Callback when form is cancelled */
  onCancel?: () => void;
  /** Active content locale — saves target this language. */
  locale?: string;
  /**
   * Whether the parent read this entry with the working-draft overlay (`draft`).
   * Forwarded to the update so its optimistic cache key matches the query on
   * screen. Omit for the full-page editor (it reads the overlay for a drafts
   * collection); an embedded editor reading the live row passes `false`.
   */
  readDraft?: boolean;
  /**
   * When the entry on screen was read, and how to read it again, from the
   * reads that hand it over. Given, an entry this editor gains after a
   * colleague held it stays read-only until the latest version is on screen;
   * absent, it unlocks as it stands.
   */
  latest?: DocumentLatest;
  /** Called when the user switches the active content language. */
  onLocaleChange?: (locale: string, options?: { seedFrom?: string }) => void;
  /**
   * Default-language field values. Provided while translating a non-default language
   * so each translatable field can show its source text inline. Keyed by field name (camelCase).
   */
  sourceValues?: Record<string, unknown>;
  /** A seed the language switch asked for; forwarded to the copy-from action. */
  seedFromLocale?: string;
  /** Clears that seed once it has been offered. */
  onSeedHandled?: () => void;
  /**
   * Embedded mode for use in modals.
   * When true:
   * - Header is hidden (modal provides its own)
   * - Sidebar is hidden
   * - Layout is single column
   */
  embedded?: boolean;
  /**
   * The page's outline of this editor, drawn in its place a moment longer
   * while what finishes the editor is on its way (`useEditorRevealHold`): the claim
   * on the document, and `revealWaiting`. Absent, the editor is drawn at once.
   */
  revealOutline?: ReactNode;
  /**
   * Whether reads the page started for the editor's parts are still on their
   * way (`usePlaceStartupReads`): the editor holds its outline for them too.
   */
  revealWaiting?: boolean;
  /**
   * Opens this entry's API response.
   *
   * Supplied by the route, which is what knows how to navigate. Without it the
   * header offers no way to inspect the document at all: `Show JSON` used to
   * fill that role and the menu now names this instead, so an unwired callback
   * is a capability removed rather than replaced.
   */
  onViewApi?: () => void;
  /**
   * Document-level actions the PAGE owns, folded in with the form's own.
   *
   * DESCRIPTIONS paired with handlers, not rendered controls. Adding a document
   * to a release is a fact about this document, so its control belongs with
   * Publish and Duplicate — but releases are the page's concern, and a form that
   * imported them would have to import translations and every later one too.
   *
   * Describing rather than rendering is what leaves the model free to place the
   * action, order it against the built-ins, and disable it with a reason. A
   * rendered node fixes all three at its call site, and the one that matters is
   * the last: a control that cannot say why it is unavailable has to disappear,
   * which an author cannot tell from a feature that does not exist.
   */
  documentActions?: readonly ContributedAction[];
  /**
   * A strip about the whole document, such as its scheduled release, drawn
   * first among the banners directly under the document bar. Given here rather
   * than placed above the form by the page: the editor's frame pulls itself up
   * over the page's top inset, so anything placed before it slides under the
   * sticky bar.
   */
  documentBanner?: ReactNode;
  /**
   * @experimental A plugin's document view to draw in place of the form body,
   * when the route names one. Standalone only: an embedded editor has no
   * address for a view to live at.
   */
  documentView?: DocumentViewMount;
  /** Additional CSS classes for the form container */
  /**
   * i18n: translation mode — the language being translated FROM, the source
   * document read at it, and the way in and out.
   *
   * One prop rather than four, because they are one concept and always travel
   * together: three of them are meaningless without `from`, and a form given
   * some of them is in a state the page cannot produce.
   */
  translation?: {
    /** The source language, or absent when the mode is off. */
    from?: string | undefined;
    /** The source document's values, read at `from`. */
    sourceDocument?: Record<string, unknown> | undefined;
    /** Enter the mode, reading the source from the named language. */
    onEnter?: (source: string) => void;
    /** Leave the mode, keeping the language being edited. */
    onExit?: () => void;
  };
  className?: string;
  /**
   * Filled with how to read the copy this editor shows, for an action the page draws outside it
   * (publishing chosen parts) that must be refused when the document changed since it opened.
   */
  shownCopy?: ShownCopyHandle;
  /**
   * What the page's Publish runs on a document with several languages: one
   * click, or the choice of what goes live. Absent, Publish is one click.
   */
  smartPublish?: SmartPublish;
  /**
   * Opens the choice of which other languages to publish, from the Languages
   * menu. Absent where there is none or the person may not publish.
   */
  onPublishOthers?: (() => void) | undefined;
}

// ============================================================================
// Component
// ============================================================================

/**
 * EntryForm - Complete entry create/edit form
 *
 * A fully-featured form component for creating and editing collection entries.
 * Automatically generates form fields from collection schema, handles validation
 * with Zod, and manages create/update/delete operations.
 *
 * ## Modes
 *
 * - **Standalone (default)**: Full-featured form with header, two-column layout,
 *   sidebar, and action buttons. Used on dedicated create/edit pages.
 *
 * - **Embedded**: Simplified layout for use in modals (e.g., RelationshipCreateModal).
 *   No header, no sidebar, single column layout.
 *
 * ## Features
 *
 * - Dynamic form generation from collection schema
 * - Zod validation from field configurations
 * - Create and edit modes
 * - Two-column layout with metadata sidebar (standalone)
 * - Actions dropdown with delete/duplicate (edit mode)
 * - Loading and submitting states
 * - Dirty state tracking
 * - **Unsaved changes protection** - prompts before navigation when dirty (standalone only)
 * - **Server error mapping** - maps server validation errors to form fields with summary
 * - **Autosave** - a debounced server-side recovery point, offered back on return (standalone only)
 *
 * @example Standalone create mode
 * ```tsx
 * <EntryForm
 *   collection={collection}
 *   mode="create"
 *   onSuccess={(entry) => navigate(`/entries/${entry.id}`)}
 *   onCancel={() => navigate("/entries")}
 * />
 * ```
 *
 * @example Standalone edit mode
 * ```tsx
 * <EntryForm
 *   collection={collection}
 *   entry={existingEntry}
 *   mode="edit"
 *   onSuccess={() => toast.success("Saved!")}
 *   onDelete={() => navigate("/entries")}
 *   onDuplicate={handleDuplicate}
 *   onCancel={() => navigate("/entries")}
 * />
 * ```
 *
 * @example Embedded in modal
 * ```tsx
 * <Dialog open={open} onOpenChange={setOpen}>
 *   <DialogContent>
 *     <DialogHeader>
 *       <DialogTitle>Create New {collection.label}</DialogTitle>
 *     </DialogHeader>
 *     <EntryForm
 *       collection={collection}
 *       mode="create"
 *       embedded
 *       onSuccess={(entry) => {
 *         onCreated(entry);
 *         setOpen(false);
 *       }}
 *       onCancel={() => setOpen(false)}
 *     />
 *   </DialogContent>
 * </Dialog>
 * ```
 */
export function EntryForm({
  collection,
  entry,
  mode,
  onSuccess,
  onError,
  onDelete,
  onCancel,
  locale,
  readDraft,
  latest,
  onLocaleChange,
  seedFromLocale,
  onSeedHandled,
  sourceValues,
  translation,
  embedded = false,
  revealOutline,
  revealWaiting = false,
  className,
  onViewApi,
  documentActions,
  documentBanner,
  documentView,
  shownCopy,
  smartPublish,
  onPublishOthers,
}: EntryFormProps): JSX.Element {
  /*
   * Whether the preview pane is open, and when the document last saved.
   *
   * Held by the form rather than the page: the pane wraps the editor, and the
   * save that refreshes it is this component's own. A page-level flag would
   * have to be threaded back down through props that exist for nothing else.
   */
  const [previewOpen, setPreviewOpen] = useState(false);
  // Opens the pane and never closes it: a control inside the document that
  // offers the preview beside the form, as the bar's press opens it.
  const openPreviewBeside = useCallback(() => setPreviewOpen(true), []);

  /*
   * Where the past version's comparison bar is drawn: a place among the
   * document's banners under the bar, which the version body draws into.
   * State rather than a ref, so the body re-renders once the place exists.
   */
  const [versionBannerSlot, setVersionBannerSlot] =
    useState<HTMLDivElement | null>(null);

  /*
   * How many times THIS form has saved, which the preview revision folds in.
   *
   * Needed because the derived half of that revision goes blind for the most
   * ordinary edit there is. A status-less save of a published entry writes the
   * working-draft sidecar and leaves the live row untouched, so from the second
   * such save onward the document's `updatedAt` and its working-draft flag both
   * stand still while its content changes underneath them. Counting saves is
   * the only signal to that write available on this side of the wire.
   *
   * A count rather than a timestamp: two saves inside the same millisecond are
   * indistinguishable by clock, and nothing here needs to know WHEN.
   */
  const [savedCount, setSavedCount] = useState(0);

  // Whether this document's writes are held, as decided below once the lock
  // and the version on screen are known. Read by the form when a refused
  // publish's recovery runs, which writes like the handlers below do.
  const writesHeldNow = useRef(false);
  // Read when a plugin asks whether it may write, which can be long after the
  // render that drew it: a dialog stays open while the document changes hands.
  const pluginWritesHeldNow = useRef(false);
  // The entry's Save that never publishes, handed up from inside its
  // document's actions, where the Save lives.
  const saveWithoutPublishing = useRef<
    DocumentActionBindings["saveWithoutPublishing"] | undefined
  >(undefined);

  const {
    form,
    formRestore,
    defaultValues,
    handleSubmit: submitEntry,
    writeStatus,
    handleDelete: deleteEntry,
    handleDiscardWorkingDraft: discardWorkingDraft,
    handleCancel,
    isSubmitting: savePending,
    recovering,
    isDirty,
    versionConflict,
    saveAnyway,
    loadCurrentVersion,
    versionStartedFrom,
    adoptRecoveredVersion,
    holdForVersionChange,
    releaseVersionHold,
    stopAwaitingCurrentVersion,
    expectOwnChange,
  } = useEntryForm({
    collection,
    entry,
    mode,
    locale,
    readDraft,
    writesHeld: () => writesHeldNow.current,
    // The quick-edit modal renders no document actions, so nothing hands its
    // Save up: a recovery there refuses and points to the document.
    saveWithoutPublishing: embedded ? quickEditSave : saveWithoutPublishing,
    onSuccess: data => {
      // Before the caller's handler, which may navigate away: this is the only
      // point that knows a write landed, and a revision that misses one leaves
      // the pane showing the previous draft.
      setSavedCount(n => n + 1);
      onSuccess?.(data);
    },
    // The take rewrote the pending change after its Save had stored it, so it
    // counts as a save too: the preview pane moves past the values it
    // replaced, and a recovery point from before it is withdrawn.
    onRecovered: () => setSavedCount(n => n + 1),
    onError,
    onDelete,
    onCancel,
  });
  // Busy while a save is in flight, and while a refused publish's recovery
  // runs through to its reloaded entry: every surface that holds for a save
  // holds for it too. Only the fields' own `disabled` follows the save alone;
  // the recovery holds them read-only through the lock, so a field keeps focus.
  const isSubmitting = savePending || recovering;
  // Whether a change told over unsaved edits waits for the editor's answer,
  // as the lock below last said: the edits it is about are this language's.
  const [changeAwaiting, setChangeAwaiting] = useState(false);
  // Every switch to another language goes through here, held while a
  // refused publish's recovery runs, so its Save and take stay on the
  // language they are for, and while a told change waits for an answer.
  const switchLocale = heldLocaleChange(
    onLocaleChange,
    recovering || changeAwaiting
  );

  // Whether this editor reads the held draft rather than the live entry: as
  // the caller read it, or as the collection says (`readsHeldDraft`).
  const readsDraft = readDraft ?? readsHeldDraft(collection);
  // Content-locale context for field components — the active locale's writing
  // direction (RTL for Arabic/Hebrew/…), the collection's master localization switch (so a
  // field can tell whether it is translatable), and whether the active language differs from
  // the app default (per-field affordances only apply while translating a non-default language).
  // All inert for LTR / non-localized editors — the plain path is unchanged.
  const { getLocale, defaultLocale } = useLocalization();
  // Where the entry's recovery points are recorded: a write made outside a save
  // waits for one on its way.
  const recordingsOf = documentRecordingKey(
    autosaveScopeFor("collection", collection.name, entry?.id)
  );
  // The copy on screen, read as the editor reads it, so a publish of chosen
  // parts from the page is refused when that language changed since it opened,
  // and waits for the copy's recordings on their way.
  const shownCopyOf = useCallback(
    (): ShownCopy => ({
      version: versionStartedFrom(),
      locale,
      draft: readsDraft,
      recordings: recordingsOf,
    }),
    [versionStartedFrom, locale, readsDraft, recordingsOf]
  );
  useEffect(() => {
    if (!shownCopy) return undefined;
    shownCopy.current = shownCopyOf;
    return () => {
      shownCopy.current = null;
    };
  }, [shownCopy, shownCopyOf]);

  const translationMode = useTranslationSource({
    fields: getCollectionFields(collection),
    documentLocalized: collection.localized === true,
    // A document view is one full-screen surface editing the language it
    // opened in, so translation mode never splits it, whatever the address
    // asks. Withheld at the source so every surface that reads the mode —
    // the panes, the locale context — agrees it is off.
    translation: documentView ? undefined : translation,
    locale,
    defaultLocale,
    getLocale,
  });

  const collectionSlug = collection.slug ?? collection.name;

  const localeCtx = useEntryLocaleContext({
    locale,
    defaultLocale,
    getLocale,
    documentLocalized: collection.localized === true,
    fields: getCollectionFields(collection),
    sourceValues,
    inTranslationMode: translationMode.active,
    onLocaleChange: switchLocale,
    seedFromLocale,
    onSeedHandled,
    onEnterTranslationMode: translationMode.onEnter,
    collectionSlug,
    entryId: entry?.id ?? undefined,
    fetchSourceValues: collectionSourceFetcher(
      collectionSlug,
      entry?.id ?? undefined
    ),
  });

  // Get all fields. Title and slug are extracted as system fields rendered in
  // their own header card (this PR keeps the existing title/slug special-case;
  // PR 6 of the redesign moves them into the new pinned-headline + rail-slug
  // layout). Per Q-D1=B in the redesign spec, the rail is system-content only:
  // no user-defined fields may use `admin.position: 'sidebar'`, and any
  // legacy `seoField` name match is dropped — components (including ones
  // named "seo") render inline like every other field.
  // Less any field a plugin's switch keeps off this collection, which is
  // then drawn nowhere and never decides the takeover layout.
  const declaredFields = useMemo(
    () => getCollectionFields(collection),
    [collection]
  );
  const allFields = useWithoutWithheldFields(
    { collection: collectionSlug },
    declaredFields
  ) as ReturnType<typeof getCollectionFields>;
  const slugField = allFields.find(f => f.name === "slug");
  const titleField = allFields.find(f => f.name === "title");

  // Takeover layout: when a field whose type is flagged `layout: "takeover"` is
  // active (its condition passes), show only that field + its condition controller;
  // otherwise the full body. Generic — driven by field-type metadata, not by any
  // specific plugin. (title/slug/status are separate system components, always kept.)
  // Asked of the shared hook so the Single editor cannot answer it differently.
  const { mainFields, controllerNames, takeoverTypes } = useTakeoverLayout(
    allFields,
    form
  );

  /*
   * A renderer for the entry's OTHER fields, handed to whatever surface takes
   * the body over.
   *
   * A full-screen field — the page builder is the one that ships — covers the
   * form completely, so its author cannot reach the SEO fields, the relations
   * or anything else this collection declares without closing the editor and
   * losing its undo history. This is what lets that surface offer them back.
   *
   * Takes the asking field's path, so the surface is never offered ITSELF:
   * rendering the page builder inside the page builder's own settings panel
   * would nest an editor in its own chrome. Keyed on the path rather than on
   * `layout: "takeover"` because no shipped plugin declares that flag, so a
   * rule conditioned on it would never fire.
   *
   * Built from THIS form's `control`, so what the surface draws and what the
   * form submits are one thing. A second `EntryForm` would fork the state and
   * lose the edit made in whichever copy did not save.
   */
  // Get form errors and submit attempt count. submitCount gates the
  // top-level "Please fix the following errors" toast in FormErrorSummary
  // so it only appears after the user actually clicks Save / Publish, not
  // when a field-level revalidation runs after that first attempt.
  const { errors, submitCount } = form.formState;

  // Which past version the document area is showing, the context value that
  // publishes it to the panel, and the version's own body layout — held by the
  // shared host so the Single editor answers the panel identically.
  // The entry's version in a language, for a restore from its history: the
  // version this copy started from in its own language, else read.
  const versionFor = useCallback(
    (wanted: string | null) =>
      versionForLanguage({
        wanted,
        shown: locale ?? defaultLocale ?? null,
        startedFrom: versionStartedFrom(),
        readIn: inLocale =>
          entryApi.findByID(collection.name, String(entry?.id ?? ""), {
            locale: inLocale,
          }),
        readShown: () =>
          entryApi.findByID(collection.name, String(entry?.id ?? ""), {
            locale,
            draft: readsDraft,
          }),
      }),
    [
      locale,
      defaultLocale,
      versionStartedFrom,
      collection.name,
      entry?.id,
      readsDraft,
    ]
  );
  // What a restore puts values back into: this form. The document's lock is
  // decided further down, so a restore reads it when it asks.
  const restoreReadOnly = useRef(false);
  // The language being edited: the default where the address names none.
  const editingLocale = locale ?? defaultLocale;
  const editingLanguage = getLocale(editingLocale)?.label;
  const editorRestore = useEditorRestoreSurface({
    restore: formRestore,
    form,
    fields: allFields,
    readOnly: () => restoreReadOnly.current,
    localized: collection.localized === true,
    ...(editingLanguage ? { language: editingLanguage } : {}),
    ...(editingLocale ? { locale: editingLocale } : {}),
  });
  // The version's values are read over every declared field, the withheld
  // ones too: a drawn field's condition may name one of them.
  const viewedVersionHost = useViewedVersion(
    allFields,
    takeoverTypes,
    versionFor,
    editorRestore,
    declaredFields
  );
  const {
    viewingVersion,
    documentHistory,
    historicalFields,
    historicalValues,
    compared,
  } = viewedVersionHost;

  // Whether this collection has Draft/Published status enabled at the meta
  // level. When true, the document bar splits into Save Draft + Publish/Update
  // and shows the status pill. When false, the bar collapses to a single
  // Save/Create button and the pill is hidden.
  const hasStatus = collection.status === true;

  // Auto-fill slug from title while the slug looks auto-generated. Why a
  // form-level hook: the title input lives in DocumentTitleBlock as a plain
  // <input> bound to the form, not through TextInput, so the per-field
  // slug-gen logic that used to live in TextInput never fired for the
  // configured title. Mounting the hook here closes that gap and follows the
  // configured title field name (not a hardcoded "title"/"name").
  // Once an entry has a public address its slug stops following its title. That address is in
  // links, feeds, sitemaps and search results, so re-deriving it from an edited title retires a URL
  // the author never chose to change and the old one 404s. Editing the slug directly still works;
  // this only stops the automatic rewrite.
  // The auto-injected slug is shared across languages, so one address serves them all and any
  // published language keeps it frozen. Only a slug the author opted into localizing belongs to
  // the language in view.
  const hasPublicAddress = useHasPublicAddress({
    mode,
    hasStatus,
    entry,
    locale,
    slugLocalized: isSlugPerLocale(slugField, collection.localized === true),
    collectionLocalized: collection.localized === true,
    defaultLocale,
    mutationPending: isSubmitting,
  });

  /*
   * The values every field CONDITION watches, read through `watch` so the panel
   * recomputes as an author changes them rather than only when the form
   * remounts.
   *
   * `watch` answers a name list POSITIONALLY, so the result is zipped back onto
   * the names it was asked for — the same shape `useTakeoverLayout` needs, and
   * for the same reason: handed the bare array, every condition would be
   * evaluated against `undefined` and each conditional field would be judged on
   * a value nobody supplied.
   */
  const conditionNames = useMemo(
    () => conditionFieldNames(allFields),
    [allFields]
  );
  const watchedConditions = form.watch(conditionNames);
  const conditionValues = useMemo(
    () =>
      Object.fromEntries(
        conditionNames.map((name, i) => [name, watchedConditions[i]])
      ),
    [conditionNames, watchedConditions]
  );

  useAutoSlug({
    form,
    titleFieldName: titleField?.name ?? "title",
    slugFieldName: slugField?.name ?? "slug",
    enabled: !!titleField && !!slugField,
    frozen: hasPublicAddress,
    // A restore that puts back the title leaves an unchosen slug as it is.
    restore: formRestore,
    // The address made by the collection's own letters, as the server makes it.
    letters: collection.slugLetters,
  });

  // A link names one saved document, so there is nothing to mint against until
  // the entry exists. The id is read here rather than inside the hook because
  // hooks run unconditionally: on create the mutation is constructed and never
  // reachable, since the control that would call it is not rendered.
  const savedEntryId = entry?.id === undefined ? "" : String(entry.id);
  // Where the site serves the entry, and who made and changed it, once it
  // exists. Named here and read by what draws them, the address chip and the
  // panel's Details, so a document view covering the form reads nothing.
  const detailsOf: EntryDetailsTarget = {
    collectionSlug: collection.name,
    entryId: mode === "edit" && savedEntryId !== "" ? savedEntryId : undefined,
    locale,
  };

  // Recovery points for this author, recorded while they type. Addressed only
  // once the entry has an id: a document that has never been saved has nothing
  // for the endpoint to address, and `null` turns recording off rather than
  // inventing one.

  /*
   * An advisory claim on the document, so two editors are told about each other
   * rather than discovering it when one overwrites the other.
   *
   * Off while creating: a document with no id is nothing to claim, and nobody
   * else can be in it.
   *
   * 🔴 Held THROUGH a past version, which reading alone would not need. The
   * history view offers Restore, and restoring writes the live document — so
   * dropping the claim here would let someone study an old snapshot, never see
   * the colleague who arrived meanwhile, and overwrite them from a surface that
   * looked read-only. The autosave is still held off while a version is on
   * screen, which is a different question: what it would RECORD.
   */
  // A user who may read this entry but not change it gets the same page,
  // read-only, with no claim made on the document.
  const updateAnswer = useUpdateAnswer(collectionSlug);
  // A collection removed from code refuses every write to its entries, for
  // everyone: the page opens as it does for a reader, through the same gates.
  const removedFromCode = isRemovedFromCode(collection);
  const readOnlyForReader =
    (updateAnswer === "refused" || removedFromCode) && mode === "edit";
  // What the user's access allows, apart from the removal: previewing and
  // sharing a preview follow it alone, since the server keeps preview links
  // working for a removed collection and opening one writes no entry.
  const accessAllowsEdits = mode === "create" || editsOffered(updateAnswer);
  // While a language switch's answer is on its way, nothing that saves is
  // offered and a submit is held, though the page is not read-only.
  const mayEdit = accessAllowsEdits && !removedFromCode;
  const previewHeld = !accessAllowsEdits;
  // What changing the entry needs is held with it: a recovery point and a
  // version's restore, for a reader, for a removed collection and while a
  // language switch's answer is on its way.
  const updatesHeld = !mayEdit;
  // While a refused publish's recovery runs, every field it reaches is
  // read-only, as it is while someone else holds the entry.
  const lockSurface = useDocumentLockSurface({
    scopeKind: "collection",
    slug: collectionSlug,
    entryId: entry?.id,
    enabled: mode === "edit",
    readOnlyForReader,
    readOnlyBecause: removedFromCode ? "removed-from-code" : "access",
    latest,
    // Every claim and beat names the copy's version, so the holder is told
    // when someone else changes the entry. Only where the editor can load the
    // latest copy: one that cannot would say it shows what it does not.
    version: latest ? versionStartedFrom : undefined,
  });
  // Drawn whole: the outline stays until the claim says who holds the entry
  // and the parts' started reads are in, briefly at most, so a colleague's
  // banner or a plugin's section does not push the fields down as it lands.
  const holdReveal = useEditorRevealHold(
    revealOutline !== undefined,
    { claim: lockSurface.settling, reads: revealWaiting },
    // Each document waits for its own claim and reads: the same editor moved
    // straight to the next one begins its hold again.
    `collection:${collectionSlug}/${entry?.id ?? ""}`
  );
  // A gained entry's latest version starts the whole form again, whatever
  // its `updatedAt` says, and the lock holds until it has; the document views
  // key on the count it carries. Someone else's change is said over it.
  const lock = useLockWithHeldChange(
    heldWhileRecovering(
      useResetOnReload(form, lockSurface, defaultValues),
      recovering
    ),
    {
      surface: lockSurface,
      hold: holdForVersionChange,
      latest,
      release: releaseVersionHold,
    }
  );
  useEffect(() => {
    restoreReadOnly.current = lock.readOnly;
  }, [lock.readOnly]);
  useEffect(() => {
    setChangeAwaiting(lock.changeAwaitingAnswer);
  }, [lock.changeAwaitingAnswer]);

  /*
   * Delegated whole, including the decision to answer NULL when there is
   * nothing to draw — which is what withholds the panel rather than opening an
   * empty one. Kept out of this callback so the rule is reachable by a test
   * without standing up the entire form.
   *
   * Declared here rather than beside the other field derivations because it
   * needs `hasPublicAddress`: a surface offering the slug has to carry the same
   * warning the meta strip it covers would have shown. And after the lock,
   * whose read-only answer it shares with every other field.
   */
  // The edit page's place: plugins' blocks around the bar and the editor,
  // their tabs over the field column and their sections in the panel.
  const documentPlace = useDocumentPlace(
    {
      kind: "collection",
      collection: collectionSlug,
      entryId: entry?.id ?? null,
    },
    entry ?? undefined
  );
  const fieldNames = useMemo(() => topLevelFieldNames(allFields), [allFields]);
  // The fields a surface draws beside a takeover field leave out those a
  // plugin's tab takes over, by the same rule as the page's own content:
  // they are drawn, and edited, in their tab.
  const besideFields = useContentFields(documentPlace, fieldNames, allFields);
  // A past version is drawn as it was stored, less any field a plugin's
  // switch keeps off this type now.
  const shownHistoricalFields = useWithoutWithheldFields(
    documentPlace.context,
    historicalFields
  );
  // Where the entry page draws each field, by the same content and tabs, for
  // the surface covering it: it sends an author to a refused field's tab.
  const takenByTab = useFieldsTakenByTab(documentPlace, fieldNames);
  const fieldsLayout = useMemo(
    () =>
      entryFieldsLayout(allFields, besideFields, takenByTab, conditionValues),
    [allFields, besideFields, takenByTab, conditionValues]
  );
  // Whether the entry's address is live, for the dialog's address as for
  // the header's chip: a collection without a lifecycle is always live.
  const addressLive =
    !hasStatus ||
    effectiveEntryStatus(entry, locale, defaultLocale) === "published";
  // Held by its parts, so the renderer below changes only when one does.
  const detailsEntryId = detailsOf.entryId;
  const addressFacts = useMemo(
    () => ({
      detailsOf: {
        collectionSlug: collection.name,
        entryId: detailsEntryId,
        locale,
      },
      published: addressLive,
    }),
    [collection.name, detailsEntryId, locale, addressLive]
  );
  const renderEntryFields = useCallback(
    (excludePath: string, options: EntryFieldsOptions = {}) =>
      fieldsBesidePanel(besideFields, excludePath, {
        disabled: savePending,
        readOnly: lock.readOnly,
        mode,
        values: conditionValues,
        hasPublicAddress,
        // The slug drawn as the entry's full address, as the header does.
        address: addressFacts,
        ...options,
      }),
    [
      besideFields,
      savePending,
      lock.readOnly,
      mode,
      conditionValues,
      hasPublicAddress,
      addressFacts,
    ]
  );
  // One answer for every surface offering a write: the header reads the same
  // through the document-actions model, the rail, the Languages menu and the
  // submission handlers from here. Derived from the HOST's state, not the
  // context — this body renders ABOVE the provider this component creates, so
  // a context read here would report no version on screen even while one is.
  const writesHeld = writeActionsHeld(viewingVersion, lock.actionsDisabled);
  // Changing the content is held for a reader as well. Deleting is not: it
  // follows its own permission, and is offered only with it.
  const editsHeld = writesHeld || !mayEdit;
  // A status write alone is held where the document's writes are, and for a
  // collection removed from code, whose publish the server refuses as it
  // refuses a save.
  const statusWriteHold = writesHeld || removedFromCode;
  // A colleague's claim or a reader's page, without the version on screen:
  // what holds the actions a version's own surfaces offer, Restore among them.
  // A refused publish's recovery holds them too, until its reloaded entry is
  // on screen.
  const versionWritesHeld = lock.actionsDisabled || updatesHeld || recovering;
  // And a copy from another language into the form, as it holds the fields.
  const contentHeld = editsHeld || recovering;
  // Delete is offered only to a caller who may delete in this collection.
  // The quick-edit and quick-create modals save only with the update or
  // create permission their mode needs: those modals open from a related
  // field, not through the route guard the full editor sits behind.
  // A collection whose entries are deleted through an action of their own
  // (`admin.disableDelete`) is offered no Delete of its own here, unless a
  // plugin replaces that Delete with its action (below): the server refuses
  // the plain delete.
  const mayDelete = useCan(`delete-${collectionSlug}`);
  const canDelete = mayDelete && collection.admin?.disableDelete !== true;
  // The modals send no language, so the server writes the default one: a
  // create is answered so already, and an update by its own cell.
  const canCreate = useCan(`create-${collectionSlug}`);
  const canUpdateUnnamed = useCanRequest(
    collectionSlug,
    "updateInDefaultLanguage"
  );
  const canSave =
    !removedFromCode && (mode === "create" ? canCreate : canUpdateUnnamed);
  // A refused publish's recovery changes the content, so it is held exactly
  // as the content's own saves are.
  writesHeldNow.current = editsHeld;
  // What holds the document for what a plugin draws here, a section, a
  // replaced action or a tab, at this instant (`pluginDocumentLock`): its
  // own writes as the built-in Delete is, never for a reader's page alone.
  const pluginLock = pluginDocumentLock({
    contentHeld,
    writesHeld,
    recovering,
    removedFromCode,
  });
  pluginWritesHeldNow.current = pluginLock.actionsDisabled;

  /*
   * The one gate every write passes through.
   *
   * 🔴 Not the controls. Save, Publish, Unpublish, Delete, discarding a working
   * draft, the keyboard shortcut, a native form submit and the quick-edit modal
   * all reach these three functions. Disabling the affordances one at a time is
   * a list that the next write path gets added without, and the failure is
   * silent: the banner says the document is somebody else's while the editor
   * overwrites them. The affordances ARE disabled, so nothing offers what it
   * cannot do — this is the guard that does not depend on remembering. Reading
   * a past version is part of the same claim: the handlers below act on the
   * live document, which is not what is on screen.
   */
  const handleSubmit: typeof submitEntry = (event, intent) => {
    // The native submit is ALWAYS prevented, before any gate: this handler
    // is the entry form's onSubmit, and returning without preventing the
    // default lets the browser submit the form natively — reloading the page
    // and dropping the reader's history state.
    event?.preventDefault();
    if (!editsHeld) return submitEntry(event, intent);
    // A reader's publish and unpublish still go, as the status alone, which
    // their own permissions judge; everything else stays held.
    const status = readerStatusWrite(intent, {
      refused: readOnlyForReader,
      writesHeld: statusWriteHold,
    });
    return status === undefined
      ? Promise.resolve(submitHeld)
      : writeStatus(status);
  };
  const handleDelete = () =>
    writesHeld ? Promise.resolve(deleteHeld) : deleteEntry();
  const handleDiscardWorkingDraft = () =>
    editsHeld ? Promise.resolve() : discardWorkingDraft();

  const autosaveScope = useMemo(
    () => autosaveScopeFor("collection", collection.name, savedEntryId),
    [savedEntryId, collection.name]
  );
  /*
   * Whether this entry keeps recovery points: a saved entry of a collection
   * with autosave on. The server refuses a recording anywhere else, so where
   * this is false the editor records nothing, offers nothing back and shows no
   * recording status. One answer for every recorder in the editor, the page
   * builder's included, and for keeping a refused save's edits.
   */
  const keepsRecoveryPoints =
    autosaveScope !== null && autosaveEnabledFor(collection);
  // The other half of recording: offer the work back when the editor opens, and
  // write it into this form when the author accepts.
  const recovery = offerHeldWhileRecovering(
    useAutosaveRecovery({
      // A reader is offered no recovery point: restoring one would make the
      // read-only form dirty with work it cannot save.
      scope: readOnlyForReader || !keepsRecoveryPoints ? null : autosaveScope,
      form,
      // The language the form shows: a point recorded in another is never
      // taken for the document.
      locale: locale ?? null,
      savedCount,
      // A save of restored edits is judged by the version they began from.
      onRestored: adoptRecoveredVersion,
    }),
    recovering
  );

  /*
   * Work a FIELD holds that the form's values do not contain. The page builder
   * keeps its document in its own store and commits on exit, so without this
   * the form is not dirty through an entire editing session — and the guard,
   * the save shortcut and the header are all wrong together.
   */
  const unsavedWork = useFormUnsavedWork(isDirty);
  const hasUnsavedWork = unsavedWork.hasUnsavedWork;
  // The page builder's own store included, which the form's values do not
  // hold: what someone else's change is judged against.
  lock.now.hasUnsavedWork = hasUnsavedWork;

  const autosave = useDocumentAutosave({
    scope: autosaveScope,
    form,
    locale: locale ?? null,
    /*
     * Held off while a real save is in flight: the document is about to change
     * underneath the snapshot, so a recovery point written now would describe a
     * state that never existed. And held off while a PAST VERSION is on screen:
     * the live form is not what the author is looking at, so recording during
     * the reading describes work against a document nobody is tending. The
     * shared predicate states the rule once for both editors.
     */
    // Nor is a reader's form recorded, which cannot change the document, nor
    // one whose language's answer is on its way, which may not yet. Nor an
    // entry that keeps no recovery points at all.
    enabled:
      keepsRecoveryPoints &&
      !updatesHeld &&
      mayRecordRecovery(isSubmitting, viewingVersion),
    // The pace the collection configures, else the editor's default.
    debounceMs: autosaveIntervalFrom(collection),
    // Each point records the version its edits began from.
    version: versionStartedFrom,
  });
  const linkLocale = previewLinkLocale({
    localized: collection.localized === true,
    locale,
    defaultLocale,
  });
  // No site URL is computed here. A link that travels by email or chat has to
  // name a host, and the server is the only place that can: `settings` is a
  // system resource the `editor` and `author` presets cannot read, and those
  // are exactly the roles that share preview links.
  // The document the share popover makes links for and lists. Absent until
  // the entry is saved, which is when it has an id to name, and while the
  // language is unknown: a link minted without a resolvable locale is either
  // refused or a grant over every translation.
  // Withheld from a reader too, so the share popover cannot stay mounted
  // once the user may no longer change the entry.
  const shareDocument: PreviewLinkDocument | undefined =
    previewHeld || savedEntryId === "" || linkLocale.kind === "unresolved"
      ? undefined
      : {
          collection: collection.name,
          entryId: savedEntryId,
          ...(linkLocale.kind === "scoped"
            ? { locale: linkLocale.locale }
            : {}),
        };

  /*
   * Opening the preview, which is a different action from minting the link
   * beside it: this one uses the editor's OWN session and hands out no
   * credential, so it is offered wherever the collection declares a preview
   * rather than only where a link may be shared.
   *
   * Given the SAVED entry rather than the form's current values. The site's
   * draft route renders the saved row, so resolving the address from an unsaved
   * slug would open a page that does not exist yet — the address and the
   * content have to agree.
   */
  const entryPreview = useEntryPreview({
    collection,
    entry,
    // The SAME resolution the shareable link uses, for the same reason: the
    // token's scope is what the preview route redirects from, so an unscoped
    // token on a localized collection opens the default language whichever one
    // is being edited. `unscoped` is right only where there are no
    // translations, which is what this answers.
    ...(linkLocale.kind === "scoped" ? { locale: linkLocale.locale } : {}),
    onUnavailable: reason => {
      toast.error(previewMessage(reason));
    },
  });

  /*
   * Decided ONCE and used for both the flag and the handler.
   *
   * `PreviewActions` needs the pair and draws nothing without either, so
   * answering this question twice — once for each prop — is a divergence the
   * control's own shape would hide: a handler passed where the flag says no
   * looks identical to no preview at all, and the disagreement only surfaces
   * when someone later reads one of them alone.
   *
   * The saved-id half is not about permission. What opens renders the saved
   * row, so on a create form there is nothing at the address yet.
   *
   * An unresolved language withholds it too, on the same grounds as the link
   * beside it. The reasons differ and both bite: a link minted without one is a
   * grant over every translation, while a preview opened without one silently
   * shows the wrong one.
   */
  const previewRevision = previewRevisionOf(entry, savedCount);

  // Previewing, and sharing a preview, are offered only to a user who may
  // change the entry: minting a link needs that on the server.
  const canPreview =
    !previewHeld &&
    entryPreview.isPreviewAvailable &&
    savedEntryId !== "" &&
    linkLocale.kind !== "unresolved";

  // The ACTIVE language's state, matching the meta strip beside it: a
  // field that covers the editor's chrome has to report the same thing the
  // chrome would have. Omitted while creating, where nothing is persisted yet
  // and a guessed "draft" would be a claim nobody made. Derived once for both
  // layouts below, so a field or a document view reads the same answer in a
  // modal as on the full page.
  // The language being edited's status, once, for the document bar's pill and
  // for the context below, so the two cannot disagree.
  const editedStatus = {
    status: effectiveEntryStatus(entry, locale, defaultLocale) ?? "draft",
    hasWorkingDraft: hasPendingWorkingDraft(entry),
    untranslated: editedLanguageUntranslated(entry, locale, defaultLocale),
  };
  const contextDocumentStatus =
    mode === "create" ? {} : { documentStatus: editedStatus };

  /*
   * Whether the preview pane is actually on screen: withheld while
   * translation mode is on, beside a document view, and for a reader, as the
   * pane itself reads below. A removed collection keeps it: the preview
   * follows access alone, as previewing writes nothing.
   */
  const previewOnScreen =
    previewOpen &&
    translationMode.source === undefined &&
    !documentView &&
    !previewHeld;

  // The document panel: on screen or not, and how it sits at the editor's
  // width. The preview folds it and showing it closes the preview; history
  // takes its place. Its toggle lives in the DocumentBar.
  const panel = useDocumentPanel({
    historyAvailable: historyEnabledFrom(collection) !== false,
    previewOpen: previewOnScreen,
    closePreview: () => setPreviewOpen(false),
  });
  // Nothing to show before the entry exists.
  const panelOnScreen = mode === "edit" && panel.shown;
  // Where the docked column is on screen, it carries the id, so the field
  // column's own copy of it steps aside.
  const panelDocked = mode === "edit" && panel.docked;
  // The fields a plugin's tab edits are drawn in that tab, not here; every
  // field keeps its value in the form, so Save still stores them.
  const contentFields = useContentFields(documentPlace, fieldNames, mainFields);

  /*
   * What deciding this document's actions reads. Every write handler goes
   * through the gate above, and the storing ones hand back their outcome so an
   * action run from outside the header can say what it came to.
   */
  /*
   * The recovery point, once, for every place the save state is drawn: the
   * header's chip, and a document view's own through the host.
   */
  const recoveryPoint: RecoveryPointState = {
    enabled: keepsRecoveryPoints,
    storedAt: autosave.lastSavedAt,
    // A recovery point newer than the stored document, still on offer: its
    // edits are not stored, whatever the form says.
    pendingOfferAt: recovery.offer?.savedAt ?? null,
  };

  // What plugins change on this collection's document screen: the actions
  // they hide or replace, and the sections they add to the panel. A section
  // is told what holds the document as the fields and the writes are held.
  const pluginSurfaces = usePluginDocumentSurfaces({
    collectionSlug: collection.name,
    entryId: savedEntryId,
    // The same hold `mayWrite` reads, so the two cannot disagree.
    documentLock: pluginLock,
    mayWrite: () => !pluginWritesHeldNow.current,
    onDeleted: onDelete,
    onOwnChange: expectOwnChange,
    locale,
  });
  // The side panel's sections in the order the server placed them, with the
  // sections plugins declared at this page's place among them, and what each
  // is handed: the place's context and entry, with the document's handles.
  const { panelOrder, sectionsAboveForm, placedSectionProps } =
    useDocumentPanelParts(
      documentPlace,
      panel.mode === "sheet",
      pluginSurfaces.sectionProps
    );

  // The workflow's next step, where a workflow holds this document's
  // publishing: read for the saved document, in the language being edited.
  const review = useEditorReview({
    document:
      savedEntryId === ""
        ? undefined
        : {
            scopeKind: "collection",
            scopeSlug: collection.name,
            entryId: savedEntryId,
          },
    locale,
    isDirty: hasUnsavedWork,
    storedStamp: storedStampOf(entry),
    // A past version on screen, or a save or recovery on its way, holds
    // the review's steps outside the header as the header holds its own.
    held:
      viewingVersion !== null
        ? HISTORY_REASON
        : isSubmitting
          ? "Saving…"
          : undefined,
    // The schema read says whether a workflow holds this collection, so a
    // collection without one offers Publish while the review state is read.
    workflowExpected: collection.workflow != null,
  });

  const documentActionsInput: DocumentActionBindingsInput = {
    mode,
    hasStatus,
    draftsEnabled: collection.draftsEnabled === true,
    isSubmitting,
    // Includes work a field holds, so Save is offered for it — and Mod+S,
    // which runs Save — while the page builder holds the change.
    isDirty: hasUnsavedWork,
    entry,
    collectionSlug: collection.name,
    locale,
    // A colleague's claim, which withholds every write: a reader's read-only
    // page withholds only the edits, through `canEdit`.
    documentLocked: lock.actionsDisabled,
    canEdit: mayEdit,
    writesRefused: removedFromCode,
    contributedActions: documentActions,
    actionOverrides: pluginSurfaces.actionOverrides,
    unpublishQuestion: pluginSurfaces.unpublishQuestion,
    // Read when a contribution is chosen: the page above holds only the
    // saved entry, and a schedule says when edits are not saved yet.
    currentValues: () => form.getValues(),
    currentDirty: () => form.formState.isDirty,
    ...(onViewApi === undefined ? {} : { onViewApi }),
    ...storingHandlers(handleSubmit),
    // Where the page publishes more than the language on screen, its Publish
    // runs in place of the plain one, through the same submit.
    ...smartPublishHandler(smartPublish, {
      submit: handleSubmit,
      published: editedStatus.status === "published",
      draftsEnabled: collection.draftsEnabled === true,
      // A user who may not change the document has nothing of their own to
      // store: their Publish is a write of the status alone.
      unsaved: () => mayEdit && (hasUnsavedWork || form.formState.isDirty),
      form,
      fields: getCollectionFields(collection),
      localized: collection.localized === true,
    }),
    onCancel: handleCancel,
    // No handler, no Delete: the action bar draws no action it cannot run.
    // A plugin's replacement keeps the row (and its permission and holds),
    // so it needs the built-in Delete to replace.
    ...(canDelete ||
    (mayDelete && pluginSurfaces.actionOverrides.delete?.kind === "replaced")
      ? { onDelete: handleDelete }
      : {}),
    onDiscardWorkingDraft: handleDiscardWorkingDraft,
    ...(review.binding === undefined ? {} : { review: review.binding }),
    // Known before the entry exists, so a new one leads with Save draft.
    workflowAttached: collection.workflow != null,
  };

  // A save refused because the entry changed since: who changed it and when,
  // and the author's choices, over the edits it keeps. The comparison is of
  // the change that made the save stale, where the entry keeps history.
  const staleHistory = versionConflict?.stale.historyVersion;
  lock.now.keepsEdits = keepsRecoveryPoints;
  // Load the current version, keeping the edits as a recovery point where the
  // document keeps them and offering it then; elsewhere the edits are
  // discarded, as the conflict said they would be. One way, for a refused
  // save's dialog and for someone else's change alike.
  lock.now.keepEditsAndLoad = async () => {
    await loadCurrentVersion(keepsRecoveryPoints);
    if (keepsRecoveryPoints) recovery.recheck();
  };
  lock.now.stopLoadingCurrent = stopAwaitingCurrentVersion;
  const conflictDialog = (
    <VersionConflictDialog
      conflict={versionConflict}
      keepsRecoveryPoints={keepsRecoveryPoints}
      compareHref={
        staleHistory && autosaveScope
          ? versionsHref(
              autosaveScope,
              { from: PREVIOUS_VERSION, to: staleHistory.version },
              staleHistory.locale
            )
          : null
      }
      onLoadCurrent={() => lock.now.keepEditsAndLoad()}
      onSaveAnyway={saveAnyway}
    />
  );

  // Embedded mode: simplified single-column layout for modals
  // Note: Preview is typically not shown in embedded mode (modals)
  if (embedded) {
    return (
      <EntryFormContextProvider
        kind="collection"
        entryId={entry?.id}
        collectionSlug={collection.name}
        isCreateMode={mode === "create"}
        {...contextDocumentStatus}
        // The fields, so a field inside a repeater's row has an address.
        fields={allFields}
        // So a field recording its own state stays quiet where this does.
        keepsRecoveryPoints={keepsRecoveryPoints}
      >
        {/* No header, so no document actions of its own: without this the
            fields in the modal would read the surrounding document's, and a
            field's own save would store that document instead of this one. */}
        <NoDocumentActions>
          <DocumentFormSource
            form={form}
            contentHeld={contentHeld}
            fields={allFields}
            localized={collection.localized === true}
          >
            <EntryFormProvider
              form={form}
              recovering={recovering}
              // The quick-edit form submits natively and reports through its own
              // toasts, so what the save came to is not read here. A caller who
              // may not save sends nothing: Enter in a field submits even with
              // no Save on screen.
              onSubmit={async event => {
                if (!canSave) {
                  event?.preventDefault();
                  return;
                }
                await handleSubmit(event);
              }}
              className={className}
            >
              <div className="space-y-6">
                {/* 🔴 Here too, not only in the standalone layout. Quick-edit from a
                relationship picker claims the related entry exactly as the full
                editor does, so without this a colleague's claim renders every
                field in the modal uneditable with nothing saying why and no way
                to take it over — a locked form that reads as a broken one. */}
                <DocumentLockBanner
                  notice={lock.notice}
                  onTakeOver={lock.takeOver}
                  onRequestAccess={lock.requestAccess}
                  onRetry={lock.retryLoad}
                  onChoose={lock.answerChange}
                />
                {/* No page around a modal to carry the removed-from-code notice in
                a document banner, so the modal says it itself. */}
                {removedFromCode && (
                  <RemovedFromCodeNotice
                    entity={{
                      kind: "collection",
                      label:
                        collection.labels?.plural ||
                        collection.label ||
                        collection.name,
                      slug: collection.name,
                    }}
                    state={collection.removedFromCodeState}
                  />
                )}
                {/* Error summary at top of form */}
                <FormErrorSummary errors={errors} submitCount={submitCount} />
                {/* This branch renders every collection field, the editable slug among them, but not
                the meta strip that carries the notice in the standalone layout. Quick-edit from a
                relationship picker lands here on existing entries, so without this the one place
                the warning is skipped is also a place a live URL can be rewritten and saved. */}
                {slugField && (
                  <PublicUrlChangeNotice
                    slugName={slugField.name ?? "slug"}
                    active={hasPublicAddress}
                    className="block"
                  />
                )}
                {/* Forward the form mode so write-only password fields render
                their edit-mode affordance: on edit a blank password input
                means "keep the current password" (the stored hash never
                round-trips), so it is not treated as a required-field miss. */}
                <EntryFormContent
                  fields={allFields}
                  disabled={savePending}
                  // Without the permission to save, the entry is shown as it is
                  // rather than as a form whose changes go nowhere.
                  readOnly={lock.readOnly || !canSave}
                  mode={mode}
                />
                <EntryFormActions
                  mode={mode}
                  isSubmitting={isSubmitting}
                  onCancel={handleCancel}
                  canSave={canSave}
                />
              </div>
              {conflictDialog}
              {pluginSurfaces.replacement}
            </EntryFormProvider>
          </DocumentFormSource>
        </NoDocumentActions>
      </EntryFormContextProvider>
    );
  }

  if (holdReveal) return <>{revealOutline}</>;

  // The Languages button's props, given to the header's button and, under a
  // document view that draws its own bar, to that bar's. None for an entry
  // that is not translated.
  const languagesButton: DocumentLanguagesButtonProps | undefined =
    mode === "edit" && collection.localized === true
      ? {
          document: entry,
          reviewed: {
            scopeKind: "collection",
            scopeSlug: collection.name,
            entryId: savedEntryId,
          },
          hasStatus,
          editorPath: buildRoute(ROUTES.COLLECTION_ENTRY_EDIT, {
            slug: collectionSlug,
            id: savedEntryId,
          }),
          locale,
          // Translating only once the source is read and beside the fields:
          // while it loads, or after its read fails, the language's row still
          // offers Translate.
          translating: translationMode.active,
          hold: {
            viewingPastVersion: viewingVersion !== null,
            recovering,
            changeAwaiting,
            documentHeld: lock.actionsDisabled && !readOnlyForReader,
          },
          canEdit: !lock.readOnly,
          onPublishOthers:
            isSubmitting || lock.actionsDisabled ? undefined : onPublishOthers,
          panelMode: panel.mode,
        }
      : undefined;

  // Standalone mode: the trail in the admin's top bar, then the document bar,
  // the banners under it, the title and slug, the fields, and the (optional)
  // right rail. No DocumentTabs and no separate page title h1: the title
  // input is the editor's first element.
  return (
    // Standalone only. An embedded editor lives in a modal, where leaving is
    // closing the dialog rather than a history move — and a modal opened FROM
    // this editor would mount a second interceptor over this one, so two
    // dialogs would answer one navigation.
    <UnsavedChangesGuard
      isDirty={hasUnsavedWork}
      // A save alone: during a recovery, work that reaches the form after its
      // one read is still unsaved, so leaving still asks.
      disabled={savePending}
      fields={allFields}
      // A refused switch takes its seed with it. The request to fill the target
      // from this language was made ALONGSIDE a navigation; if the navigation
      // does not happen, the request did not either — and a seed left behind
      // fires the moment the author reaches that language by any other route,
      // offering a copy they declined minutes earlier.
      onCancel={onSeedHandled}
    >
      <UnsavedWorkProvider report={unsavedWork.report}>
        {/* The editor's place in the admin's top bar: Content, this
            collection's list, then this entry. Standalone only — a modal has
            no page of its own to place. */}
        <DocumentTrail
          // On a phone layout, by the editor's own width, the way back
          // folds to its chevron with the editor's other phone folds.
          compact={panel.mode === "sheet"}
          kind="entry"
          collectionSlug={collection.name}
          pluralLabel={
            collection.labels?.plural || collection.label || collection.name
          }
          singularLabel={
            collection.labels?.singular || collection.label || collection.name
          }
          mode={mode}
          control={form.control}
          titleName={
            titleField && "name" in titleField
              ? (titleField.name as string)
              : "title"
          }
        />
        <EntryLocaleProvider value={localeCtx}>
          <DocumentHistoryContext.Provider value={documentHistory}>
            {/* Renders its child alone when there is no source — see the module. */}
            <PreviewPanes
              /*
               * Withheld while translation mode is on. That mode already splits
               * the editor and takes the window, and a third pane inside it is
               * a different layout question than this one answers — offering it
               * would produce two nested resizable groups and two chrome
               * requests disagreeing about how much of the admin is left.
               */
              // Nor beside a document view, which takes the window alone; the
              // flag survives a move from the edit screen into the view.
              // Nor for a reader, who is offered no preview: an open pane
              // closes once the user may no longer change the entry.
              open={previewOnScreen}
              // A document view is a full-height screen: the closed split
              // hands it the content area's height to fill.
              fill={documentView !== undefined}
              onClose={() => setPreviewOpen(false)}
              scope={{
                collection: collection.name,
                entryId: savedEntryId,
                ...(linkLocale.kind === "scoped"
                  ? { locale: linkLocale.locale }
                  : {}),
              }}
              label={entryPreview.label}
              revision={previewRevision}
            >
              <TranslationPanes
                source={translationMode.source}
                onExit={translationMode.onExit}
                control={form.control}
              >
                <EntryFormContextProvider
                  entryId={entry?.id}
                  collectionSlug={collection.name}
                  isCreateMode={mode === "create"}
                  {...contextDocumentStatus}
                  // The fields, so a field inside a repeater's row has an
                  // address the Page Builder and other views open it by.
                  fields={allFields}
                  // So a field recording its own state, the Page Builder's
                  // canvas, stays quiet where the editor's recording does.
                  keepsRecoveryPoints={keepsRecoveryPoints}
                  // Only where a takeover can happen. The embedded branch renders
                  // the whole body in a modal and hides nothing, so a panel there
                  // would offer a second copy of fields already on screen.
                  renderEntryFields={renderEntryFields}
                  entryFieldsLayout={fieldsLayout}
                  // The header's own Preview handler, on the header's own
                  // terms, so a field offering the preview opens the same page
                  // and only where the header would.
                  {...(canPreview
                    ? { openPreview: entryPreview.openPreview }
                    : {})}
                  // Beside the form only where the pane can show: as the
                  // bar's pane toggle, and not under a document view, which
                  // takes the window alone.
                  {...(canPreview &&
                  translationMode.source === undefined &&
                  !documentView
                    ? { openPreviewBeside }
                    : {})}
                >
                  {/* A document view replaces the form body and nothing around
                      it: every provider above, the guard, the claim, the
                      recovery, the shortcut and the document's actions are
                      this editor's own either way. */}
                  {/* The document's live values for every component a plugin
                      draws here: the form body, a document view and a
                      replaced action alike (\`useDocumentValues\`). */}
                  <DocumentFormSource
                    form={form}
                    contentHeld={contentHeld}
                    fields={allFields}
                    localized={collection.localized === true}
                  >
                    <DocumentActionsHost
                      input={documentActionsInput}
                      recovery={recoveryPoint}
                    >
                      <SaveWithoutPublishingBridge
                        into={saveWithoutPublishing}
                      />
                      {/* Standalone only: an embedded editor in a modal takes no
                      shortcuts. Mod+S runs the Save action, so the shortcut
                      and the button cannot save by different rules. A
                      document view owns Escape — it clears its own selections
                      — so the cancel binding is withheld there; the save
                      chords stay. */}
                      <DocumentSaveShortcuts
                        onCancel={documentView ? undefined : handleCancel}
                        hasUnsavedWork={hasUnsavedWork}
                        isSubmitting={isSubmitting}
                      />
                      {/* A plugin's replacement for a document action, drawn
                      inside the document's providers so it reads the
                      language being edited and the document's actions as
                      any surface of the editor does. */}
                      {pluginSurfaces.replacement}
                      {/* What a plugin does for every field of one of its
                      types at once, drawn or not: mounted once here, in
                      the document's own editor and never an embedded one. */}
                      <FieldTypeCompanions
                        fields={allFields}
                        control={form.control}
                      />
                      {documentView ? (
                        // The header's Languages button, for the view's own
                        // bar to place.
                        <DocumentLanguagesScope button={languagesButton}>
                          <DocumentViewBody
                            view={documentView}
                            target={{ collectionSlug, entryId: savedEntryId }}
                            form={form}
                            lock={lock}
                            recovery={recovery}
                            viewingVersion={viewingVersion}
                            recovering={recovering}
                            fields={allFields}
                            // A document view has no header, so the banner goes
                            // in among its own: an author working in the view
                            // still sees the document is in a scheduled release.
                            banner={documentBanner}
                          />
                        </DocumentLanguagesScope>
                      ) : (
                        <div className={cn("space-y-0", className)}>
                          {/* Its native submit — Enter in a field, or a
                            submit-typed Save — runs the Save action, so it
                            stores what Mod+S does and waits for what Save
                            waits for. */}
                          <SaveActionFormProvider
                            form={form}
                            recovering={recovering}
                          >
                            <CopyFromLanguageScope>
                              {/* The bar, the banners under it and the row of
                              field column and panel, in one frame shared with
                              the Single editor. The bar and banners span the
                              row, so they sit above it rather than inside the
                              measured field column. */}
                              {/* The status pill beside the title, handed to
                              the bar while the title is out of view. */}
                              <TitlePillProvider>
                                <DocumentEditorLayout
                                  place={documentPlace}
                                  frameRef={panel.measure}
                                  panelMode={panel.mode}
                                  bar={
                                    <DocumentBar
                                      mode={mode}
                                      panelMode={panel.mode}
                                      documentLocked={lock.readOnly}
                                      writesRefused={removedFromCode}
                                      isSubmitting={isSubmitting}
                                      // The whole unsaved-work state, so the restore
                                      // confirmation covers builder-held work too.
                                      hasUnsavedWork={hasUnsavedWork}
                                      autosaveEnabled={recoveryPoint.enabled}
                                      pendingRecoveryAt={
                                        recoveryPoint.pendingOfferAt
                                      }
                                      autosaveLastSavedAt={
                                        recoveryPoint.storedAt
                                      }
                                      entry={entry}
                                      collectionSlug={collection.name}
                                      hasStatus={hasStatus}
                                      // The pill reports the language being edited, matching the
                                      // bar's submit affordances. Reading the main row instead would
                                      // show "Published" beside a Publish button whenever a
                                      // translation lags its default language.
                                      documentStatus={editedStatus}
                                      historyFields={getCollectionFields(
                                        collection
                                      )}
                                      historyEnabled={historyEnabledFrom(
                                        collection
                                      )}
                                      historyRetention={historyRetentionFrom(
                                        collection
                                      )}
                                      historyLifecycle={hasStatus}
                                      localized={collection.localized === true}
                                      isPreviewAvailable={canPreview}
                                      {...(entryPreview.declaredLabel ===
                                      undefined
                                        ? {}
                                        : {
                                            previewLabel:
                                              entryPreview.declaredLabel,
                                          })}
                                      {...(canPreview &&
                                      translationMode.source === undefined
                                        ? {
                                            onTogglePreviewPane: () =>
                                              setPreviewOpen(open => !open),
                                            previewPaneOpen: previewOpen,
                                          }
                                        : {})}
                                      {...(canPreview
                                        ? {
                                            onPreview: entryPreview.openPreview,
                                          }
                                        : {})}
                                      // Withheld while the language is unknown as well as while
                                      // the entry is unsaved: a link minted without a resolvable
                                      // locale is either refused by the mint route or, if the claim
                                      // were dropped to avoid that, a grant over every translation.
                                      isLinkAvailable={
                                        !previewHeld &&
                                        savedEntryId !== "" &&
                                        linkLocale.kind !== "unresolved"
                                      }
                                      {...(shareDocument === undefined
                                        ? {}
                                        : { shareDocument })}
                                      // None for an entry that is not
                                      // translated: History keeps its word
                                      // longer where none is handed over.
                                      languagesControl={
                                        languagesButton ===
                                        undefined ? undefined : (
                                          <DocumentLanguagesButton
                                            {...languagesButton}
                                          />
                                        )
                                      }
                                      toolbarSlot={versionAwareToolbarSlots(
                                        viewedVersionHost,
                                        // A reader's page holds the slot's writes too.
                                        versionWritesHeld,
                                        "collection",
                                        controllerNames[0]
                                      )}
                                      isRailCollapsed={!panelOnScreen}
                                      onToggleRail={
                                        mode === "edit"
                                          ? panel.toggle
                                          : undefined
                                      }
                                    />
                                  }
                                  banners={
                                    <DocumentBanners
                                      documentBanner={documentBanner}
                                      lock={lock}
                                      recovery={recovery}
                                      viewingVersion={viewingVersion}
                                      versionBannerRef={setVersionBannerSlot}
                                    />
                                  }
                                  notices={
                                    <FormErrorSummary
                                      errors={errors}
                                      submitCount={submitCount}
                                      className="mx-6 mt-3"
                                    />
                                  }
                                >
                                  {/* Main column */}
                                  <div
                                    className="flex-1 min-w-0 flex flex-col mx-auto w-full"
                                    // The measure lives on the FIELD column, not on
                                    // the page: the rail is a fixed-width sibling,
                                    // so a page-level cap would bound the two
                                    // together and spend the rail's width out of
                                    // the author's. `mx-auto` centres what is left
                                    // once the rail has taken its share.
                                    style={{ maxWidth: CONTENT_MEASURE_LENGTH }}
                                  >
                                    <DocumentPlaceTabs
                                      place={documentPlace}
                                      // A plugin's tab writes through the same
                                      // form, so the bar's Save stores it, and is
                                      // held as a panel section is.
                                      form={form}
                                      documentLock={pluginLock}
                                      fieldNames={fieldNames}
                                      // A past version's tabs find its fields
                                      // among the same declarations the live
                                      // form's source holds.
                                      documentFields={allFields}
                                      localized={collection.localized === true}
                                      viewingPastVersion={
                                        viewingVersion !== null
                                      }
                                      // A tab shown on a past version reads
                                      // the version's values, not the live
                                      // form's.
                                      versionValues={
                                        historicalValues ?? undefined
                                      }
                                      // Its count reads the same comparison
                                      // the version's own bar does.
                                      versionChanges={
                                        compared?.changes ?? undefined
                                      }
                                    >
                                      {/* The title first and largest, then the slug
                                  on the line under it. The slug is a write,
                                  and the same claim withholds it. */}
                                      <DocumentTitleBlock
                                        mode={mode}
                                        titleField={titleField}
                                        documentLocked={lock.readOnly}
                                        // A save alone: the title's own `disabled`
                                        // follows it, and a recovery holds the title
                                        // read-only through the lock instead.
                                        isSubmitting={savePending}
                                        slug={
                                          slugField
                                            ? {
                                                field: slugField,
                                                locked: lock.readOnly,
                                                hasPublicAddress,
                                              }
                                            : undefined
                                        }
                                        detailsOf={detailsOf}
                                        status={
                                          hasStatus ? editedStatus : undefined
                                        }
                                      />
                                      <ReviewStatusLine
                                        status={editedStatus.status}
                                        hasWorkingDraft={
                                          editedStatus.hasWorkingDraft
                                        }
                                        part={review.part}
                                        parts={review.parts}
                                        className={DOCUMENT_COLUMN_INSET}
                                      />
                                      <StepRefusalNote
                                        refusal={review.refusal}
                                        onDismiss={review.clearRefusal}
                                        className={DOCUMENT_COLUMN_INSET}
                                      />
                                      {/* A part left in a stage the workflow
                                    no longer has: said above the form, with
                                    its leading step. */}
                                      <RemovedStageNote
                                        part={review.part}
                                        status={editedStatus.status}
                                        singular={collectionSingularLabel(
                                          collection
                                        )}
                                        workflowSlug={
                                          review.workflow?.slug ?? null
                                        }
                                        className={DOCUMENT_COLUMN_INSET}
                                      />
                                      {savedEntryId === "" ? null : (
                                        <ReviewChanges
                                          scope={{
                                            kind: "collection",
                                            slug: collection.name,
                                            entryId: savedEntryId,
                                          }}
                                          parts={review.onScreen}
                                          allParts={review.parts}
                                          hold={review.hold}
                                          className={DOCUMENT_COLUMN_INSET}
                                        />
                                      )}
                                      <EntryMetaStrip
                                        panelCarriesId={panelDocked}
                                        documentId={entry?.id}
                                      />
                                      {/* A plugin's section that asks to be met
                                    first, above the fields on a phone rather
                                    than in the sheet. */}
                                      {mode === "edit" ? (
                                        <PanelSectionsAboveForm
                                          sections={sectionsAboveForm}
                                          className={DOCUMENT_COLUMN_INSET}
                                          {...(placedSectionProps === undefined
                                            ? {}
                                            : { placedSectionProps })}
                                        />
                                      ) : null}

                                      {/* Reading a past version replaces the document rather than
                      opening beside it: the question an editor is asking is how
                      this page read then, and that is answered by the page. The
                      live form stays mounted underneath — the historical values
                      are rendered against a form of their own, so nothing typed
                      here is disturbed and nothing historical can reach a save.
                      The swap itself is the shared host's, so the Single editor
                      answers a published version through the same surface. Its
                      comparison bar is drawn among the banners under the bar. */}
                                      <ViewedVersionBody
                                        compared={compared ?? undefined}
                                        fields={
                                          shownHistoricalFields ?? contentFields
                                        }
                                        values={historicalValues ?? undefined}
                                        // A submit in flight withholds restore too: a
                                        // restore racing the ordinary save would let
                                        // completion order decide which contents
                                        // survive.
                                        // A reader's page holds restoring as well.
                                        actionsDisabled={
                                          versionWritesHeld || isSubmitting
                                        }
                                        bannerSlot={versionBannerSlot}
                                        lifecycle={hasStatus}
                                      >
                                        <EntryFormPlace
                                          kind="collection"
                                          slug={collectionSlug}
                                          entryId={entry?.id ?? null}
                                          {...(entry ? { entry } : {})}
                                        >
                                          {contentFields.length > 0 && (
                                            <div className="@4xl/content:p-8 pt-6">
                                              {/* Forward the form mode: in edit mode a blank password
                        field means "keep the current password" rather than a
                        required-field violation (see note on the layout form
                        above). */}
                                              <EntryFormContent
                                                fields={contentFields}
                                                disabled={savePending}
                                                readOnly={lock.readOnly}
                                                withCard
                                                mode={mode}
                                              />
                                            </div>
                                          )}
                                        </EntryFormPlace>
                                      </ViewedVersionBody>
                                    </DocumentPlaceTabs>
                                  </div>

                                  {/* The document panel, framed for the editor's
                                width: docked beside the fields, floating
                                over them, or a sheet on a phone. Not in
                                create mode: the entry does not exist yet, and
                                an empty column reads as a failed load. */}
                                  {mode === "edit" ? (
                                    <DocumentSidePanel
                                      mode={panel.mode}
                                      shown={panelOnScreen}
                                      onClose={panel.hide}
                                    >
                                      <EntryFormSidebar
                                        mode={mode}
                                        entry={entry}
                                        partsReading={revealWaiting}
                                        {...(savedEntryId === ""
                                          ? {}
                                          : {
                                              apiAddress: documentApiAddress({
                                                collectionSlug: collection.name,
                                                entryId: savedEntryId,
                                              }),
                                            })}
                                        detailsOf={detailsOf}
                                        hasStatus={hasStatus}
                                        // The pill's status, read from the
                                        // language being edited.
                                        documentStatus={editedStatus}
                                        {...(savedEntryId === ""
                                          ? {}
                                          : {
                                              releaseDocument: {
                                                scopeKind:
                                                  "collection" as const,
                                                scopeSlug: collection.name,
                                                entryId: savedEntryId,
                                              },
                                            })}
                                        {...(locale === undefined
                                          ? {}
                                          : { locale })}
                                        // The Review section's steps wait
                                        // for what holds the header's.
                                        reviewHold={review.stepsHold}
                                        pluginSections={pluginSurfaces.sections}
                                        {...(panelOrder === undefined
                                          ? {}
                                          : { panelOrder })}
                                        {...(pluginSurfaces.sectionProps ===
                                        undefined
                                          ? {}
                                          : {
                                              pluginSectionProps:
                                                pluginSurfaces.sectionProps,
                                            })}
                                        {...(placedSectionProps === undefined
                                          ? {}
                                          : { placedSectionProps })}
                                      />
                                    </DocumentSidePanel>
                                  ) : null}
                                </DocumentEditorLayout>
                              </TitlePillProvider>
                            </CopyFromLanguageScope>
                          </SaveActionFormProvider>
                        </div>
                      )}
                    </DocumentActionsHost>
                  </DocumentFormSource>
                </EntryFormContextProvider>
              </TranslationPanes>
            </PreviewPanes>
          </DocumentHistoryContext.Provider>
        </EntryLocaleProvider>
        {conflictDialog}
        {review.dialog}
      </UnsavedWorkProvider>
    </UnsavedChangesGuard>
  );
}
