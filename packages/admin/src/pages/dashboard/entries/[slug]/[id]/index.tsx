"use client";

/**
 * Edit Entry Page
 *
 * Page component for editing existing entries in a collection.
 * Uses the collection schema to render the appropriate form fields
 * via the EntryForm component, pre-populated with existing entry data.
 *
 * @module pages/dashboard/entries/[slug]/[id]
 * @since 1.0.0
 */

import { Alert, AlertDescription, Button } from "@nextlyhq/ui";
import type React from "react";
import { useEffect, useRef, useState } from "react";

import { usePinAction } from "@admin/components/features/dashboard/pin-action";
import {
  entryDisplayTitle,
  entryTitleValue,
} from "@admin/components/features/entries/entry-title";
import {
  DocumentLockBanner,
  EntryForm,
  getCollectionFields as getEntryFormFields,
  UnsavedChangesGuard,
  useDocumentLockSurface,
  type DocumentViewMount,
  type EntryFormCollection,
} from "@admin/components/features/entries/EntryForm";
import { documentViewMount } from "@admin/components/features/entries/EntryForm/document-view-mount";
import { DOCUMENT_COLUMN_INSET } from "@admin/components/features/entries/EntryForm/DocumentEditorLayout";
import { DocumentViewGate } from "@admin/components/features/entries/EntryForm/DocumentViewGate";
import {
  UnsavedWorkProvider,
  useUnsavedWork,
} from "@admin/components/features/entries/EntryForm/UnsavedWorkContext";
import { PublishPartsSectionsHost } from "@admin/components/features/entries/publish-parts/publish-parts-sections";
import {
  pageActions,
  useDocumentPublishing,
} from "@admin/components/features/entries/publish-parts/useDocumentPublishing";
import {
  isRemovedFromCode,
  removedEntityHasNoTable,
} from "@admin/components/features/entries/removed-from-code-notice";
import { RemovedFromCodeNotice } from "@admin/components/features/entries/RemovedFromCodeNotice";
import { fieldLabelIn } from "@admin/components/features/entries/shared-changes/shared-changes-copy";
import { useScheduleDocumentAction } from "@admin/components/features/releases/ScheduleDocumentAction";
import { ScheduledReleaseBanner } from "@admin/components/features/releases/ScheduledReleaseBanner";
import { useLanguageAddressRedirect } from "@admin/components/features/translations/page/useLanguageAddressRedirect";
import { autosaveEnabledFor } from "@admin/components/features/versions/autosave-interval";
import {
  CONTENT_PAGE_MEASURE,
  CONTENT_MEASURE_LENGTH,
} from "@admin/components/layout/content-measure";
import { MeasuredPageFrame } from "@admin/components/layout/MeasuredPageFrame";
import { PageContainer } from "@admin/components/layout/page-container";
import {
  useCollectionFoldedPanel,
  useEditorFoldablePanel,
} from "@admin/components/layout/PanelFold";
import { Breadcrumbs } from "@admin/components/shared";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { EditorOutline } from "@admin/components/shared/loading-frame/outlines";
import { useMonoFaceReady } from "@admin/components/shared/loading-frame/use-mono-face-ready";
import { PluginSlot } from "@admin/components/shared/plugin-slot";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { WayBackLink } from "@admin/components/shared/way-back-link";
import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useEntryReadStart } from "@admin/hooks/queries/entry-read-start";
import { useCollectionSchema } from "@admin/hooks/queries/useCollections";
import { useEntry } from "@admin/hooks/queries/useEntry";
import { usePlaceStartupReads } from "@admin/hooks/queries/usePluginRoute";
import { useRecordOpen } from "@admin/hooks/queries/useRecentItems";
import { useStartReleasesContaining } from "@admin/hooks/queries/useReleasesContaining";
import {
  useStoredEntry,
  useWithStoredReferences,
} from "@admin/hooks/queries/useStoredReferences";
import { useStartRecoveryPointRead } from "@admin/hooks/useAutosaveRecovery";
import { useAsksTranslationStatus } from "@admin/hooks/useCanRequest";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { autosaveScopeFor } from "@admin/hooks/useDocumentAutosave";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import { useEditorLocale } from "@admin/hooks/useEditorLocale";
import { useLocalization } from "@admin/hooks/useLocalization";
import { useTranslationMode } from "@admin/hooks/useTranslationMode";
import { editsOffered, useUpdateAnswer } from "@admin/hooks/useUpdateAnswer";
import { apiErrorMessage, isApiError } from "@admin/lib/api/parseApiError";
import { labelInSentence } from "@admin/lib/collection-label";
import type { ShownCopy } from "@admin/lib/document-version";
import { navigateTo } from "@admin/lib/navigation";
import { useContentTrail } from "@admin/lib/navigation/content-trail";
import { openedOutcomeOf } from "@admin/lib/navigation/opened-document";
import {
  getComponent,
  type CustomEditViewProps,
} from "@admin/lib/plugins/component-registry";
import {
  documentViewMissing,
  editViewHasPages,
  editViewPage,
} from "@admin/lib/plugins/document-view-registry";
import { entryKeys } from "@admin/services/entryApi";
import { getCollectionFields } from "@admin/types/collection";

