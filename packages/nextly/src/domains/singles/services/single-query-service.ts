/**
 * Single Query Service
 *
 * Read-path service for Single documents. Handles:
 *
 * - Registry lookup via SingleRegistryService
 * - RBAC access evaluation (`read` operation)
 * - Before/after read hooks
 * - Auto-creation of the underlying document on first access
 * - JSON field deserialization
 * - Upload field expansion with full media metadata
 * - Relationship field expansion via CollectionRelationshipService
 * - Component field population via FieldGroupDataService
 *
 *
 * @module domains/singles/services/single-query-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { inArray, type AnyColumn } from "drizzle-orm";

import {
  answerForRefusal,
  holdsGrant,
  singleGateVerdict,
} from "../../../auth/access/gate-adapters";
import {
  ownDatabaseVisitor,
  visitorWithoutAccessService,
} from "../../../auth/access/own-database-visitor";
import { refusalMessageFor } from "../../../auth/access/refusal-message";
import { readsAsVisitor } from "../../../auth/access/resolve-actor";
import {
  withRuleLanguage,
  writeLanguagesFor,
} from "../../../auth/access/rule-language";
import { toldOfUnpublishedWork } from "../../../auth/access/told-of-unpublished-work";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { currentPrincipal } from "../../../auth/principal-scope";
import { SYSTEM_ACTOR } from "../../../auth/request-actor";
import { ownIdentityFieldNames } from "../../../collections/config/declared-config";
import type { FieldConfig } from "../../../collections/fields/types";
import { getDialectTables } from "../../../database";
import {
  asNotMigrated,
  singleNotMigrated,
} from "../../../database/with-db-errors";
import { container } from "../../../di/container";
import type { Nextly as NextlyDirectAPI } from "../../../direct-api/nextly";
import type { RBACAccessControlService } from "../../../domains/auth/services/rbac-access-control-service";
import {
  genericPublicMessage,
  NEXTLY_ERROR_STATUS,
} from "../../../errors/error-codes";
import { errorEnvelopeFields } from "../../../errors/from-service-envelope";
import { NextlyError } from "../../../errors/nextly-error";
import { rethrowIfRuleCouldNotRun } from "../../../errors/rule-could-not-run";
import {
  buildContext,
  type BuildContextOptions,
} from "../../../hooks/context-builder";
import type { HookRegistry } from "../../../hooks/hook-registry";
import {
  resolveRequestFacts,
  type ResolvedRequestFacts,
} from "../../../hooks/request-facts";
import type { HookContext } from "../../../hooks/types";
import { keysToCamelCase, keysToSnakeCase } from "../../../lib/case-conversion";
import { normalizeMediaUrls } from "../../../lib/media-variant";
import {
  expansionStatusScope,
  resolveStatusFilter,
  type StatusFilter,
} from "../../../lib/status-filter";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import type { DynamicSingleRecord } from "../../../schemas/dynamic-singles/types";
import {
  effectiveRelationshipDepth,
  type CollectionRelationshipService,
  type RelationshipDbExecutor,
} from "../../../services/collections/collection-relationship-service";
import type { RelatedRowReadContext } from "../../../services/collections/related-row-read-context";
import {
  applyMediaTrustBound,
  expansionAccess,
} from "../../../services/collections/trust-bound";
import type { TrustBound } from "../../../services/collections/trust-grant";
import {
  TRUSTS_EVERY_COLLECTION,
  assumedBound,
  narrows,
  readHooksWaived,
} from "../../../services/collections/trust-grant";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import { BaseService } from "../../../shared/base-service";
import { convertTimestampsToCamelCase } from "../../../shared/lib/case-conversion";
import {
  isEmptyRequiredValue,
  isJudgedOnWrite,
  isRequired,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";
import {
  applyFieldDefaults,
  cloneDefault,
} from "../../../shared/lib/field-defaults";
import {
  anyFieldGroupHasAccessRule,
  applyFieldReadAccess,
  callerAccessGrants,
  hasFieldAccessRule,
  hasFieldHook,
  runFieldHooks,
  type ReadAccessRedactions,
  type VisitorGrantsLoader,
} from "../../../shared/lib/field-level-registry";
import { applyFieldSelection } from "../../../shared/lib/field-selection";
import { coerceDateFieldsToDate } from "../../../shared/lib/field-transform";
import {
  reachesPasswordField,
  stripPasswordFieldValues,
  stripServerOnlyColumns,
} from "../../../shared/lib/password-fields";
import {
  pooledAdapterOf,
  readLocksRows,
} from "../../../shared/lib/read-transaction-scope";
import { isUniqueViolation } from "../../../shared/lib/unique-violation";
import { refusedWrite } from "../../../shared/lib/write-refusal";
import type { Logger } from "../../../shared/types";
import { fieldTrustOf } from "../../collections/services/collection-query-service";
import { entryDetails } from "../../collections/services/entry-details";
import { recordWriteEvent } from "../../content-events/write-event";
import { entityRemovedFromCode } from "../../dynamic-collections/services/removed-from-code-writes";
import { statedDefaultFits } from "../../dynamic-collections/services/stated-default";
import {
  liveFieldGroupReadPass,
  withFieldGroupEvidence,
} from "../../field-groups/live-read-access";
import { passwordReachOf } from "../../field-groups/password-reach";
import { fieldGroupFieldsToPopulate } from "../../field-groups/services/field-group-query-service";
import { resolveLocalizedFieldNames } from "../../i18n/classify-fields";
import { COMPANION_UPDATED_AT_COLUMN } from "../../i18n/companion-columns";
import {
  fillCompanionFields,
  populateCompanionFields,
  populateCompanionFieldsAllLocales,
  populateComponentOnlyTranslationStatus,
  populateTranslationStatus,
  readComponentLanguages,
  selectEntryWithCompanion,
  structuresBeside,
} from "../../i18n/companion-join";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import { EVERY_LOCALE } from "../../i18n/locale-selector";
import {
  type LocalizationSource,
  localizationNow,
} from "../../i18n/localization-source";
import {
  publishesPerLanguage,
  storesPerLanguage,
} from "../../i18n/per-language-storage";
import { provenanceFieldsOf } from "../../i18n/provenance/field-status";
import { translationProvenancePresent } from "../../i18n/provenance/record-provenance";
import {
  ALL_LOCALES_KEY,
  detachedCopy,
  judgeEachLanguage,
  keyedByLanguageReach,
  languagesNotPublishedIn,
  narrowToRowFields,
  publishedInLanguageCondition,
  valuesBesideRow,
  withholdLanguages,
} from "../../i18n/read-in-language";
import {
  namesNoLanguageOf,
  resolveLocaleChain,
} from "../../i18n/resolve-locale";
import {
  buildCompanionSchema,
  companionWriteVia,
  splitLocalizedWrite,
  upsertCompanionRow,
  type CompanionSchema,
} from "../../i18n/runtime/companion-io";
import {
  isCompanionReady,
  resolveCompanionColumn,
  resolveCompanionSchemaReadiness,
} from "../../i18n/runtime/companion-readiness";
import {
  containerShapesOf,
  withComponentShapes,
} from "../../i18n/runtime/component-shapes";
import { awaitsTranslations } from "../../i18n/runtime/translations-awaited";
import {
  type SharedStructureShape,
  splitStoredValue,
} from "../../i18n/shared-structure";
import { withoutFingerprint } from "../../media/hash-backfill/without-fingerprint";
import {
  NO_RELEASE_VISIBILITY,
  type ReleaseVisibility,
} from "../../releases/release-visibility";
import {
  fieldsStoredOnRow,
  getColumnDescriptor,
  isTextStorageKind,
  usesJunctionTable,
} from "../../schema/services/field-column-descriptor";
import { captureInTx } from "../../versions/capture-in-tx";
import { partsCreated } from "../../versions/changed-parts";
import {
  attachDocumentVersions,
  chainCoversVersion,
  languageCountersBeforeContent,
  type SelectsRows,
  languageRevisionsOf,
  storedRevisionsOf,
} from "../../versions/document-revision";
import {
  draftDocumentFacts,
  resolveDraftOverlay,
} from "../../versions/draft-overlay";
import {
  combinedDraft,
  draftsKeptByPart,
  findPartDrafts,
  holdsPendingChange,
  partKeysOf,
  SHARED_DRAFT_SLOT,
} from "../../versions/part-drafts";
import { hasLifecycle } from "../../versions/recorded-status";
import type { ComponentSchemas } from "../../versions/restore-snapshot";
import { resolveComponentSchemas } from "../../versions/restore-version";
import { shapeDraftSnapshot } from "../../versions/shape-draft-snapshot";
import { VersionCaptureService } from "../../versions/version-capture-service";
import { versionConflictRetries } from "../../versions/version-conflict";
import { VersionsRepository } from "../../versions/versions-repository";
import type {
  GetSingleOptions,
  SingleDocument,
  SingleResult,
  UserContext,
} from "../types";

import { resolveSingleForRequest } from "./ensure-runtime-table";
import { readSingleForCreation } from "./single-first-row";
import { recordSingleProvenance } from "./single-provenance";
import { singleReadPlan, tableProjection } from "./single-read-plan";
import { applyReadShape } from "./single-read-shape";
import {
  creationRefused,
  rememberRefusedCreation,
} from "./single-refused-creation";
import type { SingleRegistryService } from "./single-registry-service";
import {
  assertNoNestedPasswordDefault,
  assertNoPasswordDefault,
  assertValidPluginDefault,
  buildSingleErrorResult,
  collectAllMediaIds,
  deserializeJsonFields,
  expandMediaInData,
  getDefaultValue,
  shouldTreatAsJson,
  singleAbsentResult,
  singleWithoutDocumentResult,
} from "./single-utils";

/**
 * Reserved system identity field names every Single carries as columns (the
 * `title`/`slug` auto-injected by `defineSingle`, seeded from label/slug). Their
 * default seeding is handled specially so a same-named user field never strands
 * the system column or receives a wrong-typed default.
 */
const SINGLE_IDENTITY_FIELDS = new Set(["title", "slug"]);

/**
 * The `title`/`slug` a Single's author declared as fields of their own (`ownIdentityFieldNames`),
 * with their label/slug seed removed from `defaults`. Such a field is content, not Nextly's
 * identity: no system field stands in its place, so the seed is not its value. Removed before any
 * default is resolved, so a function default reading the document built so far never sees the
 * label as the author's value; the field then takes its own default like any other, and an
 * optional one starts empty.
 */
function withoutOwnIdentitySeeds(
  defaults: Record<string, unknown>,
  codeFirstFields: readonly unknown[] | undefined
): ReadonlySet<string> {
  const own = new Set<string>(ownIdentityFieldNames(codeFirstFields));
  for (const name of own) delete defaults[name];
  return own;
}

/**
 * A Single's default document, built but not yet written. The read path judges
 * it before deciding whether the read may create the Single, then hands the
 * same draft to the insert so the row written is the one that was judged.
 */
type DefaultDocumentDraft = {
  document: SingleDocument;
  insertValues: Record<string, unknown>;
  localizedDefaults: Record<string, unknown>;
};

/**
 * Relationship depth an unqualified read expands to. Named here because the
 * authorization view has to reason about it: a rule must not see less than a
 * default read would show, whatever depth the caller asked for.
 */
const DEFAULT_READ_DEPTH = 2;

/**
 * Whether these fields hold a relationship, optionally looking inside containers.
 *
 * Each level is read as the expansion reads it (`fieldsStoredOnRow`): a group with
 * no name only lays fields out, so the fields inside it count at the level it sits
 * in. Skipping it as a field with no name left a relationship inside one, in a named
 * group or at the top, unexpanded on a read that asked for depth.
 */
function containsRelationField(
  fields: FieldConfig[],
  includeNested: boolean
): boolean {
  return fieldsStoredOnRow(fields).some(field => {
    if (!("name" in field) || !field.name) return false;
    const type = field.type as string;
    if (type === "relationship" || type === "relation") return true;
    if (!includeNested || (type !== "group" && type !== "repeater")) {
      return false;
    }
    const nested = "fields" in field ? (field.fields as FieldConfig[]) : [];
    return Array.isArray(nested) && containsRelationField(nested, true);
  });
}

/** Hook namespace prefix for Singles. */
export const SINGLE_HOOK_NAMESPACE = "single";

/**
 * Whether a read skips field read rules. Document trust and FIELD trust are
 * separate questions: `overrideAccess` alone means both, and a caller that
 * asked for field rules to be enforced keeps its document bypass and gives up
 * only the field one. One answer for the rules' own pass and for the read
 * deciding whether a rule will see its row.
 */
function fieldRulesSkipped(options: GetSingleOptions): boolean {
  return options.enforceFieldAccess === true
    ? false
    : options.overrideAccess === true;
}

/**
 * The document as a read with `select` answers it, by the one meaning `select`
 * has on every read (`shared/lib/field-selection`). The id and the system
 * timestamps are always kept, so the answer is still a document; without a
 * selection it is the document unchanged.
 */
function selectedAnswer(
  doc: SingleDocument,
  select: Record<string, boolean> | undefined
): SingleDocument {
  return select ? (applyFieldSelection(doc, select) as SingleDocument) : doc;
}

/**
 * Get the hook collection name for a Single.
 * Uses the `single:` prefix to distinguish from collections.
 */
export function getSingleHookCollection(slug: string): string {
  return `${SINGLE_HOOK_NAMESPACE}:${slug}`;
}

/**
 * Resolve the Nextly Direct API instance from DI container for hook contexts.
 * Returns undefined if not yet initialized (safe for early service usage).
 */
export function resolveNextlyForHooks(): NextlyDirectAPI | undefined {
  if (!container.has("nextlyDirectAPI")) {
    return undefined;
  }
  try {
    return container.get<NextlyDirectAPI>("nextlyDirectAPI");
  } catch {
    return undefined;
  }
}

/**
 * Build a HookContext with the Nextly Direct API instance injected into `req.nextly`.
 *
 * `req` is required for the reason the collection builder's is: a Single's
 * hooks run on browser traffic through the admin, so a path that has a request
 * and forgets to pass it tells them a person's edit was server-side work.
 */
export function buildSingleHookContext<T>(
  options: BuildContextOptions<T> & { req: ResolvedRequestFacts }
): HookContext<T> {
  return buildContext({
    ...options,
    req: {
      ...options.req,
      nextly: resolveNextlyForHooks(),
    },
  });
}

/**
 * Check access for a Single operation.
 *
 * Asked of the one access decision (`auth/access`), through the adapter that
 * keeps this gate's answers and their order as they were:
 * 1. `overrideAccess` bypass → null (allow)
 * 2. Super-admin (by authorized role) bypass → null (allow)
 * 3. `routeAuthorized` with a verified user → null: the route middleware
 *    already ran the RBAC gate, so skip that redundant re-check.
 * 4. Anonymous publish/unpublish → 403, whatever any rule says.
 * 5. No user → the Single's own code-defined rule decides, handed a real
 *    anonymous context; a rule that names nothing lets a read through to
 *    the public default and refuses an update.
 * 6. No access-control service → null (skip)
 * 7. The decision for the user or key (super-admin → the permission → the
 *    code-defined rule, which only narrows it)
 * 8. Fail-secure on unexpected errors
 *
 * @returns `null` if access is allowed, `SingleResult` if denied
 */
export async function checkSingleAccess(params: {
  slug: string;
  operation: "read" | "update" | "publish" | "unpublish";
  user?: UserContext;
  overrideAccess?: boolean;
  /**
   * Which collections a trusted read may reach as relationships are expanded,
   * asked per RELATED collection. Absent means every populated target inherits
   * the caller's trust. Evaluated as `overrideAccess && trusted(target)`, so it
   * can only ever narrow. See {@link RelatedRowReadContext.trusted}.
   */
  trusted?: TrustBound;
  routeAuthorized?: boolean;
  rbacAccessControlService?: RBACAccessControlService;
  // The caller's authenticated scope. A scoped API key is judged on its OWN
  // stamped grants for the publish/unpublish transition, not the owner's RBAC.
  authenticatedScope?: AuthenticatedScope;
  /**
   * Without the access-control service, where a visitor's Public grants are
   * read: the asking service's own database (`fieldRuleVisitor`), so the gate
   * and that service's field rules judge one Public role. Absent, through the
   * global container, which such a setup may not have filled, or may have
   * filled for another instance.
   */
  visitor?: VisitorGrantsLoader;
  logger: Logger;
}): Promise<SingleResult | null> {
  const {
    slug,
    operation,
    user,
    overrideAccess,
    routeAuthorized,
    rbacAccessControlService,
    authenticatedScope,
    visitor,
    logger,
  } = params;

  if (overrideAccess) {
    return null;
  }

  // Asked of the one access decision, through the adapter that keeps this
  // gate's answers as they were (`auth/access/gate-adapters`).
  const ask = (action: typeof operation) =>
    singleGateVerdict({
      slug,
      action,
      user,
      routeAuthorized,
      scope: authenticatedScope,
      principal: currentPrincipal(),
      rules: rbacAccessControlService,
      ...(visitor ? { visitorWithoutService: () => visitor() } : {}),
    });
  const verdict = await ask(operation);
  if (verdict.allowed) return null;
  // A Single is its one document: a caller who may not read it is answered
  // as a missing Single is. A caller with no identity, neither a user nor a
  // plugin's own principal, is left to the sign-in answer, which comes first.
  const answer = await answerForRefusal(
    verdict,
    operation,
    user !== undefined || currentPrincipal() !== null,
    ask
  );

  if (answer.answer === "failed") {
    const error = answer.error;
    logger.error("RBAC access check failed for Single", {
      slug,
      operation,
      userId: user?.id,
      error: error instanceof Error ? error.message : String(error),
    });
    // A typed refusal keeps its own code and status (a busy database is
    // DATABASE_BUSY, 503).
    return {
      success: false,
      statusCode: 500,
      message: "Failed to verify RBAC permissions",
      ...errorEnvelopeFields(error),
    };
  }
  if (answer.answer === "missing") {
    // The missing Single's own answer, data and all, so nothing in it tells
    // the two apart; only the server's reason is added.
    return {
      ...singleAbsentResult(slug),
      refusalReason: `the caller may not read single "${slug}", so its ${operation} is answered as missing`,
    };
  }
  // A caller with no identity that signing in could let through is asked to
  // sign in, as REST asks it, rather than told what it may not do.
  if (verdict.refusal === "unauthenticated") {
    return {
      success: false,
      statusCode: NEXTLY_ERROR_STATUS.AUTH_REQUIRED,
      code: "AUTH_REQUIRED",
      refusalReason: `${operation} on single "${slug}" requires an authenticated user`,
      message: genericPublicMessage("AUTH_REQUIRED"),
    };
  }
  // The caller is told what was refused in the site's words. Which check
  // refused rides along for the server's log, written where the refusal
  // reaches its caller: a caller asking only whether it may is not refused.
  return {
    success: false,
    statusCode: NEXTLY_ERROR_STATUS.FORBIDDEN,
    code: "FORBIDDEN",
    refusalReason: `the caller may not ${operation} single "${slug}"`,
    // Named by the service's caller, so its slug is the site's own.
    message: await refusalMessageFor(operation, slug, "all", { named: true }),
  };
}

