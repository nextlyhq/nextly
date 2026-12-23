/**
 * CollectionQueryService — Read/query operations for collection entries.
 *
 * Extracted from CollectionEntryService (6,490-line god file).
 *
 * Responsibilities:
 * - List entries with pagination, search, where clauses, geo filtering
 * - Count entries matching criteria
 * - Get single entry by ID
 * - Build search and filter conditions for Drizzle ORM queries
 * - Apply field selection to filter response data
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { caseInsensitiveContains } from "@nextlyhq/adapter-drizzle/text-match";
import {
  eq,
  and,
  or,
  sql,
  asc,
  desc,
  gte,
  inArray,
  lt,
  type Column,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";

import { transformRichTextFields } from "@nextly/lib/field-transform";
import type {
  RichTextOutputFormat,
  RichTextStyles,
} from "@nextly/lib/rich-text-html";
import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { readsAsVisitor } from "../../../auth/access/resolve-actor";
import type { RuleFilter } from "../../../auth/access/rule-answer";
import {
  currentRuleLanguage,
  withRuleLanguage,
  writeLanguagesFor,
} from "../../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { isFieldGroupField } from "../../../collections/fields/guards";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  asNotMigrated,
  collectionNotMigrated,
} from "../../../database/with-db-errors";
import { errorEnvelopeFields } from "../../../errors/from-service-envelope";
import { NextlyError } from "../../../errors/nextly-error";
import type { ValidationPublicData } from "../../../errors/public-data";
import { getFilterRegistry, FilterSeams } from "../../../filters";
import {
  resolveRequestFacts,
  type ResolvedRequestFacts,
} from "../../../hooks/request-facts";
import { toCamelCase, toSnakeCase } from "../../../lib/case-conversion";
import { statusCondition } from "../../../lib/status-condition";
import {
  expansionStatusScope,
  resolveStatusFilter,
  type StatusFilter,
  type StatusOption,
} from "../../../lib/status-filter";
import type {
  CollectionFileManager,
  CompanionSchema,
} from "../../../services/collection-file-manager";
import type { CollectionRelationshipService } from "../../../services/collections/collection-relationship-service";
import {
  buildDrizzleCondition,
  buildLocalizedFieldCondition,
  buildLocalizedWhereExists,
  type LocalizedQueryContext,
} from "../../../services/collections/drizzle-condition";
import {
  applyGeoFilters,
  sortByDistance,
} from "../../../services/collections/geo-utils";
import {
  extractGeoFilters,
  componentFilterTargets,
} from "../../../services/collections/query-operators";
import type {
  WhereFilter,
  buildWhereClause,
} from "../../../services/collections/query-operators";
import {
  readExpansionCaches,
  type ReadExpansionCaches,
  type RelatedRowReadContext,
} from "../../../services/collections/related-row-read-context";
import {
  type TrustBound,
  assumedBound,
  narrows,
  readHooksWaived,
  type HookExemptRead,
} from "../../../services/collections/trust-grant";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import type { Logger } from "../../../services/shared";
import { addressableFields } from "../../../shared/addressable-fields";
import { BaseService } from "../../../shared/base-service";
import {
  convertTimestampsToCamelCase,
  rehydrateSystemTimestamps,
  SYSTEM_TIMESTAMP_KEYS,
} from "../../../shared/lib/case-conversion";
import {
  applyFieldReadAccess,
  callerAccessGrants,
  type ReadAccessRedactions,
  runFieldHooks,
  type VisitorGrantsLoader,
} from "../../../shared/lib/field-level-registry";
import { applyFieldSelection } from "../../../shared/lib/field-selection";
import {
  assertFieldGroupPathsFilterable,
  assertFilterableFields,
  assertGroupableField,
  assertNoHiddenColumnFilter,
  assertNoHiddenFieldQueried,
  assertSortableField,
  filterKeys,
  filterSearchableFields,
  type HiddenFieldPaths,
  refuseHiddenColumnFilter,
} from "../../../shared/lib/filterable-fields";
import {
  type FieldGroupReach,
  hiddenColumnMatcher,
  isPasswordFieldName,
  queriesPassword,
  reachesPasswordField,
  stripPasswordFieldValues,
  stripServerOnlyColumns,
} from "../../../shared/lib/password-fields";
import { lockedForRead } from "../../../shared/lib/read-transaction-scope";
import {
  buildPaginatedResponse,
  clampLimit,
  calculateOffset,
  PAGINATION_DEFAULTS,
  rowsReadOf,
} from "../../../types/pagination";
import type { PaginatedResponse, RowsRead } from "../../../types/pagination";
import type { DynamicCollectionService } from "../../dynamic-collections";
import {
  liveFieldGroupReadPass,
  withFieldGroupEvidence,
} from "../../field-groups/live-read-access";
import { passwordReachOf } from "../../field-groups/password-reach";
import { fieldGroupFieldsToPopulate } from "../../field-groups/services/field-group-query-service";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { COMPANION_UPDATED_AT_COLUMN } from "../../i18n/companion-columns";
import {
  buildFieldMissingCondition,
  buildLocalizedOrderExpr,
  buildTranslationStatusCondition,
  fillCompanionFields,
  placedComponentTranslations,
  populateCompanionFields,
  populateCompanionFieldsAllLocales,
  populateComponentOnlyTranslationStatus,
  populateTranslationStatus,
  readComponentLanguages,
  selectEntryWithCompanion,
  structuresIn,
  type ComponentLanguage,
  TRANSLATION_FILTER_STATES,
  TRANSLATION_OVERVIEW_KEY,
  type TranslationFilterState,
  type TranslationStatusFilter,
} from "../../i18n/companion-join";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import { EVERY_TRANSLATION } from "../../i18n/locale-selector";
import {
  type LocalizationSource,
  localizationNow,
} from "../../i18n/localization-source";
import { storesPerLanguage } from "../../i18n/per-language-storage";
import {
  draftOutOfDateSql,
  provenanceFieldsOf,
} from "../../i18n/provenance/field-status";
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
import { resolveLocaleChain } from "../../i18n/resolve-locale";
import {
  isCompanionReady,
  resolveCompanionColumn,
  resolveCompanionSchemaReadiness,
} from "../../i18n/runtime/companion-readiness";
import { withComponentShapes } from "../../i18n/runtime/component-shapes";
import type { TranslationQueueWorkFilter } from "../../i18n/translation-queue-states";
import { callerMayReadReleases } from "../../releases/caller-may-read-releases";
import { inReleaseCondition } from "../../releases/in-release-condition";
import {
  NO_DECISIONS,
  type ReleaseDecisions,
} from "../../releases/release-scope";
import {
  NO_RELEASE_VISIBILITY,
  type ReleaseVisibility,
} from "../../releases/release-visibility";
import {
  DEFAULT_DECIMAL_SCALE,
  getColumnDescriptor,
  getSystemColumnDescriptors,
  type ColumnDescriptor,
  type SupportedDialect,
} from "../../schema/services/field-column-descriptor";
import { resolveComponentTableName } from "../../schema/utils/resolve-table-name";
import {
  attachDocumentVersions,
  chainCoversVersion,
  DOCUMENT_REVISION_COLUMN,
  languageCountersBeforeContent,
  type SelectsRows,
  languageRevisionsOf,
  storedRevisionsOf,
} from "../../versions/document-revision";
import {
  draftDocumentFacts,
  resolveDraftOverlay,
  type DraftDocumentConfig,
} from "../../versions/draft-overlay";
import {
  combinedDraft,
  draftsKeptByPart,
  findPartDrafts,
  holdsPendingChange,
  partKeysOf,
  SHARED_DRAFT_SLOT,
} from "../../versions/part-drafts";
import { pendingChangeCondition } from "../../versions/pending-change-condition";
import {
  buildRestorePayload,
  type ComponentSchemas,
} from "../../versions/restore-snapshot";
import { resolveComponentSchemas } from "../../versions/restore-version";
import { rehydrateSnapshotDates } from "../../versions/tag-component-types";
import { VersionsRepository } from "../../versions/versions-repository";
import { workingDraftLocale } from "../../versions/working-draft-locale";
import { assignedToCondition } from "../../workflows/assigned-to-condition";
import { changedSinceApprovedCondition } from "../../workflows/changed-since-approved-condition";
import type { ReviewAssignee } from "../../workflows/review-state-repository";
import { strandedStageCondition } from "../../workflows/stranded-stage-condition";
import {
  componentTableNamesFor,
  localizedFilterContext,
  prepareFilterCondition,
  prepareRuleFilter,
  ruleFilterCondition,
  type FilterConditionSources,
} from "../query/filter-condition";
import {
  assertReadOffset,
  isPlainObject,
  parseSortKeys,
  refuseFilterProblems,
  unknownFieldProblem,
} from "../query/filter-shape";
import {
  declaredAsStored,
  groupKeyDeclarationProblem,
} from "../query/group-key-declaration";
import { orderBySortKeys } from "../query/sort-order";
import {
  timeseriesBoundOperand,
  timeseriesBucketExpression,
  timeseriesWindowIsStorable,
} from "../query/timeseries-bucket";
import {
  bucketStartToDbText,
  intervalWindow,
  isTimeseriesInterval,
  type TimeseriesInterval,
  windowRowsEnd,
} from "../query/timeseries-interval";
import {
  ASSIGNED_TO_ME_KEY,
  CHANGED_SINCE_APPROVED_KEY,
  extractWorkflowFilter,
  IN_RELEASE_KEY,
  PENDING_CHANGE_KEY,
  STAGE_KEY,
  STRANDED_STAGE_KEY,
  WAITING_FOR_ME_KEY,
  type WorkflowFilter,
} from "../query/workflow-filter";

import type { CollectionAccessService } from "./collection-access-service";
import type { CollectionHookService } from "./collection-hook-service";
import { effectiveRelationshipDepth } from "./collection-relationship-service";
import type { CollectionServiceResult, UserContext } from "./collection-types";
import {
  collectionTableName,
  getSearchableFields,
  getMinSearchLength,
  decodeJsonFieldValues,
} from "./collection-utils";
import { entryDetails } from "./entry-details";

/**
 * A collection's declared top-level fields.
 *
 * The stored record carries them under `schemaDefinition.fields` for a
 * Builder collection and `fields` for a code-first one. Read through one
 * function because the draft-overlay decision and the read assembly both need
 * them, and a second copy of this fallback would be a second place for the two
 * to disagree about what the collection declares.
 */
/**
 * A collection's fields as they are ADDRESSED on this table, with unnamed
 * presentational containers flattened into the level they sit in.
 *
 * Deliberately not `collectionFieldsFor`, which answers a different question:
 * the top-level declarations, which is what the draft overlay and the filter
 * assembly need. A field nested in an unnamed group gets a column at THIS
 * level, so the runtime schema has it and the widget source advertises it,
 * while the top-level array never mentions it. Judging a group key from the
 * top-level array therefore found no declaration for a column that exists --
 * leaving a date field refused as storing no date, and a decimal grouped
 * without the scale its author declared.
 *
 * Uses the shared walk rather than a second traversal, at its default setting,
 * which treats every unnamed container as transparent. That is what core's own
 * callers use and is a superset of the narrower view the source builder takes,
 * so a column that exists always has a declaration here.
 *
 * NOT COVERED BY A TEST IN THIS SUITE, stated rather than left to look
 * covered. An unnamed container is a REGISTRY shape: the code-first config
 * refuses a field without a name (FIELD_NAME_REQUIRED), so `defineCollection`
 * cannot build the case and the harness these tests use builds collections
 * that way. Reverting this call to `collectionFieldsFor` fails nothing here.
 * What IS pinned is the other half of the mismatch --
 * `collection-sources.test.ts` proves the source publishes such a field as a
 * top-level date, so a guard reading the top-level array refuses something the
 * source advertised.
 */
function addressedFieldsFor(collection: unknown): FieldDefinition[] {
  return addressableFields(
    collectionFieldsFor(collection)
  ) as unknown as FieldDefinition[];
}

function collectionFieldsFor(collection: unknown): FieldDefinition[] {
  const record = collection as Record<string, unknown>;
  const schemaDefinition = record.schemaDefinition as
    | Record<string, unknown>
    | undefined;
  return (schemaDefinition?.fields || record.fields || []) as FieldDefinition[];
}

/**
 * Whether a component path names a hidden contributed column of `tableName`:
 * the whole path, which is the column the component predicate emits, or its
 * first segment, the column a deeper path is read out of.
 */
function namesHiddenColumn(tableName: string, path: string): boolean {
  const isHidden = hiddenColumnMatcher(tableName);
  return isHidden(path) || isHidden(path.split(".")[0]);
}

/**
 * The companion table a translation condition reads: its name, the main table's id
 * column it joins on, every localized column, and the ones among them that are not text.
 */
function translationConditionColumns(
  companion: CompanionSchema,
  mainIdColumn: unknown
) {
  return {
    companionTableName: companion.companionTableName,
    mainIdColumn,
    localizedColumns: companion.localizedFields.map(f => f.column),
    // A number, date or JSON column is non-blank when not null: compared
    // with an empty string, PostgreSQL refuses the filter.
    nonTextColumns: companion.localizedFields
      .filter(f => f.nonText)
      .map(f => f.column),
  };
}

/**
 * Whether this read is trusted for FIELD contents, which is not the same as
 * being trusted for rows.
 *
 * `overrideAccess` grants both, and a caller may deliberately hand the field
 * half back with `enforceFieldAccess` — a preview link reads a never-published
 * row as trusted while still hiding fields its recipient may not see. The
 * filter, sort and search guards all protect field CONTENTS, so every one of
 * them must follow the field decision rather than the row one. Asked in a
 * single place because three callers agreeing today is not three callers that
 * stay agreed.
 */
export function fieldTrustOf(params: {
  overrideAccess?: boolean;
  enforceFieldAccess?: boolean;
}): boolean {
  return params.overrideAccess === true && params.enforceFieldAccess !== true;
}

/**
 * How many buckets one grouped read may return.
 *
 * A group key with unbounded cardinality -- an id, a title, a timestamp --
 * produces one bucket per row, so an uncapped GROUP BY is a full table read
 * wearing an aggregate's name. The cap bounds the ANSWER, never the scan: the
 * database groups every matching row and this decides how many of the finished
 * buckets travel back.
 */
export const MAX_GROUP_BUCKETS = 50;

/**
 * How many intervals one timeseries may cover, and how many it covers by default.
 *
 * A timeseries is bounded by its WINDOW rather than by a cap on the answer, so
 * this bounds the read itself: the window's start becomes a lower bound on the
 * date column, which an index can serve. 366 covers a year of days without
 * letting an hourly request walk an unbounded history.
 */
export const MAX_TIMESERIES_INTERVALS = 366;
export const DEFAULT_TIMESERIES_INTERVALS = 30;

/**
 * Refuse a window anchor that is not a real instant.
 *
 * `new Date("nonsense")` is a `Date` the type accepts and whose `getTime()` is
 * `NaN`, so it survives to build bucket starts that render as `Invalid Date`.
 * What happens next differs per dialect -- MySQL refuses it while building the
 * bound, PostgreSQL and SQLite carry it into the statement or into
 * `toISOString`, which throws -- so the same bad input answers a named 400 on
 * one database and a generic 500 on the others.
 *
 * Checked inside the plan, so it lands after authorization and BEFORE the read
 * hooks: `beforeOperation` and `beforeRead` are ordinary user code that writes
 * audit rows and spends rate-limit budget, and a request that was never going
 * to be answered must not charge the caller for it.
 */
function assertUsableWindowAnchor(now: Date | undefined): void {
  if (now === undefined) return;
  if (now instanceof Date && Number.isFinite(now.getTime())) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "now",
        code: "TIMESERIES_WINDOW_INVALID",
        message: "The instant a timeseries window ends at must be a real date.",
      },
    ],
  });
}

/**
 * How many rows the database grouped into each bucket, keyed by its label.
 *
 * A row whose bucket is not text is dropped rather than coerced: every dialect
 * renders the bucket as a fixed-width string, so anything else means the
 * expression did not run as written and a coerced key would silently match no
 * generated interval.
 */
function countedByBucket(
  rows: Array<{ bucket: unknown; total: number | string | null }>
): Map<string, number> {
  const counted = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.bucket === "string") {
      counted.set(row.bucket, Number(row.total ?? 0));
    }
  }
  return counted;
}

/**
 * `counted` with the rows grouped into the interval starting at `foldedStart`
 * added to the last interval's (`windowRowsEnd`): rows a database stored
 * rounded across the window's end, which the window's last interval counts.
 * The same counts when nothing is folded.
 */
function foldedIntoLast(
  counted: Map<string, number>,
  lastStart: Date,
  foldedStart: Date | undefined
): Map<string, number> {
  if (foldedStart === undefined) return counted;
  const folded = counted.get(bucketStartToDbText(foldedStart)) ?? 0;
  if (folded === 0) return counted;
  const last = bucketStartToDbText(lastStart);
  const merged = new Map(counted);
  merged.set(last, (counted.get(last) ?? 0) + folded);
  return merged;
}

/**
 * Refuses a rows end that is not a real instant, as an anchor that is not one
 * is refused (`assertUsableWindowAnchor`).
 */
function assertUsableRowsEnd(rowsEnd: Date | undefined): void {
  if (rowsEnd === undefined) return;
  if (rowsEnd instanceof Date && Number.isFinite(rowsEnd.getTime())) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "rowsEnd",
        code: "TIMESERIES_WINDOW_INVALID",
        message: "The instant a timeseries' rows end at must be a real date.",
      },
    ],
  });
}

/**
 * The ends of the window the dialect can actually compare against, or
 * `undefined` when the window cannot contain a storable instant at all.
 *
 * Both ends compare the COLUMN rather than the bucketing expression, so an
 * index over the date can serve them; no index covers a computed value. A bound
 * the dialect cannot represent is OMITTED: on MySQL an out-of-range operand
 * renders as NULL, and `column >= NULL` matches nothing, so the predicate meant
 * to bound the scan would empty the answer. Omitting it is sound because the
 * column cannot store an instant outside that range.
 *
 * Whether the read happens at all is decided from the RAW endpoints rather than
 * from how many of them rendered. Dropping both ends means the window either
 * misses the storable range or surrounds it, and the two want opposite answers:
 * the first has nothing to read, while the second must scan unbounded because
 * every stored row falls inside it.
 *
 * Answers the OPERANDS rather than the comparisons, so the comparison is built
 * where the column still carries the type the schema gave it.
 */
function windowScope(
  window: Date[],
  end: Date,
  dialect: SupportedDialect
): { from?: Date | SQL; to?: Date | SQL } | undefined {
  const start = window[0];
  if (!timeseriesWindowIsStorable(start, end, dialect)) return undefined;
  const from = timeseriesBoundOperand(start, dialect);
  const to = timeseriesBoundOperand(end, dialect, "end");
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

/**
 * The read this timeline resolves its rows through.
 *
 * The date key travels as `groupBy`, so every refusal a grouped read already
 * makes applies unchanged: a field carrying a read rule, any spelling of it,
 * the owner column, a key naming no column. The two `require` flags move the
 * timeline's own preconditions inside the plan, where they land after
 * collection authorization and before the read hooks.
 *
 * `releaseNow` takes the REQUEST's clock, never the window anchor. Whether a
 * scheduled release has happened is a fact about the world at the moment of the
 * read, where the anchor is a reporting parameter the caller chooses -- so
 * anchoring a window on a future instant would make a draft scheduled for that
 * date count as published, and a timeline could then report rows an ordinary
 * read still hides. They are the same instant whenever the caller states no
 * anchor of its own, which is what keeps a release becoming due mid-read from
 * leaving the labels describing a later window than the row filter admitted.
 */
function timelineReadPlanRequest(
  params: FilteredReadParams & { dateField: string; interval: unknown },
  anchor: Date,
  requestNow: Date
): FilteredReadParams {
  return {
    ...params,
    groupBy: params.dateField,
    requireTimestampGroupKey: true,
    requireBucketableInterval: true,
    now: anchor,
    releaseNow: params.releaseNow ?? requestNow,
  };
}

/**
 * The refusals a timeline makes before the read hooks run.
 *
 * Grouped into one step because they share a reason as well as a position:
 * each rejects a request that was never going to be answered, and
 * `beforeOperation` and `beforeRead` are ordinary user code that writes audit
 * rows and spends rate-limit budget. They sit after collection authorization,
 * so an untrusted caller naming a bad interval gets the access refusal rather
 * than a detailed validation response that confirms the collection exists.
 */
function assertTimelinePreconditions(params: FilteredReadParams): void {
  assertUsableWindowAnchor(params.now);
  if (params.requireBucketableInterval === true) {
    assertBucketableInterval(params.interval);
  }
}

/** The interval, refused unless an expression exists for it. */
function assertBucketableInterval(value: unknown): TimeseriesInterval {
  if (isTimeseriesInterval(value)) return value;
  throw NextlyError.validation({
    errors: [
      {
        path: "interval",
        code: "TIMESERIES_INTERVAL_UNSUPPORTED",
        message: `"${String(value)}" is not an interval a timeseries can bucket by.`,
      },
    ],
  });
}

/**
 * How many intervals the window covers, within the documented bound.
 *
 * `Number.isFinite` first, for the reason the bucket cap checks it: `Math.trunc`,
 * `Math.max` and `Math.min` all PRESERVE `NaN`, so a computed count arriving as
 * one would reach the window builder and throw rather than fall back to the
 * documented default.
 */
function boundedIntervalCount(requested: unknown): number {
  if (!Number.isFinite(requested)) return DEFAULT_TIMESERIES_INTERVALS;
  return Math.min(
    Math.max(1, Math.trunc(requested as number)),
    MAX_TIMESERIES_INTERVALS
  );
}

/**
 * Refuse a timeline over a column that does not store a date.
 *
 * Judged by the column's declared SHAPE rather than by the field's type name,
 * so a plugin field storing a timestamp is bucketable on the same terms as a
 * built-in one.
 */
function assertDateColumn(
  descriptor: ColumnDescriptor | undefined,
  dateField: string
): void {
  if (descriptor?.kind === "timestamp") return;
  throw NextlyError.validation({
    errors: [
      {
        path: `dateField.${dateField}`,
        code: "FIELD_NOT_A_DATE",
        message: `"${dateField}" does not store a date, so its rows cannot be placed on a timeline.`,
      },
    ],
  });
}

/** How many rows fall in each interval of a window, oldest interval first. */
interface TimeseriesPoints {
  points: { start: string; count: number }[];
  interval: TimeseriesInterval;
}

/** Distinct values of one field with how many rows carry each. */
interface GroupedRows {
  buckets: { value: string | null; count: number }[];
  /**
   * Whether buckets were left out because the cap was reached.
   *
   * Reported for the reason `atLeast` is reported on a bounded count: a chart
   * that silently omits categories reads as the whole picture, and a reader
   * acts on the category it shows as largest.
   */
  truncated: boolean;
}

/**
 * A read's access, settled once: allowed, with the filter a read rule
 * answered where it answered one.
 */
type SettledRead = { readonly denied: null; readonly filter?: RuleFilter };

/**
 * The key a list's settled access is handed to its own count under. Private to
 * this module, so no other caller can make a count skip judging access: an
 * object without it carries nothing a count reads.
 */
const SETTLED_ACCESS = Symbol("settled read access");

/**
 * How many waiting parts `_waitingForMe` reads at most for one list. More
 * than this and the list keeps the documents of those it read, its total
 * marked a floor (`totalCapped`), as the waiting list's own is.
 */
const WAITING_FILTER_CAP = 1000;

/**
 * Ids bound per `IN` list: SQLite allows 999 bound values in a statement, the
 * lowest of the supported dialects, so a longer list is split.
 */
const IDS_PER_IN = 500;

/**
 * The scope of an API key's request, or undefined for anyone else's: a person's session carries a
 * scope too (`actorType: "user"`), and stands for the person, never for a key.
 */
function keyScopeOf(
  scope: AuthenticatedScope | undefined
): AuthenticatedScope | undefined {
  return scope?.actorType === "apiKey" ? scope : undefined;
}

/** The condition keeping the rows whose id is one of `ids`; none for no ids. */
function idsCondition(idColumn: SQLWrapper, ids: readonly string[]): SQL {
  if (ids.length === 0) return sql`1 = 0`;
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += IDS_PER_IN) {
    chunks.push(ids.slice(at, at + IDS_PER_IN));
  }
  return or(...chunks.map(chunk => inArray(idColumn, chunk))) ?? sql`1 = 0`;
}

/** A list's settled access, as only this module can hand it to a count. */
interface SettledAccessToken {
  readonly [SETTLED_ACCESS]: SettledRead;
}

const settledAccess = (read: SettledRead): SettledAccessToken =>
  Object.freeze({ [SETTLED_ACCESS]: read });

/** The settled access a token carries, or none for anything else. */
function settledReadIn(token: unknown): SettledRead | undefined {
  if (token === null || typeof token !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(token, SETTLED_ACCESS)) {
    return undefined;
  }
  return (token as SettledAccessToken)[SETTLED_ACCESS];
}

/**
 * Everything a filtered read needs to settle the row set a caller is allowed
 * to see.
 *
 * Named rather than written inline at each call, because more than one
 * operation asks this same question and differs only in what it computes over
 * the rows the answer settles on. Two copies of the list would be two places
 * for a filter to be added to one read and forgotten on the other, and the
 * reads would then describe different row sets while looking alike.
 */
interface FilteredReadParams {
  collectionName: string;
  user?: UserContext;
  /**
   * The identity field rules are judged for, when it is not `user`: the
   * redaction basis of a trusted read that still enforces field access. The
   * total beside a page narrows its search by the same fields the page did.
   */
  fieldAccessUser?: UserContext;
  /**
   * The instant the enclosing read resolved releases against.
   *
   * Set only by `listEntries`, which calls this as its own continuation. A
   * standalone count takes its own clock; a nested one MUST take its
   * parent's, or a release becoming due between the two makes the page report
   * pre-release rows beside a post-release `totalDocs`.
   */
  releaseNow?: Date;
  /** Search query to filter entries by searchable fields */
  search?: string;
  /** Where clause for advanced filtering */
  where?: WhereFilter;
  /** When true, bypass all access control checks */
  overrideAccess?: boolean;
  /**
   * Enforce FIELD-level read rules even on a read that is otherwise trusted.
   *
   * Carried on the aggregate surface for the same reason the row scope is: the
   * search narrowing drops searchable fields the caller may not read, and an
   * aggregate resolved without this trusts every one of them. The page would
   * then match on a narrowed set of fields while the total beside it matched on
   * all of them — and `search=<guess>` against a withheld field becomes a
   * probe whose answer is the count.
   */
  enforceFieldAccess?: boolean;
  /**
   * The instant a timeseries window ends at, when the caller named one.
   *
   * Carried on the shared params so the plan can refuse an unusable one before
   * the read hooks run, rather than after.
   */
  now?: Date;
  /**
   * The interval a timeseries buckets by, when this read is one.
   *
   * Carried on the shared params so the plan can refuse an unusable one after
   * collection authorization and before the read hooks, rather than before
   * either.
   */
  interval?: unknown;
  /** Whether the plan must refuse an interval it has no expression for. */
  requireBucketableInterval?: boolean;
  /**
   * Refuse the group key unless the column it names stores a date.
   *
   * Carried on the params rather than checked by the caller after the fact, so
   * the refusal happens inside the plan and therefore before the read hooks
   * run. A timeline is the only read that needs it; a count and a bucket set
   * group whatever scalar they were given.
   */
  requireTimestampGroupKey?: boolean;
  /**
   * This `where` was built by the framework from a route it was asked to
   * render, not received from a request.
   *
   * Exempts it from `assertFilterableFields`, whose subject is a caller
   * CHOOSING probe values against a field it may not read. Per-operation and
   * never a config field, so a nested call cannot inherit it.
   */
  frameworkFilter?: boolean;
  /**
   * Which collections a trusted read may reach as relationships are expanded,
   * asked per RELATED collection. Absent means every populated target inherits
   * the caller's trust. Evaluated as `overrideAccess && trusted(target)`, so it
   * can only ever narrow. See {@link RelatedRowReadContext.trusted}.
   */
  trusted?: TrustBound;
  /**
   * The route middleware already ran the RBAC gate for the authorizing
   * operation; skip only that redundant re-check. Mirrors listEntries so the
   * count beside a route-authorized enumeration answers the same question and
   * does not fall back to 0 for update/delete-only callers.
   */
  routeAuthorized?: boolean;
  /**
   * The caller's authenticated scope, mirroring listEntries so a scoped key
   * counts exactly the rows it can list.
   */
  authenticatedScope?: AuthenticatedScope;
  /**
   * The API key behind `authenticatedScope`, by id: what the waiting list
   * names a key's caller by. Passed through only to build that caller for
   * `_waitingForMe`; a scope with no key id keeps nothing there.
   */
  apiKeyId?: string;
  /**
   * Draft/Published filter override (only effective when collection.status === true).
   * See listEntries for full semantics.
   */
  status?: StatusOption;
  /**
   * Requested content locale. Kept in parity with listEntries so a locale-scoped
   * filter (M4c EXISTS) counts the same rows the page returns. For plain reads it has no
   * effect on the count (localized display resolution is post-query).
   */
  locale?: string;
  /** Fallback control (`false`/`"none"` disables fallback). */
  fallbackLocale?: string | false;
  /** `"all"`: every language's values are read beside the read's own. */
  translations?: "all";
  /**
   * A grant waiving this collection's read hooks, issued to the plugin that
   * declared it. Effective only for a collection it covers; see
   * {@link readHooksWaived}.
   */
  hookExemptRead?: HookExemptRead;
  /**
   * Set by `listEntries`, which has already run the read hooks for this
   * request and forwards the filter they settled on. A standalone count runs
   * them itself, so the total answers the same question as a list would.
   */
  readHooksAlreadyRan?: boolean;
  /**
   * Language filter, already extracted by the caller (listEntries). When present it is
   * applied directly instead of re-extracting `_translated` from `where` — listEntries strips
   * `_translated` from the where it forwards, so re-extraction would find nothing and the count
   * would over-count.
   */
  translationFilter?: TranslationStatusFilter;
  /**
   * The translation queue's condition, forwarded by `listEntries` from its own
   * option of that name so the total counts the same documents the page lists.
   * Never read from `where`, where the shape check refuses its key.
   */
  translationQueueFilter?: TranslationQueueWorkFilter;
  /**
   * Workflow conditions (`_pendingChange`, `_inRelease`), already extracted by
   * the caller (listEntries), which strips them from the `where` it forwards
   * exactly as it strips `_translated`.
   */
  workflowFilter?: WorkflowFilter;
  /**
   * Component table names and discriminator columns, already resolved by the
   * caller (listEntries) for this same request.
   *
   * The list path resolves both to build its page, then asks for a total over
   * the same filters, so without this the count repeats a registry lookup per
   * component slug and a catalog introspection per table: column and index
   * reads on Postgres and MySQL, a PRAGMA each on SQLite. A standalone count
   * omits them and resolves its own.
   */
  resolvedComponentTables?: Map<string, string>;
  resolvedComponentTypeColumns?: Map<string, string>;
  /** Arbitrary data passed to hooks via context */
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  /**
   * The field whose distinct values become buckets.
   *
   * Judged by `assertQueryReadable` alongside `where` and `sort`, because the
   * bucket set IS the distinct values of the column: grouping by a field the
   * caller may not read hands back the whole value set at once, where a
   * `where` yields it one probe at a time.
   */
  groupBy?: string;
  /** See `listEntries`' `hiddenFields`: the same refusal, for an aggregate. */
  hiddenFields?: HiddenFieldPaths;
}

/**
 * Refuse a group key that would disclose by grouping, or that names nothing.
 *
 * The owner column is stripped from responses and excluded from sort, because
 * ordering by it lets a caller target rows by creator; grouping by it is that
 * disclosure in one request -- a bucket per author with how much each wrote.
 * `assertGroupableField` does not reach it: that guard judges fields carrying
 * a read rule, and this is a system column carrying none.
 *
 * An unresolved column is refused rather than skipped, which is the deliberate
 * difference from the sort path. A dropped ORDER BY returns the right rows in
 * the wrong order; a dropped GROUP BY collapses every bucket into one row and
 * answers with a single total that reads exactly like a real one.
 *
 * A column a schema hook contributed as hidden is refused as one that is not
 * there. It is on the physical table, so the runtime schema resolves it, but
 * the entry API strips it from every row it returns — and an aggregate returns
 * no rows for that strip to act on, so its buckets would publish every
 * distinct stored value as a label. Whatever the caller's trust, because the
 * strip applies to trusted reads too.
 */
