/**
 * Single Mutation Service
 *
 * Write-path service for Single documents. Handles:
 *
 * - Registry lookup via SingleRegistryService
 * - RBAC access evaluation (`update` operation)
 * - Before/after update hooks
 * - Extraction of component field data into separate comp_{slug} tables
 * - Upload field normalization (strips expanded media objects down to IDs)
 * - JSON field serialization for storage
 * - Post-update document reload with media and relationship expansion
 *
 * Delegates auto-creation, deserialization, upload expansion, and
 * relationship expansion to SingleQueryService so that the read/write
 * paths share a single implementation of those helpers.
 *
 * @module domains/singles/services/single-mutation-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";

import {
  askEachLanguage,
  withRuleLanguage,
  writeLanguagesFor,
} from "../../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { actorForWrite, type RequestActor } from "../../../auth/request-actor";
import { isFieldGroupField } from "../../../collections/fields/guards";
import type { FieldConfig } from "../../../collections/fields/types";
import { lockingReads } from "../../../database/locking-reads";
import {
  asNotMigrated,
  singleNotMigrated,
} from "../../../database/with-db-errors";
import type { RBACAccessControlService } from "../../../domains/auth/services/rbac-access-control-service";
import {
  errorEnvelopeFields,
  errorFromServiceEnvelope,
} from "../../../errors/from-service-envelope";
import { NextlyError } from "../../../errors/nextly-error";
import { rethrowIfRuleCouldNotRun } from "../../../errors/rule-could-not-run";
import {
  settleWriteParts,
  type SharedPartOf,
  withWriteParts,
  writeMovesSharedPart,
} from "../../../hooks/hook-language";
import type { HookRegistry } from "../../../hooks/hook-registry";
import {
  inTransactionHandlersFor,
  replacedByUpdate,
  runInTransactionPhaseFor,
  writtenByUpdate,
} from "../../../hooks/in-transaction-call";
import { resolveRequestFacts } from "../../../hooks/request-facts";
import { keysToSnakeCase, toSnakeCase } from "../../../lib/case-conversion";
import {
  isStatusOnlyWrite,
  restorableRowOf,
  stripImmutableSystemFields,
  valueKeysOf,
  withoutContributedColumns,
  writableBodyOf,
  writeGateFor,
} from "../../../lib/immutable-system-fields";
import {
  LIFECYCLE_STATUSES,
  isLifecycleStatus,
  transitionGrantNeeded,
  statusWordRefusal,
  stripUndefinedStatus,
  unknownStatusRefusal,
} from "../../../lib/status-transition";
import {
  buildSingleRevalidationIntent,
  readRevalidateConfig,
} from "../../../revalidation/intent-builders";
import type { RevalidationIntent } from "../../../revalidation/types";
import type { DynamicSingleRecord } from "../../../schemas/dynamic-singles/types";
import type { RelationshipDbExecutor } from "../../../services/collections/collection-relationship-service";
import { expansionAccess } from "../../../services/collections/trust-bound";
import {
  assumedBound,
  narrows,
} from "../../../services/collections/trust-grant";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import { addressableFields } from "../../../shared/addressable-fields";
import { BaseService } from "../../../shared/base-service";
import {
  SYSTEM_TIMESTAMP_KEYS,
  convertTimestampsToCamelCase,
} from "../../../shared/lib/case-conversion";
import { holdDecimalTextAsNumbers } from "../../../shared/lib/decimal-text";
import {
  keepDeniedAtStored,
  refusalIssues,
} from "../../../shared/lib/denied-change";
import { detachData } from "../../../shared/lib/detach";
import {
  hookChangedWholeNumberIssues,
  validateEntryData,
  type ValidationIssue,
} from "../../../shared/lib/entry-validation";
import {
  applyFieldReadAccess,
  applyFieldWriteAccess,
  attachFieldValidators,
  callerAccessGrants,
  hasFieldAccessRule,
  runFieldHooks,
  resolvedCallerGrants,
  type CallerGrants,
  type VisitorGrantsLoader,
} from "../../../shared/lib/field-level-registry";
import {
  coerceDateFieldsToDate,
  normalizeRelationshipFields,
  relationshipValidationView,
} from "../../../shared/lib/field-transform";
import { fieldWriteCaller } from "../../../shared/lib/field-write-caller";
import { onWrittenOf } from "../../../shared/lib/on-written";
import {
  carryStoredPasswords,
  type FieldGroupReach,
  hashPasswordFieldValues,
  reachesPasswordField,
  stripPasswordFieldValues,
  stripServerOnlyColumns,
} from "../../../shared/lib/password-fields";
import {
  assignRepeaterRowIds,
  heldRowIdsOf,
  reachesRepeaterField,
  restorePolicyOf,
  settleDeferredRowIds,
  type DeferredRowId,
} from "../../../shared/lib/repeater-row-ids";
import {
  issuesTheReaderMaySee,
  type IssueReader,
} from "../../../shared/lib/unreadable-field-issues";
import { recordWriteReceipt } from "../../../shared/lib/write-receipt";
import type { Logger } from "../../../shared/types";
import { editsOver } from "../../audit/lifecycle-fields";
import { willRecordSingleActivity } from "../../audit/record-activity";
import { keptEntryId } from "../../collections/services/collection-id";
import { fieldTrustOf } from "../../collections/services/collection-query-service";
import { publishCallerOf } from "../../collections/services/publish-gate";
import {
  judgeStatusSave,
  refuseLiveRewrite,
  refuseStatusSaveEarly,
  sharedDraftPendingOn,
  type StatusSave,
  WITHOUT_REVIEW_KEY,
  withoutReviewOfBody,
} from "../../collections/services/save-door-gate";
import * as storedFieldRead from "../../collections/services/stored-field-read";
import {
  recordTransitionEvents,
  recordWriteEvent,
} from "../../content-events/write-event";
import { holdWrite } from "../../data/held-effects/held-writes";
import {
  droppedLanguages,
  droppedLanguageValues,
} from "../../data/restore-write/dropped-language";
import { fieldGroupShapes } from "../../data/restore-write/field-group-shapes";
import { keepDeniedInstanceValuesAtHeld } from "../../data/restore-write/held-instances";
import { openRestoreSeam } from "../../data/restore-write/open-seam";
import type { RestoreWriteKey } from "../../data/restore-write/restore-write-key";
import {
  restoredChangerColumns,
  restoreIssuesOf,
} from "../../data/restore-write/restored-columns";
import {
  restoreBuckets,
  restoredDocuments,
  type RestoredDocument,
} from "../../data/restore-write/restored-documents";
import {
  type HeldRevisions,
  heldRevisionsOf,
  insertRestoredLanguageRow,
  restoredHistory,
  restoredRevision,
  type RunVersion,
  documentBeforeRestore,
  setAsideWorkingDrafts,
  storeRestoredHistory,
  storeRestoredWorkingDrafts,
} from "../../data/restore-write/restored-rows";
import { restoredStatusIssues } from "../../data/restore-write/restored-status";
import {
  recordRestoredStatusMoves,
  type RestoredLanguageMove,
  restoredLanguageMove,
} from "../../data/restore-write/restored-status-moves";
import { silentChangeIssues } from "../../data/restore-write/silent-changes";
import type {
  RestoredEntry,
  RestoredVersion,
  RestoreIssue,
  RestoreRun,
  RestoreWriteAnswer,
} from "../../data/restore-write/types";
import { refuseWriteIfRemovedFromCode } from "../../dynamic-collections/services/removed-from-code-writes";
import {
  answeredFieldGroups,
  answerWithFieldGroups,
  type AnsweredFieldGroups,
} from "../../field-groups/answered-field-groups";
import { withDeclaredNamesInside } from "../../field-groups/declared-names-inside";
import {
  directComponentFields,
  type DirectField,
} from "../../field-groups/direct-component-fields";
import {
  applyInlineFieldGroupWriteAccess,
  judgesStoredValues,
  keepDeniedAtStoredOnUpdate,
  keepDeniedFieldGroupsInDraft,
  keepDeniedInCleanedPart,
  keepDeniedInDraft,
  unreadBy,
  withStoredFieldGroups,
} from "../../field-groups/field-group-write-access";
import { liveFieldGroupReadPass } from "../../field-groups/live-read-access";
import { passwordReachOf } from "../../field-groups/password-reach";
import { readComponentSubtrees } from "../../field-groups/read-component-subtrees";
import { fieldGroupWriteAccessOf } from "../../field-groups/services/field-group-mutation-service";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import {
  judgedAsTheWriterSentIt,
  leaveOutAbsentNested,
  withoutUntouchedNewInstances,
} from "../../field-groups/untouched-new-instances";
import { resolveLocalizedFieldNames } from "../../i18n/classify-fields";
import {
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
  COMPANION_STATUS_COLUMN,
} from "../../i18n/companion-columns";
import {
  isBlank,
  companionRowExists,
  populateCompanionFields,
  readCompanionLocaleStatus,
  readCompanionLocaleStatusAll,
} from "../../i18n/companion-join";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import { forgetRecoveryPointIn } from "../../i18n/forget-recovery-point";
import {
  languagesChangedConflict,
  languagesGoingLiveFrom,
  languagesPromotedChangeReaches,
  languagesToAsk,
  unaskedLanguages,
} from "../../i18n/languages-going-live";
import { EVERY_LOCALE } from "../../i18n/locale-selector";
import {
  type LocalizationSource,
  localizationNow,
} from "../../i18n/localization-source";
import {
  hasOneLanguage,
  keepsContentPerLanguage,
  keepsStatusPerLanguageIn,
  reachesLocalizedFieldGroup,
  resolvedGroupsFirst,
} from "../../i18n/per-language-fields";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../../i18n/per-language-storage";
import { forgetRemovedRowsSuggestions } from "../../i18n/pipeline/suggestion-rows";
import {
  assertClaimsAllowed,
  assertCopySources,
  provenanceClaimsOf,
  type ProvenanceClaims,
} from "../../i18n/provenance/provenance-claims";
import {
  discardDraftProvenance,
  ownRevisionOf,
  settleLanguagesPutLive,
  settleTranslationsTogether,
} from "../../i18n/provenance/record-provenance";
import {
  assertSourcesEligible,
  refuseTranslatedCreate,
} from "../../i18n/provenance/translated-sources";
import {
  configuredLocale,
  isValidLocale,
  resolveRequestedLocale,
} from "../../i18n/resolve-locale";
import {
  buildCompanionSchema,
  type CompanionSchema,
  type SharedStructureWritten,
  sharedStructuresIn,
  splitLocalizedWrite,
} from "../../i18n/runtime/companion-io";
import {
  cachedCompanionReadiness,
  type CompanionReadiness,
  companionFoundMissing,
  companionNotReadyMessage,
  resolveCompanionReadiness,
  resolveCompanionSchemaReadiness,
  resolveCompanionWriteReadiness,
} from "../../i18n/runtime/companion-readiness";
import {
  withComponentShapes,
  withComponentShapesOf,
} from "../../i18n/runtime/component-shapes";
import { languageIsLive } from "../../i18n/runtime/language-lifecycle";
import {
  assembleStoredValue,
  sameSharedStructure,
  sameStructure,
  type SharedStructureShape,
  splitSharedStructure,
} from "../../i18n/shared-structure";
import {
  answerWithTexts,
  besideWritten,
  NO_TRANSLATION,
  readStoredTranslation,
  textsBeforeHooks,
  withTranslation,
  type StoredTranslation,
} from "../../i18n/stored-translation";
import { translatedAsStored } from "../../i18n/translated-as-stored";
import { stopReleasesHolding } from "../../releases/early-stop";
import { liveColumnNames } from "../../schema/pipeline/diff/introspect-live";
import {
  columnsDeclaredBy,
  usesJunctionTable,
} from "../../schema/services/field-column-descriptor";
import { assembleDocument } from "../../versions/assemble-document";
import { captureInTx } from "../../versions/capture-in-tx";
import {
  NO_PART,
  partOfRewrittenField,
  partsCreated,
} from "../../versions/changed-parts";
import type { VersionsDbApi } from "../../versions/db-api";
import {
  discardSharedEdits,
  type SharedDiscardDone,
} from "../../versions/discard-shared-edits";
import {
  bumpDocumentRevision,
  documentVersionOn,
  mainRowBump,
  revisionBumpColumns,
  setDocumentVersion,
  translationRevisionBumpColumns,
  translationTableOf,
  updateTimeOf,
  withoutDocumentVersionKeys,
} from "../../versions/document-revision";
import {
  draftComponentValues,
  mergeComponentPatches,
} from "../../versions/draft-components";
import {
  comparedSharedFields,
  inFieldShape,
  mayChangeShared,
  namedFieldShapes,
  refuseSaveGoingLive,
  resolveDraftHold,
  sharedEditCannotWaitRefusal,
  sharedEditTakingLanguageDownRefusal,
  structuredSharesChanged,
} from "../../versions/draft-hold";
import {
  draftDocumentFacts,
  resolveDraftOverlay,
} from "../../versions/draft-overlay";
import {
  BEFORE_RESTORE_LABEL,
  shapeDefinitionsIn,
  storeDraftSave,
} from "../../versions/draft-save";
import { isDraftSplitEligible } from "../../versions/draft-split-eligibility";
import {
  assertRewritableField,
  refuseRewrittenValue,
  rewriteLocaleFor,
  versionBodyOf,
  type FieldRewriteCopy,
  type FieldRewriteResult,
  type RewritableFieldShape,
  type SingleFieldRewriteRequest,
} from "../../versions/field-rewrite";
import {
  draftsBehindLive,
  fieldRewriteEvent,
  judgeRewriteCopies,
  judgeRewrittenCopy,
  moveRewrittenDraftBases,
  proposeRewriteCopies,
  refuseRewriteKeptByFieldRules,
  rewriteChangesShared,
  rewriteDocuments,
  type RewriteDocuments,
  rewriteShownIn,
  type RewriteCopiesDecided,
  type RewriteLiveShared,
  rewrittenCopies,
  saveRewrittenDraft,
  sharedRewriteJudgedIn,
} from "../../versions/field-rewrite-copies";
import { languagesHoldingWorkingDrafts } from "../../versions/held-working-drafts";
import { leftOverAnswered } from "../../versions/left-over-refusal";
import { leftOverText } from "../../versions/left-over-text";
import { captureLiveVersion } from "../../versions/live-version";
import { recordOverwriteIfAsked } from "../../versions/overwrite-record";
import {
  combinedDraft,
  draftsKeptByPart,
  findPartDrafts,
  holdsPendingChange,
  partKeysOf,
  partsWritten,
  publishedChangeIds,
  SHARED_DRAFT_SLOT,
  sharedFieldsJudged,
  storePartDrafts,
  takesItsLanguageDown,
  withPendingChange,
  withRowIds,
} from "../../versions/part-drafts";
import {
  leftOverRefused,
  languagesTold,
  pendingChangesInSaveOrder,
} from "../../versions/publish-all-plan";
import { hasLifecycle } from "../../versions/recorded-status";
import {
  clearLeftOverText,
  removePendingChangeJudged,
} from "../../versions/remove-pending-change";
import type { ComponentSchemas } from "../../versions/restore-snapshot";
import { resolveComponentSchemas } from "../../versions/restore-version";
import {
  restoredFromOf,
  type FieldSources,
} from "../../versions/restored-from";
import { shapeDraftSnapshot } from "../../versions/shape-draft-snapshot";
import { sharedChangeRefusalsWhereShown } from "../../versions/shared-change-where-shown";
import {
  asIdSet,
  differingFields,
  outOfDateSharedFields,
  recordSharedBase,
  releaseSharedBase,
  sharedValuesConflict,
  snapshotRecord,
  discardedSharedChanges,
  type DiscardedSharedChanges,
  takeLiveSharedValuesInto,
  takenLiveValues,
  type TakenLiveValues,
  sameSharedValue,
  wholeWritableFields,
} from "../../versions/shared-publish-base";
import {
  assertVersionNamesEvery,
  certainlyStale,
  type DecodedVersion,
  type DocumentRevisionState,
  givenOf,
  judgedLanguage,
  judgedLanguageStates,
  languagesJudged,
  movedSinceJudged,
  type PartState,
  poolRevisionReader,
  readDocumentRevision,
  refuseIfLanguageMoved,
  refuseIfMainMoved,
  releaseRunExemptFor,
  type StaleWriteHolder,
  staleVersionErrorFor,
  type VersionCheck,
  versionCheckFor,
  versionOfRevision,
} from "../../versions/stale-version";
import { shownByDueRelease } from "../../versions/stays-draft";
import {
  resolveComponentFieldMap,
  tagComponentTypes,
  containedComponentResolver,
  stripSingleComponentTags,
  tagNestedComponentTypes,
} from "../../versions/tag-component-types";
import { VersionCaptureService } from "../../versions/version-capture-service";
import { versionConflictRetries } from "../../versions/version-conflict";
import { carriesComponentValues } from "../../versions/version-language";
import {
  VersionsRepository,
  type VersionRef,
} from "../../versions/versions-repository";
import {
  keepsWaitingChangeOffline,
  leavesChangesWaiting,
} from "../../versions/waiting-change-offline";
import { workingDraftLocale } from "../../versions/working-draft-locale";
import { expandComponentFields } from "../../webhooks/expand-component-fields";
import {
  recordMutationEvent,
  recordSingleSaveActivity,
} from "../../webhooks/record-mutation-event";
import { isOutboxRecordingActive } from "../../webhooks/recording-activation";
import { componentRowPaths } from "../../webhooks/sensitive-fields";
import { statusEventsFor } from "../../webhooks/status-events";
import type { WebhookEventType, WebhookResource } from "../../webhooks/types";
import {
  recordSaveWithdrawingApprovals,
  translatedInPlace,
  withdrawApprovalsOnRewrite,
} from "../../workflows/approval-follows-content";
import { workflowAttachedTo } from "../../workflows/registry";
import { closeReviewOnDiscard } from "../../workflows/review-state-cleanup";
import type {
  SingleDocument,
  SingleResult,
  UpdateSingleOptions,
  UserContext,
} from "../types";

import {
  readCompanionValuesInTx,
  splitPendingChange,
  writeCompanionValues,
} from "./apply-pending-change";
import {
  resolveSingleForRequest,
  withDeclaredFields,
} from "./ensure-runtime-table";
import {
  liveSharedSingle,
  type LiveSharedSingle,
  withLiveStructures,
} from "./live-shared-single";
import {
  assertDraftsMayBePromoted,
  liveStoredDocument,
  promoteCallerFor,
  promotionIssues,
  readsSingleInEveryLanguage,
  type PromoteGateContext,
} from "./promote-gate";
import { runSingleAfterUpdateHooks } from "./single-after-update";
import {
  runSingleBeforeHooks,
  runSingleBeforeOperation,
  type SingleBeforeHookCall,
} from "./single-before-update";
import { readSingleForCreation } from "./single-first-row";
import type { SingleMediaUsageDeps } from "./single-media-usage";
import {
  dropRemovedRowsText,
  recordSingleProvenance,
  recordSingleUnrecordedBehind,
  singleProvenanceRecorded,
  singleSuggestionsKept,
  singleSourcePruning,
  type SingleProvenanceDeps,
} from "./single-provenance";
import {
  SingleQueryService,
  checkSingleAccess,
  getSingleHookCollection,
  singleGrantRefusal,
} from "./single-query-service";
import { applyReadShape } from "./single-read-shape";
import type { SingleRegistryService } from "./single-registry-service";
import {
  buildSingleErrorResult,
  normalizeUploadFields,
  serializeJsonFields,
  shouldTreatAsJson,
} from "./single-utils";
import {
  buildSingleWebhookDoc,
  readCompanionLocaleValues,
} from "./single-webhook-doc";

/**
 * The component instances a written component field value actually stored,
 * each paired with its slug and its written data. A single-component field
 * (`component`) yields one instance keyed by its config slug; a dynamic-zone
 * field (`components`) yields one per written block, each discriminated by
 * `_componentType` — so only the blocks the write used are returned, never the
 * whole allow-list. Used to decide whether a component write was per-locale.
 */
function writtenComponentInstances(
  fieldConfig: { component?: string; components?: string[] },
  value: unknown
): Array<{ slug: string; data: Record<string, unknown> }> {
  // Through the shared extractor: a migrated definition names its fixed slug
  // under `fieldGroup`, and a fixed instance carries no type discriminator —
  // missing the slug here labels the write's event with a null locale and
  // reads the default-locale subtree instead of the locale just written.
  const { single } = extractFieldGroupReferences(fieldConfig);
  if (single !== undefined) {
    // A fixed single-component field is one instance; with `repeatable: true`
    // the value is an array of instances, all under the same component slug.
    const slug = single;
    const items = Array.isArray(value) ? value : value != null ? [value] : [];
    return items
      .filter((d): d is Record<string, unknown> => !!d && typeof d === "object")
      .map(d => ({ slug, data: d }));
  }
  const instances = Array.isArray(value) ? value : value != null ? [value] : [];
  const out: Array<{ slug: string; data: Record<string, unknown> }> = [];
  for (const instance of instances) {
    // Asked rather than indexed. Indexing the catalog reads exactly one spelling, so an
    // instance written under the other one is skipped silently — and skipping is what loses it.
    const slug = readFieldGroupType(instance);
    if (slug !== undefined) {
      out.push({
        slug,
        data: instance as Record<string, unknown>,
      });
    }
  }
  return out;
}

/**
 * Thrown inside the write transaction when the publish/unpublish transition is
 * refused against the ROW-LOCKED status, to abort (roll back) the transaction.
 * The matching 403 is carried out-of-band on `transitionDeniedResult` rather
 * than on the error, because the adapter re-wraps a thrown error as a
 * DatabaseError when the transaction rolls back, so an `instanceof` check no
 * longer identifies it after the throw.
 */
class SingleStatusTransitionDeniedError extends NextlyError {
  constructor() {
    super({
      code: "FORBIDDEN",
      publicMessage: "Publishing this document is not allowed.",
    });
    this.name = "SingleStatusTransitionDeniedError";
  }
}

/**
 * How a rewrite of one language's pending change is judged: the version its
 * request gave, the Single's table and translation table, and the language it
 * is judged on (none where the Single keeps no translations).
 */
type SinglePendingChangeJudging = {
  check: VersionCheck;
  table: string;
  languagesTable: string | null;
  locale: string | undefined;
};

/**
 * What a rewrite of a pending change found out of date inside its transaction
 * leaves for its answer once that rolls back: the refusal's holder, the
 * judging, and the document the lock was taken on.
 */
type PendingChangeStale = {
  holder: StaleWriteHolder;
  judging?: SinglePendingChangeJudging;
  lockedId?: string;
};

/**
 * A field rewrite as a Single's write path takes it: the request, and who
 * makes it.
 *
 * @experimental
 */
export interface SingleFieldRewriteCall {
  request: SingleFieldRewriteRequest;
  /** The person it is made for; not judged when `overrideAccess` is set. */
  user?: UserContext;
  /** The system's rewrite, judged by no access rule. */
  overrideAccess?: boolean;
  authenticatedScope?: AuthenticatedScope;
  actor?: RequestActor;
  /**
   * The plugin making it, by the name it booted under: history names it.
   * Set by the plugin's own services from its identity, never from a request.
   */
  plugin?: string;
}

/** What a Single rewrite's transaction works from, once its call is judged. */
interface SingleRewriteInTx {
  call: SingleFieldRewriteCall;
  singleMeta: DynamicSingleRecord;
  field: string;
  /** Its translations table, where it keeps one that is there to write. */
  companion: CompanionSchema | null;
  /** The language a translated field is rewritten in; null for a shared one. */
  translatedIn: string | null;
  check: VersionCheck;
  staleWrite: StaleWriteHolder;
  /** The person's grants, resolved before the transaction; none for the system. */
  grants: (() => Promise<CallerGrants>) | undefined;
  actor: RequestActor;
  /** The Single's row, once locked, for an out-of-date refusal's answer. */
  locked: { id?: string };
  /**
   * For a rewrite of a shared field of a translated Single, how it is judged while it is live
   * (`sharedRewriteJudgedIn` says when): the person's update and publish told every language,
   * asked before the transaction (null where they allow it, or for the system). Absent for a
   * translated field, or a Single that keeps no translations.
   */
  sharedRewrite?: { refusal: SingleResult | null };
}

/**
 * A rewritten value as a save takes it from a caller: an expanded upload or
 * relationship reduced to the reference it stands for, so a value handed back
 * as a read gave it is stored, judged and compared as stored.
 */
function singleRewritePayload(
  fields: DynamicSingleRecord["fields"],
  field: string,
  value: unknown
): unknown {
  const data: Record<string, unknown> = { [field]: structuredClone(value) };
  const stored = storedAtTopLevel(fields);
  normalizeUploadFields(data, stored);
  normalizeRelationshipFields(data, stored);
  return data[field];
}

/**
 * The fields a Single stores at its top level, a field inside an unnamed
 * layout group included: what a rewritten value is decoded and encoded by,
 * so a field's placement in a layout cannot change how its value is stored.
 */
function storedAtTopLevel(
  fields: DynamicSingleRecord["fields"]
): DynamicSingleRecord["fields"] {
  return addressableFields(fields) as unknown as DynamicSingleRecord["fields"];
}

/**
 * The fields a Single stores at its top level whose columns `payloads` write,
 * by field name: what a save supplies, as opposed to what it carries over
 * from a draft or the live document. A field inside a group with no name is
 * among them, its column being on the row as well.
 */
function fieldsWrittenIn(
  fields: DynamicSingleRecord["fields"],
  payloads: readonly Record<string, unknown>[]
): Set<string> {
  const written = new Set<string>();
  for (const field of storedAtTopLevel(fields)) {
    const name = field.name;
    if (name === undefined) continue;
    const column = toSnakeCase(name);
    if (
      payloads.some(payload =>
        Object.prototype.hasOwnProperty.call(payload, column)
      )
    ) {
      written.add(name);
    }
  }
  return written;
}

/**
 * What a Single save is judged with: its values, the Single's fields, and who
 * makes it. Kept as one value so the judgement before the transaction and the
 * one under the row lock are the same call.
 */
/**
 * How many times an overwrite is judged and written while its Single keeps
 * moving between the two, before it is refused with nothing saved.
 */
const OVERWRITE_JUDGEMENT_ATTEMPTS = 3;

/** What an overwrite refused that way is told. */
const OVERWRITE_KEPT_CHANGING =
  "Another save kept changing this page while yours was being checked, so nothing was saved. Try again.";

/**
 * A Single's names for the status events `statusEventsFor` decides for an
 * entry's move: it publishes and unpublishes, and records no
 * `status_changed`.
 */
const SINGLE_STATUS_EVENTS: Partial<
  Record<WebhookEventType, WebhookEventType>
> = {
  "entry.published": "single.published",
  "entry.unpublished": "single.unpublished",
};

interface SaveJudgement {
  slug: string;
  data: Record<string, unknown>;
  fieldConfigs: DynamicSingleRecord["fields"];
  localizedFieldNames: ReadonlySet<string>;
  enforceLocalizedRequired: boolean;
  /** The Single's stored document id, which a read rule is handed. */
  entryId: string;
  /**
   * The language the save is in, where the Single is kept per language;
   * validators reading what it already stores read this language's value.
   */
  writeLocale: string | undefined;
  user: UpdateSingleOptions["user"];
  /** Who the refusal is told to, with the scope a key arrived with. */
  reader: IssueReader;
  /**
   * The paths that hold a value kept from the stored row because a rule
   * denies it to this writer; the whole-number rule skips them — a legacy
   * stored fraction under one is the row's own content, not this save's.
   */
  storedProvenancePaths?: ReadonlySet<string>;
}

/**
 * SingleMutationService
 *
 * Handles the write-path for Single documents. The get-style helpers
 * needed before/after the update (auto-creation, deserialization,
 * upload/relationship expansion) are delegated to the companion
 * SingleQueryService, which is constructed from the same dependencies.
 */
export class SingleMutationService extends BaseService {
  private readonly queryService: SingleQueryService;

  /**
   * Stateless version-capture service. Records a durable version snapshot
   * inside the update transaction when the single opts into versioning.
   */
  private readonly versionCapture = new VersionCaptureService();

  /**
   * Settle the translation items of each language a save puts live, once it
   * commits: a language put live may leave others made from it behind. Where
   * each language keeps its own status, a save to every language puts live
   * those it moves to published; where the Single keeps its values per language
   * but publishes as one document, a save that publishes it puts every
   * language live. A takedown, a save held as a draft, or one re-publishing
   * what was live already puts nothing live.
   */
  private async settleEveryLanguagePublished(args: {
    meta: DynamicSingleRecord;
    held: boolean;
    everyLanguage: boolean;
    languageStatus: string | undefined;
    mainStatus: unknown;
    priorMainStatus: unknown;
    priorStatuses: ReadonlyMap<string, string | null>;
    slug: string;
    documentId: string;
    savedBy: RequestActor;
  }): Promise<void> {
    // Whether each language keeps a status of its own, as the storage does.
    const perLanguage = keepsStatusPerLanguageIn(args.meta);
    await settleLanguagesPutLive({
      document: {
        scopeKind: "single",
        scopeSlug: args.slug,
        entryId: args.documentId,
      },
      changedBy: args.savedBy,
      publishes:
        !args.held &&
        (perLanguage
          ? args.everyLanguage && args.languageStatus === "published"
          : storesPerLanguage(args.meta) && args.mainStatus === "published"),
      ownsStatus: perLanguage ? "language" : "document",
      priorMainStatus: args.priorMainStatus,
      priorStatuses: args.priorStatuses,
    });
  }

  /** The site's languages as they are now: the source may be the language registry. */
  private get localization(): SanitizedLocalizationConfig | undefined {
    return localizationNow(this.localizationSource);
  }

  /** What recording a write's provenance needs of this service. */
  private get provenanceDeps(): SingleProvenanceDeps {
    return {
      adapter: this.adapter,
      logger: this.logger,
      defaultLocale: this.localization?.defaultLocale,
    };
  }

  /**
   * The Single as it stands live in this transaction, and the fields every
   * language shares in it; see `liveSharedSingle`. Read under the row lock
   * the write already holds.
   */
  private liveSharedDocument(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    entryId: string,
    companion: CompanionSchema | null,
    locale: string | null
  ): Promise<LiveSharedSingle> {
    return liveSharedSingle(
      tx,
      {
        dialect: this.dialect,
        fieldGroupDataService: this.fieldGroupDataService,
        deserialize: row =>
          this.queryService.deserializeJsonFields(
            row as SingleDocument,
            singleMeta.fields
          ),
      },
      {
        singleMeta,
        entryId,
        locale,
        // Translated or shared as the storage keeps each field (`translatedAsStored`).
        translated: translatedAsStored(
          companion?.localizedFields,
          singleMeta.fields
        ).names,
      }
    );
  }

  /**
   * The shared fields a save changes against the Single's live document, judged as a publish
   * judges shared values (`liveSharedSingle`): its field groups included, the save's values laid
   * over the live ones as a held save lays them (`mergeComponentPatches`), each field compared
   * through its view, and its junction links as sets against the links it holds now. Read on `tx`
   * under the row lock the write holds.
   */
  private async sharedFieldsSaveChanges(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      entryId: string;
      companion: CompanionSchema | null;
      /** The language written, whose field-group values are read. */
      locale: string | null;
      fieldConfigs: FieldConfig[];
      componentSchemas: ComponentSchemas | null;
      save: {
        values: Record<string, unknown>;
        components: Record<string, unknown>;
        links: Record<string, string[]>;
      };
      /** The live document's read, shared by every check of one save; read here if not given. */
      liveShared?: () => Promise<LiveSharedSingle>;
      /**
       * The field groups the save sends as the field-group save stores them, each child its
       * writer may not set kept at its value in `stored`, so a value kept is no change; as sent
       * where absent.
       */
      fieldGroupsAsSaved?: (
        components: Record<string, unknown>,
        stored: Record<string, unknown>,
        live?: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
    }
  ): Promise<string[]> {
    // The payload spells columns and keeps JSON as text: read by field name, decoded.
    const values = inFieldShape(
      namedFieldShapes(args.fieldConfigs),
      args.save.values
    );
    const touched = new Set([
      ...Object.keys(values),
      ...Object.keys(args.save.components),
    ]);
    // Translated or shared as the storage keeps each field (`translatedAsStored`): one laid out in
    // a group with no name is stored on the row, and a relation kept in a junction is every
    // language's, whatever either declares.
    const translated = translatedAsStored(
      args.companion?.localizedFields,
      args.fieldConfigs
    );
    const edited = mayChangeShared(
      args.fieldConfigs,
      touched,
      translated.whole,
      args.singleMeta
    )
      ? await this.sharedValuesSaveChanges(tx, { ...args, values, touched })
      : [];
    const links = await this.linksChanged(tx, {
      singleMeta: args.singleMeta,
      entryId: args.entryId,
      fieldConfigs: args.fieldConfigs,
      links: args.save.links,
    });
    return [...edited, ...links.filter(name => !translated.names.has(name))];
  }

  /** {@link sharedFieldsSaveChanges} of the values and field groups a save sets, not its links. */
  private async sharedValuesSaveChanges(
    tx: TransactionContext,
    args: Parameters<SingleMutationService["sharedFieldsSaveChanges"]>[1] & {
      values: Record<string, unknown>;
      touched: ReadonlySet<string>;
      /**
       * The document the save's values are laid over, and the fields judged: the live one and the
       * fields the save sends, unless a promoted draft is judged.
       */
      against?: { base: Record<string, unknown>; judged: ReadonlySet<string> };
    }
  ): Promise<string[]> {
    const { values, touched } = args;
    const { live, asRecorded, shared, views } = args.liveShared
      ? await args.liveShared()
      : await this.liveSharedDocument(
          tx,
          args.singleMeta,
          args.entryId,
          args.companion,
          args.locale
        );
    const judged = args.against?.judged ?? touched;
    const base = args.against?.base ?? live;
    // The field groups as the field-group save stores them, laid over the document the save is
    // laid over: a child its writer may not set is kept there, so it is no change.
    const components = args.fieldGroupsAsSaved
      ? await args.fieldGroupsAsSaved(args.save.components, base, live)
      : args.save.components;
    // As the live document and a held draft hold it, its field groups inside containers too.
    const intended = asRecorded(
      mergeComponentPatches(
        { ...base, ...values },
        tagComponentTypes(
          components,
          args.fieldConfigs,
          slug => args.componentSchemas?.get(slug)?.fields
        ),
        args.fieldConfigs,
        args.componentSchemas
      )
    );
    // Each structured container by its shared structure alone: its text is its language's.
    return [
      ...differingFields(
        comparedSharedFields(shared, args.fieldConfigs, args.singleMeta).filter(
          name => judged.has(name)
        ),
        intended,
        live,
        views
      ),
      // Each container's shape read with the components it places, as the write splits it.
      ...structuredSharesChanged(
        await withComponentShapes(
          args.companion?.localizedFields ?? [],
          tx.getDrizzle()
        ),
        intended,
        live,
        judged
      ),
    ];
  }

  /**
   * The junction-backed fields whose links `links` changes against the links the Single holds,
   * each compared as a set, since a junction keeps no order. Read on `tx`.
   */
  private async linksChanged(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      entryId: string;
      fieldConfigs: FieldConfig[];
      links: Record<string, string[]>;
    }
  ): Promise<string[]> {
    const names = Object.keys(args.links);
    if (names.length === 0) return [];
    const live = await this.queryService.readManyToManyLinks({
      executor: tx.getDrizzle<RelationshipDbExecutor>(),
      sourceTable: args.singleMeta.tableName,
      entryId: args.entryId,
      fields: args.fieldConfigs,
    });
    return names.filter(
      name =>
        !sameSharedValue(asIdSet(args.links[name]), asIdSet(live[name] ?? []))
    );
  }

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly singleRegistryService: SingleRegistryService,
    private readonly hookRegistry: HookRegistry,
    private readonly fieldGroupDataService?: FieldGroupDataService,
    private readonly rbacAccessControlService?: RBACAccessControlService,
    // i18n: when set and the single is localized, writes route translatable field
    // values to the companion `single_<slug>_locales` row for the write's locale.
    private readonly localizationSource?: LocalizationSource
  ) {
    super(adapter, logger);
    this.queryService = new SingleQueryService(
      adapter,
      logger,
      singleRegistryService,
      hookRegistry,
      fieldGroupDataService,
      rbacAccessControlService,
      localizationSource,
      undefined,
      // This service's own judgement, asked when a read shows a pending change
      // to a caller who may publish and not update.
      args => this.workingDraftPromotionRefused(args)
    );
  }

  /**
   * Where this service's Single gate and field rules read a visitor's Public
   * grants: the read service's, built over the same database and
   * access-control service, so a Single's writes and reads judge one Public
   * role.
   */
  private get fieldRuleVisitor(): VisitorGrantsLoader | undefined {
    return this.queryService.fieldRuleVisitor;
  }

  /**
   * The grants a refusal over shared fields names the caller's readable
   * fields by, from inside the write's transaction: those resolved before it
   * opened where the promotion gate asks, and otherwise read on `tx`. A
   * trusted write resolves none beforehand, yet a routed one still answers to
   * the field read rules, and a read on the pool would run outside the
   * transaction and, for a visitor's Public role, wait on the connection the
   * transaction holds.
   */
  private sharedConflictGrants(
    tx: TransactionContext,
    options: {
      user?: Record<string, unknown>;
      authenticatedScope?: AuthenticatedScope;
    },
    resolved: (() => Promise<CallerGrants>) | undefined
  ): () => Promise<CallerGrants> {
    return (
      resolved ??
      callerAccessGrants(
        options.user,
        options.authenticatedScope,
        tx.getDrizzle(),
        this.fieldRuleVisitor
      )
    );
  }

  // ============================================================
  // Public API
  // ============================================================

  /**
   * Update a Single document by slug.
   *
   * Auto-creates the document if it doesn't exist, then applies the
   * provided partial data.
   */
  /**
   * The schema of a translated Single's translations table; null for a Single
   * without languages, which has no shared values apart from its languages'.
   */
  /**
   * The stored value an update's containers are written over, for the two
   * steps that pair what it sends with what is stored: the passwords it keeps
   * (`carryStoredPasswords`) and the repeater row ids it keeps
   * (`assignRepeaterRowIds`). `stored` is the document as stored, hashes
   * included; a translated container's stored value is the write language's
   * row of the translations table. `undefined` where the fields hold neither
   * a password nor a repeater, so such an update reads nothing more; read
   * whatever they hold where no `reach` is given.
   */
  private async storedContainersForWrite(args: {
    stored: Record<string, unknown>;
    fields: Parameters<typeof carryStoredPasswords>[2];
    reach?: FieldGroupReach;
    companion: CompanionSchema | null;
    writeLocale: string | undefined;
    documentId: string;
    mainTableName: string;
  }): Promise<Record<string, unknown> | undefined> {
    if (
      args.reach !== undefined &&
      !reachesPasswordField(args.fields, args.reach) &&
      !reachesRepeaterField(args.fields, args.reach)
    ) {
      return undefined;
    }
    // Read only once the translations table is there: before its migration,
    // a translated value is still on the Single's own row, in `stored`.
    const companion =
      args.companion &&
      args.writeLocale !== undefined &&
      (await resolveCompanionReadiness(this.adapter, {
        companionTableName: args.companion.companionTableName,
        mainTableName: args.mainTableName,
        localizedColumns: args.companion.localizedFields.map(f => f.column),
      })) === "ready"
        ? args.companion
        : null;
    const [row] =
      companion && args.writeLocale !== undefined
        ? await this.adapter.select<Record<string, unknown>>(
            companion.companionTableName,
            {
              where: {
                and: [
                  {
                    column: COMPANION_PARENT_COLUMN,
                    op: "=",
                    value: args.documentId,
                  },
                  {
                    column: COMPANION_LOCALE_COLUMN,
                    op: "=",
                    value: args.writeLocale,
                  },
                ],
              },
            }
          )
        : [];
    // Each translated value, by its field's name rather than its column's.
    // A container with one structure is its stored structure with the
    // language's text on it: the language row holds that text alone, and
    // the structure holds what is never translated, a password's hash among
    // it, which the carry puts back.
    const translated: Record<string, unknown> = {};
    for (const field of companion?.localizedFields ?? []) {
      const value = row?.[field.name] ?? row?.[field.column];
      if (field.sharedStructure !== undefined) {
        const structure = args.stored[field.name] ?? args.stored[field.column];
        if (structure !== undefined && structure !== null) {
          translated[field.name] = assembleStoredValue(
            structure,
            value === undefined || value === null ? [] : [value],
            field.sharedStructure
          );
        }
        continue;
      }
      if (value !== undefined) translated[field.name] = value;
    }
    return { ...args.stored, ...translated };
  }

  /**
   * `stored`, the Single in the language a save of it writes, as its editors
   * are shown it: with the change it holds in that language, where it keeps
   * one, and none of its password hashes.
   */
  private async asItsEditorsSeeIt(args: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    stored: Record<string, unknown>;
    locale: string | undefined;
    /**
     * The transaction every read here runs on, where one is open: the rewrite's own, or a
     * caller's the save joins (`readBeforeTransaction`). Without one, they run on the pool.
     */
    tx?: TransactionContext;
    /**
     * Whether the save takes its language down (`takesItsLanguageDown`): its document is then the
     * language's own part over the live Single, the shared part left held.
     */
    takesItsLanguageDown?: boolean;
  }): Promise<Record<string, unknown>> {
    const { singleMeta, stored } = args;
    const fields = singleMeta.fields ?? [];
    const executor = args.tx?.getDrizzle();
    // By the rule every read of "the draft" uses, so a pending change no read
    // shows (one held before the Single could no longer hold it) lends the
    // save nothing its writer was not shown.
    const overlay =
      singleMeta.versions?.drafts?.enabled === true
        ? resolveDraftOverlay({
            ...draftDocumentFacts(singleMeta),
            entityKind: "single",
            fields,
            componentSchemas: await resolveComponentSchemas(fields, executor),
            includeWorkingDraft: true,
            // A writer who may update the Single may edit it.
            callerMayEdit: true,
            requestLocale: args.locale ?? null,
            defaultLocale: this.localization?.defaultLocale ?? null,
          })
        : undefined;
    const seen = overlay?.overlay
      ? await withPendingChange(
          new VersionsRepository(args.tx ?? this.adapter),
          {
            scopeKind: "single",
            scopeSlug: args.slug,
            entryId: String(stored.id),
          },
          overlay.draftLocale,
          stored,
          singleMeta.fields,
          executor,
          { sharedPart: args.takesItsLanguageDown !== true }
        )
      : stored;
    const shown = detachData(seen);
    stripPasswordFieldValues(
      shown,
      singleMeta.fields,
      await passwordReachOf(
        singleMeta.fields,
        this.fieldGroupDataService,
        executor
      )
    );
    return shown;
  }

  /**
   * A save's answer in the shape a read gives the same caller: without the
   * fields they may not read, those inside its field groups included.
   */
  private async shapeAnswer(
    answer: Record<string, unknown>,
    slug: string,
    fields: FieldConfig[],
    options: UpdateSingleOptions
  ): Promise<void> {
    if (options.overrideAccess && !options.routeAuthorized) return;
    const grants = callerAccessGrants(
      options.user,
      options.authenticatedScope,
      undefined,
      this.fieldRuleVisitor
    );
    await applyFieldReadAccess({
      kind: "single",
      slug,
      entry: answer,
      user: options.user,
      grants,
    });
    const shapeFieldGroups = await liveFieldGroupReadPass(
      fields,
      this.fieldGroupDataService
    );
    await shapeFieldGroups?.(answer, {
      user: options.user,
      authenticatedScope: options.authenticatedScope,
      grants,
    });
  }

  /**
   * A pending change of a Single as a read of it answers: shaped to its current
   * fields by the rule the read shapes it by, and marked as one.
   *
   * `liveTimes`, the live row by field name, where the change is kept by part:
   * a read lays it over the live Single, whose times it then shows.
   */
  private heldAsRead(
    held: Record<string, unknown>,
    singleMeta: DynamicSingleRecord,
    componentSchemas: ComponentSchemas | null | undefined,
    liveTimes: Record<string, unknown> | undefined
  ): SingleDocument {
    const snapshot = { ...held };
    for (const key of liveTimes ? SYSTEM_TIMESTAMP_KEYS : []) {
      if (liveTimes && key in liveTimes) snapshot[key] = liveTimes[key];
    }
    const shaped = shapeDraftSnapshot({
      // A copy: the hooks and the answer change what they are handed.
      snapshot: structuredClone(snapshot),
      fields: singleMeta.fields,
      componentSchemas: componentSchemas ?? undefined,
      hasSlug: singleMeta.fields.some(f => f.name === "slug"),
      hasTitle: singleMeta.fields.some(f => f.name === "title"),
      rehydrateSystemTimestampsToDate: false,
    });
    return { ...shaped, _isWorkingDraft: true } as unknown as SingleDocument;
  }

  /**
   * The translated values `writeLocale` holds for the Single `id`, each
   * translatable field by its name, one the language has no value for as
   * `undefined`: laid over the Single's row they make the document a hook is
   * handed, in the language its write is for. Empty where the Single keeps no
   * translations.
   *
   * Given the write's transaction `tx`, read on it: the values that write
   * left, and none a later write commits before its after-hooks run. The
   * readiness verdict is then the one remembered, never resolved, since
   * resolving would query and a query against a missing table aborts a
   * PostgreSQL transaction; the read of the same Single before the write
   * resolved it. Without `tx`, read on the pool.
   */
  private async translationIn(
    id: unknown,
    companion: CompanionSchema | null,
    writeLocale: string | undefined,
    tx?: { getDrizzle<T = unknown>(): T }
  ): Promise<StoredTranslation> {
    if (!companion || writeLocale === undefined) return NO_TRANSLATION;
    return readStoredTranslation({
      db: (tx ?? this.adapter).getDrizzle<
        Parameters<typeof readStoredTranslation>[0]["db"]
      >(),
      companion,
      readiness:
        tx === undefined
          ? await resolveCompanionSchemaReadiness(this.adapter, companion)
          : cachedCompanionReadiness(
              this.adapter,
              companion.companionTableName
            ),
      id,
      language: writeLocale,
    });
  }

  private translationsOf(
    singleMeta: DynamicSingleRecord
  ): CompanionSchema | null {
    if (!this.localization || !storesPerLanguage(singleMeta)) return null;
    return buildCompanionSchema({
      slug: singleMeta.slug,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: publishesPerLanguage(singleMeta),
    });
  }

  /**
   * A language's own committed status of the Single, read before its save's transaction
   * (`readBeforeTransaction`): its translation's `_status` where the translations carry one and
   * their table is there to read, the Single's own `mainStatus` otherwise. The save's transaction
   * reads it again under the row lock.
   */
  private async ownLanguageStatusBeforeTransaction(args: {
    singleMeta: DynamicSingleRecord;
    documentId: string;
    locale: string | undefined;
    mainStatus: unknown;
  }): Promise<unknown> {
    const companion = this.translationsOf(args.singleMeta);
    if (companion === null || !companion.hasStatus || args.locale === undefined)
      return args.mainStatus;
    const readiness = await resolveCompanionReadiness(this.adapter, {
      companionTableName: companion.companionTableName,
      mainTableName: args.singleMeta.tableName,
      localizedColumns: companion.localizedFields.map(f => f.column),
    });
    if (readiness !== "ready") return args.mainStatus;
    const statuses = await this.readBeforeTransaction(tx =>
      readCompanionLocaleStatusAll(
        (tx ?? this.adapter).getDrizzle<
          Parameters<typeof readCompanionLocaleStatusAll>[0]
        >(),
        companion.table,
        args.documentId,
        cachedCompanionReadiness(this.adapter, companion.companionTableName)
      )
    );
    return statuses.get(args.locale) ?? null;
  }

  /**
   * `statusWordRefusal` for a save of this Single, judged against the status it writes over: the
   * Single's own, or, for a save in another language, that language's own where it keeps one. That
   * one is read only for a value that would be refused without it, so other saves ask the database
   * nothing more.
   */
  private async refusedStatusWord(args: {
    singleMeta: DynamicSingleRecord;
    data: Record<string, unknown>;
    document: Record<string, unknown>;
    locale: string | undefined;
  }): Promise<NextlyError | null> {
    const { singleMeta, data, document, locale } = args;
    if (
      locale === undefined ||
      locale === this.localization?.defaultLocale ||
      this.translationsOf(singleMeta)?.hasStatus !== true
    ) {
      return statusWordRefusal(data, true, document.status);
    }
    if (statusWordRefusal(data, true) === null) return null;
    const own = await this.ownLanguageStatusBeforeTransaction({
      singleMeta,
      documentId: String(document.id),
      locale,
      mainStatus: document.status,
    });
    return statusWordRefusal(data, true, own ?? document.status);
  }

  /**
   * The publish gate's view of a save of this Single that names a lifecycle status, or null where
   * it names none or the Single has no lifecycle. Which parts it moves follows from its status and
   * language, as a collection entry's save does: one language, with the shared part where that
   * language is the default; every language and the shared part for a save to every language.
   */
  private statusSaveOf(
    singleMeta: DynamicSingleRecord,
    entryId: string,
    save: {
      status: unknown;
      locale: string | undefined;
      everyLanguage: boolean;
      withoutReview: { reason: string } | undefined;
      /** Whether a pending shared draft goes live with the language this save publishes. */
      sharedDraftPending: boolean;
      /** For a save of every language that publishes, the languages it moves. */
      languagesMoved?: readonly string[] | undefined;
      /** The keys of the values the save writes beside its status (`valueKeysOf`). */
      writtenKeys?: readonly string[];
      options: UpdateSingleOptions;
    }
  ): StatusSave | null {
    if (!isLifecycleStatus(save.status)) return null;
    if ((singleMeta as { status?: boolean }).status !== true) return null;
    return {
      scope: { kind: "single", slug: singleMeta.slug },
      entryId,
      status: save.status,
      locale: save.locale,
      everyLanguage: save.everyLanguage,
      // What the save writes beside its status, so the gate judges the parts it puts new values in.
      writtenKeys: save.writtenKeys ?? [],
      // Its languages move one by one only where each keeps a status of its own; otherwise the
      // Single publishes as one document, its shared part.
      translated: this.translationsOf(singleMeta)?.hasStatus === true,
      configured: (this.localization?.locales ?? []).map(l => l.code),
      defaultLocale: this.localization?.defaultLocale,
      caller: publishCallerOf(save.options),
      ...(save.options.actor === undefined
        ? {}
        : { actor: save.options.actor }),
      ...(save.withoutReview === undefined
        ? {}
        : { withoutReview: save.withoutReview }),
      sharedDraftPending: save.sharedDraftPending,
      ...(save.languagesMoved === undefined
        ? {}
        : { languagesMoved: save.languagesMoved }),
    };
  }

  /**
   * The languages a save of every language that publishes moves, read on `reader`: on the pool for
   * the publish gate's early answer, on the save's transaction under the row lock for its verdict.
   * Those `languagesTold` tells: the save's sweep publishes the translations stored and never
   * invents one, so a language holding nothing, or live with no change, is not among them, as a
   * collection entry's save of every language is judged. Undefined for any other save, and where
   * the translations keep no status of their own or their table is not there to read.
   */
  private async everyLanguageSaveMoves(
    reader: TransactionContext | DrizzleAdapter,
    singleMeta: DynamicSingleRecord,
    args: {
      entryId: string;
      status: unknown;
      everyLanguage: boolean;
      /** The translations, where their table is there to read; null otherwise. */
      companion: CompanionSchema | null;
      readiness: CompanionReadiness | undefined;
      /** The Single's own status as `reader` reads it. */
      mainStatus: unknown;
    }
  ): Promise<string[] | undefined> {
    if (
      !args.everyLanguage ||
      args.status !== "published" ||
      args.companion?.hasStatus !== true
    ) {
      return undefined;
    }
    const prior = await readCompanionLocaleStatusAll(
      reader.getDrizzle<Parameters<typeof readCompanionLocaleStatusAll>[0]>(),
      args.companion.table,
      args.entryId,
      args.readiness
    );
    const pending =
      singleMeta.versions?.drafts?.enabled === true
        ? // Only which languages are pending is read here, never their values.
          await pendingChangesInSaveOrder(
            reader,
            {
              scopeKind: "single",
              scopeSlug: singleMeta.slug,
              entryId: args.entryId,
            },
            null
          )
        : [];
    return languagesTold({
      configured: new Set(this.localization?.locales.map(l => l.code) ?? []),
      defaultLocale: this.localization?.defaultLocale ?? "",
      prior,
      promoted: new Set(
        pending.flatMap(change =>
          change.locale === null ? [] : [change.locale]
        )
      ),
      mainStatus: args.mainStatus,
    }).map(language => language.locale);
  }

  /**
   * Whether a save that publishes this Single also puts a pending shared draft live: only where
   * its languages keep a status of their own and its parts are kept apart, read on `reader`.
   */
  private async publishedSaveCarriesSharedDraft(
    reader: VersionsDbApi,
    singleMeta: DynamicSingleRecord,
    entryId: string,
    status: unknown
  ): Promise<boolean> {
    if (status !== "published" || !draftsKeptByPart()) return false;
    if (this.translationsOf(singleMeta)?.hasStatus !== true) return false;
    return sharedDraftPendingOn(reader, {
      scopeKind: "single",
      scopeSlug: singleMeta.slug,
      entryId,
    });
  }

  /**
   * What of the Single is live, as `reader` reads it: each language whose own status is
   * published, and whether its own status (the shared part) is. Told to the publish gate as the
   * parts live before a save: on the pool for its early answer, on the save's transaction under
   * the row lock for its verdict.
   */
  private async livePartsOn(
    reader: Pick<TransactionContext, "getDrizzle">,
    args: {
      /** The translations, where their table is there to read; null otherwise. */
      companion: CompanionSchema | null;
      readiness: CompanionReadiness | undefined;
      entryId: string;
      mainStatus: unknown;
    }
  ): Promise<{ languages: string[]; shared: boolean }> {
    const statuses =
      args.companion?.hasStatus === true
        ? await readCompanionLocaleStatusAll(
            reader.getDrizzle<
              Parameters<typeof readCompanionLocaleStatusAll>[0]
            >(),
            args.companion.table,
            args.entryId,
            args.readiness
          )
        : new Map<string, string | null>();
    return {
      languages: [...statuses]
        .filter(([, status]) => status === "published")
        .map(([locale]) => locale),
      shared: args.mainStatus === "published",
    };
  }

  /**
   * Whether the Single's translations table is there to read and write,
   * resolved on the pool: false where it keeps none. Asked before a write's
   * transaction opens, which then only consults the verdict. The stamp
   * column's verdict is settled beside it, for the recovery that asks the
   * stamp before a write moves it (`recordSingleUnrecordedBehind`).
   */
  private async translationsReady(
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null
  ): Promise<boolean> {
    return (
      companion !== null &&
      (await resolveCompanionWriteReadiness(this.adapter, {
        companionTableName: companion.companionTableName,
        mainTableName: singleMeta.tableName,
        localizedColumns: companion.localizedFields.map(f => f.column),
      })) === "ready"
    );
  }

  /**
   * The id of the Single's one row, locked, or undefined when it has none.
   *
   * A Single is one row, so a call that names no document acts on the one the
   * Single holds when it begins: its id is read first, and from then on the
   * call is bound to that document exactly as one that names it. The row is
   * then read and locked in one statement, by that id, and a row that is no
   * longer it, replaced since or while this waited for the lock, is refused
   * as not found.
   *
   * Bound by id, the answer is the same on every dialect. An unqualified
   * locking read is not: under a concurrent replacement MySQL's returns the
   * row put in place, so the call would act on a document it never read,
   * while PostgreSQL's finds no row at all. Locking in the read itself
   * matters too: a plain read followed by a separate lock leaves a window in
   * which a row replaced in between is gone, so the lock holds nothing. On
   * SQLite writers are serialized, so the read is current anyway.
   *
   * @param expectedEntryId The document the caller was checked against, when
   *   it was.
   * @param reason Names the operation in the refusal's log context.
   */
  private async lockedSingleRowId(
    tx: TransactionContext,
    tableName: string,
    slug: string,
    expectedEntryId: string | undefined,
    reason: string
  ): Promise<string | undefined> {
    const bound =
      expectedEntryId ??
      (await tx.selectOne<{ id?: string }>(tableName, { columns: ["id"] }))?.id;
    if (bound === undefined) return undefined;
    const row = await tx.selectOne<{ id?: string }>(tableName, {
      columns: ["id"],
      where: this.whereEq("id", bound),
      forUpdate: true,
    });
    if (row?.id !== bound) {
      throw NextlyError.notFound({
        message: "This document no longer exists.",
        logContext: { reason, scopeSlug: slug },
      });
    }
    return bound;
  }

  /**
   * A language's pending change on this Single, under the row lock every save
   * and publish takes, so the live values read beside it are the ones the
   * next publish compares. Null when the Single has no row or the language no
   * pending change.
   *
   * @param expectedEntryId The document the caller was checked against, when
   *   it was. A Single deleted and made again since is a different document,
   *   so it is refused, under the lock, rather than written for that caller.
   */
  private async lockedPendingChange(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    slug: string,
    requestLocale: string | null,
    expectedEntryId?: string
  ) {
    const entryId = await this.lockedSingleRowId(
      tx,
      singleMeta.tableName,
      slug,
      expectedEntryId,
      "take-live-shared-values-single-replaced"
    );
    if (entryId === undefined) return null;
    const ref = { scopeKind: "single" as const, scopeSlug: slug, entryId };
    const locale = workingDraftLocale({
      documentLocalized: true,
      requestLocale,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    const pending = await new VersionsRepository(tx).findWorkingDraft(
      ref,
      locale
    );
    return pending ? { ref, locale, pending } : null;
  }

  /**
   * A Single as it is stored, in the parts a version records: its main row
   * with one language's translations and status over it, in read shape, without
   * password values and server-only columns, and its components, tagged with
   * their types as every snapshot is.
   */
  private async storedVersionParts(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    stored: {
      row: Record<string, unknown>;
      companion: CompanionSchema | null;
      /** The language's stored translations, by column. */
      translations: Record<string, unknown>;
      /** The status the Single has in the language; left as the row's when absent. */
      status?: string;
      components: Record<string, unknown>;
      componentFields: (slug: string) => FieldConfig[] | undefined;
    }
  ): Promise<{
    parentRow: Record<string, unknown>;
    components: Record<string, unknown>;
  }> {
    const fields = singleMeta.fields;
    const row = convertTimestampsToCamelCase({ ...stored.row });
    for (const f of stored.companion?.localizedFields ?? []) {
      if (Object.hasOwn(stored.translations, f.column)) {
        row[f.name] = stored.translations[f.column];
      }
    }
    if ("status" in stored) row.status = stored.status;
    stripPasswordFieldValues(
      row,
      fields,
      await passwordReachOf(fields, this.fieldGroupDataService, tx.getDrizzle())
    );
    stripServerOnlyColumns(row, singleMeta.tableName);
    for (const field of fields) {
      if (!("name" in field) || !field.name) continue;
      const value = row[field.name];
      if (shouldTreatAsJson(field) && typeof value === "string") {
        try {
          row[field.name] = JSON.parse(value);
        } catch {
          // Not valid JSON: the raw string is kept.
        }
      }
    }
    return {
      parentRow: tagNestedComponentTypes(
        row,
        fields,
        stored.componentFields
      ) as Record<string, unknown>,
      components: tagComponentTypes(
        stored.components,
        fields,
        stored.componentFields
      ),
    };
  }

  /**
   * The body of {@link takeLiveSharedValues}, in its transaction: null when
   * there is no pending change to bring up to date.
   */
  private async takeLiveInTx(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema,
    params: Parameters<SingleMutationService["takeLiveSharedValues"]>[0],
    grants: () => Promise<CallerGrants>,
    version: { judging: SinglePendingChangeJudging; stale: PendingChangeStale }
  ): Promise<{
    taken: string[];
    remaining: string[];
    live: Record<string, unknown>;
    byHand: ReadonlySet<string>;
  } | null> {
    const found = await this.lockedPendingChange(
      tx,
      singleMeta,
      params.slug,
      params.locale ?? null,
      params.entryId
    );
    if (!found) return null;
    const { ref, locale, pending } = found;
    // Judged under the lock, before the change is written.
    const before = await this.refuseIfPendingChangeMoved(
      tx,
      version.judging,
      ref.entryId,
      version.stale
    );
    const { live, shared, views, byHand } = await this.liveSharedDocument(
      tx,
      singleMeta,
      ref.entryId,
      companion,
      locale
    );
    const took = await takeLiveSharedValuesInto(tx, this.versionCapture, {
      ref,
      locale,
      shared,
      live,
      views,
      pending: snapshotRecord(pending.snapshot),
      createdBy: params.user?.id ?? null,
      maxPerDoc: singleMeta.versions?.maxPerDoc,
      // Only what this caller may write, whole: a field rule that refuses
      // them a value, at any depth, refuses them taking its live one too.
      // Nor a translated component's shared sub-fields, which are left to the
      // editor to copy by hand.
      mayTake: (stale, change) =>
        wholeWritableFields(
          stale.filter(name => !byHand.has(name)),
          live,
          change,
          data =>
            applyFieldWriteAccess({
              kind: "single",
              slug: params.slug,
              data,
              operation: "update",
              user: params.user,
              authenticatedScope: params.authenticatedScope,
              overrideAccess: params.overrideAccess,
              id: ref.entryId,
              grants,
              // Over the pending change the values are taken into.
              entry: change,
            })
        ),
    });
    // What a reader of the pending change sees moved, so its version moves.
    if (took.taken.length > 0) {
      await bumpDocumentRevision(
        tx,
        singleMeta.tableName,
        { id: ref.entryId },
        actorForWrite(params.actor ?? null, params.user)
      );
      // Saved over a change since the read, by choice: recorded with it.
      await this.recordOverwriteIfAsked(
        tx,
        version.judging.check,
        {
          slug: params.slug,
          id: ref.entryId,
          options: { user: params.user, actor: params.actor },
        },
        { ...before, locale: version.judging.locale }
      );
    }
    // A save of the pending change, in its history like any other.
    await this.recordSingleSave(
      tx,
      params.slug,
      ref.entryId,
      { user: params.user, actor: params.actor },
      { locale, toState: "draft", versionNo: took.versionNo }
    );
    return { taken: took.taken, remaining: took.remaining, live, byHand };
  }

  /**
   * Bring a language's pending change up to date with the shared values
   * someone else published after it began: each out-of-date shared field takes
   * its live value, and the change's base moves to the version those live
   * values are in, so its next publish goes through. A shared value the change
   * edited that nobody else published keeps the change's value.
   *
   * Applies the Single's update rules: this writes the pending change.
   *
   * @experimental
   */
  async takeLiveSharedValues(params: {
    slug: string;
    /**
     * The document the caller was checked against, when it was: the values
     * are taken into that document or none.
     */
    entryId?: string;
    /** Which language's pending change; the default when none is named. */
    locale?: string | null;
    /** Who took them, for the change's history. */
    actor?: RequestActor;
    user?: UserContext;
    overrideAccess?: boolean;
    routeAuthorized?: boolean;
    authenticatedScope?: AuthenticatedScope;
    /**
     * The version the pending change was read at (`_rev`) and the overwrite
     * choice (`_overwrite`): taking the live values saves the change, so it is
     * judged as a save of it is.
     */
    version?: Readonly<Record<string, unknown>>;
  }): Promise<SingleResult<TakenLiveValues>> {
    // Refused first when the Single is removed from code, before any hook or
    // read of its document, so a refused write changes nothing.
    await refuseWriteIfRemovedFromCode("single", params.slug);
    // Set by a refusal inside the transaction, answered once it rolls back.
    const stale: PendingChangeStale = { holder: {} };
    try {
      const accessDenied = await checkSingleAccess({
        slug: params.slug,
        operation: "update",
        user: params.user,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        rbacAccessControlService: this.rbacAccessControlService,
        visitor: this.fieldRuleVisitor,
        authenticatedScope: params.authenticatedScope,
        logger: this.logger,
      });
      if (accessDenied) {
        return { ...accessDenied, data: undefined };
      }
      const singleMeta = await resolveSingleForRequest(
        this.adapter,
        this.singleRegistryService,
        params.slug,
        this.logger,
        // A write: refused in production where the Single was never registered.
        { intent: "write" }
      );
      const companion = singleMeta ? this.translationsOf(singleMeta) : null;
      // Resolved before the transaction: they take a pooled connection.
      const grants = await resolvedCallerGrants(
        params.user,
        params.authenticatedScope,
        this.fieldRuleVisitor
      );
      stale.judging = singleMeta
        ? await this.pendingChangeJudging(params, singleMeta)
        : undefined;
      const judging = stale.judging;
      const took =
        singleMeta && companion && judging
          ? await this.adapter.transaction(tx =>
              this.takeLiveInTx(tx, singleMeta, companion, params, grants, {
                judging,
                stale,
              })
            )
          : null;
      if (!took) {
        throw NextlyError.notFound({
          message: "This language has no pending change.",
          logContext: {
            reason: "take-live-no-pending-change",
            single: params.slug,
          },
        });
      }
      const data = await takenLiveValues(
        {
          kind: "single",
          slug: params.slug,
          user: params.user,
          overrideAccess: params.overrideAccess && !params.routeAuthorized,
          authenticatedScope: params.authenticatedScope,
          grants,
        },
        took
      );
      return { success: true, statusCode: 200, data };
    } catch (error) {
      // Out of date: answered after the rollback, from the Single as it is now.
      const refused = await this.staleRefusalAfterRollback(params, stale);
      if (refused) {
        return {
          ...buildSingleErrorResult(
            refused,
            "Failed to take the live values",
            this.adapter.dialect
          ),
          data: undefined,
        };
      }
      return {
        // A write the database is not migrated for answers as such.
        ...buildSingleErrorResult(
          await asNotMigrated(
            error,
            singleNotMigrated(this.singleRegistryService, params.slug, {
              trusted: fieldTrustOf(params),
            })
          ),
          "Failed to take the live values",
          this.adapter.dialect
        ),
        data: undefined,
      };
    }
  }

  /**
   * The body of {@link discardSharedChanges}, in its transaction: null when nothing shared waits
   * in the language's pending work.
   */
  private async discardSharedInTx(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema,
    params: Parameters<SingleMutationService["discardSharedChanges"]>[0],
    grants: () => Promise<CallerGrants>,
    version: { judging: SinglePendingChangeJudging; stale: PendingChangeStale }
  ): Promise<SharedDiscardDone | null> {
    // The lock every save and publish of this Single takes, then its pending work and its live
    // document read on the same transaction.
    const entryId = await this.lockedSingleRowId(
      tx,
      singleMeta.tableName,
      params.slug,
      params.entryId,
      "discard-shared-changes-single-replaced"
    );
    if (entryId === undefined) return null;
    const ref = {
      scopeKind: "single" as const,
      scopeSlug: params.slug,
      entryId,
    };
    const locale = workingDraftLocale({
      documentLocalized: singleMeta.localized === true,
      requestLocale: params.locale ?? null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    // Kept by part, the shared edits wait in the shared part's draft; kept whole, in the
    // language's own pending change.
    const byPart = draftsKeptByPart();
    const slot = byPart ? SHARED_DRAFT_SLOT : locale;
    const versions = new VersionsRepository(tx);
    const stored = await versions.findWorkingDraft(ref, slot);
    // Kept by part, a field group kept per language waits in the language's own draft.
    const own = byPart
      ? await versions.findWorkingDraft(ref, locale)
      : undefined;
    if (!stored && !own) return null;
    // Judged under the lock, before the pending work is written.
    const before = await this.refuseIfPendingChangeMoved(
      tx,
      version.judging,
      entryId,
      version.stale
    );
    const liveIn = (language: string | null) =>
      this.liveSharedDocument(tx, singleMeta, entryId, companion, language);
    // A language's live document with its translated text, which the shared row alone lacks: a
    // structure's text laid on the structure that document holds.
    const textIn = async (language: string | null) => {
      const { live } = await liveIn(language);
      return language === null
        ? live
        : {
            ...live,
            ...(await readCompanionValuesInTx(
              tx,
              companion,
              entryId,
              language,
              live
            )),
          };
    };
    const comparison = await liveIn(locale);
    const did = await discardSharedEdits(tx, this.versionCapture, {
      ref,
      locale,
      pending: stored ? snapshotRecord(stored.snapshot) : undefined,
      own: own ? snapshotRecord(own.snapshot) : undefined,
      // A Single carries no system fields of its own: its declared fields are what a publish
      // compares.
      comparison,
      languageLive: await textIn(locale),
      fields: singleMeta.fields,
      entity: singleMeta,
      // Each container's shape read with the components it places, as a save splits it.
      refs: await withComponentShapes(
        companion.localizedFields,
        tx.getDrizzle()
      ),
      createdBy: params.user?.id ?? null,
      maxPerDoc: singleMeta.versions?.maxPerDoc,
      // Only what this caller may write, as their field rules answer in each language: a rule that
      // refuses them a value refuses them putting its live one back too.
      rulesIn: language => data =>
        withRuleLanguage(
          writeLanguagesFor(this.localization, language ?? undefined),
          async () => {
            await applyFieldWriteAccess({
              kind: "single",
              slug: params.slug,
              data,
              operation: "update",
              user: params.user,
              authenticatedScope: params.authenticatedScope,
              overrideAccess: params.overrideAccess,
              id: entryId,
              grants,
            });
            // The field groups' own rules too, at any depth, an instance held inline in a group
            // or repeater included: the entity's rules don't reach them, and a save asks them
            // through this same walk (`fieldGroupsAsSaved`).
            await applyInlineFieldGroupWriteAccess({
              data,
              fields: singleMeta.fields,
              source: this.fieldGroupDataService,
              operation: "update",
              access: {
                ...fieldGroupWriteAccessOf(params, this.fieldRuleVisitor),
                grants,
              },
              executor: tx.getDrizzle(),
              inlineOnly: false,
            });
          }
        ),
      ...(byPart && stored
        ? {
            byPart: {
              sharedRow: stored,
              keys: await partKeysOf(singleMeta.fields, {
                executor: tx.getDrizzle(),
              }),
              // Every language shows the shared part: each one's live document and own draft.
              languages: await Promise.all(
                (this.localization?.locales ?? []).map(async ({ code }) => ({
                  locale: code,
                  live: await textIn(code),
                  own:
                    code === locale
                      ? own
                      : await versions.findWorkingDraft(ref, code),
                }))
              ),
              removeSharedDraft: () =>
                this.removeSharedDraftInTx(tx, ref, params),
            },
          }
        : {}),
    });
    if (did.discarded.length > 0) {
      await this.recordSharedDiscardInTx(tx, params, {
        tableName: singleMeta.tableName,
        entryId,
        slot,
        did,
        before,
        judging: version.judging,
      });
    }
    return did;
  }

  /** Removes the shared part's draft a discard emptied, as a discard of that draft does. */
  private async removeSharedDraftInTx(
    tx: TransactionContext,
    ref: { scopeKind: "single"; scopeSlug: string; entryId: string },
    params: Parameters<SingleMutationService["discardSharedChanges"]>[0]
  ): Promise<void> {
    await removePendingChangeJudged(
      tx,
      { ref, locale: SHARED_DRAFT_SLOT },
      { kind: "unjudged" },
      () => Promise.resolve(undefined),
      undefined
    );
    await closeReviewOnDiscard(
      tx,
      { adapter: this.adapter },
      {
        document: ref,
        part: SHARED_DRAFT_SLOT,
        actor: actorForWrite(params.actor ?? null, params.user),
        personName: params.user?.name ?? null,
      }
    );
  }

  /**
   * What a discard that put shared values back records: the Single's revision moved, since what
   * a reader of the pending work sees moved; an overwrite asked for, with what it wrote over; and
   * the discard in its history, as a discard of the shared part's draft where it went, as a save
   * of the pending work otherwise, so an approval given to what it changed is withdrawn as for
   * any edit.
   */
  private async recordSharedDiscardInTx(
    tx: TransactionContext,
    params: Parameters<SingleMutationService["discardSharedChanges"]>[0],
    done: {
      tableName: string;
      entryId: string;
      slot: string | null;
      did: SharedDiscardDone;
      before: Awaited<
        ReturnType<SingleMutationService["refuseIfPendingChangeMoved"]>
      >;
      judging: SinglePendingChangeJudging;
    }
  ): Promise<void> {
    const actor = actorForWrite(params.actor ?? null, params.user);
    await bumpDocumentRevision(tx, done.tableName, { id: done.entryId }, actor);
    // Written over a change since the read, by choice: recorded with it.
    await this.recordOverwriteIfAsked(
      tx,
      done.judging.check,
      {
        slug: params.slug,
        id: done.entryId,
        options: { user: params.user, actor: params.actor },
      },
      { ...done.before, locale: done.judging.locale }
    );
    if (done.did.removed) {
      await recordWriteEvent(
        tx,
        { adapter: this.adapter },
        {
          subject: { kind: "single", slug: params.slug, id: done.entryId },
          kind: "draftDiscarded",
          actor,
          personName: params.user?.name ?? null,
          parts: { shared: true },
        }
      );
      return;
    }
    await this.recordSingleSave(
      tx,
      params.slug,
      done.entryId,
      { user: params.user, actor: params.actor },
      { locale: done.slot, toState: "draft", versionNo: done.did.versionNo }
    );
  }

  /**
   * Discard the shared changes waiting in a language's pending work, so the language can be
   * published alone: each shared field the pending change edits against live, and the caller may
   * write, takes its live value back. Kept by part the shared edits wait in the shared part's
   * draft, which every language shares: it is rewritten without them, and removed once nothing is
   * left in it. Kept whole they wait in the language's own pending change, whose own values stay.
   * Live, the other languages and the workflow stage are untouched.
   *
   * Applies the Single's update rules and its field rules, as a save of the pending change does: it
   * only removes pending work, so updating the language is enough, with no publish.
   *
   * @experimental
   */
  async discardSharedChanges(
    params: Parameters<SingleMutationService["takeLiveSharedValues"]>[0]
  ): Promise<SingleResult<DiscardedSharedChanges>> {
    // Refused first when the Single is removed from code, before any hook or read of its
    // document, so a refused write changes nothing.
    await refuseWriteIfRemovedFromCode("single", params.slug);
    // Set by a refusal inside the transaction, answered once it rolls back.
    const stale: PendingChangeStale = { holder: {} };
    try {
      const accessDenied = await checkSingleAccess({
        slug: params.slug,
        operation: "update",
        user: params.user,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        rbacAccessControlService: this.rbacAccessControlService,
        visitor: this.fieldRuleVisitor,
        authenticatedScope: params.authenticatedScope,
        logger: this.logger,
      });
      if (accessDenied) {
        return { ...accessDenied, data: undefined };
      }
      const singleMeta = await resolveSingleForRequest(
        this.adapter,
        this.singleRegistryService,
        params.slug,
        this.logger,
        // A write: refused in production where the Single was never registered.
        { intent: "write" }
      );
      // Without languages every field is the Single's own: nothing is shared with another
      // language, so there is nothing shared to discard.
      if (singleMeta && singleMeta.localized !== true) {
        throw NextlyError.conflict({
          reason: "state",
          message:
            "This Single has no languages, so its pending work holds no shared changes to discard.",
          logContext: {
            reason: "discard-shared-unlocalized",
            single: params.slug,
          },
        });
      }
      const companion = singleMeta ? this.translationsOf(singleMeta) : null;
      // Resolved before the transaction: they take a pooled connection.
      const grants = await resolvedCallerGrants(
        params.user,
        params.authenticatedScope,
        this.fieldRuleVisitor
      );
      stale.judging = singleMeta
        ? await this.pendingChangeJudging(params, singleMeta)
        : undefined;
      const judging = stale.judging;
      const did =
        singleMeta && companion && judging
          ? await this.adapter.transaction(tx =>
              this.discardSharedInTx(
                tx,
                singleMeta,
                companion,
                params,
                grants,
                {
                  judging,
                  stale,
                }
              )
            )
          : null;
      const data = await discardedSharedChanges(
        {
          kind: "single",
          slug: params.slug,
          user: params.user,
          overrideAccess: params.overrideAccess && !params.routeAuthorized,
          authenticatedScope: params.authenticatedScope,
          grants,
        },
        did ?? { discarded: [], kept: [], live: {} }
      );
      return { success: true, statusCode: 200, data };
    } catch (error) {
      // Out of date: answered after the rollback, from the Single as it is now.
      const refused = await this.staleRefusalAfterRollback(params, stale);
      if (refused) {
        return {
          ...buildSingleErrorResult(
            refused,
            "Failed to discard the shared changes",
            this.adapter.dialect
          ),
          data: undefined,
        };
      }
      return {
        // A write the database is not migrated for answers as such.
        ...buildSingleErrorResult(
          await asNotMigrated(
            error,
            singleNotMigrated(this.singleRegistryService, params.slug, {
              trusted: fieldTrustOf(params),
            })
          ),
          "Failed to discard the shared changes",
          this.adapter.dialect
        ),
        data: undefined,
      };
    }
  }

  /**
   * Remove a Single's pending working-draft sidecar for one language, under the
   * same row lock a draft save takes.
   *
   * A status-less save to a published Single stores its edit as a working draft
   * rather than overwriting the live row. Discarding removes that sidecar so the
   * editor resets to what is public; the live row and the durable history are
   * both untouched.
   *
   * The lock is what makes it safe to interleave with saves: a save committing
   * between this request's authorization checks and the delete would otherwise
   * have its brand-new draft removed with both requests reporting success. It is
   * a no-op where row locking is unavailable (SQLite, which already serializes
   * writers).
   *
   * Authorization is the caller's concern: the discard handler establishes read
   * and update on the document first. Deleting when no working draft exists is a
   * no-op, not an error.
   */
  async discardWorkingDraft(params: {
    slug: string;
    /**
     * Which language's pending change to discard. A localized Single holds one
     * per language, and removing them all would throw away work in languages the
     * author never opened. Ignored for an unlocalized Single, which has one.
     */
    locale?: string | null;
    /** Who discarded it, for the Single's history. */
    actor?: RequestActor;
    user?: UserContext;
    /**
     * The document the caller was checked against, when it was. A Single
     * deleted and made again since is a different document, so the discard
     * is refused rather than removing that document's draft.
     */
    entryId?: string;
    /** The grants an API key carries, which `user`'s field rules are asked with. */
    authenticatedScope?: AuthenticatedScope;
    /**
     * A trusted caller, whose own discard no field rule judges. Absence of a user is not trust: the
     * rules then answer for a visitor, as on every other write.
     */
    overrideAccess?: boolean;
    /** The route let the caller in, which answers for no field: the rules still judge each. */
    routeAuthorized?: boolean;
    /**
     * The version the pending change was read at (`_rev`) and the overwrite
     * choice (`_overwrite`): discarding a colleague's newer change from an
     * old view would lose it, so a discard is judged as a save of it is.
     */
    version?: Readonly<Record<string, unknown>>;
    /**
     * Told the version the discard left the document at, read on its
     * transaction and spelled for `locale`: for a caller that answers with
     * the document, so the version it hands back is the one this discard
     * produced. Used only once the discard has resolved, so a discard that
     * rolls back hands out none. Not called when there was no draft to
     * discard.
     */
    onVersion?: (version: string | undefined) => void;
  }): Promise<number> {
    // Refused first when the Single is removed from code, before any hook or
    // read of its document, so a refused write changes nothing.
    await refuseWriteIfRemovedFromCode("single", params.slug);
    const singleMeta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      params.slug,
      this.logger,
      // A write: refused in production where the Single was never registered.
      { intent: "write" }
    );
    if (!singleMeta) {
      throw NextlyError.notFound({
        logContext: {
          reason: "discard-working-draft-single-not-found",
          scopeSlug: params.slug,
        },
      });
    }
    // Set by a refusal inside the transaction, answered once it rolls back.
    const judging = await this.pendingChangeJudging(params, singleMeta);
    const stale: PendingChangeStale = { holder: {}, judging };
    // Resolved before the transaction: they take a pooled connection.
    const grants = await resolvedCallerGrants(
      params.user,
      params.authenticatedScope,
      this.fieldRuleVisitor
    );

    // The drafts it removed, counted by the delete made under the lock.
    return this.adapter
      .transaction(async tx => {
        // No row means the document has never been written, which cannot have a
        // pending change against it. The lock serializes this with the
        // draft-save upserts that lock this row before writing the sidecar.
        const entryId = await this.lockedSingleRowId(
          tx,
          singleMeta.tableName,
          params.slug,
          params.entryId,
          "discard-working-draft-single-replaced"
        );
        if (entryId === undefined) return 0;

        const draftLocale = workingDraftLocale({
          documentLocalized: singleMeta.localized === true,
          requestLocale: params.locale ?? null,
          defaultLocale: this.localization?.defaultLocale ?? null,
        });
        const discardedRef = {
          scopeKind: "single" as const,
          scopeSlug: params.slug,
          entryId,
        };
        // A Single that is not translated has one pending change, kept by
        // part: its shared draft goes with its language's.
        const withShared = draftsKeptByPart() && singleMeta.localized !== true;
        const { removed, judged: before } = await removePendingChangeJudged(
          tx,
          { ref: discardedRef, locale: draftLocale, withShared },
          judging.check,
          () => this.refuseIfPendingChangeMoved(tx, judging, entryId, stale),
          { main: undefined, language: undefined }
        );
        await clearLeftOverText(tx, discardedRef, {
          keys: () =>
            partKeysOf(singleMeta.fields, { executor: tx.getDrizzle() }),
          keepDenied: async (cleaned, values, names) => {
            const fields = singleMeta.fields;
            const trusted = params.overrideAccess && !params.routeAuthorized;
            await keepDeniedInCleanedPart({
              cleaned,
              stored: values,
              names,
              fields,
              fieldGroupFields: this.fieldGroupDataService
                ? await resolveComponentFieldMap(fields, slug =>
                    this.fieldGroupDataService!.getComponentFields(
                      slug,
                      tx.getDrizzle()
                    )
                  )
                : new Map<string, FieldConfig[]>(),
              access: {
                ...fieldGroupWriteAccessOf(
                  {
                    user: params.user,
                    authenticatedScope: params.authenticatedScope,
                    overrideAccess: trusted,
                  },
                  this.fieldRuleVisitor
                ),
                grants,
              },
              ownRules: (document, entry) =>
                applyFieldWriteAccess({
                  kind: "single",
                  slug: params.slug,
                  data: document,
                  operation: "update",
                  user: params.user,
                  authenticatedScope: params.authenticatedScope,
                  overrideAccess: trusted,
                  id: entryId,
                  grants,
                  entry,
                }),
            });
          },
        });
        // The author's unsaved work recorded in the discarded language goes
        // with it; their work recorded in another language stays.
        // Only where a pending change was removed: a discard that found none
        // threw nothing away, and the point is then the only copy of the work.
        if (removed > 0) {
          await forgetRecoveryPointIn(tx, {
            ref: discardedRef,
            author: params.user?.id,
            slot: draftLocale,
            documentLocalized: singleMeta.localized === true,
            defaultLocale: this.localization?.defaultLocale ?? null,
          });
        }
        // In the Single's history only when there was a draft to discard.
        if (removed > 0) {
          // A reader of the pending change now sees the live document, so the
          // version they hold no longer describes what they would read.
          await bumpDocumentRevision(
            tx,
            singleMeta.tableName,
            { id: entryId },
            actorForWrite(params.actor ?? null, params.user)
          );
          // Discarded over a change since the read, by choice: recorded.
          await this.recordOverwriteIfAsked(
            tx,
            judging.check,
            {
              slug: params.slug,
              id: entryId,
              options: { user: params.user, actor: params.actor },
            },
            { ...before, locale: judging.locale }
          );
          if (params.onVersion) {
            // Asked of the catalog on this transaction, which a missing table
            // cannot abort, rather than taken from the write, which wrote no
            // translation row.
            const languagesTable = `${singleMeta.tableName}_locales`;
            const translated =
              storesPerLanguage(singleMeta) &&
              this.localization !== undefined &&
              (
                await liveColumnNames(tx.getDrizzle(), this.adapter.dialect, [
                  languagesTable,
                ])
              ).has(languagesTable.toLowerCase());
            params.onVersion(
              await documentVersionOn(tx, {
                dialect: this.adapter.dialect,
                table: singleMeta.tableName,
                id: entryId,
                languagesTable: translated ? languagesTable : null,
                localization: this.localization,
                locale: params.locale ?? undefined,
              })
            );
          }
          await recordWriteEvent(
            tx,
            { adapter: this.adapter },
            {
              subject: { kind: "single", slug: params.slug, id: entryId },
              kind: "draftDiscarded",
              actor: actorForWrite(params.actor ?? null, params.user),
              personName: params.user?.name ?? null,
              ...(draftLocale
                ? {
                    parts: {
                      locales: [draftLocale],
                      ...(withShared ? { shared: true } : {}),
                    },
                  }
                : {}),
            }
          );
          // What the draft said about where its values came from goes with
          // it; the live values keep their own record.
          if (
            typeof draftLocale === "string" &&
            (await singleProvenanceRecorded(this.provenanceDeps, tx))
          ) {
            await discardDraftProvenance(
              tx,
              { ...discardedRef, locale: draftLocale },
              await singleSourcePruning(this.provenanceDeps, tx)
            );
          }
          // A row only the discarded draft held keeps no suggestion now that
          // no draft holds it: the save that made the draft protected the row
          // from its prune, so the live structures are judged again here, on
          // the same lock, with the draft gone.
          if (
            typeof draftLocale === "string" &&
            singleMeta.localized &&
            (await singleSuggestionsKept(this.provenanceDeps, tx))
          ) {
            const companion = this.translationsOf(singleMeta);
            const row =
              companion === null
                ? undefined
                : await tx.selectOne<Record<string, unknown>>(
                    singleMeta.tableName,
                    {}
                  );
            const written =
              companion === null || row === undefined || row === null
                ? []
                : sharedStructuresIn(row, companion.localizedFields);
            if (written.length > 0) {
              await forgetRemovedRowsSuggestions(
                tx,
                discardedRef,
                written,
                () =>
                  new VersionsRepository(tx).findAllWorkingDrafts(discardedRef)
              );
            }
          }
          // The discarded part has nothing unpublished left to review: its
          // review closes with the draft, in this transaction.
          await closeReviewOnDiscard(
            tx,
            { adapter: this.adapter },
            {
              document: discardedRef,
              part: draftLocale,
              actor: actorForWrite(params.actor ?? null, params.user),
              personName: params.user?.name ?? null,
            }
          );
        }
        return removed;
      })
      .catch(async (error: unknown) => {
        // Out of date: answered after the rollback, from the Single as it is now.
        const refused = await this.staleRefusalAfterRollback(params, stale);
        if (refused) throw refused;
        // A discard the database is not migrated for answers as such. Its
        // transaction rolls back whole, so a failure never follows a kept write.
        throw await asNotMigrated(
          error,
          // No caller trust to judge: a discard takes no `overrideAccess`, so
          // it is told the Single alone.
          singleNotMigrated(this.singleRegistryService, params.slug)
        );
      });
  }

  /**
   * The Single's document as a release would put it live: its working draft
   * where the write would fold one in, otherwise its stored row with its
   * components, read as storage holds it, with no read hooks and no reader's
   * access. Answered with the row's id; `null` for a Single with no
   * draft/published lifecycle or with no stored row.
   *
   * Never creates the row, unlike the Single's ordinary read: a Single with no
   * stored document has nothing to put live, and asking must not write one.
   * The pending change is found by the rule every read of "the draft" uses
   * (`resolveDraftOverlay`), as the system and in no request language, as the
   * document-wide write carries none.
   */
  async releaseGoingLiveDocument(params: {
    slug: string;
  }): Promise<{ entryId: string; document: Record<string, unknown> } | null> {
    const meta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      params.slug,
      this.logger
    );
    if (meta?.status !== true) return null;
    const fieldConfigs = meta.fields ?? [];
    const overlay = resolveDraftOverlay({
      ...draftDocumentFacts(meta),
      entityKind: "single",
      fields: fieldConfigs,
      componentSchemas: await resolveComponentSchemas(fieldConfigs),
      includeWorkingDraft: true,
      // As the system: this is what goes live, not what someone may see.
      callerMayEdit: true,
      requestLocale: null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    // In a transaction of its own, which writes nothing: the stored-document
    // read takes one.
    return this.adapter
      .transaction(async tx => {
        const row = await tx.selectOne<SingleDocument>(meta.tableName, {});
        if (!row) return null;
        const pending = overlay.overlay
          ? await new VersionsRepository(tx).findWorkingDraft(
              { scopeKind: "single", scopeSlug: params.slug, entryId: row.id },
              overlay.draftLocale
            )
          : undefined;
        const snapshot = pending?.snapshot;
        if (typeof snapshot === "object" && snapshot !== null) {
          return {
            entryId: row.id,
            document: snapshot as Record<string, unknown>,
          };
        }
        const stored = await liveStoredDocument({
          tx,
          row,
          locale: null,
          companion: null,
          companionExists: false,
          fieldGroupDataService: this.fieldGroupDataService,
          parentTable: meta.tableName,
          fieldConfigs,
          slug: params.slug,
        });
        return {
          entryId: row.id,
          document: this.queryService.deserializeJsonFields(
            { ...stored, id: row.id, updatedAt: row.updatedAt },
            meta.fields
          ),
        };
      })
      .catch(async (error: unknown) => {
        // A read the database is not migrated for answers as such, the
        // Single named alone: its transaction wrote nothing, and the
        // registry is read once that transaction has let its connection go.
        throw await asNotMigrated(
          error,
          singleNotMigrated(this.singleRegistryService, params.slug)
        );
      });
  }

  /**
   * The other languages whose unreleased work a release's document-wide write
   * of this Single would be refused over, read now from the pool: the same
   * rule the write asks under its row lock. Answered with the id of the row
   * it was asked of, so a caller can tell the Single's document from one it
   * held before; `null` for a Single with no stored document.
   */
  async releaseHeldDraftLocales(params: {
    slug: string;
  }): Promise<{ entryId: string; locales: string[] } | null> {
    const singleMeta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      params.slug,
      this.logger
    );
    if (!singleMeta) return null;
    const row = await this.adapter
      .selectOne<SingleDocument>(singleMeta.tableName, {})
      .catch(async (error: unknown) => {
        // As the release's other reads of the Single answer it.
        throw await asNotMigrated(
          error,
          singleNotMigrated(this.singleRegistryService, params.slug)
        );
      });
    if (!row) return null;
    return {
      entryId: row.id,
      locales: await this.languagesHoldingDrafts(
        new VersionsRepository(this.adapter),
        singleMeta,
        params.slug,
        row.id
      ),
    };
  }

  /**
   * The languages a write to every language that publishes puts live, each to
   * be asked about: those the stored `statuses` and the main row's
   * `mainStatus` name, and every configured language where the Single
   * reaches a localized field group.
   */
  private languagesToPublish(
    statuses: ReadonlyMap<string, string | null>,
    mainStatus: unknown,
    reachesLocalizedFieldGroup: boolean
  ): string[] {
    const configured =
      this.localization?.locales.map(locale => locale.code) ?? [];
    return languagesToAsk(
      languagesGoingLiveFrom({
        statuses,
        configured,
        defaultLocale: this.localization?.defaultLocale,
        mainPublished: mainStatus === "published",
      }),
      { configured, reachesLocalizedFieldGroup }
    );
  }

  /**
   * The languages a pending change a write to every language promotes goes
   * live in, as stored on `db`: where the Single is localized, keeps drafts
   * and holds a working draft in that write's own slot, every configured
   * language. The change can carry shared values, which every language's
   * document shows, so a language already live is changed by it as surely as
   * the draft's own. A draft the schema has since made ineligible is not
   * promoted, and is asked about all the same: asking about more languages can
   * only refuse.
   */
  private async languagesPromoted(
    db: TransactionContext | DrizzleAdapter,
    singleMeta: DynamicSingleRecord,
    slug: string,
    entryId: string
  ): Promise<string[]> {
    if (singleMeta.versions?.drafts?.enabled !== true) return [];
    const locale = workingDraftLocale({
      documentLocalized: singleMeta.localized === true,
      requestLocale: null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    if (locale === null) return [];
    const repo = new VersionsRepository(db);
    const ref = { scopeKind: "single" as const, scopeSlug: slug, entryId };
    // Under per-language storage the promote takes the shared draft with this
    // slot's own, so a Single whose only change is shared holds one too.
    const holds = draftsKeptByPart()
      ? holdsPendingChange(await findPartDrafts(repo, ref, locale))
      : (await repo.findWorkingDraft(ref, locale)) !== undefined;
    return languagesPromotedChangeReaches(
      holds ? locale : undefined,
      this.localization?.locales.map(language => language.code) ?? []
    );
  }

  /**
   * Asks the publish permission and rule once for each language a write to
   * every language puts live, those a pending change it promotes goes live in
   * among them, each time told that language and all of them, as publishing
   * every language does: a rule that answers by language answers for each,
   * and any refusal refuses the write. The languages asked, which the row
   * lock compares with what goes live, or the first refusal.
   */
  private async askPublishInEachLanguage(params: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    document: SingleDocument;
    reachesLocalizedGroup: boolean;
    options: UpdateSingleOptions;
  }): Promise<{ asked: string[] } | { refusal: SingleResult }> {
    const { slug, singleMeta, document, options } = params;
    const companion = this.translationsOf(singleMeta);
    const statusesReadable =
      companion !== null &&
      companion.hasStatus &&
      (await resolveCompanionReadiness(this.adapter, {
        companionTableName: companion.companionTableName,
        mainTableName: singleMeta.tableName,
        localizedColumns: companion.localizedFields.map(f => f.column),
      })) === "ready";
    const asked = [
      ...new Set([
        ...this.languagesToPublish(
          statusesReadable && companion
            ? await readCompanionLocaleStatusAll(
                this.adapter.getDrizzle<
                  Parameters<typeof readCompanionLocaleStatusAll>[0]
                >(),
                companion.table,
                document.id,
                cachedCompanionReadiness(
                  this.adapter,
                  companion.companionTableName
                )
              )
            : new Map<string, string | null>(),
          document.status,
          params.reachesLocalizedGroup
        ),
        ...(await this.languagesPromoted(
          this.adapter,
          singleMeta,
          slug,
          document.id
        )),
      ]),
    ];
    const denied = await askEachLanguage(asked, () =>
      checkSingleAccess({
        slug,
        operation: "publish",
        user: options.user,
        overrideAccess: options.overrideAccess,
        trusted: options.trusted,
        routeAuthorized: false,
        rbacAccessControlService: this.rbacAccessControlService,
        visitor: this.fieldRuleVisitor,
        authenticatedScope: options.authenticatedScope,
        logger: this.logger,
      })
    );
    if (!denied) return { asked };
    // The languages refused are for the server log only.
    this.logger.warn("Publish refused in some languages", {
      single: slug,
      refusedLanguages: denied.refused,
    });
    return { refusal: denied.refusal };
  }

  /**
   * The configured languages other than a document-wide write's own holding a
   * working draft of this Single, through `languagesHoldingWorkingDrafts`;
   * none, without a read, when the Single keeps no drafts.
   */
  private async languagesHoldingDrafts(
    versions: VersionsRepository,
    singleMeta: DynamicSingleRecord,
    slug: string,
    entryId: string
  ): Promise<string[]> {
    if (singleMeta.versions?.drafts?.enabled !== true) return [];
    const drafts = await versions.findAllWorkingDrafts({
      scopeKind: "single",
      scopeSlug: slug,
      entryId,
    });
    return languagesHoldingWorkingDrafts({
      draftLocales: drafts.map(draft => draft.locale),
      writeDraftLocale: workingDraftLocale({
        documentLocalized: singleMeta.localized === true,
        // A wildcard carries no request locale by the time it reaches the
        // write: it was resolved away so the body never sees it as one.
        requestLocale: null,
        defaultLocale: this.localization?.defaultLocale ?? null,
      }),
      configuredLocales: this.localization?.locales.map(l => l.code) ?? [],
    });
  }

  /** A save in this Single's history; see `recordSaveEvent`. */
  /**
   * How a rewrite of one language's pending change is judged (taking the live
   * values into it, or discarding it): from the version its request carries,
   * on the Single's own row and the pending change's language. Decided before
   * the transaction, so a version that names another language is refused as
   * the validation error it is before anything is read under the lock.
   *
   * @throws The validation error of a version that is not one, or that
   *   names no version of the pending change's language.
   */
  private async pendingChangeJudging(
    params: {
      slug: string;
      locale?: string | null;
      version?: Readonly<Record<string, unknown>>;
    },
    singleMeta: DynamicSingleRecord
  ): Promise<SinglePendingChangeJudging> {
    const check = versionCheckFor(
      { ...params.version },
      {
        exempt: releaseRunExemptFor({
          scopeKind: "single",
          scopeSlug: params.slug,
        }),
      }
    );
    const companion = this.translationsOf(singleMeta);
    const ready = await this.translationsReady(singleMeta, companion);
    const languagesTable = translationTableOf(companion, ready);
    const draftLocale = workingDraftLocale({
      documentLocalized: singleMeta.localized === true,
      requestLocale: params.locale ?? null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    return {
      check,
      table: singleMeta.tableName,
      languagesTable,
      locale: judgedLanguage(
        givenOf(check),
        languagesTable === null ? undefined : (draftLocale ?? undefined)
      ),
    };
  }

  /**
   * Judge a rewrite of a pending change under the Single's lock, before it
   * writes: the Single's own row, which every save of the change moves, and
   * the change's language. Throws when out of date, rolling the rewrite back;
   * returns the rows as they stood, for an overwrite's record of whom it
   * replaced.
   */
  private async refuseIfPendingChangeMoved(
    tx: TransactionContext,
    judging: SinglePendingChangeJudging,
    id: string,
    stale: PendingChangeStale
  ): Promise<{
    main: DocumentRevisionState | undefined;
    language: PartState | undefined;
  }> {
    stale.lockedId = id;
    const locales = judging.locale === undefined ? undefined : [judging.locale];
    const main = await refuseIfMainMoved(
      tx,
      this.adapter.dialect,
      judging.check,
      {
        table: judging.table,
        id,
        languages: languagesJudged(judging.languagesTable, locales),
      },
      stale.holder
    );
    return { main, language: judgedLanguageStates(main, locales)?.[0] };
  }

  /**
   * The refusal of a pending change's rewrite found out of date inside its
   * transaction, read from the Single as it is now that the transaction has
   * rolled back; undefined when it was not.
   */
  private async staleRefusalAfterRollback(
    params: {
      slug: string;
      user?: UserContext;
      overrideAccess?: boolean;
      routeAuthorized?: boolean;
      authenticatedScope?: AuthenticatedScope;
    },
    stale: PendingChangeStale
  ): Promise<NextlyError | undefined> {
    const check = stale.judging?.check;
    if (!stale.holder.at || !stale.lockedId || check?.kind !== "judge") {
      return undefined;
    }
    return staleVersionErrorFor(poolRevisionReader(this.adapter), {
      dialect: this.adapter.dialect,
      scopeKind: "single",
      slug: params.slug,
      id: stale.lockedId,
      given: check.given,
      at: stale.holder.at,
      reader: {
        user: params.user,
        trusted: fieldTrustOf(params),
        authenticatedScope: params.authenticatedScope,
      },
    });
  }

  /**
   * Record an overwrite in this Single's history, when the update said to
   * overwrite: whatever the Single keeps, in the write's transaction, so a
   * save that cannot record it is not kept either. Whom it replaced is read
   * from `before`, the rows as the save found them before writing.
   */
  private async recordOverwriteIfAsked(
    tx: TransactionContext,
    check: VersionCheck,
    target: { slug: string; id: string; options: UpdateSingleOptions },
    before: {
      main: DocumentRevisionState | undefined;
      language: PartState | undefined;
      /** Every language's row, for a write over all of them at once. */
      languages?: readonly PartState[];
      locale: string | undefined;
    }
  ): Promise<void> {
    await recordOverwriteIfAsked(
      tx,
      { adapter: this.adapter },
      check,
      {
        subject: { kind: "single", slug: target.slug, id: target.id },
        actor: actorForWrite(target.options.actor ?? null, target.options.user),
        personName: target.options.user?.name ?? null,
        locale: before.locale ?? null,
      },
      before
    );
  }

  /**
   * A save in this Single's history, and on the same transaction each approval it left behind
   * withdrawn: the step every save of an entry takes too (`recordSaveWithdrawingApprovals`), so a
   * save that changes approved content withdraws that approval, moving the part to the workflow's
   * `onEdit` stage. `inPlaceTranslated` names the translated fields of a save written in place on a
   * translated Single, which changes what every language shows of the fields they share; a held
   * save, or one on a Single without translations, leaves it out.
   */
  private recordSingleSave(
    tx: TransactionContext,
    slug: string,
    id: string,
    options: UpdateSingleOptions,
    save: {
      locale: string | null;
      toState: string | null;
      versionNo: number | null;
    },
    inPlaceTranslated: readonly string[] | null = null
  ): Promise<void> {
    return recordSaveWithdrawingApprovals(
      tx,
      { adapter: this.adapter },
      {
        subject: { kind: "single", slug, id },
        actor: actorForWrite(options.actor ?? null, options.user),
        personName: options.user?.name ?? null,
        ...save,
        sourceVersionNo: options.sourceVersionNo ?? null,
      },
      inPlaceTranslated
    );
  }

  /**
   * What a publish of this Single, as a release performs it, would be refused
   * with by validation, judged now and without writing: the release's own
   * write — the status alone, every language at once, as `user` — through the
   * same promotion gate the write judges with. Its pending change when it has
   * one; otherwise the stored document, when it is not live already.
   *
   * Judged for `user` as the write judges its caller: field rules applied
   * with their grants, so a pending change to a field they may no longer
   * write is reported as the write refuses it, by the gate's own refusal
   * (each field at fault, coded `FORBIDDEN`). The write's hooks are not run,
   * since they may reach outside this process. Answered with the id of the
   * row it was asked of; `null` for a Single with no stored document or no
   * draft/published lifecycle.
   */
  async releasePublishIssues(params: {
    slug: string;
    user: UserContext;
  }): Promise<{ entryId: string; issues: ValidationIssue[] } | null> {
    // The wildcard resolves to the unlocalized write, whose language is the
    // default one where the Single keeps translations.
    const setup = await this.promotionSetup(params.slug, undefined);
    if (setup === null) return null;
    const { meta, fieldConfigs, companion, writeLocale, companionExists } =
      setup;
    const { componentSchemas } = setup;
    // The caller's grants, resolved before the transaction opens, as the
    // write resolves them: a pooled read issued while the transaction holds a
    // connection waits for that connection on a small pool.
    const grants = await resolvedCallerGrants(
      params.user,
      undefined,
      this.fieldRuleVisitor
    );
    const readsEntry = await this.readsSingle(params.slug, params);
    // Read in a transaction of its own, which writes nothing: the gate reads
    // the live document through one.
    return this.adapter
      .transaction(async tx => {
        const row = await tx.selectOne<SingleDocument>(meta.tableName, {});
        if (!row) return null;
        const { draftLocale, eligible } = resolveDraftHold({
          collectionHasStatus: true,
          draftsVersioningEnabled: meta.versions?.drafts?.enabled === true,
          documentLocalized: meta.localized === true,
          entityKind: "single",
          fields: fieldConfigs,
          componentSchemas,
          namedStatus: "published",
          liveStatus: row.status,
          requestLocale: writeLocale ?? null,
          defaultLocale: this.localization?.defaultLocale ?? null,
        });
        const pending = eligible
          ? await new VersionsRepository(tx).findWorkingDraft(
              { scopeKind: "single", scopeSlug: params.slug, entryId: row.id },
              draftLocale
            )
          : undefined;
        const drafts = pending
          ? [{ locale: draftLocale ?? null, snapshot: pending.snapshot }]
          : (await this.writeLocaleIsLive(tx, {
                mainStatus: row.status,
                liveStatus: row.status,
                companion: companionExists ? companion : null,
                entryId: row.id,
                writeLocale,
              }))
            ? []
            : [{ locale: draftLocale ?? writeLocale ?? null, snapshot: {} }];
        const issues = await refusalIssues(() =>
          promotionIssues(drafts, {
            // The caller the release's write has: the member's author, checked.
            ...this.promotionGate(
              setup,
              tx,
              row,
              { user: params.user },
              grants,
              readsEntry
            ),
            // Every language goes live, so none falls back to another.
            enforceLocalizedRequired: true,
          })
        );
        return { entryId: row.id, issues };
      })
      .catch(async (error: unknown) => {
        // A read the database is not migrated for answers as such, the
        // Single named alone: its transaction wrote nothing, and the
        // registry is read once that transaction has let its connection go.
        throw await asNotMigrated(
          error,
          singleNotMigrated(this.singleRegistryService, params.slug)
        );
      });
  }

  /**
   * Whether the field rules refuse `user` the promotion of this Single's
   * working draft, judged as its publish judges them: the draft against the
   * Single as stored, in the language it is kept for, through the promotion
   * gate ({@link promotionIssues}). Only the gate's field-rule refusals
   * count: a schema finding is the publish's to report, and says nothing of
   * what this caller may see.
   *
   * A read asks it before showing a pending change to a caller who may
   * publish the Single and not update it, so the change is shown only where
   * that caller could put it live: a value a field rule keeps them from
   * writing is not theirs to see before it is published. `true` where the
   * Single cannot be judged.
   */
  async workingDraftPromotionRefused(params: {
    slug: string;
    /** The working draft the read would show, as stored. */
    snapshot: unknown;
    /** The slot it is kept under, as the read keyed it. */
    draftLocale: string | null;
    /** The language read, whose translations the stored Single is judged with. */
    locale: string | undefined;
    user: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<boolean> {
    // Judged in the status write's language, whatever the read that asks it
    // involves: a field rule told every language could refuse a promotion
    // the write allows, or allow one it refuses.
    return withRuleLanguage(
      writeLanguagesFor(this.localization, params.locale),
      () => this.judgeWorkingDraftPromotion(params)
    );
  }

  /** {@link workingDraftPromotionRefused}, in the language it is asked in. */
  private async judgeWorkingDraftPromotion(
    params: Parameters<SingleMutationService["workingDraftPromotionRefused"]>[0]
  ): Promise<boolean> {
    const setup = await this.promotionSetup(params.slug, params.locale);
    if (setup === null) return true;
    // Resolved before the transaction opens, as the write resolves them.
    const grants = await resolvedCallerGrants(
      params.user,
      params.authenticatedScope
    );
    const readsEntry = await this.readsSingle(params.slug, params);
    // Read in a transaction of its own, which writes nothing: the gate reads
    // the stored document through one.
    return this.adapter.transaction(async tx => {
      const row = await tx.selectOne<SingleDocument>(setup.meta.tableName, {});
      if (!row) return true;
      const issues = await refusalIssues(() =>
        promotionIssues(
          [{ locale: params.draftLocale, snapshot: params.snapshot }],
          {
            ...this.promotionGate(
              setup,
              tx,
              row,
              {
                user: params.user,
                authenticatedScope: params.authenticatedScope,
              },
              grants,
              readsEntry
            ),
            // One language goes live; the others keep what they hold.
            enforceLocalizedRequired: false,
          }
        )
      );
      return issues.some(issue => issue.code === "FORBIDDEN");
    });
  }

  /**
   * Rebuild the record of which media items a Single uses, from what its
   * tables hold, for `nextly media reindex-usage`. Returns whether the Single
   * has a document to read: one that has never been saved has none.
   */
  async rebuildMediaUsage(
    slug: string,
    heldLanguages: readonly string[]
  ): Promise<boolean> {
    const singleMeta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      slug,
      this.logger
    );
    if (!singleMeta) return false;
    const row = await this.adapter.selectOne<{ id: string }>(
      singleMeta.tableName,
      { columns: ["id"] }
    );
    if (!row) return false;
    const companion = this.translationsOf(singleMeta);
    // Resolved here, off the transaction, and remembered for the read inside
    // it, which may only read what is remembered.
    if (companion) {
      await resolveCompanionReadiness(this.adapter, {
        companionTableName: companion.companionTableName,
        mainTableName: singleMeta.tableName,
        localizedColumns: companion.localizedFields.map(f => f.column),
      });
    }
    // Loaded when a Single's usage is recorded, not with the service.
    const { recordSingleMediaUsage } = await import("./single-media-usage");
    const { lockDocument } = await import(
      "../../media/usage/media-usage-store"
    );
    await this.adapter.transaction(async tx => {
      // Locked before anything is read, so a save in flight is read as it
      // leaves the Single (`lockDocument`).
      await lockDocument(tx, singleMeta.tableName, String(row.id));
      await recordSingleMediaUsage(tx, this.mediaUsageDeps(), {
        slug,
        rowId: row.id,
        tableName: singleMeta.tableName,
        fields: singleMeta.fields ?? [],
        companion,
        heldLanguages,
      });
    });
    return true;
  }

  /** What recording a Single's media usage reads from this service. */
  private mediaUsageDeps(): SingleMediaUsageDeps {
    return {
      adapter: this.adapter,
      logger: this.logger,
      fieldGroupDataService: this.fieldGroupDataService,
      localization: this.localizationSource,
    };
  }

  /**
   * What judging this Single's promotion in `locale` reads before its
   * transaction opens: its record, its translations' table, the language the
   * write keeps, and its field groups' schemas. `null` for a Single with no
   * draft/published lifecycle.
   */
  private async promotionSetup(slug: string, locale: string | undefined) {
    const singleMeta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      slug,
      this.logger
    );
    if (singleMeta?.status !== true) return null;
    const meta = singleMeta;
    const fieldConfigs = meta.fields ?? [];
    const companion =
      this.localization && storesPerLanguage(meta)
        ? buildCompanionSchema({
            slug,
            tableName: meta.tableName,
            fields: meta.fields as { name: string; type: string }[],
            dialect: this.adapter.dialect,
            status: publishesPerLanguage(meta),
          })
        : null;
    const writeLocale =
      companion && this.localization
        ? resolveRequestedLocale(this.localization, locale)
        : undefined;
    const companionExists =
      companion !== null &&
      writeLocale !== undefined &&
      (await resolveCompanionReadiness(this.adapter, {
        companionTableName: companion.companionTableName,
        mainTableName: meta.tableName,
        localizedColumns: companion.localizedFields.map(f => f.column),
      })) === "ready";
    const componentSchemas =
      meta.versions?.drafts?.enabled === true
        ? await resolveComponentSchemas(fieldConfigs)
        : null;
    return {
      slug,
      meta,
      fieldConfigs,
      companion,
      writeLocale,
      companionExists,
      componentSchemas,
    };
  }

  /**
   * The promotion gate's context for `caller`, judged on `tx` against the
   * stored `row`: one builder for every judgement of a promotion made outside
   * the publish itself, so they judge one caller alike.
   */
  private promotionGate(
    setup: NonNullable<Awaited<ReturnType<typeof this.promotionSetup>>>,
    tx: TransactionContext,
    row: SingleDocument,
    caller: { user: UserContext; authenticatedScope?: AuthenticatedScope },
    grants: () => Promise<CallerGrants>,
    /** Whether the caller may read the Single; see `readsSingle`. */
    readsEntry: boolean
  ): Omit<PromoteGateContext, "enforceLocalizedRequired"> {
    const { slug, meta, fieldConfigs, companion, companionExists } = setup;
    return {
      ...promoteCallerFor({
        tx,
        slug,
        defaultLocale: this.localization?.defaultLocale ?? null,
        fields: fieldConfigs,
        componentFields: componentSlug =>
          setup.componentSchemas?.get(componentSlug)?.fields,
        options: { ...caller, overrideAccess: false },
        grants,
        visitor: this.fieldRuleVisitor,
        readsEntry,
        localization: this.localization,
        tableName: meta.tableName,
      }),
      entryId: row.id,
      toLogical: doc =>
        this.queryService.deserializeJsonFields(
          { id: row.id, updatedAt: row.updatedAt, ...doc },
          meta.fields
        ),
      liveStoredFor: gateLocale =>
        liveStoredDocument({
          tx,
          row,
          locale: gateLocale,
          companion,
          companionExists,
          fieldGroupDataService: this.fieldGroupDataService,
          parentTable: meta.tableName,
          fieldConfigs,
          slug,
        }),
      status: "published",
      localizedFieldNames: new Set(
        (companion?.localizedFields ?? []).map(f => f.name)
      ),
    };
  }

  /**
   * Whether `caller` may read the Single in every language; see
   * `readsSingleInEveryLanguage`.
   */
  private async readsSingle(
    slug: string,
    caller: {
      user?: UpdateSingleOptions["user"];
      authenticatedScope?: AuthenticatedScope;
    }
  ): Promise<boolean> {
    return readsSingleInEveryLanguage({
      slug,
      user: caller.user,
      authenticatedScope: caller.authenticatedScope,
      rbacAccessControlService: this.rbacAccessControlService,
      visitor: this.fieldRuleVisitor,
      logger: this.logger,
      localization: this.localization,
    });
  }

  /**
   * Refuse a save whose values break the Single's declared rules: the same
   * gate the collection write paths run. Singles updates are PATCH
   * semantics, so absent keys stay untouched and provided keys must hold. An
   * issue on a field the caller may not read is told without naming it or
   * its value.
   *
   * Judged on the pool, never inside the save's transaction: a field type's
   * validator may read what another Single defines (the page builder's
   * shared styles, say), and inside the transaction that read would wait on
   * the pool for the connection the transaction holds.
   */
  private async assertSaveValid(args: SaveJudgement): Promise<void> {
    const { slug, fieldConfigs } = args;
    const validationView = relationshipValidationView(args.data, fieldConfigs);
    const judgedIssues = await validateEntryData(
      validationView,
      attachFieldValidators("single", slug, fieldConfigs),
      {
        mode: "update",
        req: args.user ? { user: args.user } : {},
        ...(args.storedProvenancePaths
          ? { storedProvenancePaths: args.storedProvenancePaths }
          : {}),
        // A component inside a group or repeater is judged here, since no
        // component write reaches it.
        componentFields: await containedComponentResolver(
          fieldConfigs,
          async componentSlug =>
            (await this.fieldGroupDataService?.getComponentFields(
              componentSlug
            )) ?? null
        ),
        localizedFieldNames: args.localizedFieldNames,
        enforceLocalizedRequired: args.enforceLocalizedRequired,
        write: {
          ...storedFieldRead.entryWriteContext({
            kind: "single",
            slug,
            ...(args.writeLocale === undefined
              ? {}
              : { locale: args.writeLocale }),
            connection: {
              db: this.adapter,
              executor: undefined,
              defaultLocale: this.localization?.defaultLocale ?? null,
            },
          }),
          // Who the write is made as, from the reader its access is judged
          // by, as a collection entry's write is told it; a visitor by the
          // Public role this service's gate reads.
          caller: fieldWriteCaller({
            ...args.reader,
            visitor: this.fieldRuleVisitor,
          }),
        },
      }
    );
    const validationIssues = await issuesTheReaderMaySee(judgedIssues, {
      kind: "single",
      slug,
      document: validationView,
      fields: fieldConfigs,
      fieldGroups: this.fieldGroupDataService,
      entryId: args.entryId,
      // A Single the reader may not read is shown to them in no part.
      rowReadable: () =>
        this.readsSingle(slug, {
          user: args.user,
          authenticatedScope: args.reader.authenticatedScope,
        }),
      reader: args.reader,
    });
    if (validationIssues.length > 0) {
      throw NextlyError.validation({ errors: validationIssues });
    }
  }

  /**
   * The Single's version as an overwrite is about to be judged on it, read on
   * the pool BEFORE the judgement, so a save that lands after the read moves
   * it: compared under the row lock with the version as committed then
   * (`staleParts`, as a `_rev` is), a version that moved means the values
   * were judged against a Single that has since changed. Its own row and the
   * languages the save is judged on, as `_rev` names them; undefined where
   * the Single has no row yet. Read on the caller's transaction where the
   * save runs inside one (`readBeforeTransaction`).
   */
  private async versionJudgedAgainst(row: {
    readonly table: string;
    readonly id: string;
    readonly languages?: { table: string; locales: readonly string[] };
  }): Promise<DecodedVersion | undefined> {
    const state = await this.readBeforeTransaction(tx =>
      readDocumentRevision(tx ?? poolRevisionReader(this.adapter), {
        dialect: this.adapter.dialect,
        table: row.table,
        id: row.id,
        ...(row.languages ? { languages: row.languages } : {}),
      })
    );
    return state === undefined ? undefined : versionOfRevision(state);
  }

  /**
   * A read the save makes before its own transaction opens. On the pool where
   * the save is the flow's only transaction, as these reads always were. Where
   * the save runs inside a caller's transaction, that transaction already holds
   * a connection, so a read on the pool would take a second one: blind to what
   * the caller wrote, and on a pool of one waiting for the connection the
   * caller holds. There it is read on the caller's transaction instead, as a
   * part joined to it (`tx`), which the save's own transaction joins as well.
   */
  private readBeforeTransaction<T>(
    read: (tx: TransactionContext | undefined) => Promise<T>
  ): Promise<T> {
    return this.adapter.transactionOpenInFlow()
      ? this.adapter.transaction(tx => read(tx))
      : read(undefined);
  }

  /**
   * The field-group values of the pending change a publish of the Single
   * would put live, by field and as a write sends them, read before the
   * save's transaction (`readBeforeTransaction`): the language's pending
   * change, and the shared part's beside it where changes are kept by part.
   * A clear the change holds takes what the field holds, as one the save sent
   * would, and that removal is judged inside the transaction, where a
   * companion's readiness can only be read: the preflight discovers it from
   * these values. Nothing where no change is pending.
   */
  private async pendingFieldGroupValues(args: {
    singleMeta: DynamicSingleRecord;
    documentId: string;
    locale: string | undefined;
    schemas: ComponentSchemas | null;
  }): Promise<Record<string, unknown>> {
    const { singleMeta, schemas } = args;
    const ref = {
      scopeKind: "single" as const,
      scopeSlug: singleMeta.slug,
      entryId: args.documentId,
    };
    const locale = workingDraftLocale({
      documentLocalized: singleMeta.localized === true,
      requestLocale: args.locale ?? null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    });
    const slots =
      draftsKeptByPart() && typeof locale === "string"
        ? [SHARED_DRAFT_SLOT, locale]
        : [locale];
    const values: Record<string, unknown> = {};
    await this.readBeforeTransaction(async tx => {
      const repo = new VersionsRepository(tx ?? this.adapter);
      for (const slot of slots) {
        const draft = await repo.findWorkingDraft(ref, slot);
        if (draft === undefined) continue;
        Object.assign(
          values,
          draftComponentValues(
            snapshotRecord(draft.snapshot),
            singleMeta.fields
          )
        );
      }
    });
    return stripSingleComponentTags(
      values,
      singleMeta.fields,
      componentSlug => schemas?.get(componentSlug)?.fields
    );
  }

  /**
   * Updates the Single, its hooks told whether the update moves the shared
   * part (`writeMovesSharedPart`, from the Single's own fields), as they are
   * told its languages.
   */
  async update(
    slug: string,
    data: Record<string, unknown>,
    requested: UpdateSingleOptions = {}
  ): Promise<SingleResult> {
    // An older spelling of a configured language (`pt_BR` for `pt-BR`), accepted for one release,
    // is written under the configured code the rows are stored under (`configuredLocale`); a code
    // naming no configured language is left as given, for the write to refuse.
    const configured =
      typeof requested.locale === "string" && this.localization
        ? configuredLocale(this.localization, requested.locale)
        : undefined;
    const rawOptions =
      configured === undefined || configured === requested.locale
        ? requested
        : { ...requested, locale: configured };
    const meta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      slug,
      this.logger
    );
    // A save to every language settles every language it puts live in one pass for the
    // translators once it commits, rather than one pass per language.
    return settleTranslationsTogether(() =>
      withWriteParts(
        { shared: this.movesSharedPart(meta, data, rawOptions.locale) },
        () => this.updateInParts(slug, data, rawOptions)
      )
    );
  }

  /**
   * Whether an update of `body` in `locale` moves the Single's shared part:
   * asked of the body as sent before the hooks run (`update`), and of the
   * payload as persisted once they have (`settleWriteParts`). The whole
   * document where the Single is gone.
   */
  private movesSharedPart(
    meta: DynamicSingleRecord | null | undefined,
    body: Record<string, unknown>,
    locale: string | undefined
  ): boolean {
    return (
      meta === null ||
      meta === undefined ||
      writeMovesSharedPart(
        {
          hasLifecycle: hasLifecycle(meta),
          fields: (meta.fields ?? []) as unknown as SharedPartOf["fields"],
          localized: meta.localized === true,
          publishesPerLanguage: keepsStatusPerLanguageIn(meta),
          defaultLocale: this.localization?.defaultLocale,
        },
        body,
        locale
      )
    );
  }

  private async updateInParts(
    slug: string,
    data: Record<string, unknown>,
    // Named `rawOptions` because the body must not read it: the wildcard locale
    // is resolved away into `options` immediately below. See there.
    rawOptions: UpdateSingleOptions = {}
  ): Promise<SingleResult> {
    // Refused first when the Single is removed from code, before any hook or
    // read of its document, so a refused write changes nothing.
    await refuseWriteIfRemovedFromCode("single", slug);
    // Judged against the version the caller read, when it sent one: decided
    // here, before the version and `_overwrite` are dropped below. A release
    // run's own write is exempt, and nothing a caller sends can make it so.
    let versionCheck: VersionCheck;
    // The fields the save names as restored, read before the key is dropped
    // with the version below: as server code stated them, or as the body's
    // `_restoredFrom` names them. Malformed, it is refused as a version is.
    let restoredFrom: FieldSources | undefined;
    // A publish made without review, and why, read off the body here: the publish gate is told
    // it, and it is never stored, so it is dropped with the version below. Malformed, it is
    // refused as a version is.
    let withoutReview: { reason: string } | undefined;
    // What the body claims about where its translated values came from.
    let bodyClaims: ProvenanceClaims | undefined;
    try {
      versionCheck = versionCheckFor(data, {
        exempt: releaseRunExemptFor({ scopeKind: "single", scopeSlug: slug }),
      });
      restoredFrom = rawOptions.restoredFrom ?? restoredFromOf(data);
      withoutReview = withoutReviewOfBody(data);
      // Read before the key is dropped with the version below.
      bodyClaims = provenanceClaimsOf(data);
      assertClaimsAllowed(
        bodyClaims,
        actorForWrite(rawOptions.actor, rawOptions.user)
      );
      // A copy's source must be another of the site's languages, as for a collection's save.
      assertCopySources(bodyClaims, {
        configured: this.localization?.locales.map(l => l.code) ?? [],
        target:
          rawOptions.locale === EVERY_LOCALE
            ? null
            : (rawOptions.locale ?? this.localization?.defaultLocale ?? null),
      });
    } catch (error) {
      return buildSingleErrorResult(
        error,
        "Failed to update Single document",
        this.adapter.dialect
      );
    }
    // An accepted suggestion's claims are server code's own, over the body's.
    const provenanceClaims = rawOptions.acceptance
      ? { ...bodyClaims, ...rawOptions.acceptance.claims }
      : bodyClaims;
    // The version a client sends back with what it read is the server's to
    // decide, so it is dropped before any hook or gate reads the body.
    data = withoutDocumentVersionKeys(data);
    // {@link EVERY_LOCALE} is a SWEEP INSTRUCTION, not a write locale. Resolved
    // once, here, so the twenty-odd places below that derive from
    // `options.locale` — `writeLocale`, the snapshot locale, the event payloads
    // — keep receiving a real locale or nothing. Mirrors the collection write
    // path exactly, because a Single scheduled in a release must behave the way
    // an entry scheduled in the same release behaves.
    // Read once, as plain data: a caller's object may compute a key on each
    // read, and the gate a write asks and the write itself must read the same
    // body.
    data = { ...data };
    // Said beside the values, never one of them: taken off before the save to every language
    // judges what its body names, and before any hook or gate reads it.
    delete data[WITHOUT_REVIEW_KEY];
    const sweepAllLocales = rawOptions.locale === EVERY_LOCALE;
    const withSources: UpdateSingleOptions = restoredFrom
      ? { ...rawOptions, restoredFrom }
      : rawOptions;
    const options: UpdateSingleOptions = sweepAllLocales
      ? { ...withSources, locale: undefined }
      : withSources;

    // Not the options themselves: they carry the request, whose headers hold
    // the caller's credentials.
    this.logger.debug("Updating Single document", {
      slug,
      locale: options.locale,
    });

    // Set true once the update transaction commits with a real write (which
    // always appends the outbox event); lets the catch and the `!updated`
    // return report a committed-but-post-hook-failed write as `eventRecorded`
    // even when `success` is false. Declared out here so every return sees it.
    let eventRecorded = false;
    // Set once a row is actually written, independent of the recording and
    // revalidation opt-outs — the durable-write signal the retention pass keys
    // off, so a Single that opts out of BOTH still triggers write-path cleanup.
    let committedWrite = false;
    // This Single's translation table and the language written, once known,
    // for the catch: a table dropped after its `ready` verdict was remembered
    // fails any read or write of it, before the transaction or inside it.
    let translations: { table: string; locale?: string } | undefined;
    // Whether the outbox event was actually appended: false when the Single
    // opted out of recording (`webhooks: false`), so the post-commit drain is
    // scheduled only for a write that recorded something. The three single.*
    // events share one resource, so the first call's result covers them all.
    let recorded = false;
    // The tags this write invalidates (`nextly:single:{slug}`), computed after
    // the event is recorded and carried on every post-event return so a
    // committed-but-hook-failed write still flushes its revalidation.
    let revalidationIntent: RevalidationIntent | undefined;
    // Whether the committed attempt held its edit as a working draft: the live Single a visitor
    // reads is then unchanged, so no cached page of it expires.
    let heldEditCommitted = false;
    // The version this save produced, read inside its own transaction.
    let writtenVersion: string | undefined;
    // Set when the in-transaction transition check refuses the write against the
    // row-locked status. Declared out here (not in `try`) so the catch can read
    // it: the adapter wraps the thrown sentinel in a DatabaseError as the
    // transaction rolls back, so `instanceof` no longer identifies it after the
    // throw, but this result stays correct regardless of how the error is wrapped.
    let transitionDeniedResult: SingleResult | undefined;
    // Set when the version given is found out of date inside the transaction:
    // where to read the current one once it has rolled back.
    const staleWrite: StaleWriteHolder = {};
    // The id of the Single's row, once known, for that read.
    let lockedDocumentId: string | undefined;

    try {
      // 1. Get Single metadata from registry
      const storedMeta = await resolveSingleForRequest(
        this.adapter,
        this.singleRegistryService,
        slug,
        this.logger,
        // A write: refused in production where the Single was never registered.
        { intent: "write" }
      );
      // With the fields the running configuration declares that the registry row predates: a
      // production start writes no registry row and serves those fields over it, so the save
      // accepts, validates and stores them as a read returns them.
      const singleMeta =
        storedMeta &&
        withDeclaredFields(
          storedMeta,
          this.singleRegistryService.getCodeFirstFields(slug)
        );
      if (!singleMeta) {
        return {
          success: false,
          statusCode: 404,
          message: `Single "${slug}" not found`,
        };
      }

      // 1.04. The wildcard moves a LIFECYCLE and nothing else — see the same guard on
      // `updateEntry` for why Strapi withholds `"*"` from its update method and
      // why Nextly, having one door for both, has to enforce the split here.
      if (sweepAllLocales) {
        // Judged on what the write stores: a column a schema hook contributed is never written,
        // so it makes the patch no field write.
        const named = Object.keys(
          withoutContributedColumns(data, singleMeta.tableName)
        );
        const statusOnly = named.length === 1 && named[0] === "status";
        // The VALUE, not merely the key — see the collection guard for why a
        // coerced non-string splits the write instead of refusing it.
        if (statusOnly && !isLifecycleStatus(data.status)) {
          return {
            success: false,
            statusCode: 400,
            message:
              `locale '${EVERY_LOCALE}' moves a publication status, so 'status' ` +
              `must be one of ${LIFECYCLE_STATUSES.join(", ")}. Received: ` +
              `${JSON.stringify(data.status)}.`,
          };
        }
        if (!statusOnly) {
          return {
            success: false,
            statusCode: 400,
            message:
              `locale '${EVERY_LOCALE}' moves the publication status of every ` +
              `language and writes nothing else, so it accepts a 'status' patch ` +
              `alone. Received: ${named.length === 0 ? "an empty patch" : named.join(", ")}. ` +
              `To write field values, name the language they belong to.`,
          };
        }
      }

      // 1.05. The wildcard moves a LIFECYCLE, so a Single that has none has
      // nothing for it to move. Mirrors the collection path, and for the same
      // reason: a Single carrying an ordinary user field named `status` has the
      // column and no lifecycle, and letting the wildcard through would write
      // that business field on one locale — a field write, which the wildcard
      // contract refuses. Refused rather than answered as a no-op success, so a
      // scheduled release cannot report itself applied having moved nothing.
      if (
        sweepAllLocales &&
        (singleMeta as { status?: boolean }).status !== true
      ) {
        return {
          success: false,
          statusCode: 400,
          message:
            `Single '${slug}' has no draft/published lifecycle, so locale ` +
            `'${EVERY_LOCALE}' has no publication status to move across its ` +
            `languages.`,
        };
      }

      // 1.1. reject an unknown write locale rather than silently writing the
      // translatable values into the DEFAULT companion row (which would overwrite real
      // default content). Mirrors the collection write path.
      if (
        this.localization &&
        options.locale &&
        !isValidLocale(this.localization, options.locale)
      ) {
        return {
          success: false,
          statusCode: 400,
          message:
            `Unknown locale '${options.locale}'. Configured locales: ` +
            `${this.localization.locales.map(l => l.code).join(", ")}.`,
        };
      }

      // 1.5. Load the current document first (no auto-create yet), then run the
      // access check before any hooks/DB writes. On the caller's transaction
      // where the save runs inside one, so it sees what the caller wrote
      // (`readBeforeTransaction`).
      let existingDoc = await this.readBeforeTransaction(tx =>
        this.adapter.selectOne<SingleDocument>(
          singleMeta.tableName,
          {},
          tx?.getDrizzle()
        )
      );

      // A write that changes only the status of a Single with a lifecycle is
      // a publish or an unpublish alone, judged by the gate its status names
      // in place of update, whether or not the status moves. Any other field
      // it names is an edit, which needs update whatever its value.
      const gate = await writeGateFor(
        data,
        "single",
        singleMeta.tableName,
        () => (singleMeta as { status?: boolean }).status === true
      );
      // Handed on as the status alone: the system columns a status-only body
      // may also name are never stored, and no hook is handed a value sent by
      // a caller judged without update.
      if (gate !== "update") data = { status: data.status };
      // A write to every language that publishes is judged as publishing
      // every language is, once in each language it puts live (asked below,
      // once its document is resolved and before any hook runs), not once in
      // all of them together: a rule answering by language would otherwise
      // refuse over a language that does not go live.
      const publishesEveryLanguage = sweepAllLocales && gate === "publish";
      // Its grant is asked here, before any work only a publish needs; its rule
      // below, in each language, once the languages going live are known.
      const accessDenied = publishesEveryLanguage
        ? await singleGrantRefusal({
            slug,
            operation: "publish",
            user: options.user,
            overrideAccess: options.overrideAccess,
            rbacAccessControlService: this.rbacAccessControlService,
            visitor: this.fieldRuleVisitor,
            authenticatedScope: options.authenticatedScope,
            logger: this.logger,
          })
        : await checkSingleAccess({
            slug,
            operation: gate,
            user: options.user,
            overrideAccess: options.overrideAccess,
            // The route attests only an update it ran itself.
            routeAuthorized: gate === "update" && options.routeAuthorized,
            rbacAccessControlService: this.rbacAccessControlService,
            visitor: this.fieldRuleVisitor,
            // A scoped API key is judged on its own grants here too, so the session
            // super-admin bypass does not apply to it on the primary update gate.
            authenticatedScope: options.authenticatedScope,
            logger: this.logger,
          });
      if (accessDenied) {
        return accessDenied;
      }
      // A conditional write naming a key no update stores is refused here: its
      // access has been judged, so a caller who may not update is refused
      // alike whatever it names, and no hook has run.
      storedFieldRead.refuseUnstoredKeys(
        options.context,
        { kind: "single", slug },
        { tableName: singleMeta.tableName, fields: singleMeta.fields }
      );
      // A key that is no field, system column or write option has nowhere to go but a column of
      // its name, on the Single's row or a language's: refused here, with access judged and
      // before any hook, rather than written or left to fail in the database. The keys a read
      // adds are taken off, so a document sent back as it was read still saves.
      data = writableBodyOf(
        data,
        "single",
        singleMeta.fields,
        singleMeta.tableName
      );
      // A field group's value may name its field by its column: moved to the declared name before a
      // rule, a validator or a hook reads it.
      data = await withDeclaredNamesInside({
        data,
        fields: singleMeta.fields,
        source: this.fieldGroupDataService,
        from: "caller",
      });
      // The values the save writes beside its status, as the request names them, before any hook
      // (a value a hook adds is the site's own code, not the caller's, and is not judged): told to
      // the publish gate early and under the lock alike, so a save that publishes new values is
      // judged as putting them live even where the Single holds no pending draft.
      const gateWrittenKeys = valueKeysOf(data, "single");
      // A language the body says a value was translated from must be one it may be, as the caller
      // may know of it: asked once they may update the Single, and before any hook.
      const claimed = {
        claims: bodyClaims,
        locale: options.locale,
        defaultLocale: this.localization?.defaultLocale,
      };
      if (existingDoc) {
        await assertSourcesEligible({
          ...claimed,
          document: { kind: "single", slug },
          caller: options,
        });
      } else {
        refuseTranslatedCreate(claimed);
      }

      // 2. Resolve the document to write against. When the Single has never been
      // written, build its default in memory but DO NOT persist it yet. The
      // publish-transition gate below runs after hooks (it needs the post-hook
      // status), and a first write refused there must not leave a row behind —
      // one a concurrent writer could have populated and that a rollback delete
      // would then destroy. The default is inserted only once the write
      // (including any publish) is authorized.
      let autoCreated = false;
      let pendingAutoCreateValues: Record<string, unknown> | null = null;
      // Translatable defaults to seed onto the default-locale companion when the
      // auto-create actually inserts a row (they cannot live on the main table).
      let pendingLocalizedDefaults: Record<string, unknown> = {};
      if (!existingDoc) {
        this.logger.info("Preparing default Single document before update", {
          slug,
        });
        const built = await this.queryService.buildDefaultDocument(singleMeta);
        existingDoc = built.document;
        pendingAutoCreateValues = built.insertValues;
        pendingLocalizedDefaults = built.localizedDefaults;
        autoCreated = true;
      }

      // Where this Single keeps its translatable values, and whether each language publishes on
      // its own: the same derivation as every other read and write of it.
      const companion = this.translationsOf(singleMeta);
      const writeLocale =
        companion && this.localization
          ? resolveRequestedLocale(this.localization, options.locale)
          : undefined;
      // The translations table this save reads and writes, named as soon as it is known: a table
      // dropped after its `ready` verdict was remembered is then answered as not ready wherever the
      // save first meets it, the publish gate's read of what is live before any hook included.
      // `companion` is null when the Single isn't localized, so no table is named for it.
      if (companion) {
        translations = {
          table: companion.companionTableName,
          locale: writeLocale,
        };
      }
      // Probe the companion `_locales` table's existence on the POOLED adapter
      // BEFORE the write transaction opens. Two reasons it must be here and not
      // inside the transaction: with a single-connection pool the transaction
      // holds the only connection, so a pooled probe inside it would deadlock;
      // and probing on the transaction connection would abort the whole
      // transaction on Postgres when the not-yet-migrated table is absent. The
      // in-transaction companion reads are skipped when this is false. The
      // stamp column's verdict is settled beside it, for the recovery that
      // asks the stamp before the save moves it.
      const companionReadiness =
        companion && writeLocale !== undefined
          ? await resolveCompanionWriteReadiness(this.adapter, {
              companionTableName: companion.companionTableName,
              mainTableName: singleMeta.tableName,
              localizedColumns: companion.localizedFields.map(f => f.column),
            })
          : undefined;
      const companionPhysicallyExists = companionReadiness === "ready";
      // A translated save is judged on its own language too, so the version
      // must name it; one from a read of another language is refused here,
      // before anything is written.
      // Judged on its language only where the translation table is ready, as
      // a read names a language only then: a version a read gave before the
      // table existed names none, and the save it is sent with writes the
      // main row alone.
      // A save in another language than the default, with no table to go to,
      // is judged on that language all the same, and so refused here, before
      // any hook runs, as a version from another language's read.
      const judgedLocale = judgedLanguage(
        givenOf(versionCheck),
        companionPhysicallyExists ||
          writeLocale !== this.localization?.defaultLocale
          ? writeLocale
          : undefined
      );
      // A sweep of every language is judged on each, so its version must
      // name each; one that does not is refused before any hook runs.
      if (sweepAllLocales && companion && companionPhysicallyExists) {
        assertVersionNamesEvery(
          givenOf(versionCheck),
          this.localization?.locales.map(l => l.code) ?? []
        );
      }
      // Every language a refusal's current version names: the one the save
      // is judged on, or for a sweep of every language, each of them.
      const judgedLanguages =
        companion &&
        companionPhysicallyExists &&
        (judgedLocale !== undefined || sweepAllLocales)
          ? {
              table: companion.companionTableName,
              locales: sweepAllLocales
                ? (this.localization?.locales.map(l => l.code) ?? [])
                : [judgedLocale as string],
            }
          : undefined;
      // A version below the one the Single already holds is certainly out of
      // date, since a counter only goes up: refused here, before any hook
      // runs. Any other is judged under the row lock.
      if (
        !autoCreated &&
        versionCheck.kind === "judge" &&
        (await certainlyStale(poolRevisionReader(this.adapter), {
          dialect: this.adapter.dialect,
          table: singleMeta.tableName,
          id: existingDoc.id,
          given: versionCheck.given,
          languages: judgedLanguages,
        }))
      ) {
        return buildSingleErrorResult(
          await staleVersionErrorFor(poolRevisionReader(this.adapter), {
            dialect: this.adapter.dialect,
            scopeKind: "single",
            slug,
            id: existingDoc.id,
            given: versionCheck.given,
            at: {
              table: singleMeta.tableName,
              ...(judgedLanguages ? { languages: judgedLanguages } : {}),
            },
            reader: {
              user: options.user,
              trusted: fieldTrustOf(options),
              authenticatedScope: options.authenticatedScope,
              hookInputs: {
                request: options.request,
                context: options.context,
              },
            },
          }),
          "Failed to update Single document",
          this.adapter.dialect
        );
      }

      // Deserialize for hook context
      const existingDeserialized = this.queryService.deserializeJsonFields(
        existingDoc,
        singleMeta.fields
      );

      // Whether a write to every language reaches a localized field group,
      // whose values go live in each language it stores: resolved OFF the
      // transaction, for the reason the component schemas below are.
      const fieldGroupService = this.fieldGroupDataService;
      const reachesLocalizedGroup =
        sweepAllLocales &&
        fieldGroupService !== undefined &&
        (await reachesLocalizedFieldGroup(singleMeta.fields, slug =>
          fieldGroupService.getComponentDefinition(slug)
        ));

      // The languages a write to every language that publishes was asked
      // about before any hook ran (see the gate above).
      let askedBeforeHooks: string[] | undefined;
      if (publishesEveryLanguage && !options.overrideAccess) {
        const answer = await this.askPublishInEachLanguage({
          slug,
          singleMeta,
          document: existingDoc,
          reachesLocalizedGroup,
          options,
        });
        if ("refusal" in answer) return answer.refusal;
        askedBeforeHooks = answer.asked;
      }

      // A save that names a status changes what readers see, so the publish gate is asked of it
      // as a publish of chosen parts is: its early answer here, after the access the save owes and
      // before any hook runs, and its verdict under the row lock below. A part held back refuses
      // the save, and nothing is written.
      const earlySave = this.statusSaveOf(singleMeta, existingDoc.id, {
        status: data.status,
        locale: options.locale,
        everyLanguage: sweepAllLocales,
        withoutReview,
        writtenKeys: gateWrittenKeys,
        sharedDraftPending: await this.publishedSaveCarriesSharedDraft(
          this.adapter,
          singleMeta,
          existingDoc.id,
          data.status
        ),
        languagesMoved: await this.everyLanguageSaveMoves(
          this.adapter,
          singleMeta,
          {
            entryId: existingDoc.id,
            status: data.status,
            everyLanguage: sweepAllLocales,
            companion: companionPhysicallyExists ? companion : null,
            readiness: companionReadiness,
            mainStatus: (existingDoc as { status?: unknown }).status,
          }
        ),
        options,
      });
      // A caller who may not make the move a save naming a status makes is told only that, by the
      // move's own guard under the lock: the gate's answer names a workflow's stages and approvals,
      // so it is not asked, as a collection entry's save does not ask it. A status alone was judged
      // already, by the move's own gate (`gate`).
      const moveRefused =
        earlySave?.status === "published" &&
        gate === "update" &&
        options.overrideAccess !== true &&
        (await checkSingleAccess({
          slug,
          operation: "publish",
          user: options.user,
          overrideAccess: options.overrideAccess,
          trusted: options.trusted,
          // The route authorizes a Single write as `update`, never as `publish`.
          routeAuthorized: false,
          rbacAccessControlService: this.rbacAccessControlService,
          visitor: this.fieldRuleVisitor,
          authenticatedScope: options.authenticatedScope,
          logger: this.logger,
        })) !== null;
      if (earlySave && !moveRefused) {
        await refuseStatusSaveEarly(
          earlySave,
          await this.livePartsOn(this.adapter, {
            companion: companionPhysicallyExists ? companion : null,
            readiness: companionReadiness,
            entryId: existingDoc.id,
            mainStatus: (existingDoc as { status?: unknown }).status,
          })
        );
      }

      // 3. Build shared context for hooks (seed with caller-provided context)
      const sharedContext: Record<string, unknown> = { ...options.context };
      // Resolved once for the whole operation, so every hook phase is told the
      // same thing about the caller.
      const requestFacts = resolveRequestFacts(options.request);
      const hookCollection = getSingleHookCollection(slug);

      // What every before-phase of this update is told: the same phases, run
      // by the same functions, as a publish of every language runs.
      // The Single as its hooks are handed it: in the language this write is
      // for, its translated values included, rather than its own row alone.
      const hookOriginal = {
        ...existingDeserialized,
        ...(await this.translationIn(existingDoc.id, companion, writeLocale))
          .values,
        // The links its many-to-many fields hold, which neither its row nor
        // its translations have a column for (a translated one reads null
        // there), so a hook comparing old with new sees them as stored.
        ...(await this.queryService.readManyToManyLinks({
          executor: this.adapter.getDrizzle<RelationshipDbExecutor>(),
          sourceTable: singleMeta.tableName,
          entryId: String(existingDoc.id),
          fields: singleMeta.fields,
        })),
      };
      const beforeCall: SingleBeforeHookCall = {
        slug,
        id: existingDoc.id,
        originalData: hookOriginal,
        user: options.user,
        context: sharedContext,
        req: requestFacts,
      };

      // 4. Execute beforeOperation hook
      let currentData: Record<string, unknown> = await runSingleBeforeOperation(
        this.hookRegistry,
        beforeCall,
        { ...data }
      );

      // 5. Execute beforeChange hooks (beforeUpdate equivalent for Singles)
      currentData = await runSingleBeforeHooks(
        this.hookRegistry,
        "beforeUpdate",
        beforeCall,
        currentData
      );

      const fieldConfigs = singleMeta.fields;
      // A decimal sent as its text is the number it names before any rule judges the save, so the
      // same number written either way is no change to a field its writer may not change.
      holdDecimalTextAsNumbers(currentData, fieldConfigs);

      // The component schemas the hold decision needs, resolved OFF the
      // transaction: this reads the component registry, and a registry read
      // inside the transaction would take a second pooled connection that the
      // open transaction is holding. Inside a caller's transaction they are
      // read on it (`readBeforeTransaction`), for the same reason.
      const singleComponentSchemas =
        (singleMeta as { status?: boolean }).status === true &&
        singleMeta.versions?.drafts?.enabled === true
          ? await this.readBeforeTransaction(tx =>
              resolveComponentSchemas(fieldConfigs, tx?.getDrizzle())
            )
          : null;
      // Whether this Single holds a working draft for an edit, by the same
      // predicate as its hold below and the admin's `draftsEnabled`: where it
      // does, a save naming published over its published row needs publish
      // (`transitionGrantNeeded`).
      const singleHoldsWorkingDrafts = isDraftSplitEligible({
        collectionHasStatus:
          (singleMeta as { status?: boolean }).status === true,
        draftsVersioningEnabled: singleMeta.versions?.drafts?.enabled === true,
        documentLocalized: singleMeta.localized === true,
        entityKind: "single",
        fields: fieldConfigs,
        componentSchemas: singleComponentSchemas,
      });

      // 6.1. Field-level access + beforeValidate hooks (functions resolved
      // via the field-level registry; serialized field defs drop them).
      // Runs BEFORE component extraction so component fields cannot bypass
      // write access, hooks, or validation.
      // With the field groups this Single stores inline, by their own rules,
      // and every denied value inside a container kept as the row holds it: a
      // group is written whole, so a denied child of one would otherwise clear.
      const documentId = existingDoc.id;
      // One resolver for the Single's own rules and its field groups', with
      // the key's scope: a scoped key is judged by its own grants on both,
      // never by its owner's.
      const writeGrants = callerAccessGrants(
        options.user,
        options.authenticatedScope,
        undefined,
        this.fieldRuleVisitor
      );
      const singleWriteAccess = {
        // The visitor's loader too, so this access judges one Public role
        // whether or not a save is handed `writeGrants` with it.
        ...fieldGroupWriteAccessOf(options, this.fieldRuleVisitor),
        grants: writeGrants,
      };
      // The Single as stored in the language this save writes, for both passes
      // below: its row alone holds a container's structure without its text,
      // so a text its writer may not change was put back as nothing. A copy,
      // since the write goes on with what is put back from it.
      const storedInLanguage = judgesStoredValues(
        { kind: "single", slug },
        fieldConfigs,
        singleWriteAccess.overrideAccess
      )
        ? detachData(
            (await this.storedContainersForWrite({
              stored: existingDeserialized,
              fields: fieldConfigs,
              // The text a component held inside a container keeps per
              // language, too.
              companion: await withComponentShapesOf(companion),
              writeLocale,
              documentId: String(documentId),
              mainTableName: singleMeta.tableName,
            })) ?? existingDeserialized
          )
        : existingDeserialized;
      // Without its passwords, as an entry's: one put back here by a rule would
      // be taken for a new password below, which keeps the stored one itself.
      if (storedInLanguage !== existingDeserialized) {
        stripPasswordFieldValues(
          storedInLanguage,
          fieldConfigs,
          await passwordReachOf(fieldConfigs, this.fieldGroupDataService)
        );
      }
      // The Single's row alone carries no field-group instance, so what an
      // update removes is read here or judged against nothing: in the write's
      // own language, and in each other one, since a removal removes all.
      // Read on `executor` when one is given: inside the write's transaction,
      // a pooled read would wait on the connection it holds.
      const storedFieldGroupsIn = (locale?: string, executor?: unknown) =>
        withStoredFieldGroups({
          stored: storedInLanguage,
          parentTable: singleMeta.tableName,
          fields: fieldConfigs,
          source: this.fieldGroupDataService,
          access: singleWriteAccess,
          executor,
          locale,
        });
      const storedLocales = this.localization?.locales.map(l => l.code) ?? [];
      const storedForAccess = await storedFieldGroupsIn(options.locale);
      const unread = await unreadBy({
        entity: { kind: "single", slug },
        id: documentId,
        // Read before the Single's transaction, on a caller's where one is open
        // (`readBeforeTransaction`).
        stored: () =>
          this.readBeforeTransaction(tx =>
            this.asItsEditorsSeeIt({
              slug,
              singleMeta,
              stored: storedInLanguage,
              locale: options.locale,
              tx,
            })
          ),
        fields: fieldConfigs,
        source: this.fieldGroupDataService,
        access: singleWriteAccess,
      });
      // For a conditional write made whole, what this pass takes out or keeps
      // is recorded, and refuses it once every hook has run.
      // `putBack`: the instances this pass put back in place of a removal it refused, which a held
      // change holds as it held them (`keepDeniedFieldGroupsInDraft`).
      // What the Single's rules read the save over: the held change over the
      // live document, where one is kept, which a held save adds to and a
      // publish puts live. Read only where a rule can read it, before the
      // Single's transaction, on a caller's where one is open
      // (`readBeforeTransaction`).
      // A save taking its language down writes the language's own held part over the live
      // Single and leaves the shared part held, so its rules read that.
      const ruleEntry = hasFieldAccessRule("single", slug, "update")
        ? {
            ...storedForAccess,
            ...(await (async () => {
              const takesDown = await takesItsLanguageDown(
                currentData.status,
                () =>
                  this.ownLanguageStatusBeforeTransaction({
                    singleMeta,
                    documentId: String(documentId),
                    locale: options.locale ?? this.localization?.defaultLocale,
                    mainStatus: (existingDoc as { status?: unknown }).status,
                  })
              );
              return this.readBeforeTransaction(tx =>
                this.asItsEditorsSeeIt({
                  slug,
                  singleMeta,
                  stored: storedInLanguage,
                  locale: options.locale,
                  tx,
                  takesItsLanguageDown: takesDown,
                })
              );
            })()),
          }
        : undefined;
      const { storedPaths, storedValues, putBack } =
        await storedFieldRead.fieldAccessPass(
          options.context,
          { kind: "single", slug },
          currentData,
          () =>
            keepDeniedAtStoredOnUpdate({
              data: currentData,
              stored: storedForAccess,
              ...(ruleEntry === undefined ? {} : { entry: ruleEntry }),
              storedIn: {
                locales: storedLocales,
                read: locale => storedFieldGroupsIn(locale),
              },
              fields: fieldConfigs,
              source: this.fieldGroupDataService,
              access: singleWriteAccess,
              unread,
              // A version restore writes what the version holds: never refused for rows without ids.
              idlessCopies: restorePolicyOf(options.sourceVersionNo),
              ownRules: (document, entry) =>
                applyFieldWriteAccess({
                  kind: "single",
                  slug,
                  data: document,
                  operation: "update",
                  user: options.user,
                  authenticatedScope: options.authenticatedScope,
                  overrideAccess: options.overrideAccess,
                  id: documentId,
                  grants: writeGrants,
                  entry,
                }),
            })
        );
      await runFieldHooks({
        kind: "single",
        slug,
        phase: "beforeValidate",
        data: currentData,
        operation: "update",
        user: options.user,
      });

      // The locale this write's content belongs to. `writeLocale` covers the
      // Single's own translations; when it has none, embedded components may
      // still be localized. Those were written at the requested locale, or at
      // the configured default when none was named — the component write and
      // read both resolve `undefined` that way, so the default is recorded
      // explicitly rather than left null and unplaceable.
      const snapshotLocale =
        writeLocale ??
        (this.localization
          ? resolveRequestedLocale(this.localization, options.locale)
          : undefined);
      const localizedFieldNames = new Set(
        (companion?.localizedFields ?? []).map(f => f.name)
      );
      // A non-default-locale write may leave required localized fields blank (they fall back
      // until translated); only the default-locale write enforces required. Mirrors collections.
      const enforceLocalizedRequired =
        !companion ||
        writeLocale === undefined ||
        !this.localization ||
        writeLocale === this.localization.defaultLocale;

      // 6.2. Enforce the schema's declared rules on the server — the same
      // gate the collection write paths run. Singles updates are PATCH
      // semantics: absent keys stay untouched, provided keys must hold.
      // Kept, so an overwrite whose Single moved before its write can be
      // judged again (see the transaction below). The values judged are a
      // copy: the write changes its own data in place before then (a
      // password hashed, components extracted), and a judgement again is of
      // the values as sent, as the first was.
      const saveJudgement: SaveJudgement = {
        slug,
        data: detachData(currentData),
        fieldConfigs,
        localizedFieldNames,
        enforceLocalizedRequired,
        entryId: String(documentId),
        storedProvenancePaths: storedPaths,
        // The language the save is in, also where only embedded field-group
        // content is kept per language; the default comes back out as none.
        writeLocale: snapshotLocale,
        user: options.user,
        reader: {
          user: options.user,
          overrideAccess: options.overrideAccess,
          authenticatedScope: options.authenticatedScope,
          grants: writeGrants,
        },
      };
      // An overwrite carries no version of its own to be refused by, so the
      // version it is judged against is read here, before the judgement, and
      // compared under the row lock: one that moved means another save landed
      // after these values were judged, and they are judged again rather
      // than written over a Single they were never judged against.
      // Its own row, and the language it writes even where it carries no
      // `_rev` to name one: a save of that language's translated values
      // moves only that language's version, not the row's.
      const overwriteLanguages =
        judgedLanguages ??
        (companion && companionPhysicallyExists && writeLocale !== undefined
          ? { table: companion.companionTableName, locales: [writeLocale] }
          : undefined);
      const judgedRow = {
        table: singleMeta.tableName,
        id: String(documentId),
        ...(overwriteLanguages ? { languages: overwriteLanguages } : {}),
      };
      let judgedVersion =
        versionCheck.kind === "overwrite"
          ? await this.versionJudgedAgainst(judgedRow)
          : undefined;
      await this.assertSaveValid(saveJudgement);

      // 6.3. A publish promotes the held pending change, and that content has
      // been judged only once, when it was SAVED. The gate that judges it
      // again runs inside the write transaction, on the draft that transaction
      // has locked. The one thing it cannot do there is resolve the caller's
      // grants, which queries the pooled connection the transaction is
      // holding, so they are resolved here and handed in already answered.
      // AWAITED, not merely constructed: `callerAccessGrants` is lazy, and a
      // resolver first asked from inside the transaction does its lookups
      // there, which is the hang this avoids.
      //
      // Only where a pending change can exist to promote. Whether THIS write
      // publishes one is not knowable yet, since a `beforeChange` hook can set
      // the status and the draft is read under the row lock, but a Single with
      // no published state or no drafts can never reach the gate at all. Left
      // unconditional, every authenticated update paid for the roles and
      // permissions queries to answer a question it would never ask. A trusted
      // write skips them for the same reason: `applyFieldWriteAccess` returns
      // on `overrideAccess` before it looks at grants.
      const mayReachPromoteGate =
        (singleMeta as { status?: boolean }).status === true &&
        singleMeta.versions?.drafts?.enabled === true &&
        options.overrideAccess !== true;
      const promoteGrants = mayReachPromoteGate
        ? await resolvedCallerGrants(
            options.user,
            options.authenticatedScope,
            this.fieldRuleVisitor
          )
        : undefined;
      // Whether the caller may read the Single, which decides what a refusal
      // of the promotion may name; asked here for the same reason. Wherever
      // the Single has a status, since a publish with nothing pending is
      // judged as a promotion too, drafts or none.
      const promoteReads =
        (singleMeta as { status?: boolean }).status === true &&
        options.overrideAccess !== true
          ? await this.readsSingle(slug, options)
          : undefined;

      // 6.25. Single-level beforeChange hooks, on data the validation gate has
      // just passed. The declaration used to register onto `beforeUpdate`,
      // which runs above at step 5 -- before validation -- so the hook that
      // documents itself as the last chance to shape a stored value saw data
      // the rules had not been applied to yet.
      currentData = await runSingleBeforeHooks(
        this.hookRegistry,
        "beforeChange",
        beforeCall,
        currentData
      );

      // 6.3. Field-level beforeChange hooks (after validation, before
      // hashing/serialization).
      await runFieldHooks({
        kind: "single",
        slug,
        phase: "beforeChange",
        data: currentData,
        operation: "update",
        user: options.user,
      });
      // What a hook wrote in a field group under a column's name is put under the field's, since
      // the save finds a value by that name alone.
      currentData = await withDeclaredNamesInside({
        data: currentData,
        fields: singleMeta.fields,
        source: this.fieldGroupDataService,
        from: "hooks",
      });
      // Every hook has run: a conditional write made whole is judged here, on
      // what is about to be persisted, before it is normalized and written.
      await storedFieldRead.refuseUnlessWhole(
        options.context,
        { kind: "single", slug },
        currentData
      );

      // The whole-number floor judges what the hooks changed: a fraction a
      // hook produced would reach the integer column and let the database
      // decide. The hooks run after the validation gate, so what they leave
      // behind is a write the gate never saw. Paths the restore kept from
      // the row for a denied rule are the row's own, not judged.
      const hookIssues = hookChangedWholeNumberIssues(
        currentData,
        fieldConfigs,
        "",
        // The component schemas the gate resolved before the hooks ran: the
        // walk judges what a hook left in a component a container stores
        // against those fields, as the gate judged the value before them.
        // On the pool, as the gate reads.
        await containedComponentResolver(
          fieldConfigs,
          async componentSlug =>
            (await this.fieldGroupDataService?.getComponentFields(
              componentSlug
            )) ?? null
        ),
        storedPaths,
        storedValues
      );
      if (hookIssues.length > 0) {
        throw NextlyError.validation({ errors: hookIssues });
      }

      // 6.35. Authorize a change to the single's published state, judged on the
      // post-hook data. Publishing needs `publish-<slug>` and unpublishing
      // `unpublish-<slug>`, on top of update for a write that also edits —
      // editing and publishing are separate capabilities, mirroring the
      // collection write path. A write
      // targeting a non-default locale publishes through that locale's companion
      // `_status` (only when a string status was provided) and does not move the
      // main row; a default-locale or non-localized write moves the main-row
      // status. The gate no-ops when the single has no draft/published lifecycle,
      // and a trusted write bypasses it.
      //
      // TOCTOU-safe: the permission for the ONE op this write could require is
      // pre-resolved here, OFF the write
      // transaction's connection, but the transition is CLASSIFIED against the
      // status read UNDER THE ROW LOCK inside the transaction (below). Only
      // "published" can publish; any other explicit value can only unpublish a
      // currently-published row — so the candidate op is fully determined by the
      // status this write persists, and a concurrent writer that changes the
      // published state between now and the lock cannot slip a real transition
      // past the gate (a stale-status window the pre-transaction classification
      // left open before).
      const singleHasStatus =
        (singleMeta as { status?: boolean }).status === true;
      // An explicit `status: undefined` (own key) names no status change; strip
      // it so the transition gate and the write agree — a kept undefined status
      // would be sanitized to SQL NULL and silently unpublish a published Single
      // without the gate.
      stripUndefinedStatus(currentData);
      // Under a workflow, a status it cannot place is refused after every hook, trusted code
      // included; with none, `statusWordRefusal` answers.
      const unknownStatus =
        unknownStatusRefusal(
          currentData,
          workflowAttachedTo("single", slug) !== undefined
        ) ??
        (singleHasStatus
          ? await this.refusedStatusWord({
              singleMeta,
              data: currentData,
              document: existingDoc,
              locale: writeLocale,
            })
          : null);
      if (unknownStatus) throw unknownStatus;

      // A status-only write was judged by its publish or unpublish gate in
      // place of update. A hook that made it an edit, naming a field or
      // dropping the status, asks update now, before anything is written, as
      // the same edit sent by the caller would have been.
      if (gate !== "update" && !isStatusOnlyWrite(currentData, "single")) {
        const editDenied = await checkSingleAccess({
          slug,
          operation: "update",
          user: options.user,
          overrideAccess: options.overrideAccess,
          // The route admitted a status change, not this edit.
          routeAuthorized: false,
          rbacAccessControlService: this.rbacAccessControlService,
          visitor: this.fieldRuleVisitor,
          authenticatedScope: options.authenticatedScope,
          logger: this.logger,
        });
        if (editDenied) return editDenied;
      }
      const finalStatus = (currentData as { status?: unknown }).status;

      // A wildcard that no longer carries a status after hooks has nothing to
      // move — same rule, same reasoning, as the collection path. A hook that
      // clears `status` would otherwise turn a document-wide lifecycle change
      // into a write that succeeds having moved nothing, which the release then
      // records as applied because the one language it re-reads was already
      // where it wanted to be.
      if (sweepAllLocales && !isLifecycleStatus(finalStatus)) {
        return {
          success: false,
          statusCode: 409,
          message:
            `locale '${EVERY_LOCALE}' was asked to move this Single's ` +
            `publication status, but after hooks the write carries no status ` +
            `to move. A hook that clears 'status' turns a document-wide ` +
            `lifecycle change into a write that silently does nothing.`,
        };
      }
      const isNonDefaultLocaleWrite =
        companion?.hasStatus === true &&
        writeLocale !== undefined &&
        writeLocale !== this.localization?.defaultLocale;
      // The MAIN row status this write moves (a non-default-locale write leaves it
      // untouched — the split strips it from the main payload).
      const mainNextStatus = isNonDefaultLocaleWrite ? undefined : finalStatus;
      // The write locale's companion `_status` — any localized write providing a
      // string status stamps it, INCLUDING the default locale (whose status also
      // lands on the companion row). The split only persists a string value.
      const writesCompanionStatus =
        companion?.hasStatus === true && typeof finalStatus === "string";
      const companionNextStatus = writesCompanionStatus
        ? finalStatus
        : undefined;
      // The one status this write persists, keyed to pick the single permission it
      // could require. For a non-default-locale write it is the companion
      // `_status`; otherwise the main-row status (both derive from `finalStatus`,
      // so they can only agree on the op — never conflict).
      const transitionNextStatus = isNonDefaultLocaleWrite
        ? companionNextStatus
        : mainNextStatus;
      // The guard carries the pre-resolved PERMISSION denial, judged off this
      // transaction's connection so the under-lock step needs no DB read.
      let transitionGuard: {
        op: "publish" | "unpublish";
        permissionDenied: SingleResult | null;
      } | null = null;
      // Whether the Single keeps any of its content per language, the answer its rules' language
      // reads: read once here, before the transaction, for every shared check of this save, from
      // the field groups' schemas this save already resolved where they hold them.
      const keepsPerLanguage = await this.keepsContentPerLanguageOf(
        singleMeta,
        undefined,
        singleComponentSchemas
      );
      // Whether another language could show what this save changes, read once here too, so every
      // attempt of its transaction is judged by one list.
      const oneLanguage = hasOneLanguage(this.localization);
      // One status for every language on content that differs by language: a status this write
      // moves is every language's, so its rule is asked once in each language, told that one and
      // all of them, and any refusal refuses the write, whether or not the save's own gate
      // already asked it in the language the save names.
      const configuredLanguages =
        this.localization?.locales.map(language => language.code) ?? [];
      const movesEveryLanguage =
        keepsPerLanguage &&
        !keepsStatusPerLanguageIn(singleMeta) &&
        configuredLanguages.length > 0;
      // A write to every language that publishes is judged under the lock,
      // once for each language it puts live (below), not once here.
      if (
        singleHasStatus &&
        !options.overrideAccess &&
        transitionNextStatus !== undefined &&
        !(sweepAllLocales && transitionNextStatus === "published")
      ) {
        const transitionOp =
          transitionNextStatus === "published" ? "publish" : "unpublish";
        // A status-only write already asked this gate before its hooks ran;
        // where they left the action as it was, that answer stands, so a rule
        // is not asked twice about one write, its hooks run between.
        const askTransition = () =>
          checkSingleAccess({
            slug,
            operation: transitionOp,
            user: options.user,
            overrideAccess: options.overrideAccess,
            trusted: options.trusted,
            routeAuthorized: false,
            rbacAccessControlService: this.rbacAccessControlService,
            visitor: this.fieldRuleVisitor,
            authenticatedScope: options.authenticatedScope,
            logger: this.logger,
          });
        const permissionDenied = movesEveryLanguage
          ? ((await askEachLanguage(configuredLanguages, askTransition))
              ?.refusal ?? null)
          : transitionOp === gate
            ? null
            : await checkSingleAccess({
                slug,
                operation: transitionOp,
                user: options.user,
                overrideAccess: options.overrideAccess,
                // Narrows that bypass per RELATED collection. Absent means unchanged;
                // dropping it here would silently restore the full bypass.
                trusted: options.trusted,
                // NOT route-authorized: the route authorizes a Single write as
                // `update`, never as `publish`/`unpublish`, so the RBAC check for the
                // transition permission must actually run.
                routeAuthorized: false,
                rbacAccessControlService: this.rbacAccessControlService,
                visitor: this.fieldRuleVisitor,
                // A scoped API key is judged on its own publish/unpublish grant, not
                // the key owner's — the route only checked `update` against the scope.
                authenticatedScope: options.authenticatedScope,
                logger: this.logger,
              });
        // Only guard under the lock when there is something to enforce there.
        if (permissionDenied) {
          transitionGuard = {
            op: transitionOp,
            permissionDenied,
          };
        }
      }

      // As a collection entry's save: a publish of one language that carries a shared change is
      // also asked as a publish of the shared part, told every language; the default language's
      // only while another language is live. Asked here, off the transaction's connection; used
      // under the lock only where the publish turns out to carry one. So is any publish of a
      // Single that keeps content per language but one status for every language
      // (`keepsStatusPerLanguageIn` false): one that leaves it live moves no status, yet a shared value
      // it changes is every language's (judged under the lock, while the Single is live).
      const sharedPublishRefusal =
        singleHasStatus &&
        !options.overrideAccess &&
        transitionNextStatus === "published" &&
        !sweepAllLocales &&
        this.localization !== undefined &&
        ((singleMeta as { localized?: boolean }).localized === true ||
          (keepsPerLanguage && !keepsStatusPerLanguageIn(singleMeta)))
          ? await withRuleLanguage(
              writeLanguagesFor(this.localization, EVERY_LOCALE),
              () =>
                checkSingleAccess({
                  slug,
                  operation: "publish",
                  user: options.user,
                  overrideAccess: options.overrideAccess,
                  trusted: options.trusted,
                  routeAuthorized: false,
                  rbacAccessControlService: this.rbacAccessControlService,
                  visitor: this.fieldRuleVisitor,
                  authenticatedScope: options.authenticatedScope,
                  logger: this.logger,
                })
            )
          : null;
      // A Single with no Draft/Published lifecycle puts every save live at once, in every language
      // that shows it: a save changing a shared value of content kept per language is asked the
      // person's update told every language. Asked here, off the transaction's connection; used
      // under the lock only where the save changes a shared value.
      const sharedSaveRefusal =
        !singleHasStatus &&
        !options.overrideAccess &&
        this.localization !== undefined &&
        keepsPerLanguage
          ? await withRuleLanguage(
              writeLanguagesFor(this.localization, EVERY_LOCALE),
              () =>
                checkSingleAccess({
                  slug,
                  operation: "update",
                  user: options.user,
                  overrideAccess: options.overrideAccess,
                  trusted: options.trusted,
                  routeAuthorized: false,
                  rbacAccessControlService: this.rbacAccessControlService,
                  visitor: this.fieldRuleVisitor,
                  authenticatedScope: options.authenticatedScope,
                  logger: this.logger,
                })
            )
          : null;

      // The auto-created default is persisted INSIDE the update transaction
      // below (not here), so the insert commits atomically with the update,
      // component saves, companion upsert, and version capture — a failure in any
      // of them rolls the default back instead of orphaning it, and a refused
      // publish (enforced under the lock below) rolls its insert back too.

      // 6.4. Extract component field data (stored in separate comp_{slug}
      // tables) AFTER the access/hooks/validation pipeline above has seen
      // the component fields.
      const componentFieldData: Record<string, unknown> = {};
      // The field groups stored at the top level, those inside a group with no name among them:
      // such a group stores its fields where it sits, and the field-group save writes their
      // instances from this level too (`storedFieldGroupFields`). Left in the row's values, one
      // named a column the row does not have.
      (
        addressableFields(fieldConfigs) as unknown as typeof fieldConfigs
      ).forEach(field => {
        if (isFieldGroupField(field) && currentData[field.name] !== undefined) {
          componentFieldData[field.name] = currentData[field.name];
          delete currentData[field.name];
        }
      });

      // 6.5. Password fields store bcrypt hashes, never the submitted
      // value — same guarantee as the collection write paths.
      // At every depth, through the field groups held inline in a container:
      // their passwords are stored in that container's value.
      // A password the update leaves out of a container keeps its stored hash.
      // The same stored value is what its repeater rows keep their ids
      // against, below.
      const passwordReach = await passwordReachOf(
        fieldConfigs,
        this.fieldGroupDataService
      );
      const storedContainers = await this.storedContainersForWrite({
        stored: existingDeserialized,
        fields: fieldConfigs,
        reach: passwordReach,
        companion,
        writeLocale,
        documentId: String(documentId),
        mainTableName: singleMeta.tableName,
      });
      await hashPasswordFieldValues(
        currentData,
        fieldConfigs,
        passwordReach,
        carryStoredPasswords(
          currentData,
          storedContainers,
          fieldConfigs,
          passwordReach
        )
      );

      // 6.5. Normalize upload field values (strip expanded media objects to IDs)
      normalizeUploadFields(currentData, fieldConfigs);

      // 6.5. Relationships come back populated from a read at depth, so reduce
      // them to the references they stand for rather than storing a snapshot
      // of the related row.
      normalizeRelationshipFields(currentData, fieldConfigs);

      // 6.55. A many-to-many field's links are kept in its junction table, not
      // on the Single's row, so they are taken off the row's values here and
      // written on the save's transaction below. Read as a collection's update
      // reads them: a list of ids, or one id; a field the save leaves out keeps
      // its links, and an empty list or `null` clears them.
      const manyToManyLinks: Record<string, string[]> = {};
      for (const field of fieldConfigs) {
        const name = "name" in field ? field.name : undefined;
        if (typeof name !== "string" || !usesJunctionTable(field)) continue;
        const value = currentData[name];
        if (value === undefined) continue;
        delete currentData[name];
        manyToManyLinks[name] = (
          Array.isArray(value) ? value : value === null ? [] : [value]
        ).map(String);
      }

      // 6.6. Every repeater row gets its saved id: after the field rules and
      // the password pass have decided the value, and after references are
      // reduced to ids so an unchanged row compares equal to the stored one.
      // A first write pairs against the default document built in memory.
      // The field groups placed on the Single were taken off above, and their
      // own write gives their rows ids.
      // A row id no text keeps the save introduces is judged in the transaction, once the held
      // change it is kept beside or publishes is known (`settleDeferredRowIds`).
      const deferredRowIds: DeferredRowId[] = [];
      assignRepeaterRowIds(
        currentData,
        storedContainers,
        fieldConfigs,
        passwordReach,
        {
          // A restore writes what a version holds: never refused for a row id it carries.
          malformedIds: restorePolicyOf(options.sourceVersionNo),
          deferred: deferredRowIds,
        }
      );

      // 6.6. Coerce date-field strings into `Date` objects so Drizzle can
      // bind them to `timestamp` columns. Without this step the adapter
      // throws `value.toISOString is not a function` because JSON request
      // bodies always deliver dates as ISO strings.
      coerceDateFieldsToDate(currentData, fieldConfigs);

      // 7. Serialize JSON fields for storage
      const serializedData = serializeJsonFields(currentData, fieldConfigs);

      // 8. Update document in database.
      //
      // System columns are dropped AFTER snake-casing, so a caller cannot reach one by choosing
      // its other spelling: `firstPublishedAt` and `first_published_at` both arrive here as the
      // physical column name and both are refused. This previously removed `id` and `createdAt`
      // only, which left `updatedAt` and the first-publication marker writable from the request —
      // and the marker is meant to be set once, so a caller able to supply it could date a
      // publication that never happened or overwrite a real one. Columns a schema hook
      // contributed to this Single's table are dropped by the same call: their contributor
      // writes them, and the read path never returns them.
      const snakeCaseData = stripImmutableSystemFields(
        keysToSnakeCase(serializedData) as Record<string, unknown>,
        "single",
        singleMeta.tableName,
        fieldConfigs
      );
      // Commit the scalar update, the component subtree writes, the companion
      // upsert, AND the version snapshot atomically so any failure rolls back the
      // others (no partial single/localized/version state). The rows are RETURNED
      // from the callback (not assigned to an outer variable), so the value read
      // below is only ever the committed result. A localized single writes
      // `mainPayload` (translatable columns moved to the companion).

      // A write to every language that publishes is asked about each language
      // it puts live ({@link askPublishInEachLanguage}): before any hook ran
      // where it was sent as one, else here, where a hook made it one. Asked
      // before the transaction and off its connection, and before the
      // readiness checks below, so a caller who may not publish is refused
      // before it learns the state of the site's tables. The lock re-reads
      // what goes live (below), and asks nothing.
      let askedLanguages: string[] | undefined;
      if (
        sweepAllLocales &&
        !options.overrideAccess &&
        (currentData as { status?: unknown }).status === "published"
      ) {
        if (askedBeforeHooks === undefined) {
          const answer = await this.askPublishInEachLanguage({
            slug,
            singleMeta,
            document: existingDoc,
            reachesLocalizedGroup,
            options,
          });
          if ("refusal" in answer) return answer.refusal;
          askedBeforeHooks = answer.asked;
        }
        askedLanguages = askedBeforeHooks;
      }
      // A localized single whose companion table does not exist yet has nowhere to put
      // a NON-default locale's values: the split below moves them out of the main
      // payload and the companion upsert is then skipped, so the translation is
      // silently dropped while the write reports success. The window is real —
      // `db:sync` flips the registry's `localized` flag in its own process before the
      // running server creates the companion — so refuse rather than discard.
      //
      // The DEFAULT locale keeps the pre-companion fallback, but only where it can
      // actually work: an entity localized from creation keeps its translatable
      // columns solely on the companion, and its registered runtime table omits them,
      // so those keys would be dropped by the ORM while `updated_at` still moved.
      //
      // Both checks run HERE, before `adapter.transaction` opens. Introspecting from
      // inside it would borrow a second connection while the transaction holds one,
      // which on a small pool means waiting for a connection that cannot be released
      // until this transaction finishes. Resolving it first also keeps the refusal
      // exactly as raised: errors leaving a transaction callback pass through the
      // adapter's error classification, which rewraps anything that is not already a
      // `DatabaseError`.
      if (companion && !companionPhysicallyExists && this.localization) {
        // Captured so the closure below keeps the narrowed type.
        const defaultLocale = this.localization.defaultLocale;
        const refuse = (): never => {
          throw NextlyError.conflict({
            reason: "state",
            message: companionNotReadyMessage("single"),
            logContext: {
              cause: "localized-write-without-companion",
              single: singleMeta.slug,
              locale: writeLocale,
              defaultLocale,
              companionTable: companion.companionTableName,
            },
          });
        };
        if (writeLocale !== undefined && writeLocale !== defaultLocale) {
          refuse();
        }
        // `broken` is the state where the fallback has nowhere to land. Resolved above, on the
        // pooled connection and before the transaction, for the reasons this block already gives.
        // `undefined` means no write locale was named, which never reaches the fallback.
        if (companionReadiness === "broken") refuse();
      }

      // Same pre-transaction, pooled probe for the auto-create default seed: it
      // is keyed on the DEFAULT locale (not the write locale), so it needs its
      // own existence check rather than reusing `companionPhysicallyExists`.
      const seedCompanionExists = autoCreated
        ? await this.queryService.localizedDefaultsCompanionExists(
            singleMeta,
            pendingLocalizedDefaults
          )
        : false;
      let updatedRows: SingleDocument[];
      // The translated values in the language written as this save left
      // them, read at the end of its transaction, on it, by the attempt that
      // commits: what the after-hooks are handed over the saved Single. Read
      // after the commit instead, a failed read would fail a save already
      // durable, and a later save committed in between would be handed to
      // this one's hooks as its own.
      let writtenTranslation: Record<string, unknown> = {};
      // What the language holds beside what this save wrote, for its answer.
      let answeredTranslation = NO_TRANSLATION;
      // What it answers of its field groups, read likewise. Empty for a held
      // save, whose answer holds them itself.
      let answeredGroups: AnsweredFieldGroups = {};
      // The pending change a held save stored, as a read of it answers, by the
      // attempt that commits; none for a save written to the live row.
      const held: { answer?: SingleDocument } = {};
      // Verify every localized field group in this payload can actually be written
      // BEFORE the transaction opens. Inside it the probes would borrow a second
      // connection while the transaction holds one, which on a small pool means
      // waiting for a connection that cannot be released until it finishes. It also
      // keeps the refusal exactly as raised: errors leaving a transaction callback
      // pass through the adapter's error classification, which rewraps anything that
      // is not already a `DatabaseError`. The document the save writes is named
      // besides, so the removals the payload would make are discovered here too,
      // on the pool, with the companions of everything they take resolved beside
      // the payload's own — the write inside the transaction can only read their
      // verdicts, never settle them. A first write holds no stored document, so
      // the discovery reads nothing there. A companion found not there yet is
      // answered, since that verdict is never remembered: the write is handed it.
      // A publish puts the pending change live with what it sends, so what that
      // change takes is discovered beside the payload's own: the payload laid
      // over it as the promotion lays it (`mergeComponentPatches`), a nested
      // clear the change holds kept beside a sibling the payload sends.
      const pendingFieldGroups =
        singleHoldsWorkingDrafts && finalStatus === "published"
          ? await this.pendingFieldGroupValues({
              singleMeta,
              documentId: String(documentId),
              locale: options.locale,
              schemas: singleComponentSchemas,
            })
          : {};
      const preMigrationCompanions =
        await this.fieldGroupDataService?.assertLocalizedFieldGroupsWritable({
          fields: fieldConfigs,
          data: mergeComponentPatches(
            pendingFieldGroups,
            componentFieldData,
            fieldConfigs,
            singleComponentSchemas ?? null
          ),
          locale: options.locale,
          parentId: String(documentId),
          parentTable: singleMeta.tableName,
        });

      // The in-transaction handlers, asked once for this save: the same set
      // decides whether the documents are assembled and which handlers run,
      // on every attempt.
      const inTransactionHandlers = inTransactionHandlersFor(
        this.hookRegistry,
        hookCollection
      );
      const shownByRelease =
        options.staysDraft === true &&
        (await shownByDueRelease(this.adapter, {
          scopeKind: "single",
          scopeSlug: slug,
          entryId: existingDoc.id,
        }));
      // Set by an attempt whose overwrite found its Single moved since the
      // values were judged (see the check after the row lock).
      let judgedVersionMoved = false;
      // The save's transaction, run again for an overwrite whose Single moved
      // after its values were judged: judged again, on the pool, against the
      // Single as it is now, then written in a new attempt; at most
      // OVERWRITE_JUDGEMENT_ATTEMPTS times, then refused with nothing saved.
      // Only the judgement and the transaction run again: the hooks before
      // them ran once and are not repeated, and nothing after the commit runs
      // until one attempt commits.
      const transact = async <T>(
        work: (tx: TransactionContext) => Promise<T>,
        retries: TransactionOptions
      ): Promise<T> => {
        for (let attempt = 1; ; attempt += 1) {
          judgedVersionMoved = false;
          try {
            return await this.adapter.transaction(work, retries);
          } catch (error) {
            if (!judgedVersionMoved) throw error;
            if (attempt >= OVERWRITE_JUDGEMENT_ATTEMPTS) {
              throw NextlyError.conflict({
                message: OVERWRITE_KEPT_CHANGING,
                logContext: {
                  slug,
                  reason: "overwrite-kept-changing",
                  attempt,
                },
              });
            }
          }
          // By the Single's row as the attempt found it: a first save judged
          // a document it had built but not yet stored, and another request's
          // insert, which it adopted, holds the Single under that row's id.
          const row = existingDoc?.id ?? judgedRow.id;
          judgedVersion = await this.versionJudgedAgainst({
            ...judgedRow,
            id: String(row),
          });
          saveJudgement.entryId = String(row);
          await this.assertSaveValid(saveJudgement);
        }
      };
      try {
        // Retry the whole update+capture transaction on a version_no allocation
        // race; the re-run re-reads the max. The single UPDATE is deterministic.
        //
        // The callback is the Single save's whole transaction: the lock, the
        // held-edit split, the content, companion and component writes, the
        // version, history, activity and outbox records, and the in-transaction
        // phase. Its branching is that pipeline's own; it comes down by moving
        // phases into units of their own, as `assemblesSaveDocuments` is.
        // fallow-ignore-next-line complexity
        updatedRows = await transact(async tx => {
          delete held.answer;
          // The field groups as its history read them, where this attempt keeps one.
          let groupsForHistory: AnsweredFieldGroups | undefined;
          // The Single's translated fields, a container placing a component read with its
          // component's fields on this transaction (`withComponentShapes`): what its write is
          // split by and its value put back together by below.
          const shapedRefs = companion
            ? await withComponentShapes(
                companion.localizedFields,
                tx.getDrizzle()
              )
            : [];
          // This attempt's component values. A publish merges the held
          // draft's into them, and a retry after a lost race must start again
          // from the caller's own values: the draft may have moved on since.
          const attemptComponentFields: Record<string, unknown> = {
            ...componentFieldData,
          };
          // The row ids a held change this attempt publishes carries, its instances' included,
          // which their write keeps as the system's own: none where nothing is published.
          let heldRowIds: (() => ReadonlySet<string>) | undefined;
          // Whether THIS transaction inserted the row, and whether it also
          // seeded the default-locale companion with the localized defaults.
          // Not `autoCreated`: two first writes can race so that this request
          // adopts a row another writer inserted (the `committed` branch). It
          // seeded nothing then, the companion may hold that writer's real
          // translations a snapshot overlay of defaults would let a restore
          // overwrite, and that row is what a conditional write is judged by.
          let insertedHere = false;
          let didSeedCompanionDefaults = false;
          // First-write auto-create, atomic with the update: a failed write
          // rolls the insert back, with no compensating delete. Idempotent: a
          // hook's read (`get`) may have auto-created the row, another request
          // may be creating it at this moment, and a retry re-enters here; in
          // each case the existing row is reused. It is read under the
          // Single's creation lock (see `readSingleForCreation`), so a row
          // another request is inserting is waited for rather than inserted
          // a second time, and a conditional write's expectation is judged
          // against the row read under that lock.
          if (autoCreated && pendingAutoCreateValues) {
            const committed = await readSingleForCreation<SingleDocument>(
              tx,
              singleMeta
            );
            if (committed) {
              existingDoc = committed;
            } else {
              existingDoc = await tx.insert<SingleDocument>(
                singleMeta.tableName,
                pendingAutoCreateValues,
                { returning: "*" }
              );
              // Seed the default-locale companion with the localized defaults
              // in the same transaction as the insert, so a localized field's
              // default is not stranded as null. The caller's companion write
              // for the write locale (below) then overlays only the fields it
              // supplied. No-op for a non-localized single.
              await this.queryService.seedLocalizedDefaultsCompanion(
                tx,
                singleMeta,
                existingDoc.id,
                pendingLocalizedDefaults,
                (existingDoc as { status?: string }).status,
                seedCompanionExists
              );
              // The seed persists defaults only where the companion exists,
              // and the snapshot overlay records only defaults truly written.
              insertedHere = true;
              didSeedCompanionDefaults = seedCompanionExists;
              // The Single's first history event: this write created its
              // document.
              await recordWriteEvent(
                tx,
                { adapter: this.adapter },
                {
                  subject: { kind: "single", slug, id: existingDoc.id },
                  kind: "created",
                  actor: actorForWrite(options.actor ?? null, options.user),
                  personName: options.user?.name ?? null,
                  toState: (existingDoc as { status?: string }).status ?? null,
                }
              );
            }
          }
          // Unreachable: the pre-transaction step always resolves `existingDoc`
          // to a loaded or in-memory default, and the block above only replaces
          // it with another row. Narrows the closure-captured value to non-null.
          if (!existingDoc) {
            throw NextlyError.internal({
              logContext: {
                slug,
                reason: "single row missing after auto-create",
              },
            });
          }

          // TOCTOU-safe transition enforcement: reclassify the publish/unpublish
          // transition against the status read UNDER THE ROW LOCK here — the
          // committed main row, plus the write locale's companion `_status` for a
          // localized write — not the pre-transaction pooled read. This closes
          // two windows the earlier pre-transaction classification left open: a
          // concurrent writer that changed the published state after that read,
          // AND a hook/concurrent writer whose row was just adopted above (the
          // `committed ?? insert` branch) — the transition is judged against the
          // row this update actually mutates. The PERMISSION was pre-resolved
          // into `transitionGuard` off this transaction's connection (no
          // permission read here). Runs
          // before the UPDATE, so throwing rolls the transaction back — including
          // any auto-create insert above — with nothing persisted and no
          // compensating delete.
          if (transitionGuard) {
            // Lock + read the committed main row in the SAME query (`forUpdate`).
            // A plain read would, on MySQL's repeatable-read isolation, return
            // this transaction's snapshot (established by the pre-lock fetch) and
            // miss a concurrent writer's publish/unpublish; `FOR UPDATE` always
            // sees the latest committed row. SQLite serializes writers via BEGIN
            // IMMEDIATE, so the lock is a no-op and its committed read is current.
            const lockedRow = await tx.selectOne<SingleDocument>(
              singleMeta.tableName,
              { where: this.whereEq("id", existingDoc.id), forUpdate: true }
            );
            const lockedMainStatus =
              ((lockedRow as { status?: unknown } | null)?.status as
                | string
                | undefined) ?? null;
            // The write locale's committed companion `_status`, read under the
            // main-row lock: every write to this Single takes the main-row lock
            // first, so the companion read is serialized with concurrent writers.
            const lockedCompanionStatus =
              writesCompanionStatus && companion && writeLocale !== undefined
                ? await this.readCompanionStatusInTx(
                    tx,
                    companion,
                    existingDoc.id,
                    writeLocale
                  )
                : null;
            // The guard fires if EITHER the main row or the companion `_status`
            // makes the guarded transition against its row-locked prior status.
            const firesOnMainRow =
              mainNextStatus !== undefined &&
              transitionGrantNeeded(
                lockedMainStatus,
                mainNextStatus,
                singleHoldsWorkingDrafts
              ) === transitionGuard.op;
            const firesOnCompanion =
              companionNextStatus !== undefined &&
              transitionGrantNeeded(
                lockedCompanionStatus,
                companionNextStatus,
                singleHoldsWorkingDrafts
              ) === transitionGuard.op;
            // The sweep moves companion rows NEITHER test above can see, so a
            // wildcard write is judged as the lifecycle move it is,
            // unconditionally — the same reasoning, and the same hole, as the
            // collection path. With the main row and the default translation
            // already at the target status both tests answer no, while the
            // sweep still takes every other language there.
            if (firesOnMainRow || firesOnCompanion || sweepAllLocales) {
              // Permission first (pre-resolved, no DB read): a caller lacking
              // publish-<slug>/unpublish-<slug> is denied regardless of the row.
              if (transitionGuard.permissionDenied) {
                transitionDeniedResult = transitionGuard.permissionDenied;
                throw new SingleStatusTransitionDeniedError();
              }
            }
          }

          // Build the payload inside the closure so a retried attempt after a
          // concurrent winner stamps a FRESH `updated_at`, rather than reusing
          // a timestamp created before the first attempt (which could commit an
          // older time than the winning write and reverse row/snapshot order).
          const updatePayload = {
            ...snakeCaseData,
            updated_at: new Date(),
          };

          // 8.5. i18n: for a localized single, split translatable columns out of
          // the main update — they live on the companion `single_<slug>_locales`
          // row, not the main table. `companion` and `writeLocale` were resolved
          // above (before validation); the split reuses them. Done inside the
          // closure so a retry re-splits the freshly-timestamped payload.
          // Only split when the companion physically exists. Splitting first and
          // then skipping the companion upsert (gated on the same flag below) would
          // drop the translatable values on the floor. While the table is absent
          // they stay on the main table — the pre-companion fallback — which the
          // pre-transaction guard above has already proven is actually possible.
          let { main: mainPayload, companion: companionData } =
            companion && companionPhysicallyExists
              ? splitLocalizedWrite(updatePayload, shapedRefs, "column")
              : {
                  main: updatePayload,
                  companion: {} as Record<string, unknown>,
                };

          // per-locale status. The status the companion row carries —
          // from `updatePayload` (not `mainPayload`, which may have `status`
          // stripped just below). Captured so a status-only unpublish still
          // stamps the per-locale `_status`.
          const companionStatus =
            companion?.hasStatus &&
            typeof (updatePayload as Record<string, unknown>).status ===
              "string"
              ? ((updatePayload as Record<string, unknown>).status as string)
              : undefined;
          // The main table's `status` is the single's entry-level (default-locale)
          // publish state, so a per-locale write for a NON-default locale must not
          // clobber it — that language's draft/publish lives on the companion
          // `_status` (stamped by the upsert after commit).
          // Only where each language publishes on its own: an untranslated Single kept per
          // language under the setting has no `_status` there, and publishes as a document.
          if (
            companion?.hasStatus === true &&
            writeLocale !== undefined &&
            this.localization &&
            writeLocale !== this.localization.defaultLocale &&
            Object.prototype.hasOwnProperty.call(mainPayload, "status")
          ) {
            delete (mainPayload as Record<string, unknown>).status;
          }

          // Take the row lock the UPDATE below needs anyway, before reading
          // the prior main row and companion values. Without it a concurrent
          // update can commit between this read and this attempt's UPDATE,
          // leaving `previous` predating the other writer's fields while the
          // post-write document carries them — the diff would then attribute
          // that change to this event. Locking a few statements early costs
          // little since the UPDATE takes the same lock until commit either
          // way; the adapter no-ops where row locking is unsupported (SQLite
          // already serializes writers via BEGIN IMMEDIATE).
          await tx.lockRow(singleMeta.tableName, existingDoc.id);
          lockedDocumentId = existingDoc.id;
          // The main row's version, read under the lock as it is now: a save
          // committed since the caller read leaves it out of date. Kept for an
          // overwrite, whose history names whom it replaced from this read.
          const mainBefore = await refuseIfMainMoved(
            tx,
            this.adapter.dialect,
            versionCheck,
            {
              table: singleMeta.tableName,
              id: existingDoc.id,
              languages: judgedLanguages,
            },
            staleWrite
          );
          // An overwrite's values were judged on the pool against the Single
          // as it stood then. Another save in between (a manager's page code,
          // say) would otherwise be replaced by values judged against what it
          // replaced, its permission never asked. So the version they were
          // judged against is compared with the Single as committed now, as a
          // `_rev` is; one that moved ends this attempt, and the save is
          // judged again on the pool (see the loop below). A row this save
          // inserted moved for no one else.
          if (
            versionCheck.kind === "overwrite" &&
            !insertedHere &&
            movedSinceJudged(
              judgedVersion,
              // The same languages it was judged on: the write's own, read
              // here where `_rev` named none for the read above.
              overwriteLanguages === judgedLanguages
                ? mainBefore
                : await readDocumentRevision(tx, {
                    dialect: this.adapter.dialect,
                    table: singleMeta.tableName,
                    id: existingDoc.id,
                    ...(overwriteLanguages
                      ? { languages: overwriteLanguages }
                      : {}),
                  })
            )
          ) {
            judgedVersionMoved = true;
            throw NextlyError.conflict({
              message: OVERWRITE_KEPT_CHANGING,
              logContext: { slug, reason: "overwrite-judged-version-moved" },
            });
          }
          // A conditional write is judged here, under the lock, against the
          // value as committed now (a row it inserted, as absent); a refused
          // one writes nothing. Thrown as is, and unwrapped below.
          await storedFieldRead.holdStoredExpectation(
            options.context,
            { kind: "single", slug, createdHere: insertedHere },
            { tx, localization: this.localization, locale: options.locale }
          );
          // The save's language row as it stood before this save wrote it,
          // for an overwrite's history; set where the row is written below.
          let languageBefore: PartState | undefined;

          // Read the pre-write main row on THIS transaction before the update
          // overwrites it, so the outbox `previous` reports the prior state
          // and the changed-field diff is accurate. Re-read every attempt
          // (deterministic pre-write) so a version-conflict retry still
          // reports the true prior document.
          const preRow = await tx.selectOne<Record<string, unknown>>(
            singleMeta.tableName,
            {}
          );
          // The main row's prior status, captured before any overlay. Read
          // once and never mutated onto `preRow`: the per-locale status is
          // threaded to the `previous` doc via `localeStatus` instead, so the
          // captured main row stays the true main-table state.
          const preRowMainStatus =
            typeof preRow?.status === "string" ? preRow.status : undefined;
          // The publish gate's verdict on a save that names a status, on this transaction now the
          // Single's row is locked: judged on the status its hooks left, of what is live as this
          // lock reads it. A part held back refuses the save before anything is written; what the
          // verdict started is settled once the save is written, below.
          const lockedSave = this.statusSaveOf(singleMeta, existingDoc.id, {
            status: finalStatus,
            locale: options.locale,
            everyLanguage: sweepAllLocales,
            withoutReview,
            writtenKeys: gateWrittenKeys,
            sharedDraftPending: await this.publishedSaveCarriesSharedDraft(
              tx,
              singleMeta,
              existingDoc.id,
              finalStatus
            ),
            languagesMoved: await this.everyLanguageSaveMoves(tx, singleMeta, {
              entryId: existingDoc.id,
              status: finalStatus,
              everyLanguage: sweepAllLocales,
              companion:
                companion && companionPhysicallyExists ? companion : null,
              // Read, not resolved: a query against a missing relation on this transaction would
              // abort it on PostgreSQL.
              readiness: companion
                ? cachedCompanionReadiness(
                    this.adapter,
                    companion.companionTableName
                  )
                : undefined,
              mainStatus: preRowMainStatus,
            }),
            options,
          });
          const settleGate = lockedSave
            ? await judgeStatusSave(
                tx,
                lockedSave,
                await this.livePartsOn(tx, {
                  companion:
                    companion && companionPhysicallyExists ? companion : null,
                  // Read, not resolved: a query against a missing relation on this transaction
                  // would abort it on PostgreSQL.
                  readiness: companion
                    ? cachedCompanionReadiness(
                        this.adapter,
                        companion.companionTableName
                      )
                    : undefined,
                  entryId: existingDoc.id,
                  mainStatus: preRowMainStatus,
                })
              )
            : undefined;

          // The first time this single becomes public, recorded on the row that is about to be
          // written so it commits with the status it describes.
          //
          // Only when the marker is still absent, which is what makes it the FIRST publication
          // rather than the latest: a republish after an unpublish must not move it.
          //
          // A non-default-locale write has already had `status` removed from `mainPayload`
          // above, so it stamps nothing here — that language's publish state lives on the
          // companion, and stamping the main row from it would date the entry's first
          // publication from a translation.
          //
          // `singleHasStatus` further down this block answers a wider question (main row OR
          // companion) and is declared after this point, so it cannot be read here; the main
          // row's own flag is what governs a main-row column.
          const mainStatusWritten = (mainPayload as Record<string, unknown>)
            .status;
          let priorStatuses = new Map<string, string | null>();
          // {@link EVERY_LOCALE}: a document already reachable in ANY language
          // is not being published for the first time.
          //
          // The main row can be draft beside a translation that has been live
          // since before this column existed, and the main row's own
          // transition then reads as a first publication for a document the
          // public could already see. Such a row carries null precisely
          // because its history was never captured, so dating it today would
          // record a publication that never happened. Asked only for a
          // wildcard write, which is the only one that moves languages the
          // main row says nothing about.
          let anotherLanguageWasAlreadyLive = false;
          // Kept for the event step: which language held which status BEFORE
          // the sweep is unrecoverable once it lands, and it decides which
          // transitions are real.
          if (
            sweepAllLocales &&
            companion &&
            companionPhysicallyExists &&
            companion.hasStatus
          ) {
            priorStatuses = await readCompanionLocaleStatusAll(
              tx.getDrizzle<
                Parameters<typeof readCompanionLocaleStatusAll>[0]
              >(),
              companion.table,
              existingDoc.id,
              // READ inside the transaction, never resolved: resolving issues
              // a query, and a query against a missing relation aborts the
              // whole transaction on PostgreSQL.
              cachedCompanionReadiness(
                this.adapter,
                companion.companionTableName
              )
            );
            anotherLanguageWasAlreadyLive = [...priorStatuses.values()].some(
              status => status === "published"
            );
          }
          // What goes live, re-read under the lock on the statuses it reads
          // and the pending change it promotes, before the write lands. The rule was asked before the
          // transaction; a language it was not asked about refuses the write
          // as a conflict. No rule runs here. A write the earlier check did
          // not see publishing was asked about nothing, so any language it
          // puts live is one.
          if (
            sweepAllLocales &&
            !options.overrideAccess &&
            mainStatusWritten === "published"
          ) {
            const unasked = unaskedLanguages(askedLanguages ?? [], [
              ...this.languagesToPublish(
                priorStatuses,
                preRowMainStatus,
                reachesLocalizedGroup
              ),
              ...(await this.languagesPromoted(
                tx,
                singleMeta,
                slug,
                existingDoc.id
              )),
            ]);
            if (unasked.length > 0) {
              const conflict = languagesChangedConflict(unasked);
              transitionDeniedResult = {
                success: false,
                statusCode: 500,
                message: conflict.message,
                ...errorEnvelopeFields(conflict),
              };
              throw new SingleStatusTransitionDeniedError();
            }
          }
          // After the publish permission and rule above, so a caller who may
          // not publish is refused before it learns which languages hold
          // unreleased work. Asked UNDER THE LOCK, for the reason the
          // collection path states: a draft save serialises on this same row,
          // so a check that ran before the transaction can be overtaken by
          // one that commits first, and the release would proceed over work
          // it never saw. A take-down that leaves every change waiting decides
          // nothing about one.
          if (
            sweepAllLocales &&
            !leavesChangesWaiting(
              "single",
              slug,
              (updatePayload as Record<string, unknown>).status
            )
          ) {
            const heldBy = await this.languagesHoldingDrafts(
              new VersionsRepository(tx),
              singleMeta,
              slug,
              existingDoc.id
            );
            if (heldBy.length > 0) {
              transitionDeniedResult = {
                success: false,
                statusCode: 409,
                message:
                  `This Single has unpublished changes in ${heldBy.join(", ")}. ` +
                  `Publish or discard them first, or publish each language on ` +
                  `its own — locale '${EVERY_LOCALE}' moves every language's ` +
                  `status and will not decide what happens to work that has ` +
                  `not been released.`,
              };
              throw new SingleStatusTransitionDeniedError();
            }
          }
          if (
            (singleMeta as { status?: boolean }).status === true &&
            mainStatusWritten === "published" &&
            preRowMainStatus !== "published" &&
            !anotherLanguageWasAlreadyLive &&
            (preRow as { first_published_at?: unknown } | undefined)
              ?.first_published_at == null
          ) {
            (mainPayload as Record<string, unknown>).first_published_at =
              new Date();
          }

          // Whether this write holds its edit instead of publishing it.
          // The same rule the collection write paths use, so a Single and an
          // entry can never answer differently about the same question.
          //
          // The live status is the one belonging to the language being
          // written: a non-default language's lifecycle lives on its
          // companion `_status`, not on the main row, so reading the main row
          // would judge a translation by another language's state. Only where
          // the Single publishes each language on its own: a Single kept per
          // language without being translated has no `_status` per language,
          // and its one status is the main row's, as a collection's is.
          const singleLiveStatus =
            companion?.hasStatus === true &&
            writeLocale !== undefined &&
            this.localization &&
            writeLocale !== this.localization.defaultLocale
              ? await this.readCompanionStatusInTx(
                  tx,
                  companion,
                  existingDoc.id,
                  writeLocale
                )
              : preRowMainStatus;
          // Every live language shows a shared value, so one this write changes while any
          // language is live waits for a publish of the shared part, whichever language writes it
          // and whatever status it names (`resolveDraftHold`). Read under the row lock. A write
          // taking its own language down while another stays live is refused instead
          // (`sharedEditTakingLanguageDownRefusal`), as an entry's is.
          const liveTranslations =
            companion?.hasStatus === true && companionPhysicallyExists
              ? await readCompanionLocaleStatusAll(
                  tx.getDrizzle<
                    Parameters<typeof readCompanionLocaleStatusAll>[0]
                  >(),
                  companion.table,
                  existingDoc.id,
                  cachedCompanionReadiness(
                    this.adapter,
                    companion.companionTableName
                  )
                )
              : new Map<string, string | null>();
          // The language written, and its own status: its translation's where the Single
          // publishes each language on its own, the default language's included, whose main row
          // then stands for the shared part; the main row's otherwise.
          const singleLanguageWritten =
            writeLocale ?? this.localization?.defaultLocale;
          const keepsOwnStatus =
            companion?.hasStatus === true && companionPhysicallyExists;
          const ownLanguageStatus = keepsOwnStatus
            ? (liveTranslations.get(singleLanguageWritten ?? "") ?? null)
            : preRowMainStatus;
          const namedSingleStatus = (updatePayload as Record<string, unknown>)
            .status;
          const takesLanguageDown =
            ownLanguageStatus === "published" &&
            typeof namedSingleStatus === "string" &&
            namedSingleStatus !== "published";
          // A save moving every language at once (`EVERY_LOCALE`) takes them all down in this
          // transaction when it names another status: none stays live to show a shared value.
          const takesEveryLanguageDown =
            sweepAllLocales &&
            typeof namedSingleStatus === "string" &&
            namedSingleStatus !== "published";
          // Another language live besides the one written: what still shows a shared value once
          // this one is taken down.
          const liveElsewhere = [...liveTranslations].some(
            ([locale, status]) =>
              locale !== singleLanguageWritten && status === "published"
          );
          const liveAnywhere =
            preRowMainStatus === "published" ||
            [...liveTranslations.values()].includes("published");
          // The locked document's id, held for the checks below, which run later.
          const lockedSingleId = existingDoc.id;
          // One read of the live document for every shared check of this save, made only where
          // one needs it.
          let liveSharedRead: Promise<LiveSharedSingle> | undefined;
          const liveShared = () =>
            (liveSharedRead ??= this.liveSharedDocument(
              tx,
              singleMeta,
              lockedSingleId,
              companionPhysicallyExists ? companion : null,
              singleLanguageWritten ?? null
            ));
          // The field groups a save sends as the field-group save stores them: each child its
          // writer may not set kept at its value in `stored` (`keepContainersAtStored`), every
          // field group's own rules asked. The one step every check of what this save changes in
          // the shared part reads, so a value the save keeps is no change, and one it writes is.
          const savedShapes = shapeDefinitionsIn(
            fieldConfigs,
            slug => singleComponentSchemas?.get(slug)?.fields
          );
          const fieldGroupsAsSaved = async (
            components: Record<string, unknown>,
            stored: Record<string, unknown>,
            live?: Record<string, unknown>
          ): Promise<Record<string, unknown>> =>
            Object.keys(components).length === 0
              ? components
              : (
                  await keepDeniedAtStored({
                    update: components,
                    stored,
                    applyRules: data =>
                      applyInlineFieldGroupWriteAccess({
                        data,
                        fields: fieldConfigs,
                        source: this.fieldGroupDataService,
                        operation: "update",
                        access: singleWriteAccess,
                        executor: tx.getDrizzle(),
                        stored,
                        inlineOnly: false,
                      }),
                    // A judgement of what the save changes, never a refusal of its own: the save's
                    // own gate refuses a row sent without its id where it must.
                    idlessCopies: "keep",
                    // A field's one instance sent without its id is the stored one, as the save
                    // pairs it; one sent in place of the stored one is a new instance, as the
                    // field-group save writes it, with nothing of the stored instance kept in it.
                    definitions: savedShapes,
                    replacedAsNew: savedShapes,
                    live,
                  })
                ).kept;
          // Judged on the whole document, its field groups and links included, and only where a
          // live language would show the change: the check reads the live document.
          const sharedChangeOfSave = async (): Promise<boolean> =>
            (
              await this.sharedFieldsSaveChanges(tx, {
                singleMeta,
                entryId: lockedSingleId,
                companion: companionPhysicallyExists ? companion : null,
                locale: singleLanguageWritten ?? null,
                fieldConfigs,
                componentSchemas: singleComponentSchemas,
                save: {
                  values: mainPayload,
                  components: attemptComponentFields,
                  links: manyToManyLinks,
                },
                liveShared,
                fieldGroupsAsSaved,
              })
            ).length > 0;
          // Keyed on whether the Single keeps any content per language, as the rules' language is
          // (`keepsContentPerLanguage`): a Single not marked translated that keeps a value per
          // language shows its shared values in every language too.
          const sharedEdited =
            keepsPerLanguage &&
            !takesEveryLanguageDown &&
            (takesLanguageDown ? liveElsewhere : liveAnywhere) &&
            (await sharedChangeOfSave());
          if (sharedEdited && takesLanguageDown) {
            throw sharedEditTakingLanguageDownRefusal({
              single: slug,
            });
          }
          // With no lifecycle, a save changing a shared value is live in every language at once.
          if (sharedSaveRefusal && (await sharedChangeOfSave())) {
            throw errorFromServiceEnvelope(sharedSaveRefusal);
          }
          const changesLiveShared = sharedEdited && !takesLanguageDown;
          // Whether the held change a publish promotes changes a shared value: kept by part, a
          // waiting shared draft whose values differ from the live ones; kept whole, the
          // language's own draft where its shared values do.
          // The held change a publish promotes: its language's draft, or kept by part the shared
          // draft. None where none waits.
          const promotedHeldChange = async (): Promise<Record<
            string,
            unknown
          > | null> => {
            const draft = await new VersionsRepository(tx).findWorkingDraft(
              { scopeKind: "single", scopeSlug: slug, entryId: lockedSingleId },
              draftsKeptByPart()
                ? SHARED_DRAFT_SLOT
                : (singleLanguageWritten ?? null)
            );
            return draft === undefined ? null : snapshotRecord(draft.snapshot);
          };
          // The shared fields of what a publish writes over `document`, judged on the live
          // document: the publish's own values over the held change, as the promotion writes them.
          const sharedChangedOver = async (
            document: Record<string, unknown>
          ): Promise<string[]> => {
            const { live } = await liveShared();
            const values = inFieldShape(
              namedFieldShapes(fieldConfigs),
              mainPayload
            );
            const touched = new Set([
              ...Object.keys(values),
              ...Object.keys(attemptComponentFields),
            ]);
            return this.sharedValuesSaveChanges(tx, {
              singleMeta,
              entryId: lockedSingleId,
              companion: companionPhysicallyExists ? companion : null,
              locale: singleLanguageWritten ?? null,
              fieldConfigs,
              componentSchemas: singleComponentSchemas,
              save: {
                values: mainPayload,
                components: attemptComponentFields,
                links: {},
              },
              liveShared,
              fieldGroupsAsSaved,
              values,
              touched,
              against: {
                base: { ...live, ...document },
                judged: new Set([...Object.keys(document), ...touched]),
              },
            });
          };
          const promotedDraftChangesShared = async (): Promise<boolean> => {
            const document = await promotedHeldChange();
            return (
              document !== null &&
              (await sharedChangedOver(document)).length > 0
            );
          };
          // The field groups a promotion of `snapshot` writes: this write's patches merged onto the
          // held change's, a patch winning per sub-field. The one merge the promotion and the check
          // of what it puts live in another language both read.
          const promotedComponentsOver = (
            snapshot: Record<string, unknown>,
            components: Record<string, unknown> = attemptComponentFields
          ): Record<string, unknown> =>
            mergeComponentPatches(
              draftComponentValues(snapshot, fieldConfigs),
              tagComponentTypes(
                components,
                fieldConfigs,
                componentSlug =>
                  singleComponentSchemas?.get(componentSlug)?.fields
              ),
              fieldConfigs,
              singleComponentSchemas
            );
          // The shared values a status publish puts live, by field: its own values' and links', and
          // the held change's it promotes, the publish's own winning. None where none changes.
          const sharedChangeGoingLive = async (
            promotes: boolean
          ): Promise<Record<string, unknown> | undefined> => {
            const document =
              (promotes ? await promotedHeldChange() : null) ?? {};
            const links = await this.sharedFieldsSaveChanges(tx, {
              singleMeta,
              entryId: lockedSingleId,
              companion: companionPhysicallyExists ? companion : null,
              locale: singleLanguageWritten ?? null,
              fieldConfigs,
              componentSchemas: singleComponentSchemas,
              save: { values: {}, components: {}, links: manyToManyLinks },
              liveShared,
            });
            const names = [...(await sharedChangedOver(document)), ...links];
            if (names.length === 0) return undefined;
            // A field group the save patches is merged onto the instance it patches: the held
            // change's, or, where none is held, the live one, so the change holds the whole
            // instance a rule reads.
            const { live } = await liveShared();
            const instances = { ...live, ...document };
            // The field groups as the save stores them (`fieldGroupsAsSaved`): a value that save
            // keeps is no change another language is asked about, and one it writes is.
            const stored = await fieldGroupsAsSaved(
              attemptComponentFields,
              instances,
              live
            );
            // The document the promotion writes: its scalars over the held change's, its field
            // groups merged as the promotion merges them, never a patch laid over one whole.
            const values: Record<string, unknown> = {
              ...document,
              ...inFieldShape(namedFieldShapes(fieldConfigs), mainPayload),
              ...promotedComponentsOver(instances, stored),
              ...manyToManyLinks,
            };
            return Object.fromEntries(names.map(name => [name, values[name]]));
          };
          // Whether this save continues work held for its language: the language holds a working
          // draft, or, kept by part, a shared draft waits and the save sends a value that may be
          // shared, which goes on into that draft rather than onto the row.
          const continuesHeldWork = async (): Promise<boolean> => {
            const repo = new VersionsRepository(tx);
            const ref = {
              scopeKind: "single" as const,
              scopeSlug: slug,
              entryId: lockedSingleId,
            };
            if (
              (await repo.findWorkingDraft(
                ref,
                singleLanguageWritten ?? null
              )) !== undefined
            ) {
              return true;
            }
            const sent = new Set([
              ...Object.keys(
                inFieldShape(namedFieldShapes(fieldConfigs), mainPayload)
              ),
              ...Object.keys(attemptComponentFields),
              ...Object.keys(manyToManyLinks),
            ]);
            return (
              draftsKeptByPart() &&
              mayChangeShared(
                fieldConfigs,
                sent,
                translatedAsStored(
                  (companionPhysicallyExists ? companion : null)
                    ?.localizedFields,
                  fieldConfigs
                ).whole,
                singleMeta
              ) &&
              (await repo.findWorkingDraft(ref, SHARED_DRAFT_SLOT)) !==
                undefined
            );
          };
          const {
            hold: holdEdit,
            draftLocale: singleDraftLocale,
            eligible: singleDraftsEligible,
            refusesSharedEdit,
            sharedEditIsItsOwn,
          } = resolveDraftHold({
            collectionHasStatus:
              (singleMeta as { status?: boolean }).status === true,
            draftsVersioningEnabled:
              singleMeta.versions?.drafts?.enabled === true,
            documentLocalized: singleMeta.localized === true,
            keepsContentPerLanguage: keepsPerLanguage,
            oneLanguage,
            entityKind: "single",
            fields: fieldConfigs,
            componentSchemas: singleComponentSchemas,
            namedStatus: (updatePayload as Record<string, unknown>).status,
            liveStatus: singleLiveStatus,
            changesLiveShared,
            // A language that holds a working draft already keeps the saves that do not publish
            // it in that draft, its translated values too.
            continuesHeldDraft:
              (singleMeta.localized === true ||
                keepsWaitingChangeOffline("single", slug)) &&
              !takesLanguageDown &&
              !takesEveryLanguageDown &&
              namedSingleStatus !== "published" &&
              !changesLiveShared &&
              (await continuesHeldWork()),
            // Under per-language storage a component is kept per language
            // even on a Single with no translations of its own, so its held
            // edit is the request's language's, as the editor reads it.
            requestLocale:
              writeLocale ??
              (draftsKeptByPart() && this.localization
                ? resolveRequestedLocale(this.localization, options.locale)
                : null),
            defaultLocale: this.localization?.defaultLocale ?? null,
          });
          // Server code's own save may write it: it is trusted to publish every language.
          if (
            refusesSharedEdit &&
            !(options.overrideAccess === true && !options.routeAuthorized)
          ) {
            throw sharedEditCannotWaitRefusal({ single: slug });
          }
          // Whether this write promotes the held change: the one answer the promotion below and
          // the shared-part check that judges what it promotes both read. A Single that can keep
          // no pending change promotes none, a draft left from before included.
          const promotesHeldDraft =
            !holdEdit &&
            singleDraftsEligible &&
            (updatePayload as Record<string, unknown>).status === "published";
          // A publish of one language that carries a shared change, in what it sends or in the
          // held change it promotes, is judged as a publish of the shared part too. The default
          // language is asked so only while another language is live. Not where no other language
          // could show the change and no draft could keep it: a save of a live Single stays an
          // update.
          const writesDefaultLanguage =
            singleLanguageWritten === this.localization?.defaultLocale;
          if (
            sharedPublishRefusal &&
            !sharedEditIsItsOwn &&
            (!writesDefaultLanguage ||
              liveElsewhere ||
              // One status for every language: every language shows the Single while it is live.
              (!keepsStatusPerLanguageIn(singleMeta) &&
                preRowMainStatus === "published")) &&
            (changesLiveShared ||
              (promotesHeldDraft && (await promotedDraftChangesShared())))
          ) {
            transitionDeniedResult = sharedPublishRefusal;
            throw new SingleStatusTransitionDeniedError();
          }
          // Set on every attempt, so the one that commits decides.
          heldEditCommitted = holdEdit;
          // A held save is built on the row as read under the lock: the live
          // document its draft is laid over, and what it answers and tells.
          if (holdEdit && preRow?.id === existingDoc.id) {
            existingDoc = preRow as SingleDocument;
          }
          // A held change keeps no junction links, so one that changes them is refused rather
          // than kept without them: a publish of it would never put them live.
          if (holdEdit) {
            const linksHeld = await this.linksChanged(tx, {
              singleMeta,
              entryId: existingDoc.id,
              fieldConfigs,
              links: manyToManyLinks,
            });
            if (linksHeld.length > 0) {
              throw NextlyError.conflict({
                reason: "state",
                message: `This save changes ${linksHeld.join(", ")}, which a pending change on this Single can't keep yet. Publish the change directly, or make the link change in a publish.`,
                logContext: {
                  reason: "held-save-changes-links",
                  single: slug,
                  fields: linksHeld,
                },
              });
            }
          }

          // A recorded draft save restored onto a published Single must stay
          // pending. A Single that can no longer hold a draft would take it on
          // its live row and publish it, so the restore is refused instead.
          if (
            options.requireHeldDraft === true &&
            !holdEdit &&
            singleLiveStatus === "published"
          ) {
            throw NextlyError.conflict({
              reason: "state",
              message:
                "This version is a saved draft, and this Single can no longer hold a draft, so restoring it would publish it. Turn drafts back on for this Single, or restore a published version.",
              logContext: {
                reason: "restore-saved-draft-unholdable",
                single: slug,
                sourceVersionNo: options.sourceVersionNo,
              },
            });
          }

          if (options.staysDraft === true) {
            refuseSaveGoingLive(
              {
                hold: holdEdit,
                hasLifecycle:
                  (singleMeta as { status?: boolean }).status === true,
                before: {
                  mainStatus: preRowMainStatus,
                  ownStatus: ownLanguageStatus ?? null,
                  // As an entry's: the main row answers for the whole document.
                  locale:
                    sweepAllLocales || shownByRelease
                      ? null
                      : (singleLanguageWritten ?? null),
                  defaultLocale: this.localization?.defaultLocale ?? null,
                  perLanguageStatus: keepsOwnStatus,
                  mainRevealed: shownByRelease,
                },
                writtenStatus: namedSingleStatus,
                changesLiveShared,
              },
              { single: slug }
            );
          }

          // Publishing folds this language's pending change into the write.
          // Merged BEFORE the payload is re-split: the split moves translated
          // values out of the document and into the companion payload, so
          // merging afterwards would carry them to the main table, which has
          // no column for them.
          //
          // The caller's own payload wins over the draft: a publish that also
          // sets a field is saying something about that field now.
          // What the promotion gate judges with, for a pending change and
          // for a publish with none pending alike.
          // The row as THIS transaction read it, so the gate judges the row
          // the write lands on, not one a writer committing in between has
          // since replaced. Narrowed once for the gate's closures.
          const promotedInto =
            (preRow as SingleDocument | undefined) ?? existingDoc;
          const promoteGate: PromoteGateContext = {
            ...promoteCallerFor({
              tx,
              slug,
              defaultLocale: this.localization?.defaultLocale ?? null,
              fields: fieldConfigs,
              componentFields: componentSlug =>
                singleComponentSchemas?.get(componentSlug)?.fields,
              options,
              grants: promoteGrants,
              visitor: this.fieldRuleVisitor,
              readsEntry: promoteReads,
              localization: this.localization,
              tableName: singleMeta.tableName,
            }),
            entryId: promotedInto.id,
            // A snapshot belongs to this document, so its identity is
            // this document's. Supplying both ahead of the spread
            // satisfies the stored-document shape without asserting
            // one, and lets the snapshot's own values win.
            toLogical: doc =>
              this.queryService.deserializeJsonFields(
                {
                  id: promotedInto.id,
                  updatedAt: promotedInto.updatedAt,
                  ...doc,
                },
                singleMeta.fields
              ),
            // The main row is not the whole live document for a
            // localized Single: a translation is on its language's
            // companion row, and compared against the main row alone
            // every translation reads as absent, so an untouched one
            // looks like an edit.
            liveStoredFor: gateLocale =>
              liveStoredDocument({
                tx,
                row: promotedInto,
                locale: gateLocale,
                companion,
                companionExists: companionPhysicallyExists,
                fieldGroupDataService: this.fieldGroupDataService,
                parentTable: singleMeta.tableName,
                fieldConfigs,
                slug,
              }),
            callerData: currentData,
            // Reached only for a write naming `published`.
            status: "published",
            localizedFieldNames,
            enforceLocalizedRequired,
          };
          let promotedDraft = false;
          // The values of the pending change this publish puts live, as the
          // change holds them; none when it promotes nothing.
          let promotedValues: Record<string, unknown> = {};
          // Whether the request that promoted also carried content of its
          // own, which no earlier save recorded: the trail reads that
          // publish as a save too.
          let promotionCarriesContent = false;
          // Lifecycle and drafts versioning included (`promotesHeldDraft`). A draft stored before
          // the schema made the Single ineligible is hidden from every read and is not promoted
          // over a publish that never saw it.
          if (promotesHeldDraft) {
            const promoteRef = {
              scopeKind: "single" as const,
              scopeSlug: slug,
              entryId: existingDoc.id,
            };
            const promoteRepo = new VersionsRepository(tx);
            // Kept by part, the change this publish carries is this
            // language's draft with the shared draft: a language's publish
            // puts the shared changes live with it, and writes no more than
            // the keys they hold.
            const promoteParts =
              draftsKeptByPart() && typeof singleDraftLocale === "string"
                ? await findPartDrafts(
                    promoteRepo,
                    promoteRef,
                    singleDraftLocale
                  )
                : undefined;
            // Which part each key belongs to, read once for all that asks it.
            const promoteKeys =
              promoteParts && holdsPendingChange(promoteParts)
                ? await partKeysOf(fieldConfigs, { executor: tx.getDrizzle() })
                : undefined;
            // A structured field's held share is laid over the Single as read
            // before this write, in the language it publishes.
            const pendingDraft = promoteParts
              ? promoteKeys
                ? {
                    snapshot: combinedDraft({}, promoteParts, {
                      keys: promoteKeys,
                      // Part drafts are read only for a language's slot.
                      live:
                        typeof singleDraftLocale === "string"
                          ? await withLiveStructures(
                              tx,
                              this.adapter,
                              existingDoc,
                              companion,
                              singleDraftLocale,
                              {
                                fieldGroupDataService:
                                  this.fieldGroupDataService,
                                singleMeta,
                              }
                            )
                          : existingDoc,
                    }),
                  }
                : undefined
              : await promoteRepo.findWorkingDraft(
                  promoteRef,
                  singleDraftLocale
                );
            if (pendingDraft) {
              heldRowIds = heldRowIdsOf(
                snapshotRecord(pendingDraft.snapshot),
                fieldConfigs,
                componentSlug =>
                  singleComponentSchemas?.get(componentSlug)?.fields
              );
              // The component values this publish writes: the draft's, with
              // the publish's own merged over them sub-field by sub-field,
              // tagged as a draft holds them. Built once, so the gate judges
              // exactly the values the component save below persists.
              const promotedComponents = promotedComponentsOver(
                pendingDraft.snapshot as Record<string, unknown>
              );
              // Judged here, on the draft this transaction has LOCKED, and
              // after the hooks that decide the status. Before the
              // transaction the gate could only judge a copy of the world as
              // it was: another writer saving a draft in between, or a
              // `beforeChange` hook turning a status-less edit into a
              // publish, would both leave the checked document and the
              // written document different documents.
              await assertDraftsMayBePromoted(
                [
                  {
                    locale: singleDraftLocale ?? null,
                    snapshot: pendingDraft.snapshot,
                  },
                ],
                {
                  ...promoteGate,
                  // The caller's component values are not in `currentData`,
                  // which they left for the component save.
                  callerData: { ...currentData, ...promotedComponents },
                }
              );
              // A shared value someone else published since the change began
              // would be put back by this write, so the publish is refused,
              // naming it. Judged on the shared fields the change carries
              // (`sharedFieldsJudged`): every one, or kept by part, the
              // language's copy of a translated component's shared parts. Asked
              // of a translated Single, as it is of a translated entry: in one
              // without translations a change saved in another language has no
              // base in this one, and would be taken for somebody else's. Text
              // an earlier restore left in the shared part is no language's:
              // the publish would drop it with the change, so it refuses, for
              // every Single.
              if (companion) {
                const { live, shared, views, byHand } =
                  await this.liveSharedDocument(
                    tx,
                    singleMeta,
                    existingDoc.id,
                    companion,
                    singleDraftLocale ?? null
                  );
                const leftOver = promoteKeys
                  ? await leftOverText(promoteParts?.shared, {
                      keys: promoteKeys,
                      parts: () => promoteRepo.findAllWorkingDrafts(promoteRef),
                      liveIn: async locale =>
                        existingDoc
                          ? withLiveStructures(
                              tx,
                              this.adapter,
                              existingDoc,
                              companion,
                              locale,
                              {
                                fieldGroupDataService:
                                  this.fieldGroupDataService,
                                singleMeta,
                              }
                            )
                          : {},
                    })
                  : [];
                if (leftOver.length > 0) {
                  throw await sharedValuesConflict({
                    kind: "single",
                    slug,
                    entryId: existingDoc.id,
                    ...leftOverRefused(leftOver, live),
                    user: options.user,
                    // As the refusal over out-of-date values below is told.
                    overrideAccess:
                      options.overrideAccess && !options.routeAuthorized,
                    authenticatedScope: options.authenticatedScope,
                    grants: this.sharedConflictGrants(
                      tx,
                      options,
                      promoteGrants
                    ),
                  });
                }
                // Judged as the publish writes it: the stored change with
                // the request merged over it, as the gate above judges it.
                // A request that retypes the live value of a field the
                // change is behind on publishes nothing behind live, so it
                // goes through in one step.
                const stale =
                  singleMeta.localized === true
                    ? await outOfDateSharedFields(tx, {
                        ref: {
                          scopeKind: "single",
                          scopeSlug: slug,
                          entryId: existingDoc.id,
                        },
                        locale: singleDraftLocale ?? null,
                        shared: sharedFieldsJudged(shared, byHand),
                        live,
                        pending: {
                          ...snapshotRecord(pendingDraft.snapshot),
                          ...currentData,
                          ...promotedComponents,
                        },
                        views,
                      })
                    : [];
                if (stale.length > 0) {
                  throw await sharedValuesConflict({
                    kind: "single",
                    slug,
                    entryId: existingDoc.id,
                    fields: stale,
                    live,
                    user: options.user,
                    // A routed request runs trusted but still answers to
                    // the caller's field read rules.
                    overrideAccess:
                      options.overrideAccess && !options.routeAuthorized,
                    authenticatedScope: options.authenticatedScope,
                    // Resolved before the transaction opened, or read on it.
                    grants: this.sharedConflictGrants(
                      tx,
                      options,
                      promoteGrants
                    ),
                  });
                }
              }
              // Whether the caller's write moves the document off the draft
              // it promotes: the draft with the caller's scalars over it and
              // the components as written, merged and tagged as the draft
              // holds them, against the draft itself. A component patch
              // counts merged, and an echo of the draft, or a system field
              // the write ignores, is no edit.
              const pendingDocument = snapshotRecord(pendingDraft.snapshot);
              const callerCarriesContent = editsOver({
                entity: "single",
                draft: pendingDocument,
                promoted: {
                  ...pendingDocument,
                  ...currentData,
                  ...promotedComponents,
                },
              });
              // The caller's own payload wins over the pending change: a
              // publish that also sets a field is saying something about that
              // field now.
              const promoted = splitPendingChange(
                pendingDraft.snapshot,
                singleMeta.tableName,
                fieldConfigs,
                // Split by its component-read refs (`shapedRefs`).
                companion && companionPhysicallyExists
                  ? { ...companion, localizedFields: shapedRefs }
                  : null,
                updatePayload,
                componentSlug =>
                  singleComponentSchemas?.get(componentSlug)?.fields
              );
              // The split passes the save's own values through the strip a client's values
              // pass, which takes `updated_at` off as a column no client writes; this save's
              // stamp is put back, as the save writes it when nothing is pending. Without it a
              // change of translated values alone, in a language other than the default, leaves
              // the Single's row no value to set, and the database refuses the empty update.
              const promotedMain: Record<string, unknown> = {
                ...promoted.main,
                updated_at: updatePayload.updated_at,
              };
              mainPayload = promotedMain;
              companionData = promoted.companion;
              // The draft's component values, with the publish's own over
              // them, are written by the component save below, without the
              // type tags the draft records: the component's validators see
              // the value as an ordinary write shows it to them.
              for (const [name, value] of Object.entries(
                stripSingleComponentTags(
                  promotedComponents,
                  fieldConfigs,
                  componentSlug =>
                    singleComponentSchemas?.get(componentSlug)?.fields
                )
              )) {
                attemptComponentFields[name] = value;
              }
              // A non-default language's lifecycle lives on its companion
              // `_status`; the main row must not be clobbered by it. Only where
              // each language publishes on its own: an untranslated Single kept
              // per language under the setting publishes as a document.
              if (
                companion?.hasStatus === true &&
                writeLocale !== undefined &&
                this.localization &&
                writeLocale !== this.localization.defaultLocale &&
                Object.prototype.hasOwnProperty.call(mainPayload, "status")
              ) {
                delete mainPayload.status;
              }
              promotedDraft = true;
              promotedValues = pendingDocument;
              promotionCarriesContent = callerCarriesContent;
            }
          }
          // A live write saves onto no held change but the one it publishes, whose ids are the
          // system's: any other row id no text keeps it introduced is refused, before it writes.
          if (!holdEdit) settleDeferredRowIds(deferredRowIds, heldRowIds);
          // The payload is final once a pending change it publishes is
          // folded in: the hooks after the write and its events are told what
          // it moves, a field a hook added or the promoted change carries
          // included, where the hooks before it were told what the body sent.
          // Settled on every attempt, so a retry that promotes nothing is not
          // told what a lost attempt promoted. The caller's component values
          // left `currentData` for the component save, so they are put back.
          settleWriteParts({
            shared: this.movesSharedPart(
              singleMeta,
              { ...promotedValues, ...currentData, ...attemptComponentFields },
              options.locale
            ),
          });
          // A publish with nothing pending puts the live row itself live: a
          // first publication, a republish after an unpublish, or a Single
          // that keeps no drafts. The validation before this transaction saw
          // only the payload, which for a publish by status alone is
          // `{ status }`, while what goes live is the row as stored, judged
          // when it was saved as a draft. So it is judged here as a promotion
          // of an empty change: the stored row with the payload on top, whole.
          // Only on a move to published; a live row was judged as published.
          if (
            !holdEdit &&
            !promotedDraft &&
            (singleMeta as { status?: boolean }).status === true &&
            (updatePayload as Record<string, unknown>).status === "published" &&
            !(await this.writeLocaleIsLive(tx, {
              mainStatus: preRowMainStatus,
              liveStatus: singleLiveStatus,
              companion: companionPhysicallyExists ? companion : null,
              entryId: existingDoc.id,
              writeLocale,
            }))
          ) {
            await assertDraftsMayBePromoted(
              [
                {
                  locale: singleDraftLocale ?? writeLocale ?? null,
                  snapshot: {},
                },
              ],
              promoteGate
            );
          }
          // A status publish putting a shared change live is asked each other live language's
          // field rules for that change, as a publish of the shared part is
          // (`sharedChangeRefusalsWhereShown`), through the one promotion gate, with none of this
          // write's own values laid over it: those were judged in its language above.
          // Asked wherever the Single keeps content per language, through a translations table or
          // through field groups alone.
          if (
            !holdEdit &&
            keepsPerLanguage &&
            ((updatePayload as Record<string, unknown>).status ===
              "published" ||
              (singleMeta as { status?: boolean }).status !== true) &&
            !(options.overrideAccess === true && !options.routeAuthorized)
          ) {
            // Every language shows the change where the Single has no lifecycle, or its languages
            // keep no status of their own, as where it has no translations table to keep one in
            // (`keepsStatusPerLanguageIn`).
            const everyLanguageShows = !keepsStatusPerLanguageIn(singleMeta);
            // The language this save's own rules were asked in: the one it names, where no
            // translations table holds a language of its own for the main row as well.
            const askedIn = this.localization
              ? resolveRequestedLocale(this.localization, options.locale)
              : singleLanguageWritten;
            const others = everyLanguageShows
              ? (this.localization?.locales ?? [])
                  .map(language => language.code)
                  .filter(locale => locale !== askedIn)
              : [...liveTranslations]
                  .filter(
                    ([locale, status]) =>
                      status === "published" && locale !== askedIn
                  )
                  .map(([locale]) => locale);
            const change =
              others.length > 0
                ? await sharedChangeGoingLive(promotesHeldDraft)
                : undefined;
            if (change !== undefined) {
              await sharedChangeRefusalsWhereShown({
                change,
                locales: others,
                keys: await partKeysOf(fieldConfigs, {
                  executor: tx.getDrizzle(),
                }),
                liveIn: locale =>
                  liveStoredDocument({
                    tx,
                    row: promotedInto,
                    locale,
                    companion,
                    companionExists: companionPhysicallyExists,
                    fieldGroupDataService: this.fieldGroupDataService,
                    parentTable: singleMeta.tableName,
                    fieldConfigs,
                    slug,
                  }),
                // The field rules alone, on the language's document as it stands with the change
                // laid over it: its values are this write's to validate, in its own language.
                ask: async (locale, shown, standing) => {
                  await withRuleLanguage({ locale, locales: [locale] }, () =>
                    assertDraftsMayBePromoted([{ locale, snapshot: shown }], {
                      ...promoteGate,
                      callerData: undefined,
                      // The lifecycle's status only where the Single has one: without it, a
                      // field of its own named `status` is judged as the save leaves it.
                      status:
                        (singleMeta as { status?: boolean }).status === true
                          ? promoteGate.status
                          : undefined,
                      fieldRulesOnly: true,
                      liveStoredFor: () => Promise.resolve(standing),
                    })
                  );
                  return [];
                },
              });
            }
          }

          // Skip the live-row UPDATE for a held edit; the pending change is
          // stored below instead. The stored row still travels onward so
          // everything after this reports the document as it stands, which
          // for a held edit is the published content the public still sees.
          // A repeater's or group's structure written as it is stored changes nothing the live
          // row's version covers: its text went to the language's row. Left out of the UPDATE,
          // so a save of translated values alone moves only that language's counter
          // (`sameSharedStructure`), as a collection entry's does. Left out of a copy:
          // `mainPayload` keeps every structure the save wrote, which the language's provenance
          // record lays its text out by, row by row.
          const livePayload: Record<string, unknown> = { ...mainPayload };
          if (!holdEdit) {
            const stored = existingDoc as Record<string, unknown>;
            for (const written of sharedStructuresIn(mainPayload, shapedRefs)) {
              const key =
                written.column in livePayload ? written.column : written.field;
              if (
                sameSharedStructure(
                  livePayload[key],
                  stored[key] ?? stored[written.field] ?? stored[written.column]
                )
              ) {
                delete livePayload[key];
              }
            }
          }
          const savedBy = actorForWrite(options.actor, options.user);
          const rows = holdEdit
            ? [existingDoc]
            : await tx.update<SingleDocument>(
                singleMeta.tableName,
                {
                  ...livePayload,
                  // The document's counter moves unless this save changed
                  // translated fields alone, which move only that
                  // language's row.
                  ...mainRowBump(
                    {
                      updatePayload: livePayload,
                      componentFieldData: attemptComponentFields,
                      // Links alone are a change of the document too.
                      manyToManyData: manyToManyLinks,
                    },
                    savedBy,
                    updateTimeOf(
                      (mainPayload as { updated_at?: unknown }).updated_at
                    )
                  ),
                },
                this.whereEq("id", existingDoc.id),
                { returning: "*" }
              );

          // Nothing updated: return the empty result; the 500 is surfaced after
          // the (empty) transaction, and the component write is skipped.
          if (rows.length === 0) {
            return rows;
          }

          // Build the outbox `previous` NOW — after the main update but before
          // the component save and companion upsert below — so its component
          // subtrees and companion values are still the prior generation. The
          // main row was captured into `preRow` before the update.
          // `previousCompanionValues` carries EVERY stored translation for the
          // write locale (not just the touched columns) so a partial localized
          // edit still reports the untouched translations on both sides and
          // `previous`/`data` diff symmetrically.
          const previousCompanionValues: Record<string, unknown> = {};
          let previousCompanionStatus: string | null = null;
          // Whether a companion row already exists for the write locale. A row
          // can exist with every translatable value blank/null, which the value
          // read above cannot distinguish from a missing row — so the snapshot
          // locale gate below uses this, not value non-nullness, to decide the
          // locale is the snapshot's own.
          let previousCompanionRowExists = false;
          // `companionPhysicallyExists` was probed off the transaction above;
          // skip the in-transaction companion reads when the table is absent.
          if (
            companion &&
            writeLocale !== undefined &&
            companionPhysicallyExists
          ) {
            // A shared structure's language text is read laid on its
            // structure, which only the main row holds: without it the read
            // has nothing to fill.
            const preLocaleRow: Record<string, unknown> = {
              id: existingDoc.id,
              ...Object.fromEntries(
                companion.localizedFields
                  .filter(f => f.sharedStructure)
                  .map(f => [
                    f.name,
                    (existingDoc as Record<string, unknown>)[f.column] ??
                      (existingDoc as Record<string, unknown>)[f.name],
                  ])
              ),
            };
            await populateCompanionFields({
              db: tx.getDrizzle<
                Parameters<typeof populateCompanionFields>[0]["db"]
              >(),
              companionTable: companion.table,
              localizedFields: companion.localizedFields,
              rows: [preLocaleRow],
              localeChain: [writeLocale],
              // Read, not resolved: this runs on the write transaction's connection. Any real
              // failure propagates, which this pre-image read needs — it feeds the durable
              // webhook `previous` payload, and a silently nulled `previous` would corrupt
              // `changedFields`.
              readiness: cachedCompanionReadiness(
                this.adapter,
                companion.companionTableName
              ),
            });
            for (const f of companion.localizedFields) {
              if (preLocaleRow[f.name] !== undefined) {
                previousCompanionValues[f.column] = preLocaleRow[f.name];
              }
            }
            // This locale's committed status, read before the upsert. Gated
            // on `hasStatus`: querying `_status` on a companion without it
            // would fail the whole write.
            if (companion.hasStatus) {
              // Read on the write transaction's Drizzle handle (read-your-
              // writes, no raw SQL) so the prior per-locale status is the one
              // this attempt sees before the upsert below overwrites it.
              previousCompanionStatus = await readCompanionLocaleStatus(
                tx.getDrizzle<
                  Parameters<typeof readCompanionLocaleStatus>[0]
                >(),
                companion.table,
                existingDoc.id,
                writeLocale,
                cachedCompanionReadiness(
                  this.adapter,
                  companion.companionTableName
                )
              );
              // A status-bearing companion row always carries a non-null
              // `_status`, so its presence already answers row existence — no
              // extra query.
              previousCompanionRowExists = previousCompanionStatus !== null;
            } else if (singleMeta.versions?.enabled) {
              // Only the version-capture block consumes this, so a non-status
              // companion is probed for existence solely when versioning is on
              // — otherwise this would add a companion round trip to every
              // localized update while the write holds its row lock.
              previousCompanionRowExists = await companionRowExists(
                tx.getDrizzle<Parameters<typeof companionRowExists>[0]>(),
                companion.table,
                existingDoc.id,
                writeLocale,
                cachedCompanionReadiness(
                  this.adapter,
                  companion.companionTableName
                )
              );
            }
          }
          // The full post-write locale state: prior stored translations
          // overlaid with the columns this write touched. No extra DB read —
          // the prior values were just read above and `companionData` holds
          // this write's serialized translatable values.
          // Normalize blank written translations ("") to null so `data`
          // matches the read-shape convention `populateCompanionFields` used
          // for `previous`; without this a blank→blank edit would show
          // `data.field === ""` vs `previous === null` and appear in
          // `changedFields` for a field whose effective value did not change.
          const normalizedWrittenCompanion: Record<string, unknown> = {};
          for (const [column, value] of Object.entries(companionData)) {
            normalizedWrittenCompanion[column] = isBlank(value) ? null : value;
          }
          const dataCompanionValues: Record<string, unknown> = {
            ...previousCompanionValues,
            ...normalizedWrittenCompanion,
          };

          // Whether the single stores this write's status per locale. True
          // only for a non-default-locale write on a status-bearing companion;
          // the default locale's status lives on the main row.
          const isPerLocaleStatusWrite =
            !!companion?.hasStatus &&
            writeLocale !== undefined &&
            writeLocale !== this.localization?.defaultLocale;
          // Does this single have any status concept at all (main-row status
          // or per-locale companion status)?
          const singleHasStatus =
            (singleMeta as { status?: boolean }).status === true ||
            companion?.hasStatus === true;
          // The status this write assigns: the patch's status (kept on
          // `updatePayload` even when the main column is left untouched for a
          // non-default locale) or the per-locale companion status. Undefined
          // for a content-only edit, which transitions nothing.
          const writtenStatus =
            (typeof (updatePayload as { status?: unknown }).status === "string"
              ? ((updatePayload as { status?: unknown }).status as string)
              : undefined) ?? companionStatus;
          // The status this write moves away from. For a per-locale write it
          // is this locale's committed companion `_status`; a non-default
          // locale with no companion row yet is unpublished ("draft"), NOT the
          // main row's status. Otherwise it is the main row's prior status.
          const previousLocaleStatus = isPerLocaleStatusWrite
            ? (previousCompanionStatus ?? "draft")
            : preRowMainStatus;
          // The status the write leaves this locale in: a content-only write
          // keeps the current status.
          const dataLocaleStatus = writtenStatus ?? previousLocaleStatus;

          // Whether this write genuinely stored per-locale component data.
          // Derived from the write INPUT (`attemptComponentFields`), not the
          // read-back doc: a scalar-only edit persists no component data, so it is
          // not mistaken for a localized component write. A non-localized
          // component written at a locale is the narrower edge this shares
          // with the version-capture gate.
          // A component write is per-locale only when a WRITTEN component's OWN
          // definition is localized. That is the exact gate the storage path
          // uses (`meta.localized !== true` keeps all of a component's data on
          // its shared main table), so it holds both ways: a non-localized
          // Single can embed a localized component (whose write DOES store
          // per-locale data), and a localized Single can embed a purely shared
          // one. Reading inner field types instead would over-tag a shared
          // component that merely carries text fields as locale-specific.
          let wroteLocalizedComponents = false;
          if (
            snapshotLocale !== undefined &&
            this.fieldGroupDataService &&
            this.localization !== undefined &&
            Object.keys(attemptComponentFields).length > 0
          ) {
            for (const writtenName of Object.keys(attemptComponentFields)) {
              // Found where the split above found it, inside a group with no name included.
              const fieldConfig = (
                addressableFields(
                  fieldConfigs
                ) as unknown as typeof fieldConfigs
              ).find(f => "name" in f && f.name === writtenName);
              if (!fieldConfig || !isFieldGroupField(fieldConfig)) continue;
              // The instances this write actually stored: a single-component
              // field yields one; a dynamic-zone field yields each written
              // `_componentType` block (only the blocks the write used).
              const instances = writtenComponentInstances(
                fieldConfig,
                attemptComponentFields[writtenName]
              );
              let anyLocalizedWrite = false;
              for (const { slug, data } of instances) {
                // A component stores per-locale data only when its OWN
                // definition is localized AND the write touches one of its
                // localized fields — its shared fields stay on the main
                // comp_* row for every locale. So a write that changes only a
                // localized component's shared fields is NOT per-locale.
                if (
                  !(await this.fieldGroupDataService.isComponentLocalized(
                    slug,
                    tx.getDrizzle()
                  ))
                ) {
                  continue;
                }
                const componentFields =
                  (await this.fieldGroupDataService.getComponentFields(
                    slug,
                    tx.getDrizzle()
                  )) ?? [];
                const localizedNames = resolveLocalizedFieldNames(
                  componentFields.map(cf => ({
                    type: cf.type,
                    name: "name" in cf && cf.name ? cf.name : "",
                    // A contributed declaration is open, so `localized` is
                    // only usable when it really is the flag it names.
                    localized:
                      "localized" in cf && typeof cf.localized === "boolean"
                        ? cf.localized
                        : undefined,
                  })),
                  true
                );
                if (localizedNames.some(name => data[name] !== undefined)) {
                  anyLocalizedWrite = true;
                  break;
                }
              }
              if (anyLocalizedWrite) {
                wroteLocalizedComponents = true;
                break;
              }
            }
          }
          // `locale` rides the event only when the write genuinely stored
          // per-locale data: it touched localized Single columns, set a
          // per-locale status, or wrote localized component data. A plain
          // non-localized Single (or a shared-field-only edit) gets none, so a
          // receiver can tell one language's write apart from another's.
          const eventLocale: string | null =
            Object.keys(companionData).length > 0 ||
            companionStatus !== undefined ||
            wroteLocalizedComponents
              ? (snapshotLocale ?? null)
              : null;
          // Only overlay a per-locale status onto the outbox docs for a
          // genuinely per-locale event — one that rides a `locale` or that
          // assigned a status. Otherwise leave the assembled MAIN-row status
          // in place so a non-locale-specific write (e.g. a shared-field edit
          // on a non-default locale with no companion row) does not report a
          // per-locale "draft" over a published main row. Applied symmetrically
          // to `previous` and `data` so the diff stays like-for-like.
          const overlayLocaleStatus =
            eventLocale != null || writtenStatus !== undefined;
          // For a shared/non-locale-specific event on a LOCALIZED single, the
          // payload represents the default view (a no-locale read resolves to
          // the default locale), so it must carry the default locale's
          // translations — not null them out (empty companion values) and not
          // the write locale's content (which would be unlabeled
          // locale-specific data). A shared-field write never touches any
          // localized column, so the default locale's translations are the
          // same before and after; a default-locale (or non-localized) write
          // already read them into `previousCompanionValues`, while a
          // non-default write locale needs them read explicitly.
          const defaultLocale = this.localization?.defaultLocale;
          let defaultViewCompanion: Record<string, unknown> = {};
          let defaultViewLocale: string | undefined;
          if (
            eventLocale == null &&
            companion &&
            companionPhysicallyExists &&
            defaultLocale !== undefined
          ) {
            defaultViewLocale = defaultLocale;
            defaultViewCompanion =
              writeLocale === defaultLocale
                ? previousCompanionValues
                : await readCompanionLocaleValues(
                    this.adapter,
                    tx,
                    companion,
                    existingDoc.id,
                    defaultLocale
                  );
          }

          // The locale the payload REPRESENTS. A locale-specific event reads
          // component subtrees at, and overlays translations for, the write
          // locale; a shared event on a localized single reads the default
          // view; a non-localized single has no locale.
          const payloadLocale = eventLocale ?? defaultViewLocale;

          // Resolve the FULL recording gate ONCE, before assembling any webhook
          // payload. Building the previous/next documents calls
          // populateComponentData (strict) — a per-component read that can throw
          // on a missing/stale component table — and expands the field tree, all
          // of which only ever feed recordMutationEvent. The choke point
          // re-checks the same gate, so for an opted-out Single, or one with no
          // endpoint and audit off, this assembly is pure waste and must not be
          // able to fail a scalar content write.
          const recordingEnabled = isOutboxRecordingActive("single", slug);
          // The documents are assembled for the activity trail too, whenever
          // it will record this save: it names the fields a save changed by
          // comparing them, as it does an entry's, and it records every save
          // by a person on every install. Assembled for webhooks alone, an
          // install with neither webhooks nor audit would compare a raw row
          // with nothing, and a component-only edit would read as no change.
          // The webhook payload below stays gated on `recordingEnabled`.
          const assembleDocuments = this.assemblesSaveDocuments(
            recordingEnabled,
            actorForWrite(options.actor ?? null, options.user),
            inTransactionHandlers.length > 0
          );

          const previousDoc =
            assembleDocuments && preRow
              ? {
                  ...(await buildSingleWebhookDoc(
                    this.fieldGroupDataService,
                    tx,
                    existingDoc.id,
                    singleMeta.tableName,
                    preRow,
                    fieldConfigs,
                    companion,
                    companionPhysicallyExists,
                    eventLocale != null
                      ? previousCompanionValues
                      : defaultViewCompanion,
                    payloadLocale,
                    overlayLocaleStatus ? previousLocaleStatus : undefined
                  )),
                  // The links its many-to-many fields held, read before this
                  // save replaces them, over the translations laid on it.
                  ...(await this.queryService.readManyToManyLinks({
                    executor: tx.getDrizzle<RelationshipDbExecutor>(),
                    sourceTable: singleMeta.tableName,
                    entryId: String(existingDoc.id),
                    fields: fieldConfigs,
                  })),
                }
              : null;

          // On a restore, read the CURRENT component subtrees before the save
          // below overwrites them, so the "Before restore" snapshot captured
          // with the version below holds the components the restore replaces.
          // Only for a restore into a versioned single; the common write path
          // never runs this read. Strict, so a real read failure fails the
          // write rather than snapshotting incomplete component data.
          let preRestoreComponents: Record<string, unknown> | undefined;
          if (options.sourceVersionNo != null && singleMeta.versions?.enabled) {
            // Mark the pre-restore snapshot as needed the moment this is a
            // versioned restore, independent of the component service: the
            // "Before restore" capture below is gated on this map existing, so
            // tying it to `fieldGroupDataService` would skip the whole snapshot
            // in a boot without that service and lose the replaced parent-row
            // content — the exact data loss this capture exists to prevent.
            // The component subtrees are read only when the service is present.
            preRestoreComponents = {};
            // The named component fields whose current subtrees the snapshot
            // must read before the restore overwrites them.
            // Inside a group with no name too, where the write stores them from this level.
            const preComponentFields = (
              addressableFields(fieldConfigs) as unknown as typeof fieldConfigs
            ).filter(
              (f): f is typeof f & { name: string } =>
                isFieldGroupField(f) && !!f.name
            );
            if (this.fieldGroupDataService && preComponentFields.length > 0) {
              try {
                const populated =
                  await this.fieldGroupDataService.populateComponentData({
                    entry: { id: existingDoc.id },
                    parentTable: singleMeta.tableName,
                    fields: fieldConfigs,
                    executor: tx.getDrizzle(),
                    // References only, like the post-write and collection reads:
                    // an expanded relationship/upload would store the whole
                    // related row where the component write path expects an id,
                    // so restoring this snapshot would fail persistence; it
                    // would also smuggle the target's fields past a redaction
                    // list built from this Single's tree alone.
                    depth: 0,
                    strict: true,
                    ...(snapshotLocale !== undefined
                      ? {
                          locale: snapshotLocale,
                          fallbackLocale: false as const,
                        }
                      : {}),
                  });
                for (const f of preComponentFields) {
                  if (populated[f.name] !== undefined) {
                    preRestoreComponents[f.name] = populated[f.name];
                  }
                }
              } catch (err) {
                // Wrap the raw driver error the same way the post-write
                // snapshot read does: an unwrapped database error would reach
                // the Single error fallback and ship the driver's own message
                // (table names, driver details) to the API caller instead of
                // the canonical internal-error response.
                throw NextlyError.internal({
                  cause: err instanceof Error ? err : undefined,
                  logContext: {
                    reason: "version-snapshot-single-prerestore-component-read",
                    slug,
                  },
                });
              }
            }
          }

          // Clone per attempt: saveComponentDataInTransaction mutates the data
          // in place (hashing passwords, assigning ids), so a conflict retry
          // must start from the user's original values, and the snapshot below
          // uses this post-save copy (ids populated) rather than the raw input.
          const attemptComponentData = structuredClone(attemptComponentFields);

          // 9.5. Save component field data to separate comp_{slug} tables. The
          // write locale is threaded so an embedded localized component stores
          // its translatable fields to the companion for this language. A held
          // edit writes no component rows; its values are judged below, once
          // they are merged into the draft the publish would write.
          const componentParentId = existingDoc.id;
          const componentWrite = (data: Record<string, unknown>) => ({
            parentId: componentParentId,
            parentTable: singleMeta.tableName,
            fields: fieldConfigs,
            data,
            locale: options.locale,
            // A held change published in one language: a new instance keeps
            // the id the change gave it where it is free, so a language
            // published later finds its held text under it.
            ...publishedChangeIds(promotedDraft),
            // A component instance is validated by its own pass inside the
            // field-group service, so the request has to travel with it for a
            // field rule nested in a field group to see the same `user` a
            // top-level field rule sees.
            req: options.user ? { user: options.user } : {},
            // Who the write is made as, for each instance's own field rules:
            // the caller and trust the Single's own fields are judged with,
            // a visitor by the same Public role as the Single's gate.
            access: fieldGroupWriteAccessOf(options, this.fieldRuleVisitor),
            // A version restore writes the row ids the version holds, inside instances as on the
            // Single's own rows: never refused for one (`restorePolicyOf`).
            malformedIds: restorePolicyOf(options.sourceVersionNo),
            heldRowIds,
            preMigrationCompanions,
            // The Single's write, on its transaction, so a field inside an
            // instance that reads the library judges it as the Single's own.
            // Its language and top-level payload go with it, so such a field
            // reads the same language's stored values and sees the save's
            // status as the Single's own fields do.
            write: {
              ...storedFieldRead.entryWriteContext({
                kind: "single",
                slug,
                ...(writeLocale === undefined ? {} : { locale: writeLocale }),
                connection: {
                  db: tx,
                  executor: tx.getDrizzle(),
                  defaultLocale: this.localization?.defaultLocale ?? null,
                },
              }),
              // As written: the field groups were lifted out of it before.
              // A copy of its own, as the save prepares instances in place.
              payload: detachData({
                ...currentData,
                ...attemptComponentFields,
              }),
            },
          });
          if (
            !holdEdit &&
            this.fieldGroupDataService &&
            Object.keys(attemptComponentData).length > 0
          ) {
            await this.fieldGroupDataService.saveComponentDataInTransaction(
              tx,
              componentWrite(attemptComponentData)
            );
          }

          // 9.55. Each many-to-many field's junction rows, replaced with the
          // links the save sends, on this transaction, so a failure rolls the
          // save back. Named from the Single's table, as its create made them.
          // A held edit writes none, as it writes no component rows.
          //
          // The links the junctions hold once it has, `savedLinks`, are put on
          // each document the save hands on: the written row, which its field
          // hooks get, and its event and version, after their translations are
          // laid over them, since a translated field has no column there either.
          let savedLinks: Record<string, string[]> = {};
          if (!holdEdit) {
            await this.queryService.replaceManyToManyLinks({
              executor: tx.getDrizzle<RelationshipDbExecutor>(),
              sourceTable: singleMeta.tableName,
              entryId: String(existingDoc.id),
              fields: fieldConfigs,
              links: manyToManyLinks,
            });
            savedLinks = await this.queryService.readManyToManyLinks({
              executor: tx.getDrizzle<RelationshipDbExecutor>(),
              sourceTable: singleMeta.tableName,
              entryId: String(existingDoc.id),
              fields: fieldConfigs,
            });
            if (Object.keys(savedLinks).length > 0) {
              rows[0] = { ...rows[0], ...savedLinks };
            }
          }

          // 9.6. i18n: upsert the companion row for the write locale in the SAME
          // transaction, stamping the per-locale `_status`. Fires even when only
          // status changed (companionData empty) so a per-locale unpublish still
          // updates `_status`. Then merge the written values back onto the
          // returned row so the PATCH response and afterChange/afterUpdate hooks
          // see the just-saved translation (the main row omits these columns).
          // Gated on the companion actually being there. The default-locale fallback leaves the
          // translatable values on main, so `companionData` is empty — but a payload carrying a
          // status still reaches here, and upserting `_status` into a table that does not exist
          // fails inside the transaction and rolls back the very write the fallback exists to
          // let through.
          // Whether the promoted locale already HAS a row decides what the
          // promotion may do with it. Read before the upsert, since the
          // upsert is what would change the answer. `readCompanionLocaleStatusAll`
          // keys by locale, so membership is the existence test.
          const promotedLocaleRowExists =
            sweepAllLocales &&
            promotedDraft &&
            companion &&
            companionPhysicallyExists &&
            writeLocale !== undefined
              ? // The wildcard transaction already read every locale's status
                // above, before any companion write, so the map answers this
                // without a second round trip while the row lock is held.
                // It is only populated when the companion carries `_status`;
                // without one, ask the canonical probe.
                companion.hasStatus
                ? priorStatuses.has(writeLocale)
                : await companionRowExists(
                    tx.getDrizzle<Parameters<typeof companionRowExists>[0]>(),
                    companion.table,
                    existingDoc.id,
                    writeLocale,
                    cachedCompanionReadiness(
                      this.adapter,
                      companion.companionTableName
                    )
                  )
              : false;

          if (
            // A held edit writes no companion row: the translation stored
            // there IS live content, so writing it would publish the
            // translated half of a change whose rest is still pending.
            !holdEdit &&
            // A wildcard does not manufacture a translation: the sweep moves
            // rows that exist rather than inventing a default-language row
            // for a document that has none. A PROMOTED draft is the one thing
            // that is not invention — an author wrote those values and this
            // write is publishing them — so it carries its own permission to
            // land. Without the exception the promotion below still consumes
            // the draft, and the edit reaches no read path at all.
            (!sweepAllLocales ||
              (promotedDraft &&
                // An EXISTING row takes its authored write unconditionally,
                // clears included: refusing one leaves the old translation
                // live while the promotion deletes the draft that asked for
                // it. An ABSENT row is only brought into being by content
                // that is genuinely translated, which `isBlank` defines —
                // an empty string means "not translated" under it.
                (promotedLocaleRowExists ||
                  Object.values(companionData).some(v => !isBlank(v))))) &&
            companion &&
            companionPhysicallyExists &&
            writeLocale !== undefined &&
            (Object.keys(companionData).length > 0 ||
              companionStatus !== undefined ||
              // A write of a top-level component's text alone puts nothing on
              // the translation row, but where its values came from is still
              // recorded, in this language.
              (attemptComponentData !== undefined &&
                Object.keys(attemptComponentData).length > 0))
          ) {
            // Whether the save writes the language's row at all: a value or
            // the language's status. A save of a top-level component's text
            // alone puts nothing on the translation row, so it claims no
            // version of it — a stale one is nobody's to refuse, the row's
            // counter moves for nothing — and invents no row there: a bare
            // one would claim a translation nobody made. Its provenance is
            // recorded all the same, below.
            const writesLanguageRow =
              Object.keys(companionData).length > 0 ||
              companionStatus !== undefined;
            let claimed = false;
            if (writesLanguageRow) {
              // The language's version, judged by the save's first write of
              // its row: a refusal here rolls the whole save back.
              const judged = await refuseIfLanguageMoved(
                tx,
                this.adapter.dialect,
                versionCheck,
                {
                  table: singleMeta.tableName,
                  id: existingDoc.id,
                  languagesTable: companion.companionTableName,
                  judged: judgedLocale,
                  written: writeLocale,
                },
                savedBy,
                staleWrite
              );
              claimed = judged.claimed;
              // Set only for an overwrite of the language this save judges.
              languageBefore = judged.before;
              await recordSingleUnrecordedBehind(this.provenanceDeps, tx, {
                slug,
                entryId: existingDoc.id,
                locale: writeLocale,
                values: companionData,
                localizedFields: shapedRefs,
                languagesTable: companion.companionTableName,
                companionTable: companion.table,
              });
              await writeCompanionValues({
                tx,
                dialect: this.adapter.dialect,
                companionTableName: companion.companionTableName,
                entryId: existingDoc.id,
                locale: writeLocale,
                values: companionData,
                status: companionStatus,
                savedBy,
                revisionClaimed: claimed,
              });
            }
            // Where the values came from, beside them: a publish of the
            // language's held draft moves the draft's own record live.
            await recordSingleProvenance(this.provenanceDeps, tx, {
              slug,
              entryId: existingDoc.id,
              locale: writeLocale,
              values: companionData,
              // A container's overlay is recorded with the structure the
              // write put on the main row.
              structures: mainPayload,
              localizedFields: shapedRefs,
              languagesTable: companion.companionTableName,
              companionTable: companion.table,
              // The row's revision as this save read it, before it moved it:
              // what a copy is judged against where the languages keep no
              // counters of their own.
              ownRevision: ownRevisionOf(preRow),
              savedBy,
              claims: provenanceClaims,
              promotesDraft: promotedDraft,
              // The component data as the component write left it: instances
              // it created carry the ids their text's paths are kept under.
              componentWrite: {
                data: attemptComponentData,
                fields: fieldConfigs,
              },
              parentTable: singleMeta.tableName,
            });
            const row = rows[0] as Record<string, unknown>;
            for (const f of shapedRefs) {
              if (
                Object.prototype.hasOwnProperty.call(companionData, f.column)
              ) {
                // A shared structure's column holds this language's overlay:
                // the row reads its structure filled from it.
                row[f.column] = f.sharedStructure
                  ? assembleStoredValue(
                      row[f.column],
                      [companionData[f.column]],
                      f.sharedStructure
                    )
                  : companionData[f.column];
              }
            }
          } else if (
            // A Single whose only text is its top-level components' has no
            // translation table to write, yet the component save above put
            // that text down in the request's language: where it came from is
            // recorded all the same, as the arm above records it.
            !holdEdit &&
            this.localization &&
            (!sweepAllLocales || promotedDraft) &&
            !(
              companion &&
              companionPhysicallyExists &&
              writeLocale !== undefined
            ) &&
            Object.keys(attemptComponentData).length > 0
          ) {
            await recordSingleProvenance(this.provenanceDeps, tx, {
              slug,
              entryId: existingDoc.id,
              locale: resolveRequestedLocale(this.localization, options.locale),
              values: {},
              localizedFields: [],
              // The row's revision as this save read it, before it moved it:
              // the only counter a copy can be judged against, where there is
              // no translation table to read one from.
              ownRevision: ownRevisionOf(preRow),
              savedBy,
              claims: provenanceClaims,
              promotesDraft: promotedDraft,
              componentWrite: {
                data: attemptComponentData,
                fields: fieldConfigs,
              },
              parentTable: singleMeta.tableName,
            });
          }

          // A repeater's rows removed from its one structure take their
          // translations with them, in every language, on this transaction.
          if (!holdEdit && companion && companionPhysicallyExists) {
            // By the refs the write was split by, a component placed in a
            // container read with its fields, so a removed instance's text
            // goes too.
            await dropRemovedRowsText(this.provenanceDeps, tx, {
              slug,
              entryId: existingDoc.id,
              companion,
              written: sharedStructuresIn(mainPayload, shapedRefs),
              // The row as this transaction read it just before the write (the
              // earlier read where it found none), not the read before the
              // transaction began: a component instance that changed type since
              // loses its text in the other languages, judged against the row
              // the write replaced.
              before: preRow ?? existingDoc,
              writtenLocales: writeLocale === undefined ? [] : [writeLocale],
            });
          }

          // {@link EVERY_LOCALE}: carry the lifecycle to the languages the
          // write above did not name.
          //
          // The write above reaches ONE companion row. Without this a
          // scheduled takedown of a localized Single would leave every
          // translation of it live — the same defect the collection path
          // carried, and it has to be closed in both places because a release
          // member holds either kind.
          //
          // Same transaction as the main-row write, and an UPDATE rather than
          // an upsert: a language with no companion row has no translation,
          // and creating one to mark it published would invent the row whose
          // absence is the record that it was never translated.
          if (
            sweepAllLocales &&
            !holdEdit &&
            companion &&
            companionPhysicallyExists &&
            companion.hasStatus &&
            companionStatus !== undefined
          ) {
            await tx.update(
              companion.companionTableName,
              {
                [COMPANION_STATUS_COLUMN]: companionStatus,
                // Each translation row moved is a save of that language.
                ...translationRevisionBumpColumns(
                  savedBy,
                  this.adapter.dialect
                ),
              },
              {
                and: [
                  {
                    column: COMPANION_PARENT_COLUMN,
                    op: "=",
                    value: existingDoc.id,
                  },
                ],
              }
            );
          }
          // Each language this save puts live may leave others behind, even
          // where no text moved with it: its translators hear of it once this
          // commits.
          await this.settleEveryLanguagePublished({
            meta: singleMeta,
            held: holdEdit,
            everyLanguage: sweepAllLocales,
            languageStatus: companionStatus,
            mainStatus: mainStatusWritten,
            priorMainStatus: preRowMainStatus,
            priorStatuses,
            slug,
            documentId: String(existingDoc.id),
            savedBy,
          });

          // Capture a version snapshot atomically with the write when the single
          // opts into versioning. Singles have no many-to-many fields; the
          // updated parent row (top-level keys camelCased to the read shape) plus
          // A promoted pending change is consumed: its content is now live,
          // and leaving the row would re-apply it on the next publish.
          if (promotedDraft) {
            const promotedRef = {
              scopeKind: "single" as const,
              scopeSlug: slug,
              entryId: existingDoc.id,
            };
            const promotedRepo = new VersionsRepository(tx);
            await promotedRepo.deleteWorkingDraft(
              promotedRef,
              singleDraftLocale
            );
            // Its base goes with it, so retention may let that version go.
            await releaseSharedBase(tx, promotedRef, singleDraftLocale ?? null);
            // Kept by part, a language's publish carried the shared draft
            // with it, so the shared draft goes too.
            if (draftsKeptByPart() && typeof singleDraftLocale === "string") {
              await promotedRepo.deleteWorkingDraft(
                promotedRef,
                SHARED_DRAFT_SLOT
              );
            }
          }

          // Store the pending edit as this Single's working draft for the
          // language being written. Accumulated onto the draft already there
          // rather than re-derived from the stored document: a second
          // status-less save of different fields would otherwise rebuild from
          // live content and silently revert the first pending edit.
          // The pending draft a held edit stored, and the one it replaced when
          // it accumulated onto a draft already there, for the in-transaction
          // phase below; undefined for a write to the live row.
          let heldDocument: Record<string, unknown> | undefined;
          let priorHeldDocument: Record<string, unknown> | undefined;
          if (holdEdit) {
            const draftRepo = new VersionsRepository(tx);
            const draftRef = {
              scopeKind: "single" as const,
              scopeSlug: slug,
              entryId: existingDoc.id,
            };
            // Component values live in tables of their own and are not on the
            // row, so the live document the first held save builds on reads
            // them in, tagged as every snapshot and a collection's draft hold
            // them. A later save builds on the draft, which already has them.
            const componentResolver = (componentSlug: string) =>
              singleComponentSchemas?.get(componentSlug)?.fields;
            const liveComponents = () =>
              readComponentSubtrees({
                fieldGroupDataService: this.fieldGroupDataService,
                tx,
                // The draft's own key: the Single's id, read before this
                // closure, where it is known to exist.
                entryId: draftRef.entryId,
                parentTable: singleMeta.tableName,
                fieldConfigs,
                locale: options.locale,
                reason: "working-draft-single-component-read",
                logContext: { slug },
                onReadFailure: err =>
                  this.logger.error(
                    "Working draft: failed to read single components; failing the save instead of holding an incomplete draft",
                    {
                      slug,
                      error: err instanceof Error ? err.message : String(err),
                    }
                  ),
              });
            // The live document a held save builds on, with the language's
            // stored translations and its components read in.
            const liveDocument = async (): Promise<
              Record<string, unknown>
            > => ({
              ...convertTimestampsToCamelCase({
                ...(existingDoc as Record<string, unknown>),
              }),
              // The language's stored translations: the main row holds
              // none, so without them the draft (and its version) would
              // lack every translation this save did not touch.
              ...(companion
                ? Object.fromEntries(
                    companion.localizedFields.flatMap(f =>
                      Object.prototype.hasOwnProperty.call(
                        previousCompanionValues,
                        f.column
                      )
                        ? [[f.name, previousCompanionValues[f.column]]]
                        : []
                    )
                  )
                : {}),
              ...tagComponentTypes(
                await liveComponents(),
                fieldConfigs,
                componentResolver
              ),
            });
            // Under per-language storage the pending change is kept by part:
            // the shared draft and this language's, read as the one document
            // they describe over the live one, so the save accumulates onto
            // both and is split back into them when stored (`part-drafts`).
            const singleParts =
              draftsKeptByPart() && typeof singleDraftLocale === "string"
                ? await findPartDrafts(draftRepo, draftRef, singleDraftLocale)
                : undefined;
            // Which part each key belongs to, read once for the document the
            // drafts describe and for how this save is split back into them.
            const heldKeys = await partKeysOf(fieldConfigs, {
              executor: tx.getDrizzle(),
            });
            const existingDraft = singleParts
              ? holdsPendingChange(singleParts)
                ? await (async () => {
                    const live = await liveDocument();
                    return {
                      snapshot: combinedDraft(live, singleParts, {
                        keys: heldKeys,
                        live,
                      }),
                    };
                  })()
                : undefined
              : await draftRepo.findWorkingDraft(draftRef, singleDraftLocale);
            // The row ids the change this save is kept beside holds, its instances' included: the
            // system's, so a row sent back under one is never refused as its writer's, though live
            // has since dropped it; its component values are judged with them too (`componentWrite`).
            heldRowIds = existingDraft
              ? heldRowIdsOf(
                  snapshotRecord(existingDraft.snapshot),
                  fieldConfigs,
                  componentSlug =>
                    singleComponentSchemas?.get(componentSlug)?.fields
                )
              : undefined;
            settleDeferredRowIds(deferredRowIds, heldRowIds);
            // A held edit leaves the live row's content alone, but it is a
            // change another editor must not overwrite unseen: the counter
            // and the changer move, and `updated_at` stays the live one's.
            // Moved only once the save's row ids are judged, so a refused save
            // moves nothing, a caller's transaction that goes on included.
            await bumpDocumentRevision(
              tx,
              singleMeta.tableName,
              { id: existingDoc.id },
              savedBy
            );
            // In read shape whichever it comes from: the save is compared with
            // it, and a JSON-backed field read from the row (or held as text
            // by a draft stored before drafts held the read shape) would
            // differ from the parsed value of an unchanged save.
            const base = this.queryService.deserializeJsonFields(
              (existingDraft
                ? existingDraft.snapshot
                : await liveDocument()) as SingleDocument,
              singleMeta.fields
            ) as Record<string, unknown>;
            // The base is the READ shape (field names); `mainPayload` is the
            // WRITE shape (columns). Spreading one onto the other put both
            // spellings of every edited field in the snapshot — the live value
            // under `siteName` and the pending one under `site_name` — so which
            // value a consumer saw depended on which spelling it asked for.
            // The promote read the column and shipped the edit; anything
            // reading by field name got the stale live value.
            //
            // Mapped through the declared fields rather than camel-cased
            // wholesale, for the reason the version capture below gives: a
            // field genuinely named `site_title` must keep its own spelling.
            // A component nested in a group or repeater rides in that
            // container's value, so the component tagging below never reaches
            // it. It is recorded with its type as a captured version records
            // it, so a restore after its field is pointed at another
            // component can tell which schema the value belonged to. The live
            // document a first held save builds on is recorded whole, the
            // untouched containers included; a type a draft already recorded
            // is kept, or a save after a retarget would rewrite it to the new
            // component's. Both sides compare from the same base, so an
            // unchanged save records no version.
            const recordNested = (document: Record<string, unknown>) =>
              tagNestedComponentTypes(
                document,
                fieldConfigs,
                componentResolver
              ) as Record<string, unknown>;
            const replaces = existingDraft ? base : recordNested(base);
            let pending: Record<string, unknown> = { ...replaces };
            // The fields this save supplies, as opposed to those carried over
            // from the draft or the live document it builds on: an edit to a
            // field inside a group with no name is held here like one beside
            // the group.
            const suppliedFieldNames = fieldsWrittenIn(singleMeta.fields, [
              mainPayload,
            ]);
            for (const name of suppliedFieldNames) {
              pending[name] = (mainPayload as Record<string, unknown>)[
                toSnakeCase(name)
              ];
            }
            // The system columns the loop above does not declare — status and
            // the timestamps — still ride along at the read shape.
            const systemPatch = convertTimestampsToCamelCase({
              ...(mainPayload as Record<string, unknown>),
            });
            for (const key of ["status", ...SYSTEM_TIMESTAMP_KEYS]) {
              if (Object.prototype.hasOwnProperty.call(systemPatch, key)) {
                pending[key] = systemPatch[key];
              }
            }
            // A localized Single keeps its translatable values on the
            // companion row, so this write's translated values reach the
            // snapshot only by being overlaid here — keyed by field name to
            // match the read shape, as the version capture does.
            if (companion) {
              for (const f of shapedRefs) {
                if (
                  Object.prototype.hasOwnProperty.call(companionData, f.column)
                ) {
                  // A shared structure's column holds this language's text
                  // alone: laid on the structure the main payload carries.
                  pending[f.name] = f.sharedStructure
                    ? assembleStoredValue(
                        pending[f.name],
                        [companionData[f.column]],
                        f.sharedStructure
                      )
                    : companionData[f.column];
                  suppliedFieldNames.add(f.name);
                }
              }
            }
            // The draft holds the read shape throughout. `mainPayload` carries
            // JSON-backed fields (groups, repeaters, json) serialized for the
            // column, so they are parsed back here; a draft holding the string
            // would restore as a string, which validation refuses. The parse
            // walks declared fields only; the draft's id comes from its base.
            pending = this.queryService.deserializeJsonFields(
              pending as SingleDocument,
              singleMeta.fields
            );
            // This save's component values, tagged as the draft holds them and
            // merged sub-field by sub-field: a save carries only the
            // sub-fields it changed. Without this the edit was never stored
            // anywhere while held, and the publish shipped the old values.
            if (Object.keys(attemptComponentFields).length > 0) {
              pending = mergeComponentPatches(
                pending,
                tagComponentTypes(
                  attemptComponentFields,
                  fieldConfigs,
                  componentResolver
                ),
                fieldConfigs,
                singleComponentSchemas
              );
            }
            // A new field-group instance nobody filled in is left out of the held change, in both
            // layouts, before anything else reads it: nothing of it is recorded, judged or
            // published.
            pending = await withoutUntouchedNewInstances(pending, {
              fields: fieldConfigs,
              replaces,
              live: existingDraft ? liveDocument : undefined,
              // Kept by part, another language holding a change may hold text on a held
              // instance.
              othersMayHoldText: async () =>
                singleParts !== undefined &&
                (await draftRepo.listWorkingDraftLocales(draftRef)).some(
                  locale =>
                    locale !== SHARED_DRAFT_SLOT && locale !== singleDraftLocale
                ),
              fieldsOf: componentResolver,
              // The instance write's own answer, with this held write's caller, language and
              // context (`componentWrite`): the names it leaves absent.
              judgeAbsent: async candidates => {
                const absent = new Set<string>();
                await this.fieldGroupDataService?.validateComponentDataInTransaction(
                  tx,
                  {
                    ...componentWrite(
                      stripSingleComponentTags(
                        candidates,
                        fieldConfigs,
                        componentResolver
                      )
                    ),
                    absent,
                  }
                );
                return absent;
              },
            });
            // Kept by part, each field-group list instance the save holds is
            // named by an id as soon as the held document is whole: before its
            // field rules judge it, as an entry's held save judges the document
            // with its ids, and before it is recorded, answered or split, so
            // its text is kept by that id in every copy. One instance of a field group held with no
            // id takes the id of the one the save replaced, where it is that instance, as below.
            if (singleParts) {
              pending = withRowIds(
                pending,
                fieldConfigs,
                undefined,
                replaces,
                // Saved again, the held change's instances are also matched to the live ones, as
                // its publish pairs them.
                existingDraft ? await liveDocument() : replaces
              );
            }
            // Every value the writer may not change inside a container, kept
            // as this draft's predecessor holds it: the pass before this
            // transaction kept it as it is live, which would undo what
            // somebody who may change it has waiting there.
            await keepDeniedInDraft({
              draft: pending,
              replaces,
              names: [...suppliedFieldNames],
              // Each instance told by its field, as the publish's save judges it.
              definitions: shapeDefinitionsIn(fieldConfigs, componentResolver),
              putBack: existingDraft && {
                live: storedForAccess,
                paths: storedPaths,
                values: storedValues,
              },
              judged: judgesStoredValues(
                { kind: "single", slug },
                fieldConfigs,
                singleWriteAccess.overrideAccess
              ),
              applyRules: (document, entry) =>
                applyFieldWriteAccess({
                  kind: "single",
                  slug,
                  data: document,
                  operation: "update",
                  user: options.user,
                  authenticatedScope: options.authenticatedScope,
                  overrideAccess: options.overrideAccess,
                  id: documentId,
                  // Inside the write's transaction.
                  grants: callerAccessGrants(
                    options.user,
                    options.authenticatedScope,
                    tx.getDrizzle(),
                    this.fieldRuleVisitor
                  ),
                  entry,
                }),
            });
            // The held field-group values, judged by their own rules before
            // anything is recorded, each denied one kept at what this draft
            // replaces: no save judges a held instance, and a later
            // publisher allowed to write a value would otherwise promote one
            // its author was not.
            await keepDeniedFieldGroupsInDraft({
              draft: pending,
              replaces,
              putBack,
              // What the publish writes over, which tells a stored instance from a new one.
              live: await liveDocument(),
              // The field groups the save wrote, and the containers it
              // wrote whole, which can hold field groups inline.
              names: [
                ...Object.keys(attemptComponentFields),
                ...suppliedFieldNames,
              ],
              fields: fieldConfigs,
              fieldGroupFields: { get: componentResolver },
              access: {
                // The visitor's loader too, kept with the grants below.
                ...fieldGroupWriteAccessOf(options, this.fieldRuleVisitor),
                // Inside the write's transaction.
                grants: callerAccessGrants(
                  options.user,
                  options.authenticatedScope,
                  tx.getDrizzle(),
                  this.fieldRuleVisitor
                ),
              },
              // What a stored instance holds in each language: a held draft
              // writes no translation, so another language's values are the
              // live rows'.
              storedIn: {
                locales: storedLocales,
                read: locale => storedFieldGroupsIn(locale, tx.getDrizzle()),
              },
            });
            // The held component values are judged as the publish would
            // judge them: merged into the draft, since a save carries only the
            // sub-fields it changed, and without the type tags the draft
            // holds, which no ordinary write shows a validator. Judged by the
            // pass the component write runs, so a value the publish would
            // refuse is refused now, with the same issues, before any draft or
            // version is recorded.
            if (
              this.fieldGroupDataService &&
              Object.keys(attemptComponentFields).length > 0
            ) {
              // A field group placed directly in an instance that the write leaves absent is left
              // out of the held change too, so it goes live as the direct write stores it.
              const nestedAbsent = new Set<string>();
              await this.fieldGroupDataService.validateComponentDataInTransaction(
                tx,
                {
                  ...componentWrite(
                    stripSingleComponentTags(
                      // Each one instance as the save sent it: an id the held change gave it is
                      // not the writer's.
                      judgedAsTheWriterSentIt(
                        Object.fromEntries(
                          Object.keys(attemptComponentFields).map(name => [
                            name,
                            pending[name],
                          ])
                        ),
                        attemptComponentFields,
                        fieldConfigs
                      ),
                      fieldConfigs,
                      componentResolver
                    )
                  ),
                  absent: nestedAbsent,
                }
              );
              leaveOutAbsentNested(pending, nestedAbsent);
            }
            // Where the held values came from, recorded as the language's
            // draft: what is live keeps its own record until a publish. A held
            // edit of a top-level component's text alone, on a Single with or
            // without a translation table, is recorded the same way.
            // Recorded after the judgment above, and from the draft it leaves:
            // a value a rule kept at what the draft replaces is recorded as
            // what the draft holds, never as what was sent.
            if (
              typeof singleDraftLocale === "string" &&
              ((companion && Object.keys(companionData).length > 0) ||
                Object.keys(attemptComponentData).length > 0)
            ) {
              await recordSingleProvenance(this.provenanceDeps, tx, {
                slug,
                entryId: existingDoc.id,
                locale: singleDraftLocale,
                values: companionData,
                // The held structure, as the held write split it.
                structures: mainPayload,
                localizedFields: shapedRefs,
                languagesTable: companion?.companionTableName,
                companionTable: companion?.table,
                // The row's revision as this save read it, before it moved it:
                // what a copy is judged against where the languages keep no
                // counters of their own.
                ownRevision: ownRevisionOf(preRow),
                savedBy,
                claims: provenanceClaims,
                partState: "draft",
                // The held edit writes no component rows, so its values are
                // the draft's, judged above, with the tags the draft holds
                // stripped as the validation's were; the draft's records move
                // live on publish.
                componentWrite: {
                  data: stripSingleComponentTags(
                    Object.fromEntries(
                      Object.keys(attemptComponentFields).map(name => [
                        name,
                        pending[name],
                      ])
                    ),
                    fieldConfigs,
                    componentResolver
                  ),
                  fields: fieldConfigs,
                  // The patch's own component values, beside the draft's the
                  // data holds: a claim the save gives a component reaches
                  // only the texts its patch writes, never ones the merge
                  // carries over from the draft.
                  given: stripSingleComponentTags(
                    Object.fromEntries(
                      Object.keys(attemptComponentFields).map(name => [
                        name,
                        attemptComponentFields[name],
                      ])
                    ),
                    fieldConfigs,
                    componentResolver
                  ),
                },
                parentTable: singleMeta.tableName,
              });
            }
            // This save's own container values, recorded the same way.
            for (const name of suppliedFieldNames) {
              if (Object.prototype.hasOwnProperty.call(pending, name)) {
                pending[name] = recordNested({ [name]: pending[name] })[name];
              }
            }
            // A language's change records its base when it begins: the
            // version whose shared values are the live ones it began from. A
            // later save keeps it, so saving again never makes an old shared
            // value current. Recorded before the save's own capture, whose
            // retention pass then keeps it.
            // Kept by part, the change begins when its language's draft does:
            // that draft keeps a copy of a translated component's shared
            // parts, judged against this base when it is published. Recorded for
            // a Single without translations too: publishing every language at
            // once judges its changes against it.
            const begins = singleParts
              ? singleParts.language === undefined
              : !existingDraft;
            if (begins && companion) {
              // A held save has written nothing live, so the live document
              // read here is the one the change began from.
              const { live, shared, views } = await this.liveSharedDocument(
                tx,
                singleMeta,
                existingDoc.id,
                companion,
                singleDraftLocale ?? null
              );
              await recordSharedBase(tx, {
                ref: draftRef,
                locale: singleDraftLocale ?? null,
                shared,
                live,
                views,
                // A Single no kept version holds is recorded as it is live,
                // whole, before the change that begins over it.
                recordLive: async () =>
                  captureLiveVersion(tx, this.versionCapture, {
                    ref: draftRef,
                    locale: singleDraftLocale ?? null,
                    contentStatus: previousLocaleStatus,
                    parts: await this.storedVersionParts(tx, singleMeta, {
                      row: preRow as Record<string, unknown>,
                      companion,
                      translations: previousCompanionValues,
                      status: previousLocaleStatus,
                      components: await liveComponents(),
                      componentFields: componentResolver,
                    }),
                  }),
              });
            }
            // The keys this save set, and which part each belongs to, read
            // once for the parts its version records and the store that
            // splits the document by part.
            const heldTouched = new Set([
              ...suppliedFieldNames,
              ...Object.keys(attemptComponentFields),
            ]);
            // Each field-group list instance the save holds is named by an id
            // before the save is recorded, answered or split, under either
            // storage layout (kept by part, it already was, above): a new
            // instance is held as the new row it is, so its publish pairs it
            // with no stored row.
            pending = withRowIds(pending, fieldConfigs, undefined, replaces);
            // The document before and after the save, which a structured
            // field's shares are judged by: one key holds structure and text.
            const heldValues = { before: replaces, after: pending };
            // The draft, and the save as a version of its own. A save that
            // changes nothing against what it replaces records no version.
            const { versionNo: draftVersionNo } = await storeDraftSave(
              tx,
              this.versionCapture,
              {
                ref: draftRef,
                locale: singleDraftLocale,
                // A Single without languages that carries a component records
                // the save under the language that component was read in,
                // empty or not, as its other saves are
                // (`carriesComponentValues`).
                versionLocale:
                  singleDraftLocale ??
                  (carriesComponentValues(fieldConfigs)
                    ? (snapshotLocale ?? null)
                    : null),
                snapshot: pending,
                replaces,
                createdBy: options.user?.id ?? null,
                sourceVersionNo: options.sourceVersionNo ?? null,
                // Recorded per field on the save's version, where still true.
                ...(options.restoredFrom
                  ? { restoredFrom: options.restoredFrom }
                  : {}),
                maxPerDoc: singleMeta.versions?.maxPerDoc,
                // The parts this save held values in: its language's, the
                // shared part's, or the one part of a Single without
                // languages.
                changedParts: partsWritten({
                  locale: singleDraftLocale ?? null,
                  touched: heldTouched,
                  keys: heldKeys,
                  values: heldValues,
                }),
                ...(singleParts && typeof singleDraftLocale === "string"
                  ? {
                      storeWorkingDraft: async (repo: VersionsRepository) =>
                        storePartDrafts(repo, {
                          ref: draftRef,
                          locale: singleDraftLocale,
                          document: pending,
                          before: replaces,
                          touched: heldTouched,
                          keys: heldKeys,
                          existing: singleParts,
                          createdBy: options.user?.id ?? null,
                        }),
                    }
                  : {}),
              }
            );
            heldDocument = pending;
            priorHeldDocument = existingDraft ? replaces : undefined;
            // Read over the live Single where the change is kept by part, so
            // its times are the live ones there, as the editor's read has them.
            const liveTimes = draftsKeptByPart()
              ? convertTimestampsToCamelCase({
                  ...(existingDoc as Record<string, unknown>),
                })
              : undefined;
            held.answer = this.heldAsRead(
              pending,
              singleMeta,
              singleComponentSchemas,
              liveTimes
            );
            await this.recordSingleSave(tx, slug, existingDoc.id, options, {
              locale: singleDraftLocale,
              toState: "draft",
              versionNo: draftVersionNo,
            });
          }

          // Which media items the Single uses now, from what this save
          // stored: its row, its translation and its field groups are all
          // written above. A held edit's media count once it is published.
          const { recordSingleMediaUsage } = await import(
            "./single-media-usage"
          );
          await recordSingleMediaUsage(tx, this.mediaUsageDeps(), {
            slug,
            rowId: existingDoc.id,
            tableName: singleMeta.tableName,
            fields: fieldConfigs,
            companion,
            heldDraft: holdEdit,
          });

          // component subtrees form the snapshot.
          const versionsConfig = singleMeta.versions;
          // A held edit was recorded above, as a draft version of the save;
          // this records the version of a write that changed the live Single.
          if (!holdEdit && versionsConfig?.enabled) {
            // Match the read shape: keep user field keys (field.name, which
            // may contain underscores like `site_title`) exactly, converting
            // only the timestamp columns — camel-casing every key would rewrite
            // those fields and diverge from a normal read.
            const parentRow = convertTimestampsToCamelCase({
              ...(rows[0] as Record<string, unknown>),
            });
            // i18n: a localized single's main row omits translatable columns
            // (split to the companion above), so overlay this locale's FULL
            // post-write translatable state onto the snapshot — otherwise the
            // version records blank translations. This write's own values
            // (`companionData`, serialized strings the JSON-parse pass below
            // normalizes) take precedence; every OTHER field of the write
            // locale falls back to its prior stored translation
            // (`previousCompanionValues`, already read shape). Without that
            // fallback a partial edit that touches only one field would drop
            // the locale's untouched translations from the snapshot and lose
            // them on restore. A prior value is carried whenever the read
            // returned the field AT ALL, null included: an untranslated field
            // is part of the locale's state, so recording it lets a restore
            // reset a field back to empty rather than leaving a later
            // translation standing. Keyed by field.name to match the read
            // shape; mirrors the collection capture, which reads back the full
            // write-locale companion.
            // Set when the fallback carries a REAL (non-null) prior translation
            // into the snapshot. That makes the snapshot locale-specific even
            // when this write touched only shared fields, so the locale tag
            // below must claim the locale — otherwise `restoreVersion` treats a
            // null-locale snapshot as shared-only and drops exactly these
            // recovered translations.
            let overlaidPriorTranslations = false;
            if (companion) {
              for (const f of shapedRefs) {
                if (
                  Object.prototype.hasOwnProperty.call(companionData, f.column)
                ) {
                  // A shared structure's column holds this language's
                  // overlay: the snapshot records the structure filled from it.
                  parentRow[f.name] = f.sharedStructure
                    ? assembleStoredValue(
                        parentRow[f.name],
                        [companionData[f.column]],
                        f.sharedStructure
                      )
                    : companionData[f.column];
                } else if (
                  Object.prototype.hasOwnProperty.call(
                    previousCompanionValues,
                    f.column
                  )
                ) {
                  const priorValue = previousCompanionValues[f.column];
                  parentRow[f.name] = priorValue;
                  // A phantom null (the locale has no companion row yet) is not
                  // a real translation and must not force the locale tag, or a
                  // shared-only write to an untranslated locale would claim that
                  // language from state that was never its own.
                  if (priorValue != null) overlaidPriorTranslations = true;
                }
              }
            }
            // First-write auto-create: the companion was seeded with the
            // localized field defaults for fields this update did not supply
            // (queryService.seedLocalizedDefaultsCompanion). Those values are
            // committed but absent from both `rows[0]` (main row omits
            // translatable columns) and `companionData` (only this write's
            // fields), so overlay them for any field this update did not write —
            // otherwise v1 omits persisted content and restoring it drops the
            // seeded defaults. This write's explicit values (overlaid above) win
            // over a default. Gated on the seed having actually run, so a
            // snapshot never records defaults the absent-companion seed skipped.
            //
            // The seed wrote ONLY to the DEFAULT-locale companion row, so these
            // defaults belong to the default-locale snapshot alone. Overlay them
            // only when this first write IS the default locale; a non-default
            // first write must not copy them in, or restoring it would
            // materialize the defaults as real translations in the wrong locale.
            // Gated on `didSeedCompanionDefaults` (set only when THIS
            // transaction inserted and seeded), never `autoCreated`: a request
            // that lost the auto-create race and adopted another writer's row
            // must not overlay schema defaults over that writer's real
            // translations.
            const isDefaultLocaleWrite =
              writeLocale === undefined ||
              writeLocale === this.localization?.defaultLocale;
            let seededDefaultsOverlaid = false;
            if (didSeedCompanionDefaults && companion && isDefaultLocaleWrite) {
              const writtenFieldNames = new Set(
                companion.localizedFields
                  .filter(f =>
                    Object.prototype.hasOwnProperty.call(
                      companionData,
                      f.column
                    )
                  )
                  .map(f => f.name)
              );
              for (const [name, value] of Object.entries(
                pendingLocalizedDefaults
              )) {
                if (!writtenFieldNames.has(name)) {
                  parentRow[name] = value;
                  seededDefaultsOverlaid = true;
                }
              }
            }
            // Redact and normalise before the snapshot is durable: a password
            // hash written into version history stays recoverable after the
            // password changes, and an unparsed JSON field restores wrongly.
            applyReadShape(
              parentRow,
              fieldConfigs,
              singleMeta.tableName,
              await passwordReachOf(
                fieldConfigs,
                this.fieldGroupDataService,
                tx.getDrizzle()
              )
            );
            // Read the component subtrees from the TRANSACTION (read-your-
            // writes, #226): the component save above just persisted them, so
            // the read returns the complete, read-shaped, password-stripped
            // subtrees with no in-memory overlay.
            const components = await readComponentSubtrees({
              fieldGroupDataService: this.fieldGroupDataService,
              tx,
              entryId: existingDoc.id,
              parentTable: singleMeta.tableName,
              fieldConfigs,
              // `snapshotLocale` is undefined when the Single itself is not
              // localized, but its embedded components can still be — and they
              // were saved with `options.locale` just above, so the snapshot
              // has to be read back the same way.
              locale: snapshotLocale,
              reason: "version-snapshot-single-component-read",
              logContext: { slug },
              onReadFailure: err =>
                this.logger.error(
                  "Version snapshot: failed to read single components; failing the write instead of capturing an incomplete snapshot",
                  {
                    slug,
                    error: err instanceof Error ? err.message : String(err),
                  }
                ),
            });
            groupsForHistory = components;
            // A component subtree read as the write locale is locale-specific
            // state too, so a component-only translation edit is not mistaken
            // for a shared-field write and left unrestorable.
            // Component schemas the snapshot's tagging needs, resolved once
            // so the walk itself stays synchronous.
            //
            // Read on the transaction's own connection: the registry lookup
            // would otherwise take a second pooled connection while this
            // write transaction still holds one, stalling a small pool.
            const snapshotComponentSchemas = this.fieldGroupDataService
              ? await resolveComponentFieldMap(fieldConfigs, slug =>
                  this.fieldGroupDataService!.getComponentFields(
                    slug,
                    tx.getDrizzle()
                  )
                )
              : new Map<string, (typeof fieldConfigs)[number][]>();
            const snapshotComponentResolver = (slug: string) =>
              snapshotComponentSchemas.get(slug);

            // On a restore, snapshot the single AS IT IS NOW — before this
            // write overwrites it — so a restore never destroys content
            // written while versioning was off (held in no version). Captured
            // just below the number the restore's own capture takes, which the
            // retention pass already protects as "the content the restore
            // replaced"; it runs no retention itself, so it never trims the
            // version being restored FROM. Built from the pre-write main row,
            // its prior translations, and the components read before the save,
            // tagged like every other snapshot.
            if (options.sourceVersionNo != null && preRestoreComponents) {
              await captureInTx(tx, this.versionCapture, {
                // An update: a save that changes nothing records nothing.
                onlyIfChanged: true,
                lifecycle: hasLifecycle(singleMeta),
                ref: {
                  scopeKind: "single",
                  scopeSlug: slug,
                  entryId: existingDoc.id,
                },
                contentStatus: previousLocaleStatus,
                parts: await this.storedVersionParts(tx, singleMeta, {
                  row: preRow as Record<string, unknown>,
                  companion,
                  translations: previousCompanionValues,
                  // Match the snapshot's own `status` field to the version's
                  // recorded status: for a per-locale write that status lives
                  // on the companion `_status`, so the pre-write main-row
                  // status would otherwise disagree with `contentStatus` and
                  // undoing this restore would publish content that was draft
                  // (or the reverse). A no-op for a default-locale or
                  // non-localized write, where `previousLocaleStatus` is
                  // already the main-row status.
                  ...(singleHasStatus ? { status: previousLocaleStatus } : {}),
                  components: preRestoreComponents,
                  componentFields: snapshotComponentResolver,
                }),
                createdBy: options.user?.id ?? null,
                // Labelled with a locale only when the prior state actually
                // held locale-specific values — see the post-write capture.
                locale:
                  Object.keys(previousCompanionValues).length > 0 ||
                  previousCompanionStatus !== null ||
                  carriesComponentValues(fieldConfigs)
                    ? (snapshotLocale ?? null)
                    : null,
                // The Single as it stood before the restore, which this
                // version writes nowhere: it changes no part.
                changedParts: NO_PART,
                label: BEFORE_RESTORE_LABEL,
              });
            }

            const capturedLocalizedComponents =
              snapshotLocale !== undefined &&
              carriesComponentValues(fieldConfigs);

            // Whether this snapshot holds locale-specific state and is therefore
            // tagged with `snapshotLocale`. Includes `overlaidPriorTranslations`
            // (a shared-field write that folded in a non-null translation) and
            // `previousCompanionRowExists` (the locale has a companion row even
            // if every translated value is currently blank) — so a shared-field
            // write at an already-translated locale is tagged and a restore
            // resets its fields, rather than the null-locale snapshot dropping
            // them. The status handling below stays in lockstep with the tag.
            const isLocaleSpecificSnapshot =
              Object.keys(companionData).length > 0 ||
              companionStatus !== undefined ||
              capturedLocalizedComponents ||
              seededDefaultsOverlaid ||
              overlaidPriorTranslations ||
              previousCompanionRowExists;
            // For a locale-specific snapshot of a status-bearing Single, the
            // status is the WRITE LOCALE's own (`dataLocaleStatus`), not the
            // main row's. A snapshot tagged a draft non-default locale that
            // carried the published main-row status would, on restore, publish
            // that translation. Overlay it onto the snapshot's parent row too so
            // its `status` field matches the recorded `contentStatus`.
            if (singleHasStatus && isLocaleSpecificSnapshot) {
              parentRow.status = dataLocaleStatus;
            }
            // Its many-to-many links, over the translations laid on it
            // (`savedLinks`).
            Object.assign(parentRow, savedLinks);

            const savedStatus =
              singleHasStatus && isLocaleSpecificSnapshot
                ? dataLocaleStatus
                : ((updatePayload as { status?: unknown }).status ??
                  companionStatus ??
                  (parentRow as { status?: unknown }).status);
            const savedLocale = isLocaleSpecificSnapshot
              ? (snapshotLocale ?? null)
              : null;
            const { versionNo } = await captureInTx(tx, this.versionCapture, {
              // An update: a save that changes nothing records nothing.
              onlyIfChanged: true,
              lifecycle: hasLifecycle(singleMeta),
              ref: {
                scopeKind: "single",
                scopeSlug: slug,
                entryId: existingDoc.id,
              },
              // A locale-specific snapshot records the write locale's own
              // status; otherwise prefer the written status, then the companion
              // `_status` for a per-locale change, then the row's.
              contentStatus: savedStatus,
              // Tagged for the snapshot alone: the same component values
              // feed the outbox event, whose payload is read shape.
              parts: {
                // A component inside a group or repeater rides in that
                // container's JSON on the row rather than appearing in the
                // components map — the same shape the collection capture
                // reaches through. `snapshotComponentResolver` supplies the
                // inner schemas so a component inside a component is reached
                // as well.
                parentRow: tagNestedComponentTypes(
                  parentRow,
                  fieldConfigs,
                  snapshotComponentResolver
                ) as Record<string, unknown>,
                components: tagComponentTypes(
                  components,
                  fieldConfigs,
                  snapshotComponentResolver
                ),
              },
              createdBy: options.user?.id ?? null,
              // Labelled with a locale only when locale-specific state was
              // actually captured. A localized Single routes every write
              // through `writeLocale`, including one touching only shared
              // fields on a locale with no companion row — that snapshot
              // holds no translations and keeps the MAIN row's status, so
              // calling it that locale's would let a restore publish a
              // language from state that was never its own.
              // `seededDefaultsOverlaid` forces the default-locale tag for a
              // shared-fields-only first write that seeded default-locale
              // translations: without it `companionData` is empty, the locale
              // resolves null, and a restore treats the snapshot as shared-only
              // and drops the seeded defaults. The overlay only runs on a
              // default-locale write, so `snapshotLocale` is the default locale.
              locale: savedLocale,
              sourceVersionNo: options.sourceVersionNo ?? null,
              // Recorded per field on the version, where still true of it.
              ...(options.restoredFrom
                ? { restoredFrom: options.restoredFrom }
                : {}),
              // Written in place: the language the snapshot is recorded in
              // where it wrote a translated value, a component or the
              // language's status, and the shared part where it wrote a
              // shared value. A pending change it put live is folded into
              // what it wrote, so the drafts' values count where the publish
              // carried them. A Single that keeps no translations of its own
              // stores its fields on the shared row; its components alone are
              // a language's.
              changedParts: partsWritten({
                locale: savedLocale,
                touched: new Set([
                  ...fieldsWrittenIn(singleMeta.fields, [
                    mainPayload,
                    companionData,
                  ]),
                  ...Object.keys(attemptComponentFields),
                ]),
                keys: await partKeysOf(fieldConfigs, {
                  translated: Boolean(companion),
                  executor: tx.getDrizzle(),
                }),
                // A structured field's structure and text are judged apart:
                // the Single as read before the write, and as written.
                values: {
                  before: existingDoc,
                  after: parentRow,
                },
                // The language's own status rides its translation row; the
                // Single's is the main row's, which a write in the default
                // language moves too, and which every language shows.
                statusWritten: companionStatus !== undefined,
                documentStatusWritten: Object.prototype.hasOwnProperty.call(
                  mainPayload,
                  "status"
                ),
              }),
              maxPerDoc: versionsConfig.maxPerDoc,
            });
            await this.recordSingleSave(
              tx,
              slug,
              existingDoc.id,
              options,
              {
                locale: savedLocale,
                toState: typeof savedStatus === "string" ? savedStatus : null,
                versionNo,
              },
              // Written in place: every language shows the shared values it wrote.
              translatedInPlace(singleMeta, singleMeta.fields)
            );
          }

          // A real save SUPERSEDES this author's recovery point, exactly as on
          // the collection write path. The work it held is now in the
          // document, and a Single that kept it would offer the same stale
          // draft back on every open forever -- nothing else ever removes it,
          // because the only other sweep runs when the ENTITY is deleted.
          //
          // Scoped to the SAVING author, so a second editor's unsaved work
          // survives somebody else's save, and inside the write transaction,
          // so a failed save leaves the recovery point rather than destroying
          // the only copy of work it did not store.
          await new VersionsRepository(tx).deleteAutosaves(
            {
              scopeKind: "single",
              scopeSlug: slug,
              entryId: existingDoc.id,
            },
            options.user?.id ?? null
          );

          // Append the outbox event(s) in the SAME transaction, so they commit
          // with the write and are never recorded for a write that rolls back.
          // Runs whether or not versioning is enabled, and only on a real write
          // (the empty-rows early return above already bailed). Recorded
          // unconditionally (the endpoint gate lives at fan-out), mirroring the
          // collection write path.

          // Assemble the just-written document in the outbox read shape.
          // `dataCompanionValues` supplies this locale's FULL post-write
          // translation state (prior values overlaid with this write's
          // columns); a shared-field event instead carries the default view
          // (`defaultViewCompanion`), which the shared write left untouched.
          // Components are read on the transaction (read-your-writes).
          // Assemble the event document only when recording — this is the
          // populateComponentData(strict) read the opt-out must skip. When off,
          // recordMutationEvent ignores `data`, so the raw written row stands in.
          const dataDoc = assembleDocuments
            ? {
                ...(await buildSingleWebhookDoc(
                  this.fieldGroupDataService,
                  tx,
                  existingDoc.id,
                  singleMeta.tableName,
                  rows[0],
                  fieldConfigs,
                  companion,
                  companionPhysicallyExists,
                  eventLocale != null
                    ? dataCompanionValues
                    : defaultViewCompanion,
                  payloadLocale,
                  overlayLocaleStatus ? dataLocaleStatus : undefined
                )),
                // Over the translations laid on it (`savedLinks`).
                ...savedLinks,
              }
            : rows[0];

          // The single's field tree with component references expanded, so the
          // secret/hidden strip descends into fields declared inside a
          // component. Resolved on the transaction's connection (components
          // already read on it) to avoid taking a second pooled connection
          // while this write still holds one. Skipped on the same opt-out: the
          // per-component registry reads would be pure waste and a scalar write
          // should not be able to fail on them.
          const webhookFields = recordingEnabled
            ? await expandComponentFields(fieldConfigs, async componentSlug =>
                this.fieldGroupDataService
                  ? await this.fieldGroupDataService.getComponentFields(
                      componentSlug,
                      tx.getDrizzle()
                    )
                  : null
              )
            : fieldConfigs;

          // A publish/unpublish is a status change, so only a write that
          // ASSIGNS a status can trigger one — the `writtenStatus` gate keeps
          // a content-only edit from transitioning. The prior/next states are
          // this locale's own (`previousLocaleStatus`/`dataLocaleStatus`,
          // resolved above), so a first non-default-locale publish under a
          // published default still fires `single.published` and a draft write
          // never emits a false `single.unpublished`.
          const publishedTransition =
            singleHasStatus &&
            dataLocaleStatus === "published" &&
            previousLocaleStatus !== "published";
          const unpublishedTransition =
            singleHasStatus &&
            writtenStatus !== undefined &&
            dataLocaleStatus !== "published" &&
            previousLocaleStatus === "published";

          const actor = actorForWrite(options.actor ?? null, options.user);
          // {@link EVERY_LOCALE}: the languages the sweep moved that the write
          // locale's events do not cover, read once for the deliveries and
          // the history below. A locale the app no longer configures still
          // has a companion row, and an event tagged with one that normal
          // reads and writes reject would mislead — it names content the
          // application no longer exposes, so it is left out, as the
          // collection sweep and the publish-all route leave it.
          const configuredLocales = new Set(
            this.localization?.locales.map(l => l.code) ?? []
          );
          const sweptMoves: { locale: string; from: string | null }[] =
            sweepAllLocales &&
            singleHasStatus &&
            writtenStatus !== undefined &&
            companion &&
            companionPhysicallyExists
              ? [...priorStatuses]
                  .filter(
                    ([locale, prior]) =>
                      locale !== eventLocale &&
                      (configuredLocales.size === 0 ||
                        configuredLocales.has(locale)) &&
                      (dataLocaleStatus === "published") !==
                        (prior === "published")
                  )
                  .map(([locale, prior]) => ({ locale, from: prior }))
              : [];
          // `slug` identifies WHICH single changed so a receiver can route the
          // event without scanning for the opaque document id; `single` still
          // FORBIDS an entry `collection` (the slug never feeds the collections
          // filter). `locale` rides only when the single (or an embedded
          // component) is localized, so a receiver can tell one language's
          // write apart from another's.
          const resource: WebhookResource = {
            kind: "single",
            slug,
            id: existingDoc.id,
            ...(eventLocale != null ? { locale: eventLocale } : {}),
          };
          // The save's row in the activity trail, ahead of the outbox gate
          // below: the trail records who changed what on every install,
          // whether or not webhooks or audit are on, so it cannot wait on a
          // gate that is closed on an install with neither. One row per save,
          // however many events the save appends below. A held draft edit is
          // filed under the draft's language, as its history is; any other
          // save under the language it stored, or none.
          await recordSingleSaveActivity(tx, {
            slug,
            entryId: existingDoc.id,
            label: singleMeta.label,
            locale: holdEdit ? (singleDraftLocale ?? null) : eventLocale,
            actor,
            // Compared for the fields the save changed only when both were
            // assembled; the raw row stands in otherwise, and names none.
            ...(assembleDocuments
              ? {
                  data: dataDoc,
                  previous: previousDoc,
                  // The component rows of the field tree the event strips by,
                  // so the trail and the event name the same fields changed.
                  componentRows: componentRowPaths(webhookFields),
                }
              : {}),
            // This language's own statuses, as the transitions above read
            // them, and whether the save promoted the pending edits, which
            // leaves the status published and so is not a transition.
            publication: {
              statusAfter: singleHasStatus ? dataLocaleStatus : undefined,
              statusBefore: previousLocaleStatus,
              promotedPendingEdits: promotedDraft,
              requestEdits: promotionCarriesContent,
              restores: options.sourceVersionNo != null,
            },
          });
          // Record only when the same opt-out decision that gated the payload
          // assembly still holds. `recordMutationEvent` re-derives the policy
          // internally, but a dev HMR reload can flip `webhooks` mid-write: if
          // it went false -> true between the check above and here, that
          // internal re-check would record the DEGRADED opt-out payload built
          // above (raw row, no previous, unexpanded components). Gating on the
          // one `recordingEnabled` value read at assembly time keeps the two
          // checks from diverging — either the full payload is recorded, or
          // nothing is. (An opt-out that flips true -> false mid-write likewise
          // records nothing here, which is the safe direction.)
          // A held edit changed nothing a reader of the live Single sees, so it records no event,
          // as an entry's held save records none.
          if (recordingEnabled && !holdEdit) {
            recorded = await recordMutationEvent(tx, {
              type: "single.updated",
              resource,
              data: dataDoc,
              previous: previousDoc,
              fields: webhookFields,
              actor,
            });
            // A publish emits BOTH `single.updated` and `single.published` (and
            // an unpublish both `single.updated` and `single.unpublished`), so a
            // consumer subscribes to whichever it needs.
            if (publishedTransition) {
              await recordMutationEvent(tx, {
                type: "single.published",
                resource,
                data: dataDoc,
                previous: previousDoc,
                fields: webhookFields,
                actor,
              });
            }
            if (unpublishedTransition) {
              await recordMutationEvent(tx, {
                type: "single.unpublished",
                resource,
                data: dataDoc,
                previous: previousDoc,
                fields: webhookFields,
                actor,
              });
            }

            // {@link EVERY_LOCALE}: the languages the sweep moved that the
            // write locale's events above do not cover.
            //
            // Without this a scheduled German publish records nothing for
            // German, so locale-routed consumers stay stale while the release
            // reports success — the same gap the collection path had, and a
            // Single reaches it through a different branch.
            if (companion) {
              for (const { locale, from: prior } of sweptMoves) {
                const nowPublished = dataLocaleStatus === "published";
                const localeValues = await readCompanionLocaleValues(
                  this.adapter,
                  tx,
                  companion,
                  existingDoc.id,
                  locale
                );
                // THIS language on both sides, with only the status differing:
                // a payload tagged `de` carrying the default language's text
                // would be worse than none, because a consumer cannot tell it
                // is wrong.
                const localeDoc = { ...dataDoc, ...localeValues };
                // Read before the callback below, where the document's
                // narrowing to non-null does not reach.
                const documentId = existingDoc.id;
                // A swept language's event names it alone.
                await withRuleLanguage({ locale, locales: [locale] }, () =>
                  recordMutationEvent(tx, {
                    type: nowPublished
                      ? "single.published"
                      : "single.unpublished",
                    resource: {
                      kind: "single",
                      slug,
                      id: documentId,
                      locale,
                    },
                    data: localeDoc,
                    previous: { ...localeDoc, status: prior },
                    fields: webhookFields,
                    actor,
                  })
                );
              }
            }
          }

          // The same moves in the Single's history, whatever its webhook
          // settings: one event per kind, naming the languages it moved.
          if (singleHasStatus && writtenStatus !== undefined) {
            await recordTransitionEvents(
              tx,
              { adapter: this.adapter },
              {
                subject: { kind: "single", slug, id: existingDoc.id },
                actor,
                personName: options.user?.name ?? null,
              },
              [
                {
                  ...(eventLocale != null ? { locale: eventLocale } : {}),
                  from: previousLocaleStatus,
                  to: dataLocaleStatus,
                },
                ...sweptMoves.map(move => ({
                  locale: move.locale,
                  from: move.from,
                  to: dataLocaleStatus,
                })),
              ]
            );
          }

          await this.recordOverwriteIfAsked(
            tx,
            versionCheck,
            { slug, id: existingDoc.id, options },
            {
              main: mainBefore,
              language: languageBefore,
              locale: judgedLocale,
            }
          );

          // A receipt a caller pinned for this Single is kept here, in the
          // write's own transaction, so it commits exactly when the write
          // does. Only a write to the live row: a held edit left the live
          // document as it was. The status is the one the UPDATE returned,
          // as stored, not a hook's view of it.
          if (!holdEdit) {
            const storedStatus = (rows[0] as { status?: unknown }).status;
            await recordWriteReceipt(
              tx,
              {
                scopeKind: "single",
                scopeSlug: slug,
                entryId: existingDoc.id,
              },
              {
                status:
                  typeof storedStatus === "string" ? storedStatus : undefined,
              }
            );
          }

          // The version this save produced, read in its own transaction.
          writtenVersion = await documentVersionOn(tx, {
            dialect: this.adapter.dialect,
            table: singleMeta.tableName,
            id: existingDoc.id,
            // Readiness decided before the transaction; without the table
            // the translated values are on the Single's own row.
            languagesTable: translationTableOf(
              companion,
              companionPhysicallyExists
            ),
            localization: this.localization,
            // As asked: a wildcard write moved every language, and answers
            // for them all.
            locale: rawOptions.locale,
          });

          // Last in the transaction, and so again on each retried attempt:
          // the documents the outbox event carries, or for a held edit the
          // pending draft, marked, against the draft it replaced when there
          // was one. A held draft is shown in ordinary read shape, without
          // the single-component type tags its snapshot records (a dynamic
          // zone's row types are read shape, and kept). A Single is only ever
          // updated, and its handlers are registered under its hook
          // namespace (`single:<slug>`).
          const asRead = (document: Record<string, unknown> | undefined) =>
            document &&
            stripSingleComponentTags(
              document,
              fieldConfigs,
              componentSlug =>
                singleComponentSchemas?.get(componentSlug)?.fields
            );
          await runInTransactionPhaseFor(inTransactionHandlers, tx, {
            collection: hookCollection,
            operation: "update",
            id: String(existingDoc.id),
            data: writtenByUpdate(dataDoc, asRead(heldDocument)),
            originalData: replacedByUpdate(
              previousDoc,
              asRead(priorHeldDocument)
            ),
            user: options.user,
            context: sharedContext,
          });
          // What the caller does beside the save (`onWritten`), on each
          // attempt too, told the Single as the row lock found it, where it
          // was read for the hooks.
          await onWrittenOf(options)?.(tx, {
            before: previousDoc ?? undefined,
          });
          // After the in-transaction phase, whose writes go through this `tx`
          // too, so the after-hooks and the answer have what the transaction
          // commits; a held save answers with its pending change. Decoded as the
          // document is: a group or other JSON value comes back from the
          // translations table as stored, and laid over the decoded document
          // as such it would reach the hooks and the answer as text.
          const hasAfterHooks = this.hookRegistry.hasHooks(
            "afterUpdate",
            hookCollection
          );
          const stored =
            held.answer && !hasAfterHooks
              ? NO_TRANSLATION
              : await this.translationIn(
                  existingDoc.id,
                  companion,
                  writeLocale,
                  tx
                );
          const translation = {
            ...stored,
            // The language's values alone, decoded as a document's are.
            values: this.queryService.deserializeJsonFields(
              stored.values as SingleDocument,
              fieldConfigs
            ),
          };
          writtenTranslation = hasAfterHooks ? translation.values : {};
          answeredTranslation = held.answer
            ? NO_TRANSLATION
            : besideWritten(translation, companionData);
          answeredGroups = held.answer
            ? {}
            : await answeredFieldGroups({
                alreadyRead: groupsForHistory,
                writtenSince:
                  inTransactionHandlers.length > 0 ||
                  onWrittenOf(options) !== undefined,
                fieldGroupDataService: this.fieldGroupDataService,
                tx,
                entryId: existingDoc.id,
                parentTable: singleMeta.tableName,
                fieldConfigs,
                locale: snapshotLocale,
                logContext: { slug },
              });

          // What the gate's verdict started is finished on this transaction, now the save is
          // written and before it commits; a gate that finds what it judged has changed throws,
          // and the save rolls back.
          if (settleGate) await settleGate();

          return rows;
        }, versionConflictRetries());
      } catch (error) {
        // A field rule that could not run keeps its own answer, read through
        // the chain before the unwrap below: that answer's cause is the rule's
        // own error, which the unwrap would otherwise throw in its place.
        rethrowIfRuleCouldNotRun(error);
        const leftOver = await leftOverAnswered(error, {
          kind: "single",
          slug,
          user: options.user,
          overrideAccess: options.overrideAccess && !options.routeAuthorized,
          authenticatedScope: options.authenticatedScope,
        });
        if (leftOver) throw leftOver;
        // A component validation failure (NextlyError) thrown inside the
        // transaction callback is re-wrapped as a database error by the adapter;
        // recover it from the cause so an invalid component update still yields
        // the original validation response (400) instead of a generic 500.
        const cause = (error as { cause?: unknown } | null)?.cause;
        if (cause instanceof NextlyError) {
          throw cause;
        }
        throw error;
      }

      // The transaction committed (a throw would have propagated above), so a
      // real write is now durable. Cache revalidation follows the CONTENT write,
      // so build its intent whenever a row was written — including an opted-out
      // Single, whose committed content must still bust its ISR tag even though
      // it records no outbox event.
      const wroteRow = updatedRows.length > 0;
      // The row is durable regardless of the recording/revalidation opt-outs.
      committedWrite = wroteRow;
      // `eventRecorded` additionally requires that recording actually happened:
      // the empty-rows path returns before recording, and an opted-out Single
      // records nothing — either way it owes no delivery/drain.
      eventRecorded = wroteRow && recorded;
      // A held edit changed nothing a visitor reads, so it expires no cached page, as an entry's
      // held save expires none.
      if (wroteRow && !heldEditCommitted) {
        // A single is consumed sitewide, so its one tag is the whole cascade.
        revalidationIntent = buildSingleRevalidationIntent(
          slug,
          readRevalidateConfig(singleMeta)
        );
      }

      if (updatedRows.length === 0) {
        return {
          success: false,
          statusCode: 500,
          message: "Failed to update Single document",
          // Carries the per-write state; here both are false (no row written) but
          // are threaded for parity with the other returns.
          eventRecorded,
          committed: committedWrite,
        };
      }

      let updatedDoc = updatedRows[0];

      // A saved Single, its pending work included, can give a scheduled
      // release holding it a hard problem: handed to the early stop once the
      // write is durable, so that release stops now rather than at its
      // instant. Inside an enclosing SQLite transaction this waits for its
      // commit, and never runs for a write it rolls back.
      const savedId = String(updatedDoc.id);
      await this.afterCommit(() =>
        stopReleasesHolding({
          documents: [
            { scopeKind: "single", scopeSlug: slug, entryId: savedId },
          ],
        })
      );

      // 10. Deserialize JSON fields for response
      updatedDoc = this.queryService.deserializeJsonFields(
        updatedDoc,
        fieldConfigs
      );

      // The containers' text as the save left it in the answer, before the
      // field hooks and the Single's own hook may reshape it: what a hook
      // changes there stays its answer.
      const textsBefore = textsBeforeHooks(
        updatedDoc,
        answeredTranslation.inside
      );

      // 10.1. Field-level afterChange hooks observe the PERSISTED values —
      // run before response expansion so hooks see stored IDs, not the
      // populated media/relationship objects the response returns.
      // After the commit: inside an enclosing SQLite transaction, once it
      // commits, and never for a write it rolls back.
      await this.afterCommitOver(updatedDoc, committed =>
        runFieldHooks({
          kind: "single",
          slug,
          phase: "afterChange",
          data: committed,
          operation: "update",
          user: options.user,
        })
      );

      const expanded = async (document: SingleDocument) => {
        // 10.5. Expand upload fields with full media data.
        //
        // Carries the same caller as the relationship expansion below. Media is a
        // system table with no collection config, so a write that narrowed its bypass
        // has refused that target like any other, and this expansion is the only
        // one that reads it. The two are not alternatives: a Single holding
        // uploads and no relationship field returns before the expansion below
        // does anything, so a bound applied only there reaches nothing.
        const withMedia = await this.queryService.expandUploadFields(
          document,
          fieldConfigs,
          expansionAccess(options)
        );

        // 10.6. Expand relationship fields with full related entry data.
        //
        // The rows this pulls in belong to another collection and carry that
        // collection's field rules. A writer supplied a relationship id, not the
        // related row's protected fields, so returning them here would answer a
        // question the same caller's GET refuses — the write path is not a way
        // around the rule.
        //
        // Enforced for every caller the access gate applies to, which is what the
        // read path does. A caller with no identity is judged as one — the same
        // answer their read would get — and only a trusted write bypasses it,
        // through `overrideAccess` rather than through an absent user.
        return this.queryService.expandRelationshipFields(
          withMedia,
          fieldConfigs,
          // The write response has no depth option of its own; expansion applies
          // its own default.
          undefined,
          {
            enforceFieldAccess: true,
            user: options.user,
            overrideAccess: options.overrideAccess,
            // Narrows that bypass per RELATED collection. Absent means unchanged;
            // dropping it here would silently restore the full bypass.
            trusted: assumedBound(options.trusted),
            authenticatedScope: options.authenticatedScope,
            // The language just written: a target collection's read rule may
            // scope reads by one of its own localized fields, and that filter
            // needs to name a language to be applied at all.
            locale: this.localization
              ? resolveRequestedLocale(this.localization, options.locale)
              : undefined,
            // A trusted write sees the row it just wrote regardless of
            // lifecycle; an untrusted one gets the published default, the
            // same answer its own GET would give.
            // The row this write just produced, read back at its own lifecycle.
            // Withheld from a BOUNDED caller because it propagates into
            // relationship expansion, where an explicit `"all"` is honoured
            // before the narrowed override is consulted — so the bound would be
            // defeated by a status that was never asked for.
            status:
              options.overrideAccess === true && !narrows(options.trusted)
                ? "all"
                : undefined,
          },
          false,
          // Its many-to-many links are in junctions named from its table.
          singleMeta.tableName
        );
      };
      updatedDoc = await expanded(
        withTranslation(
          updatedDoc,
          answeredTranslation.values
        ) as SingleDocument
      );

      // 11. Execute afterChange hooks (afterUpdate equivalent for Singles)
      // Held like the field hooks above. What a hook returns reshapes the
      // response only when it ran before the call returns.
      // The same run a publish of every language makes once it is durable.
      if (this.hookRegistry.hasHooks("afterUpdate", hookCollection)) {
        const transformed: { data?: typeof updatedDoc } = {};
        await this.afterCommitOver(updatedDoc, async committed => {
          const transformedData = await runSingleAfterUpdateHooks(
            this.hookRegistry,
            {
              slug,
              // As this save left it in the language written, its
              // translated values read in the save's transaction.
              data: { ...committed, ...writtenTranslation },
              originalData: hookOriginal,
              user: options.user ?? undefined,
              context: sharedContext,
              req: requestFacts,
            }
          );
          if (transformedData !== undefined) {
            transformed.data = transformedData as typeof updatedDoc;
          }
        });
        if (transformed.data !== undefined) {
          updatedDoc = transformed.data;
        }
      }

      // A held save left the live row as it was, which its hooks were told of:
      // what it answers is the pending change it stored, as an entry's does.
      if (held.answer) {
        updatedDoc = await expanded(
          this.queryService.deserializeJsonFields(held.answer, fieldConfigs)
        );
      }
      answerWithTexts(updatedDoc, answeredTranslation.inside, textsBefore);
      // Everything that takes values out of the answer comes after this.
      answerWithFieldGroups(updatedDoc, answeredGroups);

      this.logger.info("Single document updated", { slug, id: updatedDoc.id });

      // Redact the response: drop write-only password hashes, the columns
      // that never leave the server (including any a schema hook contributed
      // to this Single's table, which the returned row carries), and any field
      // the caller may write but not read (parity with the query path), so a
      // mutation response can never echo a value the reader is denied. A
      // route-authorized REST caller isn't a trusted-server read, so its
      // override does not skip redaction (mirrors the collection path).
      stripPasswordFieldValues(
        updatedDoc,
        fieldConfigs,
        await passwordReachOf(fieldConfigs, this.fieldGroupDataService)
      );
      stripServerOnlyColumns(updatedDoc, singleMeta.tableName);
      await this.shapeAnswer(updatedDoc, slug, fieldConfigs, options);

      setDocumentVersion(updatedDoc, writtenVersion);

      return {
        success: true,
        statusCode: 200,
        data: updatedDoc,
        eventRecorded,
        revalidationIntent,
        committed: committedWrite,
      };
    } catch (error) {
      // A publish-transition refused against the row-locked status aborts the
      // write; return the 403 the pre-transaction guard resolved, not a 500.
      // Read from the out-of-band result rather than `instanceof`: the adapter
      // wraps the thrown sentinel in a DatabaseError before it reaches here.
      if (transitionDeniedResult) {
        return transitionDeniedResult;
      }
      // Answered after the rollback, from the Single as it now is, so the
      // refusal names the save that came in between rather than this one.
      if (staleWrite.at && lockedDocumentId && versionCheck.kind === "judge") {
        return buildSingleErrorResult(
          await staleVersionErrorFor(poolRevisionReader(this.adapter), {
            dialect: this.adapter.dialect,
            scopeKind: "single",
            slug,
            id: lockedDocumentId,
            given: versionCheck.given,
            at: staleWrite.at,
            reader: {
              user: options.user,
              trusted: fieldTrustOf(options),
              authenticatedScope: options.authenticatedScope,
              hookInputs: {
                request: options.request,
                context: options.context,
              },
            },
          }),
          "Failed to update Single document",
          this.adapter.dialect
        );
      }
      // A translation table dropped after its `ready` verdict was remembered,
      // met before the transaction or inside it: answered, for a write that
      // did not commit, as the check before the write answers a table that is
      // not there. A later step's failure keeps its own answer below.
      const translationsGone = committedWrite
        ? undefined
        : this.translationsGoneRefusal(slug, translations, error);
      if (translationsGone) {
        return buildSingleErrorResult(
          translationsGone,
          "Failed to update Single document",
          this.adapter.dialect
        );
      }
      this.logger.error("Failed to update Single document", { slug, error });
      // A post-commit step (afterChange/afterUpdate hook, response expansion)
      // can throw after the event is already durable; carry `eventRecorded` so
      // the fast-drain still fires for a committed-but-hook-failed write.
      return {
        // A write the database is not migrated for answers as such.
        ...buildSingleErrorResult(
          await asNotMigrated(
            error,
            singleNotMigrated(this.singleRegistryService, slug, {
              trusted: fieldTrustOf(options),
            }),
            { written: committedWrite }
          ),
          "Failed to update Single document",
          this.adapter.dialect,
          { written: committedWrite }
        ),
        eventRecorded,
        revalidationIntent,
        committed: committedWrite,
      };
    }
  }

  /**
   * Make ready, before the transaction a restore of this Single runs in
   * opens, what the restore can only read inside it as it was made ready: the
   * Single's table, and whether its translation table can be written. Read
   * only, and safe to ask more than once.
   */
  async prepareSingleRestore(slug: string): Promise<void> {
    const storedMeta = await resolveSingleForRequest(
      this.adapter,
      this.singleRegistryService,
      slug,
      this.logger,
      { intent: "write" }
    );
    // With the fields the running configuration declares, as the restore
    // inside the transaction reads them.
    const singleMeta =
      storedMeta &&
      withDeclaredFields(
        storedMeta,
        this.singleRegistryService.getCodeFirstFields(slug)
      );
    const companion = singleMeta ? this.translationsOf(singleMeta) : null;
    if (companion) {
      await resolveCompanionSchemaReadiness(this.adapter, companion);
    }
    // Its field groups' translation tables too, which a write inside the
    // transaction can only read as resolved here, as a collection's prepare
    // resolves them (`warmLocalizedReadiness`).
    if (singleMeta && this.fieldGroupDataService) {
      await this.fieldGroupDataService.assertLocalizedFieldGroupsWritable({
        fields: singleMeta.fields,
        data: {},
        locale: undefined,
      });
    }
  }

  /**
   * Put a Single's document back exactly as it was, inside the caller's
   * transaction: the seam the restore write (`domains/data/restore-write`)
   * calls, and nothing else does.
   *
   * A Single holds one document, so the one it holds is replaced: its row,
   * its rows in each language, its field groups and its links are removed,
   * under the Single's creation lock (`readSingleForCreation`), and the given
   * document is written in their place. Its id, dates, status marker,
   * revision and last changer are kept as given in every language. Values are
   * refused as a collection entry's are
   * (`CollectionMutationService.restoreEntryOnTx`): what a person's save
   * would refuse, and what it would change in silence. A refusal writes
   * nothing.
   *
   * It runs no hook: no Single or field hook before or after the write, and
   * no in-transaction handler. What it records of the write is recorded in
   * one place, `recordRestoredSingleSave`. The run holds what would be sent:
   * the write runs inside it (`holdingFor`), so no webhook event is recorded,
   * and its cache expiry is kept for the run's end (`holdWrite`).
   *
   * History only grows. Where the Single holds the same document (the same
   * id), its versions are kept, the given versions its history lacks are
   * added, and one version in each language records the run. A document new
   * to it stores its given history as given, or, given none, one version in
   * each language marked as imported by the run; a document it replaces keeps
   * its history under its own id.
   *
   * Asked without the restore write's key, it refuses before it reads
   * anything.
   */
  async restoreSingleOnTx(
    tx: TransactionContext,
    entry: RestoredEntry,
    run: RestoreRun,
    key: RestoreWriteKey
  ): Promise<RestoreWriteAnswer> {
    const { slug, executor, refused } = await openRestoreSeam(
      tx,
      "single",
      entry,
      key
    );
    const storedMeta = await this.singleRegistryService.getSingleBySlug(
      slug,
      executor
    );
    if (!storedMeta) {
      throw NextlyError.notFound({ logContext: { entity: "single", slug } });
    }
    // With the fields the running configuration declares that the registry
    // row predates, as a save takes them: a production start writes no
    // registry row, and serves those fields over it.
    const singleMeta = withDeclaredFields(
      storedMeta,
      this.singleRegistryService.getCodeFirstFields(slug)
    );
    let id: string;
    try {
      id = keptEntryId(entry.id);
    } catch (error: unknown) {
      return refused(restoreIssuesOf(error, null));
    }
    const companion = this.translationsOf(singleMeta);
    this.refuseUnpreparedTranslations(slug, companion);
    const translated = await this.restoredSingleTranslated(
      singleMeta,
      companion,
      executor
    );
    const shaped = restoredDocuments(
      entry,
      this.localization,
      translated,
      restoreBuckets(
        // Its containers' shapes resolved as its write resolves them, and
        // its field groups' instance shapes, which the languages are
        // compared by.
        await withComponentShapesOf(companion, executor),
        singleMeta.fields,
        translated,
        translated
          ? await fieldGroupShapes(singleMeta.fields, executor)
          : undefined
      )
    );
    if ("issues" in shaped) return refused(shaped.issues);
    const { documents } = shaped;
    const ref = { scopeKind: "single" as const, scopeSlug: slug, entryId: id };
    // The document the Single holds, locked before its history is read, so a
    // save that commits meanwhile is in the history this restore adds to.
    const held = await this.lockHeldSingle(
      tx,
      singleMeta,
      companion,
      documents
    );
    const history = await restoredHistory(tx, ref, entry.versions);
    const statuses = restoredStatusIssues(entry, {
      governed: workflowAttachedTo("single", slug) !== undefined,
      lifecycle: hasLifecycle(singleMeta),
      perLanguage: companion?.hasStatus === true,
      keepsDrafts: await this.restoredSingleKeepsDrafts(singleMeta, executor),
    });
    if (history.issues.length + statuses.length > 0) {
      return refused([...history.issues, ...statuses]);
    }
    const issues = await this.restoreSingleIssues(tx, {
      singleMeta,
      id,
      companion,
      documents,
      held,
      person: run.person,
    });
    if (issues.length > 0) return refused(issues);
    // The document the Single holds under the restored id is written over in
    // place, as a collection's entry is; one under another id is another
    // document, which the restored one takes the place of.
    const overwrite = held?.id === id;
    if (held && overwrite) {
      await this.clearSingleRestoreTarget(tx, {
        singleMeta,
        companion,
        id,
        documents,
      });
    } else if (held) {
      await this.removeSingleDocument(tx, singleMeta, companion, held.id);
    }
    await this.writeRestoredSingle(tx, {
      entry,
      id,
      singleMeta,
      companion,
      documents,
      person: run.person,
      heldRevisions: held?.revisions,
      overwrite,
    });
    await this.recordRestoredSingle(tx, {
      entry,
      id,
      singleMeta,
      companion,
      documents,
      missing: history.missing,
      held,
      run,
    });
    return { restored: true, id };
  }

  /**
   * Whether the Single keeps working drafts, by the predicate its save's hold
   * and the editor's drafts take (`isDraftSplitEligible`), its field groups'
   * schemas read on the restore's transaction.
   */
  private async restoredSingleKeepsDrafts(
    singleMeta: DynamicSingleRecord,
    executor: unknown
  ): Promise<boolean> {
    const collectionHasStatus =
      (singleMeta as { status?: boolean }).status === true;
    const draftsVersioningEnabled =
      singleMeta.versions?.drafts?.enabled === true;
    return isDraftSplitEligible({
      collectionHasStatus,
      draftsVersioningEnabled,
      documentLocalized: singleMeta.localized === true,
      entityKind: "single",
      fields: singleMeta.fields,
      componentSchemas:
        collectionHasStatus && draftsVersioningEnabled
          ? await resolveComponentSchemas(singleMeta.fields, executor)
          : null,
    });
  }

  /**
   * The document a Single holds, locked under its creation lock
   * (`readSingleForCreation`) for the rest of the restore's transaction: its
   * id; the document in each restored language, read as a save reads it,
   * which an update's field rules judge a change against and the event names
   * as the document replaced; and its counters, which the write moves past
   * (`restoredRevision`) whatever the restored document's id, since a form
   * edits the Single rather than one document of it. Null for a Single
   * holding none.
   */
  private async lockHeldSingle(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    documents: readonly RestoredDocument[]
  ): Promise<{
    id: string;
    /** Its row as the lock read it, as it stands now. */
    row: Record<string, unknown>;
    previous: ReadonlyMap<string | null, Record<string, unknown>>;
    revisions: HeldRevisions;
  } | null> {
    const row = await readSingleForCreation<Record<string, unknown>>(
      tx,
      singleMeta
    );
    if (!row) return null;
    const id = String(row.id);
    return {
      id,
      row,
      // Read as it stands now, under locks (`lockingReads`).
      previous: await this.heldSingleDocuments(
        lockingReads(tx, this.adapter.dialect),
        singleMeta,
        companion,
        row,
        documents
      ),
      revisions: await heldRevisionsOf(
        tx,
        this.adapter.dialect,
        row,
        companion?.companionTableName ?? null,
        id
      ),
    };
  }

  /**
   * What a restored Single's write leaves to do once its rows are written: the
   * media items it uses, as a Single's save records them; its history, the
   * given versions it lacks added; the pending changes of the document it
   * replaced kept in that document's history and cleared, and the backup's
   * own working drafts stored; the versions naming the run; its events; and,
   * once it commits, the early stop of a scheduled release holding what it
   * replaced.
   */
  private async recordRestoredSingle(
    tx: TransactionContext,
    args: {
      entry: RestoredEntry;
      id: string;
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      documents: readonly RestoredDocument[];
      missing: readonly RestoredVersion[];
      held: Awaited<ReturnType<SingleMutationService["lockHeldSingle"]>>;
      run: RestoreRun;
    }
  ): Promise<void> {
    const { entry, id, singleMeta, companion, documents, held, run } = args;
    const slug = singleMeta.slug;
    const ref = { scopeKind: "single" as const, scopeSlug: slug, entryId: id };
    const { recordSingleMediaUsage } = await import("./single-media-usage");
    await recordSingleMediaUsage(tx, this.mediaUsageDeps(), {
      slug,
      rowId: id,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields,
      companion,
    });
    await storeRestoredHistory(tx, ref, args.missing);
    if (held) {
      await setAsideWorkingDrafts(
        tx,
        this.versionCapture,
        { ...ref, entryId: held.id },
        run.runId,
        {
          fields: singleMeta.fields,
          live: documentBeforeRestore(held.previous),
        }
      );
    }
    await storeRestoredWorkingDrafts(tx, ref, entry.workingDrafts);
    // A version naming the run, in each language: of the same document the
    // Single held, after every version it keeps; of one new to it, only where
    // it came with no history of its own.
    const sameDocument = held?.id === id;
    const runVersions =
      sameDocument || entry.versions === undefined
        ? await this.recordRunSingleVersions(tx, {
            singleMeta,
            companion,
            id,
            documents,
            run,
          })
        : [];
    // Each working draft the backup brought, based on the live document it
    // now sits over, as a change begun over it records its base: once the
    // run's versions are recorded, so the one naming it is what it pins.
    if (companion) {
      for (const locale of new Set(
        (entry.workingDrafts ?? []).map(draft => draft.locale)
      )) {
        const { live, shared, views } = await this.liveSharedDocument(
          tx,
          singleMeta,
          id,
          companion,
          locale
        );
        await recordSharedBase(tx, { ref, locale, shared, live, views });
      }
    }
    await this.recordRestoredSingleSave(tx, {
      singleMeta,
      companion,
      id,
      locale: documents[0]?.locale ?? null,
      status: entry.status ?? null,
      previous: held?.previous.get(documents[0]?.locale ?? null) ?? null,
      sameDocument,
      runVersions,
      person: run.person,
    });
    await this.recordRestoredSingleStatusMoves(tx, {
      singleMeta,
      companion,
      id,
      documents,
      held: sameDocument ? held : null,
      runVersions,
      person: run.person,
    });
    // Held for the run rather than expired once this commits: the Single's
    // cached reads go with every other document the run wrote, in one flush
    // at its end.
    await holdWrite(tx, run.runId, {
      scopeKind: "single",
      scopeSlug: slug,
      entryId: id,
      action: held ? "updated" : "created",
      expires: buildSingleRevalidationIntent(
        slug,
        readRevalidateConfig(singleMeta)
      ),
    });
    if (!held) return;
    // As a save of the Single hands it to the early stop once it is durable:
    // a scheduled release holding the document this replaced may now have a
    // hard problem, and is stopped then rather than at its instant.
    const documentIds = [...new Set([held.id, id])];
    await this.afterCommit(() =>
      stopReleasesHolding({
        documents: documentIds.map(entryId => ({
          scopeKind: "single" as const,
          scopeSlug: slug,
          entryId,
        })),
      })
    );
  }

  /**
   * Refuse a restore of a Single whose translation table was not made ready
   * before the transaction (`prepareRestore`): inside it only a readiness
   * resolved before it opened can be read, as for a collection entry.
   */
  private refuseUnpreparedTranslations(
    slug: string,
    companion: CompanionSchema | null
  ): void {
    if (
      !companion ||
      cachedCompanionReadiness(this.adapter, companion.companionTableName) ===
        "ready"
    ) {
      return;
    }
    throw NextlyError.conflict({
      reason: "state",
      message: companionNotReadyMessage("single"),
      logContext: {
        cause: "restore-without-ready-translations",
        single: slug,
        companionTable: companion.companionTableName,
      },
    });
  }

  /**
   * Whether the Single keeps any of its content per language (`keepsContentPerLanguage`): the
   * answer its rules' language reads, so every shared check of a Single reads the same one. Its
   * field groups read on `executor`, the caller's transaction handle where it holds one.
   */
  private keepsContentPerLanguageOf(
    singleMeta: DynamicSingleRecord,
    executor?: unknown,
    /** Field groups' schemas the caller already resolved, read before the registry is asked. */
    schemas?: ComponentSchemas | null
  ): Promise<boolean> {
    const service = this.fieldGroupDataService;
    return keepsContentPerLanguage(
      singleMeta,
      resolvedGroupsFirst(schemas, slug =>
        service
          ? service.getComponentDefinition(slug, executor)
          : Promise.resolve(null)
      )
    );
  }

  /**
   * Whether a restored Single keeps its values per language: through its
   * translation table, or through field groups that keep their own values per
   * language where it has none.
   */
  private async restoredSingleTranslated(
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    executor: unknown
  ): Promise<boolean> {
    if (companion) return true;
    const groupsService = this.fieldGroupDataService;
    if (!this.localization || groupsService === undefined) return false;
    return reachesLocalizedFieldGroup(singleMeta.fields, componentSlug =>
      groupsService.getComponentDefinition(componentSlug, executor)
    );
  }

  /**
   * Every refusal a restored Single earns, in each of its languages: what a
   * person's save of it in that language would refuse, and every value that
   * save would change in silence. Field access is the save's own pass
   * (`keepDeniedAtStoredOnUpdate`): the Single's rules and its field groups',
   * inline and in their own tables, with every denied value inside a container
   * kept as the Single holds it. Where it holds a document, each value the
   * restore removes (one the given document lacks, and each translated value
   * of a language it holds that the restore drops) is judged as a change to
   * empty, and a value given back as held changes nothing. Judged on the
   * transaction, never the pool.
   */
  private async restoreSingleIssues(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      id: string;
      companion: CompanionSchema | null;
      documents: readonly RestoredDocument[];
      /** The document the Single holds; null where it holds none. */
      held: Awaited<ReturnType<SingleMutationService["lockHeldSingle"]>>;
      person: UserContext;
    }
  ): Promise<RestoreIssue[]> {
    const { singleMeta, held } = args;
    const executor = tx.getDrizzle();
    const reach = await passwordReachOf(
      singleMeta.fields,
      this.fieldGroupDataService,
      executor
    );
    const hashPasswords = (data: Record<string, unknown>) =>
      hashPasswordFieldValues(data, singleMeta.fields, reach);
    // The document the Single holds in one language, as a save reads it, as
    // it stands now: under locks (`lockingReads`).
    const read = lockingReads(tx, this.adapter.dialect);
    const readHeld = async (
      locale: string | null
    ): Promise<Record<string, unknown>> => {
      if (held === null) return {};
      return (
        held.previous.get(locale) ??
        (await this.restoredSingleDocument(
          read,
          singleMeta,
          args.companion,
          held.id,
          locale ?? this.localization?.defaultLocale,
          held.row
        ))
      );
    };
    const judge = this.restoredSingleAccessPass(read, {
      ...args,
      read: locale => readHeld(locale ?? null),
      schemas: await resolveComponentSchemas(singleMeta.fields, executor),
    });
    const inLanguage = (
      locale: string | null,
      issuesOf: () => Promise<RestoreIssue[]>
    ) =>
      withRuleLanguage(
        writeLanguagesFor(this.localization, locale ?? undefined),
        issuesOf
      );
    // The fields the Single stores, a group with no name's included, and
    // those that are field groups, removed whole.
    const fieldNames = (
      addressableFields(singleMeta.fields) as { name?: unknown }[]
    ).flatMap(field => (typeof field.name === "string" ? [field.name] : []));
    const fieldGroupNames = new Set(
      directComponentFields(singleMeta.fields as readonly DirectField[]).map(
        field => String(field.name)
      )
    );
    const issues: RestoreIssue[] = [];
    for (const document of args.documents) {
      issues.push(
        ...(await inLanguage(document.locale, async () => {
          const stored = await readHeld(document.locale);
          return [
            ...(await silentChangeIssues(
              document.values,
              document.locale,
              { hashPasswords, applyFieldAccess: judge(stored) },
              "Single",
              held === null
                ? undefined
                : {
                    held: stored,
                    removals: { fieldNames, wholes: fieldGroupNames },
                  }
            )),
            ...(await this.restoredSingleValueIssues(tx, args, document)),
          ];
        }))
      );
    }
    if (held === null) return issues;
    // Each language the site keeps that the restore drops, whose translated
    // values the write removes: those its translation table keeps, and those
    // its field groups keep per instance (`droppedLanguageValues`).
    const { locales: dropped, translated } = droppedLanguages(
      this.localization?.locales,
      args.documents,
      args.companion
    );
    // Its field groups' instance shapes: what a dropped language loses of
    // each instance (`droppedLanguageValues`).
    const instanceShapes =
      dropped.length === 0
        ? new Map<string, SharedStructureShape>()
        : await fieldGroupShapes(singleMeta.fields, executor);
    for (const locale of dropped) {
      issues.push(
        ...(await inLanguage(locale, async () => {
          const stored = await readHeld(locale);
          return silentChangeIssues(
            droppedLanguageValues(stored, instanceShapes),
            locale,
            { hashPasswords, applyFieldAccess: judge(stored) },
            "Single",
            {
              held: stored,
              removals: { fieldNames: translated, wholes: fieldGroupNames },
            }
          );
        }))
      );
    }
    return issues;
  }

  /**
   * The field-access pass a Single's save runs, for a restore of it judged
   * against `stored`, the document the Single holds in one language (empty
   * where it holds none): the Single's own rules as an update, and its field
   * groups' through the same pass (`keepDeniedAtStoredOnUpdate`), with the
   * instances it holds in each language read through `read`.
   */
  private restoredSingleAccessPass(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      id: string;
      held: Awaited<ReturnType<SingleMutationService["lockHeldSingle"]>>;
      person: UserContext;
      read: (locale?: string) => Promise<Record<string, unknown>>;
      /** The field groups' schemas, by slug. */
      schemas: ComponentSchemas;
    }
  ): (
    stored: Record<string, unknown>
  ) => (data: Record<string, unknown>) => Promise<void> {
    const { singleMeta, person, held } = args;
    const executor = tx.getDrizzle();
    const grants = callerAccessGrants(
      person,
      undefined,
      executor,
      this.fieldRuleVisitor
    );
    const access = {
      ...fieldGroupWriteAccessOf(
        { user: person, overrideAccess: false },
        this.fieldRuleVisitor
      ),
      grants,
    };
    const storedIn =
      held === null
        ? undefined
        : {
            locales: this.localization?.locales.map(l => l.code) ?? [],
            read: args.read,
          };
    return stored => async data => {
      await keepDeniedAtStoredOnUpdate({
        // A restore writes what a version holds, never refused for rows without ids.
        idlessCopies: "keep",
        data,
        stored,
        ...(storedIn ? { storedIn } : {}),
        fields: singleMeta.fields,
        source: this.fieldGroupDataService,
        access,
        executor,
        ownRules: (document, entry) =>
          applyFieldWriteAccess({
            kind: "single",
            slug: singleMeta.slug,
            data: document,
            operation: "update",
            id: held?.id ?? args.id,
            user: person,
            overrideAccess: false,
            grants,
            entry,
          }),
      });
      // And the instances its field groups hold, as their own writes judge
      // an update of an instance the Single holds.
      if (held !== null) {
        await keepDeniedInstanceValuesAtHeld({
          data,
          held: stored,
          fields: singleMeta.fields,
          schemas: args.schemas,
          access,
        });
      }
    };
  }

  /**
   * What a person's save of a Single in one language refuses of a restored
   * document's values: the Single's own validation, and its field groups'
   * pass, asked to write nothing.
   */
  private async restoredSingleValueIssues(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      id: string;
      companion: CompanionSchema | null;
      person: UserContext;
    },
    document: RestoredDocument
  ): Promise<RestoreIssue[]> {
    const { singleMeta, person } = args;
    const fieldConfigs = singleMeta.fields;
    const executor = tx.getDrizzle();
    const locale = document.locale;
    const write = this.restoredSingleWrite(tx, singleMeta.slug, locale);
    const found = await validateEntryData(
      relationshipValidationView(detachData(document.values), fieldConfigs),
      attachFieldValidators("single", singleMeta.slug, fieldConfigs),
      {
        // A restore replaces the whole document, so it is judged as a
        // document is made: a required value it lacks is refused.
        mode: "create",
        req: { user: person },
        componentFields: await containedComponentResolver(
          fieldConfigs,
          async componentSlug =>
            (await this.fieldGroupDataService?.getComponentFields(
              componentSlug,
              executor
            )) ?? null
        ),
        localizedFieldNames: new Set(
          (args.companion?.localizedFields ?? []).map(field => field.name)
        ),
        enforceLocalizedRequired:
          locale === null || locale === this.localization?.defaultLocale,
        // The person the run is for, the run's only caller (a restore run
        // carries no key scope), asked on the restore's transaction.
        write: {
          ...write,
          caller: fieldWriteCaller(
            { user: person, visitor: this.fieldRuleVisitor },
            executor
          ),
        },
      }
    );
    const issues: RestoreIssue[] = found.map(issue => ({
      path: issue.path,
      code: issue.code,
      message: issue.message,
      locale,
    }));
    const groups = this.restoredFieldGroupValues(
      detachData(document.values),
      fieldConfigs
    );
    if (!this.fieldGroupDataService || Object.keys(groups).length === 0) {
      return issues;
    }
    try {
      await this.fieldGroupDataService.validateComponentDataInTransaction(tx, {
        parentId: args.id,
        parentTable: singleMeta.tableName,
        fields: fieldConfigs,
        data: groups,
        locale: locale ?? undefined,
        req: { user: person },
        access: this.restoredSingleAccess(person),
        write,
        // Judged as the restore's write stores them: as given, or refused.
        exact: true,
      });
    } catch (error: unknown) {
      issues.push(...restoreIssuesOf(error, locale));
    }
    return issues;
  }

  /** The entry write a restored Single's values are judged and written under. */
  private restoredSingleWrite(
    tx: TransactionContext,
    slug: string,
    locale: string | null
  ): ReturnType<typeof storedFieldRead.entryWriteContext> {
    return storedFieldRead.entryWriteContext({
      kind: "single",
      slug,
      ...(locale === null ? {} : { locale }),
      connection: {
        db: tx,
        executor: tx.getDrizzle(),
        defaultLocale: this.localization?.defaultLocale ?? null,
      },
    });
  }

  /** The field-group rules a restored Single is written under: the person's. */
  private restoredSingleAccess(
    person: UserContext
  ): ReturnType<typeof fieldGroupWriteAccessOf> {
    return fieldGroupWriteAccessOf(
      { user: person, overrideAccess: false },
      this.fieldRuleVisitor
    );
  }

  /**
   * The field-group values of a restored document, taken out of it for their
   * own tables, as a Single's save takes them out.
   */
  private restoredFieldGroupValues(
    data: Record<string, unknown>,
    fieldConfigs: DynamicSingleRecord["fields"]
  ): Record<string, unknown> {
    const groups: Record<string, unknown> = {};
    (addressableFields(fieldConfigs) as unknown as typeof fieldConfigs).forEach(
      field => {
        if (isFieldGroupField(field) && data[field.name] !== undefined) {
          groups[field.name] = data[field.name];
          delete data[field.name];
        }
      }
    );
    return groups;
  }

  /**
   * Remove the document a Single holds, for a restore to put its own in
   * place: its field groups, its links, its rows in each language, its row.
   * Its version history stays, under the id it was recorded for.
   */
  private async removeSingleDocument(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    documentId: string
  ): Promise<void> {
    if (this.fieldGroupDataService) {
      await this.fieldGroupDataService.deleteComponentDataInTransaction(tx, {
        parentId: documentId,
        parentTable: singleMeta.tableName,
        fields: singleMeta.fields,
        // A field group left behind would stand beside the restored one.
        strict: true,
      });
    }
    await this.unlinkSingleDocument(tx, singleMeta, documentId);
    if (companion) {
      await tx.delete(companion.companionTableName, {
        and: [{ column: "_parent", op: "=", value: documentId }],
      });
    }
    await tx.delete(singleMeta.tableName, {
      and: [{ column: "id", op: "=", value: documentId }],
    });
  }

  /**
   * Take out of the document a Single holds under the restored id what a
   * restore writing over it in place puts back whole, as a collection's
   * entry's write-over does: its rows in each language the site keeps, its
   * links, and the instances of its field groups the restored document does
   * not hold, with the kept ones' rows in those languages. Its row stays, and
   * is written over (`putRestoredSingleRow`), as each kept instance's is; its
   * versions stay too, and so does a row in a language the site no longer
   * configures, its own or a kept instance's, which a restore neither writes
   * nor removes.
   */
  private async clearSingleRestoreTarget(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      id: string;
      documents: readonly RestoredDocument[];
    }
  ): Promise<void> {
    const { singleMeta, companion, id } = args;
    if (this.fieldGroupDataService) {
      await this.fieldGroupDataService.clearRestoreTargetInTransaction(tx, {
        parentId: id,
        parentTable: singleMeta.tableName,
        fields: singleMeta.fields,
        documents: args.documents.map(document => document.values),
      });
    }
    await this.unlinkSingleDocument(tx, singleMeta, id);
    const configured = (this.localization?.locales ?? []).map(
      locale => locale.code
    );
    if (companion && configured.length > 0) {
      await tx.delete(companion.companionTableName, {
        and: [
          { column: COMPANION_PARENT_COLUMN, op: "=", value: id },
          { column: COMPANION_LOCALE_COLUMN, op: "IN", value: configured },
        ],
      });
    }
  }

  /** Every link a Single's document holds through a junction table, removed. */
  private async unlinkSingleDocument(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    documentId: string
  ): Promise<void> {
    const unlinked: Record<string, string[]> = {};
    for (const field of singleMeta.fields) {
      if ("name" in field && field.name && usesJunctionTable(field)) {
        unlinked[field.name] = [];
      }
    }
    if (Object.keys(unlinked).length === 0) return;
    await this.queryService.replaceManyToManyLinks({
      executor: tx.getDrizzle<RelationshipDbExecutor>(),
      sourceTable: singleMeta.tableName,
      entryId: documentId,
      fields: singleMeta.fields,
      links: unlinked,
    });
  }

  /**
   * One restored document's values in one language, shaped by the steps a
   * Single's save shapes them with: its field groups and links taken out for
   * their own tables, and the rest as the row stores it.
   */
  private async shapeRestoredSingleValues(
    tx: TransactionContext,
    values: Record<string, unknown>,
    singleMeta: DynamicSingleRecord
  ): Promise<{
    row: Record<string, unknown>;
    groups: Record<string, unknown>;
    links: Record<string, string[]>;
  }> {
    const fieldConfigs = singleMeta.fields;
    const data = detachData(values);
    const groups = this.restoredFieldGroupValues(data, fieldConfigs);
    const reach = await passwordReachOf(
      fieldConfigs,
      this.fieldGroupDataService,
      tx.getDrizzle()
    );
    normalizeUploadFields(data, fieldConfigs);
    normalizeRelationshipFields(data, fieldConfigs);
    const links: Record<string, string[]> = {};
    for (const field of fieldConfigs) {
      const name = "name" in field ? field.name : undefined;
      if (typeof name !== "string" || !usesJunctionTable(field)) continue;
      const value = data[name];
      if (value === undefined) continue;
      delete data[name];
      links[name] = (
        Array.isArray(value) ? value : value === null ? [] : [value]
      ).map(String);
    }
    // A restore from a backup writes what the backup holds: never refused for a row id it carries.
    assignRepeaterRowIds(data, undefined, fieldConfigs, reach, {
      malformedIds: "keep",
    });
    coerceDateFieldsToDate(data, fieldConfigs);
    const row = restorableRowOf(
      keysToSnakeCase(serializeJsonFields(data, fieldConfigs)) as Record<
        string,
        unknown
      >,
      "single",
      singleMeta.tableName,
      fieldConfigs
    );
    return { row, groups, links };
  }

  /**
   * The rows of a restored Single that passed every check: its row, its row
   * in each language, its field groups in each language and its links, every
   * system column as given.
   */
  private async writeRestoredSingle(
    tx: TransactionContext,
    args: {
      entry: RestoredEntry;
      id: string;
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      documents: readonly RestoredDocument[];
      person: UserContext;
      /** The counters of the document the Single held, where it held one. */
      heldRevisions: HeldRevisions | undefined;
      /** Whether its row is the held one's, written over in place. */
      overwrite: boolean;
    }
  ): Promise<void> {
    const { id, singleMeta, companion } = args;
    const shapedRefs = companion
      ? await withComponentShapes(companion.localizedFields, tx.getDrizzle())
      : [];
    for (const [index, document] of args.documents.entries()) {
      // Each language's whole document: its shared values go on the row in
      // the first alone, and its field groups hold their shared fields
      // beside the language's own in every language.
      const shaped = await this.shapeRestoredSingleValues(
        tx,
        document.values,
        singleMeta
      );
      const split = companion
        ? splitLocalizedWrite(shaped.row, shapedRefs, "column")
        : { main: shaped.row, companion: {} };
      if (index === 0) {
        await this.putRestoredSingleRow(tx, args, split.main, shaped.links);
      }
      if (companion && document.locale !== null && document.language) {
        await insertRestoredLanguageRow(
          tx,
          this.adapter.dialect,
          {
            companionTableName: companion.companionTableName,
            writeLocale: document.locale,
            companionData: split.companion,
            hasStatus: companion.hasStatus,
          },
          id,
          document.language,
          args.heldRevisions
        );
      }
      await this.saveRestoredSingleGroups(
        tx,
        args,
        document.locale,
        shaped.groups
      );
    }
  }

  /**
   * A restored Single's own row, with every system column as given, and its
   * links: inserted, or written over in place where the Single holds the
   * document already (`overwrite`), with every column a field keeps on the
   * row that the restored document gives no value for emptied, so the row
   * holds what the document held and nothing a later save wrote, as a row
   * the restore inserted would.
   */
  private async putRestoredSingleRow(
    tx: TransactionContext,
    args: {
      entry: RestoredEntry;
      id: string;
      singleMeta: DynamicSingleRecord;
      heldRevisions: HeldRevisions | undefined;
      overwrite: boolean;
    },
    main: Record<string, unknown>,
    links: Record<string, string[]>
  ): Promise<void> {
    const { entry, id, singleMeta } = args;
    const row: Record<string, unknown> = {
      ...main,
      id,
      created_at: entry.createdAt,
      updated_at: entry.updatedAt,
      // Past the held counter where the Single held a document.
      _revision: restoredRevision(entry.revision, args.heldRevisions?.main),
      ...restoredChangerColumns(entry.changedBy),
      _changed_at: entry.changedAt,
    };
    // As on a collection entry: columns only where the Single has the Draft
    // and Published lifecycle.
    if (hasLifecycle(singleMeta)) {
      row.status = entry.status ?? null;
      row.first_published_at = entry.firstPublishedAt;
    }
    if (args.overwrite) {
      const table = singleMeta.tableName;
      // The columns the table has, read on the transaction: an update names
      // only those.
      const held =
        (
          await liveColumnNames(tx.getDrizzle(), this.adapter.dialect, [table])
        ).get(table.toLowerCase()) ?? new Set<string>();
      const emptied: Record<string, null> = {};
      for (const column of columnsDeclaredBy(singleMeta.fields)) {
        if (!(column in row) && held.has(column.toLowerCase())) {
          emptied[column] = null;
        }
      }
      const { id: _id, ...set } = row;
      await tx.update(
        table,
        { ...emptied, ...set },
        { and: [{ column: "id", op: "=", value: id }] }
      );
    } else {
      await tx.insert(singleMeta.tableName, row, { returning: [] });
    }
    if (Object.keys(links).length === 0) return;
    await this.queryService.replaceManyToManyLinks({
      executor: tx.getDrizzle<RelationshipDbExecutor>(),
      sourceTable: singleMeta.tableName,
      entryId: id,
      fields: singleMeta.fields,
      links,
    });
  }

  /**
   * A restored Single's field groups in one language, written by the field
   * groups' own write, as the person the run is for.
   */
  private async saveRestoredSingleGroups(
    tx: TransactionContext,
    args: { id: string; singleMeta: DynamicSingleRecord; person: UserContext },
    locale: string | null,
    groups: Record<string, unknown>
  ): Promise<void> {
    const fieldGroups = this.fieldGroupDataService;
    if (!fieldGroups) return;
    if (Object.keys(groups).length === 0) return;
    await withRuleLanguage(
      writeLanguagesFor(this.localization, locale ?? undefined),
      () =>
        fieldGroups.saveComponentDataInTransaction(tx, {
          parentId: args.id,
          parentTable: args.singleMeta.tableName,
          fields: args.singleMeta.fields,
          data: groups,
          locale: locale ?? undefined,
          req: { user: args.person },
          access: this.restoredSingleAccess(args.person),
          write: this.restoredSingleWrite(tx, args.singleMeta.slug, locale),
          // Each instance stored as given, under the id it was given, in
          // every language.
          exact: true,
        })
    );
  }

  /**
   * The rest of a Single document's snapshot in one language, read on the
   * transaction once its own row is: its links and read shape laid on that
   * row, and its field groups, with the resolver of their schemas a snapshot
   * tags them by. What a version or an event of the document reads.
   */
  private async readSingleComponentParts(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    entryId: string,
    /** The document's own row as read, given its links and read shape here. */
    parentRow: Record<string, unknown>,
    locale: string | undefined,
    /** Why they are read, for the log of a read that fails. */
    reason: string
  ): Promise<{
    components: Record<string, unknown>;
    resolve: (
      componentSlug: string
    ) => DynamicSingleRecord["fields"] | undefined;
  }> {
    const fields = singleMeta.fields;
    Object.assign(
      parentRow,
      await this.queryService.readManyToManyLinks({
        executor: tx.getDrizzle<RelationshipDbExecutor>(),
        sourceTable: singleMeta.tableName,
        entryId,
        fields,
      })
    );
    applyReadShape(
      parentRow,
      fields,
      singleMeta.tableName,
      await passwordReachOf(fields, this.fieldGroupDataService, tx.getDrizzle())
    );
    const service = this.fieldGroupDataService;
    const componentSchemas = service
      ? await resolveComponentFieldMap(fields, componentSlug =>
          service.getComponentFields(componentSlug, tx.getDrizzle())
        )
      : new Map<string, (typeof fields)[number][]>();
    const components = await readComponentSubtrees({
      fieldGroupDataService: service,
      tx,
      entryId,
      parentTable: singleMeta.tableName,
      fieldConfigs: fields,
      locale,
      reason,
      logContext: { slug: singleMeta.slug },
    });
    return {
      components,
      resolve: componentSlug => componentSchemas.get(componentSlug),
    };
  }

  /**
   * A restored Single's document in one language, read back on the
   * transaction as written: its row with that language's values and status,
   * its links, and its field groups, read-shaped as a save's event and
   * version read them.
   */
  private async readRestoredSingleParts(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    id: string,
    locale: string | undefined,
    /**
     * The document's row as its lock read it (`readSingleForCreation`), for
     * a read of the document a restore writes over: taken as it stands now,
     * its translations read under a lock too. On MySQL a plain read answers
     * from the snapshot the transaction's first plain read fixed, which a
     * save committed since is not in.
     */
    locked?: Record<string, unknown>
  ): Promise<{
    parentRow: Record<string, unknown>;
    components: Record<string, unknown>;
    resolve: (
      componentSlug: string
    ) => DynamicSingleRecord["fields"] | undefined;
  }> {
    const row =
      locked ??
      (await tx.selectOne<Record<string, unknown>>(singleMeta.tableName, {
        where: this.whereEq("id", id),
      }));
    const parentRow = convertTimestampsToCamelCase({ ...row });
    if (companion && locale !== undefined) {
      Object.assign(
        parentRow,
        await readCompanionValuesInTx(tx, companion, id, locale, parentRow, {
          forUpdate: locked !== undefined && this.adapter.dialect !== "sqlite",
        })
      );
      if (companion.hasStatus) {
        const own = await this.readCompanionStatusInTx(
          tx,
          companion,
          id,
          locale
        );
        if (own !== null) parentRow.status = own;
      }
    }
    const { components, resolve } = await this.readSingleComponentParts(
      tx,
      singleMeta,
      id,
      parentRow,
      locale,
      "restore-single-component-read"
    );
    return { parentRow, components, resolve };
  }

  /**
   * The document a Single holds, in each language a restore writes, keyed by
   * language (null for a Single with no languages): read on the transaction
   * as a save reads it (`restoredSingleDocument`).
   */
  private async heldSingleDocuments(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    /** The document's row as its lock read it. */
    row: Record<string, unknown>,
    documents: readonly RestoredDocument[]
  ): Promise<ReadonlyMap<string | null, Record<string, unknown>>> {
    const held = new Map<string | null, Record<string, unknown>>();
    for (const document of documents) {
      held.set(
        document.locale,
        await this.restoredSingleDocument(
          tx,
          singleMeta,
          companion,
          String(row.id),
          document.locale ?? this.localization?.defaultLocale,
          row
        )
      );
    }
    return held;
  }

  /**
   * A Single's document in one language as its save's hooks and events see
   * it: read back on the transaction and assembled, its field groups tagged.
   */
  private async restoredSingleDocument(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    companion: CompanionSchema | null,
    id: string,
    locale: string | undefined,
    /** The row as its lock read it, for a document a restore writes over. */
    locked?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const { parentRow, components, resolve } =
      await this.readRestoredSingleParts(
        tx,
        singleMeta,
        companion,
        id,
        locale,
        locked
      );
    return assembleDocument({
      parentRow: tagNestedComponentTypes(
        parentRow,
        singleMeta.fields,
        resolve
      ) as Record<string, unknown>,
      components: tagComponentTypes(components, singleMeta.fields, resolve),
    });
  }

  /**
   * What the restore write records of a Single once its rows and versions
   * are written, recorded here and nowhere else, so a run can hold it as
   * one: its history (a save for each version the run recorded where it
   * wrote over the same document, "created" for a document new to it), the
   * activity trail's save, and its webhook event, naming the document it
   * replaced. No hook runs here.
   */
  private async recordRestoredSingleSave(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      id: string;
      locale: string | null;
      status: string | null;
      /** The document the restore replaced, as a save reads it; null for none. */
      previous: Record<string, unknown> | null;
      /** Whether the Single held this same document before the restore. */
      sameDocument: boolean;
      runVersions: readonly RunVersion[];
      person: UserContext;
    }
  ): Promise<void> {
    const { singleMeta, id, person } = args;
    const slug = singleMeta.slug;
    const actor = actorForWrite(null, person);
    const subject = { kind: "single" as const, slug, id };
    if (args.sameDocument) {
      // Each version the restore recorded is a save in the Single's history, withdrawing an
      // approval whose content it changed, as an entry's restore does.
      for (const version of args.runVersions) {
        await recordSaveWithdrawingApprovals(
          tx,
          { adapter: this.adapter },
          {
            subject,
            actor,
            personName: person.name ?? null,
            locale: version.locale,
            toState: version.status,
            versionNo: version.versionNo,
          },
          translatedInPlace(singleMeta, singleMeta.fields)
        );
      }
    } else {
      await recordWriteEvent(
        tx,
        { adapter: this.adapter },
        {
          subject,
          kind: "created",
          actor,
          personName: person.name ?? null,
          toState: args.status,
        }
      );
    }
    await recordSingleSaveActivity(tx, {
      slug,
      entryId: id,
      label: singleMeta.label,
      locale: args.locale,
      actor,
    });
    if (!isOutboxRecordingActive("single", slug)) return;
    await recordMutationEvent(tx, {
      type: "single.updated",
      resource: {
        kind: "single",
        slug,
        id,
        ...(args.locale === null ? {} : { locale: args.locale }),
      },
      data: await this.restoredSingleDocument(
        tx,
        singleMeta,
        args.companion,
        id,
        args.locale ?? undefined
      ),
      previous: args.previous,
      fields: await this.restoredSingleEventFields(tx, singleMeta),
      actor,
    });
  }

  /** The fields a restored Single's events name, its field groups' expanded. */
  private restoredSingleEventFields(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord
  ): ReturnType<typeof expandComponentFields> {
    return expandComponentFields(singleMeta.fields, async componentSlug =>
      this.fieldGroupDataService
        ? await this.fieldGroupDataService.getComponentFields(
            componentSlug,
            tx.getDrizzle()
          )
        : null
    );
  }

  /**
   * Each restored language's status move, recorded on the path an entry's
   * restore records its moves by (`recordRestoredStatusMoves`): its publish
   * events, as a save of the Single names them, and its move in the Single's
   * history, naming the version the run recorded in that language, as an
   * entry's restore records them. Over the document the Single held under the
   * restored id (`held`), every restored language's move from what it held;
   * for a document new to it, a create's: the default language's from
   * nothing, as an entry restored as new records its publication. None where
   * the Single has no Draft and Published lifecycle.
   */
  private async recordRestoredSingleStatusMoves(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      id: string;
      documents: readonly RestoredDocument[];
      /** The document the Single held under the restored id; none for a new one. */
      held: Awaited<ReturnType<SingleMutationService["lockHeldSingle"]>>;
      runVersions: readonly RunVersion[];
      person: UserContext;
    }
  ): Promise<void> {
    const { singleMeta, id, person } = args;
    if (!hasLifecycle(singleMeta)) return;
    const slug = singleMeta.slug;
    const actor = actorForWrite(null, person);
    const previous = args.held?.previous ?? null;
    const isCreate = previous === null;
    const moves: RestoredLanguageMove[] = [];
    for (const document of isCreate
      ? args.documents.slice(0, 1)
      : args.documents) {
      moves.push(
        restoredLanguageMove(
          document.locale,
          await this.restoredSingleDocument(
            tx,
            singleMeta,
            args.companion,
            id,
            document.locale ?? undefined
          ),
          previous?.get(document.locale) ?? null
        )
      );
    }
    const fields = await this.restoredSingleEventFields(tx, singleMeta);
    await recordRestoredStatusMoves(moves, args.runVersions, {
      events: async move => {
        if (typeof move.to !== "string") return;
        // The moves an entry's status events are decided by, under the
        // Single's names for them: a Single records no `status_changed`.
        const types = statusEventsFor({
          from: move.from,
          to: move.to,
          isCreate,
        }).flatMap(type => SINGLE_STATUS_EVENTS[type] ?? []);
        for (const type of types) {
          await recordMutationEvent(tx, {
            type,
            resource: {
              kind: "single",
              slug,
              id,
              ...(move.locale === null ? {} : { locale: move.locale }),
            },
            data: move.document,
            previous: move.previous,
            fields,
            actor,
          });
        }
      },
      // The same moves in the Single's history, whatever its webhook
      // settings, as a save records them.
      history: (move, versionNo) =>
        recordTransitionEvents(
          tx,
          { adapter: this.adapter },
          {
            subject: { kind: "single", slug, id },
            actor,
            personName: person.name ?? null,
            isCreate,
            versionNo,
          },
          [
            {
              ...(move.locale === null ? {} : { locale: move.locale }),
              from: move.from,
              to: move.to,
            },
          ]
        ),
    });
  }

  /**
   * The versions that name the run, one in each language of the Single's
   * document, read back as written: each made by the person the run is for
   * and marked with the run. Recorded for the same document the Single held,
   * after every version it keeps, and for a document new to it that came
   * with no history (marked as imported). Where the Single keeps no history,
   * none.
   */
  private async recordRunSingleVersions(
    tx: TransactionContext,
    args: {
      singleMeta: DynamicSingleRecord;
      companion: CompanionSchema | null;
      id: string;
      documents: readonly RestoredDocument[];
      run: RestoreRun;
    }
  ): Promise<RunVersion[]> {
    const { singleMeta, companion, id } = args;
    if (!singleMeta.versions?.enabled) return [];
    const fields = singleMeta.fields;
    const recorded: RunVersion[] = [];
    for (const document of args.documents) {
      const { parentRow, components, resolve } =
        await this.readRestoredSingleParts(
          tx,
          singleMeta,
          companion,
          id,
          document.locale ?? undefined
        );
      const { versionNo } = await captureInTx(tx, this.versionCapture, {
        lifecycle: hasLifecycle(singleMeta),
        ref: { scopeKind: "single", scopeSlug: singleMeta.slug, entryId: id },
        contentStatus: parentRow.status,
        parts: {
          parentRow: tagNestedComponentTypes(
            parentRow,
            fields,
            resolve
          ) as Record<string, unknown>,
          components: tagComponentTypes(components, fields, resolve),
        },
        createdBy: args.run.person.id,
        importRunId: args.run.runId,
        locale: document.locale,
        changedParts: partsCreated(document.locale),
        // No retention here: each language's version is kept, and none the
        // document held before is pruned by them, as on a collection entry.
      });
      recorded.push({
        locale: document.locale,
        versionNo,
        status: typeof parentRow.status === "string" ? parentRow.status : null,
      });
    }
    return recorded;
  }

  /**
   * Rewrite one field of a Single on its live copy and on every pending draft
   * that holds it, in one transaction, without publishing anything: each
   * draft stays a draft and the Single's status is unchanged. See
   * `domains/versions/field-rewrite` for what a rewrite is.
   *
   * Judged from the version the caller read, under the Single's row lock: a
   * Single saved since is refused with `STALE_VERSION` and nothing changes.
   * There is no overwrite. Made for a person, it needs their permission both
   * to update and (where the Single has a publish lifecycle) to publish it,
   * since it changes what visitors see, and every field rule that applies to
   * their own update.
   *
   * It runs none of the Single's or its fields' save hooks, nor any
   * in-transaction handler: those are written for a whole document passing
   * through a save, and a rewrite changes one value in several copies. Where
   * the live copy changes, it records the `single.updated` event and the
   * Single's revalidation, as a save of the live copy does. A change to
   * drafts alone records neither, as a draft save records none.
   *
   * @experimental
   */
  async rewriteField(
    call: SingleFieldRewriteCall
  ): Promise<SingleResult<FieldRewriteResult>> {
    const slug = call.request.single;
    const staleWrite: StaleWriteHolder = {};
    const locked: { id?: string } = {};
    let check: VersionCheck = { kind: "unjudged" };
    let committed = false;
    try {
      // Refused first when the Single is removed from code, before any read
      // of its document, so a refused write changes nothing.
      await refuseWriteIfRemovedFromCode("single", slug);
      check = versionCheckFor(versionBodyOf(call.request), { exempt: false });
      const singleMeta = await resolveSingleForRequest(
        this.adapter,
        this.singleRegistryService,
        slug,
        this.logger,
        // A write: refused in production where the Single was never registered.
        { intent: "write" }
      );
      if (!singleMeta) {
        return {
          success: false,
          statusCode: 404,
          message: `Single "${slug}" not found`,
        };
      }
      const target = await this.singleRewriteTarget(call, singleMeta, check);
      const denied = await this.singleRewriteRefusal(call, singleMeta);
      if (denied) return { ...denied, data: undefined };
      // A shared field's rewrite changes what every language shows: while a language other than
      // the default is live, it is judged as a publish of the shared part is, told every language.
      // Asked here, off the transaction's connection; used under the row lock, where whether
      // another language is live is read. Keyed on what the Single keeps per language
      // (`keepsContentPerLanguageOf`), not on its translation table: one that keeps its
      // per-language values only in field groups has none.
      const sharedRewrite =
        target.judgedShared &&
        (await this.keepsContentPerLanguageOf(singleMeta))
          ? {
              refusal: await withRuleLanguage(
                writeLanguagesFor(this.localization, EVERY_LOCALE),
                () => this.singleRewriteRefusal(call, singleMeta)
              ),
            }
          : undefined;
      // Resolved before the transaction: they take a pooled connection.
      const grants =
        call.overrideAccess === true
          ? undefined
          : await resolvedCallerGrants(
              call.user,
              call.authenticatedScope,
              this.fieldRuleVisitor
            );
      const done = await this.adapter.transaction(tx =>
        this.rewriteSingleFieldInTx(tx, {
          call,
          singleMeta,
          ...target,
          check,
          staleWrite,
          grants,
          actor: actorForWrite(call.actor ?? null, call.user),
          locked,
          ...(sharedRewrite === undefined ? {} : { sharedRewrite }),
        })
      );
      committed = true;
      // A release holding the Single is judged again once the write is
      // durable, as after any save of it.
      const entryId = done.entryId;
      await this.afterCommit(() =>
        stopReleasesHolding({
          documents: [{ scopeKind: "single", scopeSlug: slug, entryId }],
        })
      );
      return {
        success: true,
        statusCode: 200,
        message: "The field was rewritten.",
        data: { version: done.version, copies: done.copies },
        eventRecorded: done.eventRecorded,
        // The live copy changed, so the Single's pages revalidate.
        revalidationIntent: done.liveChanged
          ? buildSingleRevalidationIntent(
              slug,
              readRevalidateConfig(singleMeta)
            )
          : undefined,
        committed: true,
      };
    } catch (error) {
      // Out of date: answered after the rollback, from the Single as it is now.
      if (staleWrite.at && locked.id && check.kind === "judge") {
        const refused = buildSingleErrorResult(
          await staleVersionErrorFor(poolRevisionReader(this.adapter), {
            dialect: this.adapter.dialect,
            scopeKind: "single",
            slug,
            id: locked.id,
            given: check.given,
            at: staleWrite.at,
            reader: {
              user: call.user,
              trusted: fieldTrustOf(call),
              authenticatedScope: call.authenticatedScope,
            },
          }),
          "Failed to rewrite the field",
          this.adapter.dialect
        );
        return { ...refused, data: undefined };
      }
      rethrowIfRuleCouldNotRun(error);
      // A refusal thrown inside the transaction comes back wrapped by the
      // adapter: answered as itself.
      const cause = (error as { cause?: unknown } | null)?.cause;
      return {
        ...buildSingleErrorResult(
          await asNotMigrated(
            cause instanceof NextlyError ? cause : error,
            singleNotMigrated(this.singleRegistryService, slug, {
              trusted: fieldTrustOf(call),
            }),
            { written: committed }
          ),
          "Failed to rewrite the field",
          this.adapter.dialect,
          { written: committed }
        ),
        data: undefined,
        committed,
      };
    }
  }

  /**
   * The field a Single's rewrite names and where it is stored, judged before
   * anything of the Single is read: a field it may rewrite, translated or
   * shared as its translations table stores it, and the language it reaches.
   */
  private async singleRewriteTarget(
    call: SingleFieldRewriteCall,
    singleMeta: DynamicSingleRecord,
    check: VersionCheck
  ): Promise<{
    field: string;
    companion: CompanionSchema | null;
    translatedIn: string | null;
    /**
     * Whether its rewrite changes a value every language shows: a field the storage does not keep
     * translated whole (`translatedAsStored`), a group or repeater keeping text inside included,
     * whose rows and shared values are every language's though its text is written in one.
     */
    judgedShared: boolean;
  }> {
    // Looked up among the fields stored at the document's top level, and
    // refused where storage keeps it in tables of its own, by storage's own
    // predicates.
    // On the pool, before the transaction, as the field groups' schemas are.
    const reach = await passwordReachOf(
      singleMeta.fields,
      this.fieldGroupDataService
    );
    const field = assertRewritableField(
      addressableFields(singleMeta.fields) as unknown as RewritableFieldShape[],
      call.request.field,
      f => isFieldGroupField(f) || usesJunctionTable(f),
      f => reachesPasswordField([f], reach)
    );
    const companion = this.translationsOf(singleMeta);
    // Asked on the pool before the transaction, which only consults it.
    const ready = await this.translationsReady(singleMeta, companion);
    const translated =
      companion?.localizedFields.some(f => f.name === field.name) === true;
    // A translated value has nowhere to be written until its table exists.
    if (translated && !ready) {
      throw NextlyError.conflict({
        reason: "state",
        message: companionNotReadyMessage("single"),
        logContext: {
          cause: "field-rewrite-without-companion",
          single: singleMeta.slug,
        },
      });
    }
    const locale = rewriteLocaleFor(
      call.request,
      translated,
      this.localization
    );
    // A translated field's language is judged on its own counter, so the
    // version must be a read of that language.
    if (translated && check.kind === "judge") {
      judgedLanguage(check.given, locale);
    }
    // The field groups' translations, read before the transaction, which
    // only consults their readiness: unread, a language's would be skipped.
    await this.fieldGroupDataService?.assertLocalizedFieldGroupsWritable({
      fields: singleMeta.fields,
      data: {},
      locale: undefined,
    });
    return {
      field: field.name ?? call.request.field,
      companion: ready ? companion : null,
      translatedIn: translated ? (locale ?? null) : null,
      judgedShared: !translatedAsStored(
        companion?.localizedFields,
        singleMeta.fields
      ).whole.has(field.name ?? call.request.field),
    };
  }

  /**
   * Whether a person may rewrite the Single: their update of it and, where it
   * has a publish lifecycle, their publish of it, since a rewrite changes the
   * live copy. Never route-authorized: a route attests an update, never a
   * publish. Null for the system, which asks neither.
   */
  private async singleRewriteRefusal(
    call: SingleFieldRewriteCall,
    singleMeta: DynamicSingleRecord
  ): Promise<SingleResult | null> {
    if (call.overrideAccess === true) return null;
    const ask = (operation: "update" | "publish") =>
      checkSingleAccess({
        slug: singleMeta.slug,
        operation,
        user: call.user,
        overrideAccess: false,
        routeAuthorized: false,
        rbacAccessControlService: this.rbacAccessControlService,
        visitor: this.fieldRuleVisitor,
        authenticatedScope: call.authenticatedScope,
        logger: this.logger,
      });
    const update = await ask("update");
    if (update) return update;
    return (singleMeta as { status?: boolean }).status === true
      ? ask("publish")
      : null;
  }

  /**
   * The languages that show the Single live, as `tx` reads it under the rewrite's row lock: each
   * whose own status is published, and the default where the Single itself is; where languages
   * keep no status of their own, every configured language once the Single is published.
   */
  private async languagesShowingLiveSingle(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string
  ): Promise<string[]> {
    const configured = (this.localization?.locales ?? []).map(l => l.code);
    // A Single with no Draft/Published lifecycle shows every save at once, in every language.
    if (args.singleMeta.status !== true) return configured;
    const main = await tx.selectOne<{ status?: unknown }>(
      args.singleMeta.tableName,
      {
        columns: ["status"],
        where: this.whereEq("id", entryId),
      }
    );
    const companion = args.companion;
    if (companion?.hasStatus !== true) {
      return main?.status === "published" ? configured : [];
    }
    const live = await this.livePartsOn(tx, {
      companion,
      // Read, not resolved: a query against a missing relation on this transaction would abort it
      // on PostgreSQL.
      readiness: cachedCompanionReadiness(
        this.adapter,
        companion.companionTableName
      ),
      entryId,
      mainStatus: main?.status,
    });
    const defaultLocale = this.localization?.defaultLocale;
    return configured.filter(
      locale =>
        live.languages.includes(locale) ||
        (locale === defaultLocale && live.shared)
    );
  }

  /** The body of {@link rewriteField}, in its transaction. */
  private async rewriteSingleFieldInTx(
    tx: TransactionContext,
    args: SingleRewriteInTx
  ): Promise<{
    entryId: string;
    version: string;
    copies: FieldRewriteCopy[];
    liveChanged: boolean;
    eventRecorded: boolean;
  }> {
    const { singleMeta, call, field, translatedIn, companion } = args;
    const slug = singleMeta.slug;
    // The lock every save and publish of the Single takes, so nothing moves
    // the copies between the judgement below and the writes.
    const entryId = await this.lockedSingleRowId(
      tx,
      singleMeta.tableName,
      slug,
      undefined,
      "field-rewrite-single-replaced"
    );
    if (entryId === undefined) {
      throw NextlyError.notFound({
        message: "This Single has no document to rewrite.",
        logContext: { reason: "field-rewrite-single-missing", single: slug },
      });
    }
    args.locked.id = entryId;
    // The main row's counter moves with every save of the live copy's shared
    // values and of any draft, so one version covers every copy a rewrite
    // reaches. The languages the given version names are judged with it.
    const languagesTable = translationTableOf(companion);
    const given = givenOf(args.check);
    await refuseIfMainMoved(
      tx,
      this.adapter.dialect,
      args.check,
      {
        table: singleMeta.tableName,
        id: entryId,
        languages: languagesJudged(
          languagesTable,
          given ? Object.keys(given.languages) : undefined
        ),
      },
      args.staleWrite
    );
    const ref = { scopeKind: "single" as const, scopeSlug: slug, entryId };
    const liveBefore = await this.rewriteLiveSingle(tx, args, entryId);
    const workingDrafts = await new VersionsRepository(tx).findAllWorkingDrafts(
      ref
    );
    const decided = await proposeRewriteCopies({
      set: call.request.set,
      field,
      translatedIn,
      liveValue: liveBefore.value,
      workingDrafts,
      // Reduced as a save reduces it: a populated reference stores its id.
      stored: value => singleRewritePayload(singleMeta.fields, field, value),
    });
    // A rewrite of a field kept on the shared row, or one whose copies change a container's
    // structure or shared values, changes what every language shows: while another language is
    // live it is judged as a publish of the shared part is, the person's update and publish told
    // every language (the refusal asked before the transaction), and each live language's field
    // rules as each copy is judged. One changing only a container's text in its own language is
    // judged in that language alone (`rewriteChangesShared`), read off the copies decided under
    // the lock.
    const judgedIn =
      args.sharedRewrite !== undefined &&
      rewriteChangesShared(
        decided,
        companion === null
          ? undefined
          : (
              await withComponentShapes(
                companion.localizedFields,
                tx.getDrizzle()
              )
            ).find(ref => ref.name === field)
      )
        ? sharedRewriteJudgedIn({
            showing: await this.languagesShowingLiveSingle(tx, args, entryId),
            // The language the rewrite's own checks are told: a translated field's own, the
            // default for a shared one's.
            rewrittenIn: translatedIn ?? this.localization?.defaultLocale,
            defaultLocale: this.localization?.defaultLocale,
            refusal: args.sharedRewrite.refusal,
          })
        : null;
    let keys: ReturnType<typeof partKeysOf> | undefined;
    // Each other language showing a shared rewrite is asked its field rules of the copy as it is
    // shown it, laid over its own live document (`rewriteShownIn`); each read once, on `tx`. Each
    // copy's own rules read it over its own document (`rewriteDocuments`).
    const documents = rewriteDocuments({
      live: liveBefore.document,
      translatedIn,
      localization: this.localization,
      read: locale =>
        this.rewriteLiveSingle(
          tx,
          { ...args, translatedIn: locale },
          entryId
        ).then(live => live.document),
      editorsView: (locale, live) =>
        this.asItsEditorsSeeIt({
          slug,
          singleMeta,
          stored: { ...live, id: entryId },
          locale: locale ?? undefined,
          tx,
        }),
    });
    await judgeRewriteCopies(decided, (copy, value, current) =>
      judgeRewrittenCopy({
        languages: judgedIn,
        copy,
        own: () =>
          this.assertSingleRewriteAllowed(tx, args, entryId, {
            copy,
            value,
            current,
            documents,
          }),
        shownIn: async locale => {
          const read = documents.liveIn(locale);
          keys ??= partKeysOf(singleMeta.fields, {
            executor: tx.getDrizzle(),
          });
          const live = await read;
          await this.refuseSingleRewriteByFieldRules(tx, args, entryId, {
            copy,
            ...rewriteShownIn({
              field,
              value,
              current,
              keys: await keys,
              live,
            }),
            standing: live,
          });
        },
      })
    );
    // A change to the live copy outside any publish: what governs publishing is asked, under
    // the row lock and before anything is written, whether published content may change in
    // place. A workflow lets it only past review, since no approval covers it.
    if (decided.liveChanges) {
      await refuseLiveRewrite(tx, {
        scope: { kind: "single", slug },
        entryId,
        translatedIn,
        caller: call,
        withoutReview: call.request.withoutReview,
      });
    }
    const localized = companion !== null;
    // Read before the live copy moves: a language change already behind on
    // another field keeps its base (`moveRewrittenDraftBases`).
    const behindBefore = await draftsBehindLive(tx, {
      localized,
      field,
      translatedIn,
      ref,
      liveBefore,
      slots: decided.held,
    });
    // The live copy as events carry it, before the write.
    const previous = decided.liveChanges
      ? await this.singleEventDocument(tx, args, entryId)
      : null;
    if (decided.liveChanges) {
      await this.writeRewrittenSingleValue(tx, args, entryId, {
        value: decided.liveValue,
        stored: liveBefore.value,
        // The Single's own counter moves with its shared values and with any
        // draft; a translated value alone moves only its language's.
        movesMain: translatedIn === null || decided.drafts.length > 0,
      });
    } else if (decided.drafts.length > 0) {
      // Only drafts move: the Single's version still does, as a draft save's
      // does, so a later save from an older read is refused.
      await bumpDocumentRevision(
        tx,
        singleMeta.tableName,
        { id: entryId },
        args.actor
      );
    }
    const liveAfter = await this.rewriteLiveSingle(tx, args, entryId);
    const versionNo = decided.liveChanges
      ? await this.captureRewrittenSingle(tx, args, entryId)
      : null;
    // Pinned before the drafts are saved, so their retention keeps the
    // version the bases now name.
    if (decided.liveChanges) {
      await moveRewrittenDraftBases(tx, {
        localized,
        translatedIn,
        ref,
        slots: decided.held,
        behindBefore,
        liveAfter,
      });
    }
    const copies = await this.saveRewrittenSingleCopies(tx, args, {
      ref,
      decided,
      liveAfter: liveAfter.document,
      versionNo,
    });
    const eventRecorded = previous
      ? await this.recordRewrittenSingleLive(tx, args, entryId, previous)
      : false;
    const version = await documentVersionOn(tx, {
      dialect: this.adapter.dialect,
      table: singleMeta.tableName,
      id: entryId,
      languagesTable,
      localization: this.localization,
      locale: translatedIn ?? undefined,
    });
    return {
      entryId,
      version: version ?? "",
      copies,
      liveChanged: decided.liveChanges,
      eventRecorded,
    };
  }

  /**
   * Save each draft whose value a rewrite moved, as a save of it is, each
   * still a draft, and record the rewrite in the Single's history. Answers
   * every copy the rewrite changed.
   */
  private async saveRewrittenSingleCopies(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    copies: {
      ref: VersionRef;
      decided: RewriteCopiesDecided;
      liveAfter: Record<string, unknown>;
      versionNo: number | null;
    }
  ): Promise<FieldRewriteCopy[]> {
    const { singleMeta, call, field, translatedIn, companion } = args;
    // Each draft whose value moved, saved as a save of it is, each still a
    // draft.
    const reach = await passwordReachOf(
      singleMeta.fields,
      this.fieldGroupDataService,
      tx.getDrizzle()
    );
    const saved: { versionNo: number | null; locale: string | null }[] = [];
    for (const { slot, value } of copies.decided.drafts) {
      const versionNo = await saveRewrittenDraft(tx, this.versionCapture, {
        ref: copies.ref,
        field,
        fields: singleMeta.fields,
        reach,
        slot,
        // Already reduced to the references it stands for (`stored` above),
        // as the live write and a held save store it.
        value,
        liveAfter: copies.liveAfter,
        maxPerDoc: singleMeta.versions?.maxPerDoc,
        rewrittenBy: call.user?.id ?? null,
        // A Single without languages keeps its field groups in the default
        // language, as its saves record them.
        componentLocale: this.localization?.defaultLocale ?? null,
      });
      saved.push({ versionNo, locale: slot.locale });
    }
    // An approval no longer holds over content the rewrite changed: each changed copy withdraws
    // it as a save of that copy does, as an entry's rewrite does (`withdrawApprovalsOnRewrite`).
    await withdrawApprovalsOnRewrite(
      tx,
      { adapter: this.adapter },
      {
        document: {
          scopeKind: "single",
          scopeSlug: singleMeta.slug,
          entryId: copies.ref.entryId,
        },
        actor: args.actor,
        personName: call.user?.name ?? null,
        inPlaceTranslated: translatedInPlace(singleMeta, singleMeta.fields),
      },
      [
        ...(copies.versionNo !== null
          ? [
              {
                versionNo: copies.versionNo,
                locale: translatedIn ?? null,
                live: true,
              },
            ]
          : []),
        ...saved.map(save => ({ ...save, live: false })),
      ]
    );
    const changed = rewrittenCopies(copies.decided);
    // A rewrite that changed nothing records nothing.
    if (changed.length > 0) {
      await recordWriteEvent(
        tx,
        { adapter: this.adapter },
        {
          subject: {
            kind: "single",
            slug: singleMeta.slug,
            id: copies.ref.entryId,
          },
          ...fieldRewriteEvent({
            field,
            copies: changed,
            reason: call.request.reason,
            actor: args.actor,
            personName: call.user?.name ?? null,
            plugin: call.plugin,
            versionNo: copies.versionNo,
            localized: companion !== null,
            translatedIn,
          }),
        }
      );
    }
    return changed;
  }

  /**
   * The live Single as a rewrite reads it, on its transaction: as a version
   * snapshot holds it (passwords and server-only columns left out), with the
   * rewritten language's translations over it for a translated field, its
   * shared fields, and the field's current live value.
   */
  private async rewriteLiveSingle(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string
  ): Promise<RewriteLiveShared & { value: unknown }> {
    const { singleMeta, field, translatedIn, companion } = args;
    const { live, shared, views } = await this.liveSharedDocument(
      tx,
      singleMeta,
      entryId,
      companion,
      translatedIn
    );
    const translations =
      translatedIn !== null && companion
        ? this.queryService.deserializeJsonFields(
            (await readCompanionValuesInTx(
              tx,
              companion,
              entryId,
              translatedIn,
              // A repeater's or group's text is laid on the live structure.
              live
            )) as SingleDocument,
            singleMeta.fields
          )
        : {};
    const document: Record<string, unknown> = { ...live, ...translations };
    // A field inside an unnamed layout group is decoded by its own type too,
    // so a JSON value reaches `set.from` parsed.
    Object.assign(
      document,
      this.queryService.deserializeJsonFields(
        { [field]: document[field] } as SingleDocument,
        storedAtTopLevel(singleMeta.fields)
      )
    );
    applyReadShape(
      document,
      singleMeta.fields,
      singleMeta.tableName,
      await passwordReachOf(
        singleMeta.fields,
        this.fieldGroupDataService,
        tx.getDrizzle()
      )
    );
    return { shared, views, document, value: document[field] };
  }

  /**
   * Refuse a copy's new value that a field rule keeps from the person the rewrite is made for,
   * judged on the copy as an update of it is, against the value it replaces, in the form the write
   * stores both. Laid over `standing`, the document of the language the rules are asked in, where
   * one is given (`refuseRewriteKeptByFieldRules`). Nothing for the system.
   */
  private async refuseSingleRewriteByFieldRules(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string,
    judged: {
      copy: FieldRewriteCopy;
      value: unknown;
      current: unknown;
      standing?: Record<string, unknown>;
    }
  ): Promise<void> {
    const { singleMeta, field, call } = args;
    if (call.overrideAccess === true) return;
    const slug = singleMeta.slug;
    const fields = singleMeta.fields;
    await refuseRewriteKeptByFieldRules({
      field,
      written: singleRewritePayload(fields, field, judged.value),
      current: singleRewritePayload(fields, field, judged.current),
      copy: judged.copy,
      rules: {
        fields: storedAtTopLevel(fields),
        source: this.fieldGroupDataService,
        access: {
          ...fieldGroupWriteAccessOf(
            {
              user: call.user,
              overrideAccess: false,
              authenticatedScope: call.authenticatedScope,
            },
            this.fieldRuleVisitor
          ),
          grants: args.grants,
        },
        executor: tx.getDrizzle(),
        ownRules: (document, entry) =>
          applyFieldWriteAccess({
            kind: "single",
            slug,
            data: document,
            operation: "update",
            user: call.user,
            authenticatedScope: call.authenticatedScope,
            overrideAccess: false,
            id: entryId,
            grants: args.grants,
            entry,
          }),
      },
      logContext: { single: slug },
      ...(judged.standing === undefined ? {} : { standing: judged.standing }),
    });
  }

  /**
   * Refuse a copy's new value that a save would not take: one a field rule
   * keeps from the person it is made for, or one the field's own checks
   * refuse, named with the copy it was for. Nothing is written yet, and
   * nothing is read off the transaction.
   */
  private async assertSingleRewriteAllowed(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string,
    judged: {
      copy: FieldRewriteCopy;
      value: unknown;
      current: unknown;
      /** Where the copy's own document is read, which its rules read the new value over. */
      documents: RewriteDocuments;
    }
  ): Promise<void> {
    const { singleMeta, field, call, companion } = args;
    const { copy, value } = judged;
    const slug = singleMeta.slug;
    const fields = singleMeta.fields;
    const written = singleRewritePayload(fields, field, value);
    await this.refuseSingleRewriteByFieldRules(tx, args, entryId, {
      copy,
      value,
      current: judged.current,
      standing: await judged.documents.standing(copy),
    });
    const defaultLocale = this.localization?.defaultLocale ?? null;
    const issues = await validateEntryData(
      relationshipValidationView({ [field]: written }, fields),
      attachFieldValidators("single", slug, fields),
      {
        mode: "update",
        req: call.user ? { user: call.user } : {},
        // A component inside a group or repeater, judged with its schema
        // read on the transaction.
        componentFields: await containedComponentResolver(
          fields,
          async componentSlug =>
            (await this.fieldGroupDataService?.getComponentFields(
              componentSlug,
              tx.getDrizzle()
            )) ?? null
        ),
        localizedFieldNames: new Set(
          (companion?.localizedFields ?? []).map(f => f.name)
        ),
        // Another language may leave a required translated field blank, as
        // a save in that language may.
        enforceLocalizedRequired:
          copy.locale === null || copy.locale === defaultLocale,
        write: {
          ...storedFieldRead.entryWriteContext({
            kind: "single",
            slug,
            ...(copy.locale === null ? {} : { locale: copy.locale }),
            // Every stored read a validator makes runs on the rewrite's own
            // transaction, which already holds the Single's row.
            connection: { db: tx, executor: tx.getDrizzle(), defaultLocale },
          }),
          // Who the rewrite is made as, as its field rules judge it.
          caller: fieldWriteCaller(
            {
              ...(call.user === undefined ? {} : { user: call.user }),
              ...(call.overrideAccess === undefined
                ? {}
                : { overrideAccess: call.overrideAccess }),
              ...(call.authenticatedScope === undefined
                ? {}
                : { authenticatedScope: call.authenticatedScope }),
              ...(args.grants === undefined ? {} : { grants: args.grants }),
              visitor: this.fieldRuleVisitor,
            },
            tx.getDrizzle()
          ),
        },
      }
    );
    refuseRewrittenValue(issues, copy);
  }

  /**
   * Write a copy's new value to the live Single: its row, or its language's
   * row of the translations table for a translated field, shaped as a save
   * shapes it, with the counters a save of that value moves moved once.
   */
  private async writeRewrittenSingleValue(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string,
    write: { value: unknown; stored: unknown; movesMain: boolean }
  ): Promise<void> {
    const { singleMeta, field, translatedIn, companion } = args;
    const fields = storedAtTopLevel(singleMeta.fields);
    const data: Record<string, unknown> = {
      [field]: singleRewritePayload(singleMeta.fields, field, write.value),
    };
    // Repeater rows keep their ids against the live value, as a save's do.
    assignRepeaterRowIds(
      data,
      { [field]: write.stored },
      fields,
      await passwordReachOf(
        singleMeta.fields,
        this.fieldGroupDataService,
        tx.getDrizzle()
      ),
      // A field rewrite writes what the system holds: never refused for a row id.
      { malformedIds: "keep" }
    );
    coerceDateFieldsToDate(data, fields);
    const columns = stripImmutableSystemFields(
      keysToSnakeCase(serializeJsonFields(data, fields)) as Record<
        string,
        unknown
      >,
      "single",
      singleMeta.tableName,
      fields
    );
    // A translated value goes to its language's row, and leaves the main one.
    const {
      main,
      companion: translation,
      sharedStructures,
    } = translatedIn !== null && companion
      ? splitLocalizedWrite(
          columns,
          // Split by the refs a save splits by: a container placing a component
          // read with the component's fields, so its text goes to the
          // language's overlay. A rewrite refuses a field holding a field group
          // before this, so today nothing here places one, and the read costs
          // nothing then (`withComponentShapes` returns the refs as they are).
          await withComponentShapes(companion.localizedFields, tx.getDrizzle()),
          "column"
        )
      : {
          main: columns,
          companion: {} as Record<string, unknown>,
          sharedStructures: [] as SharedStructureWritten[],
        };
    // A repeater's or group's structure is the main row's, every language's:
    // a translated rewrite that changes it (a row removed, added or moved)
    // moves the document's own counter, as a save of it does, so a save read
    // before it is refused. One that changes only the text inside moves only
    // the language's.
    const structureMoved = sharedStructures.some(
      written =>
        !sameStructure(
          splitSharedStructure(write.stored, written.shape).structure,
          written.structure
        )
    );
    const at = new Date();
    await tx.update(
      singleMeta.tableName,
      {
        ...main,
        updated_at: at,
        ...(write.movesMain || structureMoved
          ? revisionBumpColumns(args.actor, at)
          : {}),
      },
      this.whereEq("id", entryId)
    );
    if (translatedIn === null || !companion) return;
    // The language row's version is claimed where the version given names
    // it; the main row's was judged under the lock already.
    const given = givenOf(args.check);
    const { claimed } = await refuseIfLanguageMoved(
      tx,
      this.adapter.dialect,
      args.check,
      {
        table: singleMeta.tableName,
        id: entryId,
        languagesTable: companion.companionTableName,
        judged:
          given && Object.hasOwn(given.languages, translatedIn)
            ? translatedIn
            : undefined,
        written: translatedIn,
      },
      args.actor,
      args.staleWrite
    );
    await recordSingleUnrecordedBehind(this.provenanceDeps, tx, {
      slug: singleMeta.slug,
      entryId,
      locale: translatedIn,
      values: translation,
      localizedFields: companion.localizedFields,
      languagesTable: companion.companionTableName,
      companionTable: companion.table,
    });
    await writeCompanionValues({
      tx,
      dialect: this.adapter.dialect,
      companionTableName: companion.companionTableName,
      entryId,
      locale: translatedIn,
      values: translation,
      savedBy: args.actor,
      revisionClaimed: claimed,
    });
    // A row the rewrite removed takes its text with it in every language, as
    // a save's removal does.
    await dropRemovedRowsText(this.provenanceDeps, tx, {
      slug: singleMeta.slug,
      entryId,
      companion,
      written: sharedStructures,
      // The field's value as the rewrite found it, and the language it wrote.
      before: { [field]: write.stored },
      writtenLocales: [translatedIn],
    });
    // Where the rewritten value came from, as any live write records it.
    await recordSingleProvenance(this.provenanceDeps, tx, {
      slug: singleMeta.slug,
      entryId,
      locale: translatedIn,
      values: translation,
      // A container's overlay is recorded with the structure the rewrite put
      // on the main row, as a save records it.
      structures: main,
      localizedFields: await withComponentShapes(
        companion.localizedFields,
        tx.getDrizzle()
      ),
      languagesTable: companion.companionTableName,
      companionTable: companion.table,
      savedBy: args.actor,
    });
  }

  /**
   * The language a rewrite's live copy is recorded and announced in: the
   * translated field's own, or for a shared field the default one, whose
   * translations and translated field groups the Single shows beside it, as
   * a save of a shared field reads them. None for a site without languages.
   */
  private rewriteViewLocale(args: SingleRewriteInTx): string | undefined {
    return args.translatedIn ?? this.localization?.defaultLocale;
  }

  /**
   * A version of the live Single as the rewrite left it, as a save of it
   * records one, in the language {@link rewriteViewLocale} names, with that
   * language's own status. Null where the Single keeps no versions, or the
   * snapshot matches the last one.
   */
  private async captureRewrittenSingle(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string
  ): Promise<number | null> {
    const { singleMeta, companion, call } = args;
    if (!singleMeta.versions?.enabled) return null;
    const fields = singleMeta.fields;
    const row = await tx.selectOne<Record<string, unknown>>(
      singleMeta.tableName,
      { where: this.whereEq("id", entryId) }
    );
    const parentRow = convertTimestampsToCamelCase({ ...(row ?? {}) });
    const locale = this.rewriteViewLocale(args);
    // A translated rewrite records its language; a shared one records the
    // default language's translations with it where that language has a row,
    // as a save of a shared field does.
    let inLanguage = args.translatedIn !== null;
    if (companion && locale !== undefined) {
      const translations = await readCompanionValuesInTx(
        tx,
        companion,
        entryId,
        locale,
        // A repeater's or group's text is laid on the structure this row holds.
        parentRow
      );
      Object.assign(parentRow, translations);
      // The language's row is its state even where every value in it is
      // blank, as a save of a shared field reads it: recorded with it, a
      // restore can put those blanks back.
      if (
        await companionRowExists(
          tx.getDrizzle<Parameters<typeof companionRowExists>[0]>(),
          companion.table,
          entryId,
          locale,
          cachedCompanionReadiness(this.adapter, companion.companionTableName)
        )
      ) {
        inLanguage = true;
      }
    }
    // A snapshot of a language records that language's own status: a draft
    // translation is never recorded as published.
    if (inLanguage && companion?.hasStatus && locale !== undefined) {
      const own = await this.readCompanionStatusInTx(
        tx,
        companion,
        entryId,
        locale
      );
      if (own !== null) parentRow.status = own;
    }
    // Its many-to-many fields' links, which neither the row nor its
    // translations have a column for, as every version of the Single records
    // them.
    const { components, resolve } = await this.readSingleComponentParts(
      tx,
      singleMeta,
      entryId,
      parentRow,
      locale,
      "field-rewrite-single-component-read"
    );
    const { versionNo } = await captureInTx(tx, this.versionCapture, {
      onlyIfChanged: true,
      lifecycle: hasLifecycle(singleMeta),
      ref: { scopeKind: "single", scopeSlug: singleMeta.slug, entryId },
      contentStatus: parentRow.status,
      parts: {
        parentRow: tagNestedComponentTypes(
          parentRow,
          fields,
          resolve
        ) as Record<string, unknown>,
        components: tagComponentTypes(components, fields, resolve),
      },
      createdBy: call.user?.id ?? null,
      locale:
        inLanguage || carriesComponentValues(fields) ? (locale ?? null) : null,
      changedParts: partOfRewrittenField(args.translatedIn),
      maxPerDoc: singleMeta.versions.maxPerDoc,
    });
    return versionNo;
  }

  /**
   * The live Single as the `single.updated` event and the activity trail
   * carry it, in the language {@link rewriteViewLocale} names.
   */
  private async singleEventDocument(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string
  ): Promise<Record<string, unknown>> {
    const { singleMeta, companion } = args;
    const row = await tx.selectOne<Record<string, unknown>>(
      singleMeta.tableName,
      { where: this.whereEq("id", entryId) }
    );
    const locale = this.rewriteViewLocale(args);
    const inLanguage = companion !== null && locale !== undefined;
    return buildSingleWebhookDoc(
      this.fieldGroupDataService,
      tx,
      entryId,
      singleMeta.tableName,
      row ?? {},
      singleMeta.fields,
      companion,
      companion !== null,
      inLanguage
        ? await readCompanionLocaleValues(
            this.adapter,
            tx,
            companion,
            entryId,
            locale
          )
        : {},
      locale,
      // A language's own status, where each language publishes on its own.
      inLanguage && companion.hasStatus
        ? ((await this.readCompanionStatusInTx(
            tx,
            companion,
            entryId,
            locale
          )) ?? undefined)
        : undefined
    );
  }

  /**
   * What a rewrite of the live Single records beside its writes: the media
   * it now uses, its row in the activity trail and the `single.updated`
   * event. Answers whether that event was recorded.
   */
  private async recordRewrittenSingleLive(
    tx: TransactionContext,
    args: SingleRewriteInTx,
    entryId: string,
    previous: Record<string, unknown>
  ): Promise<boolean> {
    const { singleMeta, companion, translatedIn, actor } = args;
    const slug = singleMeta.slug;
    const data = await this.singleEventDocument(tx, args, entryId);
    const { recordSingleMediaUsage } = await import("./single-media-usage");
    await recordSingleMediaUsage(tx, this.mediaUsageDeps(), {
      slug,
      rowId: entryId,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields,
      companion,
    });
    // An edit of the live copy, and no change to whether it is live.
    await recordSingleSaveActivity(tx, {
      slug,
      entryId,
      label: singleMeta.label,
      locale: translatedIn,
      actor,
      data,
      previous,
      // The Single's component rows, whose own stamps are not a change.
      componentRows: componentRowPaths(singleMeta.fields),
      publication: {
        statusAfter: undefined,
        statusBefore: undefined,
        promotedPendingEdits: false,
        restores: false,
        requestEdits: true,
      },
    });
    const service = this.fieldGroupDataService;
    return recordMutationEvent(tx, {
      type: "single.updated",
      resource: {
        kind: "single",
        slug,
        id: entryId,
        ...(translatedIn === null ? {} : { locale: translatedIn }),
      },
      data,
      previous,
      // Expanded on the transaction, so a component's secret and hidden
      // fields are stripped from the payload too.
      fields: await expandComponentFields(
        singleMeta.fields,
        async componentSlug =>
          service
            ? await service.getComponentFields(componentSlug, tx.getDrizzle())
            : null
      ),
      actor,
    });
  }

  /**
   * Whether a save assembles its documents in read shape: for the outbox
   * event, for the activity trail whenever it will record the save (it names
   * the fields a save changed by comparing them), and for an in-transaction
   * handler, which is handed both (`handsInTransaction`: the save took at
   * least one). Otherwise the raw row stands in, and the per-component reads
   * are skipped.
   */
  private assemblesSaveDocuments(
    recordingEnabled: boolean,
    actor: ReturnType<typeof actorForWrite>,
    handsInTransaction: boolean
  ): boolean {
    return (
      recordingEnabled || willRecordSingleActivity(actor) || handsInTransaction
    );
  }

  /**
   * The refusal for a write that `error` failed because this Single's translation table is
   * missing (`companionFoundMissing`, which forgets the table's `ready` verdict), or `undefined`
   * for any other failure. The same 409, with the same remedy, as the check before a write gives
   * a table it finds is not there. The table's name comes from the Single's own metadata, read
   * before the write, so nothing is read again here.
   */
  private translationsGoneRefusal(
    slug: string,
    translations: { table: string; locale?: string } | undefined,
    error: unknown
  ): NextlyError | undefined {
    if (!translations || !this.localization) return undefined;
    if (
      !companionFoundMissing(
        this.adapter,
        this.adapter.dialect,
        translations.table,
        error
      )
    ) {
      return undefined;
    }
    return NextlyError.conflict({
      reason: "state",
      message: companionNotReadyMessage("single"),
      logContext: {
        cause: "localized-write-without-companion",
        single: slug,
        locale: translations.locale,
        defaultLocale: this.localization.defaultLocale,
        companionTable: translations.table,
      },
    });
  }

  /**
   * The write locale's committed per-locale `_status`, read INSIDE the write
   * transaction (on its connection) for the under-lock publish-transition gate.
   *
   * Through the shared typed reader on `tx.getDrizzle()`, so it sees the
   * transaction's own writes and is serialized with concurrent writers by the
   * main-row lock taken just before it.
   */
  /**
   * Whether the language a write publishes is live already, so the write puts
   * nothing new live. Decided by `languageIsLive`, the one answer to "is this
   * language live", from the statuses this write has read under its lock.
   *
   * `liveStatus` is the language's status as the write's other decisions read
   * it: the companion's for a language other than the default, the main row's
   * otherwise. The default language's own translation status is read here,
   * since it can differ from the main row's.
   */
  private async writeLocaleIsLive(
    tx: TransactionContext,
    args: {
      mainStatus: unknown;
      liveStatus: unknown;
      companion: { table: unknown; companionTableName: string } | null;
      entryId: string;
      writeLocale: string | undefined;
    }
  ): Promise<boolean> {
    const locale = args.writeLocale ?? null;
    const defaultLocale = this.localization?.defaultLocale ?? null;
    if (locale !== null && locale !== defaultLocale) {
      // Another language: `liveStatus` already is the status this write
      // judges it by, so it is that language's own.
      return languageIsLive({
        mainStatus: args.mainStatus,
        ownStatus: typeof args.liveStatus === "string" ? args.liveStatus : null,
        locale,
        defaultLocale,
        perLanguageStatus: true,
      });
    }
    // The default language, or none: the main row, and the default
    // translation's own status where there is a companion to hold one.
    const ownStatus =
      args.companion && locale !== null
        ? await this.readCompanionStatusInTx(
            tx,
            args.companion,
            args.entryId,
            locale
          )
        : null;
    return languageIsLive({
      mainStatus: args.mainStatus,
      ownStatus,
      locale,
      defaultLocale,
      perLanguageStatus: args.companion !== null,
    });
  }

  private readCompanionStatusInTx(
    tx: TransactionContext,
    companion: { table: unknown; companionTableName: string },
    parentId: string,
    locale: string
  ): Promise<string | null> {
    return readCompanionLocaleStatus(
      tx.getDrizzle<Parameters<typeof readCompanionLocaleStatus>[0]>(),
      companion.table,
      parentId,
      locale,
      cachedCompanionReadiness(this.adapter, companion.companionTableName)
    );
  }
}
