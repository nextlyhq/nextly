"use client";

/**
 * Entry Form Context
 *
 * Provides entry-level context to all child components in the form.
 * Includes entry ID, collection slug, and other metadata needed by
 * deeply nested field components.
 *
 * @module components/entries/EntryForm/EntryFormContext
 * @since 1.0.0
 */

import type { FieldConfig } from "nextly/config";
import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
  type JSX,
} from "react";

import type { PreviewLinkDocument } from "@admin/services/previewLinkApi";

import { useOptionalEntryLocale } from "../EntryLocaleContext";

import type { EntryFieldsLayout } from "./entry-fields-layout";
import type { EntryFieldsOptions } from "./EntryFieldsPanel";

// ============================================================================
// Types
// ============================================================================

/**
 * Which language a field's surrounding document is being edited in.
 *
 * FACTS about the active language, not a rendering decision. `code` is `null`
 * for the app's default language, which is how the rest of the admin addresses
 * it — an absent `?locale=` means the default.
 */
export interface DocumentLocale {
  /** The active content locale, or `null` for the app default. */
  code: string | null;
  /** Whether the document itself is localized at all. */
  documentLocalized: boolean;
  /** Whether the active language IS the app default. */
  isDefaultLocale: boolean;
  /** Whether the active language is written right-to-left. */
  rtl: boolean;
}

export interface EntryFormContextValue {
  /**
   * ID of the entry being edited.
   * Undefined for new entries being created.
   */
  entryId?: string;

  /**
   * Collection slug/name.
   * Always present.
   */
  collectionSlug: string;

  /**
   * Whether the form is in create mode (vs edit mode).
   */
  isCreateMode: boolean;

  /**
   * Which family of document this form edits.
   *
   * Defaults to `"collection"`, so every existing provider keeps its meaning
   * without naming it. A Single is not a collection entry — it has exactly one
   * document, addressed by its own slug — and a consumer that guessed from the
   * presence of an id would be wrong for a Single that has not been
   * materialised yet.
   */
  kind: "collection" | "single";

  /**
   * How the document stands, as the editor's own status pill reads it.
   *
   * Absent when the surface does not know — a create form has no persisted
   * status, and a preview has no document at all. Absent is a real answer here
   * rather than a default: a consumer that assumed "draft" would tell an author
   * a published page was unpublished.
   */
  documentStatus?: DocumentStatus;

  /**
   * Renders the fields an active TAKEOVER field removed from the form body.
   *
   * Absent when nothing takes the body over, which is the honest answer rather
   * than an empty renderer: with no takeover nothing is hidden, and a surface
   * offering a panel for it would reserve space to display nothing.
   *
   * A closure rather than a field list, because the caller must not have to
   * know how this admin renders a field — that is `EntryFormContent`'s
   * contract, and a plugin reconstructing it would be a second renderer that
   * drifts. It is built from the form's OWN `control`, so what a takeover
   * surface draws and what the form submits are one thing; constructing a
   * second `EntryForm` would fork the form state and lose an edit made in
   * whichever copy did not save.
   *
   * Read through {@link useEntryFieldsPanel}. Handed down as context rather
   * than as a prop because a takeover field is rendered by the generic field
   * renderer, which passes four shared props to all fifteen input types and is
   * deliberately not where per-plugin wiring goes.
   */
  renderEntryFields?: (
    excludePath: string,
    options?: EntryFieldsOptions
  ) => ReactNode;

  /**
   * Where the entry page draws each of the document's fields, for a surface
   * covering it: read through {@link useEntryFieldsLayout}. Absent wherever
   * `renderEntryFields` is, for the same reasons.
   */
  entryFieldsLayout?: EntryFieldsLayout;

  /**
   * Opens the document's full-page preview, where the editor offers one.
   *
   * Read through {@link useDocumentPreview}. Absent wherever the editor's own
   * Preview action is absent, for the same reasons.
   */
  preview?: DocumentPreview;