function assertGroupKeyUsable(
  groupBy: string,
  column: unknown,
  declaredFields: FieldDefinition[],
  /** Whether a key names a hidden contributed column of the read's table. */
  isHiddenColumn: (key: string) => boolean,
  /** Whether the collection keeps its translatable fields per language. */
  storedPerLanguage: boolean
): FieldDefinition | undefined {
  const snake = toSnakeCase(groupBy);
  const isOwner =
    groupBy === "created_by" ||
    groupBy === "createdBy" ||
    snake === "created_by";
  if (isOwner) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message:
            "Rows cannot be grouped by their creator. The buckets would report how many rows each user owns.",
        },
      ],
    });
  }
  // Resolved BEFORE the missing-column refusal below, because a declared field
  // can legitimately have no column on this table and the reason matters more
  // than the absence.
  const spelled = new Set([
    groupBy,
    toSnakeCase(groupBy),
    toCamelCase(groupBy),
  ]);
  const declared = declaredFields.find(field => spelled.has(field.name));

  const declaredProblem = groupKeyDeclarationProblem(
    declaredAsStored(declared, storedPerLanguage),
    groupBy
  );
  if (declaredProblem !== undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message: declaredProblem,
        },
      ],
    });
  }

  if (!column || isHiddenColumn(groupBy)) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message: `"${groupBy}" is not a column on this collection, so there is nothing to group by.`,
        },
      ],
    });
  }

  // A password value never leaves the server, and the strip that enforces that
  // works on ROWS. An aggregate returns none, so a bucket label would carry the
  // stored hash out through a path with nothing on it to clear the value.
  // `assertGroupableField` does not reach this: it judges fields carrying an
  // `access.read` rule, and a password field's guarantee comes from its type.
  if (isPasswordFieldName(declaredFields, groupBy)) {
    throw NextlyError.validation({
      errors: [
        {
          path: `groupBy.${groupBy}`,
          code: "FIELD_NOT_GROUPABLE",
          message:
            "A password field cannot be grouped by. Its stored value never leaves the server, and buckets would carry it as their labels.",
        },
      ],
    });
  }

  // Handed back rather than looked up again by the caller. The declaration is
  // what decides how a bucket's value is rendered -- a decimal's scale, a
  // date's interval -- and a second lookup is a second answer that has to
  // agree with this one.
  return declared;
}

/**
 * Bucket rows as the wire carries them.
 *
 * Annotated rather than inferred because the group column is resolved from a
 * dynamic schema, so the select cannot describe its own row shape. A date
 * travels as ISO rather than through the platform's default rendering, so the
 * same row groups to the same label on every runtime.
 */
/**
 * One bucket's label, keeping values distinct that the database kept distinct.
 *
 * A JSON-backed column (`json`, `repeater`, `group`, `blocks`, a `hasMany`
 * relationship) comes back from PostgreSQL and MySQL as an object or an array.
 * `String()` renders every object as `[object Object]` and flattens arrays to
 * lossy comma-joined text, so two buckets the database grouped apart would
 * arrive wearing the same label — a chart that silently merges categories and
 * whose numbers no longer add up to the rows behind them.
 *
 * A date travels as ISO rather than through the platform's default rendering,
 * so the same row groups to the same label on every runtime.
 */
