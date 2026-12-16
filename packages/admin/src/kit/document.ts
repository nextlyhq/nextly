/**
 * `@nextlyhq/admin/kit/document`: the document surfaces.
 *
 * What a plugin's document view, action or panel works with: the document's
 * values and actions, its panel, and the save and checkpoint hooks.
 *
 * One of the kit's areas, each its own entry, so a plugin page importing a
 * part through `@nextlyhq/plugin-sdk/admin` loads that part's area and not
 * the rest of the kit. INTERNAL, and unstable as a path: plugins import
 * through the SDK, never from here (see `../kit.ts`).
 *
 * @module kit/document
 */
/**
 * Which document a field is rendered inside.
 *
 * Exported for the plugin surface: a contributed field that has to address the
 * document — to record against it, to query it, to link to it — cannot derive
 * that from the props a field receives, which name a value and nothing else.
 */
export {
  useDocumentIdentity,
  type DocumentIdentity,
} from "../components/features/entries/EntryForm/EntryFormContext";

/**
 * Which language the surrounding document is being edited in. Separate from the
 * identity for the same reason the status is: a document is the same document
 * in every language, so a consumer reading only the identity should not
 * re-render when the language changes.
 */
export {
  useDocumentLocale,
  type DocumentLocale,
} from "../components/features/entries/EntryForm/EntryFormContext";

/**
 * A field's address in its document, with a repeater's row named by its saved
 * id rather than its position. Exported for the plugin surface: a field that
 * links to a view of itself names itself by this, so the link opens the same
 * row however the rows are reordered.
 */
export {
  useFieldAddress,
  type FieldAddress,
} from "../components/features/entries/EntryForm/useFieldAddress";

/**
 * How the surrounding document stands, for a field that covers the editor's own
 * chrome. Separate from the identity deliberately: which document this is does
 * not change with the language, and how it stands does.
 */
export {
  useDocumentStatus,
  hasPendingWorkingDraft,
  type DocumentStatus,
} from "../components/features/entries/EntryForm/EntryFormContext";

/**
 * The surrounding document's full-page preview, for a field that shows the
 * page and offers to open it as the editor's own Preview action does. Null
 * wherever that action is absent.
 */
export {
  useDocumentPreview,
  type DocumentPreview,
} from "../components/features/entries/EntryForm/EntryFormContext";

/**
 * The fields an active takeover hid, for the surface that took the body over.
 *
 * A takeover collapses the form body to the takeover field alone, so the rest
 * of the entry is removed from the page rather than merely covered. Whatever
 * took the body over is the only surface left that can still show them.
 */
export {
  useEntryFieldsPanel,
  useEntryFieldsLayout,
} from "../components/features/entries/EntryForm/EntryFormContext";

export type {
  EntryFieldsGroup,
  EntryFieldsOptions,
  EntryFieldsPresentation,
} from "../components/features/entries/EntryForm/EntryFieldsPanel";

export type {
  EntryContentField,
  EntryFieldsLayout,
  EntryFieldTab,
} from "../components/features/entries/EntryForm/entry-fields-layout";

/**
 * How a surface covering the form shows one of its fields, so a refused
 * save's message offers "Show me" for it.
 */
export {
  useRevealField,
  type FieldReveal,
} from "../components/features/entries/EntryForm/field-reveal";

/**
 * A document view's second view: the document's own form body, shown in
 * place of the view's surface while the address says so (`?view=details`).
 */
export {
  DocumentDetailsBody,
  useDocumentDetails,
  useDocumentViewUnsaved,
  type DocumentDetails,
  type DocumentViewUnsaved,
} from "../components/features/entries/EntryForm/DocumentViewBody";

/**
 * A document view's History: the document's version history for the view to
 * place in its own layout, the version chosen in it, and that version's
 * Compare, Restore as draft and Back to the current draft.
 */
export {
  DocumentHistoryPanel,
  useDocumentViewHistory,
  type DocumentViewHistory,
  type DocumentViewPastVersion,
} from "../components/features/versions/document-view-history";