  /**
   * The document a shared preview link names, where the editor offers to
   * share one: read through `useCanSharePreview` and drawn by
   * `DocumentSharePreview`. Absent wherever the editor's own "Share preview
   * link…" is, for the same reasons.
   */
  share?: PreviewLinkDocument;

  /**
   * The document's own fields, as the form draws them.
   *
   * A field is rendered with its own declaration and its form path, and
   * nothing about what holds it. Where it sits inside a repeater's row, its
   * address — the row named by its saved id, never its position — is read
   * from these (`useFieldAddress`). Absent where the surface does not say,
   * and then no row's field has an address.
   */
  fields?: readonly FieldConfig[];

  /**
   * Whether the document keeps recovery points, as its editor read the
   * autosave setting. Absent where the surface did not say.
   */
  keepsRecoveryPoints?: boolean;
  /**
   * The version the editor's edits began from, as its own recording reads
   * it, for a field that records its own recovery points. Absent where the
   * surface did not say.
   */
  recordingVersion?: () => string | undefined;
}

/**
 * The surrounding document's full-page preview, as the editor opens it.
 *
 * `open` is the editor's own handler, not a second way to build the address:
 * the preview renders the saved row in the language being edited, and a copy
 * resolving either of those itself would open a different page.
 */
export interface DocumentPreview {
  /**
   * Opens the preview; resolving its address may take a round trip.
   *
   * `before`, when given, runs once the preview's tab is claimed and before
   * it opens: the place for a save that brings the stored row up to what the
   * author sees, which awaited before `open` would cost the click its gesture
   * and get the tab blocked. It answers whether to go on; on `false` (or a
   * throw) the claimed tab closes and nothing opens, and it has already said
   * why. It never runs when the browser blocks the tab.
   *
   * `options.embeddedDrafts` also shows the latest saved drafts of what the
   * document embeds (a page's header, footer and components), each only where
   * the person previewing may preview it: for an editor that shows them, so
   * its preview matches what it shows. `@experimental`.
   */
  open: (
    before?: () => Promise<boolean>,
    options?: { readonly embeddedDrafts?: boolean }
  ) => void | Promise<void>;
  /**
   * Opens the preview beside the form, as the document bar's Preview press
   * does, which folds the document panel. It only opens: pressed again while
   * the pane is open, nothing changes.
   *
   * Absent where the editor offers no preview beside the form: a translation
   * view, a document view that takes the window, an editor in a modal. A
   * control offering the preview then opens it with `open`.
   */
  openBeside?: () => void;
}

/**
 * The persisted state of the document a field is inside.
 *
 * FACTS, not a rendered state. What to call a published document with local
 * edits is a question the consumer answers with `pillStateFromForm`, because
 * only the consumer knows whether IT has unsaved work — the page builder holds
 * its document outside the form until the author leaves the editor, so the
 * form's dirty flag says nothing about what is uncommitted on the canvas.
 */
/**
 * Whether a document read carries a pending working draft.
 *
 * `_isWorkingDraft` is a SYNTHETIC response field rather than a column: the
 * read path sets it only when a draft was actually overlaid onto the response,
 * and the overlay is keyed by the language being read. So it is already
 * per-language by construction — the Spanish read reports it while the English
 * read of the same document at the same moment does not.
 *
 * Two consequences this narrows once, so no caller has to know them:
 * the field is ABSENT rather than `false` when there is nothing pending, and it
 * is untyped on the wire, so every reader would otherwise write its own cast.
 *
 * @param document - an entry or single as the API returned it
 * @returns whether this language of it has a pending working draft
 */
export function hasPendingWorkingDraft(document: unknown): boolean {
  return (
    (document as { _isWorkingDraft?: unknown } | null | undefined)
      ?._isWorkingDraft === true
  );
}

export interface DocumentStatus {
  /**
   * The ACTIVE language's status, not the main row's.
   *
   * The same value the header's submit affordances answer for. Reading the main
   * row instead would show "Published" beside a Publish button whenever a
   * translation lags its default language.
   */
  status: string;
  /** Whether a published document has a pending working draft. */
  hasWorkingDraft: boolean;
}