// ============================================================================
// Types
// ============================================================================

/**
 * Props for the EditEntryPage component.
 * Params are injected by the routing system.
 */
interface EditEntryPageProps {
  /**
   * `view` is present on a document-view address
   * (`/admin/collections/<slug>/<id>/<view>`), which this page also answers.
   */
  params?: { slug?: string; id?: string; view?: string };
}

// ============================================================================
// Sub-components
// ============================================================================

/**
 * Breadcrumb navigation for the edit entry page.
 */
function EditEntryBreadcrumbs({
  collectionSlug,
  collectionLabel,
  entryTitle,
}: {
  collectionSlug: string;
  collectionLabel: string;
  entryTitle: string;
}) {
  // Where the entry sits, by the one trail model, as the default editor's.
  const trail = useContentTrail({
    kind: "entry",
    collection: collectionSlug,
    plural: collectionLabel,
    listHref: buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: collectionSlug }),
    title: entryTitle,
  });
  return (
    <Breadcrumbs
      items={[
        ...trail.steps.map(step => ({ ...step })),
        { label: trail.current },
      ]}
    />
  );
}

/**
 * Loading skeleton for the edit entry page.
 */
function EditEntryPageSkeleton() {
  // The editor's outline, the one the frame drew for this address while the
  // session was checked: the bar's controls at once, then the fields and the
  // side panel at the editor's own geometry.
  return (
    <EditorOutline
      sideWidth={320}
      columnClassName={DOCUMENT_COLUMN_INSET}
      columnStyle={{ maxWidth: CONTENT_MEASURE_LENGTH }}
    />
  );
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * The name of a collection's list, as its list and the editor's trail say it:
 * the plural ("Pages"), else its label; none where it is not read or names
 * neither, since its slug is the code's name, never an author's.
 */
function listLabelOf(
  collection: { label?: string; labels?: { plural?: string } } | undefined
): string | undefined {
  return collection?.labels?.plural || collection?.label || undefined;
}

/**
 * Whether the entry's read was answered "not found": the entry does not
 * exist, or it was deleted. Asked of the entry's own read, so a collection
 * the server cannot find is not taken for a missing entry.
 */
function isEntryNotFound(error: unknown): boolean {
  return isApiError(error) && error.code === "NOT_FOUND";
}

/**
 * A missing entry, in plain words naming its kind by the collection's label
 * for one entry ("This page doesn't exist, or it was deleted."); "entry"
 * where the collection names none. The label reads as the admin's other
 * sentences read it (`labelInSentence`). A collection's bare `label` is not
 * used: it often names the list ("Pages"), which would not read as one entry.
 */
function missingEntryWords(
  collection: { labels?: { singular?: string } } | undefined
): string {
  const singular = collection?.labels?.singular?.trim();
  const kind = singular ? labelInSentence(singular) : "entry";
  return `This ${kind} doesn't exist, or it was deleted.`;
}

/**
 * What the page calls the entry: its title by the shared order, so this
 * heading and the version comparison's name the same document the same way,
 * or "Untitled" for an entry saved before it was titled, as its editor says.
 */
function getEntryTitle(
  entry: Record<string, unknown>,
  useAsTitle?: string
): string {
  return entryDisplayTitle(entry, useAsTitle);
}

// ============================================================================
// Component
// ============================================================================

/**
 * Edit Entry Page
 *
 * Displays a form for editing an existing entry in a collection.
 * The form fields are dynamically generated based on the collection schema
 * and pre-populated with the entry's current data.
 *
 * @param props - Page props with route params
 * @returns Edit entry page component
 */
export default function EditEntryPage({
  params,
}: EditEntryPageProps): React.ReactElement {
  const slug = params?.slug;
  const id = params?.id;
  // What the parts plugins add to this page read as they open, started as
  // the page first renders, beside its own reads rather than after them; the
  // editor waits a moment for them, so their parts are drawn in place.
  // The page's own place, and the form inside its editor.
  const known = slug !== undefined && id !== undefined;
  const partsStartup = usePlaceStartupReads([
    {
      place: "collection.edit",
      ids: known ? { collection: slug, entryId: id } : null,
    },
    {
      place: "entry.form",
      ids: known ? { kind: "collection", slug, entryId: id } : null,
    },
  ]);
  // The monospace face the editor's address and ID are set in, asked for as
  // the page opens, so it loads beside the page's reads and the editor is
  // drawn in it rather than in a stand-in it then swaps out.
  const monoFaceReady = useMonoFaceReady();

  // The panel folded, where the collection's plugin says its document
  // screens start so, as the frame's outline of this address was drawn.
  // Above every return, as a hook, so the loading outline is folded too.
  useCollectionFoldedPanel(slug);

  // The panel folds away as the person last left an editor, from the
  // toggle at the bar's left end, unless the plugin's fold above holds.
  useEditorFoldablePanel(slug);

  // Active content language for this editor. `undefined` = the app's default locale
  // (the backend resolves it). Switching triggers a refetch (useEntry is keyed by locale) and
  // routes saves to the chosen language (EntryForm → useUpdateEntry).
  const { locale, changeLocale, resetLocale, seedFromLocale, clearSeed } =
    useEditorLocale();

  // Read here rather than at the branch that uses it: this component returns
  // early for loading and error states, and a hook after those runs
  // conditionally.

  // Fetch enriched collection schema (component fields are populated)
  const {
    data: collection,
    isLoading: isLoadingCollection,
    error: collectionError,
  } = useCollectionSchema(slug);

  // Every language but the default is written on its translation page.
  useLanguageAddressRedirect({
    document: slug && id ? { kind: "collection", slug, id } : undefined,
    localized:
      collection !== undefined &&
      "localized" in collection &&
      collection.localized === true,
    view: params?.view,
    copyingFrom: seedFromLocale,
  });

  // Fetch entry data with relationship expansion
  // depth: 2 ensures relationship fields include display labels (title, name, etc.)
  // On a localized app, request the per-locale translation-status overview so the editor
  // can show per-language status pills. Inert (param omitted) for non-localized apps.
  const {
    defaultLocale,
    enabled: localizationEnabled,
    locales,
  } = useLocalization();
  // The overview reads every language's state, so it is asked only of a user
  // the server lets read them all; otherwise the editor would be refused.
  const asksTranslationStatus = useAsksTranslationStatus(slug ?? "");
  // Load the pending working draft in place of the live row when the
  // collection has the draft/published split enabled, so the editor shows and
  // saves onto the unpublished edits. Known from the navigation's list before
  // the schema arrives, so the reads start beside the schema's read; once it
  // has arrived, the schema says, as it does for a save.
  const readStart = useEntryReadStart(slug, collection);

  const populatedEntry = useEntry({
    collectionSlug: slug || "",
    entryId: id,
    depth: 2,
    draft: readStart.draft,
    locale,
    // Edit the ACTUAL per-locale values — disable fallback so an untranslated field
    // shows empty (not the default-language text, which a save would otherwise persist
    // as this locale's translation). sourceEntry (below) supplies the default-language
    // hint. Gated on localizationEnabled so a non-localized app sends no fallback param.
    fallbackLocale: localizationEnabled ? "none" : undefined,
    translationStatus: asksTranslationStatus,
    // Once it is known whether the collection keeps drafts: asked before, the
    // entry is read as published and then again as its draft.
    enabled: readStart.ready,
    // The stored read below comes in this read's answer: one request.
    carriesStored: true,
  });
  // The same document as stored, read in the same language and view. The
  // populated read above leaves out a related item the editor may not read,
  // and the form saves the whole entry back, so the editor edits the two
  // merged: such an item stays in the form as a placeholder, and a save keeps
  // it unless the editor removes it.
  const storedEntry = useStoredEntry({
    collectionSlug: slug,
    entryId: id,
    draft: readStart.draft,
    locale,
    fallbackLocale: localizationEnabled ? "none" : undefined,
    // Held as the populated read above is.
    enabled: readStart.ready,
  });
  const {
    document: entry,
    isLoading: isLoadingEntry,
    error: entryError,
    latest: entryLatest,
  } = useWithStoredReferences({
    // The fields the form renders, so the merge and the form read one list.
    fields: collection
      ? getEntryFormFields(collection as unknown as EntryFormCollection)
      : undefined,
    populated: populatedEntry,
    stored: storedEntry,
    scope: JSON.stringify([slug, id, locale]),
    documentKey: entryKeys.detail(slug ?? "", id ?? ""),
  });

  // While translating a non-default language, also load the default-language entry so
  // the editor can show the source text inline on each translatable field (spec §10). Gated so
  // it only fires when actually translating another language; editing the default language reuses
  // the primary fetch above (same cache key) and needs no source copy.
  const isNonDefaultLocale =
    !!locale && !!defaultLocale && locale !== defaultLocale;
  /*
   * Called HERE, above this component's loading and error returns, because it
   * is a hook and the page returns early several times below. What it produces
   * is only read once those guards have passed; while the collection is still
   * loading it reports no action, which is correct — there is nothing on screen
   * to contribute one to.
   */
  // The reader's own pin of this entry, offered beside "Schedule…".
  const pin = usePinAction(
    id && slug
      ? { targetType: "collection", targetSlug: slug, entryId: id }
      : null
  );
  // Schedule…, on the Publish split: on its own at a time, with a release or
  // in a new one. A release of its own is named after the entry as it is
  // SAVED, the version the release ships, so a title typed and not yet saved
  // does not name a release it is not in.
  const schedule = useScheduleDocumentAction({
    scopeKind: "collection",
    scopeSlug: slug,
    entryId: id,
    lifecycleEnabled: collection?.status,
    onDefaultLocale: !isNonDefaultLocale,
    documentTitle: () =>
      entry ? entryTitleValue(entry, collection?.admin?.useAsTitle) : undefined,
    // With no drafts, a save of a live entry is published at once.
    savesGoLive:
      collection?.draftsEnabled !== true && entry?.status === "published",
    // A release moves every language of a translated entry together. The
    // collection read carries `localized`, which the admin's Collection type
    // does not declare, so it is narrowed here rather than cast.
    languages:
      localizationEnabled &&
      collection !== undefined &&
      "localized" in collection &&
      collection.localized === true
        ? locales.map(each => each.label)
        : undefined,
  });
  // How to read the copy the editor shows, filled by the editor once it is drawn, so a publish
  // of chosen parts is refused when the entry changed since the editor opened it.
  const shownCopy = useRef<(() => ShownCopy) | null>(null);
  // What Publish runs, and "Choose what to publish…" on its menu: each language, and separately
  // the shared fields. A translated entry offers its languages; one that is not offers the
  // shared fields, which are the whole document.
  const publishing = useDocumentPublishing({
    target: slug && id ? { kind: "collection", slug, id } : undefined,
    document: entry,
    shown: () => shownCopy.current?.(),
    // Refusals that name fields say them by label, as the form does.
    fieldLabelOf: fieldLabelIn(collection?.fields ?? []),
    lifecycleEnabled: collection?.status,
    translated:
      localizationEnabled &&
      collection !== undefined &&
      "localized" in collection &&
      collection.localized === true,
    locales,
    currentLocale: locale,
    defaultLocale,
    editorPath:
      slug && id ? buildRoute(ROUTES.COLLECTION_ENTRY_EDIT, { slug, id }) : "",
  });
  const { translateFrom, enterTranslationMode, exitTranslationMode } =
    useTranslationMode({ activeLocale: locale, defaultLocale });
  // The language the source is read AT. Translation mode names it explicitly;
  // otherwise the inline hint's source has always been the app default.
  const { data: sourceEntry } = useEntry({
    collectionSlug: slug || "",
    entryId: id,
    depth: 2,
    locale: translateFrom ?? defaultLocale,
    enabled: isNonDefaultLocale || !!translateFrom,
  });

  const isLoading = isLoadingCollection || isLoadingEntry;
  const error = collectionError || entryError;
  // The tab names the entry as the page heading does, once both the entry and
  // the collection that says which field titles it have arrived. Above the
  // loading and error returns below, because it is a hook.
  const shownTitle =
    entry && collection && id
      ? getEntryTitle(entry, collection.admin?.useAsTitle)
      : undefined;
  useDocumentTitle(shownTitle);
  // Recorded as the person's most recent item once the entry is on screen,
  // so Recent and ⌘K bring them back to it. Recent keeps its row from the
  // first draw, and is told here when there is no entry to show in it.
  useRecordOpen(
    id && slug ? { targetType: "entry", targetSlug: slug, entryId: id } : null,
    openedOutcomeOf({
      loading: isLoading,
      title: error ? undefined : shownTitle,
    })
  );

  // Resolved here, above this component's loading and error returns, for the
  // reason the hooks above give: whether a custom view renders decides whether
  // THIS page claims the document, and a hook cannot be asked that after a
  // return. The registration hook has run, so the registry can answer.
  const registeredEditView =
    collection?.admin?.components?.views?.Edit?.Component;
  /*
   * The page of the collection's own edit view this address names, if any: a
   * view declared on the slug that draws the edit view itself. The edit view
   * draws it, so it is not a document view of its own.
   */
  const editPage = editViewPage(slug, params?.view, registeredEditView);
  /*
   * The plugin view this address names, if any. While one is routed this page
   * is that view's host: the custom edit view and the edit form's injection
   * slots belong to the edit screen, which this is not.
   */
  const documentView =
    editPage === undefined ? entryDocumentView(params) : undefined;
  const customEditViewPath = documentView ? undefined : registeredEditView;
  const CustomEditView = customEditViewPath
    ? getComponent<CustomEditViewProps>(customEditViewPath)
    : undefined;

  /*
   * A custom edit view replaces the FORM, not the facts about the document, so
   * it takes the same claim the default editor takes. Without one it never
   * announces itself to the lock, so a colleague opening the same document is
   * told nobody holds it, and the editor is shown no holder and offered no
   * takeover — on precisely the documents a project cared enough about to build
   * a bespoke editor for.
   *
   * 🔴 Enabled ONLY on that branch. `EntryForm` claims for the default editor,
   * and claiming in both places would put two claims on one document under one
   * author, which the repository keys and releases separately. The condition is
   * the resolved component rather than the registered path, because a path that
   * resolves to nothing falls through to `EntryForm` and that branch has its
   * own claim.
   */
  // A reader gets the custom view read-only too, through the same gates a
  // colleague's claim hands it, with no claim made. While a language switch's
  // answer is on its way the view and the edit slots hold their writes as the
  // editor does, since the answer on screen grants nothing in the new one.
  const customViewAnswer = useUpdateAnswer(slug ?? "");
  // The releases list is gated, as the banner says: asked only by someone
  // who may read releases, by the admin's one releases capability.
  const canReadReleases =
    useCurrentUserPermissions().capabilities.canViewReleases;
  // A collection removed from code refuses every write to its entries, so the
  // custom view and the edit slots are handed their writes held, as a
  // reader's are, whoever opens it.
  const removedFromCode = isRemovedFromCode(collection);
  /*
   * What a custom edit view says it holds unsaved, through the same
   * `useReportUnsavedWork` a field of the default form reports through. The
   * view replaces the form, so this page guards leaving for it, as the form
   * guards leaving for the default editor. A hook, so above the returns.
   */
  const customViewUnsaved = useUnsavedWork();
  /*
   * Set once a custom edit view has deleted its document. The guard stands
   * down (nothing is left to save) and the page returns to the list on the
   * next render, after the guard has heard it: a move made in the same breath
   * as the delete would still be asked about.
   */
  const [customViewDeleted, setCustomViewDeleted] = useState(false);
  useEffect(() => {
    if (!customViewDeleted || slug === undefined) return;
    navigateTo(buildRoute(ROUTES.COLLECTION_ENTRIES, { slug }));
  }, [customViewDeleted, slug]);
  const customViewReader = customViewAnswer === "refused" || removedFromCode;
  const customViewWritesHeld =
    !editsOffered(customViewAnswer) || removedFromCode;
  const customViewLock = useDocumentLockSurface({
    readOnlyForReader: customViewReader,
    readOnlyBecause: removedFromCode ? "removed-from-code" : "access",
    scopeKind: "collection",
    slug: slug ?? "",
    entryId: id,
    latest: entryLatest,
    // 🔴 The same prerequisites the custom branch renders under, not merely a
    // resolved component. A claim taken while the entry is still loading, or
    // after it failed, heartbeats a document the editor is not looking at - and
    // on a load failure that leaves the lock endpoint reachable, colleagues are
    // told this person is editing a page that never appeared for them. A failed
    // re-read of the entry on screen is not such a failure: `error` stays
    // empty, the view stays, and so does its claim.
    enabled: Boolean(
      CustomEditView &&
        slug &&
        id &&
        !isLoading &&
        !error &&
        collection &&
        entry
    ),
  });

  /*
   * What the editor reads once it is drawn, started as the page renders, so
   * it is on its way or answered by then: which releases hold this entry (the
   * banner on either branch), and, for the default editor, the recovery point
   * it offers back. Each under the key its reader keeps it under, asked only
   * where that reader would ask it. The lock's claim stays the editor's own,
   * so a refusal holds the form read-only before any edit.
   */
  useStartReleasesContaining(
    slug && id
      ? { scopeKind: "collection", scopeSlug: slug, entryId: id }
      : undefined,
    canReadReleases
  );
  useStartRecoveryPointRead(
    collection &&
      id &&
      !CustomEditView &&
      !removedFromCode &&
      customViewAnswer !== "refused" &&
      autosaveEnabledFor(collection)
      ? autosaveScopeFor("collection", collection.name, id)
      : null
  );

  /**
   * The page's measure, on every branch.
   *
   * `CONTENT_PAGE_MEASURE` rather than a literal, and not the settings measure:
   * an entry is a document rather than a short column of labelled controls, and
   * it shares its column with the document rail. These early-return branches
   * never reach `MeasuredPageFrame`, so they read the same constant it does
   * rather than restating a width that could disagree with it.
   *
   * Every branch carries it — loading, each error state, and the editor —
   * because they are the SAME page at different moments. Measuring only the
   * editor would leave the skeleton full-width and reflow the page the instant
   * data arrived, which reads as the layout breaking rather than as content
   * appearing.
   */

  // Missing slug error state
  if (!slug) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        <Alert variant="destructive">
          <AlertDescription>
            No collection was specified in the URL.
          </AlertDescription>
        </Alert>
        <div className="mt-6">
          <WayBackLink list="collections" />
        </div>
      </PageContainer>
    );
  }

  // Every way back from this page names the collection's list as its list
  // and trail name it ("Pages"), never its slug, which is the code's name for
  // it; "the list" where the collection is not read or names no list.
  const backTo = `← Back to ${listLabelOf(collection) ?? "the list"}`;

  // Missing ID error state
  if (!id) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        <Alert variant="destructive">
          <AlertDescription>
            No entry ID was specified in the URL.
          </AlertDescription>
        </Alert>
        <div className="mt-6 flex items-center gap-2">
          <Link href={buildRoute(ROUTES.COLLECTION_ENTRIES, { slug })}>
            <Button variant="outline">{backTo}</Button>
          </Link>
          {/* A failed load while a non-default language is active is usually a
              failure of THAT fetch, and the default language is still likely to
              load — so offer the way back to it instead of stranding the
              editor with only an exit. Resetting the locale re-keys the query,
              which is the retry. */}
          {locale !== undefined && (
            <Button variant="outline" onClick={resetLocale}>
              Back to the default language
            </Button>
          )}
        </div>
      </PageContainer>
    );
  }

  // Loading state
  if (isLoading) {
    return <EditEntryPageSkeleton />;
  }

  // A collection removed from code is named, with its next step, above
  // whatever else this page has to say; where its table is gone, in place of
  // the failed read, which says nothing the notice does not.
  const removedNotice =
    slug && collection && removedFromCode ? (
      <RemovedFromCodeNotice
        entity={{
          kind: "collection",
          label: collection.label || collection.name || slug,
          slug,
        }}
        state={collection.removedFromCodeState}
      />
    ) : null;

  if (error && removedEntityHasNoTable(collection)) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        {removedNotice}
        <div className="mt-6">
          <Link href={buildRoute(ROUTES.COLLECTION_ENTRIES, { slug })}>
            <Button variant="outline">{backTo}</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  // Error state: no entry to show. A failed re-read of the entry on screen
  // keeps the editor, read-only until a read succeeds.
  if (error) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        {removedNotice ? <div className="mb-6">{removedNotice}</div> : null}
        <Alert variant="destructive">
          {/* An entry the server cannot find is said in plain words, naming
              the kind of entry; any other answer is the server's message as
              it is ("You can't see posts."). */}
          <AlertDescription>
            {!collectionError && isEntryNotFound(entryError)
              ? missingEntryWords(collection)
              : apiErrorMessage(error, "The entry couldn't be loaded.")}
          </AlertDescription>
        </Alert>
        <div className="mt-6">
          <Link href={buildRoute(ROUTES.COLLECTION_ENTRIES, { slug })}>
            <Button variant="outline">{backTo}</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  // Collection not found
  if (!collection) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        <Alert variant="destructive">
          <AlertDescription>
            Collection &quot;{slug}&quot; not found.
          </AlertDescription>
        </Alert>
        <div className="mt-6">
          <WayBackLink list="collections" />
        </div>
      </PageContainer>
    );
  }

  // Entry not found
  if (!entry) {
    return (
      <PageContainer width={CONTENT_PAGE_MEASURE}>
        <Alert variant="destructive">
          <AlertDescription>{missingEntryWords(collection)}</AlertDescription>
        </Alert>
        <div className="mt-6">
          <Link href={buildRoute(ROUTES.COLLECTION_ENTRIES, { slug })}>
            <Button variant="outline">{backTo}</Button>
          </Link>
        </div>
      </PageContainer>
    );
  }

  const collectionLabel = collection.label || collection.name || slug;
  // The trail's step leads to the collection's list, so it says what the
  // list and the default editor's trail say: the plural ("Submissions"),
  // not the one-entry label a collection may also answer as `label`.
  const listLabel = listLabelOf(collection) ?? collectionLabel;
  // Cast entry to Record<string, unknown> for getEntryTitle helper
  const entryData = entry as unknown as Record<string, unknown>;
  const entryTitle = getEntryTitle(entryData, collection.admin?.useAsTitle);
  // What a plugin is handed: the entry as the API populated it. A placeholder
  // for a link the editor cannot see is the default form's own representation,
  // not part of what a custom view or an injection slot is given.
  const apiEntryData = (populatedEntry.data ?? entry) as unknown as Record<
    string,
    unknown
  >;

  // Shared callbacks for both default and custom views
  const handleSuccess = () => {
    // Stay on edit page - success toast is shown by mutation hook
  };

  const handleDelete = () => {
    // Navigate back to entry list after deletion
    navigateTo(buildRoute(ROUTES.COLLECTION_ENTRIES, { slug }));
  };

  const handleCancel = () => {
    // Navigate back to entry list
    navigateTo(buildRoute(ROUTES.COLLECTION_ENTRIES, { slug }));
  };

  // Render custom Edit view if registered
  if (CustomEditView) {
    const customViewProps: CustomEditViewProps = {
      collectionSlug: slug,
      entryId: id,
      isCreating: false,
      initialData: apiEntryData,
      onSuccess: handleSuccess,
      onDelete: () => setCustomViewDeleted(true),
      onCancel: handleCancel,
      // The banner above says in words that changes cannot be saved while a
      // colleague holds this. Passing the same decision the banner was derived
      // from is what keeps that sentence true.
      documentLock: {
        readOnly: customViewLock.readOnly || customViewWritesHeld,
        // A view knows only these two gates, and its own writes (a save
        // among them) follow `actionsDisabled`, so a reader's view has them
        // withheld too, and so does one waiting on a language's answer.
        actionsDisabled: customViewLock.actionsDisabled || customViewWritesHeld,
      },
      // Which of the view's own pages this address names; absent on the edit
      // address. The same element is drawn for every page, so the view stays
      // mounted, with what it holds, while the address moves between them.
      ...(editPage === undefined ? {} : { view: editPage }),
    };

    return (
      <QueryErrorBoundary fallback={<PageErrorFallback />}>
        <MeasuredPageFrame
          // A view with pages of its own is a whole editor, with its own header
          // and tabs, and lays out its own columns as the default editor does.
          contentCarriesMeasure={editViewHasPages(slug, customEditViewPath)}
          breadcrumbs={
            <EditEntryBreadcrumbs
              collectionSlug={slug}
              collectionLabel={listLabel}
              entryTitle={entryTitle}
            />
          }
        >
          {/* A custom edit view replaces the FORM, not the facts about the
              document. Its editor is as able to save changes into a scheduled
              release as any other, and omitting the banner here would withhold
              the warning from precisely the documents a project cared enough
              about to build a bespoke editor for. */}
          {removedNotice}
          <ScheduledReleaseBanner
            document={{ scopeKind: "collection", scopeSlug: slug, entryId: id }}
            onDefaultLocale={!isNonDefaultLocale}
          />
          {/* Said for the same reason, about the other fact a second editor
              needs: who has this document open. The strip is silent while the
              claim is this editor's own AND nobody is waiting for it; a
              colleague who asks for the document is spoken here too, since this
              is the one live region the lock uses. */}
          <DocumentLockBanner
            notice={customViewLock.notice}
            onTakeOver={customViewLock.takeOver}
            onRequestAccess={customViewLock.requestAccess}
            onRetry={customViewLock.retryLoad}
          />
          {/* The view reports its unsaved work here, and leaving the document
              with any asks first. Moving between the view's own pages stays
              on the document, so it is not asked about. Around the box rather
              than inside it: neither draws a box of its own, and the guard
              outlives a reload of the view, which retracts its report. */}
          <UnsavedWorkProvider report={customViewUnsaved.report}>
            <UnsavedChangesGuard
              isDirty={customViewUnsaved.anyUnsaved}
              disabled={customViewDeleted}
              fields={getCollectionFields(collection)}
            >
              {/* Boxed for the same reason the injection slots are: under the
                  measured frame this is a direct child of a CSS grid, and the
                  rule that puts a child in the content column can only place a
                  generated element box. A view rooted in bare text, or in an
                  element with `display: contents`, produces none and is
                  auto-placed into a gutter. The registry imposes no
                  root-element contract, so the page provides the box. Keyed on
                  the loads of the latest version, since a view may read
                  `initialData` once, as it mounts: one that gains the document
                  starts again from the copy just loaded rather than unlocking
                  over the one before. */}
              <div key={customViewLock.reloads}>
                <PluginSlot path={customEditViewPath} props={customViewProps} />
              </div>
            </UnsavedChangesGuard>
          </UnsavedWorkProvider>
        </MeasuredPageFrame>
      </QueryErrorBoundary>
    );
  }

  // Default: render the EntryForm directly. Breadcrumbs were removed from
  // form, not the header chrome. Before/AfterEdit injection points (D23) are
  // resolved + isolated via PluginSlot around the form.
  const editComponents = documentView
    ? undefined
    : collection.admin?.components;
  const beforeEditPath = editComponents?.BeforeEdit;
  const afterEditPath = editComponents?.AfterEdit;
  const editInjectionProps: Record<string, unknown> = {
    collectionSlug: slug,
    entryId: id,
    collection: collection,
    entry: apiEntryData,
    // The gates a custom edit view receives, for a user who may only read
    // the entry: the slots open on read as the editor does, so one written to
    // change the entry is told to hold its writes. A colleague's claim is the
    // form's, below, and not stated here.
    documentLock: {
      readOnly: customViewWritesHeld,
      actionsDisabled: customViewWritesHeld,
    },
  };

  return (
    <DocumentViewGate
      missing={documentViewMissing(
        "collection",
        slug,
        params?.view,
        getCollectionFields(collection)
      )}
    >
      {/* Plugins' sections of "Choose what to publish…": registered
        inside the editor, drawn in the dialog beside it. */}
      <PublishPartsSectionsHost>
        <QueryErrorBoundary fallback={<PageErrorFallback />}>
          <MeasuredPageFrame contentCarriesMeasure>
            {/* Each injection slot gets a box of its own. Under the measured
            frame these are direct children of a CSS grid, and the rule that
            puts a child in the content column can only place a generated
            element box: a plugin whose root is bare text, or an element with
            `display: contents`, produces none and is auto-placed into a gutter
            instead. The registry imposes no root-element contract on a plugin,
            so the page provides the box rather than trusting it to. */}
            {beforeEditPath && (
              <div
                // Bounded here rather than inheriting the page, which no longer
                // caps: the frame gives the panel to the form-and-rail row, and a
                // slot outside that row would otherwise stretch the whole width.
                // Plugin content keeps the measure it had before the row took the
                // panel, so nothing a plugin renders changes shape.
                className="mx-auto w-full"
                style={{ maxWidth: CONTENT_MEASURE_LENGTH }}
              >
                <PluginSlot path={beforeEditPath} props={editInjectionProps} />
              </div>
            )}
            {schedule.dialog}
            {publishing.dialog}
            <EntryForm
              shownCopy={shownCopy}
              discardSharedChangesAsked={publishing.discardSharedChangesAsked}
              onSharedDiscardOffer={publishing.onSharedDiscardOffer}
              smartPublish={publishing.smartPublish}
              onPublishOthers={
                removedFromCode ? undefined : publishing.publishOthers
              }
              revealOutline={<EditEntryPageSkeleton />}
              revealWaiting={partsStartup.pending || !monoFaceReady}
              /* A standing fact about the whole document, so a band across the
             editor's column directly under its header, read before the fields.
             Inside the editor rather than above it: the editor's row pulls up
             over the page's top inset, and a banner placed before it slid
             under the sticky header. It does not touch the per-language
             staleness marks in the Languages menu — those answer a different
             question, and a stale translation inside a scheduled release is
             exactly where an editor needs both. */
              documentBanner={
                <>
                  {/* First in the banner order: it changes what every control
                    below means, as nothing here can be changed. */}
                  {removedFromCode ? (
                    <RemovedFromCodeNotice
                      entity={{
                        kind: "collection",
                        label: collectionLabel,
                        slug,
                      }}
                      state={collection.removedFromCodeState}
                      variant="strip"
                    />
                  ) : null}
                  <ScheduledReleaseBanner
                    document={{
                      scopeKind: "collection",
                      scopeSlug: slug,
                      entryId: id,
                    }}
                    onDefaultLocale={!isNonDefaultLocale}
                  />
                  {publishing.notice}
                </>
              }
              collection={collection as unknown as EntryFormCollection}
              entry={entry}
              mode="edit"
              /* The same destination the entry list already sends people to, and
             the replacement the header's menu now names where `Show JSON` used
             to be. The route knows how to navigate; the form does not. */
              onViewApi={() =>
                navigateTo(buildRoute(ROUTES.COLLECTION_ENTRY_API, { slug }))
              }
              /* Contributed to the editor's action model, which places them on
             the Publish split's arrow: they decide what goes live and when,
             and the toolbar is reserved for the verbs an author reaches for
             while writing. Choosing what to publish first, as it publishes
             now; then Schedule; then publishing past the review, which the
             menu sets apart. A document whose collection was removed from
             code offers none. */
              documentActions={
                removedFromCode
                  ? []
                  : pageActions(publishing, schedule.contributed, pin)
              }
              locale={locale}
              onLocaleChange={changeLocale}
              {...(seedFromLocale === undefined ? {} : { seedFromLocale })}
              onSeedHandled={clearSeed}
              sourceValues={sourceEntry}
              translation={{
                from: translateFrom,
                sourceDocument: sourceEntry,
                onEnter: enterTranslationMode,
                onExit: exitTranslationMode,
              }}
              onSuccess={handleSuccess}
              onDelete={handleDelete}
              onCancel={handleCancel}
              documentView={documentView}
              latest={entryLatest}
            />
            {afterEditPath && (
              <div
                // Bounded here rather than inheriting the page, which no longer
                // caps: the frame gives the panel to the form-and-rail row, and a
                // slot outside that row would otherwise stretch the whole width.
                // Plugin content keeps the measure it had before the row took the
                // panel, so nothing a plugin renders changes shape.
                className="mx-auto w-full"
                style={{ maxWidth: CONTENT_MEASURE_LENGTH }}
              >
                <PluginSlot path={afterEditPath} props={editInjectionProps} />
              </div>
            )}
          </MeasuredPageFrame>
        </QueryErrorBoundary>
      </PublishPartsSectionsHost>
    </DocumentViewGate>
  );
}

/** The plugin view this entry's address names, or `undefined` on its edit address. */
function entryDocumentView(
  params: EditEntryPageProps["params"]
): DocumentViewMount | undefined {
  const slug = params?.slug;
  const id = params?.id;
  const editPath =
    slug !== undefined && id !== undefined
      ? buildRoute(ROUTES.COLLECTION_ENTRY_EDIT, { slug, id })
      : undefined;
  return documentViewMount("collection", slug, params?.view, editPath);
}