/**
 * The refusal for a caller who certainly lacks a Single's lifecycle grant
 * ({@link holdsGrant}), worded by the full gate, or `null` to go on: asked
 * before the work only a publish or an unpublish needs, its rule being asked
 * once the languages going live are known.
 */
export async function singleGrantRefusal(
  params: Omit<Parameters<typeof checkSingleAccess>[0], "operation"> & {
    operation: "publish" | "unpublish";
  }
): Promise<SingleResult | null> {
  const held = await holdsGrant({
    action: params.operation,
    slug: params.slug,
    user: params.user,
    overrideAccess: params.overrideAccess,
    authenticatedScope: params.authenticatedScope,
  });
  return held ? null : checkSingleAccess({ ...params, routeAuthorized: false });
}

// ============================================================
// Service Implementation
// ============================================================

/**
 * SingleQueryService
 *
 * Handles the read-path for Single documents. Also owns the helpers
 * that are needed by SingleMutationService for auto-creation,
 * deserialization, and media/relationship expansion on the returned
 * document — those are exposed as public methods so that the mutation
 * service can reuse them without duplication.
 */
/**
 * Whether a field carries a name, as a narrowing the two default helpers can
 * read: they address `logicalDefaults` by that name, so an unnamed layout
 * container is not one of their arguments.
 */
function hasFieldName<T extends { name?: string }>(
  field: T
): field is T & { name: string } {
  return typeof field.name === "string" && field.name.length > 0;
}

/**
 * Whether a filled container is missing a child its own declaration requires.
 *
 * Only asked of a container the default fill created, so "missing" means no
 * default reached it and no caller supplied it. A required child inside a
 * nested container counts as well: an incomplete group two levels down is
 * still a document the write path would refuse.
 */
function missesARequiredChild(
  fields: readonly ValidatableField[] | undefined,
  filled: unknown
): boolean {
  if (!fields) return false;
  if (Array.isArray(filled)) {
    return filled.some(row => missesARequiredChild(fields, row));
  }
  if (!isPlainRecord(filled)) return false;
  for (const child of fields) {
    if (!child.name) {
      // A layout container holds no value; its children are on this object.
      if (missesARequiredChild(child.fields, filled)) return true;
      continue;
    }
    // A virtual child stores nothing, so the write validator does not judge
    // it and its absence leaves the container complete.
    if (!isJudgedOnWrite(child)) continue;
    const value = filled[child.name];
    // Both halves of the question the write validator will ask of this
    // document later, taken from the validator itself. Reading `required` off
    // the field misses the `validation: { required: true }` spelling, and a
    // nullish value check calls a whitespace string or an empty array present:
    // either way the group is stored and the next write rejects it.
    if (isRequired(child) && isEmptyRequiredValue(value)) return true;
    if (value !== undefined && missesARequiredChild(child.fields, value)) {
      return true;
    }
  }
  return false;
}

/**
 * A record the nested walk can read children off: an array is a repeater's
 * rows and is walked as rows, and a primitive holds no children at all.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A Single's translations read that failed, as the read answers it. A companion read failure
 * propagates, and the result builder puts a bare Error's own message on the wire — the failed
 * query, with companion table and column names in it — so one is answered as an internal error.
 */
function translationLoadFailure(slug: string, error: unknown): NextlyError {
  return NextlyError.is(error)
    ? error
    : NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: { single: slug, reason: "translation-load-failed" },
      });
}

/** A Single's translations, read in the same query as its document. */
interface JoinedTranslations {
  /** The Single's registered Drizzle table, which its document was read through. */
  mainTable: unknown;
  companion: CompanionSchema;
  localeChain: string[];
  companionRows: Record<string, unknown>[];
}

/**
 * Whether the field rules refuse a caller the promotion of a Single's working
 * draft: `SingleMutationService.workingDraftPromotionRefused`, handed in by the
 * service that holds both, so a read asks the write's own judgement.
 */
export type SingleDraftPromotionRefused = (args: {
  slug: string;
  snapshot: unknown;
  draftLocale: string | null;
  locale: string | undefined;
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
}) => Promise<boolean>;

/**
 * Whether a language's change kept whole edits values every language of the
 * Single shares: `SinglePublishAllService.wholeChangeEditsShared`, handed in by
 * the service that holds both, so the editor read asks the judgement a publish
 * of that language alone is refused by (`SHARED_EDITS_PENDING`).
 */
export type SingleWholeChangeEditsShared = (args: {
  slug: string;
  singleMeta: DynamicSingleRecord;
  entryId: string;
  snapshot: unknown;
}) => Promise<boolean>;

export class SingleQueryService extends BaseService {
  /** Persists version snapshots; used when a versioned Single is auto-created. */
  private readonly versionCapture = new VersionCaptureService();

  /**
   * Whether this Single is visible to a lifecycle-bounded read, releases
   * included.
   *
   * A collection read filters rows in SQL, so a release widens the filter.
   * A Single is one row per slug and is never filtered — it is loaded and then
   * REFUSED with a 404 when its status is not what the caller may see. So here
   * the release has to reach the refusal rather than the query.
   *
   * The WHOLE rule lives here, not just the release half, because two call
   * sites apply it and a rule split between a helper and its callers drifts:
   * one of them would learn about withdrawals and the other would not, and a
   * Single would be gone from one entry point and present from the other.
   *
   * Only the release lookup is skipped for a non-published read: an unbounded
   * or draft-only view has nothing for a release to reveal, and asking anyway
   * would spend the lookup on a question whose answer cannot change the
   * outcome.
   */
  private async isSingleVisible(input: {
    slug: string;
    documentId: unknown;
    storedStatus: string | undefined;
    statusFilter: StatusFilter;
    /**
     * The instant this READ resolves releases against.
     *
     * One `get` asks this twice — once to screen the stored row before a
     * deferred rule runs, once on the document it finally returns. Taking a
     * fresh clock reading in each would let a release become due between them:
     * the first admits the row and lets `beforeOperation`/`beforeRead` hooks
     * and rule assembly run, and the second then 404s, so a request that was
     * ultimately refused has already caused its read side effects.
     */
    now: Date;
  }): Promise<boolean> {
    // Membership, not equality: a read bounded to "not yet public" covers every
    // state the workflow does not publish, and comparing against one of them
    // would hide a Single sitting in any of the others.
    const matchesStatus =
      input.storedStatus !== undefined &&
      input.statusFilter.values.includes(input.storedStatus);
    // Read off the filter rather than re-derived. Only a public read is widened
    // by a due release; a read of pending work has nothing for one to reveal.
    if (!input.statusFilter.isPublicRead) {
      return matchesStatus;
    }
    if (typeof input.documentId !== "string") return matchesStatus;

    const decisions = await this.releaseVisibility.decisions({
      scopeKind: "single",
      scopeSlug: input.slug,
      now: input.now,
    });
    // A withdrawal outranks the stored status: the row still says published,
    // and that is precisely what the release is undoing. Checked BEFORE the
    // stored status, so a due takedown 404s a Single that is published today.
    if (decisions.hide.includes(input.documentId)) return false;
    return matchesStatus || decisions.reveal.includes(input.documentId);
  }