/**
 * Which document a field is being rendered inside.
 *
 * The plugin-facing shape, and deliberately NOT a versions scope. A field that
 * wants to talk to any document API needs to know which document it is in;
 * versions is one consumer of that and should not get to define the vocabulary
 * for the rest. Mapping this to whatever a particular API wants is that API's
 * job.
 *
 * `documentId` is absent while a collection entry is being created, because
 * there is no document yet. A caller that must address one checks for it rather
 * than inventing a placeholder.
 *
 * ## Language is deliberately NOT here
 *
 * A document's identity is the same whichever language you are reading it in:
 * `posts/abc123` in Spanish and in French is one document. Folding the active
 * locale in would make this answer CHANGE as an author switches language, which
 * is wrong for every consumer that only wanted to know which document it is —
 * a related query, a link, a permission check — and convenient for the one that
 * did want the locale.
 *
 * So a surface needing the active language gets its own reader beside this one
 * rather than a widened `DocumentIdentity`. The admin already resolves it
 * internally (`useEntryLocaleContext`, `useEditorLocale`); none of that is
 * exported to plugins yet, and it becomes necessary when anything
 * plugin-contributed stores something per-language.
 *
 * The same reasoning keeps versions out: what a recording is KEYED by —
 * per author today, per document and locale later — is the versions layer's
 * decision, made by mapping this identity onto its own scope.
 */
export interface DocumentIdentity {
  kind: "collection" | "single";
  /** The collection name, or the Single's slug. */
  slug: string;
  /** The saved document's id, absent until it has been created once. */
  documentId?: string;
}

export interface EntryFormContextProviderProps {
  /**
   * ID of the entry being edited.
   */
  entryId?: string;

  /**
   * Collection slug/name.
   */
  collectionSlug: string;

  /**
   * Whether the form is in create mode.
   */
  isCreateMode?: boolean;

  /** Which family of document this form edits. Defaults to `"collection"`. */
  kind?: "collection" | "single";

  /** How the document stands. Omitted where the surface does not know. */
  documentStatus?: DocumentStatus;

  /**
   * Renders the entry's other fields for a surface that covers the form,
   * excluding the field at the path it is given.
   */
  renderEntryFields?: (
    excludePath: string,
    options?: EntryFieldsOptions
  ) => ReactNode;

  /** Where the entry page draws each field, beside `renderEntryFields`. */
  entryFieldsLayout?: EntryFieldsLayout;

  /**
   * The editor's handler for its full-page preview. Pass it exactly where the
   * editor offers its own Preview action, so a field offers one on the same
   * terms. It takes the step `DocumentPreview.open` describes.
   */
  openPreview?: DocumentPreview["open"];

  /**
   * The editor's opener for its preview beside the form. Pass it exactly
   * where the editor offers that pane; `DocumentPreview.openBeside` says
   * what it does.
   */
  openPreviewBeside?: () => void;

  /** The document a shared preview link names, where the editor offers one. */
  share?: PreviewLinkDocument | undefined;

  /** The document's own fields, for a field's address inside a row. */
  fields?: readonly FieldConfig[];

  /**
   * Whether the document keeps recovery points: its autosave setting, as the
   * editor read it. Omitted where the surface does not know, and a recorder
   * then records as it always has, leaving the server to refuse.
   */
  keepsRecoveryPoints?: boolean;

  /**
   * The version the editor's edits began from, so a field recording its own
   * recovery points records it too: see `useDocumentRecordingVersion`.
   */
  recordingVersion?: () => string | undefined;

  /**
   * Child components.
   */
  children: ReactNode;
}

// ============================================================================
// Context
// ============================================================================

const EntryFormContext = createContext<EntryFormContextValue | null>(null);

// ============================================================================
// Provider
// ============================================================================