/**
 * A field telling the form it holds work the form's values do not contain.
 *
 * Exported for the plugin surface: a contributed field with its own editing
 * state is invisible to the dirty flag everything else is derived from.
 */
export { useReportUnsavedWork } from "../components/features/entries/EntryForm/UnsavedWorkContext";

/**
 * Says the next leave is deliberate, so the unsaved-changes guard lets it go
 * without asking: for a surface that has just asked the author itself.
 * Exported for the plugin surface.
 */
export { useLeaveWithoutWarning } from "../components/features/entries/EntryForm/UnsavedChangesGuard";

/**
 * The document's actions, for a surface drawn inside its editor: the actions
 * the header draws and running one with a true answer, the one save state,
 * committing work a surface holds before a save, and counting a write the
 * document depends on. Exported for the plugin surface: a document view
 * replaces the form body and its header with it.
 */
export {
  useDocumentActions,
  useDocumentMenuActions,
  useBeforeDocumentAction,
  useTrackedWrite,
  type DocumentActions,
  type DocumentMenuActions,
} from "../components/features/entries/EntryForm/useDocumentActionHooks";

/**
 * What would hold the document's publishing back now: each field the rules
 * its Publish judges by would refuse. Exported for the plugin surface, so a
 * view covering the form says so before Publish is pressed.
 */
export {
  useDocumentPublishHolds,
  type DocumentPublishHold,
} from "../components/features/entries/EntryForm/publish-holds";

/**
 * The document's share popover, for a view that offers "Share preview link…"
 * in a control of its own. Exported for the plugin surface.
 */
export {
  DocumentSharePreview,
  useCanSharePreview,
  type DocumentSharePreviewProps,
} from "../components/features/entries/PreviewShare/DocumentSharePreview";

export type {
  BeforeDocumentAction,
  DocumentActionOutcome,
  DocumentSaveState,
  GoingLiveStep,
  StoreReadiness,
} from "../components/features/entries/EntryForm/useDocumentActionBindings";

export type {
  ActionGroup,
  ActionPlacement,
  DocumentAction,
} from "../components/features/entries/EntryForm/document-actions";

export type { SubmitRefusal } from "../components/features/entries/EntryForm/submit-outcome";

/**
 * The header's save state and leading action, drawn for a document view that
 * replaces the header. Exported for the plugin surface, so the view shows the
 * header's own controls rather than a copy of them.
 */
export {
  DocumentSaveIndicator,
  DocumentPrimaryAction,
} from "../components/features/entries/EntryForm/DocumentSurfaceControls";

/**
 * The document's Save and Publish as a builder-density pair that says the
 * document's state on its own controls, and where the document is in its
 * life for a pill beside them. Exported for the plugin surface, so a
 * full-window editor shows the header's own model rather than a copy.
 */
export {
  DocumentSaveAndPublish,
  useDocumentLifeStage,
  type DocumentLifeStage,
} from "../components/features/entries/EntryForm/DocumentSavePublish";

/**
 * The document's Languages button as its editor draws it in the header, for a
 * full-window view's bar that replaces the header. Exported for the plugin
 * surface, so that bar shows the editor's own button rather than a copy.
 */
export { DocumentLanguages } from "../components/features/languages-menu/DocumentLanguagesScope";

/**
 * What a status-carrying Save and Publish read, decided apart from drawing
 * them: Save's "Save", "Saving…", "Retry save" or a quiet "✓ Saved", and
 * Publish's "Publishing…", "Scheduled", "Publish", "Publish changes" or a
 * quiet "Published", each first match wins, with the lifecycle Publish is
 * decided from. Exported for the plugin surface, so a Save and Publish that
 * store something other than the document (a header edited in place) read
 * their states by the same rules as the document's own, rather than by a
 * copy.
 */
export {
  publishButtonView,
  saveButtonView,
  type PublishButtonInput,
  type PublishButtonView,
  type SaveButtonInput,
  type SaveButtonView,
} from "../components/features/entries/EntryForm/save-publish-state";
export type { DocumentLifecycle } from "../components/features/entries/EntryForm/useDocumentActionBindings";