  /** The site's languages as they are now: the source may be the language registry. */
  private get localization(): SanitizedLocalizationConfig | undefined {
    return localizationNow(this.localizationSource);
  }

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly singleRegistryService: SingleRegistryService,
    private readonly hookRegistry: HookRegistry,
    private readonly fieldGroupDataService?: FieldGroupDataService,
    private readonly rbacAccessControlService?: RBACAccessControlService,
    // i18n: when set and the single is localized, reads resolve translatable fields
    // from the companion `single_<slug>_locales` table for the requested locale.
    private readonly localizationSource?: LocalizationSource,
    /**
     * What a due release makes visible.
     *
     * A null object by default, so a construction site without releases wired
     * needs no special case and cannot narrow a read by forgetting one.
     */
    private readonly releaseVisibility: ReleaseVisibility = NO_RELEASE_VISIBILITY,
    /**
     * Whether the field rules refuse a caller the promotion of the Single's
     * working draft, from the service that writes it. A read shows a pending
     * change to a caller who may publish and not update only where this says
     * no; absent, it shows them none.
     */
    private readonly draftPromotionRefused?: SingleDraftPromotionRefused,
    /**
     * Whether a language's change kept whole edits shared values, from the
     * service that refuses a publish of that language alone over them. The
     * editor read of the language is told the answer; absent, it is told
     * nothing.
     */
    private readonly wholeChangeEditsShared?: SingleWholeChangeEditsShared
  ) {
    super(adapter, logger);
  }

  /**
   * Where this service's Single gate and field rules read a visitor's Public
   * grants: this service's own database without an access-control service, as
   * the collection gate reads it, and the process's cached copy with one. The
   * mutation path reads it from here, so a Single's reads and writes over one
   * database judge one Public role.
   */
  get fieldRuleVisitor(): VisitorGrantsLoader | undefined {
    return visitorWithoutAccessService(
      this.rbacAccessControlService,
      this.ownDatabaseVisitor
    );
  }

  /** The Public role as this service's own database records it. */
  private readonly ownDatabaseVisitor = ownDatabaseVisitor({
    adapter: this.adapter,
    logger: this.logger,
    db: () => this.db,
  });

  /**
   * Build the document a caller would receive from a stored row.
   *
   * Covers only the stages that read: the companion translation overlay, JSON
   * deserialization, and upload, relationship and component expansion. No hook
   * runs and nothing is written, so this is safe to perform for a caller who may
   * still be refused.
   */
  /**
   * Replace the assembled live document with this Single's pending change, when
   * the caller asked for it and may edit the document.
   *
   * Returns the document unchanged whenever no overlay applies, so the caller
   * reads as one statement rather than a branch.
   */
  /**
   * Whether this read shows the Single's pending change, and what it needs to
   * fetch it — or `null` when it does not.
   *
   * Separated from the application below because they answer different
   * questions and fail for different reasons: this one is entirely about
   * eligibility and trust, and returns nothing the caller has to interpret.
   */
  private async resolveWorkingDraftView(params: {
    singleMeta: DynamicSingleRecord;
    options: GetSingleOptions;
  }): Promise<{
    draftLocale: string | null;
    componentSchemas: ComponentSchemas;
    /** Shown on publish alone, so only where the caller could put it live. */
    publishOnly: boolean;
  } | null> {
    const { singleMeta, options } = params;

    const overlayInput = {
      ...draftDocumentFacts(singleMeta),
      entityKind: "single" as const,
      fields: singleMeta.fields,
      includeWorkingDraft: options.includeWorkingDraft === true,
      requestedStatus: options.status,
      requestLocale: options.locale ?? null,
      defaultLocale: this.localization?.defaultLocale ?? null,
    };

    // The CHEAP half: component schemas unresolved, so the registry reads stay
    // off the common read path. With no schemas the eligibility test can only be
    // more permissive, so a `false` here is final.
    if (
      !resolveDraftOverlay({
        ...overlayInput,
        componentSchemas: null,
        callerMayEdit: true,
      }).overlay
    ) {
      return null;
    }

    const viewer = await this.draftViewer(singleMeta, options);
    if (viewer === null) return null;

    const componentSchemas = await resolveComponentSchemas(singleMeta.fields);
    const decision = resolveDraftOverlay({
      ...overlayInput,
      componentSchemas,
      callerMayEdit: true,
    });
    return decision.overlay
      ? {
          draftLocale: decision.draftLocale,
          componentSchemas,
          publishOnly: viewer === "publisher",
        }
      : null;
  }

  /**
   * Who this caller is to the Single's pending change: an `editor`, who may
   * update it; a `publisher`, who may put it live without updating it and is
   * shown it only where the field rules would let them; or `null`, shown the
   * live document.
   *
   * `routeAuthorized` is deliberately not consulted: on the read path it attests
   * that a READ was authorized, so trusting it would hand one author's
   * unpublished work to any authenticated reader.
   */
  private async draftViewer(
    singleMeta: DynamicSingleRecord,
    options: GetSingleOptions
  ): Promise<"editor" | "publisher" | null> {
    if (options.overrideAccess === true) return "editor";
    if (options.user === undefined) return null;
    if (namesNoLanguageOf(this.localization, options.locale)) return null;
    // Its translations have no table yet: no save is taken meanwhile.
    if (await awaitsTranslations(this.adapter, this.localization, singleMeta)) {
      return null;
    }

    // Asked as the write itself asks it: in the one language a save or a publish
    // writes, not every language this read involves, so a change is shown to
    // exactly those who may save one or put it live.
    const asWritten = (operation: "update" | "publish") =>
      withRuleLanguage(
        // A read shows the default language where it is asked for every one.
        writeLanguagesFor(
          this.localization,
          options.locale === EVERY_LOCALE ? undefined : options.locale
        ),
        () => this.writeDenied(singleMeta.slug, operation, options)
      );
    if (!(await asWritten("update"))) return "editor";
    return (await asWritten("publish")) ? null : "publisher";
  }

  /** The refusal of a write of the Single by this read's caller, else null. */
  private writeDenied(
    slug: string,
    operation: "update" | "publish",
    options: GetSingleOptions
  ): Promise<SingleResult | null> {
    return checkSingleAccess({
      slug,
      operation,
      user: options.user,
      overrideAccess: false,
      routeAuthorized: false,
      rbacAccessControlService: this.rbacAccessControlService,
      authenticatedScope: options.authenticatedScope,
      visitor: this.fieldRuleVisitor,
      logger: this.logger,
    });
  }

  /**
   * The access context a related row is read under on this Single's read path.
   *
   * ONE builder for every expansion the read performs — the live document and
   * the working-draft overlay that replaces it — because the two used to
   * assemble their own contexts and the overlay's set neither enforcement
   * flag. An incomplete context is a VALID one describing a different caller,
   * so the overlay silently read every target fully trusted: a relationship in
   * a pending draft exposed rows from a target whose rule refuses this caller,
   * while the live relationship and a direct read of the target withheld them.
   */
  private relatedRowAccess(
    options: GetSingleOptions,
    enforceRelatedFieldAccess: boolean,
    // The languages the read falls back through, the one it resolved to first.
    readChain: readonly string[] | null | undefined
  ): RelatedRowReadContext {
    return {
      enforceFieldAccess: enforceRelatedFieldAccess,
      // Beside the flag, never folded into `user`: a preview judges a related
      // row's fields as the sharer while every hook goes on seeing the
      // anonymous visitor who is actually asking.
      fieldAccessUser: options.fieldAccessUser,
      // Always on, unlike field redaction: a related row the target collection
      // refuses this caller must not reach the response.
      enforceCollectionAccess: true,
      user: options.user,
      overrideAccess: options.overrideAccess,
      // Narrows that bypass per RELATED collection. Absent means unchanged;
      // dropping it here would silently restore the full bypass.
      trusted: assumedBound(options.trusted),
      authenticatedScope: options.authenticatedScope,
      locale: readChain?.[0],
      localeChain: readChain ?? undefined,
      // Only "read everything" propagates, and only when asked for: the
      // admin sends it on every read, a public caller never does.
      status: expansionStatusScope({
        status: options.status,
        overrideAccess: options.overrideAccess,
        bounded: narrows(options.trusted),
      }),
    };
  }

  /**
   * Replace the assembled live document with this Single's pending change, when
   * one applies.
   *
   * Returns the document unchanged whenever no overlay applies, so the caller
   * reads as one statement rather than a branch.
   */
  private async overlayWorkingDraft(params: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    doc: SingleDocument;
    options: GetSingleOptions;
    /** As handed to the live assembly this overlay replaces. */
    enforceRelatedFieldAccess: boolean;
  }): Promise<{
    doc: SingleDocument;
    /** The change shown in place of the read's language, by top-level field, when one is. */
    pending?: { locale: string; values: Record<string, unknown> };
  }> {
    const { slug, singleMeta, doc, options, enforceRelatedFieldAccess } =
      params;

    const entryId = (doc as { id?: string }).id;
    if (entryId === undefined) return { doc };

    const view = await this.resolveWorkingDraftView({
      singleMeta,
      options,
    });
    if (view === null) return { doc };

    const draftRef = { scopeKind: "single" as const, scopeSlug: slug, entryId };
    const draftRepo = new VersionsRepository(this.adapter);
    // Kept by part, the pending change is the shared draft and this
    // language's, read as the one change they make together: only the keys
    // they hold, laid over the live document below.
    const parts =
      draftsKeptByPart() && view.draftLocale !== SHARED_DRAFT_SLOT
        ? await findPartDrafts(draftRepo, draftRef, view.draftLocale)
        : undefined;
    // The shared part's pending change concerns every language, so each
    // language's editor read says whether there is one.
    // Told only on a translated Single: an untranslated one has no shared part to publish apart
    // from a language, so it has no shared changes to wait or to be discarded.
    const withSharedSignal = (document: SingleDocument): SingleDocument =>
      parts && singleMeta.localized === true
        ? {
            ...document,
            _sharedChangesPending: parts.shared !== undefined,
          }
        : document;
    // A structured field's held share is laid over the Single as this read
    // assembled it, in the language it reads.
    const workingDraft = parts
      ? holdsPendingChange(parts)
        ? {
            snapshot: combinedDraft({}, parts, {
              keys: await partKeysOf(singleMeta.fields),
              live: doc,
            }),
          }
        : undefined
      : await draftRepo.findWorkingDraft(draftRef, view.draftLocale);
    if (!workingDraft) return { doc: withSharedSignal(doc) };
    // Shown on publish alone only where the field rules let this caller put
    // it live, so no pending value they could never publish reaches them.
    if (
      view.publishOnly &&
      (options.user === undefined ||
        this.draftPromotionRefused === undefined ||
        (await this.draftPromotionRefused({
          slug,
          snapshot: workingDraft.snapshot,
          draftLocale: view.draftLocale,
          locale: options.locale,
          user: options.user,
          authenticatedScope: options.authenticatedScope,
        })))
    ) {
      return { doc: withSharedSignal(doc) };
    }

    const shaped = shapeDraftSnapshot({
      snapshot: workingDraft.snapshot as Record<string, unknown>,
      fields: singleMeta.fields,
      componentSchemas: view.componentSchemas,
      hasSlug: singleMeta.fields.some(f => f.name === "slug"),
      hasTitle: singleMeta.fields.some(f => f.name === "title"),
      // A Single's live read normalizes its system timestamps to strings, so
      // rehydrating them here would make a drafted Single disagree with a
      // published one — the opposite of the parity this shaping exists for.
      rehydrateSystemTimestampsToDate: false,
    }) as unknown as SingleDocument;

    // The snapshot REPLACES the assembled document, so every response-shaping
    // stage the live read applied has to be applied to it too — otherwise a
    // drafted Single comes back in a different shape from a published one, and
    // an afterRead hook receives a serialized string where it expects an object.
    // The snapshot stores JSON-backed fields serialized and relations as ids,
    // exactly as the live row does, so the same stages restore both.
    let overlaid = this.deserializeJsonFields(shaped, singleMeta.fields);
    // The references the row holds, those inside a group with no name among them, as the live
    // assembly reads them (`fieldsStoredOnRow`), so a draft and the live document match.
    const rowFields = fieldsStoredOnRow(singleMeta.fields);
    overlaid = await this.readUploadFields(overlaid, rowFields, options);
    // The SAME context the live document's relationships were read under,
    // so a related row is judged identically whether it arrived through the
    // live row or through the draft that replaces it.
    overlaid = await this.expandRelationshipFields(
      overlaid,
      rowFields,
      options.depth,
      this.relatedRowAccess(
        options,
        enforceRelatedFieldAccess,
        resolveLocaleChain(
          this.localization,
          options.locale,
          options.fallbackLocale
        )
      ),
      // As the live read does: the caller is threaded, so nested targets can
      // be judged too.
      true,
      // Its many-to-many links, where the draft does not carry them.
      singleMeta.tableName
    );
    // Component POPULATION is deliberately NOT re-run, mirroring the collection
    // overlay. The snapshot already carries the draft's own component values;
    // re-reading them from their tables would replace the pending edits with
    // live content, which is the one thing an overlay must not do.

    // The flag the editor reads to show "Changed" and offer Discard. Set only
    // when a draft was actually overlaid, so a read of a language with no
    // pending change reports nothing — which is what makes it per-language.
    // A draft kept by part holds only what it changes, so its values are
    // laid over the live document rather than replacing it.
    // What the change shows, by top-level field: all of it, or what a draft
    // kept by part holds.
    let shown: Record<string, unknown> = overlaid;
    if (parts) {
      const changed = workingDraft.snapshot as Record<string, unknown>;
      shown = Object.fromEntries(
        Object.entries(overlaid).filter(([key]) => key in changed)
      );
      overlaid = { ...doc, ...shown };
    }
    (overlaid as Record<string, unknown>)._isWorkingDraft = true;
    // Kept whole, whether this language's change edits shared values (`keptWholeSignal`).
    Object.assign(
      overlaid,
      await this.keptWholeSignal({
        slug,
        singleMeta,
        live: doc,
        entryId,
        draftLocale: view.draftLocale,
        snapshot: workingDraft.snapshot,
      })
    );
    return {
      doc: withSharedSignal(overlaid),
      ...(typeof view.draftLocale === "string"
        ? { pending: { locale: view.draftLocale, values: shown } }
        : {}),
    };
  }

  /**
   * What the editor read of a language is told about its change kept whole: the change holds the
   * whole Single, its shared values too, and a publish of that language alone is refused while they
   * differ from the live ones. Told by that refusal's own judgement (`wholeChangeEditsShared`),
   * asked only where it can matter: a translated Single with something live, under the layout that
   * keeps a language's change whole, for a change this read has just shown. Beside it, that the
   * change is kept whole, so a discard is worded for this language's held shared values rather than
   * for a shared draft every language saves into. Booleans, so no value of the change reaches the
   * caller beyond what the read showed; nothing where the question does not arise. Told even where
   * the only shared field the change edits is one the caller may not read: it names no field, and
   * without it a caller would be refused the language's publish with no word of why.
   */
  private async keptWholeSignal(args: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    /** The live document the change is laid over. */
    live: SingleDocument;
    entryId: string;
    draftLocale: string | null;
    snapshot: unknown;
  }): Promise<{
    _sharedChangesPending?: boolean;
    _sharedChangesKeptWhole?: true;
  }> {
    if (
      draftsKeptByPart() ||
      typeof args.draftLocale !== "string" ||
      args.singleMeta.localized !== true ||
      args.live.status !== "published" ||
      this.wholeChangeEditsShared === undefined
    ) {
      return {};
    }
    const edited = await this.wholeChangeEditsShared({
      slug: args.slug,
      singleMeta: args.singleMeta,
      entryId: args.entryId,
      snapshot: args.snapshot,
    });
    return edited
      ? { _sharedChangesPending: true, _sharedChangesKeptWhole: true }
      : { _sharedChangesPending: false };
  }

  /**
   * Who a field group's related rows are read for, in the language `chain` reads: the caller,
   * travelling down so a related row's own rules are judged. One builder for the read's own
   * language and for each language read beside it.
   */
  private componentReadAccess(
    options: GetSingleOptions,
    enforceRelatedFieldAccess: boolean,
    chain: string[] | null
  ) {
    return {
      enforceFieldAccess: enforceRelatedFieldAccess,
      // Beside the flag, never folded into `user`: a preview judges a related
      // row's fields as the sharer while every hook goes on seeing the
      // anonymous visitor who is actually asking.
      fieldAccessUser: options.fieldAccessUser,
      enforceCollectionAccess: true,
      user: options.user as Record<string, unknown> | undefined,
      overrideAccess: options.overrideAccess,
      // Narrows that bypass per RELATED collection. Absent means unchanged;
      // dropping it here would silently restore the full bypass.
      trusted: assumedBound(options.trusted),
      // The rows of one population share a policy cache.
      targetPolicies: new Map(),
      targetCompanions: new Map(),
      targetVerdicts: new Map(),
      targetRuleMatches: new Map(),
      authenticatedScope: options.authenticatedScope,
      locale: chain?.[0],
      localeChain: chain ?? undefined,
      status: expansionStatusScope({
        status: options.status,
        overrideAccess: options.overrideAccess,
        bounded: narrows(options.trusted),
      }),
    };
  }

  /**
   * `translations: "all"`: the Single's field groups in every language it is published in beside
   * the document the read returns, as its own translated fields are, before its gate and field
   * rules judge each language. Put there once a pending change is laid over the document, so the
   * change's language holds what the change does (`pending`).
   */
  private async populateFieldGroupsBeside(params: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    doc: SingleDocument;
    options: GetSingleOptions;
    enforceRelatedFieldAccess: boolean;
    /** The languages the Single is not published in, on a public read. */
    componentSkipLanguages?: ReadonlySet<string>;
    /** The languages its read gate refuses. */
    refusedLanguages?: ReadonlySet<string>;
    pending?: { locale: string; values: Record<string, unknown> };
  }): Promise<void> {
    const { options } = params;
    if (!this.fieldGroupDataService || options.translations !== "all") return;
    // The languages not read beside it: those it is not published in, and those its gate
    // refuses.
    const skipLanguages = new Set([
      ...(params.componentSkipLanguages ?? []),
      ...(params.refusedLanguages ?? []),
    ]);
    try {
      await this.fieldGroupDataService.populateComponentDataBesideEntries({
        entries: [params.doc],
        parentTable: params.singleMeta.tableName,
        fields: params.singleMeta.fields,
        depth: options.depth,
        skipLanguagesOf: () => skipLanguages,
        accessIn: locale =>
          this.componentReadAccess(options, params.enforceRelatedFieldAccess, [
            locale,
          ]),
        pending: params.pending,
      });
    } catch (error) {
      // As the document's own field groups: a bare Error's own message names component tables
      // and columns the caller has no business seeing.
      throw NextlyError.is(error)
        ? error
        : NextlyError.internal({
            cause: error instanceof Error ? error : undefined,
            logContext: {
              single: params.slug,
              reason: "component-population-failed",
            },
          });
    }
  }

  private async assembleStoredDocument(params: {
    slug: string;
    singleMeta: DynamicSingleRecord;
    doc: SingleDocument;
    options: GetSingleOptions;
    statusFilterValues: readonly string[] | undefined;
    /**
     * Whether to apply the TARGET collection's field rules to related rows.
     * Off for the copy an access rule is judged on: redaction removes the very
     * values a rule may be written to inspect, and a rule shown `undefined`
     * where the document holds something reads that absence as permission.
     */
    enforceRelatedFieldAccess: boolean;
    /** The document's translations, when they were read with it. */
    translations?: JoinedTranslations;
    /** The documents a due release reveals (`PopulateCompanionArgs.revealed`). */
    revealed?: ReadonlySet<unknown>;
    /**
     * On a public read, the languages the Single is not published in, which its field groups'
     * translations fall back past as its own translated fields do. Absent where nothing is skipped.
     */
    componentSkipLanguages?: ReadonlySet<string>;
  }): Promise<SingleDocument> {
    const {
      slug,
      singleMeta,
      options,
      statusFilterValues,
      enforceRelatedFieldAccess,
    } = params;
    let doc = params.doc;

    // i18n: resolve translatable fields from the companion `_locales` table for the
    // requested locale (with fallback) BEFORE deserialization and upload/relationship/component
    // expansion — the companion stores JSON/upload/relationship values in their raw storage form,
    // so the overlay must land before those transforms run (matching the collection read path).
    // No-op when localization is off or the single isn't localized.
    try {
      await this.populateLocalized(
        slug,
        singleMeta,
        doc,
        options.locale,
        options.fallbackLocale,
        statusFilterValues,
        params.translations,
        options.sourceLocales === true,
        params.revealed
      );
      // `translations: "all"`: every language's values beside the read's own,
      // read as stored, so the decoding below reaches them with the row's.
      if (options.translations === "all") {
        await this.populateLocalizedAll(
          slug,
          singleMeta,
          doc,
          statusFilterValues,
          params.revealed
        );
      }
    } catch (error) {
      throw translationLoadFailure(slug, error);
    }

    doc = this.deserializeJsonFields(doc, singleMeta.fields);
    // The references the row holds, those inside a group with no name among them: their columns
    // are on this row (`fieldsStoredOnRow`), so they are expanded as one beside the group is.
    const rowFields = fieldsStoredOnRow(singleMeta.fields);
    doc = await this.readUploadFields(doc, rowFields, options);
    // The language this read resolved to, shared by both expansions below so a
    // related row and a related row inside a component are judged alike.
    const readChain = resolveLocaleChain(
      this.localization,
      options.locale,
      options.fallbackLocale
    );
    doc = await this.expandRelationshipFields(
      doc,
      rowFields,
      options.depth,
      this.relatedRowAccess(options, enforceRelatedFieldAccess, readChain),
      // The read path threads a caller, so the target collection's field rules
      // can be evaluated for the rows this pulls in.
      true,
      // Its many-to-many links are in junctions named from its table.
      singleMeta.tableName
    );

    if (this.fieldGroupDataService) {
      // A component's relationship fields copy whole rows out of the target
      // collection, which a Single's field list never describes — so the
      // caller travels down to reach the related row's own rules, judged in
      // the language `chain` reads. One builder for the read's own language
      // and for each language read beside it.
      const componentAccess = (chain: string[] | null) =>
        this.componentReadAccess(options, enforceRelatedFieldAccess, chain);
      try {
        doc = (await this.fieldGroupDataService.populateComponentData({
          entry: doc,
          parentTable: singleMeta.tableName,
          fields: singleMeta.fields,
          depth: options.depth,
          // i18n: thread the read locale so an embedded localized component resolves
          // its translatable fields per language, and forward fallback control so a
          // no-fallback read (`?fallback-locale=none`) leaves untranslated embedded
          // fields blank instead of showing default-language text.
          locale: options.locale,
          fallbackLocale: options.fallbackLocale,
          skipLanguages: params.componentSkipLanguages,
          access: componentAccess(readChain),
        })) as SingleDocument;
      } catch (error) {
        // The result builder puts a bare Error's own message on the wire —
        // component table and column names the caller has no business seeing.
        throw NextlyError.is(error)
          ? error
          : NextlyError.internal({
              cause: error instanceof Error ? error : undefined,
              logContext: {
                single: slug,
                reason: "component-population-failed",
              },
            });
      }
    }

    return doc;
  }

  /**
   * What this read takes from the database. With a `select`, the row's other
   * columns are left unread where nothing needs them, so a field whose column
   * is not migrated yet fails only a read that selects it. `readMeta` is the
   * Single as the read assembles it: its selected fields, or all of them.
   */
  private planRead(
    slug: string,
    singleMeta: DynamicSingleRecord,
    hookCollection: string,
    hooksWaived: boolean,
    options: GetSingleOptions
  ): { readMeta: DynamicSingleRecord; columns: string[] | undefined } {
    const plan = singleReadPlan({
      fields: singleMeta.fields,
      select: options.select,
      wholeRow: this.readNeedsWholeRow(
        slug,
        hookCollection,
        hooksWaived,
        options
      ),
    });
    return plan.columns === undefined
      ? { readMeta: singleMeta, columns: undefined }
      : {
          readMeta: { ...singleMeta, fields: plan.fields },
          columns: plan.columns,
        };
  }

  /**
   * Whether this read must take the Single's whole row whatever it selects.
   * A read hook, the Single's own or a field's, is handed the document, and a
   * field read rule that runs for this read is judged on it (a field group's
   * beside it), so any of them may read a field the caller left out. Such a
   * read takes every column, and only its answer is narrowed.
   */
  private readNeedsWholeRow(
    slug: string,
    hookCollection: string,
    hooksWaived: boolean,
    options: GetSingleOptions
  ): boolean {
    if (
      !hooksWaived &&
      (this.hookRegistry.hasHooks("beforeRead", hookCollection) ||
        this.hookRegistry.hasHooks("afterRead", hookCollection) ||
        hasFieldHook("single", slug, "afterRead"))
    ) {
      return true;
    }
    if (fieldRulesSkipped(options)) return false;
    return (
      hasFieldAccessRule("single", slug, "read") ||
      anyFieldGroupHasAccessRule("read")
    );
  }

  /**
   * The languages the Single's read gate refuses, for a read carrying every language's values
   * (`translations: "all"`). Such a read is admitted once for the language it reads; here the
   * gate is asked again with each configured language alone. Asked before anything is read in
   * those languages beyond the document's own values, so no field group is read in a refused
   * language (`assembleStoredDocument`), and the language is then withheld from every value
   * beside the document (`withholdLanguages`). A trusted read asks no gate and nothing is
   * refused.
   */
  private async languagesTheGateRefuses(
    slug: string,
    options: GetSingleOptions
  ): Promise<ReadonlySet<string>> {
    const refused = new Set<string>();
    if (options.overrideAccess === true || options.translations !== "all") {
      return refused;
    }
    for (const { code: locale } of this.localization?.locales ?? []) {
      const denied = await withRuleLanguage({ locale, locales: [locale] }, () =>
        checkSingleAccess({
          slug,
          operation: "read",
          user: options.user,
          overrideAccess: options.overrideAccess,
          // Never attested by the route here: a route admits the read for the
          // language it asked, and each other language's rule is asked anew.
          routeAuthorized: false,
          rbacAccessControlService: this.rbacAccessControlService,
          authenticatedScope: options.authenticatedScope,
          visitor: this.fieldRuleVisitor,
          logger: this.logger,
        })
      );
      if (denied) refused.add(locale);
    }
    return refused;
  }

  /**
   * Field read rules on one Single document, in place: its own fields, and
   * the fields inside the field groups it holds.
   */
  private async judgeReadFields(
    doc: Record<string, unknown>,
    slug: string,
    fields: FieldConfig[],
    options: GetSingleOptions,
    /** Every language's values beside the document, kept off it until judged. */
    besides?: unknown
  ): Promise<void> {
    // Field read access, then the field-level afterRead hooks, then field
    // read access AGAIN, sharing one redactions store: the two passes the
    // collection read runs. The first hides a denied field from the hooks,
    // so a hook on an allowed field cannot read a denied sibling and copy it
    // onto its own value; the second re-judges the post-hook document, with
    // the first pass's removals restored as evidence where the rows still
    // stand, so a denied field a hook reintroduced is caught. Document trust
    // and FIELD trust are separate questions and this read may answer them
    // differently: `overrideAccess` alone means both; a caller that asked for
    // field rules to be enforced keeps its document bypass and gives up only
    // the field one.
    const skipFieldRules = fieldRulesSkipped(options);
    // The field-access identity, never the hook one. A preview judges these
    // fields as the sharer while the hooks go on seeing the anonymous bearer
    // who is actually asking.
    const fieldAccessUser = options.fieldAccessUser ?? options.user;
    const fieldAccess = {
      kind: "single" as const,
      slug,
      entry: doc,
      user: fieldAccessUser,
      overrideAccess: skipFieldRules,
      // One grants resolver for both passes, so the caller's roles and
      // permissions are read once and both passes judge with one authority:
      // a scoped API key's own grants, never its owner's.
      grants: callerAccessGrants(
        fieldAccessUser,
        options.authenticatedScope,
        undefined,
        // A visitor's Public grants as this service's gate read them.
        this.fieldRuleVisitor
      ),
    };
    // The rules on fields inside field groups, which the Single's own pass
    // does not reach, judged with the same grants resolver. Before
    // the hooks and after them, as the collection read runs it: a hook cannot
    // copy a denied value onto an allowed field, one it puts back is caught,
    // and the second run restores what the first removed as evidence.
    const fieldGroupPass = skipFieldRules
      ? undefined
      : await liveFieldGroupReadPass(fields, this.fieldGroupDataService);
    // One document's field pipeline, for the document and for each
    // language's values beside it alike, so a language's value is withheld
    // or reshaped exactly as the document's own would be.
    const finishFields = async (entry: Record<string, unknown>) => {
      const target = { ...fieldAccess, entry };
      const sourceRedactions: ReadAccessRedactions = new WeakMap();
      // The field groups' own store, so the Single's second pass can be shown
      // what their first pass removed; see `withFieldGroupEvidence`.
      const fieldGroupRedactions: ReadAccessRedactions = new WeakMap();
      const fieldGroupCaller = {
        user: fieldAccessUser,
        authenticatedScope: options.authenticatedScope,
        grants: fieldAccess.grants,
        redactions: fieldGroupRedactions,
      };
      await applyFieldReadAccess(target, sourceRedactions);
      await fieldGroupPass?.(entry, fieldGroupCaller);

      // The fields' own afterRead hooks are read hooks like the Single's, and
      // waived with them for the plugin that declared it.
      if (!readHooksWaived(options.hookExemptRead, slug)) {
        await runFieldHooks({
          kind: "single",
          slug,
          phase: "afterRead",
          data: entry,
          operation: "read",
          user: options.user,
        });
      }

      await withFieldGroupEvidence(entry, fieldGroupRedactions, () =>
        applyFieldReadAccess(target, sourceRedactions)
      );
      await fieldGroupPass?.(entry, fieldGroupCaller);
    };
    // The document as its own pass finds it, before that pass withholds
    // anything, nested values included: each language's rules are judged on
    // the same evidence.
    const evidence = detachedCopy(doc);
    await finishFields(doc);
    if (besides !== undefined) doc[ALL_LOCALES_KEY] = besides;
    // Every language's values beside the document go through the same
    // pipeline, asked in that language: a rule answering by value or by
    // language, and a field hook that masks a value, act on each language's
    // value as they act on the document's.
    await judgeEachLanguage(
      doc,
      (inLanguage, locale) =>
        withRuleLanguage({ locale, locales: [locale] }, () =>
          finishFields(inLanguage)
        ),
      evidence
    );
    // The side keys say only what the document says: a withheld field's
    // source language is withheld with it.
    narrowToRowFields(doc);
  }

  // ============================================================
  // Public API
  // ============================================================

  /**
   * Get a Single document by slug.
   *
   * Auto-creates the document with default field values if it does
   * not yet exist.
   */
  async get(
    slug: string,
    options: GetSingleOptions = {}
  ): Promise<SingleResult> {
    // Not the options themselves: they carry the request, whose headers hold
    // the caller's credentials.
    this.logger.debug("Getting Single document", {
      slug,
      locale: options.locale,
    });

    // ONE instant for this read. Both visibility checks below resolve releases
    // against it, so a release becoming due between them cannot admit the row
    // for the deferred-rule screen and then 404 the document it returns.
    const readNow = new Date();

    try {
      // 1. Get Single metadata from registry
      const singleMeta = await resolveSingleForRequest(
        this.adapter,
        this.singleRegistryService,
        slug,
        this.logger
      );
      if (!singleMeta) {
        return singleAbsentResult(slug);
      }

      // 1.5. Access check (RBAC) after metadata, before hooks/DB operations.
      const accessDenied = await checkSingleAccess({
        slug,
        operation: "read",
        user: options.user,
        overrideAccess: options.overrideAccess,
        routeAuthorized: options.routeAuthorized,
        rbacAccessControlService: this.rbacAccessControlService,
        // A scoped API key is judged on its OWN read grant, so a super-admin-owned
        // key does not skip the read gate via the owner's roles.
        authenticatedScope: options.authenticatedScope,
        // A visitor is judged by the Public role this service's field rules
        // read below.
        visitor: this.fieldRuleVisitor,
        logger: this.logger,
      });
      if (accessDenied) {
        return accessDenied;
      }

      const statusFilter = resolveStatusFilter({
        collectionHasStatus:
          (singleMeta as { status?: boolean }).status === true,
        overrideAccess: options.overrideAccess === true,
        explicit: options.status,
        publishedOnly: readsAsVisitor(options),
      });

      // 2. Build shared context for hooks (seed with caller-provided context)
      const sharedContext: Record<string, unknown> = { ...options.context };
      // Resolved once for the whole operation, so every hook phase is told the
      // same thing about the caller.
      const requestFacts = resolveRequestFacts(options.request);
      const hookCollection = getSingleHookCollection(slug);
      // A plugin reading a Single it declared carries a grant, and the grant
      // waives every read hook below: these three phases and the fields'
      // afterRead hooks. Related rows keep their own.
      const hooksWaived = readHooksWaived(options.hookExemptRead, slug);

      // 3. Execute beforeOperation hook
      if (
        !hooksWaived &&
        this.hookRegistry.hasHooks("beforeOperation", hookCollection)
      ) {
        await this.hookRegistry.executeBeforeOperation({
          collection: hookCollection,
          operation: "read",
          args: {},
          user: options.user ?? undefined,
          context: sharedContext,
          req: {
            ...requestFacts,
            nextly: resolveNextlyForHooks(),
          },
        });
      }

      // 4. Execute beforeRead hooks
      if (
        !hooksWaived &&
        this.hookRegistry.hasHooks("beforeRead", hookCollection)
      ) {
        const beforeContext = buildSingleHookContext({
          collection: hookCollection,
          operation: "read",
          data: { slug },
          user: options.user ?? undefined,
          context: sharedContext,
          req: requestFacts,
        });
        await this.hookRegistry.execute("beforeRead", beforeContext);
      }

      // 5. Fetch document from database. Read after the hooks rather than
      // reusing the row an access decision loaded before them: a `beforeRead`
      // hook may write, and a response built from the earlier snapshot would
      // report values the read no longer finds.
      // With a `select`, only what the read needs (`planRead`).
      const { readMeta, columns } = this.planRead(
        slug,
        singleMeta,
        hookCollection,
        hooksWaived,
        options
      );
      const read = await this.readDocument(slug, readMeta, options, columns);
      let { doc, translations } = read;

      // 6. Auto-create if document doesn't exist. Capture the initial version
      // when the Single is versioned so a first-read materialization still
      // starts a history (the mutation path records its own first version).
      if (!doc) {
        const absent = await this.documentInPlaceOfNone(
          slug,
          singleMeta,
          options
        );
        if ("answer" in absent) return absent.answer;
        ({ doc, translations } = absent);
      }

      // 6.5. Apply Draft/Published auto-filter. For Singles the rule is
      // identical to Collections: when status is enabled, public callers see
      // only published; trusted callers see all. A draft Single returns 404
      // so its existence is invisible to public callers — same response shape
      // as a not-yet-created Single.
      if (
        statusFilter &&
        !(await this.isSingleVisible({
          slug,
          documentId: (doc as { id?: unknown }).id,
          storedStatus: (doc as { status?: string }).status,
          statusFilter,
          now: readNow,
        }))
      ) {
        return singleAbsentResult(slug);
      }
      // A public read in a language the Single is not published in finds no
      // Single, as a collection read finds no entry. Asked of every read, its
      // translations joined with the document or read apart from it: a read
      // whose language chain leaves a language of the version out (one with no
      // fallback) reads them apart, and is held to the same rule.
      const inLanguage = statusFilter
        ? (translations ??
          (await this.languageReadParts(
            slug,
            singleMeta,
            options.locale,
            options.fallbackLocale
          )))
        : null;
      if (
        statusFilter &&
        inLanguage &&
        !(await this.publishedInRequestedLanguage(inLanguage, statusFilter, {
          slug,
          now: readNow,
        }))
      ) {
        return singleAbsentResult(slug);
      }

      // 6.9 - 7.7. Resolve translations and expand uploads, relationships and
      // components into the document.
      //
      // Related rows are redacted HERE rather than after the response is built,
      // unlike this Single's own fields. A related row's chosen label is a copy
      // of one of its field values, derived while the row is expanded, so
      // redacting afterwards would leave a withheld value standing in the label
      // it was copied into.
      // The stored counter, taken before anything below strips it with the
      // other server-only columns or overlays a held draft on the document.
      const storedRevisions = storedRevisionsOf([doc]);
      // Not joined with the document — including one this read just created —
      // the translation counters now, before the translated content is read.
      const countersFirst = translations
        ? undefined
        : await this.languageCountersFirst(singleMeta, doc);

      // Read once for both uses below.
      const revealed = await this.revealedBy(slug, statusFilter, readNow);
      // The languages the read gate refuses, decided before any field group is read in them: none
      // is read beside the document, and each is withheld from every value beside it below.
      const refusedLanguages = await this.languagesTheGateRefuses(
        slug,
        options
      );
      // The languages a public reader's field groups fall back past, asked of the fields the
      // assembly populates field groups from (`readMeta`'s, narrowed by `select`).
      const componentSkipLanguages = await this.componentSkipLanguages(
        slug,
        singleMeta,
        readMeta.fields,
        doc,
        statusFilter,
        revealed
      );
      doc = await this.assembleStoredDocument({
        slug,
        singleMeta: readMeta,
        doc,
        options,
        statusFilterValues: statusFilter ? statusFilter.values : undefined,
        enforceRelatedFieldAccess: true,
        translations,
        // Read as a due release will publish them, as the read admitted it.
        revealed: new Set<unknown>(revealed),
        componentSkipLanguages,
      });

      // On a trusted draft-view read, surface this Single's pending change in
      // place of the live document. Placed AFTER the live assembly, so
      // re-reading live companion values by the same id cannot clobber the
      // draft's, and BEFORE the password strip, the afterRead hooks and the
      // field-level read access below, so a snapshot is redacted and judged
      // exactly like any other read.
      //
      // The decision comes from the same rule the WRITE uses. A read that
      // decided this for itself is how a held edit becomes invisible: the write
      // reports success and the read returns the old content.
      const overlay = await this.overlayWorkingDraft({
        slug,
        singleMeta,
        doc,
        options,
        enforceRelatedFieldAccess: true,
      });
      doc = overlay.doc;
      // Its field groups in every language beside the document the read returns.
      await this.populateFieldGroupsBeside({
        slug,
        singleMeta: readMeta,
        doc,
        options,
        enforceRelatedFieldAccess: true,
        componentSkipLanguages,
        refusedLanguages,
        pending: overlay.pending,
      });

      // attach the per-locale `_translations` overview for the admin's language pills
      // (opt-in via `?translation-status=1`). No-op for non-localized singles / public reads.
      if (options.translationStatus) {
        // Told the read's status filter, so a language this read hides (a
        // draft on a published read) is hidden from the overview too.
        await this.attachTranslationOverview(
          slug,
          singleMeta,
          doc,
          statusFilter,
          // As the read admitted it: a due release's languages are published.
          new Set<unknown>(revealed),
          await toldOfUnpublishedWork(slug, options)
        );
      }

      // Redact password hashes and the columns that never leave the server
      // BEFORE any afterRead hook runs (a hook could copy either elsewhere);
      // the final redaction below is defense in depth. The server-only set
      // includes any column a schema hook contributed to this Single's table:
      // it is a real column, so the row read above carries it.
      // Through the field groups held inline in its containers, whose
      // passwords sit in those containers' values.
      const passwordReach = await passwordReachOf(
        singleMeta.fields,
        this.fieldGroupDataService
      );
      const singleHasPassword = reachesPasswordField(
        singleMeta.fields,
        passwordReach
      );
      if (singleHasPassword) {
        stripPasswordFieldValues(doc, singleMeta.fields, passwordReach);
        // Every language's values beside it too: a password inside a
        // translated group or repeater is cleared in every language.
        const every = valuesBesideRow(doc);
        if (every) {
          stripPasswordFieldValues(
            every,
            singleMeta.fields,
            keyedByLanguageReach(passwordReach)
          );
        }
      }
      stripServerOnlyColumns(doc, singleMeta.tableName);

      // Each language beside the Single only where its read gate admits it
      // in that language: after its field groups are put beside it, so a
      // refused language is withheld from them too.
      withholdLanguages(doc, refusedLanguages);
      // Each related row the Single holds, on the document, inside a group,
      // a repeater or a component, and in every language's values beside it,
      // answered as its own collection's field afterRead hooks return it: the
      // walk an entry's read runs, so a related row reads alike from either.
      // After the refused languages are withheld, so no hook runs on a value
      // the read does not return; before the Single's own hooks, which are
      // handed the related rows as the walk leaves them. Not waived with the
      // Single's hooks: they belong to the related collection.
      const relationships = this.resolveRelationshipService();
      // FieldConfig and FieldDefinition are structurally compatible for the
      // properties the walk reads, as for the expansion above.
      const nestedFields = singleMeta.fields as unknown as FieldDefinition[];
      const nestedAccess = this.relatedRowAccess(
        options,
        true,
        resolveLocaleChain(
          this.localization,
          options.locale,
          options.fallbackLocale
        )
      );
      // Kept for the whole read: it holds each related row as the walk
      // finished it, which the document is rebuilt from after each of the
      // Single's own hook phases below, as an entry is after its collection's.
      const nestedState = relationships?.createNestedHookState();
      // Rebuild the document's related rows from that state: whatever a hook
      // of the Single's did to one, it reads as its own collection answered it.
      const reprojectRelatedRows = async (current: SingleDocument) => {
        if (!relationships || !nestedState) return;
        await relationships.reprojectDocumentRelatedRows(
          current,
          nestedFields,
          nestedAccess,
          nestedState
        );
      };
      if (relationships && nestedState) {
        await relationships.applyNestedFieldHooksToDocument(
          doc,
          nestedFields,
          nestedAccess,
          nestedState
        );
      }
      // Every language's values beside the Single are kept off it while its
      // hooks and its own field rules run, and put back only to be judged
      // language by language: no hook is handed a value before it is judged,
      // so none can copy a withheld one into a field it may show.
      const besideDoc = doc[ALL_LOCALES_KEY];
      delete doc[ALL_LOCALES_KEY];

      // 8. Execute afterRead hooks
      if (
        !hooksWaived &&
        this.hookRegistry.hasHooks("afterRead", hookCollection)
      ) {
        const afterContext = buildSingleHookContext({
          collection: hookCollection,
          operation: "read",
          data: doc,
          user: options.user ?? undefined,
          context: sharedContext,
          req: requestFacts,
        });
        const transformedData = await this.hookRegistry.execute(
          "afterRead",
          afterContext
        );
        if (transformedData !== undefined) {
          doc = transformedData;
        }
      }
      // After the Single's own read hooks, before its field rules and field
      // hooks are handed the document.
      await reprojectRelatedRows(doc);

      this.logger.debug("Single document retrieved", { slug, id: doc.id });

      await this.judgeReadFields(
        doc,
        slug,
        singleMeta.fields,
        options,
        besideDoc
      );
      // After its field hooks, which are handed the document and every
      // language's values beside it.
      await reprojectRelatedRows(doc);

      // Defense in depth, after every user callback on this document: hooks,
      // access rules and field rules are all app code, and this is the last
      // point at which a password value or a server-only column could still be
      // put back, in the document or in any language's values beside it.
      if (singleHasPassword) {
        stripPasswordFieldValues(doc, singleMeta.fields, passwordReach);
        const every = valuesBesideRow(doc);
        if (every) {
          stripPasswordFieldValues(
            every,
            singleMeta.fields,
            keyedByLanguageReach(passwordReach)
          );
        }
      }
      stripServerOnlyColumns(doc, singleMeta.tableName);

      // The fields asked for: after every hook, rule and strip, so none of
      // them can put back what was left out; before the version.
      doc = selectedAnswer(doc, options.select);

      // Last, so no hook can drop or forge it. The live row's version, a held
      // draft overlaid on the document included.
      this.attachVersion(doc, {
        stored: storedRevisions,
        translations,
        countersFirst,
        locale: options.revisionLocale ?? options.locale,
      });

      // After every gate above: only a read already granted is told who
      // changed the Single and where the site serves it, as an entry's is.
      if (options.details && doc.id !== undefined && doc.id !== null) {
        doc._details = await entryDetails({
          type: { kind: "single", slug },
          entry: doc,
          locale: options.locale,
        });
      }

      return {
        success: true,
        statusCode: 200,
        data: doc,
      };
    } catch (error) {
      this.logger.error("Failed to get Single document", { slug, error });
      // A read the database is not migrated for answers as such, not as a 500.
      return buildSingleErrorResult(
        await asNotMigrated(
          error,
          singleNotMigrated(this.singleRegistryService, slug, {
            trusted: fieldTrustOf(options),
          })
        ),
        "Failed to get Single document",
        this.adapter.dialect
      );
    }
  }

  /**
   * The Single's translation counters, read before its translated content
   * (`languageCountersBeforeContent`); undefined without a document, or for a
   * Single that keeps no translations or whose table is not there yet.
   */
  private async languageCountersFirst(
    singleMeta: DynamicSingleRecord,
    doc: { id?: unknown } | null
  ) {
    if (!doc || typeof doc.id !== "string") return undefined;
    const table = `${singleMeta.tableName}_locales`;
    // Where its translatable values live, as the read takes them
    // (`languageReadParts`): every Single's, once the site keeps each one
    // per language, not only one marked translated.
    const translated =
      this.localization !== undefined && storesPerLanguage(singleMeta);
    return languageCountersBeforeContent(
      this.adapter.getDrizzle<SelectsRows>(),
      {
        dialect: this.adapter.dialect,
        languagesTable:
          translated && (await isCompanionReady(this.adapter, table))
            ? table
            : null,
        localization: this.localization,
        ids: [doc.id],
      }
    );
  }

  /**
   * Publish the document's version on `doc`, from the counter read with it and
   * the translation counters this read took: with the content in the joined
   * read, or before it. A Single that keeps no translations, or whose table is
   * not there yet, has none, and its version names no language.
   */
  private attachVersion(
    doc: Record<string, unknown>,
    args: {
      stored: ReadonlyMap<string, unknown>;
      translations: JoinedTranslations | undefined;
      /** Counters read before the content, when it was not joined. */
      countersFirst?: Awaited<ReturnType<typeof languageCountersBeforeContent>>;
      locale: string | undefined;
    }
  ): void {
    const joined = args.translations
      ? languageRevisionsOf(args.translations.companionRows)
      : undefined;
    attachDocumentVersions([doc], {
      stored: args.stored,
      localization: this.localization,
      locale: args.locale,
      ...(args.translations && joined
        ? {
            known: {
              revisions: joined,
              locales: args.translations.localeChain,
            },
          }
        : args.countersFirst
          ? { known: args.countersFirst }
          : {}),
    });
  }

  /** The Single's translations table, as its reads describe it; null when it has none. */
  private companionOf(
    slug: string,
    singleMeta: DynamicSingleRecord
  ): CompanionSchema | null {
    return buildCompanionSchema({
      slug,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: publishesPerLanguage(singleMeta),
    });
  }

  /**
   * On a public read, the languages the Single is not published in: what the field groups it
   * holds read their translations past, as its own translated fields do. `undefined` where nothing
   * is skipped; see `languagesNotPublishedIn`. `populated` is the fields the read populates field
   * groups from: a read that populates none skips nothing, and pays no query for it.
   */
  private async componentSkipLanguages(
    slug: string,
    singleMeta: DynamicSingleRecord,
    populated: readonly FieldConfig[],
    doc: SingleDocument,
    statusFilter: StatusFilter | null,
    revealed: readonly string[]
  ): Promise<ReadonlySet<string> | undefined> {
    const id = (doc as { id?: unknown }).id;
    const companion = this.companionOf(slug, singleMeta);
    // Asked before the readiness probe, so a trusted or draft read pays nothing for it. Whether the
    // read populates a field group is the population's own answer (`fieldGroupFieldsToPopulate`):
    // the assembly hands it `populated` with no selection, which `readMeta` has already applied.
    if (
      statusFilter?.isPublicRead !== true ||
      companion?.hasStatus !== true ||
      (typeof id !== "string" && typeof id !== "number") ||
      !this.fieldGroupDataService ||
      fieldGroupFieldsToPopulate(populated).length === 0
    ) {
      return undefined;
    }
    const skipped = await languagesNotPublishedIn({
      db: this.adapter.getDrizzle<
        Parameters<typeof languagesNotPublishedIn>[0]["db"]
      >(),
      companion,
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      statusFilter,
      locales: (this.localization?.locales ?? []).map(l => l.code),
      ids: [id],
      revealed,
    });
    return skipped?.get(String(id));
  }

  /**
   * The Single ids a due release reveals to this read at `now`; none for a
   * read of pending work, which a release has nothing to reveal to.
   */
  private async revealedBy(
    slug: string,
    statusFilter: StatusFilter | null | undefined,
    now: Date
  ): Promise<readonly string[]> {
    if (!statusFilter?.isPublicRead) return [];
    return (
      await this.releaseVisibility.decisions({
        scopeKind: "single",
        scopeSlug: slug,
        now,
      })
    ).reveal;
  }

  /**
   * Whether the Single, read with `translations`, is published in the
   * requested language, judged by the one rule collection reads apply
   * (`publishedInLanguageCondition`); true where that rule keeps nothing out.
   */
  private async publishedInRequestedLanguage(
    translations: Omit<JoinedTranslations, "companionRows">,
    statusFilter: StatusFilter,
    /** Which Single, and the instant this read resolves releases against. */
    release: { slug: string; now: Date }
  ): Promise<boolean> {
    // A due release makes the Single public in every language before its own
    // rows are written, as `isSingleVisible` already admits it.
    const revealed = await this.revealedBy(
      release.slug,
      statusFilter,
      release.now
    );
    const condition = publishedInLanguageCondition({
      companion: translations.companion,
      statusFilter,
      revealed,
      localeChain: translations.localeChain,
      mainIdColumn: (translations.mainTable as { id?: unknown }).id,
      dialect: this.adapter.dialect,
    });
    if (!condition) return true;
    // The id alone: a read that selects some fields reads only those columns,
    // so a column not migrated yet fails only a read that selects it.
    const found = await selectEntryWithCompanion({
      db: this.adapter.getDrizzle(),
      mainTable: translations.mainTable,
      projection: tableProjection(translations.mainTable, ["id"]),
      where: condition,
      companionTable: translations.companion.table,
      localeChain: translations.localeChain.slice(0, 1),
    });
    return found.entry !== undefined && found.entry !== null;
  }

  /**
   * The Single's stored document, or null when it has none yet. A translated Single takes its
   * translations in the same query as its document, once its translations table is there to join
   * to: one round trip where reading them after it took two. Read through the Single's own
   * registered table, as the adapter reads its document.
   */
  private async readDocument(
    slug: string,
    singleMeta: DynamicSingleRecord,
    options: GetSingleOptions,
    /** The columns of the Single's own table to read; undefined reads all. */
    columns?: string[]
  ): Promise<{
    doc: SingleDocument | null;
    translations: JoinedTranslations | undefined;
  }> {
    const joinable = await this.joinableTranslations(slug, singleMeta, options);
    if (!joinable) {
      // Inside a read routed to a plugin's transaction the row is read with a
      // shared lock (`readLocksRows`): the latest committed row, held until
      // that transaction ends. A read that asked for no lock reads it plainly.
      const doc = await this.adapter.selectOne<SingleDocument>(
        singleMeta.tableName,
        {
          ...(readLocksRows(this.adapter) ? { forShare: true } : {}),
          ...(columns === undefined ? {} : { columns }),
        }
      );
      return { doc, translations: undefined };
    }
    // As the translations read it stands for fails: the database's own message, which names the
    // translations table and its columns, never reaches the answer.
    const joined = await selectEntryWithCompanion({
      db: this.adapter.getDrizzle(),
      mainTable: joinable.mainTable,
      ...(columns === undefined
        ? {}
        : { projection: tableProjection(joinable.mainTable, columns) }),
      where: undefined,
      companionTable: joinable.companion.table,
      localeChain: joinable.localeChain,
      lockingOn: this.adapter,
    }).catch((error: unknown) => {
      throw translationLoadFailure(slug, error);
    });
    const doc = (joined.entry as SingleDocument | undefined) ?? null;
    return {
      doc,
      translations: doc
        ? { ...joinable, companionRows: joined.companionRows }
        : undefined,
    };
  }

  /**
   * What a Single's read needs to take its translations in the same query as its document: the
   * language chain, the translations table, and the Single's own registered table, which the
   * adapter reads the document through. Null, and the read stays as it was, when
   * `populateLocalized` would resolve nothing, when the translations table is not there yet, or
   * when the adapter holds no table for the Single.
   */
  private async joinableTranslations(
    slug: string,
    singleMeta: DynamicSingleRecord,
    {
      locale,
      fallbackLocale,
      revisionLocale,
    }: Pick<GetSingleOptions, "locale" | "fallbackLocale" | "revisionLocale">
  ): Promise<Omit<JoinedTranslations, "companionRows"> | null> {
    const parts = await this.languageReadParts(
      slug,
      singleMeta,
      locale,
      fallbackLocale
    );
    // Joined only when the chain holds every language the version names:
    // otherwise the counters are read before the content, apart from it.
    if (
      !parts ||
      !chainCoversVersion(parts.localeChain, {
        localization: this.localization,
        locale: revisionLocale ?? locale,
      })
    ) {
      return null;
    }
    return parts;
  }

  /**
   * What a read of the Single in a language reads its translations with: the
   * language chain, the translations table, and the Single's own registered
   * table. Null when the read resolves no language chain, the Single keeps no
   * translations, its translations table is not there yet, or the adapter
   * holds no table for it.
   */
  private async languageReadParts(
    slug: string,
    singleMeta: DynamicSingleRecord,
    locale: string | undefined,
    fallbackLocale: string | false | undefined
  ): Promise<Omit<JoinedTranslations, "companionRows"> | null> {
    const localeChain = resolveLocaleChain(
      this.localization,
      locale,
      fallbackLocale
    );
    if (!localeChain || !storesPerLanguage(singleMeta)) return null;
    const companion = this.companionOf(slug, singleMeta);
    if (!companion) return null;
    if (
      (await resolveCompanionSchemaReadiness(this.adapter, companion)) !==
      "ready"
    ) {
      return null;
    }
    const mainTable = (
      this.adapter as unknown as {
        tableResolver?: { getTable(name: string): unknown } | null;
      }
    ).tableResolver?.getTable(singleMeta.tableName);
    return mainTable ? { mainTable, companion, localeChain } : null;
  }

  /**
   * i18n: overlay a localized single's translatable fields from its companion
   * `single_<slug>_locales` row for the resolved locale chain. No-op when localization is
   * off, the single isn't localized, or it has no translatable fields.
   */
  private async populateLocalized(
    slug: string,
    singleMeta: DynamicSingleRecord,
    doc: Record<string, unknown>,
    locale: string | undefined,
    fallbackLocale: string | false | undefined,
    statusFilterValues: readonly string[] | undefined,
    /** The document's translations, when they were read with it: resolved, not read again. */
    translations?: JoinedTranslations,
    /** Also attach each value's source language (`_sources`). */
    sources = false,
    /** The documents a due release reveals (`PopulateCompanionArgs.revealed`). */
    revealed?: ReadonlySet<unknown>
  ): Promise<void> {
    if (translations) {
      fillCompanionFields({
        rows: [doc],
        companionRows: translations.companionRows,
        // A container placing a component is put back by its component's fields.
        localizedFields: await withComponentShapes(
          translations.companion.localizedFields,
          this.adapter.getDrizzle()
        ),
        localeChain: translations.localeChain,
        idKey: "id",
        statusValues:
          translations.companion.hasStatus && statusFilterValues
            ? statusFilterValues
            : undefined,
        revealed,
        sources,
      });
      return;
    }
    const localeChain = resolveLocaleChain(
      this.localization,
      locale,
      fallbackLocale
    );
    if (!localeChain) return;
    // Gate on THIS single's flag: a non-localized single has no companion table, and
    // buildCompanionSchema would otherwise classify its text fields as translatable and query a
    // `single_<slug>_locales` table that doesn't exist. (The read swallows that, but skip it.)
    if (!storesPerLanguage(singleMeta)) return;
    const companion = this.companionOf(slug, singleMeta);
    if (!companion) return;
    await populateCompanionFields({
      db: this.adapter.getDrizzle(),
      companionTable: companion.table,
      localizedFields: companion.localizedFields,
      rows: [doc],
      localeChain,
      idKey: "id",
      // Public reads pass the published filter so a draft translation never leaks;
      // admin/status=all passes undefined (no filter). Only meaningful when the
      // companion carries a per-locale `_status`.
      statusValues:
        companion.hasStatus && statusFilterValues
          ? statusFilterValues
          : undefined,
      // A pooled read, so this may resolve rather than only read what is remembered.
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      sources,
      revealed,
    });
  }

  /**
   * Attach every language's values of the Single's translatable fields beside
   * its own, under `_allLocales` (`{ field: { code: value } }`), as the
   * collection read does. A public read holds published values only. No-op
   * when localization is off or the Single keeps no translations.
   */
  private async populateLocalizedAll(
    slug: string,
    singleMeta: DynamicSingleRecord,
    doc: Record<string, unknown>,
    statusFilterValues: readonly string[] | undefined,
    /** The documents a due release reveals (`PopulateCompanionArgs.revealed`). */
    revealed?: ReadonlySet<unknown>
  ): Promise<void> {
    if (!this.localization || !storesPerLanguage(singleMeta)) return;
    const companion = this.companionOf(slug, singleMeta);
    if (!companion) return;
    // Read into a copy keyed by id, then attached beside the document's own
    // values: the document keeps every field in its own language and type.
    // Its repeaters and groups keeping one structure carry it, for each language's text to be
    // laid on (`structuresBeside`).
    const everyLanguage: Record<string, unknown> = {
      id: doc.id,
      ...(await structuresBeside(
        doc,
        companion.localizedFields,
        this.adapter.getDrizzle()
      )),
    };
    await populateCompanionFieldsAllLocales({
      db: this.adapter.getDrizzle(),
      companionTable: companion.table,
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      localizedFields: companion.localizedFields,
      rows: [everyLanguage],
      locales: this.localization.locales.map(l => l.code),
      statusValues:
        companion.hasStatus && statusFilterValues
          ? statusFilterValues
          : undefined,
      revealed,
    });
    doc[ALL_LOCALES_KEY] = Object.fromEntries(
      companion.localizedFields.map(field => [
        field.name,
        everyLanguage[field.name],
      ])
    );
  }

  /**
   * Attach a per-locale `_translations` map (which languages are translated + each
   * one's draft/published status) to the document, for the admin editor's per-language status
   * pills. No-op when localization is off or the Single keeps no translatable value per
   * language. Mirrors the collection read path's `populateTranslationMeta`.
   */
  /**
   * Attach the per-locale overview, converting a strict failure into the
   * canonical internal error.
   *
   * The overview read only throws for a caller that will judge on it, and the
   * result builder puts a bare Error's own message on the wire — companion
   * table and column names the caller has no business seeing.
   */
  private async attachTranslationOverview(
    slug: string,
    singleMeta: DynamicSingleRecord,
    doc: Record<string, unknown>,
    statusFilter: StatusFilter | null | undefined,
    /** The Single ids a due release reveals to this read (`TranslationStatusArgs.revealed`). */
    revealed: ReadonlySet<unknown>,
    /** Whether the read is told of unpublished work (`toldOfUnpublishedWork`). */
    told: boolean
  ): Promise<void> {
    try {
      await this.populateTranslationMeta(
        slug,
        singleMeta,
        doc,
        statusFilter,
        revealed,
        told
      );
    } catch (error) {
      // Same reasoning as the overlay above: a failed overview read reaches here, and is
      // normalized rather than handed to the wire as the driver wrote it.
      throw NextlyError.is(error)
        ? error
        : NextlyError.internal({
            cause: error instanceof Error ? error : undefined,
            logContext: {
              single: slug,
              reason: "translation-overview-failed",
            },
          });
    }
  }

  /**
   * Which languages of the Single hold a pending change. One document here, but the same batched
   * lookup the collection read uses, so both overviews answer the question the same way.
   */
  private async pendingChangeLocalesOf(
    slug: string,
    doc: Record<string, unknown>
  ) {
    if (typeof doc.id !== "string") return undefined;
    return new VersionsRepository(this.adapter).findPendingChangeLocales(
      "single",
      slug,
      [doc.id]
    );
  }

  private async populateTranslationMeta(
    slug: string,
    singleMeta: DynamicSingleRecord,
    doc: Record<string, unknown>,
    /** The read's lifecycle bound; a public read is told of published languages only. */
    statusFilter: StatusFilter | null | undefined,
    /** The Single ids a due release reveals to this read. */
    revealed: ReadonlySet<unknown>,
    /** Whether the read is told of unpublished work. */
    told: boolean
  ): Promise<void> {
    // Gate on where the Single's translatable values live, as the write and the other translation
    // paths in this file do, not on the product's own flag: a site that keeps every translatable
    // value per language stores a Single's text there whether it is marked translatable or not,
    // and its top-level components' text with it. One that keeps nothing per language has no
    // per-locale translation status to attach.
    if (!this.localization || !storesPerLanguage(singleMeta)) return;
    const companion = buildCompanionSchema({
      slug,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: publishesPerLanguage(singleMeta),
    });
    // A public read, and one not told of unpublished work, is told which
    // languages are published and nothing of the work in progress, as a
    // collection's overview is.
    const publicRead = !told || statusFilter?.isPublicRead === true;
    const pendingChangeLocales = publicRead
      ? undefined
      : await this.pendingChangeLocalesOf(slug, doc);
    if (!companion) {
      // No translation table of its own: a Single whose only translatable text is in its
      // top-level components still has an overview, read from those components alone, as on a
      // collection.
      await populateComponentOnlyTranslationStatus({
        adapter: this.adapter,
        parentTable: singleMeta.tableName,
        fields: singleMeta.fields,
        rows: [doc],
        locales: this.localization.locales.map(l => l.code),
        defaultLocale: this.localization.defaultLocale,
        staleness: !publicRead,
        provenance: (await translationProvenancePresent(
          this.adapter,
          this.logger
        ))
          ? {
              scopeKind: "single" as const,
              scopeSlug: slug,
              dialect: this.adapter.dialect,
              ...provenanceFieldsOf([]),
            }
          : undefined,
        pendingChangeLocales,
        idKey: "id",
        revealed,
      });
      return;
    }
    // Resolved once and read twice — see the collection path for why probing a companion that is
    // not `ready` costs an introspection for an answer that is discarded.
    const readiness = await resolveCompanionSchemaReadiness(
      this.adapter,
      companion
    );
    // Where provenance is recorded (the table is there), each language is
    // judged by its recorded values, as on a collection.
    const provenance = (await translationProvenancePresent(
      this.adapter,
      this.logger
    ))
      ? {
          scopeKind: "single" as const,
          scopeSlug: slug,
          dialect: this.adapter.dialect,
          ...provenanceFieldsOf(companion.localizedFields),
        }
      : undefined;
    // A language whose only text is in a top-level component keeps it on that component's own
    // translation table, as on a collection: such a language is translated, and judged stale
    // with the components' stamps beside its own row's.
    const componentLanguages =
      readiness === "ready" &&
      (typeof doc.id === "string" || typeof doc.id === "number")
        ? await readComponentLanguages({
            adapter: this.adapter,
            parentTable: singleMeta.tableName,
            fields: singleMeta.fields,
            ids: [doc.id],
            locales: this.localization.locales.map(l => l.code),
            stamps: !publicRead,
          })
        : undefined;
    await populateTranslationStatus({
      db: this.adapter.getDrizzle(),
      companionTable: companion.table,
      componentLanguages,
      pendingChangeLocales,
      provenance,
      localizedFields: companion.localizedFields,
      rows: [doc],
      locales: this.localization.locales.map(l => l.code),
      defaultLocale: this.localization.defaultLocale,
      hasStatus: companion.hasStatus,
      // The Single's own row id keys the companion `_parent`, same as the collection path.
      idKey: "id",
      readiness,
      // 🔴 Singles carry the signal too, and the same physical check gates it. Every companion
      // write is stamped whatever the entity, so a Single's languages accumulate truthful
      // timestamps and the comparison is as valid here as on a collection.
      //
      // What a Single does NOT get is the history back-fill — `versionScopeForEntityKind` returns
      // nothing for it by scope, not by structure. That leaves languages written before this
      // shipped with no stamp, and no stamp is absent from the answer rather than reported fresh.
      // So a Single reports staleness for what it can vouch for and stays silent about the rest,
      // which is the same conservative direction the whole feature takes.
      staleness:
        !publicRead &&
        readiness === "ready" &&
        (await resolveCompanionColumn(
          this.adapter,
          companion.companionTableName,
          COMPANION_UPDATED_AT_COLUMN
        ))
          ? {
              companionTableName: companion.companionTableName,
              dialect: this.adapter.dialect,
            }
          : undefined,
      // Only on a Single with per-language status and a scoped read, as on a
      // collection: a published read drops draft translations.
      statusValues:
        companion.hasStatus && statusFilter ? statusFilter.values : undefined,
      revealed,
    });
  }

  // ============================================================
  // Helpers shared with SingleMutationService
  // ============================================================

  /**
   * Create a default document for a Single.
   *
   * Applies default values from field configurations. Always includes
   * the system columns (id, title, slug, created_at, updated_at) that
   * the schema generator adds to every Single table.
   *
   * `captureInitialVersion` records the materialized default as the Single's
   * first version snapshot (v1), atomically with the insert. The read path opts
   * in so a versioned Single that is auto-created on first read still starts a
   * history; the mutation path does NOT, because its subsequent update records
   * the first version itself (opting in there would double-version a first edit).
   */
  /**
   * Build the default document for a Single in memory, WITHOUT inserting it.
   *
   * Returns both the document (system columns + resolved field defaults) and the
   * snake_cased row ready for an insert. The write path uses this to run its
   * hook/validation/authorization pipeline against a would-be default before
   * committing it, so a first write that is refused (for example a publish
   * without the publish permission) never persists a row it would then have to
   * delete — a delete that could clobber a concurrent writer's row.
   */
  async buildDefaultDocument(singleMeta: DynamicSingleRecord): Promise<{
    document: SingleDocument;
    insertValues: Record<string, unknown>;
    /**
     * Default values for the single's TRANSLATABLE fields, keyed by field name
     * (includes localized `title`/`slug`). These belong on the default-locale
     * companion row, not the main table; the auto-create path persists them
     * there so a localized field's default is not stranded as null until it is
     * first written.
     */
    localizedDefaults: Record<string, unknown>;
  }> {
    const now = new Date();
    const id = crypto.randomUUID();

    // Always include system columns that the schema generator adds.
    const defaults: Record<string, unknown> = {
      id,
      title: singleMeta.label || singleMeta.slug,
      slug: singleMeta.slug,
      created_at: now,
      updated_at: now,
    };

    // Surface the status column's DB default ("draft") on the in-memory default
    // too. The write path runs first-update hooks against this document BEFORE
    // the auto-create insert, so without this a hook branching on the initial
    // draft state would see `undefined` where the persisted row (and the old
    // insert-first path) has "draft". Only when the Single has a lifecycle.
    if ((singleMeta as { status?: boolean }).status === true) {
      defaults.status = "draft";
    }

    // i18n: a localized single's main table omits translatable columns (they live in the
    // companion `single_<slug>_locales`). Their defaults are still resolved here (onto the
    // in-memory `document` and the returned `localizedDefaults`) but are kept OFF the main
    // insert below — inserting one would target a column that only exists on the companion.
    const localizedNames = new Set(
      storesPerLanguage(singleMeta)
        ? resolveLocalizedFieldNames(
            singleMeta.fields as { name: string; type: string }[],
            true
          )
        : []
    );

    // A field's `defaultValue` (a function, or a structured value) does not
    // survive serialization to `dynamic_singles.fields`, so it is absent from
    // `singleMeta.fields`. Resolve defaults from the live code-first config when
    // the Single has one; UI-created singles have none and keep the serialized
    // fields (which can only carry primitive defaults). Keyed by field name.
    const codeFirstFields = this.singleRegistryService.getCodeFirstFields(
      singleMeta.slug
    );
    // The author's own `title`/`slug`, whose label/slug seed is dropped before any default is
    // resolved (`withoutOwnIdentitySeeds`).
    const ownIdentity = withoutOwnIdentitySeeds(defaults, codeFirstFields);
    // Both lists are read at the row's level (`fieldsStoredOnRow`): a field inside a group with no
    // name is a column of this row, with a default like one beside the group, and a required one
    // is NOT NULL, so leaving it out of this insert failed the first read.
    const rowFields = fieldsStoredOnRow(singleMeta.fields);
    const codeFirstFieldByName = codeFirstFields
      ? new Map(
          fieldsStoredOnRow(codeFirstFields)
            .filter(field => "name" in field && field.name)
            .map(field => [(field as { name: string }).name, field])
        )
      : undefined;

    // A logical view of the document as it is built, holding structured values as
    // real objects. Function defaults receive THIS, not `defaults`: `defaults`
    // stores json-backed values as JSON strings for the DB insert, so a dependent
    // default reading an earlier group/repeater/JSON field would otherwise see a
    // string instead of the object.
    const logicalDefaults: Record<string, unknown> = { ...defaults };

    // The logical form of a DB-ready default value: a json-backed field's type
    // default (e.g. `getDefaultValue` returning "{}"/"[]") is a string for the
    // insert, but a later dependent default must see the decoded object/array.
    const toLogical = (
      field: Parameters<typeof shouldTreatAsJson>[0],
      dbValue: unknown
    ): unknown => {
      if (shouldTreatAsJson(field) && typeof dbValue === "string") {
        try {
          return JSON.parse(dbValue);
        } catch {
          return dbValue;
        }
      }
      return dbValue;
    };

    /**
     * Resolve one top-level field's own default.
     *
     * Written as a function rather than inline so the loop below can fill a
     * group's or a repeater's children straight after the field they belong
     * to: the branches here end the field's turn, and as inline `continue`s
     * they ended the whole iteration with them.
     */
    const resolveOwnDefault = async (
      field: (typeof singleMeta.fields)[number] & { name: string },
      defaultSource: (typeof singleMeta.fields)[number]
    ): Promise<void> => {
      // Resolve the field's default (explicit defaultValue, else a required
      // field's type-default) once, regardless of whether it is localized — a
      // localized field's default must reach the companion just the same.
      const declared = declaredDefaultOf(defaultSource);
      if (declared !== undefined) {
        // `defaultValue` may be a function `(data) => value`; evaluate it against
        // the document built so far so the stored default is a real value, not a
        // function object. A raw function would be bound as an SQL parameter for
        // the companion/main upsert and fail or persist its stringified form —
        // localized fields now flow through this block, so it must be resolved.
        const resolved =
          typeof declared === "function"
            ? (declared as (data: Record<string, unknown>) => unknown)(
                logicalDefaults
              )
            : declared;
        // Same direct-insert reasoning for passwords: this path never runs
        // `hashPasswordFieldValues`, so a resolved password default would persist
        // in plaintext. Refuse it (a password must be set explicitly to be hashed).
        assertNoPasswordDefault(field, singleMeta.slug);
        // A contributed type's own rules over the resolved value. This row is
        // inserted directly on first read, so nothing downstream would catch a
        // value the field's own type rejects — and a contributed control may be
        // read-only, leaving the stored value uncorrectable from the UI.
        await assertValidPluginDefault(field, resolved, singleMeta.slug);
        // Clone before exposing: a live STATIC structured default is the object
        // stored on the config, so handing that reference to later dependent
        // defaults (which may sort/mutate it) would corrupt the config itself.
        const cloned = cloneDefault(resolved);
        // Keep the value on the logical view for later dependent defaults, and
        // JSON-encode it for the DB insert when the column is json-backed. Encode
        // EVERY defined value, not only objects: a json-backed column stores text
        // (SQLite especially), so a primitive default like `() => true` must be
        // "true", not a raw boolean that better-sqlite3 cannot bind.
        logicalDefaults[field.name] = cloned;
        defaults[field.name] =
          shouldTreatAsJson(field) && cloned !== undefined
            ? JSON.stringify(cloned)
            : cloned;
        return;
      }

      // `title`/`slug` are reserved system identity keys, pre-seeded above with
      // the Single's label/slug string. That seed is valid ONLY for a text
      // identity column — or a same-named field that emits no column of its own
      // (a component named `title` does not suppress the system text column,
      // which still needs the label). When a Single redefines `title`/`slug` as a
      // NON-text column, the string seed is invalid regardless of whether the
      // field is required: use its type default when required, otherwise drop the
      // seed so it is never inserted/seeded into (e.g.) a numeric column. An
      // author's own `title`/`slug` had its seed dropped above, and takes the
      // last branch like any other field.
      if (
        SINGLE_IDENTITY_FIELDS.has(field.name) &&
        !ownIdentity.has(field.name)
      ) {
        // A Single's table is built by the same service that builds collections. The question
        // asked here — does this kind store text — is answered the same way whatever built the
        // table, so the builtBy cannot change the outcome; it is stated rather than defaulted so
        // this call site cannot drift if that ever stops being true.
        const desc = getColumnDescriptor(
          field as unknown as FieldDefinition,
          this.adapter.dialect,
          "collection"
        );
        // Keep the seeded label/slug whenever the column stores text. The descriptor answers that
        // rather than a list of kind names kept here: a list restated locally judged a kind added
        // later as non-text, replacing a Single's seeded identity with an empty default on the
        // first read that created it.
        if (!desc || isTextStorageKind(desc.kind)) {
          return;
        }
        if ("required" in field && field.required) {
          defaults[field.name] = getDefaultValue(field);
          logicalDefaults[field.name] = toLogical(field, defaults[field.name]);
        } else {
          delete defaults[field.name];
          delete logicalDefaults[field.name];
        }
        return;
      }

      if ("required" in field && field.required) {
        defaults[field.name] = getDefaultValue(field);
        logicalDefaults[field.name] = toLogical(field, defaults[field.name]);
      }
    };

    /**
     * A contributed type's rules over every value a nested fill just resolved.
     *
     * The top-level loop asks `assertValidPluginDefault` about each value it
     * resolves, because this row is inserted directly and nothing downstream
     * would catch a value the field's own type rejects. A child of a group or
     * of a repeater row is stored by the same insert and needs the same
     * answer, and the fill resolves those without passing through that check.
     *
     * Only a value the fill ADDED is judged. One the caller's draft already
     * carried is their value, not a default, and is validated where every
     * supplied value is.
     */
    const assertNestedDefaultsValid = async (
      fields: readonly ValidatableField[] | undefined,
      filled: unknown,
      before: unknown
    ): Promise<void> => {
      if (!fields) return;
      if (Array.isArray(filled)) {
        for (const [index, row] of filled.entries()) {
          await assertNestedDefaultsValid(
            fields,
            row,
            Array.isArray(before) ? before[index] : undefined
          );
        }
        return;
      }
      if (!isPlainRecord(filled)) return;
      const prior = isPlainRecord(before) ? before : undefined;
      for (const child of fields) {
        // A layout container holds no value of its own; its children are
        // stored on this same object, so they are judged against it.
        if (!child.name) {
          await assertNestedDefaultsValid(child.fields, filled, before);
          continue;
        }
        const value = filled[child.name];
        if (value === undefined) continue;
        const supplied =
          prior !== undefined &&
          Object.prototype.hasOwnProperty.call(prior, child.name);
        if (!supplied) {
          await assertValidPluginDefault(child, value, singleMeta.slug);
        }
        await assertNestedDefaultsValid(
          child.fields,
          value,
          supplied ? prior[child.name] : undefined
        );
      }
    };

    /**
     * Fill a group's or a repeater row's children.
     *
     * Filled through the same walk a collection create uses, over the live
     * code-first field where there is one (its children still carry function
     * defaults), so a nested default reaches the first-read row the way it
     * reaches a created entry. A group whose children declare nothing stays
     * absent rather than becoming an empty object.
     */
    const fillNestedDefaults = async (
      field: (typeof singleMeta.fields)[number] & { name: string },
      source: (typeof singleMeta.fields)[number]
    ): Promise<void> => {
      if (field.type !== "group" && field.type !== "repeater") return;
      // A nested password default would be written in plaintext on this
      // direct insert, exactly as a top-level one would.
      assertNoNestedPasswordDefault(source, singleMeta.slug);
      const before = logicalDefaults[field.name];
      applyFieldDefaults(logicalDefaults, [source]);
      const after = logicalDefaults[field.name];
      if (after === before) return;
      // A group the fill INVENTED has to be complete to be stored. This insert
      // is direct and runs no validation pass, so a group created for the sake
      // of one defaulted child, while a required sibling has no default and no
      // value, would persist a document that the next create or update refuses.
      // Left absent instead, which is where it stood before anything was
      // filled, rather than stored knowing it is invalid.
      if (
        before === undefined &&
        missesARequiredChild(
          (source as { fields?: readonly ValidatableField[] }).fields,
          after
        )
      ) {
        delete logicalDefaults[field.name];
        return;
      }
      await assertNestedDefaultsValid(
        (source as { fields?: readonly ValidatableField[] }).fields,
        after,
        before
      );
      defaults[field.name] =
        shouldTreatAsJson(field) && after !== undefined
          ? JSON.stringify(after)
          : after;
    };

    for (const field of rowFields) {
      if (!hasFieldName(field)) continue;
      // Prefer the live code-first field for the declared default: the
      // serialized `field` has lost any `defaultValue` function/structured value.
      const source = codeFirstFieldByName?.get(field.name) ?? field;
      await resolveOwnDefault(field, source);
      // In declaration order, with the field it belongs to: a later top-level
      // default is a function reading the document built so far, and filling
      // every group after every top-level field would show it an empty group
      // where the declaration order says a filled one stands.
      await fillNestedDefaults(field, source);
    }

    // A date default resolves to a string (e.g. `() => new Date().toISOString()`),
    // but a timestamp column needs a `Date` — the ordinary write path coerces via
    // `coerceDateFieldsToDate`, and this direct-insert path must do the same or
    // SQLite stores the string in an integer column and reads back an invalid
    // date. Idempotent: an existing `Date` passes through untouched.
    coerceDateFieldsToDate(defaults, rowFields);

    // A field can be translatable/required yet emit NO storage column — a
    // component or other layout-only ("skip") field type. Its default has nowhere
    // to live: routing it to the main insert or the companion seed would target a
    // column that does not exist and fail the auto-create upsert. Collect those
    // field names so the split drops them from both buckets. System-seeded keys
    // (id/title/slug/timestamps/status) are not user fields, so they are never in
    // this set and always route to the main insert below.
    const noColumnFieldNames = new Set<string>();
    for (const field of rowFields) {
      if (!("name" in field) || !field.name) continue;
      // Reserved identity keys are backed by the system text column even when a
      // same-named field emits none, so their seed must never be dropped here.
      if (SINGLE_IDENTITY_FIELDS.has(field.name)) continue;
      if (
        // Only whether the field occupies a column at all, which no builtBy changes.
        getColumnDescriptor(
          field as unknown as FieldDefinition,
          this.adapter.dialect,
          "collection"
        ) == null
      ) {
        noColumnFieldNames.add(field.name);
      }
    }

    // Split the resolved defaults: translatable ones (including localized
    // title/slug) go to `localizedDefaults` for the companion; everything else
    // is inserted on the main table. A localized column on the main insert would
    // target a non-existent column and fail the auto-create.
    const localizedDefaults: Record<string, unknown> = {};
    const insertDefaults: Record<string, unknown> = {};
    // A repeater or group keeping one structure in every language with its text in an overlay:
    // its default's structure goes on the main row and its text to the default language's row, as
    // a save splits it. Inserted whole, the main row would hold text no language reads from there,
    // and the first save, putting the structure right, would move every language's version.
    // A container placing a component is read with that component's fields
    // (`containerShapesOf`), as every save and read splits it: one whose only
    // text is inside a component is split too, so its default text is the
    // default language's rather than the structure's.
    const sharedShapes = storesPerLanguage(singleMeta)
      ? await containerShapesOf(rowFields, this.adapter.getDrizzle())
      : new Map<string, SharedStructureShape>();
    for (const [key, value] of Object.entries(defaults)) {
      if (noColumnFieldNames.has(key)) continue;
      const shape = sharedShapes.get(key);
      if (shape) {
        insertDefaults[key] = splitStoredValue(value, shape).structure;
        // Whole: the seed splits it by the same shape (`splitLocalizedWrite`).
        localizedDefaults[key] = value;
      } else if (localizedNames.has(key)) {
        localizedDefaults[key] = value;
      } else {
        insertDefaults[key] = value;
      }
    }

    const snakeCaseDefaults = keysToSnakeCase(insertDefaults) as Record<
      string,
      unknown
    >;

    return {
      document: defaults as SingleDocument,
      insertValues: snakeCaseDefaults,
      localizedDefaults,
    };
  }

  /**
   * The companion schema for a localized single's default seeding, or null when
   * seeding does not apply (localization off, not localized, no translatable
   * defaults, or no companion). Shared by the pre-transaction existence probe
   * and the in-transaction write so both agree on the same table.
   */
  private companionForDefaultsSeed(
    singleMeta: DynamicSingleRecord,
    localizedDefaults: Record<string, unknown>
  ) {
    if (!this.localization || !storesPerLanguage(singleMeta)) return null;
    if (Object.keys(localizedDefaults).length === 0) return null;
    return buildCompanionSchema({
      slug: singleMeta.slug,
      tableName: singleMeta.tableName,
      fields: singleMeta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: publishesPerLanguage(singleMeta),
    });
  }

  /**
   * Whether the default-locale companion should be seeded AND its `_locales`
   * table physically exists. MUST be called BEFORE the write transaction opens:
   * it probes on the pooled connection, and on a `max: 1` pool a probe issued
   * while the transaction holds the only connection would deadlock until the
   * pool timeout and then be misread as "table missing". A missing table (for
   * example dev-before-migrate) reads as false so the seed is skipped rather
   * than throwing and rolling the main-row insert back.
   */
  async localizedDefaultsCompanionExists(
    singleMeta: DynamicSingleRecord,
    localizedDefaults: Record<string, unknown>
  ): Promise<boolean> {
    const companion = this.companionForDefaultsSeed(
      singleMeta,
      localizedDefaults
    );
    if (!companion) return false;
    // Only `ready` matters here — a seed either goes into the companion or does not — so this
    // takes the cheap form rather than paying an introspection to learn why it might not be.
    return isCompanionReady(this.adapter, companion.companionTableName);
  }

  /**
   * Seed a localized single's DEFAULT-locale companion row with its translatable
   * field defaults on auto-create, so a localized field's default (including a
   * localized `title`/`slug`) resolves to that default instead of null until it
   * is first written. Runs on the caller's transaction (`tx.execute`) so the
   * companion seed commits atomically with the main-row insert.
   *
   * `companionExists` MUST be resolved by the caller via
   * `localizedDefaultsCompanionExists` BEFORE the transaction opens (see that
   * method for why the probe cannot happen here). No-op when it is false or when
   * seeding does not apply. The default-locale companion `_status` is seeded to
   * the main row's status so the two agree from the start. The defaults are
   * recorded as where those values came from, on the same transaction.
   */
  async seedLocalizedDefaultsCompanion(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    parentId: string,
    localizedDefaults: Record<string, unknown>,
    status: string | undefined,
    companionExists: boolean
  ): Promise<void> {
    if (!companionExists || !this.localization) return;
    const companion = this.companionForDefaultsSeed(
      singleMeta,
      localizedDefaults
    );
    if (!companion) return;

    // A container placing a component is split by that component's fields, read on this
    // transaction, as a save splits it: one whose only text is inside a component keeps that text
    // as the default language's.
    const localizedFields = await withComponentShapes(
      companion.localizedFields,
      tx.getDrizzle()
    );
    const { companion: companionData } = splitLocalizedWrite(
      localizedDefaults,
      localizedFields,
      "name"
    );
    const companionStatus = companion.hasStatus
      ? (status ?? "draft")
      : undefined;
    await upsertCompanionRow(
      // The transaction's own connection, through the one adapter for it.
      companionWriteVia(tx, this.adapter.dialect),
      companion.companionTableName,
      parentId,
      this.localization.defaultLocale,
      companionData,
      companionStatus
    );
    // The defaults are the document's first values in its default language, the source every
    // translation is made from: recorded with the seed, so a translation made from one is found
    // out of date once it changes, rather than read as made from an unknown source for good.
    await recordSingleProvenance(
      {
        adapter: this.adapter,
        logger: this.logger,
        defaultLocale: this.localization.defaultLocale,
      },
      tx,
      {
        slug: singleMeta.slug,
        entryId: parentId,
        locale: this.localization.defaultLocale,
        values: companionData,
        localizedFields,
        languagesTable: companion.companionTableName,
        savedBy: SYSTEM_ACTOR,
      }
    );
  }

  /**
   * The answer for a read that found no document and must not create one, or
   * `null` when the read should go on to create the default document.
   *
   * A Single removed from code is not given a document by a read: creating
   * one is a write, which it refuses, so it answers as a Single holding no
   * document does. A caller that asked to read without writing
   * (`createIfMissing: false`) is answered here too, before the creation, so
   * none of it runs: no row, no companion seed, no version snapshot and no
   * created event.
   */
  private async answerWithoutCreating(
    slug: string,
    options: GetSingleOptions
  ): Promise<SingleResult | null> {
    if (await entityRemovedFromCode("single", slug)) {
      return singleAbsentResult(slug);
    }
    return options.createIfMissing === false && options.whenAbsent !== "default"
      ? singleWithoutDocumentResult()
      : null;
  }

  /**
   * What a read that found no stored document goes on with: the answer it
   * gives instead when it must not create one, the default document it
   * creates otherwise, or, for `whenAbsent: "default"`, that default
   * document built and not stored, read on from here as the created one is.
   */
  private async documentInPlaceOfNone(
    slug: string,
    singleMeta: DynamicSingleRecord,
    options: GetSingleOptions
  ): Promise<
    | { answer: SingleResult }
    | { doc: SingleDocument; translations: JoinedTranslations | undefined }
  > {
    const answered = await this.answerWithoutCreating(slug, options);
    if (answered !== null) return { answer: answered };
    // Built and not stored where the caller asked not to create it, and
    // where this login already refused to store it (`single-refused-creation`).
    // Keyed on the pooled adapter, not a read scope's view of it, so a read
    // inside a transaction sees what one outside remembered.
    const pooled = pooledAdapterOf(this.adapter);
    if (
      options.createIfMissing === false ||
      creationRefused(pooled, singleMeta.tableName)
    ) {
      return this.unstoredDefaultDocument(slug, singleMeta, options);
    }
    // A creation that joins a caller's transaction can be refused by that
    // transaction alone, one opened to read only, which says nothing about
    // the login. That refusal is the caller's to handle, as any failure of
    // work joining its transaction: on MySQL, with no savepoint for the
    // joined part, the transaction can no longer commit.
    const joinsCallersTransaction = pooled.inTransaction();
    this.logger.info("Auto-creating Single document", { slug });
    try {
      return {
        doc: await this.createDefaultDocumentOnce(singleMeta),
        translations: undefined,
      };
    } catch (error) {
      // A login that may only read refuses the creation: the read still
      // answers, with the defaults built and not stored, and says so once.
      if (joinsCallersTransaction || !refusedWrite(error)) throw error;
      if (rememberRefusedCreation(pooled, singleMeta.tableName)) {
        this.logger.warn(
          `Could not store the default document of the Single "${slug}": the database login may not write. Its defaults are answered and nothing is stored until someone saves it, or a login that may write reads it.`,
          { slug }
        );
      }
      return this.unstoredDefaultDocument(slug, singleMeta, options);
    }
  }

  /**
   * The default document a creating read would store, built by the same
   * function and not written: the main row as it would be inserted, and, for a
   * localized Single, the default-language translation row the creation would
   * seed, so the rest of the read resolves its languages as it resolves the
   * stored one's. Nothing is written: no row, no translation, no version and
   * no event.
   *
   * The translation row is offered only where the creation would write one:
   * the Single is localized, has translatable defaults, and its translations
   * table exists. Otherwise the read goes on with no joined translations, as a
   * read of the stored document would, and finds none.
   */
  private async unstoredDefaultDocument(
    slug: string,
    singleMeta: DynamicSingleRecord,
    options: GetSingleOptions
  ): Promise<{
    doc: SingleDocument;
    translations: JoinedTranslations | undefined;
  }> {
    const built = await this.buildDefaultDocument(singleMeta);
    const doc = { ...built.insertValues } as SingleDocument;
    const localeChain = resolveLocaleChain(
      this.localization,
      options.locale,
      options.fallbackLocale
    );
    const companion = this.companionOf(slug, singleMeta);
    const seed = this.companionForDefaultsSeed(
      singleMeta,
      built.localizedDefaults
    );
    if (
      !localeChain ||
      !companion ||
      !seed ||
      !this.localization ||
      !(await this.localizedDefaultsCompanionExists(
        singleMeta,
        built.localizedDefaults
      ))
    ) {
      return { doc, translations: undefined };
    }
    // A container placing a component is split by that component's fields, as the seed splits it.
    const { companion: values } = splitLocalizedWrite(
      built.localizedDefaults,
      await withComponentShapes(
        seed.localizedFields,
        this.adapter.getDrizzle()
      ),
      "name"
    );
    const status = (built.document as { status?: string }).status;
    return {
      doc,
      translations: {
        mainTable: null,
        companion,
        localeChain,
        companionRows: [
          {
            ...values,
            _parent: doc.id,
            _locale: this.localization.defaultLocale,
            ...(seed.hasStatus ? { _status: status ?? "draft" } : {}),
          },
        ],
      },
    };
  }

  /**
   * Create a Single's default document on its first read, or take the one
   * another process created first.
   *
   * Several processes reading a Single for the first time at once, such as
   * `next build`'s workers on a fresh database, each find no row and each go
   * on to create it. The creation reads the row again under the Single's
   * creation lock and takes the one another process created first (see
   * `readSingleForCreation`). A process that inserts without that lock, such
   * as one still running an earlier release during a deploy, can still win
   * the table's unique slug first, so a loser that hits the duplicate reads
   * the winner back rather than failing the read. Any other failure, or a
   * violation that leaves no row behind, is still the read's failure.
   */
  private async createDefaultDocumentOnce(
    singleMeta: DynamicSingleRecord
  ): Promise<SingleDocument> {
    try {
      return await this.createDefaultDocument(singleMeta, {
        captureInitialVersion: true,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.adapter.selectOne<SingleDocument>(
        singleMeta.tableName,
        {}
      );
      if (!existing) throw error;
      this.logger.debug("Default Single document was created concurrently", {
        slug: singleMeta.slug,
      });
      return existing;
    }
  }

  async createDefaultDocument(
    singleMeta: DynamicSingleRecord,
    options?: { captureInitialVersion?: boolean; draft?: DefaultDocumentDraft }
  ): Promise<SingleDocument> {
    const {
      insertValues: snakeCaseDefaults,
      document,
      localizedDefaults,
    } = options?.draft ?? (await this.buildDefaultDocument(singleMeta));
    const id = snakeCaseDefaults.id as string;
    const status = (document as { status?: string }).status;

    const versionsConfig = singleMeta.versions;
    const shouldCapture =
      options?.captureInitialVersion === true &&
      versionsConfig?.enabled === true;

    // A localized single needs its translatable defaults seeded onto the
    // default-locale companion, which must commit atomically with the main
    // insert — so this forces the transactional path even when versioning is off.
    const needsCompanionSeed =
      !!this.localization &&
      storesPerLanguage(singleMeta) &&
      Object.keys(localizedDefaults).length > 0;
    // Probe companion existence BEFORE opening the transaction (a probe issued
    // while the tx holds a max:1-pool connection would deadlock); the seed calls
    // below are gated on this rather than probing inside the transaction.
    const companionExists = needsCompanionSeed
      ? await this.localizedDefaultsCompanionExists(
          singleMeta,
          localizedDefaults
        )
      : false;
    // The seed only persists the localized defaults when the companion `_locales`
    // table physically exists; when it does not (dev-before-migrate) the seed
    // no-ops. The initial version snapshot must therefore record those defaults
    // ONLY when the seed actually ran — otherwise v1 carries translations that
    // were never persisted or visible, and restoring it resurrects phantom
    // defaults. Both the snapshot overlay and its default-locale tag are gated on
    // this, so a version tagged to the default locale always matches real content.
    const seedApplied = needsCompanionSeed && companionExists;
    const seedLocale = seedApplied
      ? (this.localization?.defaultLocale ?? null)
      : null;

    // Each creation first reads the row under the Single's creation lock, and
    // takes the row it finds rather than inserting a second: another request
    // may have created it since this one found none. Only the request whose
    // insert runs seeds, snapshots and records the creation, so the defaults
    // are written once and the creation is recorded once.
    //
    // Non-versioned: insert the main row, seed the companion when the Single
    // is localized, and record its creation, in one transaction, so a failed
    // seed or event rolls the insert back rather than leaving a main row
    // without its localized defaults or its history.
    if (!shouldCapture) {
      const outcome = await this.adapter.transaction(tx =>
        this.unlessStanding(tx, singleMeta, async () => {
          const row = await tx.insert<SingleDocument>(
            singleMeta.tableName,
            snakeCaseDefaults,
            { returning: "*" }
          );
          if (needsCompanionSeed) {
            await this.seedLocalizedDefaultsCompanion(
              tx,
              singleMeta,
              id,
              localizedDefaults,
              status,
              companionExists
            );
          }
          await this.recordCreated(tx, singleMeta.slug, row, null);
          return row;
        })
      );
      return this.createdOrFound(singleMeta.slug, outcome);
    }

    // Versioned Single: insert the default row and record its v1 snapshot in one
    // transaction, so the Single never ends up with a live row but no history.
    // Retry on a version_no allocation race, mirroring the write paths.
    const outcome = await this.adapter.transaction(
      tx =>
        this.unlessStanding(tx, singleMeta, async () => {
          const row = await tx.insert<SingleDocument>(
            singleMeta.tableName,
            snakeCaseDefaults,
            { returning: "*" }
          );
          // Match the read shape: keep user field keys (which may contain
          // underscores like `site_title`) exactly, converting only the timestamp
          // columns; strip password hashes and the system owner column so history
          // never retains them; parse JSON-backed fields (stored as strings on
          // SQLite) so a restore equals a normal read. A freshly materialized
          // default has no component subtrees yet, so components is empty.
          const parentRow = convertTimestampsToCamelCase({
            ...(row as Record<string, unknown>),
          });
          // Overlay the seeded localized defaults (keyed by field name) onto the
          // snapshot so v1 carries the default locale's content, mirroring how a
          // normal localized write overlays its companion values before capturing.
          // Without this, restoring v1 could not bring back the seeded defaults
          // (including a localized title/slug), since they live on the companion.
          // Gated on `seedApplied`: when the companion table does not yet exist the
          // seed no-ops, so overlaying here would record defaults that were never
          // persisted.
          if (seedApplied) {
            for (const [name, value] of Object.entries(localizedDefaults)) {
              parentRow[name] = value;
            }
          }
          applyReadShape(
            parentRow,
            singleMeta.fields,
            singleMeta.tableName,
            await passwordReachOf(
              singleMeta.fields,
              this.fieldGroupDataService,
              tx.getDrizzle()
            )
          );
          const { versionNo } = await captureInTx(tx, this.versionCapture, {
            lifecycle: hasLifecycle(singleMeta),
            ref: {
              scopeKind: "single",
              scopeSlug: singleMeta.slug,
              entryId: (row as { id: string }).id,
            },
            contentStatus: (parentRow as { status?: unknown }).status,
            // System-materialized default: no authoring user.
            parts: { parentRow, components: {} },
            createdBy: null,
            // Tagged with the default locale when the snapshot carries seeded
            // translatable defaults; null for a non-localized single (main row only).
            locale: seedLocale,
            // The shared row the Single begins with, and the language its
            // seeded translatable defaults went into.
            changedParts: partsCreated(seedLocale),
            maxPerDoc: versionsConfig.maxPerDoc,
          });
          // Seed the default-locale companion with the localized defaults in the
          // same transaction as the insert and version snapshot.
          await this.seedLocalizedDefaultsCompanion(
            tx,
            singleMeta,
            id,
            localizedDefaults,
            status,
            companionExists
          );
          await this.recordCreated(tx, singleMeta.slug, row, versionNo);
          return row;
        }),
      versionConflictRetries()
    );

    return this.createdOrFound(singleMeta.slug, outcome);
  }

  /**
   * The Single's document as `tx` finds it under the creation lock, or the
   * one `create` inserts on `tx` when there is none. `create` runs only for
   * the transaction that inserts, so what it writes beside the row (the
   * translated defaults, the first version, the created event) is written
   * once however many requests race to create the document.
   */
  private async unlessStanding(
    tx: TransactionContext,
    singleMeta: DynamicSingleRecord,
    create: () => Promise<SingleDocument>
  ): Promise<{ row: SingleDocument; created: boolean }> {
    const standing = await readSingleForCreation<SingleDocument>(
      tx,
      singleMeta
    );
    if (standing) return { row: standing, created: false };
    return { row: await create(), created: true };
  }

  /**
   * The document a creation ends with: the one it inserted, or the one
   * another request created first and the creation found under its lock.
   */
  private createdOrFound(
    slug: string,
    outcome: { row: SingleDocument; created: boolean }
  ): SingleDocument {
    this.logger.debug(
      outcome.created
        ? "Created default Single document"
        : "Default Single document was created concurrently",
      { slug, id: (outcome.row as { id?: unknown }).id }
    );
    return outcome.row;
  }

  /**
   * The Single's first history event, for a document the system materialized
   * from its defaults on first read: no person made it.
   */
  private async recordCreated(
    tx: TransactionContext,
    slug: string,
    row: SingleDocument,
    versionNo: number | null
  ): Promise<void> {
    await recordWriteEvent(
      tx,
      { adapter: this.adapter },
      {
        subject: { kind: "single", slug, id: (row as { id: string }).id },
        kind: "created",
        actor: SYSTEM_ACTOR,
        toState: (row as { status?: string }).status ?? null,
        versionNo,
      }
    );
  }

  /**
   * Deserialize JSON fields from database format to in-memory objects.
   * Also normalizes snake_case timestamp columns to camelCase.
   */
  deserializeJsonFields(
    doc: SingleDocument,
    fields: FieldConfig[]
  ): SingleDocument {
    return deserializeJsonFields(doc, fields, this.logger, value =>
      this.normalizeDbTimestamp(value)
    );
  }

  /**
   * A read's upload fields, populated to the depth it asked for.
   *
   * At depth 0 a read populates nothing, and a collection's uploads and every
   * relationship already answer with the ids as stored there. An upload is
   * given the same way, in stored order, whether or not the caller may read the
   * media or it still exists, so an editor saving the document back keeps it.
   */
  private async readUploadFields(
    doc: SingleDocument,
    fields: FieldConfig[],
    options: GetSingleOptions
  ): Promise<SingleDocument> {
    if (effectiveRelationshipDepth(options.depth ?? DEFAULT_READ_DEPTH) === 0) {
      return doc;
    }
    return this.expandUploadFields(doc, fields, expansionAccess(options));
  }

  /**
   * Expand upload fields with full media data.
   * Recursively handles upload fields nested inside repeater and group fields.
   *
   * The caller travels with the fetch because media is a system table with no
   * collection config: a trusted read that bounded its bypass has refused this
   * target like any other, and only the caller can say what it may still see.
   * Required rather than defaulted — a default here is indistinguishable from
   * a caller that forgot, and the two want opposite outcomes, so the omission
   * is worth a compile error. Build it with `expansionAccess`.
   */
  async expandUploadFields(
    doc: SingleDocument,
    fields: FieldConfig[],
    access: RelatedRowReadContext
  ): Promise<SingleDocument> {
    const allMediaIds = collectAllMediaIds(doc, fields);
    if (allMediaIds.length === 0) {
      return doc;
    }

    const uniqueMediaIds = [...new Set(allMediaIds)];
    const mediaRecords = await applyMediaTrustBound(
      await this.fetchMediaByIds(uniqueMediaIds),
      access
    );

    const mediaMap = new Map<string, Record<string, unknown>>();
    for (const media of mediaRecords) {
      const id = media.id;
      if (id !== undefined && id !== null) {
        // eslint-disable-next-line @typescript-eslint/no-base-to-string
        mediaMap.set(String(id), media);
      }
    }

    return expandMediaInData(doc, fields, mediaMap) as SingleDocument;
  }

  /**
   * Expand relationship fields with full related entry data via
   * CollectionRelationshipService (lazily resolved from DI).
   */
  async expandRelationshipFields(
    doc: SingleDocument,
    fields: FieldConfig[],
    depth?: number,
    // The caller a related row's own field rules are evaluated against, and
    // whether to evaluate them at all. Expansion copies whole related rows into
    // this document, and a Single's field list never describes a related
    // collection's fields. Enforcement is opt-in because a caller that has not
    // supplied a user is indistinguishable from an anonymous one here, and
    // enforcing for the former strips protected fields from everybody.
    access: RelatedRowReadContext = { trusted: TRUSTS_EVERY_COLLECTION },
    /**
     * Whether to expand relationships nested inside a group or repeater.
     *
     * Off by default, and deliberately: expansion copies whole related rows in,
     * and a caller that threads no user cannot have the target collection's
     * field rules evaluated for them — so widening what gets expanded would
     * hand those rows to a response that has no way to redact them. The read
     * path, which does thread a caller, opts in.
     */
    expandNested = false,
    /**
     * The Single's table, which names the junctions its many-to-many fields
     * keep their links in. Without it those fields are left as the document
     * holds them.
     */
    sourceTable?: string
  ): Promise<SingleDocument> {
    const relationshipService = this.resolveRelationshipService();
    if (!relationshipService) {
      // Not an error in itself: a Single with no relationship fields has
      // nothing to expand, and the caller checks separately that every stored
      // reference the rule may read actually became a row.
      return doc;
    }

    // A many-to-many field has no column on the Single's row: its links are in
    // its junction, read here as the ids it stores, so a read that populates
    // nothing gives them, as a collection's does. A document that already
    // carries a value for the field (a draft, whose snapshot holds the links
    // it was saved with) keeps its own; `null` is none, which a translated
    // field is given by its translations, whose table has no column for it. Outside the expansion's catch: a failed read throws
    // rather than giving an empty list, which an editor saving the document
    // back would store, removing every link.
    if (sourceTable !== undefined) {
      const unread = (fields as unknown as FieldDefinition[]).filter(
        field => usesJunctionTable(field) && doc[field.name] == null
      );
      if (unread.length > 0) {
        const [withLinks] =
          await relationshipService.withStoredManyToManyIdsFrom(
            [doc],
            sourceTable,
            unread
          );
        doc = withLinks as SingleDocument;
      }
    }

    // FieldConfig uses "relationship"; FieldDefinition (UI-created) uses "relation".
    // Nested relationships count only for callers that asked for them:
    // expansion reaches into groups and repeaters, so a Single whose only
    // relationships live inside one would otherwise be returned with its
    // references unexpanded.
    if (!containsRelationField(fields, expandNested)) {
      return doc;
    }

    try {
      // FieldConfig and FieldDefinition are structurally compatible for the
      // properties that CollectionRelationshipService checks.
      const expandedDoc = await relationshipService.expandRelationships(
        doc,
        "", // Singles don't belong to a collection
        fields as unknown as FieldDefinition[],
        {
          depth: depth ?? DEFAULT_READ_DEPTH,
          // The junctions of the Single's own many-to-many fields are named
          // from its table, not from a collection's.
          ...(sourceTable === undefined
            ? {}
            : { manyToManySourceTable: sourceTable }),
          // Set by the read path, which forwards a real caller. The mutation
          // path does not, so its response keeps the fields it already returned
          // rather than having them stripped as if nobody were asking.
          enforceFieldAccess: access.enforceFieldAccess,
          enforceCollectionAccess: access.enforceCollectionAccess,
          user: access.user,
          // Beside `user`, never folded into it. Dropped here, every top-level
          // relationship — live and working-draft alike — is judged as the
          // anonymous bearer while the document above it is judged as the
          // sharer, which is the disclosure the identity exists to close.
          fieldAccessUser: access.fieldAccessUser,
          overrideAccess: access.overrideAccess,
          // Narrows that bypass per RELATED collection. Absent means unchanged;
          // dropping it here would silently restore the full bypass.
          trusted: access.trusted,
          authenticatedScope: access.authenticatedScope,
          withheldByAccess: access.withheldByAccess,
          locale: access.locale,
          localeChain: access.localeChain,
          status: access.status,
        }
      );
      return expandedDoc as SingleDocument;
    } catch (error) {
      // A rule that could not run never answered: the request ends with
      // that, not with the relationships returned as stored references.
      rethrowIfRuleCouldNotRun(error);
      this.logger.error("Failed to expand relationship fields for Single", {
        error,
      });
      // A response is better served incomplete than not at all: one relationship
      // that could not be expanded is returned as its stored reference.
      return doc;
    }
  }

  /**
   * Replace the links of each of the Single's many-to-many fields that `links`
   * names with the ones it gives, in the junctions named from `sourceTable`,
   * on `executor` (the save's transaction), so a failure rolls the save back.
   * A field `links` leaves out keeps its links.
   *
   * Refused where links were sent and there is no relationship service to
   * write them: the save would otherwise succeed with the links dropped.
   */
  async replaceManyToManyLinks(args: {
    executor: RelationshipDbExecutor;
    sourceTable: string;
    entryId: string;
    fields: readonly FieldConfig[];
    links: Readonly<Record<string, readonly string[]>>;
  }): Promise<void> {
    const named = (args.fields as unknown as FieldDefinition[]).filter(
      field =>
        usesJunctionTable(field) &&
        Object.prototype.hasOwnProperty.call(args.links, field.name)
    );
    if (named.length === 0) return;
    const relationshipService = this.resolveRelationshipService();
    if (!relationshipService) {
      throw NextlyError.internal({
        logContext: {
          table: args.sourceTable,
          reason: "many-to-many-links-unwritable",
        },
      });
    }
    for (const field of named) {
      await relationshipService.deleteManyToManyLinks(
        args.sourceTable,
        args.entryId,
        field,
        args.executor
      );
      const ids = args.links[field.name] ?? [];
      if (ids.length > 0) {
        await relationshipService.insertManyToManyLinks(
          args.sourceTable,
          args.entryId,
          field,
          [...ids],
          args.executor
        );
      }
    }
  }

  /**
   * The links each of the Single's many-to-many fields holds, by field name,
   * read on `executor` (the save's transaction, so a write it made is seen):
   * the ids its junction stores, named from `sourceTable`. Nothing for a
   * Single with no such field. What a save's event, version and field hooks
   * are handed for those fields, which have no column on the Single's row.
   */
  async readManyToManyLinks(args: {
    executor: RelationshipDbExecutor;
    sourceTable: string;
    entryId: string;
    fields: readonly FieldConfig[];
  }): Promise<Record<string, string[]>> {
    const junctionFields = (args.fields as unknown as FieldDefinition[]).filter(
      field => usesJunctionTable(field)
    );
    if (junctionFields.length === 0) return {};
    const relationshipService = this.resolveRelationshipService();
    if (!relationshipService) {
      throw NextlyError.internal({
        logContext: {
          table: args.sourceTable,
          reason: "many-to-many-links-unreadable",
        },
      });
    }
    const links: Record<string, string[]> = {};
    for (const field of junctionFields) {
      const stored = await relationshipService.fetchManyToManyTargetIdsFrom(
        args.sourceTable,
        [args.entryId],
        field,
        args.executor
      );
      links[field.name] = (stored.get(args.entryId) ?? []).map(String);
    }
    return links;
  }

  // ============================================================
  // Private Helpers
  // ============================================================

  /**
   * Resolve the CollectionRelationshipService lazily from the DI container.
   * Returns null if not available (safe for early service usage).
   */
  private resolveRelationshipService(): CollectionRelationshipService | null {
    if (!container.has("collectionsHandler")) {
      return null;
    }
    try {
      const handler = container.get<CollectionsHandler>("collectionsHandler");
      return handler.getRelationshipService();
    } catch {
      return null;
    }
  }

  /**
   * Fetch media records by IDs.
   *
   * Uses Drizzle's typed query builder against the dialect's registered media
   * table rather than a raw `db.execute(sql...)`: better-sqlite3 doesn't
   * expose `.execute()` on its Drizzle handle, so the raw form threw
   * `db.execute is not a function` on SQLite and every upload field silently
   * expanded to null. Mirrors CollectionRelationshipService.fetchMediaByIds so
   * singles and collections resolve media identically (including absolutizing
   * relative local-storage URLs).
   */
  private async fetchMediaByIds(
    ids: string[]
  ): Promise<Record<string, unknown>[]> {
    if (ids.length === 0) return [];

    try {
      const tables = getDialectTables(
        this.adapter.dialect
      ) as unknown as Record<string, { id: AnyColumn } | undefined>;
      const mediaTable = tables.media;
      if (!mediaTable) {
        throw NextlyError.internal({
          logContext: {
            op: "fetchMediaByIds",
            detail: "media table schema not registered for dialect",
            dialect: this.adapter.dialect,
          },
        });
      }

      // Structural cast: this.db is the cross-dialect Drizzle union, whose
      // select() overloads don't unify over a dynamically-resolved table.
      // Every dialect's handle supports this exact builder chain.
      const db = this.db as unknown as {
        select: () => {
          from: (table: unknown) => {
            where: (condition: unknown) => Promise<Record<string, unknown>[]>;
          };
        };
      };
      const rows = await db
        .select()
        .from(mediaTable)
        .where(inArray(mediaTable.id, ids));

      return rows.map(row => {
        const camel = keysToCamelCase(row) as Record<string, unknown>;
        // URLs as the storage wrote them, as the relationship path returns
        // them (normalizeMediaUrls), and without the file's fingerprint.
        return normalizeMediaUrls(withoutFingerprint(camel));
      });
    } catch (error) {
      // Raised, not swallowed. Returning [] here degrades a failed fetch into
      // an upload field that reads back as null, which is indistinguishable
      // from "this document references no media" — the symptom that hid a
      // broken media fetch on SQLite until a user reported vanishing images.
      // Expansion failing is not a normal outcome, so the read fails loudly.
      throw NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: {
          op: "fetchMediaByIds",
          dialect: this.adapter.dialect,
          mediaIds: ids.length,
        },
      });
    }
  }
}

/**
 * The default a field states: `defaultValue`, as code and the Schema Builder spell it, or else
 * `default`, as a field saved through the REST API may. A Single's table carries neither as a
 * column default, so its first document is given the value here or not at all.
 *
 * The field payload checks `defaultValue` but keeps `default` as it was sent, so `default` is taken
 * only where it fits the field as it is (`statedDefaultFits`, the answer the table's own fill
 * gives): `null`, text for a number, or a value of a type whose default needs checking states
 * nothing here. Taken as it was sent, it could put NULL in a required field's NOT NULL column, or
 * text in a number column, and the first read could never write the document.
 */
function declaredDefaultOf(field: object): unknown {
  const stated = field as {
    type?: unknown;
    hasMany?: unknown;
    defaultValue?: unknown;
    default?: unknown;
  };
  if (stated.defaultValue !== undefined) return stated.defaultValue;
  return typeof stated.type === "string" &&
    statedDefaultFits(
      { type: stated.type, hasMany: stated.hasMany },
      stated.default
    )
    ? stated.default
    : undefined;
}