function decimalLabel(value: unknown, scale: number): string | undefined {
  // PostgreSQL and MySQL hand a decimal back as text precisely because it can
  // exceed what a double holds, so the text is never parsed to re-render it.
  // SQLite builds its numeric columns to read back as a JS number, which is the
  // one adapter whose decimal arrives already parsed; its own rendering is
  // taken rather than a fixed-point one.
  const text =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : undefined;
  if (text === undefined) return undefined;

  const match = /^(-?\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return undefined;
  const [, whole, fraction = ""] = match;

  // PADS up to the declared scale and never truncates below what the value
  // carries. Rounding to the scale would merge buckets the database kept
  // apart: SQLite's NUMERIC affinity is best-effort and does not enforce the
  // declared scale, so a column declared with scale 2 can hold 1.001 and 1.002
  // as two distinct groups -- and labelling both "1.00" hands back separate
  // counts under one label, which is the merge a bucket label exists to avoid.
  //
  // Two values that genuinely differ therefore still label differently on
  // different adapters, because they ARE different: PostgreSQL rounds 1.001 to
  // 1.00 on write while SQLite stores it whole. Making the labels agree by
  // discarding digits would report data that is not there.
  const padded = fraction.padEnd(Math.max(0, scale), "0");
  return padded === "" ? whole : `${whole}.${padded}`;
}

/**
 * The label the column's DECLARATION decides, where it decides one.
 *
 * Only a decimal has one today: the same stored value reaches this as the
 * number 1 on SQLite and the string "1.00" on the other two, so a rendering
 * chosen from the value alone would label identical data differently per
 * adapter.
 */
function declaredLabel(
  value: unknown,
  descriptor?: ColumnDescriptor
): string | undefined {
  if (descriptor?.kind !== "decimal") return undefined;
  return decimalLabel(value, descriptor.scale ?? DEFAULT_DECIMAL_SCALE);
}

/** The label a scalar renders to, or `undefined` when the value is structured. */
function scalarLabel(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  return undefined;
}

function bucketLabel(
  value: unknown,
  descriptor?: ColumnDescriptor
): string | null {
  if (value == null) return null;
  // The declaration is asked first: it is the only source that knows the
  // author's intent for the value, where the renderings below know only its
  // runtime shape.
  const declared = declaredLabel(value, descriptor);
  if (declared !== undefined) return declared;
  const scalar = scalarLabel(value);
  if (scalar !== undefined) return scalar;
  // Everything else is structured. `JSON.stringify` answers `undefined` for a
  // value it cannot represent, which becomes the null bucket rather than the
  // string "undefined" sitting among real labels.
  return JSON.stringify(value) ?? null;
}

function toBuckets(
  rows: Array<{
    value: unknown;
    total: number | string | null;
  }>,
  descriptor?: ColumnDescriptor
): Array<{ value: string | null; count: number }> {
  return rows.map(row => ({
    value: bucketLabel(row.value, descriptor),
    count: Number(row.total ?? 0),
  }));
}

/**
 * A Drizzle table as this service reads it: columns addressed by name.
 *
 * Narrower than `any` on purpose. The helpers below index this to build
 * conditions, so `any` would drop checking from every one of those lookups and
 * from the values handed to the query builder — which is what the repository
 * prohibits rather than the dynamism itself. The value is genuinely dynamic
 * (the table is built from user schema at runtime) and genuinely a column map,
 * and this says exactly that.
 */
type DynamicSchema = Record<string, SQLWrapper | undefined>;

/**
 * Whether the field rules refuse a caller the promotion of an entry's working
 * draft: `CollectionMutationService.workingDraftPromotionRefused`, handed in by
 * the service that holds both, so a read asks the write's own judgement.
 */
export type DraftPromotionRefused = (args: {
  collectionName: string;
  entryId: string;
  snapshot: unknown;
  draftLocale: string | null;
  locale: string | undefined;
  user: UserContext;
  authenticatedScope?: AuthenticatedScope;
}) => Promise<boolean>;

/**
 * Whether a language's change kept whole edits values every language shares:
 * `CollectionMutationService.wholeChangeEditsShared`, handed in by the service
 * that holds both, so the editor read asks the judgement a publish of that
 * language alone is refused by (`SHARED_EDITS_PENDING`).
 */
export type WholeChangeEditsShared = (args: {
  collectionName: string;
  entryId: string;
  locale: string;
  snapshot: unknown;
}) => Promise<boolean>;

/** One reason a list read refuses a query: where, which rule, and why. */
export type QueryRefusalProblem = ValidationPublicData["errors"][number];

/**
 * The problems a refusal from {@link CollectionQueryService.assertQueryReadable}
 * names, or `undefined` for any other failure.
 *
 * The one place the chain's refusal shape is named. Every check in it refuses
 * through `NextlyError.validation` with the problems it found: the release
 * filter (through `refuseFilterProblems`), password fields, hidden columns
 * (`refuseHiddenColumnFilter`), field read rules, field-group rules, the sort,
 * the group key, and fields the read leaves out. A validation error that names
 * no problem is not one of them, nor is a database or programming failure, so
 * those stay failures rather than reading as an answer.
 */
export function queryRefusalProblems(
  error: unknown
): QueryRefusalProblem[] | undefined {
  if (!NextlyError.is(error) || error.code !== "VALIDATION_ERROR") {
    return undefined;
  }
  const data = error.publicData;
  if (data === undefined || !("errors" in data)) return undefined;
  return Array.isArray(data.errors) && data.errors.length > 0
    ? data.errors
    : undefined;
}

/**
 * A list's total from a count taken no further than `countUpTo`: exact when at
 * most that many entries match, otherwise `capped`, with a total to page by
 * that is one past the rows counted when more exist beyond them, so the page
 * after the last one counted is still offered.
 */
function cappedListTotal(
  result: CollectionServiceResult<{ count: number; atLeast: boolean }>,
  countUpTo: number
): { total: number; capped: boolean } {
  // A count that failed reads as none, as an exact count's failure does.
  if (!result.success || !result.data) return { total: 0, capped: false };
  const { count, atLeast } = result.data;
  if (!atLeast && count <= countUpTo) return { total: count, capped: false };
  return { total: atLeast ? count + 1 : count, capped: true };
}

/**
 * What a read's caller asked of the response pipeline: who is reading, how far
 * that reader is trusted, and how the result is shaped. A listing and a read by
 * id hand `finalizeReadRows` the same facts, so they are named once here.
 */
function readCallerOf(params: {
  user?: UserContext;
  fieldAccessUser?: UserContext;
  overrideAccess?: boolean;
  enforceFieldAccess?: boolean;
  trusted?: TrustBound;
  authenticatedScope?: AuthenticatedScope;
  select?: Record<string, boolean>;
  richTextFormat?: RichTextOutputFormat;
  richTextStyles?: RichTextStyles;
  locale?: string;
}) {
  return {
    user: params.user,
    fieldAccessUser: params.fieldAccessUser,
    overrideAccess: params.overrideAccess,
    enforceFieldAccess: params.enforceFieldAccess,
    trusted: params.trusted,
    authenticatedScope: params.authenticatedScope,
    select: params.select,
    richTextFormat: params.richTextFormat,
    richTextStyles: params.richTextStyles,
    locale: params.locale,
  };
}

export class CollectionQueryService extends BaseService {
  /** Each `_waitingForMe` filter's waiting read, so a list and its count read it once. */
  private readonly waitingReads = new WeakMap<
    WorkflowFilter,
    Promise<{ ids: string[]; capped: boolean }>
  >();
  /** The site's languages as they are now: the source may be the language registry. */
  private get localization(): SanitizedLocalizationConfig | undefined {
    return localizationNow(this.localizationSource);
  }

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly fileManager: CollectionFileManager,
    private readonly collectionService: DynamicCollectionService,
    private readonly relationshipService: CollectionRelationshipService,
    private readonly accessService: CollectionAccessService,
    private readonly hookService: CollectionHookService,
    private readonly fieldGroupDataService?: FieldGroupDataService,
    /**
     * Normalized localization config. When set and a collection is localized,
     * reads resolve translatable fields from the companion `_locales` table for the
     * requested locale with fallback. Absent → non-localized behavior (unchanged).
     */
    private readonly localizationSource?: LocalizationSource,
    /**
     * What a due release makes visible on this read.
     *
     * A null object by default, so a runtime with no releases wired needs no
     * special case here and cannot silently narrow a read by forgetting one.
     */
    private readonly releaseVisibility: ReleaseVisibility = NO_RELEASE_VISIBILITY,
    /**
     * Whether the field rules refuse a caller the promotion of a working
     * draft, from the service that writes it. A read shows a pending change to
     * a caller who may publish and not update only where this says no; absent,
     * it shows them none.
     */
    private readonly draftPromotionRefused?: DraftPromotionRefused,
    /**
     * Whether a language's change kept whole edits shared values, from the
     * service that refuses a publish of that language alone over them. The
     * editor read of the language is told the answer; absent, it is told
     * nothing.
     */
    private readonly wholeChangeEditsShared?: WholeChangeEditsShared
  ) {
    super(adapter, logger);
  }

  /**
   * Where this service's field rules read a visitor's Public grants, as its
   * collection gate reads them. A write by query reads it from here, so the
   * fields its `where` may name are judged as this service's reads judge them.
   */
  get fieldRuleVisitor(): VisitorGrantsLoader | undefined {
    return this.accessService.fieldRuleVisitor;
  }

  /**
   * The documents a due release would publish in this collection, if any.
   *
   * Costs a memo read while nothing is scheduled — see `createReleaseVisibility`
   * — so the common case is not paying for a query it cannot use. Only asked
   * for a PUBLISHED read: an unbounded or draft-only read has nothing to reveal.
   */
  private async releaseDecisions(
    collectionName: string,
    statusFilter: StatusFilter | null,
    now: Date
  ): Promise<ReleaseDecisions> {
    // Asked of the workflow rather than compared against the word `published`:
    // a release publishes into whatever state the workflow calls public, and a
    // literal here would skip the lookup — and the due publication — for any
    // team that renamed it.
    // Read off the filter, which carries why its set was chosen. Asking the
    // values again here would be a second answer to that question.
    if (statusFilter === null || !statusFilter.isPublicRead) {
      return NO_DECISIONS;
    }
    return this.releaseVisibility.decisions({
      scopeKind: "collection",
      scopeSlug: collectionName,
      now,
    });
  }

  /**
   * On a public read, the languages each of `ids` is not published in, by id: what the field
   * groups it holds read their translations past (`skipLanguages`), as its own translated fields
   * do. `undefined` where nothing is skipped; see `languagesNotPublishedIn`. `populates` is the
   * fields and selection the field-group population reads with: a read that populates no field
   * group skips nothing, and pays no query for it.
   */
  private async componentSkipLanguages(
    companion: CompanionSchema | null | undefined,
    statusFilter: StatusFilter | null,
    ids: readonly (string | number)[],
    revealed: Iterable<unknown>,
    populates: {
      fields: readonly FieldConfig[];
      select: Record<string, boolean> | undefined;
    }
  ): Promise<Map<string, ReadonlySet<string>> | undefined> {
    // Asked before the readiness probe, so a trusted or draft read pays nothing for it. Whether the
    // read populates a field group is the population's own answer (`fieldGroupFieldsToPopulate`),
    // so the languages are read exactly where a field group will be read with them.
    if (
      statusFilter?.isPublicRead !== true ||
      companion?.hasStatus !== true ||
      !this.fieldGroupDataService ||
      fieldGroupFieldsToPopulate(populates.fields, populates.select).length ===
        0
    ) {
      return undefined;
    }
    return languagesNotPublishedIn({
      db: this.adapter.getDrizzle<
        Parameters<typeof languagesNotPublishedIn>[0]["db"]
      >(),
      companion,
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      statusFilter,
      locales: (this.localization?.locales ?? []).map(l => l.code),
      ids,
      revealed,
    });
  }

  // ============================================================
  // Companion-aware read helpers for localized collections
  // ============================================================

  /**
   * `locale=all` populate (admin/export): set each localized field to a language-keyed object
   * covering every configured locale. No-op when localization is off, the request isn't
   * `locale=all`, or the collection isn't localized.
   */
  /**
   * Run a companion overlay, turning a driver failure into the canonical envelope.
   *
   * The companion reads used to swallow a failure — deciding existence by catching one is what
   * aborted PostgreSQL transactions — so these overlays could not throw and nothing here needed to
   * shape their errors. Now every failure propagates, and the result builders below put a bare
   * `Error`'s own message into the response: the failed query, with companion table and column
   * names in it.
   *
   * Only non-`NextlyError` failures are wrapped. One that is already typed carries a deliberate
   * status — a refusal is a 403 — and flattening it would report an
   * authorization decision as a server fault.
   */
  private async overlayLocalized<T>(
    collectionName: string,
    reason: string,
    run: () => Promise<T>
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (NextlyError.is(error)) throw error;
      throw NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: { collection: collectionName, reason },
      });
    }
  }

  private async populateLocalizedAll(
    collectionName: string,
    rows: Record<string, unknown>[],
    translations: "all" | undefined,
    preloaded?: CompanionSchema | null,
    statusFilterValues?: readonly string[] | null,
    /** The documents a due release reveals (`PopulateCompanionArgs.revealed`). */
    revealed?: ReadonlySet<unknown>
  ): Promise<void> {
    if (!this.localization || translations !== "all" || rows.length === 0)
      return;
    const companion =
      preloaded ?? (await this.fileManager.loadCompanionSchema(collectionName));
    if (!companion) return;
    // Read into copies keyed by id, then attached beside each row's own values:
    // the row keeps every field in its own language and type.
    // Each row's repeaters and groups keeping one structure carry it, for each language's text to
    // be laid on (`structuresIn`), by shapes whose components are read once for every row.
    const shaped = companion.localizedFields.some(
      field => field.sharedStructure
    )
      ? await withComponentShapes(companion.localizedFields, this.db)
      : [];
    const everyLanguage = rows.map(row => ({
      id: row.id,
      ...structuresIn(row, shaped),
    }));
    await populateCompanionFieldsAllLocales({
      db: this.db as never,
      companionTable: companion.table,
      // Outside any transaction, so this may resolve rather than only read what is remembered.
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      localizedFields: companion.localizedFields,
      rows: everyLanguage,
      locales: this.localization.locales.map(l => l.code),
      // Only constrain by status on a status-enabled collection with a resolved
      // single status, so a published locale=all read drops draft translations.
      statusValues:
        companion.hasStatus && statusFilterValues
          ? statusFilterValues
          : undefined,
      revealed,
    });
    for (const [index, row] of rows.entries()) {
      const values: Record<string, unknown> = everyLanguage[index] ?? {};
      row[ALL_LOCALES_KEY] = Object.fromEntries(
        companion.localizedFields.map(field => [field.name, values[field.name]])
      );
    }
  }

  /**
   * Translation-status overview populate: attach a per-locale `_translations` map
   * (which languages are translated + each one's draft/published status) to each row, for the
   * admin's completeness badges / per-language pills / language filter. One batched query over
   * the page. No-op when localization is off or the collection isn't localized.
   */
  private async populateTranslationMeta(
    collectionName: string,
    rows: Record<string, unknown>[],
    preloaded?: CompanionSchema | null,
    statusFilter?: StatusFilter | null,
    /** The documents a due release reveals to this read (`TranslationStatusArgs.revealed`). */
    revealed?: ReadonlySet<unknown>
  ): Promise<void> {
    if (!this.localization || rows.length === 0) return;
    const companion =
      preloaded ?? (await this.fileManager.loadCompanionSchema(collectionName));
    // A public read is told which languages are published and nothing of the
    // work in progress: no pending change and no staleness, which describe
    // drafts it may not see.
    const publicRead = statusFilter?.isPublicRead === true;
    if (!companion) {
      // No translation table of its own: a collection whose only translatable text is in its
      // top-level components still has an overview, read from those components alone.
      await this.populateComponentOnlyTranslationMeta(
        collectionName,
        rows,
        publicRead,
        revealed
      );
      return;
    }
    const pendingChangeLocales = await this.pendingChangeLocalesOf(
      collectionName,
      rows,
      publicRead
    );
    // 🔴 Resolved ONCE and read twice. `populateTranslationStatus` returns immediately for any
    // verdict but `ready`, so probing the column for a companion that is not there introspects a
    // table that does not exist to answer a question nobody will ask — and since a negative column
    // verdict is deliberately not remembered, it does that on every list read until the operator
    // migrates. Resolving it inline in the argument list is what hid the ordering.
    const readiness = await resolveCompanionSchemaReadiness(
      this.adapter,
      companion
    );
    // Where provenance is recorded (the table is there), each language is
    // judged by its recorded values, and each one's fields are reported.
    const provenance = (await translationProvenancePresent(
      this.adapter,
      this.logger
    ))
      ? {
          scopeKind: "collection" as const,
          scopeSlug: collectionName,
          dialect: this.adapter.dialect,
          ...provenanceFieldsOf(companion.localizedFields),
        }
      : undefined;
    // A language whose only text is in a top-level component keeps it on that component's own
    // translation table: read for the whole page at once, so such a language is reported as
    // translated, and judged stale with the components' stamps beside its own row's.
    const componentLanguages =
      readiness === "ready"
        ? await this.componentLanguagesOf(collectionName, rows, publicRead)
        : undefined;
    await populateTranslationStatus({
      db: this.db as never,
      companionTable: companion.table,
      componentLanguages,
      pendingChangeLocales,
      provenance,
      readiness,
      localizedFields: companion.localizedFields,
      rows,
      locales: this.localization.locales.map(l => l.code),
      defaultLocale: this.localization.defaultLocale,
      hasStatus: companion.hasStatus,
      // 🔴 Supplied only when the companion PHYSICALLY carries the column, which is a different
      // question from whether the schema declares it. `companion.hasUpdatedAt` reports the
      // DECLARED shape and is unconditionally true, so trusting it would emit SQL naming a column
      // a pre-existing companion may not have and fail the whole read for that collection.
      //
      // Omission is the mechanism rather than a flag, because absent is already the defined answer
      // for a caller that cannot ask: every locale then reports UNKNOWN, which is never rendered
      // as up to date. A wrong "needs review" is indistinguishable from a right one to the person
      // reading it, so the conservative direction is the only safe default.
      //
      // Resolved on the pool BEFORE any transaction opens — a failed probe inside one marks the
      // whole PostgreSQL transaction aborted and the error then names an innocent statement.
      //
      // Unconditional here, unlike the filter path, and the difference is that this read NEEDS the
      // answer: there is no badge without it. A companion that already carries the column answers
      // from the remembered verdict and costs nothing; one that predates it pays an introspection
      // per list read, because a negative is deliberately not remembered and the migration that
      // would end that cost runs in another process. That is the same trade `companion-readiness`
      // already makes for an entity in a `pre-migration` state, and it is bounded the same way —
      // it stops the moment the operator migrates.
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

      // On a status-scoped read, don't report a draft-only translation as present.
      statusValues:
        companion.hasStatus && statusFilter ? statusFilter.values : undefined,
      revealed,
    });
  }

  /**
   * Which languages of the page's documents hold a pending change, for the whole page in one
   * query; nothing for a public read. Read here rather than inside the join because the versions
   * repository takes the adapter this service already has, and because a per-row lookup would
   * turn a list render into one round trip per document.
   */
  private async pendingChangeLocalesOf(
    collectionName: string,
    rows: Record<string, unknown>[],
    publicRead: boolean
  ): Promise<Map<string, Set<string | null>> | undefined> {
    if (publicRead) return undefined;
    return new VersionsRepository(this.adapter).findPendingChangeLocales(
      "collection",
      collectionName,
      rows.map(r => r.id).filter((id): id is string => typeof id === "string")
    );
  }

  /**
   * The overview of a page of a collection with no translation table of its own
   * (`populateComponentOnlyTranslationStatus`): read from its top-level components alone, with
   * each language's provenance and pending change as `populateTranslationMeta` reads them.
   * Nothing for a collection whose values are not kept per language, or with no such component.
   */
  private async populateComponentOnlyTranslationMeta(
    collectionName: string,
    rows: Record<string, unknown>[],
    publicRead: boolean,
    revealed: ReadonlySet<unknown> | undefined
  ): Promise<void> {
    if (!this.localization) return;
    const collection =
      await this.collectionService.getCollection(collectionName);
    if (!storesPerLanguage(collection as { localized?: unknown })) return;
    const provenance = (await translationProvenancePresent(
      this.adapter,
      this.logger
    ))
      ? {
          scopeKind: "collection" as const,
          scopeSlug: collectionName,
          dialect: this.adapter.dialect,
          ...provenanceFieldsOf([]),
        }
      : undefined;
    await populateComponentOnlyTranslationStatus({
      adapter: this.adapter,
      parentTable: collectionTableName(collection, collectionName),
      fields: collectionFieldsFor(collection),
      rows,
      locales: this.localization.locales.map(l => l.code),
      defaultLocale: this.localization.defaultLocale,
      staleness: !publicRead,
      provenance,
      pendingChangeLocales: await this.pendingChangeLocalesOf(
        collectionName,
        rows,
        publicRead
      ),
      revealed,
    });
  }

  /**
   * The page's documents' languages' text in the collection's top-level components
   * (`readComponentLanguages`), batched over the page; empty for a collection with none. The
   * stamps are read only where staleness is reported, which a public read is not told.
   */
  private async componentLanguagesOf(
    collectionName: string,
    rows: Record<string, unknown>[],
    publicRead: boolean
  ): Promise<Map<string, ComponentLanguage> | undefined> {
    if (!this.localization) return undefined;
    const collection =
      await this.collectionService.getCollection(collectionName);
    return readComponentLanguages({
      adapter: this.adapter,
      parentTable: collectionTableName(collection, collectionName),
      fields: collectionFieldsFor(collection),
      ids: rows
        .map(r => r.id)
        .filter(
          (id): id is string | number =>
            typeof id === "string" || typeof id === "number"
        ),
      locales: this.localization.locales.map(l => l.code),
      stamps: !publicRead,
    });
  }

  /**
   * Pull the reserved `_translated` key (the language filter) out of a where object, returning
   * the validated filter and a cleaned where without it (so the generic where-builder never sees
   * it). Shape: `{ _translated: { locale, state } }`, state ∈ missing|translated|draft|published.
   */
  /**
   * Refuse an untrusted filter or sort that names a password field, or a
   * container holding one.
   *
   * A password's guarantee comes from its type, not from an `access.read`
   * rule, so the field-rule guards below never see it, and the strip that
   * hides its value works on rows after they are selected. A filter or an
   * ordering on it runs before that: which rows match, and in what order,
   * would disclose the stored hash one probe at a time.
   */
  private async assertNoPasswordQueried(params: {
    collectionName: string;
    where?: WhereFilter;
    sort?: string | readonly string[];
    overrideAccess?: boolean;
    enforceFieldAccess?: boolean;
    frameworkFilter?: boolean;
  }): Promise<void> {
    if (fieldTrustOf(params)) return;
    const filtered = params.frameworkFilter
      ? []
      : [...filterKeys(params.where)];
    const sorted = parseSortKeys(params.sort).map(key => key.field);
    if (filtered.length === 0 && sorted.length === 0) return;
    const fields = collectionFieldsFor(
      await this.collectionService.getCollection(params.collectionName)
    );
    const refused = [
      ...filtered
        .filter(key => queriesPassword(fields, key))
        .map(key => ({ path: `where.${key}`, code: "FIELD_NOT_FILTERABLE" })),
      ...sorted
        .filter(key => queriesPassword(fields, key))
        .map(key => ({ path: `sort.${key}`, code: "FIELD_NOT_SORTABLE" })),
    ];
    if (refused.length === 0) return;
    throw NextlyError.validation({
      errors: refused.map(error => ({
        ...error,
        message:
          "A password field cannot be filtered or sorted on. Its stored value never leaves the server, and which rows match would disclose it.",
      })),
    });
  }

  /**
   * Every reason a list read would refuse this caller's query, or none,
   * without throwing: what an offer of a filter or a rule asks before showing
   * it, so the admin offers nothing the read it leads to would refuse.
   *
   * DERIVED from {@link assertQueryReadable}, the chain the read itself runs,
   * by running it unchanged and reading its refusal. Not a second answer to
   * the question: the chain is its one implementation, and an offer that
   * judged by a copy would agree on the day it was written and drift after.
   * Only the chain's refusal is read as an answer ({@link queryRefusalProblems});
   * any other failure is rethrown, for the caller to treat as a refusal.
   */
  async queryReadableProblems(
    params: Parameters<CollectionQueryService["assertQueryReadable"]>[0]
  ): Promise<QueryRefusalProblem[]> {
    try {
      await this.assertQueryReadable(params);
      return [];
    } catch (error) {
      const problems = queryRefusalProblems(error);
      if (problems) return problems;
      throw error;
    }
  }

  /**
   * What a caller may select and order by, asked once for both read verbs.
   *
   * `listEntries` and `countEntries` ask the same question of the same request,
   * and a count is the CLEANER oracle of the two -- it answers 1 or 0 for a
   * guessed value and returns no row to redact -- so the two must not be able
   * to drift. One method rather than a copy in each.
   */
  private async assertQueryReadable(params: {
    collectionName: string;
    where?: WhereFilter;
    sort?: string | readonly string[];
    groupBy?: string;
    overrideAccess?: boolean;
    frameworkFilter?: boolean;
    readHooksAlreadyRan?: boolean;
    /** Whose field read rules are judged; absent judges an anonymous caller. */
    user?: UserContext;
    /** The redaction basis, when it is not `user`; it wins, as it does for rows. */
    fieldAccessUser?: UserContext;
    authenticatedScope?: AuthenticatedScope;
    /** Declared paths of the fields this read leaves out of its rows. */
    hiddenFields?: HiddenFieldPaths;
    /** Set for a timeline, whose `groupBy` is the caller's `dateField`. */
    requireTimestampGroupKey?: boolean;
  }): Promise<void> {
    // A caller's release condition is judged first, before any read hook
    // runs: a hook may write an audit entry or spend a rate-limit budget, and
    // a refusal after it would come after those effects. The condition is
    // judged again where it is built, for one a trusted hook adds.
    await this.assertReleaseFilterReadable(params);
    await this.assertNoPasswordQueried(params);
    // The settled filter a list forwards to its own count already passed this
    // check as the caller's, and what a read hook added to it is trusted
    // server code, which may scope by the column its own plugin contributed.
    if (!params.readHooksAlreadyRan) {
      await this.assertNoHiddenFilterColumn(
        params.collectionName,
        params.where
      );
    }
    const opts = {
      overrideAccess: fieldTrustOf(params),
      frameworkFilter: params.frameworkFilter,
      // The identity the returned rows are redacted for, so a field a query
      // may use is exactly a field the rows show.
      caller: {
        user: (params.fieldAccessUser ?? params.user) as
          | Record<string, unknown>
          | undefined,
        authenticatedScope: params.authenticatedScope,
        visitor: this.accessService.fieldRuleVisitor,
      },
    };
    // `params.where` -- what the CALLER sent -- never the hook-settled
    // predicate. A `beforeRead` or `beforeOperation` hook is trusted server
    // code and narrows reads on purpose, sometimes by a protected column (a
    // tenant scope is the ordinary case); judging its output would reject the
    // very reads those hooks exist to make safe.
    await assertFilterableFields(
      "collection",
      params.collectionName,
      params.where,
      opts
    );
    await this.assertFieldGroupFilterable(
      params.collectionName,
      params.where,
      opts
    );
    // The keys the ORDER BY sorts by, from the parser it reads them with, so
    // a refused field cannot ride in any position the guard did not judge.
    const sortFields = parseSortKeys(params.sort).map(key => key.field);
    await assertSortableField(
      "collection",
      params.collectionName,
      sortFields,
      opts
    );
    // A group key discloses by a third route: the buckets it returns ARE the
    // distinct values of the column, so grouping by a field the caller may not
    // read hands back the value set directly rather than one probe at a time.
    //
    // 🔴 WITHOUT `frameworkFilter`. That flag attests that a `where` was built
    // by the framework from a route it was asked to render, which is a claim
    // about the FILTER and says nothing about a grouping key travelling beside
    // it. Forwarding it here would let a framework-built read publish the
    // distinct values of a field its caller may not read — the exemption
    // widening past the thing it was granted for. Trust still exempts, because
    // `overrideAccess` is a claim about the caller rather than about one clause.
    await assertGroupableField(
      "collection",
      params.collectionName,
      params.groupBy,
      { overrideAccess: opts.overrideAccess, caller: opts.caller }
    );
    // A field the read leaves out of its rows, named in any of the three
    // positions. Here, past the collection read gate, so a caller who may not
    // read the collection is refused for that alone and learns nothing of
    // which of its fields are hidden; and before the read hooks, as every
    // refusal here is. Whatever the caller's trust: the read asked for them
    // to be left out. The paths are resolved here and not by the caller, so a
    // read the gate refused never reads the declarations they come from.
    assertNoHiddenFieldQueried(
      {
        where: params.where,
        sort: sortFields,
        groupBy: params.groupBy,
        // A timeline's `dateField` travels as `groupBy`.
        ...(params.requireTimestampGroupKey
          ? { labels: { groupBy: "dateField" } }
          : {}),
      },
      await params.hiddenFields?.()
    );
  }

  /**
   * Refuse a filter on a field-group field the caller may not read, judged by
   * the field group's own rules: a dotted key whose head is a field-group
   * field addresses that field group's table, whose rules the collection's
   * registration does not carry. Only a dotted key can, so a filter with none
   * reads nothing.
   */
  private async assertFieldGroupFilterable(
    collectionName: string,
    where: WhereFilter | undefined,
    opts: NonNullable<Parameters<typeof assertFieldGroupPathsFilterable>[1]>
  ): Promise<void> {
    if (opts.overrideAccess || opts.frameworkFilter || !where) return;
    const keys = [...filterKeys(where)].filter(key => key.includes("."));
    if (keys.length === 0) return;
    const collection =
      await this.collectionService.getCollection(collectionName);
    await assertFieldGroupPathsFilterable(
      componentFilterTargets(keys, collectionFieldsFor(collection)),
      opts
    );
  }

  /**
   * Refuse a filter that names a hidden contributed column, on whichever table
   * its key resolves to.
   *
   * A plain key, and the first segment of a dotted one, address the
   * collection's own table: judged against the table the response strip
   * reads, so a filter is refused on exactly the columns rows are stripped
   * of. A dotted key whose head is a component field addresses that
   * component's table instead -- the filter becomes an EXISTS over
   * `<component table>.<snake_case path>` -- so its path is judged against
   * every table the field can hold, the same tables the field-group read
   * strips. Every key is judged, whatever its operator, so a filter cannot
   * name one in any position.
   */
  private async assertNoHiddenFilterColumn(
    collectionName: string,
    where: WhereFilter | undefined
  ): Promise<void> {
    if (!where) return;
    const collection =
      await this.collectionService.getCollection(collectionName);
    assertNoHiddenColumnFilter(
      where,
      hiddenColumnMatcher(collectionTableName(collection, collectionName))
    );

    const targets = componentFilterTargets(
      filterKeys(where),
      collectionFieldsFor(collection)
    );
    if (targets.length === 0) return;
    const tables = await this.componentTableNamesFor(
      targets.flatMap(target => target.componentSlugs)
    );
    refuseHiddenColumnFilter(
      targets
        .filter(target =>
          target.componentSlugs.some(slug =>
            namesHiddenColumn(
              tables.get(slug) ?? resolveComponentTableName(slug),
              target.componentFieldPath
            )
          )
        )
        .map(target => target.key)
    );
  }

  /**
   * The searchable fields this caller may actually be matched against.
   *
   * Narrowed rather than refused: the caller named no column, so dropping the
   * ones they may not read answers exactly what they asked.
   */
  private searchableFieldsFor(
    collectionName: string,
    collectionMeta: Record<string, unknown>,
    /** Field trust, as `assertQueryReadable` computes it -- never raw row trust. */
    fieldTrusted: boolean,
    /** Whose field read rules decide which searchable fields remain. */
    caller: { user?: UserContext; authenticatedScope?: AuthenticatedScope }
  ): Promise<string[]> {
    return filterSearchableFields(
      "collection",
      collectionName,
      getSearchableFields(collectionMeta),
      {
        overrideAccess: fieldTrusted,
        caller: {
          user: caller.user as Record<string, unknown> | undefined,
          authenticatedScope: caller.authenticatedScope,
          visitor: this.accessService.fieldRuleVisitor,
        },
      }
    );
  }

  private extractTranslationStatusFilter(where: WhereFilter | undefined): {
    filter: TranslationStatusFilter | null;
    cleanedWhere: WhereFilter | undefined;
  } {
    if (!where || typeof where !== "object") {
      return { filter: null, cleanedWhere: where };
    }
    const raw = where as Record<string, unknown>;
    if (!("_translated" in raw)) return { filter: null, cleanedWhere: where };
    const { _translated, ...rest } = raw;
    const cleanedWhere =
      Object.keys(rest).length > 0 ? (rest as WhereFilter) : undefined;
    const f = _translated as { locale?: unknown; state?: unknown };
    const states: readonly TranslationFilterState[] = TRANSLATION_FILTER_STATES;
    if (
      typeof f?.locale !== "string" ||
      typeof f?.state !== "string" ||
      !states.includes(f.state as TranslationFilterState)
    ) {
      return { filter: null, cleanedWhere };
    }
    return {
      filter: { locale: f.locale, state: f.state as TranslationFilterState },
      cleanedWhere,
    };
  }

  /**
   * Build the SQL condition for a `_translated` filter. Loads the companion (reusing a
   * preloaded one) and delegates to {@link buildTranslationStatusCondition}; a collection with no
   * translation table of its own is asked of its top-level components alone
   * ({@link componentOnlyTranslationFilter}). Returns `undefined` for non-localized collections,
   * for one with neither a translation table nor such a component, and for no-op filters.
   */
  private async buildTranslationStatusFilterCondition(
    collectionName: string,
    filter: TranslationStatusFilter,
    mainIdColumn: unknown,
    preloaded?: CompanionSchema | null,
    statusFilter?: StatusFilter | null,
    /** The documents a due release makes public as of this read. */
    revealed?: readonly string[]
  ): Promise<ReturnType<typeof buildTranslationStatusCondition>> {
    if (!this.localization) return undefined;
    const companion =
      preloaded ?? (await this.fileManager.loadCompanionSchema(collectionName));
    if (!companion) {
      return this.componentOnlyTranslationFilter(
        collectionName,
        filter,
        mainIdColumn,
        statusFilter
      );
    }
    // A public read sees a language's publication, never its drafts. There
    // `translated` and `published` both ask whether the language is published,
    // by the read's own rule (its status alone, a due release counting as
    // published), `missing` whether it is not, and `draft` and `stale`, which
    // only work in progress answers, find nothing. Only where each language
    // publishes on its own: elsewhere every language follows the document's
    // one status.
    const publicRead =
      statusFilter?.isPublicRead === true && companion.hasStatus;
    if (publicRead && (filter.state === "draft" || filter.state === "stale")) {
      return sql`1=0`;
    }
    const published = publicRead
      ? publishedInLanguageCondition({
          companion,
          statusFilter,
          revealed,
          localeChain: [filter.locale],
          mainIdColumn,
        })
      : undefined;
    if (publicRead) {
      return filter.state === "missing"
        ? published
          ? sql`NOT (${published})`
          : sql`1=0`
        : published;
    }
    return this.translationStatusCondition(companion, mainIdColumn, {
      collectionName,
      filter,
    });
  }

  /**
   * The `_translated` filter of a collection with no translation table of its own, asked of its
   * top-level components alone: what its overview reads for the same collection
   * (`populateComponentOnlyTranslationMeta`). `undefined` where the collection keeps no text per
   * language, or has no such component.
   *
   * A public read is answered as its overview answers it, which is told which languages have text
   * and nothing of the work in progress: `draft` and `stale` find nothing. A component's
   * translation rows carry no `_status`, and the overview shows a language no status: `published`
   * then asks what it does show, whether the language has text, as `translated` does.
   */
  private async componentOnlyTranslationFilter(
    collectionName: string,
    filter: TranslationStatusFilter,
    mainIdColumn: unknown,
    statusFilter?: StatusFilter | null
  ): Promise<ReturnType<typeof buildTranslationStatusCondition>> {
    if (statusFilter?.isPublicRead === true) {
      if (filter.state === "draft" || filter.state === "stale") {
        return sql`1=0`;
      }
      if (filter.state === "published") {
        filter = { locale: filter.locale, state: "translated" };
      }
    }
    return this.translationStatusCondition(null, mainIdColumn, {
      collectionName,
      filter,
    });
  }

  /**
   * {@link buildTranslationStatusCondition} for a collection as this service reads it: from its
   * translation table (`companion`) with its top-level components beside it, or, where it has
   * none, from the components alone.
   */
  private async translationStatusCondition(
    companion: CompanionSchema | null,
    mainIdColumn: unknown,
    args: {
      collectionName: string;
      filter: TranslationStatusFilter;
    }
  ): Promise<ReturnType<typeof buildTranslationStatusCondition>> {
    const { filter } = args;
    if (!this.localization) return undefined;
    // A language whose only text is in a top-level component has content, as the overview
    // reports it (`readComponentLanguages`, resolved from the same tables), so every state reads
    // those components too, and `stale` their stamps beside the entity's own. Resolved only where
    // the answer can turn on them: not for `translated` / `missing` / `stale` in the default
    // language, which are fixed. The collection is still read where it has no translation table
    // of its own, fixed or not: the guards below ask it, and one with neither a table nor a
    // component whose text a language keeps its own of has no filter to add, in the default
    // language as in any other.
    const fixed =
      (filter.state === "translated" ||
        filter.state === "missing" ||
        filter.state === "stale") &&
      filter.locale === this.localization.defaultLocale;
    const collection =
      fixed && companion !== null
        ? undefined
        : await this.collectionService.getCollection(args.collectionName);
    // A collection whose values are not kept per language translates none of its components'
    // text, and has nothing to filter by without a translation table.
    if (
      collection !== undefined &&
      companion === null &&
      !storesPerLanguage(collection as { localized?: unknown })
    ) {
      return undefined;
    }
    const placed =
      collection === undefined
        ? undefined
        : await placedComponentTranslations(
            this.adapter,
            collectionFieldsFor(collection)
          );
    // With neither a translation table nor a component whose text a language keeps its own of,
    // there is nothing to filter by.
    if (companion === null && placed !== undefined && placed.length === 0) {
      return undefined;
    }
    // Which of their translation tables PHYSICALLY carry `_updated_at`, as the overview asks
    // before reading their stamps (`readComponentLanguages`): one that predates the column has
    // none to weigh, and naming it would fail the query. Asked only for `stale`, as the entity's
    // own column is below.
    const components =
      placed === undefined || filter.state !== "stale"
        ? placed
        : await Promise.all(
            placed.map(async component => ({
              ...component,
              stamped: await resolveCompanionColumn(
                this.adapter,
                component.companionTable,
                COMPANION_UPDATED_AT_COLUMN
              ),
            }))
          );
    return buildTranslationStatusCondition({
      ...(collection !== undefined && components !== undefined
        ? {
            parentTableName: collectionTableName(
              collection,
              args.collectionName
            ),
            components,
          }
        : {}),
      ...(companion === null
        ? // No translation table of its own: the document's id column alone, no column of its own,
          // and no status a language is in.
          { mainIdColumn, localizedColumns: [] }
        : translationConditionColumns(companion, mainIdColumn)),
      hasStatus: companion?.hasStatus ?? false,
      // 🔴 The PHYSICAL answer, not the declared one, and it is the same probe the per-row badge
      // resolves — so the tab and the badge cannot disagree about whether the question is even
      // askable for this collection.
      //
      // `companion.hasUpdatedAt` reports the DECLARED shape and is unconditionally true, which is
      // a claim about a physical column that nothing has checked. Emitting SQL naming a column a
      // pre-existing companion lacks would fail the query for that collection, and a filter that
      // cannot be evaluated is worse than one returning nothing: the worklist would present every
      // document as needing review.
      //
      // False leaves the `stale` arm answering `1=0` — nothing is KNOWN to be stale — which is
      // the defined answer for "cannot ask" rather than a claim that nothing is.
      //
      // 🔴 Resolved ONLY for the state that reads it. The probe introspects, and a NEGATIVE verdict
      // is deliberately not cached — so on a companion that predates the column, asking here
      // unconditionally would put a catalogue query on every filtered list, twice per page, for a
      // capability the other four states never consult. The one state that needs it pays for it.
      // Asked only of a translation table: with none, the arm reads the components' stamps alone,
      // each asked of its own table (`stamped`).
      hasUpdatedAt:
        filter.state === "stale" && companion !== null
          ? await resolveCompanionColumn(
              this.adapter,
              companion.companionTableName,
              COMPANION_UPDATED_AT_COLUMN
            )
          : undefined,
      defaultLocale: this.localization.defaultLocale,
      filter,
      // Where provenance is recorded, a language is judged by its recorded
      // values, as the overview judges it. Asked only for the state that reads
      // it, as the stamp column is.
      ...(filter.state === "stale" &&
      (await translationProvenancePresent(this.adapter, this.logger))
        ? {
            provenance: {
              scopeKind: "collection" as const,
              scopeSlug: args.collectionName,
              ...provenanceFieldsOf(companion?.localizedFields ?? []),
            },
          }
        : {}),
    });
  }

  /**
   * Build the SQL condition for the queue's filter, per {@link buildFieldMissingCondition}
   * for `missing` and the provenance-aware staleness answer for `outOfDate` — the SAME
   * condition the worklist's review tab and the per-row badge answer "out of date" with, so
   * the queue and they cannot disagree about one document. `all` is the union: a field the
   * queue can offer work on is either missing or out of date, and both arms are conditions
   * on the companion rows, so one `OR` asks them together.
   *
   * Where provenance is recorded, `outOfDate` also takes a document whose held draft in the
   * language is out of date by its own records ({@link draftOutOfDateSql}): the per-field
   * answer judges a drafted field by its draft, so a stale draft beside a live value that is
   * current or absent is still out-of-date work.
   */
  private async translationQueueCondition(
    companion: CompanionSchema,
    mainIdColumn: unknown,
    args: {
      collectionName: string;
      filter: TranslationQueueWorkFilter;
    }
  ): Promise<SQLWrapper | undefined> {
    if (!this.localization) return undefined;
    const { filter } = args;
    const missing =
      filter.work === "missing" || filter.work === "all"
        ? buildFieldMissingCondition({
            ...translationConditionColumns(companion, mainIdColumn),
            defaultLocale: this.localization.defaultLocale,
            locale: filter.locale,
          })
        : undefined;
    const liveOutOfDate =
      filter.work === "outOfDate" || filter.work === "all"
        ? await this.translationStatusCondition(companion, mainIdColumn, {
            collectionName: args.collectionName,
            filter: { locale: filter.locale, state: "stale" },
          })
        : undefined;
    const draftOutOfDate =
      liveOutOfDate !== undefined &&
      (await translationProvenancePresent(this.adapter, this.logger))
        ? draftOutOfDateSql({
            scope: {
              scopeKind: "collection",
              scopeSlug: args.collectionName,
              ...provenanceFieldsOf(companion.localizedFields),
            },
            entryId: sql`${mainIdColumn}`,
            locale: sql`${filter.locale}`,
          })
        : undefined;
    const outOfDate =
      liveOutOfDate !== undefined && draftOutOfDate !== undefined
        ? sql`(${liveOutOfDate} OR ${draftOutOfDate})`
        : liveOutOfDate;
    if (missing !== undefined && outOfDate !== undefined) {
      return sql`(${missing} OR ${outOfDate})`;
    }
    return missing ?? outOfDate;
  }

  /**
   * Populate localized fields onto result rows from the companion `_locales` table for the
   * resolved locale chain. No-op when localization is off (`localeChain === null`), there are no
   * rows, or the collection is not localized (no companion). Shared by getEntry + listEntries.
   */
  private async populateLocalized(
    collectionName: string,
    rows: Record<string, unknown>[],
    localeChain: string[] | null,
    preloaded?: CompanionSchema | null,
    /**
     * Resolved status the read is scoped to (`"published"` / `"draft"`), or `null` for `all`.
     * When the companion has per-locale status, a companion row whose `_status` differs
     * is filtered out so a draft translation never leaks — the field falls back to the published
     * default.
     */
    statusFilterValues?: readonly string[] | null,
    /**
     * Also take each translation's version counter in the same statement, and answer the rows
     * read, for a read whose version comes from them (`PopulateCompanionArgs.withRevisions`).
     */
    withRevisions = false,
    /** Also attach each value's source language (`_sources`). */
    sources = false,
    /** The documents a due release reveals (`PopulateCompanionArgs.revealed`). */
    revealed?: ReadonlySet<unknown>
  ): Promise<Record<string, unknown>[] | undefined> {
    if (!localeChain || rows.length === 0) return undefined;
    const companion =
      preloaded ?? (await this.fileManager.loadCompanionSchema(collectionName));
    if (!companion) return undefined;
    return populateCompanionFields({
      db: this.db as never,
      companionTable: companion.table,
      readiness: await resolveCompanionSchemaReadiness(this.adapter, companion),
      localizedFields: companion.localizedFields,
      rows,
      localeChain,
      statusValues:
        companion.hasStatus && statusFilterValues
          ? statusFilterValues
          : undefined,
      withRevisions,
      sources,
      revealed,
    });
  }

  /**
   * Build the localized-query context for the search/where builders, or `null` when the
   * collection isn't localized. Uses the requested locale (chain head) for EXISTS filtering.
   */
  /**
   * Run the hooks that precede a where-filtered read and return the filter they
   * settled on.
   *
   * The chain is the caller's own filter, then `beforeOperation`'s `args.where`,
   * then `beforeRead`'s return, and each stage is shown the previous stage's
   * result. Stating it in one place matters twice over: a hook cannot narrow a
   * filter it was never shown, and a list and its count have to narrow
   * identically or the total describes rows the list correctly withheld.
   *
   * The `CollectionsListQuery` filter seam runs after this, on what this
   * returns.
   *
   * With no hooks registered both calls hand back what they were given, so the
   * caller's filter reaches the query untouched.
   */
  /**
   * The collections whose read hooks are running on this async call stack.
   *
   * A read handler may read again -- a `count()` for a quota, a `findByID()`
   * for related state -- and that was safe while a count ran no hooks. Now
   * that every read path runs them, a nested read of the collection the
   * handler is already running for would call that handler a second time, and
   * so on without end.
   *
   * Scoped per collection, not per call stack: a nested read of a DIFFERENT
   * collection is an ordinary read and must run that collection's own hooks.
   * Those hooks may be what scopes it to a tenant or hides soft-deleted rows,
   * so suppressing them would hand the handler rows the other collection
   * withholds -- a silent widening, which is worse than the recursion this
   * guards against.
   *
   * Keyed by collection rather than by individual handler because handlers can
   * cycle in pairs (a handler on A reads B, a handler on B reads A) and only a
   * per-collection key breaks that. The cost is that a handler re-reading its
   * own collection runs unhooked, which is what such handlers were written
   * against.
   */
  private static readonly activeReadHookCollections = new AsyncLocalStorage<
    ReadonlySet<string>
  >();

  /** True when this collection's read hooks are already running up-stack. */
  private static readHooksActiveFor(collectionName: string): boolean {
    return (
      CollectionQueryService.activeReadHookCollections
        .getStore()
        ?.has(collectionName) ?? false
    );
  }

  /**
   * Runs `run` with this collection marked active, preserving any collection
   * already marked so an A-reads-B-reads-A cycle still terminates.
   */
  private static withReadHookScope<T>(
    collectionName: string,
    run: () => Promise<T>
  ): Promise<T> {
    const active = CollectionQueryService.activeReadHookCollections.getStore();
    const nested = new Set(active ?? []);
    nested.add(collectionName);
    return CollectionQueryService.activeReadHookCollections.run(nested, run);
  }

  private async resolveReadWhere(params: {
    collectionName: string;
    where: WhereFilter | undefined;
    user?: UserContext;
    sharedContext: Record<string, unknown>;
    /** What the core resolved about the request behind this read. */
    requestFacts: ResolvedRequestFacts;
  }): Promise<WhereFilter | undefined> {
    // Already inside this collection's read hooks: the call came from one of
    // its own handlers, so it uses the filter it was given and runs nothing.
    if (CollectionQueryService.readHooksActiveFor(params.collectionName)) {
      return params.where;
    }
    const seededWhere = params.where ?? {};
    return CollectionQueryService.withReadHookScope(
      params.collectionName,
      async () => {
        const beforeOpArgs =
          await this.hookService.hookRegistry.executeBeforeOperation({
            collection: params.collectionName,
            operation: "read",
            // An object, for the same reason `beforeRead` gets one below: a
            // handler scoping in place (`ctx.args.where.tenant = ...`) would
            // otherwise throw on every unfiltered read instead of adding its
            // predicate. The settled filter keeps `undefined` as its own value.
            args: { where: seededWhere },
            user: params.user
              ? { id: params.user.id, email: params.user.email }
              : undefined,
            context: params.sharedContext,
            req: params.requestFacts,
          });

        // Returning an args object replaces the arguments wholesale, so a handler
        // that omits `where` -- or sets it to `undefined` -- is clearing the filter,
        // not declining to change it. Only the absence of a returned object leaves
        // the caller's filter in place.
        // The seeded object is an input convenience, not a filter. If it comes
        // back untouched and still empty, the read has no filter -- turning that
        // into `{}` would make every downstream `if (where)` believe one exists.
        const returnedWhere = beforeOpArgs ? beforeOpArgs.where : params.where;
        const afterBeforeOperation = (
          returnedWhere === seededWhere && Object.keys(seededWhere).length === 0
            ? params.where
            : returnedWhere
        ) as WhereFilter | undefined;

        const beforeReadResult = await this.hookService.hookRegistry.execute(
          "beforeRead",
          this.hookService.buildHookContext({
            collection: params.collectionName,
            operation: "read" as const,
            // Always an object: handlers documented as "modify query parameters"
            // assign onto it in place, and handing them `undefined` would throw on
            // every unfiltered read rather than adding their predicate.
            data: afterBeforeOperation ?? {},
            user: params.user,
            context: params.sharedContext,
            req: params.requestFacts,
          })
        );

        // `undefined` means the hook returned nothing, so the filter is unchanged;
        // `null` is a deliberate return the registry preserves, and it means the
        // hook cleared the filter. Collapsing the two would leave a hook unable to
        // widen a read it had decided should not be narrowed.
        if (beforeReadResult === undefined) return afterBeforeOperation;
        return beforeReadResult ?? undefined;
      }
    );
  }

  /**
   * The detail read's half of {@link resolveReadWhere}: runs `beforeOperation`
   * and `beforeRead` for a read by id and returns the id they settled on.
   *
   * Deliberately the same check-then-enter shape as the list half. A detail
   * read reached from another read's handler must skip its hooks for the same
   * reason a nested list does, and holding both to one shape is what keeps the
   * guard from being applied to one path and not the other.
   */
  private async resolveReadEntryId(params: {
    collectionName: string;
    entryId: string;
    user?: UserContext;
    sharedContext: Record<string, unknown>;
    /** What the core resolved about the request behind this read. */
    requestFacts: ResolvedRequestFacts;
  }): Promise<string> {
    if (CollectionQueryService.readHooksActiveFor(params.collectionName)) {
      return params.entryId;
    }
    return CollectionQueryService.withReadHookScope(
      params.collectionName,
      async () => {
        const beforeOpArgs =
          await this.hookService.hookRegistry.executeBeforeOperation({
            collection: params.collectionName,
            operation: "read",
            args: { id: params.entryId },
            user: params.user
              ? { id: params.user.id, email: params.user.email }
              : undefined,
            context: params.sharedContext,
            req: params.requestFacts,
          });

        // Use the modified id when beforeOperation returned one.
        const resolvedId = beforeOpArgs?.id ?? params.entryId;

        await this.hookService.hookRegistry.execute(
          "beforeRead",
          this.hookService.buildHookContext({
            collection: params.collectionName,
            operation: "read" as const,
            data: { entryId: resolvedId },
            user: params.user,
            context: params.sharedContext,
            req: params.requestFacts,
          })
        );

        return resolvedId;
      }
    );
  }

  /**
   * The coarse collection-level read gate, asked once for every read verb.
   *
   * Returns the refusal envelope to hand straight back, or `null` to continue.
   * Generic in the payload only because the three verbs answer with different
   * shapes; the decision itself is one question and must not become three.
   */
  private denyCollectionRead<T>(params: {
    collectionName: string;
    accessUser?: UserContext;
    /**
     * Present only on the by-id path, which names the row it is judging, so
     * a refusal names that one entry.
     */
    entryId?: string;
    overrideAccess?: boolean;
    routeAuthorized?: boolean;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<CollectionServiceResult<T> | null> {
    return this.accessService.checkCollectionAccess<T>({
      collectionName: params.collectionName,
      operation: "read",
      user: params.accessUser,
      entryId: params.entryId,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      // A scoped API key is judged on its own read grant, so the session
      // super-admin bypass does not apply to a super-admin-owned key here.
      authenticatedScope: params.authenticatedScope,
    });
  }

  /**
   * The coarse collection-level read gate for a read that applies a read
   * rule's filter: a listing, and the counts and aggregates built on the same
   * conditions. As {@link denyCollectionRead}, but a rule's filter is handed
   * back to limit the read to the entries it matches, where that gate
   * refuses it.
   */
  private filteredCollectionRead<T>(params: {
    collectionName: string;
    user?: UserContext;
    overrideAccess?: boolean;
    routeAuthorized?: boolean;
    authenticatedScope?: AuthenticatedScope;
    /**
     * The one entry a read by id names, so a refusal is about that entry and
     * a caller who may not read it is answered as if it were missing.
     */
    entryId?: string;
  }): Promise<
    | { readonly denied: CollectionServiceResult<T> }
    | { readonly denied: null; readonly filter?: RuleFilter }
  > {
    return this.accessService.checkCollectionRead<T>({
      collectionName: params.collectionName,
      // A trusted read is judged for nobody, whoever it names.
      user: params.overrideAccess ? undefined : params.user,
      overrideAccess: params.overrideAccess,
      routeAuthorized: params.routeAuthorized,
      // A scoped API key is judged on its own read grant, as for every read.
      authenticatedScope: params.authenticatedScope,
      entryId: params.entryId,
    });
  }

  /**
   * The languages the collection's read rule refuses each row in, keyed by the row's id, for a
   * read carrying every language's values (`translations: "all"`). Such a read is judged once
   * for the language it reads; here the read gate is asked again with each configured language
   * alone, and where it answers with a filter, that filter is judged on the rows in that
   * language, one query per language for the whole page. A language the gate refuses, or whose
   * filter a row does not match, is refused for that row. Asked before anything is read in
   * those languages beyond the row's own values, so a refused language's field groups are never
   * read (`populateComponentsBesideRows`), and the language is then withheld from every value
   * beside the row (`withholdLanguages`). A trusted read asks no rule and nothing is refused.
   */
  private async languagesTheReadRuleRefuses(params: {
    collectionName: string;
    user?: UserContext;
    overrideAccess?: boolean;
    routeAuthorized?: boolean;
    authenticatedScope?: AuthenticatedScope;
    translations: "all" | undefined;
    rows: Record<string, unknown>[];
    schema: DynamicSchema & { id: SQLWrapper };
    companion: CompanionSchema | null | undefined;
    statusFilterValues: readonly string[] | null | undefined;
  }): Promise<Map<string, ReadonlySet<string>>> {
    const refused = new Map<string, Set<string>>();
    if (params.overrideAccess === true || params.translations !== "all") {
      return refused;
    }
    const ids = params.rows
      .map(row => row.id)
      .filter(
        (id): id is string | number =>
          typeof id === "string" || typeof id === "number"
      );
    for (const { code: locale } of this.localization?.locales ?? []) {
      const access = await withRuleLanguage({ locale, locales: [locale] }, () =>
        this.filteredCollectionRead<unknown>({
          collectionName: params.collectionName,
          user: params.user,
          overrideAccess: params.overrideAccess,
          // Never attested by the route here: a route admits the read for the
          // language it asked, and each other language's rule is asked anew.
          routeAuthorized: false,
          authenticatedScope: params.authenticatedScope,
        })
      );
      let admitted: ReadonlySet<unknown> | "every";
      if (access.denied) {
        admitted = new Set();
      } else if (!access.filter || ids.length === 0) {
        admitted = "every";
      } else {
        const filter = access.filter;
        const condition = await withRuleLanguage(
          { locale, locales: [locale] },
          () =>
            ruleFilterCondition(
              {
                collectionName: params.collectionName,
                filter,
                schema: params.schema,
                localizedCtx: localizedFilterContext(
                  params.companion ?? null,
                  [locale],
                  params.schema,
                  params.statusFilterValues ?? undefined
                ),
              },
              this.filterSources(),
              this.logger
            )
        );
        admitted = condition
          ? new Set(
              (
                await this.db
                  .select({ id: params.schema.id })
                  .from(params.schema)
                  .where(and(inArray(params.schema.id, ids), condition))
              ).map((row: { id: unknown }) => row.id)
            )
          : "every";
      }
      if (admitted === "every") continue;
      for (const id of ids) {
        if (admitted.has(id)) continue;
        const key = String(id);
        const languages = refused.get(key) ?? new Set<string>();
        languages.add(locale);
        refused.set(key, languages);
      }
    }
    return refused;
  }

  /**
   * In which lifecycle state this caller may see rows.
   *
   * One answer for every read path — a listing, its total, and a read by id
   * all narrow by the Draft/Published filter, and it refuses by returning
   * fewer rows rather than by raising, so the by-id path reports a row it may
   * not see as a 404 rather than confirming it exists with a 403. Whether the
   * caller may read the collection at all is the coarse gate's question,
   * decided for the whole collection before any of this runs; nothing narrows
   * per row any more.
   *
   * The loaded collection comes back with it because every caller needs it
   * next and re-reading it is a second metadata round trip.
   */
  private async resolveRowScope(params: {
    collectionName: string;
    overrideAccess?: boolean;
    status?: StatusOption;
    /** The user access is judged for; absent for a visitor's read. */
    accessUser?: UserContext;
  }): Promise<{
    statusFilter: ReturnType<typeof resolveStatusFilter>;
    collection: unknown;
  }> {
    // `resolveStatusFilter` returns null when the collection has no status
    // column, the caller is trusted with no explicit choice, or explicit was
    // 'all'. Callers guard on `schema.status` before using the value, so a
    // collection with status disabled is never filtered on a missing column.
    const collection = await this.collectionService.getCollection(
      params.collectionName
    );
    const statusFilter = resolveStatusFilter({
      collectionHasStatus: (collection as { status?: boolean }).status === true,
      overrideAccess: params.overrideAccess === true,
      explicit: params.status,
      publishedOnly: readsAsVisitor({
        overrideAccess: params.overrideAccess,
        user: params.accessUser,
      }),
    });

    return { statusFilter, collection };
  }

  /**
   * The free-text search predicate, or `undefined` when the request has none.
   *
   * Returns an UNSATISFIABLE predicate rather than nothing when every
   * searchable field carries a read rule this caller fails: adding no condition
   * would match every otherwise-visible row, which is the opposite of a
   * narrowed search and a worse answer than the leak the narrowing closes.
   */
  private async resolveSearchCondition(params: {
    collectionName: string;
    search?: string;
    overrideAccess?: boolean;
    enforceFieldAccess?: boolean;
    /** Whose field read rules narrow the searched fields. */
    user?: UserContext;
    authenticatedScope?: AuthenticatedScope;
    schema: DynamicSchema;
    localizedCtx: LocalizedQueryContext | null;
  }): Promise<ReturnType<typeof and> | undefined> {
    if (!params.search) return undefined;

    const collectionMeta = await this.collectionService.getCollection(
      params.collectionName
    );
    if (params.search.trim().length < getMinSearchLength(collectionMeta)) {
      return undefined;
    }

    // Narrowed, not refused: the caller never named a column, so dropping the
    // ones they may not read answers what they asked. Leaving them in lets
    // `search=<guess>` probe a hidden value through which rows come back.
    const searchableFields = await this.searchableFieldsFor(
      params.collectionName,
      collectionMeta,
      fieldTrustOf(params),
      params
    );
    if (searchableFields.length === 0) return sql`1 = 0`;

    // localizedCtx routes localized searchable fields to a companion EXISTS
    // instead of dropping them.
    return this.buildSearchCondition(
      params.schema,
      searchableFields,
      params.search,
      params.localizedCtx
    );
  }

  /**
   * The caller's own filter, as SQL — component predicates first, then whatever
   * remains of the plain `where`.
   *
   * Component paths (`seo.metaTitle`) become EXISTS subqueries against the
   * `comp_` tables, so they are lifted out before the generic where-builder,
   * which has no way to express them and would otherwise drop them silently.
   * The component table names and discriminator columns are returned as well as
   * used: the list path resolves them here and hands them to its own count, so
   * one request costs one registry lookup rather than two.
   */
  private async resolveFilterConditions(params: {
    collectionName: string;
    /** The filter with the language and geo keys already removed. */
    where: WhereFilter | undefined;
    schema: DynamicSchema;
    localizedCtx: LocalizedQueryContext | null;
    resolvedComponentTables?: Map<string, string>;
    resolvedComponentTypeColumns?: Map<string, string>;
  }): Promise<{
    conditions: SQLWrapper[];
    componentTables: Map<string, string>;
    componentTypeColumns: Map<string, string>;
  }> {
    // Built by the one filter builder every reader of a collection's entries
    // shares, so this filter matches here the rows it matches anywhere else.
    const prepared = await prepareFilterCondition(
      {
        collectionName: params.collectionName,
        filter: params.where,
        resolvedComponentTables: params.resolvedComponentTables,
        resolvedComponentTypeColumns: params.resolvedComponentTypeColumns,
      },
      this.filterSources()
    );
    const condition = prepared.condition(params.schema, params.localizedCtx);
    return {
      conditions: condition ? [condition] : [],
      componentTables: prepared.componentTables,
      componentTypeColumns: prepared.componentTypeColumns,
    };
  }

  /**
   * Whether a signed-in caller may edit `entryId`, which a held edit is shown
   * only to: the update gate's answer and, where the update rule answers a
   * filter, whether the entry's live row matches it, as the save that held
   * the edit was matched.
   */
  private async mayEditEntry(
    params: {
      collectionName: string;
      entryId: string;
      user: UserContext;
      overrideAccess?: boolean;
      authenticatedScope?: AuthenticatedScope;
    },
    schema: DynamicSchema & { id: SQLWrapper },
    localizedCtx: LocalizedQueryContext | null
  ): Promise<boolean> {
    const update = await this.accessService.checkCollectionWrite({
      ...params,
      operation: "update",
      // The route attested a read, never an update, so the update grant is
      // checked rather than assumed from `routeAuthorized`.
      routeAuthorized: false,
    });
    if (update.denied) return false;
    if (!update.filter) return true;
    const prepared = await prepareRuleFilter(
      {
        collectionName: params.collectionName,
        filter: update.filter,
        action: "update",
      },
      this.filterSources(),
      this.logger
    );
    const condition = prepared.condition(schema, localizedCtx);
    const idCondition = eq(schema.id, params.entryId);
    const [row] = await this.db
      .select({ id: schema.id })
      .from(schema)
      .where(condition ? and(idCondition, condition) : idCondition)
      .limit(1);
    return row !== undefined;
  }

  /** Where the filter builder reads its facts about a collection. */
  private filterSources(): FilterConditionSources {
    const fieldGroups = this.fieldGroupDataService;
    return {
      getCollection: name => this.collectionService.getCollection(name),
      adapter: this.adapter,
      ...(fieldGroups
        ? {
            getComponentTableName: slug =>
              fieldGroups.getComponentTableName(slug),
          }
        : {}),
    };
  }

  /**
   * Turn a settled read request into the SQL conditions that answer it.
   *
   * `listEntries` and `countEntries` are one read: the list asks this service
   * for its own total, and a total taken under a different predicate than the
   * rows describes rows the page correctly withheld. They were two copies of
   * this sequence, kept in step by forwarding fourteen parameters from one to
   * the other, and every one of those forwards was added after the copies had
   * already come apart — a trusted reader whose drafts were listed and not
   * counted, a scoped key shown the unscoped total beside filtered rows, a
   * component-filtered page whose total counted the rows it excluded.
   *
   * So the predicate is built once and both queries are built from it. The
   * order is load-bearing and is the reason this is one method rather than
   * several: the status filter is resolved BEFORE the localized context, so
   * per-locale EXISTS checks constrain by the same status; the `_translated`
   * key is stripped BEFORE the geo and component extractors, which drop object
   * keys they do not recognize.
   */
  // Flagged on CRAP only (cyclomatic 11, cognitive 10 are both under their
  // thresholds); CRAP multiplies complexity by MISSING coverage, and the
  // coverage term here is estimated rather than measured. Every read in
  // collection-query.test.ts and collection-read-access-parity.test.ts reaches
  // this method, and three separate mutations of it were confirmed to turn
  // tests red: dropping the access predicate (4 red), dropping the status
  // filter, and dropping the search condition.
  //
  // The sequence is not new code. It was written TWICE — inline in
  // `listEntries` (cyclomatic 87, critical) and again in `countEntries` (44,
  // critical) — and the two had already drifted apart repeatedly. Holding it in
  // one method is what took those two to 46 and 14, and the whole file from 256
  // cyclomatic to 213.
  // fallow-ignore-next-line complexity
  private async resolveReadConditions(params: {
    collectionName: string;
    /** The filter the read hooks settled on, not the caller's raw one. */
    where: WhereFilter | undefined;
    search?: string;
    status?: StatusOption;
    overrideAccess?: boolean;
    enforceFieldAccess?: boolean;
    /** The user access is judged for — absent when the read is trusted. */
    accessUser?: UserContext;
    /**
     * The user field read rules are judged for. Unlike `accessUser`, it is
     * kept on a trusted read that still enforces field access, whose fields
     * are hidden from exactly this caller.
     */
    user?: UserContext;
    authenticatedScope?: AuthenticatedScope;
    /** The key behind `authenticatedScope`, for `_waitingForMe` alone. */
    apiKeyId?: string;
    schema: DynamicSchema;
    companion: CompanionSchema | null;
    localeChain: string[] | null;
    /**
     * Whether to pull geo operators out of the filter.
     *
     * They are evaluated in memory over rows already fetched, so only a read
     * that HAS rows can apply them. A count has none, and refuses a geo filter
     * before reaching here rather than answering a total that ignores it.
     */
    extractGeo: boolean;
    /**
     * The instant this read resolves a due release against.
     *
     * Taken from the caller rather than read here, because the rows and the
     * total beside them are two calls into this method and a release becoming
     * due between them would let one response carry pre-release rows next to a
     * post-release count.
     */
    releaseNow: Date;
    /**
     * The language filter, when the caller already stripped `_translated` from
     * the filter it forwarded. Otherwise it is taken from `where` here.
     */
    translationFilter?: TranslationStatusFilter;
    /**
     * The translation queue's condition. Only ever given here: no filter
     * carries it, so unlike `translationFilter` it is never taken from `where`.
     */
    translationQueueFilter?: TranslationQueueWorkFilter;
    /**
     * The workflow conditions, when the caller already stripped
     * `_pendingChange` and `_inRelease` from the filter it forwarded, as
     * `translationFilter` is. Otherwise they are taken from `where` here.
     */
    workflowFilter?: WorkflowFilter;
    /** Component resolutions already made for this same request. */
    resolvedComponentTables?: Map<string, string>;
    resolvedComponentTypeColumns?: Map<string, string>;
    /**
     * The filter the caller's read rule answered, which limits the read to
     * the entries it matches. A condition of its own, added after the read
     * hooks settled `where`, so no hook can drop it, and not judged by the
     * hidden-field check: it is the rule author's predicate, not the
     * caller's.
     */
    ruleFilter?: RuleFilter;
  }): Promise<{
    /** The accumulated WHERE terms, in the order they were added. */
    conditions: SQLWrapper[];
    localizedCtx: LocalizedQueryContext | null;
    statusFilter: ReturnType<typeof resolveStatusFilter>;
    /** Geo operators to apply in memory; always empty when `extractGeo` is false. */
    geoFilters: ReturnType<typeof extractGeoFilters>["geoFilters"];
    /** The filter with the language and geo keys removed, for a caller that forwards it. */
    whereAfterGeo: WhereFilter | undefined;
    componentTables: Map<string, string>;
    componentTypeColumns: Map<string, string>;
    translationFilter: TranslationStatusFilter | null;
    /**
     * The translation queue's filter in effect, for a caller that forwards it
     * to the count, as `translationFilter` is.
     */
    translationQueueFilter: TranslationQueueWorkFilter | null;
    /** The workflow conditions in effect, for a caller that forwards them. */
    workflowFilter: WorkflowFilter | null;
  }> {
    const conditions: SQLWrapper[] = [];
    const { schema, companion, localeChain } = params;

    // Row scope: the Draft/Published filter, resolved here so it is judged
    // against the same request as everything else.
    const { statusFilter } = await this.resolveRowScope({
      collectionName: params.collectionName,
      overrideAccess: params.overrideAccess,
      status: params.status,
      accessUser: params.accessUser,
    });
    // The lifecycle predicate: the resolved status set, widened by whatever a
    // due release has made public as of this read's instant. Built here rather
    // than at each call site so the rows and the total beside them cannot
    // disagree about which documents a release has revealed.
    const decisions = await this.releaseDecisions(
      params.collectionName,
      statusFilter,
      params.releaseNow
    );
    const releaseCondition = statusCondition({
      filter: statusFilter,
      statusColumn: schema.status,
      idColumn: schema.id,
      decisions,
    });
    if (releaseCondition) conditions.push(releaseCondition);
    // In the requested language too, by the same public states and the same
    // due releases, so the two bounds cannot disagree about a document. Only
    // once the translations table is there: before its migration a document's
    // one status is the only publication there is, and the read keeps its
    // main-table values rather than querying a table that does not exist.
    const inLanguage = publishedInLanguageCondition({
      companion:
        companion &&
        (await resolveCompanionSchemaReadiness(this.adapter, companion)) ===
          "ready"
          ? companion
          : null,
      statusFilter,
      revealed: decisions.reveal,
      localeChain,
      mainIdColumn: schema.id,
    });
    if (inLanguage) conditions.push(inLanguage);

    // AFTER the status filter, so localized where/search EXISTS checks
    // constrain by the per-locale status too — a published read must not match
    // a draft translation.
    const localizedCtx = localizedFilterContext(
      companion,
      localeChain,
      schema,
      statusFilter?.values
    );

    const searchCondition = await this.resolveSearchCondition({
      collectionName: params.collectionName,
      search: params.search,
      overrideAccess: params.overrideAccess,
      enforceFieldAccess: params.enforceFieldAccess,
      user: params.user,
      authenticatedScope: params.authenticatedScope,
      schema,
      localizedCtx,
    });
    if (searchCondition) conditions.push(searchCondition);

    // The `_translated` language filter comes out FIRST: the geo and component
    // extractors below drop object-valued keys they do not recognize, so it has
    // to be removed before them and turned into a companion EXISTS/NOT EXISTS.
    //
    // Applied whether or not a `where` survives it. When it is the ONLY filter
    // the caller forwards `where: undefined` with the key already stripped and
    // passes the filter itself, and applying it only alongside a `where` would
    // over-count exactly then.
    const extracted = this.extractTranslationStatusFilter(params.where);
    const translationFilter = params.translationFilter ?? extracted.filter;
    if (translationFilter) {
      const translationCondition =
        await this.buildTranslationStatusFilterCondition(
          params.collectionName,
          translationFilter,
          schema.id,
          companion,
          statusFilter,
          decisions.reveal
        );
      if (translationCondition) conditions.push(translationCondition);
    }

    // The translation queue's condition, a condition on the companion table
    // like the language filter. It arrives only as its own parameter, never in
    // `where`: the queue's per-field predicate is not a filter a caller may
    // write. A localized collection without a companion contributes no
    // condition — a collection marked localized but holding no translatable
    // field has no companion to ask — and a filter that narrows nothing would
    // answer EVERYTHING as queue work, so absent means absent rather than
    // skipped.
    const translationQueueFilter = params.translationQueueFilter;
    if (translationQueueFilter && companion) {
      const queueCondition = await this.translationQueueCondition(
        companion,
        schema.id,
        {
          collectionName: params.collectionName,
          filter: translationQueueFilter,
        }
      );
      if (queueCondition) conditions.push(queueCondition);
    }

    // The workflow keys (`_pendingChange`, `_inRelease`) come out next, for the
    // language filter's reason: each is a condition on another table, and the
    // extractors below would drop or refuse a key they do not recognize. A
    // value that cannot be read is refused rather than dropped, which would
    // answer a wider question than the caller asked.
    const workflowRead = extractWorkflowFilter(extracted.cleanedWhere);
    refuseFilterProblems(workflowRead.problems);
    const whereAfterWorkflow = workflowRead.cleanedWhere as
      | WhereFilter
      | undefined;
    const workflowFilter = params.workflowFilter ?? workflowRead.filter;
    if (workflowFilter) {
      conditions.push(
        ...(await this.workflowConditions({
          collectionName: params.collectionName,
          filter: workflowFilter,
          idColumn: schema.id,
          statusColumn: schema.status,
          now: params.releaseNow,
          overrideAccess: params.overrideAccess,
          accessUser: params.accessUser,
          authenticatedScope: params.authenticatedScope,
          apiKeyId: params.apiKeyId,
        }))
      );
    }

    // Geo operators cannot be translated to SQL across dialects, so a path with
    // rows lifts them out and applies them in memory.
    const { geoFilters, cleanedWhere: whereAfterGeo } = params.extractGeo
      ? extractGeoFilters(whereAfterWorkflow)
      : { geoFilters: [], cleanedWhere: whereAfterWorkflow };

    const filter = await this.resolveFilterConditions({
      collectionName: params.collectionName,
      where: whereAfterGeo,
      schema,
      localizedCtx,
      resolvedComponentTables: params.resolvedComponentTables,
      resolvedComponentTypeColumns: params.resolvedComponentTypeColumns,
    });
    conditions.push(...filter.conditions);
    const { componentTables, componentTypeColumns } = filter;
    if (params.ruleFilter) {
      const limited = await ruleFilterCondition(
        {
          collectionName: params.collectionName,
          filter: params.ruleFilter,
          schema,
          localizedCtx,
        },
        this.filterSources(),
        this.logger
      );
      if (limited) conditions.push(limited);
    }

    return {
      conditions,
      localizedCtx,
      statusFilter,
      geoFilters,
      whereAfterGeo,
      componentTables,
      componentTypeColumns,
      translationFilter: translationFilter ?? null,
      translationQueueFilter: translationQueueFilter ?? null,
      workflowFilter: workflowFilter ?? null,
    };
  }

  /**
   * The conditions a workflow filter adds to a read of one collection.
   *
   * `_inRelease` is refused, in exactly the words an unknown condition is, to
   * a caller who may not read releases: the rows it keeps say which documents a
   * release will publish and, with a bound, when, and refusing it any other way
   * would tell that caller something the release list withholds from them.
   * Judged before any condition is built, on every read that carries it,
   * whatever the read's other rights.
   */
  private async workflowConditions(params: {
    collectionName: string;
    filter: WorkflowFilter;
    idColumn: SQLWrapper | undefined;
    /** The lifecycle column, which a part's stage reads its liveness from. */
    statusColumn?: SQLWrapper;
    now: Date;
    overrideAccess?: boolean;
    accessUser?: UserContext;
    authenticatedScope?: AuthenticatedScope;
    apiKeyId?: string;
  }): Promise<SQL[]> {
    const { filter, idColumn } = params;
    if (filter.inRelease !== null) {
      await this.refuseReleaseFilterUnlessReadable(params);
    }
    if (idColumn === undefined) {
      // Every collection table has an id; one without could not be correlated
      // with, and a condition that ignored it would keep every row.
      throw NextlyError.internal({
        logContext: {
          reason: "workflow-filter-without-id-column",
          collectionName: params.collectionName,
        },
      });
    }
    const dialect = this.groupDialect();
    // The languages this read's access rules were judged for: the language it
    // reads and its fallback chain, or every language where it reads them all.
    // A draft or release member in any other language is withheld from this
    // read, so it must not keep a row either. A trusted read judged nobody, and
    // a site with no languages has only unlocalized rows, so both consider
    // every language.
    const locales = this.judgedLocales(params.overrideAccess);
    const conditions: SQL[] = [];
    if (filter.pendingChange) {
      conditions.push(
        pendingChangeCondition({
          dialect,
          collectionName: params.collectionName,
          entryId: idColumn,
          locales,
        })
      );
    }
    if (filter.strandedStage === true) {
      conditions.push(
        strandedStageCondition({
          dialect,
          collectionName: params.collectionName,
          entryId: idColumn,
          locales,
        })
      );
    }
    if (filter.assignedToMe === true) {
      conditions.push(
        assignedToCondition({
          dialect,
          collectionName: params.collectionName,
          entryId: idColumn,
          locales,
          holders: await this.readerHolders(params),
        })
      );
    }
    if (filter.waitingForMe === true) {
      const waiting = await this.waitingFor(filter, {
        collectionName: params.collectionName,
        overrideAccess: params.overrideAccess,
        accessUser: params.accessUser,
        authenticatedScope: params.authenticatedScope,
        apiKeyId: params.apiKeyId,
      });
      conditions.push(idsCondition(idColumn, waiting.ids));
    }
    if (filter.stage !== undefined) {
      conditions.push(
        await this.stageFilterCondition({
          collectionName: params.collectionName,
          stage: filter.stage,
          idColumn,
          statusColumn: params.statusColumn,
          now: params.now,
          locales,
        })
      );
    }
    if (filter.changedSinceApproved === true) {
      conditions.push(
        changedSinceApprovedCondition({
          dialect,
          collectionName: params.collectionName,
          entryId: idColumn,
          locales,
        })
      );
    }
    if (filter.inRelease !== null) {
      conditions.push(
        inReleaseCondition({
          dialect,
          collectionName: params.collectionName,
          entryId: idColumn,
          now: params.now,
          scheduledBefore: filter.inRelease.scheduledBefore,
          locales,
        })
      );
    }
    return conditions;
  }

  /**
   * The languages this read's access rules were judged for: the language it
   * reads and its fallback chain, or every language where it reads them all.
   * A part in any other language is withheld from this read. A trusted read
   * judged nobody, and a site with no languages has only unlocalized rows, so
   * both consider every language (`null`).
   */
  private judgedLocales(
    overrideAccess: boolean | undefined
  ): readonly string[] | null {
    const ruleLocales = currentRuleLanguage().locales;
    return overrideAccess === true || ruleLocales.length === 0
      ? null
      : ruleLocales;
  }

  /**
   * Each row's review state under `_review`, for a read that asks for it
   * (`reviewState`), as the document's own review read places each part:
   * read for the page at once (`rowReviewStatesOf`), among the parts the read
   * may see. Only for a trusted read or a reader the read names: a visitor's
   * rows carry no review key at all, nor do the rows of a collection no
   * workflow holds.
   */
  private async attachReviewStates(
    rows: Record<string, unknown>[],
    params: {
      collectionName: string;
      overrideAccess?: boolean;
      accessUser?: UserContext;
    }
  ): Promise<void> {
    if (params.overrideAccess !== true && !params.accessUser) return;
    // Loaded when asked: the workflows domain reaches the services this module is read by.
    const { rowReviewStatesOf } = await import(
      "../../workflows/row-review-states"
    );
    const ids = rows
      .map(row => row.id)
      .filter((id): id is string | number => id !== undefined && id !== null)
      .map(String);
    const reviews = await rowReviewStatesOf(
      this.adapter,
      params.collectionName,
      ids,
      this.judgedLocales(params.overrideAccess)
    );
    for (const row of rows) {
      const parts = reviews.get(String(row.id));
      if (parts) row._review = { parts };
    }
  }

  /**
   * The documents of a collection with a part waiting for this read's caller,
   * by the waiting list's own read (`waitingEntryIds`), read once per filter:
   * a list's rows and the count beside them carry the same filter object, so
   * both keep the same documents. A trusted read stands for no one, and a
   * key's scope that names no key builds no caller: both keep nothing.
   */
  private waitingFor(
    filter: WorkflowFilter,
    params: {
      collectionName: string;
      overrideAccess?: boolean;
      accessUser?: UserContext;
      authenticatedScope?: AuthenticatedScope;
      apiKeyId?: string;
    }
  ): Promise<{ ids: string[]; capped: boolean }> {
    const known = this.waitingReads.get(filter);
    if (known) return known;
    const read = (async () => {
      const user = params.accessUser;
      const userId = user?.id;
      if (
        params.overrideAccess === true ||
        !user ||
        typeof userId !== "string" ||
        userId === ""
      ) {
        return { ids: [], capped: false };
      }
      const scope = keyScopeOf(params.authenticatedScope);
      const keyId = params.apiKeyId;
      if (scope !== undefined && !keyId) {
        return { ids: [], capped: false };
      }
      // Loaded when asked: the workflows API reaches the services this module is read by.
      const { waitingEntryIds } = await import("../../../api/workflows");
      return waitingEntryIds(
        scope === undefined || !keyId
          ? // A person, a session's request included: judged as the person, as the waiting
            // list's own route judges them.
            { user, scope: undefined, caller: { kind: "user", userId } }
          : { user, scope, caller: { kind: "key", keyId, userId, scope } },
        params.collectionName,
        WAITING_FILTER_CAP
      );
    })();
    this.waitingReads.set(filter, read);
    return read;
  }

  /**
   * Whether the waiting read behind `filter`, if it carries `_waitingForMe`,
   * stopped before reading everything, so a list's total is a floor.
   */
  private async waitingCapped(filter: WorkflowFilter | null): Promise<boolean> {
    if (filter?.waitingForMe !== true) return false;
    return (await this.waitingReads.get(filter))?.capped === true;
  }

  /**
   * `_stage`'s condition: each part's stage as a step reads it, its liveness
   * decided by the versions domain's one condition over the inputs read here
   * once for the whole list (the due releases of the scope and its translation
   * rows). A collection gone from the registry keeps nothing.
   */
  private async stageFilterCondition(params: {
    collectionName: string;
    stage: string;
    idColumn: SQLWrapper;
    statusColumn: SQLWrapper | undefined;
    now: Date;
    locales: readonly string[] | null;
  }): Promise<SQL> {
    const { entityOf } = await import("../../workflows/implicit-stage");
    const { partLivenessInputs } = await import("../../versions/part-liveness");
    const { stageCondition } = await import("../../workflows/stage-condition");
    const entity = await entityOf({
      scopeKind: "collection",
      scopeSlug: params.collectionName,
    });
    if (entity === null) return sql`1 = 0`;
    const localization = this.localization;
    return stageCondition({
      dialect: this.groupDialect(),
      collectionName: params.collectionName,
      entryId: params.idColumn,
      status: params.statusColumn,
      stage: params.stage,
      locales: params.locales,
      localized: entity.localized === true,
      configuredLocales: (localization?.locales ?? []).map(l => l.code),
      defaultLocale: localization?.defaultLocale ?? null,
      liveness: await partLivenessInputs({
        adapter: this.adapter,
        scopeKind: "collection",
        entity,
        withLanguages: entity.localized === true,
        now: params.now,
      }),
    });
  }

  /**
   * The people and roles the reader stands for when work is assigned (`holdersOf`): a person as
   * themselves and their roles, a key as its roles alone. A trusted read stands for no one, so
   * "assigned to me" keeps nothing on it.
   */
  private async readerHolders(params: {
    overrideAccess?: boolean;
    accessUser?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<ReviewAssignee[]> {
    const userId = params.accessUser?.id;
    if (
      params.overrideAccess === true ||
      typeof userId !== "string" ||
      userId === ""
    ) {
      return [];
    }
    // Loaded when asked: the workflow holders read the role services, which reach this module.
    const { holdersOf } = await import("../../workflows/holders");
    const keyScope = keyScopeOf(params.authenticatedScope);
    return holdersOf(
      this.adapter,
      keyScope === undefined
        ? { kind: "user", userId }
        : { kind: "key", userId, scope: keyScope }
    );
  }

  /**
   * Refuse a caller's filter carrying `_inRelease`, in exactly the words an
   * unknown condition gets, unless the caller may read releases.
   *
   * A precondition, judged on what the CALLER sent, before any read or write
   * that filter selects for: a list and a count judge it before their read
   * hooks, and a bulk write by query judges it before its trusted enumeration.
   * One method for every door, so a filter refused on a list is refused on a
   * bulk write by the same decision.
   */
  async assertReleaseFilterReadable(params: {
    where?: unknown;
    overrideAccess?: boolean;
    user?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<void> {
    if (
      !isPlainObject(params.where) ||
      !Object.prototype.hasOwnProperty.call(params.where, IN_RELEASE_KEY)
    ) {
      return;
    }
    await this.refuseReleaseFilterUnlessReadable({
      overrideAccess: params.overrideAccess,
      accessUser: params.overrideAccess ? undefined : params.user,
      authenticatedScope: params.authenticatedScope,
    });
  }

  /**
   * Refuse a by-query WRITE's workflow conditions from a caller who may not
   * read this collection, then judge `_inRelease` as every read does.
   *
   * A write by query finds its rows with a trusted read, so nothing on that
   * path asks whether the caller may read them. A field condition is held to
   * the caller's field rules beside this; a workflow condition reads another
   * table instead: which entries hold unpublished drafts, which documents a
   * release holds. A caller allowed to update or delete but not to read would
   * otherwise select exactly those entries and learn them from the rows the
   * write reached. Both facts are readable only to someone who may read the
   * documents, so the decision is the collection's own read gate, the one a
   * list asks, refused in the words an unknown condition gets.
   */
  async assertWorkflowFilterReadable(params: {
    collectionName: string;
    where?: unknown;
    overrideAccess?: boolean;
    user?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<void> {
    if (!isPlainObject(params.where)) return;
    const where = params.where;
    const used = [
      PENDING_CHANGE_KEY,
      IN_RELEASE_KEY,
      STRANDED_STAGE_KEY,
      ASSIGNED_TO_ME_KEY,
      CHANGED_SINCE_APPROVED_KEY,
      STAGE_KEY,
      WAITING_FOR_ME_KEY,
    ].find(key => Object.prototype.hasOwnProperty.call(where, key));
    if (used === undefined) return;
    const denied = await this.denyCollectionRead({
      collectionName: params.collectionName,
      accessUser: params.overrideAccess ? undefined : params.user,
      overrideAccess: params.overrideAccess,
      authenticatedScope: params.authenticatedScope,
    });
    if (denied !== null) {
      refuseFilterProblems([unknownFieldProblem(`where.${used}`, used)]);
    }
    await this.assertReleaseFilterReadable(params);
  }

  /**
   * Refuse a release condition, in exactly the words an unknown condition
   * gets, unless this read's caller may read releases.
   */
  private async refuseReleaseFilterUnlessReadable(caller: {
    overrideAccess?: boolean;
    accessUser?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<void> {
    if (await this.mayReadReleases(caller)) return;
    refuseFilterProblems([
      unknownFieldProblem(`where.${IN_RELEASE_KEY}`, IN_RELEASE_KEY),
    ]);
  }

  /**
   * Whether this read's caller may read releases, asked of the releases
   * service, which owns that decision (`callerMayReadReleases`): without it,
   * a filter on release contents is refused rather than run unjudged.
   */
  private mayReadReleases(params: {
    overrideAccess?: boolean;
    accessUser?: UserContext;
    authenticatedScope?: AuthenticatedScope;
  }): Promise<boolean> {
    return callerMayReadReleases({
      overrideAccess: params.overrideAccess,
      user: params.accessUser,
      authenticatedScope: params.authenticatedScope,
    });
  }

  /**
   * Remove the values that never leave the server: password hashes, and the
   * owner column holding the creator's stable user id.
   *
   * One call rather than two decisions at each point, because the two are not
   * independent — every place that has a reason to clear one has the same
   * reason to clear the other, and the pipeline below runs it three times. The
   * owner strip is unconditional while the password strip is not: a collection
   * without a password field has no hash to clear, but every collection carries
   * `created_by`, and a document readable by non-creators must not disclose it.
   */
  private redactServerOnlyFields(
    rows: Record<string, unknown>[],
    fields: FieldDefinition[],
    /** The SQL table the rows came from, for its contributed columns. */
    tableName: string,
    /** Where the password strip follows field groups held inline. */
    reach: FieldGroupReach
  ): void {
    const clearsPasswords = reachesPasswordField(fields, reach);
    for (const row of rows) {
      if (clearsPasswords) stripPasswordFieldValues(row, fields, reach);
      stripServerOnlyColumns(row, tableName);
    }
  }

  /**
   * Run the read-response pipeline over assembled rows: redact, hook, redact
   * again, project, transform.
   *
   * The ORDER is the security contract, and it is why this is one method rather
   * than a shape each read path arranges for itself. Every step is placed
   * against a specific way a value escapes:
   *
   * 1. password hashes and the owner column go BEFORE any hook, so no hook is
   *    handed a value it could copy onto a key the later passes do not watch;
   * 2. JSON columns are decoded before the hooks, which are documented against
   *    the configured value rather than SQLite's storage encoding;
   * 3. related rows run their OWN collection's field hooks and access before
   *    this collection's hooks can observe them, sharing one walk state for the
   *    whole batch — batch expansion hands the same row object to several
   *    parents, so a per-row pass would run a shared row's hooks once per
   *    reference;
   * 4. after each source hook phase (code, stored, field-level) the related
   *    rows are re-sanitized, because a hook can write a denied target field
   *    back onto one, and the root access pass knows only this collection's
   *    schema;
   * 5. field access runs BEFORE the field hooks and AGAIN after, sharing a
   *    redactions store, so a hook cannot read a denied sibling while a
   *    conditional rule still judges against the whole row;
   * 6. selection runs LAST of the sanitizing steps, so every pass above judged
   *    a whole row rather than a projected slice.
   *
   * `listEntries` and `getEntry` each had a copy of this, one looping and one
   * on a single document, and the copies had already drifted: the detail path
   * stripped the owner column after the stored hooks and the list path did not.
   * Both are handed an array here — a detail read is a batch of one — so the
   * order cannot be arranged differently for one of them again.
   */
  // Flagged on CRAP only (cyclomatic 12, cognitive 11 are both under their
  // thresholds); CRAP multiplies complexity by MISSING coverage, and the
  // coverage term here is estimated rather than measured. It is covered on both
  // paths: deleting the final owner-column strip turns two tests red (one for
  // the listing, one for the read by id) and skipping field selection turns a
  // third red.
  //
  // The count resists further splitting for a reason worth stating: the ORDER
  // of these passes is the security contract, and a reader has to be able to
  // see it as one sequence. It replaces two copies of that sequence — inline in
  // `listEntries` (cyclomatic 87) and `getEntry` (64), both critical — which
  // had already diverged on where the owner column is cleared.
  // fallow-ignore-next-line complexity

  /**
   * The translation counters of `rows`, read before their translated content
   * (`languageCountersBeforeContent`); undefined for a collection that keeps
   * no translations or whose table is not there yet.
   */
  private async languageCountersFirst(
    rows: readonly Record<string, unknown>[],
    /** The collection's translation schema; null for one that keeps none. */
    companion: { companionTableName: string } | null | undefined
  ) {
    const table = companion?.companionTableName ?? null;
    return languageCountersBeforeContent(
      this.adapter.getDrizzle<SelectsRows>(),
      {
        dialect: this.dialect,
        languagesTable:
          table !== null && (await isCompanionReady(this.adapter, table))
            ? table
            : null,
        localization: this.localization,
        ids: rows.flatMap(row => (typeof row.id === "string" ? [row.id] : [])),
      }
    );
  }

  private async finalizeReadRows(params: {
    rows: Record<string, unknown>[];
    /**
     * True for a read by id, whose afterRead handlers are handed the DOCUMENT
     * rather than the page. The only per-path difference this method keeps, and
     * it is kept because it is a published contract rather than drift — see the
     * hook section below.
     */
    single?: boolean;
    collectionName: string;
    /**
     * The physical table the rows were read from, resolved by the caller from
     * the same collection record the read used. Handed in rather than rebuilt
     * from `collectionName`: contributed hidden columns are keyed by the
     * physical name, which for a `dbName` collection is not `dc_<slug>`, and a
     * rebuilt name would match none of them and leave them in the response.
     */
    tableName: string;
    fields: FieldDefinition[];
    storedHooks: ReturnType<CollectionHookService["getStoredHooks"]>;
    sharedContext: Record<string, unknown>;
    /**
     * What the hooks may learn about the request that made this read — a
     * visitor or a server. Resolved once by the caller and handed to every hook
     * phase here, so the `afterRead` phases see the same facts the `beforeRead`
     * phases did.
     */
    requestFacts: ResolvedRequestFacts;
    user?: UserContext;
    fieldAccessUser?: UserContext;
    overrideAccess?: boolean;
    enforceFieldAccess?: boolean;
    trusted?: TrustBound;
    authenticatedScope?: AuthenticatedScope;
    select?: Record<string, boolean>;
    richTextFormat?: RichTextOutputFormat;
    richTextStyles?: RichTextStyles;
    locale?: string;
    /**
     * The read carries a grant for this collection, so none of its own
     * afterRead phases runs: code (the `*` globals and every plugin's included),
     * stored, or field-level. What a field's type does to make a value readable
     * still runs, because none of it is a hook: JSON decoding, timestamp
     * casing, server-only redaction, the rich-text format and `select`. A
     * related row's own field hooks run in the relationship walk, which never
     * sees the grant, so the waiver does not travel.
     */
    hooksWaived?: boolean;
    /** The language the version is spelled for, where it is not the read's own. */
    revisionLocale?: string;
    /** Translation counters the read already took (`attachDocumentVersions`). */
    knownLanguages?: {
      revisions: ReadonlyMap<string, ReadonlyMap<string, number>>;
      locales: readonly string[];
    };
  }): Promise<Record<string, unknown>[]> {
    const { rows, collectionName, tableName, fields } = params;
    // Taken before step (1), which removes the counter with every other
    // server-only column.
    const storedRevisions = storedRevisionsOf(rows);
    // The field groups held inline in this collection's containers, whose
    // passwords sit in those containers' values: resolved once for the read.
    // A read of every translation returns each translated field keyed by
    // language, the fields `decodeJsonFieldValues` decodes that way.
    const inline = await passwordReachOf(fields, this.fieldGroupDataService);
    const eachLanguage = keyedByLanguageReach(inline);
    const reach: FieldGroupReach =
      params.locale === EVERY_TRANSLATION ? eachLanguage : inline;

    // (1) Before any afterRead hook — collection, stored, or field-level — so a
    // hook receiving the hash cannot copy it into an allowed property the later
    // redaction does not look at. The final strip below stays as defense in
    // depth.
    this.redactServerOnlyFields(rows, fields, tableName, reach);
    // Every language's values beside each row too, before any hook: a
    // password inside a translated group or repeater is cleared in every
    // language as it is in the row.
    for (const row of rows) {
      const every = valuesBesideRow(row);
      if (every) {
        this.redactServerOnlyFields([every], fields, tableName, eachLanguage);
      }
    }

    // (2) On SQLite these columns come back as strings, and a hook is
    // documented against the configured value.
    decodeJsonFieldValues(rows, fields, params.locale);

    // (3) One state for the whole batch — see the docblock on sharing.
    const nestedState = this.relationshipService.createNestedHookState();
    const nestedAccess = {
      enforceFieldAccess: true,
      fieldAccessUser: params.fieldAccessUser,
      user: params.user,
      overrideAccess: params.overrideAccess,
      // Narrows that bypass per RELATED collection. Absent means unchanged;
      // dropping it here would silently restore the full bypass.
      trusted: assumedBound(params.trusted),
      authenticatedScope: params.authenticatedScope,
    };
    for (const row of rows) {
      await this.relationshipService.applyNestedFieldHooks(
        row,
        collectionName,
        nestedAccess,
        nestedState
      );
    }
    // Once, after the whole batch: the walk already applied field access to each
    // related row before its parent's hooks; this re-applies it (restoring the
    // removed evidence and re-judging the current content) to strip a denied
    // field a parent hook reintroduced, mutated or added, then rebuilds labels
    // from the survivors.
    await this.relationshipService.finalizeRelatedRows(
      nestedState,
      nestedAccess
    );

    // Every language's values beside each row are kept off it while its hooks
    // and its own field rules run, and put back only to be judged language by
    // language below: no hook is handed a value before it is judged, so none
    // can copy a withheld one into a field it may show. Set aside only after
    // the walk above, which answers the related rows inside each language's
    // values by their own collections' field hooks, as it does the row's: those
    // hooks are handed the related row alone, never this row.
    const besideRows = new Map<unknown, unknown>();
    for (const row of rows) {
      if (ALL_LOCALES_KEY in row) {
        besideRows.set(row.id, row[ALL_LOCALES_KEY]);
        delete row[ALL_LOCALES_KEY];
      }
    }

    // What an afterRead handler is handed, and what it may hand back.
    //
    // This is NOT the array-vs-single difference the rest of this method
    // flattens away — it is each read verb's PUBLISHED hook contract. A handler
    // registered on a list receives the page as an array; one on a read by id
    // receives the document, and reads `ctx.data.<field>` off it directly. Give
    // the by-id path a one-element array instead and every such handler sees
    // `undefined` for every field, silently: the hook still runs, still returns,
    // and only the values go missing.
    const toPayload = (rowSet: Record<string, unknown>[]): unknown =>
      params.single ? rowSet[0] : rowSet;
    const toRows = (
      returned: unknown,
      fallback: Record<string, unknown>[]
    ): Record<string, unknown>[] => {
      if (returned === undefined || returned === null) return fallback;
      return params.single
        ? [returned as Record<string, unknown>]
        : (returned as Record<string, unknown>[]);
    };

    // Code-registered afterRead hooks, which may transform the data wholesale.
    const transformed = params.hooksWaived
      ? undefined
      : await this.hookService.hookRegistry.execute(
          "afterRead",
          this.hookService.buildHookContext({
            collection: collectionName,
            operation: "read" as const,
            data: toPayload(rows),
            user: params.user,
            context: params.sharedContext,
            req: params.requestFacts,
          })
        );
    const afterCodeHooks = toRows(transformed, rows);

    // (4) A code hook may have RETURNED a reshaped related row carrying a denied
    // field; sanitize before the stored and field-level hooks run, so one of
    // them cannot read that field and copy it onto an allowed source key the
    // final pass no longer looks at. The authoritative pass is idempotent over
    // the shared walk state, so running it after each source phase is safe.
    await this.relationshipService.reprojectRelatedRows(
      afterCodeHooks,
      collectionName,
      nestedAccess,
      nestedState
    );

    // Stored afterRead hooks (UI-configured).
    const storedAfterResult = params.hooksWaived
      ? { data: undefined }
      : await this.hookService.storedHookExecutor.execute(
          "afterRead",
          params.storedHooks,
          this.hookService.buildPrebuiltHookContext({
            collection: collectionName,
            operation: "read",
            data: toPayload(afterCodeHooks),
            // The signature wants a thenable; `async` on a body with nothing to
            // await only asked for a suppression.
            queryDatabase: () => Promise.resolve(false),
            req: params.requestFacts,
            user: params.user,
            sharedContext: params.sharedContext,
          })
        );
    let finalData = toRows(storedAfterResult.data, afterCodeHooks);

    // Snake_case timestamp columns to their camelCase API form.
    finalData = finalData.map(row => convertTimestampsToCamelCase(row));

    // Defense in depth: re-strip after the hooks, in case one reintroduced a
    // password value under its declared key, or the owner column. The detail
    // path already did both here while the list path did only the password —
    // the stricter of the two is kept, so a field-level hook below cannot
    // observe an owner id on either path.
    this.redactServerOnlyFields(finalData, fields, tableName, reach);

    // A stored hook may likewise have reintroduced a denied related field;
    // sanitize before the field-level hooks read the assembled document.
    await this.relationshipService.reprojectRelatedRows(
      finalData,
      collectionName,
      nestedAccess,
      nestedState
    );

    // (5) Row trust and FIELD trust are separate questions and this read may
    // answer them differently. `overrideAccess` alone means both; a caller that
    // asked for field rules to be enforced keeps its row bypass and gives up
    // only the field one. Computed once, beside the two passes it governs, so
    // they cannot drift apart.
    const skipFieldRules =
      params.enforceFieldAccess === true ? false : params.overrideAccess;
    // The rules on fields inside field groups, which the collection's own pass
    // does not reach: resolved once for the whole read. Both passes, over
    // every row, judge with one grants resolver, so the caller's roles are
    // read once and every rule is handed one authority.
    const fieldGroupPass = skipFieldRules
      ? undefined
      : await liveFieldGroupReadPass(
          fields as FieldConfig[],
          this.fieldGroupDataService
        );
    const fieldGroupCaller = {
      user: params.fieldAccessUser ?? params.user,
      authenticatedScope: params.authenticatedScope,
      // A visitor is handed the Public role the collection gate read.
      grants: callerAccessGrants(
        params.fieldAccessUser ?? params.user,
        params.authenticatedScope,
        undefined,
        this.accessService.fieldRuleVisitor
      ),
    };
    // One row's field pipeline, for the row and for each language's values
    // beside it alike, so a language's value is withheld or reshaped exactly
    // as the row's own would be.
    const finishFields = async (entry: Record<string, unknown>) => {
      const sourceRedactions: ReadAccessRedactions = new WeakMap();
      const target = {
        kind: "collection" as const,
        slug: collectionName,
        entry,
        user: params.fieldAccessUser ?? params.user,
        overrideAccess: skipFieldRules,
        grants: fieldGroupCaller.grants,
      };
      await applyFieldReadAccess(target, sourceRedactions);
      // The field-group pass runs before the field-level hooks, so a hook on
      // an allowed field cannot copy a denied field-group value onto its own,
      // and again after them, so one a hook put back is caught. Its store is
      // its own, so the second run restores what the first removed as
      // evidence, and the collection's second pass can be shown it too.
      const fieldGroupRedactions: ReadAccessRedactions = new WeakMap();
      const rowFieldGroupCaller = {
        ...fieldGroupCaller,
        redactions: fieldGroupRedactions,
      };
      await fieldGroupPass?.(entry, rowFieldGroupCaller);
      if (!params.hooksWaived) {
        await runFieldHooks({
          kind: "collection",
          slug: collectionName,
          phase: "afterRead",
          data: entry,
          operation: "read",
          user: params.user,
        });
      }
      // Judged against the stored field groups, not the instances the first
      // field-group pass cut: a collection rule may read a value inside one.
      await withFieldGroupEvidence(entry, fieldGroupRedactions, () =>
        applyFieldReadAccess(target, sourceRedactions)
      );
      await fieldGroupPass?.(entry, rowFieldGroupCaller);
    };
    for (const row of finalData) {
      // The row as its own pass finds it, before that pass withholds
      // anything, nested values included: each language's rules are judged
      // on the same evidence.
      const evidence = detachedCopy(row);
      await finishFields(row);
      if (besideRows.has(row.id)) {
        row[ALL_LOCALES_KEY] = besideRows.get(row.id);
      }
      // Every language's values beside the row go through the same pipeline,
      // asked in that language: a rule answering by value or by language,
      // and a field hook that masks a value, act on each language's value as
      // they act on the row's.
      await judgeEachLanguage(
        row,
        (inLanguage, locale) =>
          withRuleLanguage({ locale, locales: [locale] }, () =>
            finishFields(inLanguage)
          ),
        evidence
      );
    }

    // Authoritative related-row sanitization over the assembled response, after
    // EVERY source afterRead hook phase above. Before selection, so it judges
    // whole rows with their sibling evidence intact.
    await this.relationshipService.reprojectRelatedRows(
      finalData,
      collectionName,
      nestedAccess,
      nestedState
    );

    // (6) Last of the sanitizing steps.
    if (params.select && Object.keys(params.select).length > 0) {
      // The one meaning of `select`, shared with a Single's read.
      const select = params.select;
      finalData = finalData.map(entry => applyFieldSelection(entry, select));
    }

    if (params.richTextFormat && params.richTextFormat !== "json") {
      // FieldDefinition[] and FieldConfig[] share the structure
      // `transformRichTextFields` reads (name, type, fields).
      const fieldConfig = fields as unknown as Parameters<
        typeof transformRichTextFields
      >[1];
      finalData = finalData.map(row =>
        transformRichTextFields(
          row,
          fieldConfig,
          params.richTextFormat,
          params.richTextStyles
        )
      );
    }

    // Final strip at the response boundary — after every afterRead hook, the
    // field-level ones included, field-level read access and transform — so
    // nothing downstream can re-expose the creator's user id, or a password a
    // field's read hook put back, as a Single's read clears it after its hooks.
    this.redactServerOnlyFields(finalData, fields, tableName, reach);

    // Every language's values beside a row say only what the row says: the
    // fields it kept, each language's value redacted as the row's was.
    for (const row of finalData) {
      narrowToRowFields(row, values => {
        this.redactServerOnlyFields([values], fields, tableName, inline);
        return values;
      });
    }

    // The version, after everything a hook or a selection can do to a row,
    // so neither can drop or forge it.
    attachDocumentVersions(finalData, {
      stored: storedRevisions,
      localization: this.localization,
      locale: params.revisionLocale ?? params.locale,
      known: params.knownLanguages,
    });

    return finalData;
  }

  /**
   * The relationship-expansion bounds for a read by id, asked once for both
   * documents that path can return.
   *
   * `getEntry` expands twice — the live row, and the working draft when the
   * overlay surfaces one — and every option here is a BOUND the relationship
   * service applies to each target it reads: which pass redacts a related row,
   * how far the caller's trust carries per target collection, the language a
   * target's read rule is evaluated in, and the status scope. An option missing
   * from one of the two calls does not fail, it WIDENS that expansion, so the
   * two cannot be kept in step by hand.
   */
  private buildDetailExpansionOptions(
    params: {
      depth?: number;
      fieldAccessUser?: UserContext;
      user?: UserContext;
      overrideAccess?: boolean;
      trusted?: TrustBound;
      authenticatedScope?: AuthenticatedScope;
      status?: StatusOption;
    },
    localeChain: string[] | null,
    caches: ReadExpansionCaches
  ): Parameters<CollectionRelationshipService["expandRelationships"]>[3] {
    return {
      depth: params.depth,
      // The read's caches, shared with the components it populates.
      ...caches,
      // A related row is redacted by its OWN collection's field rules, for this
      // caller, and that pass is deferred until the document is assembled: run
      // earlier it would hide a denied sibling before the rule that masks on it
      // has been evaluated.
      enforceFieldAccess: true,
      fieldAccessUser: params.fieldAccessUser,
      fieldAccessStage: "assembled" as const,
      user: params.user,
      overrideAccess: params.overrideAccess,
      // The bound at this path's TOP-LEVEL expansion. Absent means unchanged,
      // so omitting it leaves the relationship service with no predicate and
      // every target is read fully trusted before the post-assembly pass runs.
      trusted: params.trusted,
      authenticatedScope: params.authenticatedScope,
      // The language a target collection's read rule is evaluated in when its
      // predicate names a localized field.
      locale: localeChain?.[0],
      localeChain: localeChain ?? undefined,
      // Only "read everything" propagates, and only when the caller actually
      // asked for it. Deriving this from the parent having resolved to no
      // filter would unfilter every target behind a status-less collection.
      status: expansionStatusScope({
        status: params.status,
        overrideAccess: params.overrideAccess,
        bounded: narrows(params.trusted),
      }),
    };
  }

  /**
   * The caller a list's or a detail read's components carry to the rows
   * their relationships populate. A component's relationship copies whole
   * rows out of the target collection, which this collection's field rules
   * say nothing about, so the caller travels down to reach the related row's
   * own rules, exactly as it does for direct relationships. Built once for
   * both reads, as {@link buildDetailExpansionOptions} is: an option one of
   * them dropped would widen that read's components without failing.
   */
  private buildComponentReadAccess(
    params: {
      fieldAccessUser?: UserContext;
      user?: UserContext;
      overrideAccess?: boolean;
      trusted?: TrustBound;
      authenticatedScope?: AuthenticatedScope;
      status?: StatusOption;
    },
    localeChain: string[] | null,
    caches: ReadExpansionCaches
  ): RelatedRowReadContext {
    return {
      enforceFieldAccess: true,
      fieldAccessUser: params.fieldAccessUser,
      user: params.user,
      overrideAccess: params.overrideAccess,
      // Narrows that bypass per RELATED collection. Absent means unchanged;
      // dropping it here would silently restore the full bypass.
      trusted: assumedBound(params.trusted),
      authenticatedScope: params.authenticatedScope,
      // The read's caches, so every component row pointing at a target the
      // read already judged resolves its policy and verdict once.
      ...caches,
      // A relationship inside a component points at a collection whose read
      // rule may filter on one of its own localized fields.
      locale: localeChain?.[0],
      localeChain: localeChain ?? undefined,
      // Only "read everything" propagates, and only when the caller actually
      // asked for it. Deriving this from the parent having resolved to no
      // filter would unfilter every target behind a status-less collection.
      status: expansionStatusScope({
        status: params.status,
        overrideAccess: params.overrideAccess,
        bounded: narrows(params.trusted),
      }),
    };
  }

  /**
   * A read of every language (`translations: "all"`): each row's field groups in every language
   * beside it (`_allLocales`), as its own translated fields are there, a language its document is
   * not published in left out as theirs is (`skipByEntry`), and a language the read rule refuses
   * the row in (`refused`, from `languagesTheReadRuleRefuses`) never read: that decision is
   * taken first. The list and a read by id both put them there through this, before their rows
   * are judged language by language. Each language's related rows are judged in that language,
   * with caches of its own.
   */
  private async populateComponentsBesideRows(
    rows: Record<string, unknown>[],
    read: {
      translations: "all" | undefined;
      parentTable: string;
      fields: FieldConfig[];
      depth?: number;
      select?: Record<string, boolean>;
      skipByEntry: Map<string, ReadonlySet<string>> | undefined;
      refused: ReadonlyMap<string, ReadonlySet<string>>;
      caller: Parameters<CollectionQueryService["buildComponentReadAccess"]>[0];
      /** A pending change shown in place of one language's stored values. */
      pending?: { locale: string; values: Record<string, unknown> };
    }
  ): Promise<void> {
    if (!this.fieldGroupDataService || read.translations !== "all") return;
    const { skipByEntry, refused } = read;
    // A row's languages not read: those it is not published in, and those the rule refuses.
    const skipped = (id: string): ReadonlySet<string> | undefined => {
      const unpublished = skipByEntry?.get(id);
      const refusedIn = refused.get(id);
      if (!unpublished || !refusedIn) return unpublished ?? refusedIn;
      return new Set([...unpublished, ...refusedIn]);
    };
    await this.fieldGroupDataService.populateComponentDataBesideEntries({
      entries: rows,
      parentTable: read.parentTable,
      fields: read.fields,
      depth: read.depth,
      select: read.select,
      skipLanguagesOf: skipped,
      accessIn: locale =>
        this.buildComponentReadAccess(
          read.caller,
          [locale],
          readExpansionCaches()
        ),
      pending: read.pending,
    });
  }

  // ============================================================
  // PUBLIC METHODS
  // ============================================================

  /**
   * List entries in a collection with pagination.
   *
   * Returns a paginated response with documents and
   * comprehensive pagination metadata.
   *
   * Applies collection-level access control and expands relationships.
   *
   * Security checks are applied in order:
   * 1. Collection-level access (AccessControlService)
   *
   * @param params - Collection name, user context, pagination, and query options
   * @returns Paginated response with docs array and pagination metadata
   *
   * @example
   * ```typescript
   * const result = await entryService.listEntries({
   *   collectionName: 'posts',
   *   user: { id: 'user-123', role: 'editor' },
   *   page: 2,
   *   limit: 20,
   *   search: 'tutorial',
   * });
   *
   * if (result.success) {
   *   console.log(result.data.docs);        // Entry[]
   *   console.log(result.data.totalDocs);   // Total count
   *   console.log(result.data.page);        // Current page (2)
   *   console.log(result.data.totalPages);  // Total pages
   *   console.log(result.data.hasNextPage); // boolean
   *   console.log(result.data.hasPrevPage); // boolean
   * }
   * ```
   */
  async listEntries(params: {
    collectionName: string;
    user?: UserContext;
    /** Search query to filter entries by searchable fields */
    search?: string;
    /**
     * Count the total no further than this many entries. When more match,
     * the response's `totalDocs` is this number and `totalCapped` is true, and
     * paging forward and back still works: the count reads one row past the
     * end of the page asked for, so whether a next page exists is observed.
     * Counting every row of a very large collection is slow, and a list only
     * needs to say "1000+". Omitted, the total is exact.
     */
    countUpTo?: number;
    /**
     * Page number (1-indexed).
     * @default 1
     */
    page?: number;
    /**
     * Where the read starts, as a count of rows to skip, whether or not that
     * falls on a page boundary. A whole number from 0, and never together
     * with `page`. Ordered by the id when no sort is given, so a position
     * means the same row on every read.
     */
    offset?: number;
    /**
     * What a sort key naming no sortable field does: `"drop"` (the default)
     * warns and sorts by the other keys and the id; `"refuse"` refuses the
     * read, naming every such key, before it runs. A reader serving the
     * public refuses, so an author learns of the key rather than a list
     * quietly changing order.
     */
    unknownSort?: "drop" | "refuse";
    /**
     * Declared paths of the fields this read leaves out of its rows (a Direct
     * API read passing `showHiddenFields: false`). A `where`, `sort` or group
     * key naming one is refused after the collection read gate and before any
     * read hook, since which rows match, their order and the buckets would
     * each reveal the value. Resolved only there, past the gate, so a read
     * the gate refuses never reaches the declarations. Absent or resolving
     * to an empty set, nothing is refused on this ground.
     */
    hiddenFields?: HiddenFieldPaths;
    /**
     * Number of documents per page.
     * Maximum allowed is 500 to prevent abuse.
     * @default 10
     */
    limit?: number;
    /**
     * Depth for relationship population (0-5).
     * - 0: No expansion, return IDs only
     * - 1: Expand immediate relationships
     * - 2+ (default): Expand nested relationships
     * @default 2
     */
    depth?: number;
    /**
     * Select specific fields to include in the response.
     * Format: `{ fieldName: true }` to include fields.
     * The `id` field is always included regardless of selection.
     * Supports dot notation for nested fields (e.g., `{ 'author.name': true }`).
     *
     * @example
     * ```typescript
     * // Select only title and slug
     * { title: true, slug: true }
     *
     * // Select nested field from relationship
     * { title: true, 'author.name': true }
     * ```
     */
    select?: Record<string, boolean>;
    /**
     * Where clause for advanced filtering.
     *
     * Supports all query operators:
     * - equals, not_equals: Exact match
     * - greater_than, greater_than_equal, less_than, less_than_equal: Numeric/date comparison
     * - like, contains: Text search (case-insensitive)
     * - in, not_in: Array membership
     * - exists: Field existence check
     *
     * Also supports compound queries with `and` and `or`.
     *
     * @example
     * ```typescript
     * // Simple equality
     * { status: { equals: 'published' } }
     *
     * // Numeric comparison
     * { price: { greater_than: 100 } }
     *
     * // OR condition
     * { or: [
     *   { status: { equals: 'draft' } },
     *   { status: { equals: 'pending' } }
     * ]}
     *
     * // Complex AND/OR
     * { and: [
     *   { status: { equals: 'published' } },
     *   { or: [
     *     { author: { equals: 'john' } },
     *     { author: { equals: 'jane' } }
     *   ]}
     * ]}
     * ```
     */
    where?: WhereFilter;
    /**
     * Output format for rich text fields.
     * - "json" (default): Return Lexical JSON structure only
     * - "html": Return HTML string only
     * - "both": Return object with both { json, html } properties
     * @default "json"
     */
    richTextFormat?: RichTextOutputFormat;
    /**
     * How rich text HTML is styled: Nextly's inline look (`"default"`), or
     * classes only, for a site's own CSS (`"none"`). Ignored for JSON.
     * @default "default"
     */
    richTextStyles?: RichTextStyles;
    /**
     * Sort order for results.
     * Prefix with `-` for descending.
     *
     * @example
     * ```typescript
     * sort: '-createdAt'  // Sort by createdAt descending
     * sort: 'title'       // Sort by title ascending
     * sort: ['-featured', 'createdAt'] // featured first, then oldest
     * sort: '-featured,createdAt'      // the same, as REST sends it
     * ```
     *
     * Several keys sort in turn, and any tie left is broken by the id,
     * ascending unless a key names `id` itself.
     */
    sort?: string | readonly string[];
    /** When true, bypass all access control checks (collection-level, field permissions) */
    overrideAccess?: boolean;
    /**
     * A write rule's filter the list is narrowed to, matched as the read's
     * own rule filter is. A bulk write lists through a trusted read
     * (`overrideAccess`), which asks no read rule, and this keeps that list to
     * the entries the caller's write rule matches.
     */
    writeRuleFilter?: RuleFilter;
    /**
     * Enforce FIELD-level read rules even on a read that is otherwise trusted.
     *
     * `overrideAccess` governs two different trusts with one boolean — "you may
     * see this row" and "skip every field rule" — and a caller can genuinely
     * need the first without the second. A shared preview link is the case that
     * forced them apart: it must reach a never-published row, which only
     * `overrideAccess` grants, and it must NOT show its recipient fields the
     * person who shared it cannot see, which is what the same flag silently
     * turned off.
     *
     * Absent means today's behaviour exactly — field trust follows row trust —
     * so no existing caller changes. Set it beside a `user`: the rules are
     * evaluated as THAT user, and a trusted read has otherwise dropped its user
     * for row purposes (see `accessUser`), so the two are asked separately on
     * purpose.
     *
     * Relationship expansion has always carried its own copy of this question
     * ({@link RelatedRowReadContext.enforceFieldAccess}); this is the same axis
     * for the top-level rows, which had no way to express it.
     */
    enforceFieldAccess?: boolean;
    /**
     * Whose field-level read rules to judge by, when that is NOT the caller.
     *
     * A preview link is the case this exists for. The bearer is anonymous and
     * must stay anonymous to every hook — a hook branching on `req.user` that
     * saw the sharer would add an editor-only value and hand it to whoever
     * holds the link, and a value a hook invents need not correspond to any
     * declared field, so the access pass below cannot remove it again. What the
     * sharer decides is narrower than that: which of the document's declared
     * fields are visible.
     *
     * So it is a redaction basis and nothing else, and it is a separate
     * parameter for exactly that reason. Folding it into `user` made the
     * identity mean two things at once, which is the shape of defect this
     * option exists to repair one level up.
     *
     * Absent means the caller's own `user`, which is the ordinary case.
     */
    fieldAccessUser?: UserContext;
    /**
     * This `where` was built by the framework from a route it was asked to
     * render, not received from a request.
     *
     * Exempts it from `assertFilterableFields`, whose subject is a caller
     * CHOOSING probe values against a field it may not read. Per-operation and
     * never a config field, so a nested call cannot inherit it.
     */
    frameworkFilter?: boolean;
    /**
     * Which collections a trusted read may reach as relationships are expanded,
     * asked per RELATED collection. Absent means every populated target inherits
     * the caller's trust. Evaluated as `overrideAccess && trusted(target)`, so it
     * can only ever narrow. See {@link RelatedRowReadContext.trusted}.
     */
    trusted?: TrustBound;
    /**
     * The route middleware already ran the RBAC gate for the authorizing
     * operation, so skip only that redundant re-check. Used by the
     * bulk-by-query writers to enumerate their targets: the route authorized
     * the write, so an update/delete-only key must not be rejected by a read
     * RBAC gate here.
     */
    routeAuthorized?: boolean;
    /**
     * The caller's authenticated scope. A scoped API key is judged on its OWN
     * read grant rather than inheriting the owner's session bypass. Undefined
     * for session/system callers. Mirrors getEntry.
     */
    authenticatedScope?: AuthenticatedScope;
    /**
     * The API key behind `authenticatedScope`, by id: what the waiting list
     * names a key's caller by. Passed through only to build that caller for
     * `_waitingForMe`; a scope with no key id keeps nothing there.
     */
    apiKeyId?: string;
    /**
     * Give each row its review state under `_review`, each part where it
     * stands, for a collection a workflow holds; a visitor's rows get none.
     */
    reviewState?: boolean;
    /**
     * Draft/Published filter override. Only takes effect when the collection
     * has Draft/Published enabled (collection.status === true).
     * - 'published' (default for public callers): only published rows
     * - 'draft': only draft rows
     * - 'all': skip the filter entirely
     * Trusted callers (overrideAccess: true) default to 'all' if unset.
     */
    status?: StatusOption;
    /**
     * Requested content locale. For a localized collection, translatable fields are
     * resolved to this language (with fallback) from the companion `_locales` table.
     */
    locale?: string;
    /** Fallback control. `false`/`"none"` disables fallback (raw requested language). */
    fallbackLocale?: string | false;
    /**
     * When true, attach a per-locale `_translations` map (translated + status) to each
     * row for the admin translation-status overview. No-op for non-localized collections.
     */
    translationStatus?: boolean;
    /** Attach `_sources`: for each translatable field, the language its value came from. */
    sourceLocales?: boolean;
    /** `"all"`: attach every language's values beside the read's own (`_allLocales`). */
    translations?: "all";
    /** The language the version is spelled for, where it is not the read's own (`readOfEveryLanguage`). */
    revisionLocale?: string;
    /** Arbitrary data passed to hooks via context */
    context?: Record<string, unknown>;
    /** The HTTP request behind this operation, when one produced it. */
    request?: Request;
    /**
     * A grant waiving this collection's read hooks, issued to the plugin that
     * declared it. Effective only for a collection it covers; see
     * {@link readHooksWaived}.
     */
    hookExemptRead?: HookExemptRead;
    /**
     * Keep only the entries with translation work in one language: fields
     * missing there, out of date there, or both. The translation queue's own
     * condition, set by the queue's read and by no request: no filter can
     * carry it, so a caller's `where` cannot ask it.
     */
    translationQueueFilter?: TranslationQueueWorkFilter;
  }): Promise<CollectionServiceResult<PaginatedResponse<unknown>>> {
    try {
      // An offset that names no row, or one beside a page, is refused before
      // anything is read or any hook runs.
      assertReadOffset(params.offset, params.page);
      // One reading of the sort for the whole read: the guard that judges
      // which fields may be sorted on and the ORDER BY then see the same keys,
      // whatever a caller's array answers if read again.
      params = {
        ...params,
        sort:
          params.sort === undefined || typeof params.sort === "string"
            ? params.sort
            : Object.freeze([...params.sort]),
      };

      // Determine the effective user for access control
      // When overrideAccess is true, skip all access checks even if user is provided
      const accessUser = params.overrideAccess ? undefined : params.user;

      // 1. Check collection-level access FIRST. A read rule that answered a
      // filter limits the page to the entries it matches.
      const access =
        await this.filteredCollectionRead<PaginatedResponse<unknown>>(params);
      if (access.denied) {
        return access.denied;
      }

      const schema = await this.fileManager.loadDynamicSchema(
        params.collectionName
      );

      // Resolve the locale chain + load the companion once, so both the sort
      // block (in-query ORDER BY on a localized column) and the post-query populate reuse
      // it. `null` when localization is off or the collection isn't localized.
      const localeChain = resolveLocaleChain(
        this.localization,
        params.locale,
        params.fallbackLocale
      );
      const companion =
        localeChain ||
        params.locale === EVERY_TRANSLATION ||
        params.translations === "all" ||
        params.translationStatus
          ? await this.fileManager.loadCompanionSchema(params.collectionName)
          : null;

      // Shared context between all hooks in this request
      // Seed with caller's context if provided (e.g., from Direct API)
      const sharedContext: Record<string, unknown> = { ...params.context };
      // Resolved once for the whole read, so every hook phase is told the same
      // thing about the caller and none of them re-reads a header.
      const requestFacts = resolveRequestFacts(params.request);

      // BEFORE the hooks, deliberately. `resolveReadWhere` hands them the
      // caller's own object, and a hook that narrows it IN PLACE -- adding a
      // tenant predicate to the same reference -- would otherwise leave this
      // "caller-only" check reading a predicate the caller never sent, and
      // rejecting the read that hook exists to make safe. Running first is what
      // makes "what the caller sent" true rather than intended.
      await this.assertQueryReadable(params);

      // Collection metadata: the sort needs its table, and the response
      // pipeline its relation fields and hooks.
      const collection = await this.collectionService.getCollection(
        params.collectionName
      );
      // Convert camelCase field names to snake_case for database column lookup
      // e.g., 'createdAt' → 'created_at', 'updatedAt' → 'updated_at'
      const toSnakeCase = (str: string): string => {
        return str.replace(/([A-Z])/g, "_$1").toLowerCase();
      };
      const isHiddenColumn = hiddenColumnMatcher(
        collectionTableName(collection, params.collectionName)
      );
      const sortKeys = parseSortKeys(params.sort);
      // An own property only: a key such as `constructor` must not resolve to
      // a member every object inherits.
      const ownColumn = (name: string) =>
        Object.hasOwn(schema, name)
          ? (schema as Record<string, unknown>)[name]
          : undefined;
      /**
       * What one sort key names, decided once for both the refusal below and
       * the ORDER BY: a localized field, a column, a column withheld from
       * every row, or nothing.
       */
      const classifySortKey = (
        sortField: string
      ):
        | { kind: "localized"; column: string }
        | { kind: "column"; column: Column }
        | { kind: "withheld" }
        | { kind: "unknown" } => {
        const sortFieldSnake = toSnakeCase(sortField);
        // A localized sort field lives in the companion table (absent
        // from the main schema), ordered by a correlated subquery below. A
        // repeater or group keeping one structure is not one: it sorts on its
        // structure, the main table's column every language reads, as a
        // filter judges it (`localizedFilterContext`).
        const localizedSortField =
          companion && localeChain
            ? companion.localizedFields.find(
                f =>
                  f.sharedStructure === undefined &&
                  (f.name === sortField || f.column === sortFieldSnake)
              )
            : undefined;
        if (localizedSortField) {
          return { kind: "localized", column: localizedSortField.column };
        }
        // The system owner column is stripped from responses, so it must not be
        // sortable either — sorting by it would let a caller order/target rows
        // by creator. A hidden contributed column is stripped from every row as
        // the owner column is, so it is withheld for the same reason: the
        // order of the page would be a comparison of values never returned.
        if (
          sortField === "created_by" ||
          sortField === "createdBy" ||
          sortFieldSnake === "created_by" ||
          isHiddenColumn(sortField)
        ) {
          return { kind: "withheld" };
        }
        // Both camelCase and snake_case: user-defined fields are often
        // camelCase, system fields snake_case in the database.
        const column = ownColumn(sortField) ?? ownColumn(sortFieldSnake);
        return column
          ? { kind: "column", column: column as Column }
          : { kind: "unknown" };
      };
      // Refused BEFORE the read hooks, as the other query checks are: a hook
      // may write an audit entry or spend a rate-limit budget, and a refusal
      // after it would come after those effects. A withheld key is named as
      // unknown, so what the caller may not sort by is not told apart from
      // what does not exist.
      if (params.unknownSort === "refuse") {
        const unknownSortKeys = sortKeys
          .map(key => key.field)
          .filter(field => {
            const { kind } = classifySortKey(field);
            return kind === "withheld" || kind === "unknown";
          });
        if (unknownSortKeys.length > 0) {
          throw NextlyError.validation({
            errors: unknownSortKeys.map(key => ({
              path: `sort.${key}`,
              code: "FIELD_NOT_SORTABLE",
              message: `"${key}" is not a field this list can be sorted by.`,
            })),
          });
        }
      }

      // The read hooks settle the filter before any seam or constraint touches
      // it, so `beforeOperation` and `beforeRead` both narrow the rows actually
      // returned rather than being computed and dropped.
      //
      // A plugin reading a collection it declared carries a grant, and the
      // grant waives everything here that could reshape the read: these hooks,
      // the list-query filter below and every afterRead phase.
      const hooksWaived = readHooksWaived(
        params.hookExemptRead,
        params.collectionName
      );
      const hookedWhere = hooksWaived
        ? params.where
        : await this.resolveReadWhere({
            collectionName: params.collectionName,
            where: params.where,
            user: params.user,
            sharedContext,
            requestFacts,
          });

      // D63 seam: let plugins transform the structured list-query `where`.
      // Guarded by hasFilters so default behavior (no plugins) is unchanged. It
      // runs last, on what the hooks settled, because it is the only one of the
      // three that was already live.
      const filterRegistry = getFilterRegistry();
      const listQueryWhere =
        !hooksWaived &&
        filterRegistry.hasFilters(FilterSeams.CollectionsListQuery)
          ? await filterRegistry.applyFilters(
              FilterSeams.CollectionsListQuery,
              hookedWhere ?? {},
              {
                collection: params.collectionName,
                userId: params.user?.id,
                search: params.search,
                limit: params.limit,
              }
            )
          : hookedWhere;

      // Build base query using Drizzle (via BaseService db compatibility layer)
      let query = this.db.select().from(schema);

      // ONE instant for this read. Each release lookup taking its own
      // `new Date()` let a release become due between the row query and a
      // sibling condition, so one response could carry pre-release rows beside
      // a post-release count.
      const readNow = new Date();

      // The predicate this request resolves to. The count below is built from
      // the SAME result, so the total cannot describe a different row set than
      // the page.
      const {
        conditions: whereConditions,
        localizedCtx,
        statusFilter,
        geoFilters,
        whereAfterGeo,
        componentTables,
        componentTypeColumns,
        translationFilter,
        translationQueueFilter,
        workflowFilter,
      } = await this.resolveReadConditions({
        collectionName: params.collectionName,
        releaseNow: readNow,
        where: listQueryWhere,
        search: params.search,
        status: params.status,
        overrideAccess: params.overrideAccess,
        enforceFieldAccess: params.enforceFieldAccess,
        accessUser,
        user: params.fieldAccessUser ?? params.user,
        authenticatedScope: params.authenticatedScope,
        apiKeyId: params.apiKeyId,
        schema,
        companion,
        localeChain,
        // This path has rows to evaluate them over.
        extractGeo: true,
        // A trusted list asks no read rule; a bulk write's narrows it instead.
        ruleFilter: access.filter ?? params.writeRuleFilter,
        translationQueueFilter: params.translationQueueFilter,
      });
      const hasGeoFilters = geoFilters.length > 0;

      // Apply all collective WHERE conditions
      if (whereConditions.length > 0) {
        query = query.where(
          whereConditions.length === 1
            ? whereConditions[0]
            : and(...whereConditions)
        );
      }

      // ============================================================
      // SORTING: Apply ORDER BY clause
      // ============================================================

      // Each key sorts in turn: '-createdAt' descending, 'title' ascending;
      // empty values last and the id as the last key (see orderBySortKeys).
      const orderBy = orderBySortKeys({
        keys: sortKeys,
        // An empty array asks for id order; a string naming no key asks for
        // nothing, as it always has.
        ordered:
          sortKeys.length > 0 ||
          Array.isArray(params.sort) ||
          params.offset !== undefined,
        id: schema.id,
        resolve: sortField => {
          const named = classifySortKey(sortField);
          if (named.kind === "localized" && companion && localeChain) {
            return {
              expr: buildLocalizedOrderExpr({
                companionTableName: companion.companionTableName,
                mainIdColumn: schema.id,
                column: named.column,
                localeChain,
                statusValues: localizedCtx?.statusValues, // don't sort by draft translations
                nonText: companion.localizedFields.some(
                  field => field.column === named.column && field.nonText
                ),
                // An untranslated collection's empty string is its value,
                // as it was on the collection's own row.
                blankIsValue: collection.localized !== true,
              }),
              // A missing translation reads as NULL.
              nullable: true,
            };
          }
          if (named.kind === "column") {
            return { expr: named.column, nullable: !named.column.notNull };
          }
          // Withheld keys are ignored quietly. An unknown key is dropped with
          // a warning, and the read carries on with the others and the id; a
          // read that asked to refuse was refused before its hooks ran.
          if (named.kind === "withheld") return undefined;
          this.logger?.warn(
            `Sort field '${sortField}' not found in schema for collection '${params.collectionName}'. ` +
              `Available fields: ${Object.keys(schema).join(", ")}`
          );
          return undefined;
        },
      });
      if (orderBy.length > 0) query = query.orderBy(...orderBy);

      // ============================================================
      // PAGINATION: Apply page/limit parameters
      // ============================================================

      // Extract pagination parameters with defaults
      const page = Math.max(1, params.page ?? PAGINATION_DEFAULTS.page);
      const limit = clampLimit(params.limit ?? PAGINATION_DEFAULTS.limit);
      // A named offset is where the read starts; otherwise the page's start.
      const offset = params.offset ?? calculateOffset(page, limit);

      // For geo-filtered queries, we need to fetch all candidates first,
      // apply geo filtering in memory, then paginate the result.
      // For non-geo queries, apply standard SQL pagination.
      let entries: Record<string, unknown>[];
      let totalDocs: number;
      // Whether the total was counted no further than `countUpTo`, and the
      // number it is then reported as. A geo-filtered read counts in memory,
      // after its filter, so its total is always exact.
      let totalCapped = false;
      let cappedAt: number | undefined;

      if (hasGeoFilters) {
        // Geo filtering: fetch all matching entries (with reasonable limit)
        // We'll filter and paginate in memory
        const maxGeoResults = 10000; // Prevent memory issues on very large collections
        query = lockedForRead(query.limit(maxGeoResults), this.adapter, schema);
        entries = await query;

        // We'll calculate totalDocs after geo filtering below
        totalDocs = 0;
      } else {
        // Standard pagination: use SQL LIMIT/OFFSET. Inside a read routed to
        // a plugin's transaction the page's rows are read with a shared lock
        // (`lockedForRead`); the count beside it is an aggregate and takes
        // none, so the total is not held and may move before the transaction
        // ends.
        query = lockedForRead(
          query.limit(limit).offset(offset),
          this.adapter,
          schema
        );

        // The count's own parameters: the same filters as the page, so the
        // total counts what the page lists.
        const countParams: FilteredReadParams = {
          collectionName: params.collectionName,
          user: params.user,
          // Its search is narrowed by the same identity the page's was.
          fieldAccessUser: params.fieldAccessUser,
          search: params.search,
          // This count is part of THIS read, so it resolves releases against
          // the same instant the rows did.
          releaseNow: readNow,
          // Resolved once for this request; see the parameter's own note.
          resolvedComponentTables: componentTables,
          resolvedComponentTypeColumns: componentTypeColumns,
          // Geo operators removed (the count cannot apply them), but component
          // predicates kept: `cleanedWhere` has BOTH stripped, and the count
          // builds its own EXISTS conditions from the ones it is given. Sending
          // the component-stripped filter counts rows the page excluded, so a
          // read filtered on `seo.metaTitle` reported a total describing rows
          // it had correctly withheld.
          where: whereAfterGeo,
          // The read hooks already ran for this request and `cleanedWhere`
          // is what they settled on. Running them again here would fire every
          // side effect twice -- an audit entry, a rate-limit tick -- for one
          // list call.
          readHooksAlreadyRan: true,
          // The `_translated` language filter was stripped from `cleanedWhere` for
          // the list query; pass it explicitly so the count applies the same filter.
          // Without it the count ignores the filter and over-counts
          // totalDocs/totalPages when a language filter is active.
          translationFilter: translationFilter ?? undefined,
          // The queue's condition, for the same reason: the total has to count
          // the same documents the page lists.
          translationQueueFilter: translationQueueFilter ?? undefined,
          // The workflow keys were stripped with it, and for the same reason
          // are passed explicitly: without them the total would count every
          // entry beside a page of the few the filter keeps.
          workflowFilter: workflowFilter ?? undefined,
          // Forward locale so count mirrors any locale-scoped filter (M4b parity).
          locale: params.locale,
          fallbackLocale: params.fallbackLocale,
          // The count has to answer the same question as the rows beside it.
          // Both resolve the Draft/Published filter from these two, so
          // leaving them out counts published-only for every caller: a
          // trusted reader gets its drafts listed but not counted, and
          // totalPages then hides the tail of its own result set.
          status: params.status,
          overrideAccess: params.overrideAccess,
          // Forwarded for the same reason `overrideAccess` is: the total has
          // to answer under the field trust the page answered under, or the
          // count matches on searchable fields the rows were narrowed by.
          enforceFieldAccess: params.enforceFieldAccess,
          frameworkFilter: true,
          // Not a caller, and not a second boundary. This count is THIS
          // read's own continuation: the caller's filter was judged at the
          // top of `listEntries`, and what arrives here is the settled
          // predicate, which legitimately carries whatever a trusted
          // `beforeRead` hook narrowed it by. Re-judging it would reject a
          // list that was already allowed -- and the rejection is swallowed
          // into `totalDocs = 0`, so the page would come back correct with a
          // total that quietly said there was nothing.

          // The count must answer the same access question as the rows, or a
          // route-authorized update/delete-only caller gets its read gate
          // denied here and totalDocs silently falls back to 0 — breaking the
          // bulk-by-query limit guard and pagination.
          routeAuthorized: params.routeAuthorized,
          // The scope has to travel with it for the same reason. The rows
          // above are filtered by the key's own grant, so a count taken
          // without the scope takes the owner's super-admin bypass instead
          // and reports the unscoped total beside correctly filtered rows —
          // disclosing how many rows exist outside the grant.
          authenticatedScope: params.authenticatedScope,
          // And the key behind that scope, by id: `_waitingForMe` names a key's caller by it. The
          // count shares the page's waiting read today (memoized per filter), but it carries its
          // own caller so it never depends on that cache to judge a key as the page did.
          apiKeyId: params.apiKeyId,
        };
        // The page's own access: the total counts the entries the page's
        // filter matched, not those of a second answer of the rule.
        const settled = settledAccess({ denied: null, filter: access.filter });
        const countUpTo = params.countUpTo;

        // Execute data query and count query in parallel
        // We call countEntries separately to get total (it handles same filters)
        const [fetchedEntries, counted] = await Promise.all([
          query,
          countUpTo === undefined
            ? this.countEntries(countParams, settled).then(result => ({
                // Extract total from count result (default to 0 if failed)
                total:
                  result.success && result.data ? result.data.totalDocs : 0,
                capped: false,
              }))
            : this.countEntriesUpTo(
                {
                  ...countParams,
                  // At least one row past the end of the page asked for, so a
                  // next page beyond the cap is observed rather than assumed.
                  cap: Math.max(countUpTo, offset + limit),
                },
                settled
              ).then(result => cappedListTotal(result, countUpTo)),
        ]);

        entries = fetchedEntries;
        totalDocs = counted.total;
        totalCapped = counted.capped;
        cappedAt = countUpTo;
      }

      // The page's version counters come with its translated content when the chain holds every
      // language the version names, as a detail read's do: one statement where two were sent.
      // Otherwise they are read first, apart from the content.
      const countersWithContent =
        localeChain !== null &&
        chainCoversVersion(localeChain, {
          localization: this.localization,
          locale: params.revisionLocale ?? params.locale,
        });
      const knownFirst = countersWithContent
        ? undefined
        : await this.languageCountersFirst(entries, companion);
      // Resolve localized fields for the whole page from the companion table
      // (batch — one query for all rows), with fallback, BEFORE relationship/component
      // expansion and hooks. Reuses the companion loaded above. No-op when non-localized.
      // The documents a due release reveals, as the read's bound admitted
      // them at this read's instant: their translations are read as the
      // release will publish them.
      const revealed = new Set<unknown>(
        (
          await this.releaseDecisions(
            params.collectionName,
            statusFilter,
            readNow
          )
        ).reveal
      );
      const translationRows = await this.overlayLocalized(
        params.collectionName,
        "translation-load-failed",
        () =>
          this.populateLocalized(
            params.collectionName,
            entries,
            localeChain,
            companion,
            statusFilter?.values ?? null, // the per-locale published filter
            countersWithContent,
            params.sourceLocales === true,
            revealed
          )
      );
      const joinedRevisions =
        countersWithContent && translationRows
          ? languageRevisionsOf(translationRows)
          : undefined;
      // A page whose content read took no counters, its translations table not being there yet
      // among others, reads them as before.
      const knownLanguages =
        knownFirst ??
        (joinedRevisions && localeChain
          ? { revisions: joinedRevisions, locales: localeChain }
          : await this.languageCountersFirst(entries, companion));
      // `locale=all` → language-keyed values per localized field (admin/export).
      await this.overlayLocalized(
        params.collectionName,
        "translation-projection-failed",
        () =>
          this.populateLocalizedAll(
            params.collectionName,
            entries,
            params.translations,
            companion,
            statusFilter?.values ?? null, // the per-locale published filter
            revealed
          )
      );
      // The languages the read rule refuses each row in, decided before any field group is read
      // in them: a refused language's field groups are never read, and it is withheld from every
      // value beside the row once they are there.
      const refusedLanguages = await this.languagesTheReadRuleRefuses({
        collectionName: params.collectionName,
        user: accessUser,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        authenticatedScope: params.authenticatedScope,
        translations: params.translations,
        rows: entries,
        schema,
        companion,
        statusFilterValues: statusFilter?.values ?? null,
      });
      // A per-locale translation-status map for the admin overview (opt-in).
      if (params.translationStatus) {
        await this.overlayLocalized(
          params.collectionName,
          "translation-overview-failed",
          () =>
            this.populateTranslationMeta(
              params.collectionName,
              entries,
              companion,
              statusFilter, // the per-locale published filter
              revealed
            )
        );
      }

      const fields = collectionFieldsFor(collection);
      const storedHooks = this.hookService.getStoredHooks(
        collection as Record<string, unknown>
      );

      // One set for this listing: its relationships and its components serve
      // the same caller, so a target is judged once across all of them.
      const caches = readExpansionCaches();

      // Use batch expansion to avoid N+1 queries for better scalability
      // Pass depth parameter for relationship population control
      let expandedEntries =
        await this.relationshipService.batchExpandRelationships(
          entries,
          params.collectionName,
          fields,
          {
            depth: params.depth,
            ...caches,
            // Expansion spreads whole related rows into these entries, and this
            // collection's field rules say nothing about another collection's
            // fields — so the caller has to reach the related row's own rules.
            enforceFieldAccess: true,
            fieldAccessUser: params.fieldAccessUser,
            // The caller's bound, at the TOP-LEVEL expansion. Without it the
            // relationship service sees no predicate and treats every target as
            // fully trusted, so a rejected collection's rows are returned before
            // the post-assembly pass ever runs.
            trusted: params.trusted,
            // This path finishes with the post-assembly pass, so the target's
            // field rules run there, after its masking hooks have seen a whole
            // row.
            fieldAccessStage: "assembled" as const,
            user: params.user,
            overrideAccess: params.overrideAccess,
            authenticatedScope: params.authenticatedScope,
            // The language this read resolved to, so a target collection whose
            // read rule filters on a localized field can have that filter
            // applied against the right companion rows instead of withholding.
            locale: localeChain?.[0],
            localeChain: localeChain ?? undefined,
            // Only "read everything" propagates, and only when the caller
            // actually asked for it. Deriving this from the parent having
            // resolved to no filter would unfilter every target behind a
            // status-less collection.
            status: expansionStatusScope({
              status: params.status,
              overrideAccess: params.overrideAccess,
              bounded: narrows(params.trusted),
            }),
          }
        );
      // A read that populates nothing gives every relationship as stored, and
      // a junction-backed one has no column to give it from.
      if (effectiveRelationshipDepth(params.depth) === 0) {
        expandedEntries =
          await this.relationshipService.withStoredManyToManyIds(
            expandedEntries,
            params.collectionName,
            fields
          );
      }

      // Batch-populate component field data from comp_{slug} tables
      // Uses WHERE _parent_id IN (...) for N+1 prevention
      // Pass depth for relationship expansion within component data
      // Pass select to skip component fields excluded from selection (performance optimization)
      if (this.fieldGroupDataService) {
        const fieldGroupData = this.fieldGroupDataService;
        // On a public read, the languages each entry is not published in, which its field groups'
        // translations fall back past as its own translated fields do.
        const skipByEntry = await this.componentSkipLanguages(
          companion,
          statusFilter,
          expandedEntries
            .map(entry => entry.id)
            .filter(
              (id): id is string | number =>
                typeof id === "string" || typeof id === "number"
            ),
          revealed,
          // The fields and selection the population below reads with.
          { fields: fields as FieldConfig[], select: params.select }
        );
        expandedEntries = await fieldGroupData.populateComponentDataMany({
          entries: expandedEntries,
          // The physical table, as the write recorded it in `_parent_table`.
          parentTable: collectionTableName(collection, params.collectionName),
          fields: fields as FieldConfig[],
          depth: params.depth,
          select: params.select,
          // i18n: thread the read locale so embedded localized components resolve
          // per language across the list, and forward fallback control so the
          // admin's no-fallback edit mode (`?fallback-locale=none`) leaves an
          // untranslated embedded field blank instead of showing default text.
          locale: params.locale,
          fallbackLocale: params.fallbackLocale,
          // Asked per entry, so the whole page is still populated in one batch while each entry's
          // field groups fall back past its own unpublished languages.
          skipLanguagesOf: skipByEntry && (id => skipByEntry.get(id)),
          access: this.buildComponentReadAccess(params, localeChain, caches),
        });
        // A read of every language: each entry's field groups in every language it is published
        // in beside it, as its own translated fields are.
        await this.populateComponentsBesideRows(expandedEntries, {
          translations: params.translations,
          parentTable: collectionTableName(collection, params.collectionName),
          fields: fields as FieldConfig[],
          depth: params.depth,
          select: params.select,
          skipByEntry,
          refused: refusedLanguages,
          caller: params,
        });
      }
      // Each language beside a row only where the read rule admits it in
      // that language: after the field groups are put beside the rows, so a
      // refused language is withheld from them too.
      for (const entry of expandedEntries) {
        withholdLanguages(entry, refusedLanguages.get(String(entry.id)));
      }

      // ============================================================
      // GEO FILTERING: Apply geo operators in application layer
      // ============================================================

      // Apply geo filtering if there are geo filters
      let geoFilteredEntries = expandedEntries;
      let geoDistances: Map<string, number> | undefined;

      if (hasGeoFilters) {
        // Apply geo filters to the expanded entries
        const geoResult = applyGeoFilters(expandedEntries, geoFilters, {
          calculateDistances: true,
          idField: "id",
        });

        geoFilteredEntries = geoResult.entries;
        geoDistances = geoResult.distances;

        // Update totalDocs to reflect geo-filtered count
        totalDocs = geoFilteredEntries.length;

        // Sort by distance (nearest first) for 'near' queries
        const hasNearQuery = geoFilters.some(f => f.operator === "near");
        if (hasNearQuery && geoDistances && geoDistances.size > 0) {
          geoFilteredEntries = sortByDistance(
            geoFilteredEntries,
            geoDistances,
            "id",
            "asc"
          );
        }

        // Apply in-memory pagination
        const startIndex = offset;
        const endIndex = startIndex + limit;
        geoFilteredEntries = geoFilteredEntries.slice(startIndex, endIndex);
      }

      // Use geo-filtered entries for the rest of the pipeline
      expandedEntries = geoFilteredEntries;

      // The rows the query returned, as it returned them, taken before the
      // read's hooks: a hook may turn the page around or hand back fewer rows,
      // and neither may move where a caller pages from. Carried beside the
      // rows the hooks hand back for the reads that page from where the last
      // row read stands, which are the translation queue's.
      const rowsRead: RowsRead | undefined =
        params.translationQueueFilter === undefined
          ? undefined
          : rowsReadOf(expandedEntries);

      // The read-response pipeline. `getEntry` runs the same one over its
      // single document.
      const finalData = await this.finalizeReadRows({
        rows: expandedEntries,
        hooksWaived,
        knownLanguages,
        revisionLocale: params.revisionLocale,
        collectionName: params.collectionName,
        // The collection record this read was planned from, so a `dbName`
        // collection's contributed columns are found under its real table.
        tableName: collectionTableName(collection, params.collectionName),
        fields,
        storedHooks,
        sharedContext,
        // The same facts the beforeRead phases were given, so a hook cannot
        // learn one thing about the request on the way in and another on
        // the way out.
        requestFacts,
        ...readCallerOf(params),
      });

      if (params.reviewState === true) {
        await this.attachReviewStates(finalData, {
          collectionName: params.collectionName,
          overrideAccess: params.overrideAccess,
          accessUser,
        });
      }

      // Build paginated response with all metadata
      const paginatedResponse = buildPaginatedResponse(finalData, {
        total: totalDocs,
        page,
        limit,
        // An offset read reports its paging from where it started.
        ...(params.offset === undefined ? {} : { offset: params.offset }),
      });
      if (rowsRead !== undefined) paginatedResponse.rowsRead = rowsRead;
      // Paged from the rows counted, but reported as the cap: the list says
      // "more than this many", and its pages beyond the cap stay reachable.
      if (totalCapped && cappedAt !== undefined) {
        paginatedResponse.totalDocs = cappedAt;
        paginatedResponse.totalCapped = true;
      }
      // A `_waitingForMe` read that stopped before reading everything keeps
      // the documents it read: more may wait, so the total is a floor.
      if (await this.waitingCapped(workflowFilter)) {
        paginatedResponse.totalCapped = true;
      }

      return {
        success: true,
        statusCode: 200,
        message: "Entries fetched successfully",
        data: paginatedResponse,
      };
    } catch (caught: unknown) {
      const again = await this.afterMove(params, caught);
      if (again) return this.listEntries(again);
      // A read the database is not migrated for answers as such, not as a 500.
      const error = await asNotMigrated(
        caught,
        collectionNotMigrated(this.collectionService, params.collectionName, {
          trusted: fieldTrustOf(params),
        })
      );
      // Determine appropriate status code based on error type
      const message =
        error instanceof Error ? error.message : "Failed to fetch entries";
      const isNotFound =
        message.includes("not found") || message.includes("does not exist");
      // A NextlyError already carries the right status (a refused access
      // constraint is a 403); flattening it to 500 would report an authorization
      // decision as a server fault.
      const statusCode = NextlyError.is(error)
        ? error.statusCode
        : isNotFound
          ? 404
          : 500;
      return {
        success: false,
        statusCode,
        message,
        data: null,
        // A boundary can only rebuild what the envelope carried. Recording the
        // status alone left a read hook's `rateLimited()` or `authRequired()`
        // arriving at the caller as a generic 500, because the code-keyed
        // rebuild had no code to key on.
        ...errorEnvelopeFields(error),
      };
    }
  }

  /** The requests being made again after a move, so none is made a third time. */
  private readonly madeAgain = new WeakSet<object>();

  /**
   * The request to make again, when a read filtered on a field group failed because the storage
   * migration moved the group's table under this server (`followedMove`); undefined otherwise, and
   * for a request already made again. What the failed read had resolved about the group's tables is
   * left out of it.
   */
  private async afterMove<P extends object>(
    params: P,
    error: unknown
  ): Promise<P | undefined> {
    if (this.madeAgain.has(params)) return undefined;
    if (!(await this.fieldGroupDataService?.followedMove(error))) {
      return undefined;
    }
    const again: P = {
      ...params,
      resolvedComponentTables: undefined,
      resolvedComponentTypeColumns: undefined,
    };
    this.madeAgain.add(again);
    return again;
  }

  /**
   * Refuse a geo predicate on a read that returns no rows to test it against.
   *
   * `listEntries` evaluates geo operators in memory over the rows it fetched.
   * An aggregate has no rows, and `buildWhereClause` emits no SQL for them, so
   * leaving one in place would answer over every candidate the geo filter was
   * meant to exclude -- a number that looks ordinary and counts the wrong set.
   */
  private refuseGeoInAggregate(
    collectionName: string,
    where: WhereFilter | undefined
  ): void {
    const { geoFilters } = extractGeoFilters(where);
    if (geoFilters.length === 0) return;
    throw NextlyError.invalidInput({
      message:
        "A geo filter cannot be counted. Geo predicates are evaluated over fetched rows, so they apply to a list but not to a count; remove the geo operator or take the total from the list instead.",
      logContext: {
        collection: collectionName,
        operators: geoFilters.map(f => f.operator),
      },
    });
  }

  /**
   * The filter a read actually runs, after the read hooks have had it.
   *
   * A standalone read runs them for the reason it mirrors every other
   * `listEntries` filter: its answer has to describe the rows a list would
   * return. Skipped when `listEntries` already ran them and forwarded what
   * they settled on, so one request never runs them twice.
   */
  private async hookSettledWhere(
    params: FilteredReadParams
  ): Promise<WhereFilter | undefined> {
    // A count, group or timeline of a collection the read's grant covers runs
    // no read hook, as the list it mirrors runs none.
    if (
      params.readHooksAlreadyRan ||
      readHooksWaived(params.hookExemptRead, params.collectionName)
    ) {
      return params.where;
    }
    return this.resolveReadWhere({
      collectionName: params.collectionName,
      where: params.where,
      user: params.user,
      sharedContext: { ...params.context },
      requestFacts: resolveRequestFacts(params.request),
    });
  }

  /**
   * The key this schema carries for a group-by, once it has earned the right
   * to name one.
   *
   * Answers the KEY rather than the column so the caller reads the column out
   * of the schema itself, where its type is in scope: a column handed back
   * through here would arrive widened and need a cast the compiler could not
   * check.
   *
   * Runs before the read hooks. `beforeOperation` and `beforeRead` are
   * ordinary user code that records audit entries and spends rate-limit
   * budget, and a key that was never going to be accepted should not make them
   * run. Collection authorization still comes first: whether the collection is
   * readable at all outranks what was asked of it.
   */
  /**
   * The dialect a grouped read builds its expressions for.
   *
   * Narrowed to the supported union here rather than read loosely at each use:
   * the bucketing expressions are chosen by exhaustive comparison, so a value
   * outside the union has to be refused rather than silently falling through
   * to whichever branch happens to be last.
   */
  private groupDialect(): SupportedDialect {
    const dialect = this.adapter?.dialect;
    return dialect === "mysql" || dialect === "sqlite" ? dialect : "postgresql";
  }

  /**
   * The column shape a group key resolves to, from the module that already owns
   * the field-to-column mapping for every dialect.
   */
  private groupKeyDescriptor(
    field: FieldDefinition | undefined,
    columnKey: string | undefined
  ): ColumnDescriptor | undefined {
    const dialect = this.groupDialect();
    if (field !== undefined) {
      return getColumnDescriptor(field, dialect, "collection") ?? undefined;
    }
    if (columnKey === undefined) return undefined;

    // `created_at` and `updated_at` are INJECTED rather than declared, so they
    // never appear in the author's field list and the lookup above cannot see
    // them -- while they are the two columns a timeline is most often drawn
    // over. Resolved through the canonical system-column descriptors rather
    // than by naming them here, so a system column added there is bucketable
    // without a second edit.
    //
    // The option set is the widest one deliberately. It decides which columns
    // are INJECTED, and whether this collection has the column is already
    // settled: the key reached here only by resolving against the runtime
    // schema's own properties. What is wanted from this call is the column's
    // SHAPE, which does not vary with the option set.
    const system = getSystemColumnDescriptors(dialect, {
      hasTitleField: false,
      hasSlugField: false,
      hasStatus: true,
    }).find(column => column.name === toSnakeCase(columnKey));
    if (system === undefined) return undefined;
    return {
      name: system.name,
      dialectType: system.dialectType,
      ...(system.length === undefined ? {} : { length: system.length }),
      nullable: system.nullable,
      kind: system.kind,
    };
  }

  /**
   * The window as points, taking each interval's count from what was grouped.
   *
   * Built from the WINDOW rather than from the rows, so the answer carries one
   * point per interval whether or not the database grouped that interval --
   * which is what makes a quiet stretch read as zero rather than disappear.
   */
  private timeseriesAnswer(
    window: Date[],
    interval: TimeseriesInterval,
    counted: Map<string, number>
  ): CollectionServiceResult<TimeseriesPoints> {
    return {
      success: true,
      statusCode: 200,
      message: "Timeseries retrieved successfully",
      data: {
        interval,
        points: window.map(start => ({
          start: start.toISOString(),
          count: counted.get(bucketStartToDbText(start)) ?? 0,
        })),
      },
    };
  }

  /**
   * The answer for a window no stored row can fall in: every interval, zero.
   *
   * Shaped exactly like a queried answer, because a caller cannot tell the two
   * apart and should not have to -- zero means no rows either way.
   */
  private emptyTimeseries(
    window: Date[],
    interval: TimeseriesInterval
  ): CollectionServiceResult<TimeseriesPoints> {
    // Through the same assembly a queried answer uses, with nothing counted, so
    // the two cannot drift into different shapes.
    return this.timeseriesAnswer(window, interval, new Map());
  }

  /**
   * The group key's column shape, with every refusal that depends on it made.
   *
   * Runs BEFORE the read hooks, for the reason the key itself is validated
   * before them: `beforeOperation` and `beforeRead` are ordinary user code that
   * records audit entries and spends rate-limit budget, so a request that was
   * never going to be answered must not charge the caller for work or leave a
   * trail of reads that did not happen.
   */
  private settledGroupDescriptor(
    params: FilteredReadParams,
    groupKey: { key?: string; field?: FieldDefinition }
  ): ColumnDescriptor | undefined {
    const descriptor = this.groupKeyDescriptor(groupKey.field, groupKey.key);
    if (params.requireTimestampGroupKey === true) {
      assertDateColumn(descriptor, params.groupBy ?? "");
    }
    return descriptor;
  }

  private async validatedGroupKey(
    params: FilteredReadParams,
    schema: DynamicSchema
  ): Promise<{ key?: string; field?: FieldDefinition }> {
    const groupBy = params.groupBy;
    if (groupBy === undefined) return {};
    // OWN properties only: `schema` is an ordinary object, so a key like
    // `toString` resolves to a prototype method rather than `undefined`, which
    // read as a column and failed inside the query builder as a 500 where the
    // contract promises a named refusal.
    const key = [groupBy, toSnakeCase(groupBy)].find(name =>
      Object.prototype.hasOwnProperty.call(schema, name)
    );
    const collection = await this.collectionService.getCollection(
      params.collectionName
    );
    const field = assertGroupKeyUsable(
      groupBy,
      key === undefined ? undefined : schema[key],
      addressedFieldsFor(collection),
      // The table the response strip reads, from the same collection record,
      // so a `dbName` collection's hidden columns are found under its real
      // table here as they are there.
      hiddenColumnMatcher(
        collectionTableName(collection, params.collectionName)
      ),
      storesPerLanguage(collection as { localized?: unknown })
    );
    return { key, field };
  }

  /**
   * The locale chain this read resolves against, and the companion table its
   * localized values live in.
   *
   * Loaded together because the companion is only worth reading when there IS
   * a chain — or when the caller asked for every locale — and the two are read
   * as one pair by everything downstream. Mirrors `listEntries` so a
   * locale-scoped search or filter describes the SAME rows the page returns.
   */
  private async localeScope(params: FilteredReadParams): Promise<{
    localeChain: string[] | null;
    companion: Awaited<
      ReturnType<CollectionFileManager["loadCompanionSchema"]>
    > | null;
  }> {
    const localeChain = resolveLocaleChain(
      this.localization,
      params.locale,
      params.fallbackLocale
    );
    const companion =
      localeChain ||
      params.locale === EVERY_TRANSLATION ||
      params.translations === "all"
        ? await this.fileManager.loadCompanionSchema(params.collectionName)
        : null;
    return { localeChain, companion };
  }

  private async resolveReadPlan<TData>(
    params: FilteredReadParams,
    /**
     * The access the enclosing read already settled, when this plan is that
     * read's own continuation: a list's total, counted under the filter its
     * page was read with rather than under a second answer of the rule.
     * Never taken from a caller's params.
     */
    settled?: SettledRead
  ) {
    const accessUser = params.overrideAccess ? undefined : params.user;

    // 1. Check collection-level access FIRST, through the same member the
    // listing and the read by id go through. An aggregate asking this question
    // for itself is a second implementation of it: the id, scope and
    // route-attestation arguments would then have to be kept in step by hand,
    // and a count that authorized differently from the list it summarises is
    // exactly the disagreement this service is being shaped to make
    // impossible. No entry id, because an aggregate names no single row.
    // Same caller, scope and route judgement as listEntries, so a read cannot
    // describe rows the caller itself is not allowed to list.
    const access =
      settled ?? (await this.filteredCollectionRead<TData>(params));
    if (access.denied) {
      return { allowed: false as const, denied: access.denied };
    }

    // A count is a cleaner oracle than a listing, not a lesser one: "how many
    // rows carry this value" answers 1 or 0 without returning a row at all.
    // A bucket set is the same oracle with more places to read it.
    await this.assertQueryReadable(params);

    const schema = await this.fileManager.loadDynamicSchema(
      params.collectionName
    );

    // BEFORE the hooks. A refused group key is refused whatever the hooks
    // settle on, and `beforeOperation`/`beforeRead` are ordinary user code:
    // they record audit entries and spend rate-limit budget. Running them for
    // a request that was never going to be answered charges the caller for
    // work and leaves a trail of reads that did not happen. Authorization
    // stays first, because whether the collection is readable at all outranks
    // what was asked of it.
    // Resolved HERE, where the schema's own column type is in scope, and
    // carried on the plan. Re-resolving it at the point of use was a second
    // lookup that had to agree with this one, which is the seam this whole
    // module exists to remove.
    const groupKey =
      params.groupBy === undefined
        ? {}
        : await this.validatedGroupKey(params, schema);
    const groupColumn =
      groupKey.key === undefined ? undefined : schema[groupKey.key];
    // The column's SHAPE, from the module that already owns the field-to-column
    // mapping for every dialect. Resolved here beside the column so a bucket is
    // rendered from the author's declaration -- a decimal's scale, which the
    // adapters otherwise disagree about -- rather than from whatever the driver
    // happened to hand back.
    assertTimelinePreconditions(params);

    const groupDescriptor = this.settledGroupDescriptor(params, groupKey);

    const countWhere = await this.hookSettledWhere(params);

    this.refuseGeoInAggregate(params.collectionName, countWhere);

    const { localeChain, companion } = await this.localeScope(params);

    // The predicate, from the one method that builds it. An aggregate that
    // assembled its own filters beside `listEntries` would answer a question
    // no read can check, and the two would drift the first time a condition
    // was added to one of them. A count and a bucket set enter here as the
    // same read the page runs, minus the rows.
    const { conditions: whereConditions } = await this.resolveReadConditions({
      collectionName: params.collectionName,
      // The enclosing read's instant when this is its continuation, and this
      // read's own clock when it was called directly, so a release becoming
      // due mid-request cannot put pre-release rows beside a post-release
      // total.
      releaseNow: params.releaseNow ?? new Date(),
      where: countWhere,
      search: params.search,
      status: params.status,
      overrideAccess: params.overrideAccess,
      // The same field trust the page resolved under, so the search narrows
      // this aggregate by the fields it narrowed the rows by.
      enforceFieldAccess: params.enforceFieldAccess,
      accessUser,
      user: params.fieldAccessUser ?? params.user,
      authenticatedScope: params.authenticatedScope,
      apiKeyId: params.apiKeyId,
      schema,
      companion,
      localeChain,
      // An aggregate has no rows to evaluate a geo predicate over, and
      // `refuseGeoInAggregate` above refused one rather than answering over
      // the candidates it was meant to exclude.
      extractGeo: false,
      // Stripped from the `where` `listEntries` forwards, so it is passed
      // separately or the aggregate would find nothing and over-count.
      translationFilter: params.translationFilter,
      // Never in `where`, so only ever passed separately.
      translationQueueFilter: params.translationQueueFilter,
      workflowFilter: params.workflowFilter,
      // Resolved once for this request by the caller; see the parameters.
      resolvedComponentTables: params.resolvedComponentTables,
      resolvedComponentTypeColumns: params.resolvedComponentTypeColumns,
      // The read rule's filter, so an aggregate counts what the page lists.
      ruleFilter: access.filter,
    });

    return {
      allowed: true as const,
      schema,
      whereConditions,
      groupColumn,
      groupDescriptor,
    };
  }

  async countEntries(
    params: FilteredReadParams,
    /**
     * The access a list already settled for the page this count totals, so
     * the total is counted under the filter the page was read with. Only
     * this module can make one; anything else passed here is ignored, and
     * the count judges access itself (see {@link resolveReadPlan}).
     */
    settled?: SettledAccessToken
  ): Promise<CollectionServiceResult<{ totalDocs: number }>> {
    try {
      const plan = await this.resolveReadPlan<{ totalDocs: number }>(
        params,
        settledReadIn(settled)
      );
      if (!plan.allowed) return plan.denied;
      const { schema, whereConditions } = plan;

      const result = await this.db
        .select({ count: sql<number>`count(*)` })
        .from(schema)
        // `and` of none is no filter, and of one is that condition alone.
        .where(and(...whereConditions));
      const totalDocs = Number(result[0]?.count || 0);

      return {
        success: true,
        statusCode: 200,
        message: "Count retrieved successfully",
        data: { totalDocs },
      };
    } catch (error: unknown) {
      const again = await this.afterMove(params, error);
      if (again) return this.countEntries(again, settled);
      return this.countFailed(params.collectionName, error, params);
    }
  }

  /**
   * A count that failed, as both counts report it: logged, and returned with
   * the error's own status and code.
   */
  private async countFailed(
    collectionName: string,
    caught: unknown,
    caller: { overrideAccess?: boolean; enforceFieldAccess?: boolean } = {}
  ): Promise<CollectionServiceResult<never>> {
    // A count the database is not migrated for answers as such, not as a 500.
    const error = await asNotMigrated(
      caught,
      collectionNotMigrated(this.collectionService, collectionName, {
        trusted: fieldTrustOf(caller),
      })
    );
    const message =
      error instanceof Error ? error.message : "Failed to count entries";
    this.logger.error("Error counting entries", {
      collectionName,
      error: message,
    });
    return {
      success: false,
      // Mirrors listEntries: a refusal is a 403, not a server fault, and the
      // count must report it the same way.
      statusCode: NextlyError.is(error) ? error.statusCode : 500,
      message,
      data: null,
      // Same reason as listEntries: without the code the boundary rebuilds a
      // typed refusal as a generic internal error.
      ...errorEnvelopeFields(error),
    };
  }

  /**
   * How many rows a `countEntries` with the same request would count, read no
   * further than `cap`: the exact number up to the cap, or the cap with
   * `atLeast` once there are more.
   *
   * The same plan as the count, so the same access, read rules, hooks and
   * workflow conditions decide the rows; only the read differs. It selects ids
   * and stops one row past the cap rather than counting the whole set, so a
   * caller that shows "99+" never pays for counting a large table, and "there
   * are more" is observed rather than assumed.
   *
   * @experimental
   */
  async countEntriesUpTo(
    params: FilteredReadParams & { cap: number },
    /**
     * The access a list already settled for the page this count totals, as
     * {@link countEntries} takes it.
     */
    settled?: SettledAccessToken
  ): Promise<CollectionServiceResult<{ count: number; atLeast: boolean }>> {
    try {
      // A cap that is not a positive integer would reach the query builder as
      // `.limit(NaN)` or a fraction, and fail the read rather than bound it.
      if (!Number.isSafeInteger(params.cap) || params.cap < 1) {
        throw NextlyError.internal({
          logContext: { reason: "count-cap-not-a-positive-integer" },
        });
      }
      const plan = await this.resolveReadPlan<{
        count: number;
        atLeast: boolean;
      }>(params, settledReadIn(settled));
      if (!plan.allowed) return plan.denied;
      const { schema, whereConditions } = plan;

      const rows = await this.db
        .select({ id: schema.id })
        .from(schema)
        .where(and(...whereConditions))
        .limit(params.cap + 1);

      return {
        success: true,
        statusCode: 200,
        message: "Count retrieved successfully",
        data: {
          count: Math.min(rows.length, params.cap),
          atLeast: rows.length > params.cap,
        },
      };
    } catch (error: unknown) {
      const again = await this.afterMove(params, error);
      if (again) return this.countEntriesUpTo(again, settled);
      // Reported as `countEntries` reports it, so a refusal stays a typed 403.
      return this.countFailed(params.collectionName, error, params);
    }
  }

  /**
   * How many rows carry each distinct value of one field, over exactly the
   * rows a `countEntries` with the same request would have counted.
   *
   * Shares `resolveReadPlan` with the count rather than assembling its own
   * filters. An aggregate that built its own could describe a wider row set
   * than a count of the same query, which is the shape of the aggregate
   * permission failures reported against other systems: a rule narrowed the
   * rows and the aggregate counted past it.
   *
   * Ranking and the cap both happen IN THE DATABASE, after grouping is
   * complete, so the cap decides only which finished buckets travel back and
   * never which rows were aggregated. A cap applied to the SCAN instead --
   * reading part of the table and grouping whatever it saw -- can reorder the
   * buckets themselves, making the largest one whichever the read order
   * reached first. That answer is indistinguishable from the true one and
   * wrong in the direction a reader acts on.
   *
   * One row past the cap is fetched so "there are more" is observed rather
   * than assumed, then dropped before answering.
   */
  async groupEntries(
    params: FilteredReadParams & { groupBy: string; bucketLimit?: number }
  ): Promise<CollectionServiceResult<GroupedRows>> {
    try {
      const plan = await this.resolveReadPlan<GroupedRows>(params);
      if (!plan.allowed) return plan.denied;
      const { schema, whereConditions } = plan;

      // OWN properties only. `schema` is an ordinary object, so a key like
      // `toString` resolves to a prototype method rather than `undefined`,
      // which read as a column and reached the query builder -- answering a
      // 500 where the contract promises a named `FIELD_NOT_GROUPABLE`.
      // Resolved and approved by the plan, before the read hooks ran. Read
      // from there rather than looked up again: two lookups that must agree is
      // exactly the seam this service keeps removing.
      const column = plan.groupColumn;

      // `Number.isFinite` first, because `Math.trunc`, `Math.max` and
      // `Math.min` all PRESERVE `NaN`: a computed bucket limit that arrived as
      // one would reach the query builder as `.limit(NaN)` and fail the read
      // rather than fall back to the documented bound.
      const requestedCap = params.bucketLimit;
      const cap = Number.isFinite(requestedCap)
        ? Math.min(
            Math.max(1, Math.trunc(requestedCap as number)),
            MAX_GROUP_BUCKETS
          )
        : MAX_GROUP_BUCKETS;

      let query = this.db
        .select({ value: column, total: sql<number>`count(*)` })
        .from(schema);

      if (whereConditions.length > 0) {
        query = query.where(
          whereConditions.length === 1
            ? whereConditions[0]
            : and(...whereConditions)
        );
      }

      const rows = await query
        .groupBy(column)
        // The value breaks ties, so two buckets of equal size come back in a
        // fixed order and the cap cannot drop a different one per request.
        //
        // NULL is placed explicitly, before the value is compared. Left to the
        // dialect, `ORDER BY <col>` puts NULL last on PostgreSQL and first on
        // MySQL and SQLite -- so with a cap and enough equally sized buckets,
        // the adapters return DIFFERENT BUCKET SETS rather than the same set
        // in a different order: one drops the null bucket, the others keep it.
        // `IS NULL` sorts false before true everywhere, which puts the null
        // bucket last on all three.
        .orderBy(desc(sql`count(*)`), sql`${column} IS NULL`, asc(column))
        .limit(cap + 1);

      return {
        success: true,
        statusCode: 200,
        message: "Buckets retrieved successfully",
        data: {
          buckets: toBuckets(rows.slice(0, cap), plan.groupDescriptor),
          truncated: rows.length > cap,
        },
      };
    } catch (caught: unknown) {
      const again = await this.afterMove(params, caught);
      if (again) return this.groupEntries(again);
      // A read the database is not migrated for answers as such, not as a 500.
      const error = await asNotMigrated(
        caught,
        collectionNotMigrated(this.collectionService, params.collectionName, {
          trusted: fieldTrustOf(params),
        })
      );
      const message =
        error instanceof Error ? error.message : "Failed to group entries";
      this.logger.error("Error grouping entries", {
        collectionName: params.collectionName,
        error: message,
      });
      return {
        success: false,
        // Mirrors countEntries: a refusal is a 403 and a refused group key a
        // 400, not a server fault.
        statusCode: NextlyError.is(error) ? error.statusCode : 500,
        message,
        data: null,
        ...errorEnvelopeFields(error),
      };
    }
  }

  /**
   * How many rows fall in each interval of a recent window.
   *
   * A timeseries is a grouped read whose key is a bucketing EXPRESSION over a
   * date column rather than the column itself, so it reaches its rows through
   * the same `resolveReadPlan` a count and a bucket set do. Assembling its own
   * filters would let it describe a wider row set than a count of the same
   * request -- the shape of the aggregate permission failures reported against
   * other systems, where a rule narrowed the rows and the aggregate counted
   * past it.
   *
   * The window bounds the READ, not the answer. Its oldest interval start
   * becomes a lower bound on the date column itself, which an index can serve;
   * comparing the bucketing expression instead would be correct and would scan
   * the table, because no index covers a computed value.
   *
   * Intervals with no rows are returned with a count of zero rather than
   * omitted. A `GROUP BY` cannot report a bucket it never grouped, so a quiet
   * day is simply absent -- and a line drawn through the gap reads as steady
   * activity rather than none, which is wrong in the direction a reader acts on.
   */
  async timeseriesEntries(
    params: FilteredReadParams & {
      dateField: string;
      interval: TimeseriesInterval;
      intervals?: number;
      /**
       * The instant the window ends at, defaulting to now.
       *
       * Taken from the caller for the reason `releaseNow` is: a window and the
       * rows it describes have to be settled against ONE clock. Two reads of
       * the system clock either side of a fixture write can straddle midnight,
       * which moves every point one interval and is a real intermittent
       * failure rather than a hypothetical one.
       *
       * It is also the honest way to ask for a window that is not "now" -- a
       * report as of a period end, rather than as of whenever it happened to
       * run.
       */
      now?: Date;
      /**
       * The exclusive end of the rows the window keeps, where that is past the
       * end of its last interval (`windowRowsEnd`): a row stored there, rounded
       * across a boundary, counts in the last interval.
       */
      rowsEnd?: Date;
    }
  ): Promise<CollectionServiceResult<TimeseriesPoints>> {
    try {
      const count = boundedIntervalCount(params.intervals);
      assertUsableRowsEnd(params.rowsEnd);

      // ONE clock for the whole read. `releaseScope` takes its own `new Date()`
      // while the plan resolves, and the window used to take a second one
      // afterwards -- so a scheduled release or a bucket boundary passing
      // between them left the labels describing a later window than the row
      // filter admitted.
      //
      // The two are read from the same instant rather than from the same
      // VALUE. Release visibility asks what has actually been published by now,
      // which is not something a caller may choose; the anchor is the end of
      // the window it asked to report on, which is. They coincide -- closing
      // the straddle -- for every caller that states no anchor of its own.
      const requestNow = new Date();
      const anchor = params.now ?? requestNow;

      // The date key travels as `groupBy`, so every refusal a grouped read
      // already makes applies unchanged: a field carrying a read rule, any
      // spelling of it, the owner column, a key naming no column.
      //
      // The interval is judged INSIDE the plan, after collection
      // authorization: refused here, an untrusted caller naming a bad interval
      // would get a detailed validation response for a collection the same
      // request with a good interval answers with an access refusal -- which
      // tells them the collection exists.
      const plan = await this.resolveReadPlan<TimeseriesPoints>(
        timelineReadPlanRequest(params, anchor, requestNow)
      );
      if (!plan.allowed) return plan.denied;
      const { schema, whereConditions } = plan;
      const column = plan.groupColumn;

      const interval = assertBucketableInterval(params.interval);
      const window = intervalWindow(anchor, interval, count);
      const dialect = this.groupDialect();
      const bucket = timeseriesBucketExpression(column, interval, dialect);
      // Where the rows end: the window's own end, or, for a window ending now,
      // the whole second it is read in, with the interval that sliver falls in
      // folded into the last (`windowRowsEnd`).
      const rowsEnd = windowRowsEnd(
        window[window.length - 1],
        interval,
        params.rowsEnd
      );

      // Built here, where the column keeps the type the schema gave it, so the
      // comparison needs no cast the compiler cannot check.
      const scope = windowScope(window, rowsEnd.end, dialect);
      // `undefined` means the window does not overlap what the column can
      // store, so no row can fall in it and there is nothing to ask.
      if (scope === undefined) return this.emptyTimeseries(window, interval);
      const bounds = [
        ...(scope.from === undefined ? [] : [gte(column, scope.from)]),
        ...(scope.to === undefined ? [] : [lt(column, scope.to)]),
      ];

      const rows = await this.db
        .select({ bucket, total: sql<number>`count(*)` })
        .from(schema)
        // BOTH ends of the window bound the SCAN, as comparisons on the COLUMN
        // rather than on the bucketing expression, so an index over the date can
        // serve them; no index covers a computed value.
        //
        // The upper bound is not symmetry. A date field holds future values --
        // a scheduled publication, an event date -- and bounded only below, the
        // database groups every one of them into buckets the answer then throws
        // away, so the documented interval cap would bound the answer while the
        // read walked the rest of the table.
        //
        // Neither bound can change the answer: the points are built from the
        // window, and a bucket outside it is never looked up.
        // A bound the dialect cannot represent is OMITTED rather than
        // rendered. On MySQL an out-of-range operand becomes NULL, and
        // `column >= NULL` matches nothing -- so a predicate meant to bound the
        // scan would empty the answer instead. Omitting it is sound: the column
        // cannot store an instant outside that range, so the bound excludes no
        // row that could exist.
        .where(and(...whereConditions, ...bounds))
        // The SAME expression in the SELECT and the GROUP BY. MySQL's
        // `only_full_group_by` refuses a `GROUP BY` that differs from the
        // selected expression, so these cannot be spelled apart.
        //
        // No ORDER BY: the answer is assembled from the window in chronological
        // order and each interval's count is looked up by key, so the order
        // rows arrive in cannot reach the result.
        .groupBy(bucket);

      const counted = foldedIntoLast(
        countedByBucket(rows),
        window[window.length - 1],
        rowsEnd.foldedStart
      );

      return this.timeseriesAnswer(window, interval, counted);
    } catch (caught: unknown) {
      const again = await this.afterMove(params, caught);
      if (again) return this.timeseriesEntries(again);
      // A read the database is not migrated for answers as such, not as a 500.
      const error = await asNotMigrated(
        caught,
        collectionNotMigrated(this.collectionService, params.collectionName, {
          trusted: fieldTrustOf(params),
        })
      );
      const message =
        error instanceof Error ? error.message : "Failed to build timeseries";
      this.logger.error("Error building timeseries", {
        collectionName: params.collectionName,
        error: message,
      });
      return {
        success: false,
        // Mirrors groupEntries: a refusal is a 403 and a refused date key a
        // 400, not a server fault.
        statusCode: NextlyError.is(error) ? error.statusCode : 500,
        message,
        data: null,
        ...errorEnvelopeFields(error),
      };
    }
  }

  /**
   * Get a single entry by ID.
   * Applies collection-level access control.
   *
   * Security checks are applied in order:
   * 1. Collection-level access (AccessControlService)
   *
   * @param params - Collection name, entry ID, optional user context, and depth
   * @returns Entry with expanded relationships or error
   */
  async getEntry(params: {
    collectionName: string;
    entryId: string;
    user?: UserContext;
    /**
     * Depth for relationship population (0-5).
     * - 0: No expansion, return IDs only
     * - 1: Expand immediate relationships
     * - 2+ (default): Expand nested relationships recursively
     * @default 2
     */
    depth?: number;
    /**
     * Select specific fields to include in the response.
     * Format: `{ fieldName: true }` to include fields.
     * The `id` field is always included regardless of selection.
     * Supports dot notation for nested fields (e.g., `{ 'author.name': true }`).
     *
     * @example
     * ```typescript
     * // Select only title and slug
     * { title: true, slug: true }
     *
     * // Select nested field from relationship
     * { title: true, 'author.name': true }
     * ```
     */
    select?: Record<string, boolean>;
    /**
     * Output format for rich text fields.
     * - "json" (default): Return Lexical JSON structure only
     * - "html": Return HTML string only
     * - "both": Return object with both { json, html } properties
     * @default "json"
     */
    richTextFormat?: RichTextOutputFormat;
    /**
     * How rich text HTML is styled: Nextly's inline look (`"default"`), or
     * classes only, for a site's own CSS (`"none"`). Ignored for JSON.
     * @default "default"
     */
    richTextStyles?: RichTextStyles;
    /** When true, bypass all access control checks */
    overrideAccess?: boolean;
    /**
     * Enforce FIELD-level read rules even on a read that is otherwise trusted.
     *
     * `overrideAccess` governs two different trusts with one boolean — "you may
     * see this row" and "skip every field rule" — and a caller can genuinely
     * need the first without the second. A shared preview link is the case that
     * forced them apart: it must reach a never-published row, which only
     * `overrideAccess` grants, and it must NOT show its recipient fields the
     * person who shared it cannot see, which is what the same flag silently
     * turned off.
     *
     * Absent means today's behaviour exactly — field trust follows row trust —
     * so no existing caller changes. Set it beside a `user`: the rules are
     * evaluated as THAT user, and a trusted read has otherwise dropped its user
     * for row purposes (see `accessUser`), so the two are asked separately on
     * purpose.
     *
     * Relationship expansion has always carried its own copy of this question
     * ({@link RelatedRowReadContext.enforceFieldAccess}); this is the same axis
     * for the top-level rows, which had no way to express it.
     */
    enforceFieldAccess?: boolean;
    /**
     * Whose field-level read rules to judge by, when that is NOT the caller.
     *
     * A preview link is the case this exists for. The bearer is anonymous and
     * must stay anonymous to every hook — a hook branching on `req.user` that
     * saw the sharer would add an editor-only value and hand it to whoever
     * holds the link, and a value a hook invents need not correspond to any
     * declared field, so the access pass below cannot remove it again. What the
     * sharer decides is narrower than that: which of the document's declared
     * fields are visible.
     *
     * So it is a redaction basis and nothing else, and it is a separate
     * parameter for exactly that reason. Folding it into `user` made the
     * identity mean two things at once, which is the shape of defect this
     * option exists to repair one level up.
     *
     * Absent means the caller's own `user`, which is the ordinary case.
     */
    fieldAccessUser?: UserContext;
    /**
     * Which collections a trusted read may reach as relationships are expanded,
     * asked per RELATED collection. Absent means every populated target inherits
     * the caller's trust. Evaluated as `overrideAccess && trusted(target)`, so it
     * can only ever narrow. See {@link RelatedRowReadContext.trusted}.
     */
    trusted?: TrustBound;
    /**
     * Draft/Published filter override (only effective when collection.status === true).
     * Public callers default to 'published'; trusted callers see all.
     * If the entry exists but doesn't match the filter (e.g., a 'draft' row
     * fetched without override), the response is 404 — same as a non-existent
     * id, so visibility doesn't leak via response codes.
     */
    status?: StatusOption;
    /**
     * Requested content locale. For a localized collection, translatable fields are
     * resolved to this language (with fallback) from the companion `_locales` table. Ignored
     * for non-localized collections. Defaults to the configured default locale.
     */
    locale?: string;
    /**
     * Fallback control. `false` / `"none"` disables fallback (raw requested language, blank if
     * untranslated). Otherwise the configured fallback chain + default locale is used.
     */
    fallbackLocale?: string | false;
    /**
     * When true, attach a per-locale `_translations` map (translated + status) to the
     * entry for the admin translation-status pills. No-op for non-localized collections.
     */
    translationStatus?: boolean;
    /** Attach `_sources`: for each translatable field, the language its value came from. */
    sourceLocales?: boolean;
    /** `"all"`: attach every language's values beside the read's own (`_allLocales`). */
    translations?: "all";
    /** The language the version is spelled for, where it is not the read's own (`readOfEveryLanguage`). */
    revisionLocale?: string;
    /**
     * Attach `_details`: where the site serves the entry, and who made and
     * changed it (`entryDetails`). Who is personal data, so the route asks
     * for it only for a signed-in admin user; it is attached only once this
     * read has been granted.
     */
    details?: boolean;
    /** Arbitrary data passed to hooks via context */
    context?: Record<string, unknown>;
    /** The HTTP request behind this operation, when one produced it. */
    request?: Request;
    /**
     * Set by a route whose middleware already authenticated AND authorized the
     * caller (mirrors listEntries). It skips only the redundant RBAC re-check,
     * which would otherwise resolve permissions from the caller's stored roles
     * and so reject an API key whose scoped permissions differ from its
     * creator's.
     */
    routeAuthorized?: boolean;
    /**
     * The caller's authenticated scope. A scoped API key is judged on its OWN
     * read grant here, so a super-admin-owned key cannot read a row its scope
     * excludes (used by duplicate, which reads the source before creating a
     * copy). Undefined for session/system callers.
     */
    authenticatedScope?: AuthenticatedScope;
    /**
     * Whether the caller is an editor asking to SEE the working draft (pending
     * unpublished edits) in place of the live row. Opt-in on purpose: a
     * status-less read is the default for many internal callers (duplicate,
     * reference labels), and they must keep seeing the published row, so draft
     * visibility follows an explicit editor-view intent rather than every
     * status-less read. Still gated by trust below (overrideAccess, or an actual
     * update-capability decision against the loaded row), so setting it does not
     * expose a draft to a caller who cannot edit the document.
     */
    includeWorkingDraft?: boolean;
    /**
     * A grant waiving this collection's read hooks, issued to the plugin that
     * declared it. Effective only for a collection it covers; see
     * {@link readHooksWaived}.
     */
    hookExemptRead?: HookExemptRead;
  }): Promise<CollectionServiceResult> {
    try {
      // 1. Check collection-level access FIRST. A read rule that answered a
      // filter limits the read to an entry it matches; one outside it is
      // answered below exactly as a missing entry is.
      const access = await this.filteredCollectionRead<unknown>({
        ...params,
        entryId: params.entryId,
      });
      if (access.denied) {
        return access.denied;
      }
      // A working draft is shown only where no read rule's filter is in force:
      // the filter is judged against the live row, and the draft's content,
      // which it never saw, could lie outside it.
      const includeWorkingDraft =
        params.includeWorkingDraft === true && access.filter === undefined;

      const schema = await this.fileManager.loadDynamicSchema(
        params.collectionName
      );

      // Shared context between all hooks in this request
      const sharedContext: Record<string, unknown> = { ...params.context };
      // Resolved once for the whole read, so every hook phase is told the same
      // thing about the caller and none of them re-reads a header.
      const requestFacts = resolveRequestFacts(params.request);

      // `beforeOperation` runs first and may rewrite the id, then `beforeRead`
      // sees the id it settled on. A read whose grant covers this collection
      // is not retargeted: the id asked for is the id read, and the afterRead
      // phases below are waived with it.
      const hooksWaived = readHooksWaived(
        params.hookExemptRead,
        params.collectionName
      );
      const entryId = hooksWaived
        ? params.entryId
        : await this.resolveReadEntryId({
            collectionName: params.collectionName,
            entryId: params.entryId,
            user: params.user,
            sharedContext,
            requestFacts,
          });

      // The Draft/Published filter, from the same resolver the listing uses.
      // A public caller asking for a draft entry by id gets a 404, never a hint
      // that it exists: the filter refuses by returning no row, not by raising.
      // Whether this caller may read the collection at all was the coarse
      // gate's question above; nothing narrows per row any more.
      const { statusFilter, collection: collectionForStatus } =
        await this.resolveRowScope({
          collectionName: params.collectionName,
          overrideAccess: params.overrideAccess,
          status: params.status,
          // The user access is judged for, as the gate above judged it: none
          // for a trusted read, and none for a visitor's.
          accessUser: params.overrideAccess ? undefined : params.user,
        });

      const idCondition = eq(schema.id, entryId);
      // The languages this read resolves through, and the companion those
      // values live in. BOTH are reused below — the chain by the overlays and
      // the relationship expansion, the companion by the three overlays that
      // would otherwise load it again. `loadCompanionSchema` fetches metadata
      // BEFORE it consults its cache, so each of those is a query rather than
      // a lookup, and resolving here without passing it on would have added
      // them to every localized read by id.
      const { localeChain, companion } = await this.localeScope(params);
      // An explicit `status: "draft"` view that opts into the working draft must
      // not filter the live row to draft-only: the split keeps the main row
      // published, so that predicate would 404 before the overlay below can
      // surface the pending draft. Drop it for a drafts-enabled collection when
      // `includeWorkingDraft` is set; the overlay returns the draft (or the live
      // row when none exists). Every other status filter is applied as usual.
      // Whether this read could surface a working draft at all, from the same
      // rule the overlay below uses. Computed ONCE and consulted twice: this
      // predicate and the overlay must agree about what is eligible, and a
      // second hand-rolled copy here is exactly how they came apart — it still
      // excluded a localized document, so a draft-status read filtered a
      // PUBLISHED main row to `status = draft`, matched nothing, and answered
      // 404 before the overlay could run. The write had held the edit; the read
      // said the document did not exist.
      //
      // Component schemas are left unresolved to keep the registry reads off the
      // common path; the confirming check against resolved schemas runs before
      // any draft is exposed.
      const draftOverlayPossible = resolveDraftOverlay({
        ...draftDocumentFacts(collectionForStatus as DraftDocumentConfig),
        fields: collectionFieldsFor(collectionForStatus) as FieldConfig[],
        componentSchemas: null,
        includeWorkingDraft,
        requestedStatus: params.status,
        // The capability is probed against the loaded row further down; this
        // asks only whether the document and the request allow an overlay.
        callerMayEdit: true,
        requestLocale: params.locale ?? null,
        defaultLocale: this.localization?.defaultLocale ?? null,
      }).overlay;

      // An explicit `status: "draft"` view that opts into the working draft must
      // not filter the live row to draft-only: the split keeps the main row
      // published, so that predicate would 404 before the overlay can surface
      // the pending draft. When nothing is overlaid after all, the 404 below
      // still refuses to return the published row to a draft-only view.
      const suppressDraftStatusFilter =
        draftOverlayPossible &&
        statusFilter !== null &&
        !statusFilter.isPublicRead;
      // Named `lifecycleCondition` rather than shadowing the imported
      // `statusCondition` helper it now delegates to.
      const readNow = new Date();
      const decisions = await this.releaseDecisions(
        params.collectionName,
        statusFilter,
        readNow
      );
      const lifecycleCondition = suppressDraftStatusFilter
        ? undefined
        : statusCondition({
            filter: statusFilter,
            statusColumn: schema.status,
            idColumn: schema.id,
            decisions,
          });
      // The read rule's filter, in the language this read resolves through,
      // so an entry it does not match is not found: the same `404` a missing
      // entry gets, and nothing that tells the two apart.
      const ruleCondition = access.filter
        ? await ruleFilterCondition(
            {
              collectionName: params.collectionName,
              filter: access.filter,
              schema,
              localizedCtx: localizedFilterContext(
                companion,
                localeChain,
                schema,
                statusFilter?.values
              ),
            },
            this.filterSources(),
            this.logger
          )
        : undefined;
      // Whether the translations table is there to read: the language test
      // and the joined read below both ask it of the table, once.
      const companionReady =
        companion !== null &&
        companion !== undefined &&
        (await resolveCompanionSchemaReadiness(this.adapter, companion)) ===
          "ready";
      // A public read in a language the entry is not published in finds no
      // entry, as a list in that language leaves it out. Only once the
      // translations table is there, as the list's test is.
      const inLanguageCondition = publishedInLanguageCondition({
        companion: companionReady ? companion : null,
        statusFilter,
        revealed: decisions.reveal,
        localeChain,
        mainIdColumn: schema.id,
      });
      const whereParts = [
        idCondition,
        lifecycleCondition,
        ruleCondition,
        inLanguageCondition,
      ].filter(
        (c): c is NonNullable<typeof c> => c !== null && c !== undefined
      );
      const whereCondition =
        whereParts.length === 1 ? whereParts[0] : and(...whereParts);

      // A translated read takes the entry's translations in the same query as the entry, once its
      // companion is there to join to: one round trip where reading them after it took two. They
      // are resolved onto it as the batched fill resolves them. Until the companion is there, the
      // entry is read alone and its main-table values stand.
      // Joined only when the chain holds every language the version names:
      // otherwise the counters are read before the content, apart from it.
      const joinedLocaleChain =
        localeChain &&
        companion &&
        chainCoversVersion(localeChain, {
          localization: this.localization,
          locale: params.revisionLocale ?? params.locale,
        }) &&
        companionReady
          ? localeChain
          : null;
      let entry: Record<string, unknown> | undefined;
      // The translation counters the joined read takes with the entry, so
      // its version needs no statement of its own.
      let knownLanguages:
        | {
            revisions: Map<string, Map<string, number>>;
            locales: readonly string[];
          }
        | undefined;
      if (joinedLocaleChain && companion) {
        const table = companion.table;
        // As the translations read it stands for fails: the database's own message, which names
        // the translations table and its columns, never reaches the answer.
        const joined = await this.overlayLocalized(
          params.collectionName,
          "translation-load-failed",
          () =>
            selectEntryWithCompanion({
              db: this.db,
              mainTable: schema,
              where: whereCondition,
              companionTable: table,
              localeChain: joinedLocaleChain,
              lockingOn: this.adapter,
            })
        );
        entry = joined.entry;
        const joinedRevisions = languageRevisionsOf(joined.companionRows);
        knownLanguages = joinedRevisions && {
          revisions: joinedRevisions,
          locales: joinedLocaleChain,
        };
        if (entry) {
          fillCompanionFields({
            rows: [entry],
            companionRows: joined.companionRows,
            // A container placing a component is put back by its component's fields.
            localizedFields: await withComponentShapes(
              companion.localizedFields,
              this.db
            ),
            localeChain: joinedLocaleChain,
            // A read scoped to published content takes only the languages published.
            statusValues:
              companion.hasStatus && statusFilter?.values
                ? statusFilter.values
                : undefined,
            revealed: new Set<unknown>(decisions.reveal),
            sources: params.sourceLocales === true,
          });
        }
      } else {
        [entry] = (await lockedForRead(
          this.db.select().from(schema).where(whereCondition).limit(1),
          this.adapter,
          schema
        )) as Record<string, unknown>[];
      }

      if (!entry) {
        return {
          success: false,
          statusCode: 404,
          message: "Entry not found",
          data: null,
        };
      }
      // The row's own id, as stored, before any overlay or hook can reshape
      // what this read returns.
      const resolvedEntryId = String((entry as { id: unknown }).id);
      // Not joined with the entry: the translation counters now, before the
      // translated content is read below.
      knownLanguages ??= await this.languageCountersFirst([entry], companion);

      // `localeChain` and `companion` were resolved above the access predicate,
      // which needs the same pair to judge a rule naming a localized field.
      // Resolve localized fields from the companion `_locales` table for the
      // requested language (with fallback) BEFORE relationship expansion / hooks, so every
      // downstream consumer sees the translated values. No-op for non-localized collections.
      // Already done when the translations came with the entry.
      if (!joinedLocaleChain) {
        const read = entry;
        await this.overlayLocalized(
          params.collectionName,
          "translation-load-failed",
          () =>
            this.populateLocalized(
              params.collectionName,
              [read],
              localeChain,
              companion,
              statusFilter?.values ?? null, // the per-locale published filter
              false,
              params.sourceLocales === true,
              new Set<unknown>(decisions.reveal)
            )
        );
      }
      // `locale=all` → language-keyed values per localized field (admin/export).
      await this.overlayLocalized(
        params.collectionName,
        "translation-projection-failed",
        () =>
          this.populateLocalizedAll(
            params.collectionName,
            [entry],
            params.translations,
            companion,
            statusFilter?.values ?? null, // the per-locale published filter
            new Set<unknown>(decisions.reveal)
          )
      );
      // As on the list path: the languages the read rule refuses the entry in, decided before any
      // field group is read in them.
      const refusedLanguages = await this.languagesTheReadRuleRefuses({
        collectionName: params.collectionName,
        user: params.overrideAccess ? undefined : params.user,
        overrideAccess: params.overrideAccess,
        routeAuthorized: params.routeAuthorized,
        authenticatedScope: params.authenticatedScope,
        translations: params.translations,
        rows: [entry],
        schema,
        companion,
        statusFilterValues: statusFilter?.values ?? null,
      });
      // A per-locale translation-status map for the admin per-language pills (opt-in).
      if (params.translationStatus) {
        await this.overlayLocalized(
          params.collectionName,
          "translation-overview-failed",
          () =>
            this.populateTranslationMeta(
              params.collectionName,
              [entry],
              companion,
              statusFilter, // the per-locale published filter
              new Set<unknown>(decisions.reveal)
            )
        );
      }

      // Get collection metadata to identify relation fields and hooks
      const collection = await this.collectionService.getCollection(
        params.collectionName
      );
      const fields = ((
        (collection as Record<string, unknown>).schemaDefinition as
          | Record<string, unknown>
          | undefined
      )?.fields ||
        (collection as Record<string, unknown>).fields ||
        []) as FieldDefinition[];
      const storedHooks = this.hookService.getStoredHooks(
        collection as Record<string, unknown>
      );

      // One set for this read: its relationships, its components and its
      // draft overlay all serve the same caller, so a target is judged once.
      const caches = readExpansionCaches();

      // Expand relationships with depth control
      let expandedEntry = await this.relationshipService.expandRelationships(
        entry,
        params.collectionName,
        fields,
        this.buildDetailExpansionOptions(params, localeChain, caches)
      );
      // As on the list path: at depth 0 a junction-backed relationship gives
      // its stored ids too. A working draft shown below replaces this row, and
      // its snapshot already holds them.
      if (effectiveRelationshipDepth(params.depth) === 0) {
        [expandedEntry] =
          await this.relationshipService.withStoredManyToManyIds(
            [expandedEntry],
            params.collectionName,
            fields
          );
      }

      // Populate component field data from comp_{slug} tables
      // Pass depth for relationship expansion within component data
      // Pass select to skip component fields excluded from selection (performance optimization)
      // The languages the entry's field groups are not read in beside it: those it is not
      // published in. Put beside it once the read's document is settled, below.
      let besideSkips: Map<string, ReadonlySet<string>> | undefined;
      if (this.fieldGroupDataService) {
        // On a public read, the languages the entry is not published in, which its field groups'
        // translations fall back past as its own translated fields do, and which a read of every
        // language leaves out beside it.
        const skipByEntry = await this.componentSkipLanguages(
          companion,
          statusFilter,
          [entryId],
          decisions.reveal,
          // The fields and selection this population reads with.
          { fields: fields as FieldConfig[], select: params.select }
        );
        expandedEntry = await this.fieldGroupDataService.populateComponentData({
          entry: expandedEntry,
          // The physical table, as the write recorded it in `_parent_table`.
          parentTable: collectionTableName(collection, params.collectionName),
          fields: fields as FieldConfig[],
          depth: params.depth,
          select: params.select,
          // i18n: thread the read locale so an embedded localized component resolves
          // its translatable fields per language, and forward fallback control so a
          // no-fallback read (`?fallback-locale=none`) leaves untranslated embedded
          // fields blank rather than showing default-language text.
          locale: params.locale,
          fallbackLocale: params.fallbackLocale,
          skipLanguages: skipByEntry?.get(String(entryId)),
          // As on the list path: a related row reached through a component
          // is judged by its own collection's field rules.
          access: this.buildComponentReadAccess(params, localeChain, caches),
        });
        besideSkips = skipByEntry;
      }

      // On a trusted draft-view read, surface the working draft
      // (pending edits to a published document) in place of the live row, when
      // one exists. Placed AFTER the live assembly above so re-reading LIVE
      // relations/components/localized values by the shared entry id cannot
      // clobber the draft's values, and BEFORE the redaction/shaping below so
      // the snapshot's owner column, password values, and field-level read
      // access are stripped and enforced like any other read. Never surfaced for
      // a published-only or untrusted read: `statusFilter === null` excludes the
      // published default and `?status=published`, and `overrideAccess ||
      // routeAuthorized` excludes an anonymous caller passing `?status=all`.
      // The CHEAP half of the shared rule, with component schemas unresolved so
      // the registry reads stay off the common read path. With no schemas the
      // eligibility test can only be MORE permissive, so a `false` here is final
      // while a `true` is provisional — confirmed below against resolved schemas
      // before any draft is exposed.
      const draftEligible = resolveDraftOverlay({
        ...draftDocumentFacts({
          ...(collectionForStatus as DraftDocumentConfig),
          // Localization is read off the collection record, which is where the
          // read path already carries it.
          localized: (collection as { localized?: boolean }).localized,
        }),
        fields: fields as FieldConfig[],
        componentSchemas: null,
        includeWorkingDraft,
        requestedStatus: params.status,
        // The capability is probed below against the loaded row; this half asks
        // only whether the document and the request allow an overlay at all.
        callerMayEdit: true,
        requestLocale: params.locale ?? null,
        defaultLocale: this.localization?.defaultLocale ?? null,
      }).overlay;
      // Even with the opt-in, a pending draft is surfaced only to a caller
      // trusted to EDIT the document, or to PUT IT LIVE: one who may publish it
      // sees nothing they could not already make public. `overrideAccess`
      // attests that directly.
      // `routeAuthorized` is NOT trusted: on this read path the REST dispatcher
      // sets it from `!!user` after authorizing the READ, so it attests read, not
      // update — trusting it would leak drafts to a read-only authenticated
      // caller. Every non-override authenticated caller is instead judged by an
      // actual update-capability check, then a publish-capability one, so a
      // reader the collection's update and publish rules refuse is shown the
      // live document, and one its update rule's filter limits is an editor of
      // the entries it matches.
      let draftView = false;
      // Set where the caller is shown a pending change on publish alone. The
      // change is then shown only where they could put it live, below.
      let publishOnly = false;
      // Set once a working draft is actually surfaced. When the draft predicate
      // was suppressed but nothing is overlaid, the loaded row is the published
      // one, which an explicit draft filter must not return (see the 404 below).
      let draftOverlaid = false;
      // Under per-language storage: whether the shared part holds a pending
      // change, told on every language's editor read. Kept whole: whether the
      // change this read shows edits shared values. Undefined elsewhere.
      let sharedChangesPending: boolean | undefined;
      // Set where the shared edits told above wait in the read language's own
      // change kept whole, not in a shared draft every language saves into:
      // discarding them resets only this language's held shared values.
      let sharedChangesKeptWhole = false;
      // The pending change shown in place of the read's language, by top-level field: what that
      // language's field groups hold beside the read.
      let pendingChange:
        | { locale: string; values: Record<string, unknown> }
        | undefined;
      if (draftEligible) {
        if (params.overrideAccess === true) {
          draftView = true;
        } else if (params.user !== undefined) {
          const mayEdit = await this.mayEditEntry(
            {
              collectionName: params.collectionName,
              entryId: resolvedEntryId,
              user: params.user,
              overrideAccess: params.overrideAccess,
              authenticatedScope: params.authenticatedScope,
            },
            schema,
            localizedFilterContext(
              companion,
              localeChain,
              schema,
              statusFilter?.values
            )
          );
          // Asked as the status write that would put the change live asks it:
          // in that write's language, not every language this read involves.
          // The route attested a read, never a write, so the grant is checked
          // rather than assumed from `routeAuthorized`.
          publishOnly =
            !mayEdit &&
            !(await withRuleLanguage(
              writeLanguagesFor(this.localization, params.locale),
              () =>
                this.accessService.checkCollectionAccess({
                  collectionName: params.collectionName,
                  operation: "publish",
                  user: params.user,
                  overrideAccess: params.overrideAccess,
                  routeAuthorized: false,
                  authenticatedScope: params.authenticatedScope,
                })
            ));
          draftView = mayEdit || publishOnly;
        }
      }
      if (draftView) {
        // The live entry's own status, read before a pending change is laid
        // over it: whether anything of the entry is live for a change's shared
        // values to differ from.
        const liveStatus = (expandedEntry as { status?: unknown }).status;
        // The same key the store, the promote and the discard derive, from
        // the same function: an unlocalized document under the `locale IS
        // NULL` slot, a localized one under the language being read. A read
        // that looked elsewhere would report no pending change and serve the
        // published content as though the author had never saved.
        const draftLocale = workingDraftLocale({
          documentLocalized:
            (collection as { localized?: boolean }).localized === true,
          requestLocale: params.locale ?? null,
          defaultLocale: this.localization?.defaultLocale ?? null,
        });
        const draftRef = {
          scopeKind: "collection" as const,
          scopeSlug: params.collectionName,
          entryId,
        };
        const draftRepo = new VersionsRepository(this.adapter);
        // Kept by part, the pending change is the shared draft and this
        // language's, read as the one change they make together: only the
        // keys they hold, laid over the live entry below.
        const parts =
          draftsKeptByPart() && draftLocale !== SHARED_DRAFT_SLOT
            ? await findPartDrafts(draftRepo, draftRef, draftLocale)
            : undefined;
        if (parts) sharedChangesPending = parts.shared !== undefined;
        // A structured field's held share is laid over the entry as this
        // read assembled it, in the language it reads.
        const workingDraft = parts
          ? holdsPendingChange(parts)
            ? {
                snapshot: combinedDraft({}, parts, {
                  keys: await partKeysOf(fields),
                  live: expandedEntry,
                }),
              }
            : undefined
          : await draftRepo.findWorkingDraft(draftRef, draftLocale);
        // Mirror the write gate's eligibility check before overlaying: a
        // component that turned localized or unresolvable after this draft was
        // written — or a password field that appeared on the collection or a
        // reachable component — makes the sidecar unpromotable by any write, so
        // the live row must not be shadowed by a draft nothing can complete.
        // Resolved only once a draft actually exists, to keep the registry reads
        // off the common read path; the schemas double as the prune filter below.
        const draftComponentSchemas = workingDraft
          ? await resolveComponentSchemas(fields as FieldConfig[])
          : null;
        // The CONFIRMING half, against resolved schemas and through the same
        // rule the write uses. It replaced an inline copy that additionally
        // refused `schema.localized` — a clause the write dropped when a
        // localized component became representable in a snapshot. The write held
        // those edits and this read declined to show them, so the author saw
        // their own save reported as successful and the old content returned.
        const draftShowable =
          draftComponentSchemas === null ||
          resolveDraftOverlay({
            collectionHasStatus: true,
            draftsVersioningEnabled: true,
            documentLocalized:
              (collection as { localized?: boolean }).localized === true,
            fields: fields as FieldConfig[],
            componentSchemas: draftComponentSchemas,
            includeWorkingDraft: true,
            requestedStatus: params.status,
            callerMayEdit: true,
            requestLocale: params.locale ?? null,
            defaultLocale: this.localization?.defaultLocale ?? null,
          }).overlay;
        // Shown on publish alone only where the field rules let this caller
        // put it live, so no pending value they could never publish reaches
        // them.
        const shownToCaller =
          !publishOnly ||
          (workingDraft !== undefined &&
            workingDraft !== null &&
            params.user !== undefined &&
            this.draftPromotionRefused !== undefined &&
            !(await this.draftPromotionRefused({
              collectionName: params.collectionName,
              entryId,
              snapshot: workingDraft.snapshot,
              draftLocale,
              locale: params.locale,
              user: params.user,
              authenticatedScope: params.authenticatedScope,
            })));
        if (workingDraft && draftShowable && shownToCaller) {
          const rawSnapshot = workingDraft.snapshot as Record<string, unknown>;
          // Shape the snapshot to the current schema before exposing it. A field
          // removed or renamed while the draft was pending leaves a key the
          // snapshot still carries; the password strip and field read-access
          // below inspect only currently declared fields, so an obsolete value
          // would otherwise reach the afterRead hooks and the response even
          // though a live read of the same document no longer returns it. The
          // same schema-aware prune the promote path applies is reused, then the
          // identity and timestamp columns it holds back (a restore must not
          // resubmit them, a read carries them) are copied back from the snapshot.
          // Which system columns the row actually has, mirroring the promote and
          // restore paths: a plugin collection gets no synthesized slug/title, so
          // telling the prune those columns exist would keep an obsolete snapshot
          // key the current schema no longer declares. `status` is present because
          // the draft eligibility above required it.
          const declaredFields = fields as FieldConfig[];
          const isPluginCollection =
            (collection as { admin?: { isPlugin?: boolean } }).admin
              ?.isPlugin === true;
          const { payload: shapedDraft } = buildRestorePayload(
            rawSnapshot,
            declaredFields,
            {
              hasStatus: true,
              hasSlug:
                !isPluginCollection ||
                declaredFields.some(f => f.name === "slug"),
              hasTitle:
                !isPluginCollection ||
                declaredFields.some(f => f.name === "title"),
              componentSchemas: draftComponentSchemas ?? undefined,
              documentLocalized: false,
              localeUnknown: false,
            }
          );
          // Every system timestamp spelling, taken from the shared list rather than named here.
          // Naming them is why the first-publication marker was pruned from this view while an
          // ordinary read of the same document returned it.
          for (const key of ["id", ...SYSTEM_TIMESTAMP_KEYS]) {
            if (key in rawSnapshot) shapedDraft[key] = rawSnapshot[key];
          }
          let draftEntry = shapedDraft;
          // The snapshot stores top-level relations as ids (captured at depth 0),
          // so expand them at the requested depth to match a live read. The live
          // assembly forwards `params.depth` unconditionally and
          // `expandRelationships` applies its own default when it is undefined,
          // so guard only the explicit `depth === 0` (ids-only) case — otherwise
          // a draft read that omits depth would return bare ids while the live
          // read for the same request expands. Only relationship expansion runs
          // here, never component population: the snapshot already carries the
          // draft's own component values, and re-reading components from their
          // tables would replace the pending edits with live content.
          if (params.depth !== 0) {
            // The same bounds the live row above was expanded under: the draft
            // is the document the post-assembly pass runs over, so it defers
            // field rules and carries the caller's trust exactly as the live
            // read does.
            const expandOptions = this.buildDetailExpansionOptions(
              params,
              localeChain,
              caches
            );
            draftEntry = await this.relationshipService.expandRelationships(
              draftEntry,
              params.collectionName,
              fields,
              expandOptions
            );
            // The parent-schema expansion above does not traverse component
            // fields, so a relationship inside a draft component would stay an id
            // while a live read populates it through the component data service.
            // Expand those relations on the snapshot's own component values, so a
            // draft read matches a live read at depth > 0 without re-reading the
            // live component rows (which would replace the pending edits).
            draftEntry = await this.expandDraftComponentRelations(
              draftEntry,
              fields as FieldConfig[],
              draftComponentSchemas,
              expandOptions
            );
          }
          // Snapshot serialization turned Date values into ISO strings, but an
          // ordinary live read hands the afterRead hooks Drizzle-decoded Date
          // objects, so a hook that calls date methods would fail only for a
          // drafted entry. Rehydrate the system timestamps and every declared
          // date field — including those nested inside components — to Date
          // before the read pipeline runs below.
          rehydrateSystemTimestamps(draftEntry);
          rehydrateSnapshotDates(
            draftEntry,
            declaredFields,
            draftComponentSchemas
          );
          // The version is the live row's: a held draft moved the live row's
          // counter when it was saved, and a snapshot never holds one.
          if (DOCUMENT_REVISION_COLUMN in expandedEntry) {
            draftEntry[DOCUMENT_REVISION_COLUMN] =
              expandedEntry[DOCUMENT_REVISION_COLUMN];
          }
          // Every language's status is the document's, not the pending
          // change's: the overview read for the live document stays on the
          // document the read hands back, so the editor still tells every
          // language while the one being edited holds a change.
          if (TRANSLATION_OVERVIEW_KEY in expandedEntry) {
            draftEntry[TRANSLATION_OVERVIEW_KEY] =
              expandedEntry[TRANSLATION_OVERVIEW_KEY];
          }
          // A draft kept by part holds only what it changes, so its values
          // are laid over the live entry rather than replacing it.
          const shownDraft = parts
            ? Object.fromEntries(
                Object.entries(draftEntry).filter(([key]) => key in rawSnapshot)
              )
            : draftEntry;
          expandedEntry = parts
            ? { ...expandedEntry, ...shownDraft }
            : draftEntry;
          if (typeof draftLocale === "string") {
            pendingChange = { locale: draftLocale, values: shownDraft };
          }
          draftOverlaid = true;
          // Kept whole, the language's change holds the whole entry, its
          // shared values too, and a publish of that language alone is refused
          // while they differ from the live ones. The editor read of the
          // language is told so by that refusal's own judgement, asked only
          // where it can matter: a localized entry with something live, whose
          // change this read has just shown. A boolean, so no value of the
          // change reaches the caller beyond what the read already showed.
          // Told even where the only shared field the change edits is one
          // the caller may not read: it names no field, and without it a
          // caller would be refused the language's publish with no word of
          // why.
          if (
            !draftsKeptByPart() &&
            typeof draftLocale === "string" &&
            (collection as { localized?: boolean }).localized === true &&
            liveStatus === "published" &&
            this.wholeChangeEditsShared !== undefined
          ) {
            sharedChangesPending = await this.wholeChangeEditsShared({
              collectionName: params.collectionName,
              entryId: resolvedEntryId,
              locale: draftLocale,
              snapshot: rawSnapshot,
            });
            sharedChangesKeptWhole = sharedChangesPending;
          }
        }
      }

      // A read of every language: the entry's field groups in every language it is published
      // in beside it, as its own translated fields are. After the pending change is laid over
      // it, so beside the document it returns, the change's language holds what the change does.
      if (this.fieldGroupDataService) {
        await this.populateComponentsBesideRows([expandedEntry], {
          translations: params.translations,
          parentTable: collectionTableName(collection, params.collectionName),
          fields: fields as FieldConfig[],
          depth: params.depth,
          select: params.select,
          skipByEntry: besideSkips,
          refused: refusedLanguages,
          caller: params,
          pending: pendingChange,
        });
      }
      // Each language beside the entry only where the read rule admits it in
      // that language: after the field groups are put beside it, so a
      // refused language is withheld from them too.
      withholdLanguages(
        expandedEntry,
        refusedLanguages.get(String(expandedEntry.id))
      );

      // An explicit `status: "draft"` read that opted into the working draft
      // dropped the draft predicate above so the published main row could be
      // loaded for the overlay. When no draft was surfaced (none exists, it turned
      // ineligible, or the caller is not trusted to edit) AND the loaded row is not
      // itself a draft, the row is the published one the draft filter would never
      // have matched, so 404 rather than hand back content the caller did not ask
      // for. A never-published entry whose main row IS `draft` matches the filter
      // directly and is returned as loaded.
      if (
        suppressDraftStatusFilter &&
        !draftOverlaid &&
        !(statusFilter?.values ?? []).includes(
          (expandedEntry as { status?: unknown }).status as string
        )
      ) {
        return {
          success: false,
          statusCode: 404,
          message: "Entry not found",
          data: null,
        };
      }

      // The read-response pipeline, over a batch of one. Same order, same
      // passes, same shared walk state as the listing above.
      const [finalData] = await this.finalizeReadRows({
        rows: [expandedEntry],
        hooksWaived,
        knownLanguages,
        revisionLocale: params.revisionLocale,
        // afterRead handlers on a read by id receive the document itself.
        single: true,
        collectionName: params.collectionName,
        // See the listing: the physical table, not one rebuilt from the slug.
        tableName: collectionTableName(collection, params.collectionName),
        fields,
        storedHooks,
        sharedContext,
        // The same facts the beforeRead phases were given, so a hook cannot
        // learn one thing about the request on the way in and another on
        // the way out.
        requestFacts,
        ...readCallerOf(params),
      });

      // Signal that the returned document is the pending working draft, not the
      // live row (draft/published split). The overlay keeps the draft's `status`
      // at the live parent's value, so an editor UI needs an explicit flag to show
      // an "unpublished changes" state. Set only when a draft was actually
      // surfaced; mirrors the synthetic `_translations` read-response convention.
      if (draftOverlaid) {
        finalData._isWorkingDraft = true;
      }
      // The shared part's pending change concerns every language, so each
      // language's editor read says whether there is one.
      if (sharedChangesPending !== undefined) {
        finalData._sharedChangesPending = sharedChangesPending;
      }
      // Beside it, where those shared edits wait in this language's change
      // kept whole, so the editor words a discard of them for this language
      // alone rather than for a shared draft.
      if (sharedChangesKeptWhole) {
        finalData._sharedChangesKeptWhole = true;
      }
      // After every gate above: only a read already granted is told where
      // the entry is served and who made and changed it.
      if (params.details) {
        finalData._details = await entryDetails({
          type: { kind: "collection", slug: params.collectionName },
          entry: finalData,
          locale: params.locale,
        });
      }

      return {
        success: true,
        statusCode: 200,
        message: "Entry fetched successfully",
        data: finalData,
        resolvedEntryId,
      };
    } catch (caught: unknown) {
      const again = await this.afterMove(params, caught);
      if (again) return this.getEntry(again);
      // A read the database is not migrated for answers as such, not as a 500.
      const error = await asNotMigrated(
        caught,
        collectionNotMigrated(this.collectionService, params.collectionName, {
          trusted: fieldTrustOf(params),
        })
      );
      return {
        success: false,
        statusCode: 500,
        message:
          error instanceof Error ? error.message : "Failed to fetch entry",
        data: null,
        // A typed error keeps its own status and code. Hardcoding 500 reported
        // a read hook's refusal as a server fault, and told a caller nothing it
        // could act on.
        ...errorEnvelopeFields(error),
      };
    }
  }

  // ============================================================
  // PRIVATE HELPER METHODS
  // ============================================================

  /**
   * Expand relationship fields nested inside a working draft's component values,
   * using each component's own schema and WITHOUT re-reading the component rows.
   *
   * The parent-schema `expandRelationships` does not traverse component fields,
   * so a relationship inside a draft component would otherwise stay an id on a
   * draft read while a live read populates it. The draft snapshot already carries
   * the component values (re-reading them would replace the pending edits with
   * live content), so this walks and expands them in place.
   */
  private async expandDraftComponentRelations(
    entry: Record<string, unknown>,
    parentFields: FieldConfig[],
    componentSchemas: ComponentSchemas | null,
    options: Parameters<CollectionRelationshipService["expandRelationships"]>[3]
  ): Promise<Record<string, unknown>> {
    if (!componentSchemas) return entry;
    const out = { ...entry };
    for (const field of parentFields) {
      if (!isFieldGroupField(field)) continue;
      const name = (field as { name?: unknown }).name;
      if (typeof name !== "string" || !(name in out)) continue;
      out[name] = await this.expandComponentInstanceRelations(
        out[name],
        field,
        componentSchemas,
        options
      );
    }
    return out;
  }

  /**
   * Expand one component value, or each element when the field is repeatable or a
   * dynamic zone, resolving each instance against its own component schema.
   */
  private async expandComponentInstanceRelations(
    value: unknown,
    field: FieldConfig,
    componentSchemas: ComponentSchemas,
    options: Parameters<CollectionRelationshipService["expandRelationships"]>[3]
  ): Promise<unknown> {
    if (Array.isArray(value)) {
      return Promise.all(
        value.map(item =>
          this.expandComponentInstanceRelations(
            item,
            field,
            componentSchemas,
            options
          )
        )
      );
    }
    if (value === null || typeof value !== "object") return value;

    const instance = value as Record<string, unknown>;
    // A dynamic-zone row records the component it holds; a single-component field
    // takes it from the field's declared slug.
    // Asked rather than read: the stored spelling of this key changes with the storage
    // migration, and a row written under the other one would read as untagged.
    const tagged = readFieldGroupType(instance);
    // Either spelling for the single-mode fallback, on the same rule the
    // write and the diff resolve references by.
    const declared = extractFieldGroupReferences(field).single;
    const slug = typeof tagged === "string" ? tagged : declared;
    if (slug === undefined) return instance;

    const schema = componentSchemas.get(slug);
    if (!schema || !schema.resolved) return instance;

    // Expand this component's own relationship fields, then recurse into any
    // component nested inside it.
    let expanded = await this.relationshipService.expandRelationships(
      instance,
      slug,
      schema.fields as unknown as FieldDefinition[],
      options
    );
    expanded = await this.expandDraftComponentRelations(
      expanded,
      schema.fields,
      componentSchemas,
      options
    );
    return expanded;
  }

  /**
   * Build WHERE condition for full-text search across multiple fields.
   *
   * Creates an OR condition across all searchable fields using LIKE/ILIKE
   * pattern matching. The search term is wrapped with wildcards for substring matching.
   *
   * @param schema - Drizzle schema for the collection
   * @param fields - Field names to search
   * @param query - Search query string
   * @returns Drizzle WHERE condition or undefined if no search
   */
  private buildSearchCondition(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle dynamic schema
    schema: any,
    fields: string[],
    query: string,
    localizedCtx?: LocalizedQueryContext | null
  ): ReturnType<typeof or> | undefined {
    if (!query || fields.length === 0) {
      return undefined;
    }

    // The text as typed: `caseInsensitiveContains` matches it literally, without regard to
    // case, whatever the column's collation, the one rule every search here goes through.
    const searchText = query.trim();

    // Build OR conditions for each searchable field. A localized searchable field lives in the
    // companion table (absent from the main schema); match it on the value the reader is shown
    // instead of silently dropping it. Non-localized fields match on the main table.
    const conditions = fields
      .map(fieldName => {
        const localizedField = localizedCtx?.localizedFields.find(
          f => f.name === fieldName
        );
        if (localizedCtx && localizedField) {
          // Matched on the value the reader is shown, as a filter is.
          return buildLocalizedFieldCondition(
            localizedCtx,
            localizedField,
            "ICONTAINS",
            searchText,
            this.dialect
          );
        }
        const column = schema[fieldName];
        if (!column) return undefined; // not on main table and not localized → skip
        return caseInsensitiveContains(this.dialect, column, searchText);
      })
      .filter((c): c is NonNullable<typeof c> => c !== undefined);

    if (conditions.length === 0) {
      return undefined;
    }

    // Combine with OR: field1 LIKE '%query%' OR field2 LIKE '%query%' OR ...
    return or(...conditions);
  }

  /**
   * Convert adapter-drizzle WhereClause to Drizzle ORM SQL condition.
   *
   * This method converts the internal WhereClause format (from query-operators)
   * to Drizzle ORM conditions that can be used in queries.
   *
   * @param whereClause - The WhereClause from buildWhereClause()
   * @param schema - Drizzle schema for the collection
   * @param dialect - Database dialect for case sensitivity handling
   * @returns Drizzle SQL condition or undefined if no conditions
   */
  /**
   * Compile a filter, keeping this service's localized-field support.
   *
   * The translation itself is shared, so a stored constraint binds the same way
   * whether it reaches SQL through a list read or through a relationship
   * populating a row from the same collection.
   */
  private buildDrizzleCondition(
    whereClause: ReturnType<typeof buildWhereClause>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle dynamic schema
    schema: any,
    localizedCtx?: LocalizedQueryContext | null
  ): ReturnType<typeof and> | undefined {
    return buildDrizzleCondition(
      whereClause,
      schema,
      this.dialect,
      localizedCtx,
      buildLocalizedWhereExists
    );
  }

  /**
   * The physical table name of each component slug the registry knows; a
   * slug it does not know is left out, for the caller's canonical fallback.
   */
  private componentTableNamesFor(
    slugs: Iterable<string>
  ): Promise<Map<string, string>> {
    return componentTableNamesFor(slugs, this.filterSources());
  }
}