/**
 * How a document view restores its own field from a recovery point, as an edit
 * it can undo. Exported for the plugin surface.
 */
export {
  useDocumentRestore,
  type DocumentRestoreHandler,
} from "../components/features/entries/EntryForm/DocumentRestoreContext";

export {
  pillStateFromForm,
  PILL_LABEL,
  type PillState,
} from "../components/features/entries/EntryForm/panels/DocumentPanel";

/**
 * Where a saved document stands (Draft, Published or Changed), the rule the
 * entry page's status pill draws. Exported for the plugin surface, so a
 * full-window editor's pill reads the same rule rather than a copy of it.
 */
export {
  savedPillState,
  type SavedPillState,
} from "../components/features/entries/EntryForm/panels/pill-state";

/**
 * Put a contributed surface's live state somewhere a crash cannot take it.
 *
 * Exported for the plugin surface alongside the identity above: a field holding
 * its own editing state has work at risk that the form cannot see, because that
 * state does not reach the form until the surface commits it.
 */
export {
  useDocumentCheckpoint,
  type UseDocumentCheckpointOptions,
  type UseDocumentCheckpointResult,
  type AutosaveStatus,
} from "../hooks/useDocumentCheckpoint";

/**
 * A session on a second document, opened from inside the view of another:
 * its latest version, its lock, a draft save, a publish, a recovery point and
 * letting it go, each the admin's own. Exported for the plugin surface: a
 * view that edits another document in place (a site header from a page) has
 * no other way to lock, save or publish it.
 *
 * @experimental Settles with editing a second document in place.
 */
export {
  useDocumentSession,
  type DocumentSession,
  type DocumentSessionLock,
  type DocumentSessionOpen,
  type DocumentSessionOutcome,
  type DocumentSessionRefusal,
  type DocumentSessionTarget,
} from "../hooks/useDocumentSession";

export type { DocumentLockGates } from "../components/features/entries/EntryForm/document-lock-affordances";

/**
 * An admin place's renderer and its tab strip, for `plugin-sdk/admin`: a
 * plugin's own page draws the contributions sent to a place it declared with
 * the parts core's pages use.
 */
// What a plugin adds to "Choose what to publish…": a section drawn under the
// chosen parts, and a step run before they go live.
export {
  useBeforePublishParts,
  usePublishPartsSection,
  type BeforePublishParts,
  type PublishPartsChosen,
  type PublishPartsDocument,
  type PublishPartsSection,
  type PublishPartsSectionProps,
} from "../components/features/entries/publish-parts/publish-parts-sections";

// What a plugin draws once per document editor for a field type it owns.
export {
  registerFieldTypeCompanion,
  type FieldTypeCompanion,
  type FieldTypeCompanionProps,
} from "../lib/plugins/field-type-companions";

// A document's live values, for a plugin's component inside the editor.
export {
  useDocumentField,
  useDocumentFieldsOfType,
  useDocumentValues,
  type DocumentField,
  type DocumentFieldOfType,
  type DocumentFieldsOfTypeRead,
} from "../components/features/entries/EntryForm/document-values";

/**
 * Where the document being edited opens by the admin's one "open this
 * document" rule, and its list, for a document view whose way out depends on
 * them (@experimental).
 */
export {
  useDocumentOpensIn,
  type DocumentOpensIn,
} from "../lib/navigation/useDocumentOpensIn";

/**
 * The pin action's id among a document's actions, for a view that offers it
 * from its own menu through `useDocumentActions().run` (@experimental).
 */
export { PIN_TO_DASHBOARD_ACTION } from "../components/features/dashboard/pin-action-id";

/**
 * The environment's "Live" label and its details, for a full-window view's
 * own bar while it hides the admin's top bar: the admin's own mark, so a
 * view never draws a second one.
 */
export { EnvironmentBarMark } from "../components/features/environments/EnvironmentMark";