/**
 * EntryFormContextProvider - Provides entry context to child components
 *
 * Wraps the form content to provide entry-level information like
 * entryId and collectionSlug to deeply nested field components.
 *
 * @example
 * ```tsx
 * <EntryFormContextProvider
 *   entryId={entry?.id}
 *   collectionSlug={collection.name}
 *   isCreateMode={mode === "create"}
 * >
 *   <EntryFormContent fields={fields} />
 * </EntryFormContextProvider>
 * ```
 */
export function EntryFormContextProvider({
  entryId,
  collectionSlug,
  isCreateMode = false,
  kind = "collection",
  documentStatus,
  renderEntryFields,
  entryFieldsLayout,
  openPreview,
  openPreviewBeside,
  share,
  fields,
  keepsRecoveryPoints,
  recordingVersion,
  children,
}: EntryFormContextProviderProps): JSX.Element {
  /*
   * Split into its own fields so the memo compares values rather than an object
   * the caller rebuilds each render — which is what every existing provider
   * does, and would make this context a new value on every parent render.
   */
  const status = documentStatus?.status;
  const hasWorkingDraft = documentStatus?.hasWorkingDraft;
  // The shared document by its value, as the caller builds it afresh each
  // render: the same document keeps the same object.
  const shareKey = share === undefined ? undefined : JSON.stringify(share);
  const shared = useMemo(
    () =>
      shareKey === undefined
        ? undefined
        : (JSON.parse(shareKey) as PreviewLinkDocument),
    [shareKey]
  );
  const value = useMemo(
    () => ({
      entryId,
      collectionSlug,
      isCreateMode,
      kind,
      ...(status === undefined
        ? {}
        : {
            documentStatus: {
              status,
              hasWorkingDraft: hasWorkingDraft === true,
            },
          }),
      /*
       * Spread rather than always present, matching `documentStatus` above:
       * absent means nothing takes the body over, and a consumer must be able
       * to tell that from a renderer that draws nothing.
       */
      ...(renderEntryFields === undefined ? {} : { renderEntryFields }),
      ...(entryFieldsLayout === undefined ? {} : { entryFieldsLayout }),
      // Spread for the same reason: absent means the editor offers no preview.
      // A preview beside the form comes only with the preview itself.
      ...(openPreview === undefined
        ? {}
        : {
            preview: {
              open: openPreview,
              ...(openPreviewBeside === undefined
                ? {}
                : { openBeside: openPreviewBeside }),
            },
          }),
      // Spread for the same reason: absent means nothing may be shared.
      ...(shared === undefined ? {} : { share: shared }),
      // Spread for the same reason: absent means the surface did not say.
      ...(fields === undefined ? {} : { fields }),
      // Spread for the same reason: absent means the editor did not say.
      ...(keepsRecoveryPoints === undefined ? {} : { keepsRecoveryPoints }),
      ...(recordingVersion === undefined ? {} : { recordingVersion }),
    }),
    [
      entryId,
      collectionSlug,
      isCreateMode,
      kind,
      status,
      hasWorkingDraft,
      renderEntryFields,
      entryFieldsLayout,
      openPreview,
      openPreviewBeside,
      shared,
      fields,
      keepsRecoveryPoints,
      recordingVersion,
    ]
  );

  return (
    <EntryFormContext.Provider value={value}>
      {children}
    </EntryFormContext.Provider>
  );
}

// ============================================================================
// Hook
// ============================================================================

/**
 * useEntryFormContext - Access entry form context
 *
 * Hook to access entry-level information from within form components.
 * Must be used within an EntryFormContextProvider.
 *
 * @returns Entry form context value
 * @throws Error if used outside of EntryFormContextProvider
 *
 * @example
 * ```tsx
 * function JoinField({ field }) {
 *   const { entryId, collectionSlug } = useEntryFormContext();
 *
 *   // Query entries that reference this entry
 *   const { data } = useEntries({
 *     collectionSlug: field.collection,
 *     params: {
 *       where: { [field.on]: { equals: entryId } },
 *     },
 *   });
 *
 *   return <ul>{data?.items.map(...)}</ul>;
 * }
 * ```
 */
export function useEntryFormContext(): EntryFormContextValue {
  const context = useContext(EntryFormContext);

  if (!context) {
    throw new Error(
      "useEntryFormContext must be used within an EntryFormContextProvider"
    );
  }

  return context;
}

/**
 * useOptionalEntryFormContext - Access entry form context safely
 *
 * Like useEntryFormContext but returns null if not within a provider.
 * Useful for components that may be rendered outside of a form context.
 *
 * @returns Entry form context value or null
 *
 * @example
 * ```tsx
 * function ConditionalField({ field }) {
 *   const context = useOptionalEntryFormContext();
 *
 *   if (!context?.entryId) {
 *     return <div>Save the entry first</div>;
 *   }
 *
 *   return <RelatedContent entryId={context.entryId} />;
 * }
 * ```
 */
export function useOptionalEntryFormContext(): EntryFormContextValue | null {
  return useContext(EntryFormContext);
}

/**
 * Which document the surrounding form is editing, or `null` outside one.
 *
 * Returns `null` rather than throwing, unlike {@link useEntryFormContext}. A
 * field component is rendered by the entry editor, by the Single editor, and by
 * previews and pickers that have no document at all — so "there is no document
 * here" is an ordinary answer a caller has to handle, not a programming error.
 * Throwing would make every such caller wrap this in a try/catch, and the ones
 * that forgot would break the surface they were embedded in.
 *
 * @example
 * ```tsx
 * const document = useDocumentIdentity();
 * // Recording anything against a document needs one that exists.
 * const canRecord = document?.documentId !== undefined;
 * ```
 */
export function useDocumentIdentity(): DocumentIdentity | null {
  const context = useContext(EntryFormContext);
  // One value while the document is the same, built from the fields it
  // names: a consumer memoises over it, or hands it to a memoised surface,
  // and a new object for the same document would draw that again on every
  // render of the form. Outside a form there is no kind or slug.
  const kind = context?.kind;
  const slug = context?.collectionSlug;
  const documentId = context?.entryId;
  return useMemo(
    () =>
      kind === undefined || slug === undefined
        ? null
        : { kind, slug, documentId },
    [kind, slug, documentId]
  );
}

/**
 * Whether a recorder inside the surrounding document may store recovery points.
 *
 * The editor reads the document's autosave setting once and hands the answer
 * down, so a field that records its own state (the page builder's canvas)
 * stays quiet exactly where the editor's own recording does. Without it, every
 * editing session on a document with autosave off would send recordings the
 * server refuses. Where nothing said, recording stays on: the server still
 * enforces the setting.
 *
 * Kept off the plugin-facing {@link DocumentIdentity}, which names a document
 * and nothing about how it is configured.
 *
 * @returns `false` only when the editor said the document keeps none
 */
export function useDocumentKeepsRecoveryPoints(): boolean {
  return useContext(EntryFormContext)?.keepsRecoveryPoints !== false;
}

/**
 * The version the surrounding editor's edits began from, read when a
 * recording is made, or undefined where the editor did not say.
 *
 * A recovery point restored later is saved as edits made from this version,
 * so a copy recorded over an older version is refused as a conflict rather
 * than stored over newer work. The editor's own recording carries it; a field
 * recording its own state (the Page Builder's canvas) carries it through this.
 */
export function useDocumentRecordingVersion():
  | (() => string | undefined)
  | undefined {
  return useContext(EntryFormContext)?.recordingVersion;
}

/**
 * How the surrounding document stands, or `null` when nothing knows.
 *
 * `null` rather than a throw, and `null` rather than a guessed default, for the
 * same reason {@link useDocumentIdentity} answers that way: a field renders in
 * previews, pickers and create forms where the question has no answer, and a
 * consumer told "draft" in those places would report a published page as
 * unpublished.
 *
 * @example
 * ```tsx
 * const status = useDocumentStatus();
 * // A surface with its own uncommitted work says so itself; the form's dirty
 * // flag cannot see it.
 * const state = status
 *   ? pillStateFromForm(status.status, myEditorIsDirty, status.hasWorkingDraft)
 *   : null;
 * ```
 */
/**
 * The entry's other fields, drawn — or null when there are none to draw.
 *
 * Pass the asking field's path; it is excluded from what comes back. Null has
 * one meaning for a caller, "offer no panel", and it covers both reasons that
 * can be true: there is no surrounding form to draw from — a preview, a
 * standalone harness — or there IS one and it has nothing left once this
 * field and the system's own are set aside.
 *
 * Returns the NODE rather than a renderer, which is the whole point of the
 * shape. A caller offers a region and then fills it, and those are two
 * decisions that must not disagree; handed a renderer, the only thing a caller
 * could gate on was whether the renderer EXISTED, which is true for every entry
 * form whether or not it draws anything. That is how a settings panel came to
 * be offered, reserved and opened blank. One value answers both questions, so
 * the rail and the body cannot say different things.
 *
 * Cheap to call unconditionally: this builds an element rather than rendering
 * one, and a caller that never mounts it has paid for a description nobody
 * read.
 *
 * Optional-context by construction, like {@link useDocumentIdentity}: a field
 * rendered outside an entry form is a legitimate arrangement and gets null
 * rather than a thrown error.
 */
export function useEntryFieldsPanel(
  excludePath: string,
  options: EntryFieldsOptions = {}
): ReactNode | null {
  const context = useOptionalEntryFormContext();
  return context?.renderEntryFields?.(excludePath, options) ?? null;
}

/**
 * Where the entry page draws each of the document's fields (its identity,
 * its own content, or a plugin's tab), for the surface covering it; `null`
 * where nothing covers the form, as for {@link useEntryFieldsPanel}.
 */
export function useEntryFieldsLayout(): EntryFieldsLayout | null {
  return useOptionalEntryFormContext()?.entryFieldsLayout ?? null;
}

/**
 * The surrounding document's full-page preview, or `null` where the editor
 * offers none.
 *
 * `null` covers every reason the editor's own Preview action is absent — no
 * preview configured, an entry never saved, a reader who may not mint one —
 * and outside a form. A field offering a preview of its own there would open
 * nothing, or open a page the author may not see.
 */
export function useDocumentPreview(): DocumentPreview | null {
  return useContext(EntryFormContext)?.preview ?? null;
}

/**
 * The document a shared preview link names, where the surrounding editor
 * offers to share one; null otherwise.
 */
export function useDocumentShareTarget(): PreviewLinkDocument | null {
  return useContext(EntryFormContext)?.share ?? null;
}

export function useDocumentStatus(): DocumentStatus | null {
  return useContext(EntryFormContext)?.documentStatus ?? null;
}

/**
 * Which language the surrounding form is editing, or `null` when nothing knows.
 *
 * Separate from {@link useDocumentIdentity} rather than folded into it, because
 * they answer about different things: a document's identity is the same
 * whichever language you read it in. Widening the identity would make every
 * consumer of it re-render on a language switch that changed nothing they read.
 *
 * `null` has one meaning — the language is not knowable here. That covers a
 * field outside any form, and a field inside one that carries no locale
 * context: an embedded quick-edit renders fields without one, and answering
 * "unlocalized" there would describe a localized collection wrongly.
 *
 * @example
 * ```tsx
 * const locale = useDocumentLocale();
 * // A per-language surface has nothing to key on until the language is known.
 * const key = locale ? `${locale.code ?? "default"}` : null;
 * ```
 */
export function useDocumentLocale(): DocumentLocale | null {
  const form = useContext(EntryFormContext);
  const locale = useOptionalEntryLocale();
  if (!form || !locale) return null;
  return {
    // `undefined` on the context means the app default is in use; `null` is the
    // same fact spelled so a consumer can hold it in a key or a query param.
    code: locale.locale ?? null,
    documentLocalized: locale.collectionLocalized,
    isDefaultLocale: !locale.isNonDefaultLocale,
    rtl: locale.rtl,
  };
}
