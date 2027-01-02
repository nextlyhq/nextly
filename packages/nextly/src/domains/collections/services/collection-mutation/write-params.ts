/**
 * What each write is called with: create, update, delete and rewrite, their options, the
 * transition they may need, and the judgement an update answers with.
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import type { RuleFilter } from "../../../../auth/access/rule-answer";
import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import type { RequestActor } from "../../../../auth/request-actor";
import type { TrustBound } from "../../../../services/collections/trust-grant";
import type { CallerGrants } from "../../../../shared/lib/field-level-registry";
import type { IssueReader } from "../../../../shared/lib/unreadable-field-issues";
import type {
  populateCompanionFieldsAllLocales,
  readCompanionLocaleStatus,
} from "../../../i18n/companion-join";
import type { SuggestionAcceptance } from "../../../i18n/pipeline/acceptance";
import type { AnswersTogether } from "../../../versions/answer-as-read";
import type { FieldRewriteRequest } from "../../../versions/field-rewrite";
import type { FieldSources } from "../../../versions/restored-from";
import type {
  StaleWriteHolder,
  VersionCheck,
} from "../../../versions/stale-version";
import type { CollectionAccessService } from "../collection-access-service";
import type { CollectionServiceResult, UserContext } from "../collection-types";
import type { SourceReadCopy } from "../copied-from";
import type { UpdateDryRun } from "../update-dry-run";
import type { ReadReach } from "../write-filter-match";

import type { GoingLiveRelationsBatch } from "./stored-relations";
import type { RowVerdict } from "./write-filter";

/** The Drizzle executor shape the companion-join readers accept (a transaction
 * handle's `getDrizzle()` result, or the pooled `this.db`). */
export type CompanionReadDb = Parameters<
  typeof populateCompanionFieldsAllLocales
>[0]["db"];

/**
 * A caller's publish/unpublish authorization for a collection, resolved ONCE on
 * the pooled connection BEFORE a write transaction opens. Each field holds the
 * 403 result to return if that op is attempted, or `null` when the op is allowed
 * (or the collection has no lifecycle / the write is trusted).
 *
 * The transaction/batch write paths consult this under the row lock instead of
 * reading permission storage inside the transaction: the permission a write can
 * require is fully determined by the FINAL status it persists (only `"published"`
 * can publish; any other explicit value can only unpublish a published row), so
 * resolving both ops up front lets the in-transaction step classify the
 * transition against the row-locked status and look up the answer with no DB read
 * — closing both the TOCTOU window and the pooled-read-inside-a-transaction stall.
 */
export interface TransitionAuthorization {
  publishDenied: CollectionServiceResult | null;
  unpublishDenied: CollectionServiceResult | null;
  /**
   * Whether the collection holds working drafts, where a save naming
   * published over a published row needs publish ({@link transitionGrantNeeded}).
   * Absent on a trusted write, which is denied nothing.
   */
  holdsWorkingDrafts?: boolean;
}

/**
 * What the working-draft write needs from the caller that reached it.
 *
 * Every field is one all three write paths already hold at that point. A field
 * a caller cannot supply honestly does not belong here — it would mean the
 * write is deciding something the caller has already decided differently.
 */
/** Everything both transaction create entry points accept. */
/** Everything both transaction update entry points accept. */
/** Everything both transaction delete entry points accept. */
export interface DeleteEntryWriteParams {
  /** Arbitrary data passed to this operation's hooks via context. */
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  collectionName: string;
  user?: UserContext;
  /**
   * Trusted server work. The batch caller honours it at its once-per-batch
   * gate, and the transaction API's gate returns before any check on it.
   */
  overrideAccess?: boolean;
  /**
   * The caller's own grants when they arrived on an API key.
   *
   * Pinned as the ambient scope for the whole operation, so every gate below
   * judges the key on its own grants rather than its owner's — the super-admin
   * bypass belongs to the session path, never to a key issued narrower than
   * the account behind it.
   */
  authenticatedScope?: AuthenticatedScope;
  /** Who performed the delete, recorded on the outbox event. */
  actor?: RequestActor;
}

/**
 * Who deletes, as the entries a delete takes with the one asked are judged:
 * each of their collections asked of the delete gate as this caller.
 */
export type MemberDeleteCaller = Pick<
  DeleteEntryWriteParams,
  "user" | "overrideAccess" | "authenticatedScope"
>;

/** The only things that differ between the two delete entry points. */
/**
 * A batch's delete gate, asked once before its transaction opened, where its
 * rule answered a filter: each row is matched against it under its lock.
 */
export interface DeleteRowFilter {
  readonly denied: null;
  readonly filter: RuleFilter;
  readonly read?: ReadReach;
}

/** The delete gate's answer, as one ask of it gives it. */
export type DeleteGateAnswer = Awaited<
  ReturnType<CollectionAccessService["checkCollectionWrite"]>
>;

/**
 * A delete batch's gate asked in each language its collection keeps, each
 * time told that one: each row is judged by the answers of the languages it
 * holds, as a delete removes each of them.
 */
export interface DeleteRowLanguages {
  /**
   * For each set of languages the batch's entries hold, keyed by
   * `languageSetKey`, the answer in each of them, told that one and the set,
   * as a delete of one such entry is asked.
   */
  readonly bySet: ReadonlyMap<string, ReadonlyMap<string, DeleteGateAnswer>>;
  /** The answer for an entry holding no row in any language, asked once. */
  readonly once: DeleteGateAnswer;
}

export interface DeleteEntryWriteOptions {
  /** Which shape of the row gate to apply — see the comment at its use. */
  rowGate:
    | "access-service"
    | "batch-hoisted"
    | DeleteRowFilter
    | DeleteRowLanguages;
  /** Run user hooks. Access and recording are NOT hooks and always run. */
  runHooks: boolean;
  /** Name the missing id in a 404, so a failing batch item is identifiable. */
  identifyMissingEntry: boolean;
  /** Message for a failure that carries no message of its own. */
  failureMessage: string;
}

export interface UpdateEntryWriteParams {
  /** Arbitrary data passed to this operation's hooks via context. */
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  collectionName: string;
  user?: UserContext;
  overrideAccess?: boolean;
  // See createEntry: route-authorized REST responses stay redacted.
  routeAuthorized?: boolean;
  /** Who performed the write, recorded on the outbox event. */
  actor?: RequestActor;
  /**
   * Publish/unpublish authorization resolved before the transaction opened,
   * so the transition is enforced under the row lock with no permission read
   * inside it.
   */
  transitionAuth?: TransitionAuthorization;
  /**
   * The caller's authenticated scope. A scoped API key is judged on its OWN
   * update grant, so a super-admin-owned key cannot update other users' rows.
   */
  authenticatedScope?: AuthenticatedScope;
  /**
   * The batch this write is one of, whose component definitions it is judged
   * against, read once for them all. Its relations are not: under the row
   * lock each entry's are read for it alone (`storedRelationsOf`).
   *
   * @internal
   */
  goingLiveBatch?: GoingLiveRelationsBatch;
  /**
   * What the answers of this call's saves share, where this is one of several.
   *
   * @internal
   */
  answers?: AnswersTogether;
}

export interface UpdateEntryWriteOptions {
  /**
   * Which shape of the row gate to apply. `access-service` asks
   * `checkCollectionAccess` for the whole verdict; `batch-hoisted` asks
   * nothing here, because the batch caller ran that gate once before the
   * transaction opened; a {@link RowVerdict} is this row's own gate, asked
   * by the batch before its transaction opened. See the comment at the use
   * site.
   */
  rowGate: "access-service" | "batch-hoisted" | RowVerdict;
  /**
   * Run user hooks. All-or-nothing on purpose. Validation, access and
   * recording are NOT hooks and always run.
   */
  runHooks: boolean;
  /** Name the missing id in a 404, so a failing batch item is identifiable. */
  identifyMissingEntry: boolean;
  /** Message for a failure that carries no code of its own. */
  failureMessage: string;
}

/** What judging one document against its collection's rules needs. */
export interface EntryValidationArgs {
  data: Record<string, unknown>;
  fields: FieldDefinition[];
  collectionName: string;
  mode: "create" | "update";
  user: UserContext | undefined;
  /**
   * Who the refusal is told to: an issue on a field they may not read is told
   * without naming it. Required, so no write path can forget to say.
   */
  reader: IssueReader;
  /**
   * The language the document is, where a write judges several in turn; see
   * `issuesTheReaderMaySee`.
   */
  readLocale?: string;
  /**
   * The language a single-language write is in, where the document is kept
   * per language. Validators reading what the entry already stores read this
   * language's value; absent means the app's default language.
   */
  writeLocale?: string;
  /**
   * Whether the document merges stored values the request did not carry (a
   * go-live merge, a promoted draft). The whole-number rule binds values a
   * caller writes, so it skips such a document — see the option's comment on
   * `ValidateEntryOptions` for the boundary.
   */
  assembledFromStorage?: boolean;
  /**
   * The paths that hold a value kept from the stored row because a rule
   * denies it to this writer — the restore's answer, which the whole-number
   * rule skips: a legacy stored fraction under a denied path is the row's
   * own content, not this write's. Absent on a write that restores nothing.
   */
  storedProvenancePaths?: ReadonlySet<string>;
  /** What `localizedRequiredContext` resolved for a localized write. */
  localeCtx?: {
    localizedFieldNames: ReadonlySet<string>;
    enforceLocalizedRequired: boolean;
    /** Whether the document differs by language; see `publishLanguageContext`. */
    perLanguage?: boolean;
  };
  /** The stored entry's id, on an update. */
  id?: string;
  /** The write's own transaction, where it runs inside one. */
  tx?: TransactionContext;
  /**
   * Whether the write keeps the entry a draft, so its `required` fields may
   * stay empty until it is published (`writeKeepsDraft`). Never set where the
   * document goes live.
   */
  draft?: boolean;
  /**
   * Whether the document goes live: its top-level component instances are
   * then judged by their own fields' rules as well, in the default language,
   * as a required component is. A rule tightened since an instance was saved
   * would otherwise go live unjudged.
   */
  goesLive?: boolean;
  /** The batch the document goes live with, which reads definitions once. */
  batch?: GoingLiveRelationsBatch;
  /**
   * The entry a create copies, minted from the caller's read of it in the
   * same call; see `PluginFieldWrite.copiedFrom`.
   */
  copiedFrom?: SourceReadCopy;
}

export interface CreateEntryWriteParams {
  /**
   * The caller's own grants when they arrived on an API key.
   *
   * Declared here because a route may NARROW its scope before a transactional
   * write, and this is the only way that narrowing reaches the gate. The
   * transaction methods sit outside the plugin facade's `CONTEXT_INDEX`, so the
   * proxy binds them straight through and the re-pinning wrapper never runs;
   * the access check would otherwise read the request's ORIGINAL scope from
   * `AsyncLocalStorage` and authorize a grant the route had deliberately given
   * up. Absent means "use whatever the request pinned", which is right for the
   * caller that did not narrow.
   */
  authenticatedScope?: AuthenticatedScope;
  /** Arbitrary data passed to this operation's hooks via context. */
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  collectionName: string;
  user?: UserContext;
  overrideAccess?: boolean;
  // See createEntry: route-authorized REST responses stay redacted.
  routeAuthorized?: boolean;
  /**
   * Who performed the write. The bulk callers already spread this in; until
   * it was declared here it was received and dropped, so every event and
   * activity entry these paths recorded attributed an API-key write to the
   * key's OWNER as though a person had made it.
   */
  actor?: RequestActor;
  /**
   * Publish authorization resolved before the transaction opened, so the
   * transition is enforced under the row lock with no permission read inside
   * it. Self-resolved on the pooled connection when a caller does not pass one.
   */
  transitionAuth?: TransitionAuthorization;
  /**
   * The entry this create copies, minted by `readSourceCopy` from the
   * caller's read of it on the same transaction (`createEntryFromSource`
   * with a transaction). A value that is not such a copy reaches no
   * validator.
   */
  copiedFrom?: SourceReadCopy;
}

export interface CreateEntryWriteOptions {
  /**
   * Run the collection-level `create` access check here. False only for the
   * batch worker, whose callers run it once per batch before opening the
   * transaction rather than once per entry inside it.
   */
  enforceCollectionAccess: boolean;
  /**
   * Run user hooks. All-or-nothing on purpose: a collection-level handler
   * running while the field-level one is skipped would be the gate half
   * applied. Validation, access and recording are NOT hooks and always run.
   */
  runHooks: boolean;
  /** Shape the caller's `body` in place rather than a copy of it. */
  shapeCallerObject: boolean;
  /** Message for a failure that carries no code of its own. */
  failureMessage: string;
}

/**
 * How a rewrite of one language's pending change is judged: the version its
 * request gave, the entry's row and translation table, and the language it
 * is judged on (none where the entry keeps no translations).
 */
export type PendingChangeJudging = {
  check: VersionCheck;
  table: string;
  id: string;
  languagesTable: string | null;
  locale: string | undefined;
};

/**
 * A field rewrite as the write path takes it: the request, and who makes it.
 *
 * @experimental
 */
export interface FieldRewriteCall {
  request: FieldRewriteRequest;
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

/** Who a rewrite is judged as, once its call is read. */
export interface RewriteParams {
  collectionName: string;
  entryId: string;
  user: UserContext | undefined;
  overrideAccess: boolean;
  authenticatedScope: AuthenticatedScope | undefined;
}

/** What a rewrite's transaction works from, once its call is read and judged. */
export interface RewriteInTx {
  call: FieldRewriteCall;
  params: RewriteParams;
  collection: unknown;
  fields: FieldDefinition[];
  tableName: string;
  field: string;
  localized: boolean;
  /** The language a translated field is rewritten in; `undefined` for a shared one. */
  translatedIn: string | null | undefined;
  /**
   * The translations table a translated field's language keeps its own
   * status in, or null where it keeps none (or the field is shared).
   */
  languageStatusTable: {
    table: Parameters<typeof readCompanionLocaleStatus>[1];
    companionTableName: string;
  } | null;
  check: VersionCheck;
  staleWrite: StaleWriteHolder;
  grants: () => Promise<CallerGrants>;
  actor: RequestActor;
  /**
   * For a rewrite of a shared field of a translated entry, how it is judged while a language other
   * than the default is live: the person's update and publish told every language, asked before
   * the transaction (`refusal`, null where they allow it or for the system), and whether the
   * entry's languages keep a status of their own to read which are live. Absent for a translated
   * field, or an entry that keeps no translations.
   */
  sharedRewrite?: {
    refusal: CollectionServiceResult<unknown> | null;
    languagesKeepStatus: boolean;
  };
}

/** What an update of an entry is asked with. */
export type UpdateEntryParams = {
  collectionName: string;
  entryId: string;
  user?: UserContext;
  /**
   * Who performed the write, recorded on the outbox event. Set by the
   * transport; absent for internal writes, which record as `system`.
   */
  actor?: RequestActor;
  overrideAccess?: boolean;
  /**
   * Which collections a trusted read may reach as relationships are expanded.
   * Absent means every populated target inherits the caller's trust. Only ever
   * narrows. See {@link RelatedRowReadContext.trusted}.
   */
  trusted?: TrustBound;
  /** Write locale (i18n M5): translatable values are updated for this language only. */
  locale?: string;
  // Set by the REST dispatcher: route-level authorization already ran, so
  // the collection re-check is skipped, but the response is still redacted
  // to what this user may read (this is not a trusted-server read).
  routeAuthorized?: boolean;
  context?: Record<string, unknown>;
  /** The HTTP request behind this operation, when one produced it. */
  request?: Request;
  /**
   * Set when this write restores an earlier version, recording which one on
   * the version it captures. Lineage cannot be inferred afterwards: a
   * restore is an ordinary write that happens to reproduce an earlier state.
   */
  sourceVersionNo?: number;
  /**
   * The fields this write restored, and the version each came from, as
   * server code states it. A client states it as `_restoredFrom` in the
   * body, read below when this is absent.
   *
   * @experimental
   */
  restoredFrom?: FieldSources;
  /**
   * The suggestion this write accepts, as server code states it: recorded over
   * what the body claims, and taken out in the write's own transaction. No
   * client can state one.
   *
   * @internal
   */
  acceptance?: SuggestionAcceptance;
  /**
   * Set when this write restores a recorded save of a working draft: its
   * content was never live, so on a published document it must be held as
   * the working draft. Where the document can no longer hold one, the
   * write is refused rather than applied to the live row.
   */
  requireHeldDraft?: boolean;
  // The caller's authenticated scope. For a scoped API-key REST write the
  // publish/unpublish transition gate judges the key's OWN grants, since the
  // route only authorized `update` against the key's scope.
  authenticatedScope?: AuthenticatedScope;
  /**
   * The batch this write's components and relationships are read in where
   * it publishes, when a bulk write runs it with others: one read for them
   * all rather than one per document.
   *
   * @internal
   */
  goingLiveBatch?: GoingLiveRelationsBatch;
  /**
   * What the answers of this call's saves share, where this is one of several.
   *
   * @internal
   */
  answers?: AnswersTogether;
  /**
   * @experimental Make the update and roll it back: the answer is what it
   * would store, and nothing is stored. See `update-dry-run`.
   */
  dryRun?: UpdateDryRun;
};

/** Whose save of an entry it was, and how it was asked: what an answer as their read needs. */
export type SavedEntryParams = Pick<
  UpdateEntryWriteParams,
  | "collectionName"
  | "user"
  | "overrideAccess"
  | "routeAuthorized"
  | "authenticatedScope"
  | "context"
  | "request"
> &
  Pick<UpdateEntryParams, "answers" | "dryRun"> & {
    locale?: string;
    depth?: number;
  };

/** The read by id a save's answer is made with where its caller's read is limited. */
export type ReadEntryAsCaller = (
  read: Omit<SavedEntryParams, "routeAuthorized" | "answers" | "dryRun"> & {
    entryId: string;
    routeAuthorized: false;
    fallbackLocale: false;
    includeWorkingDraft: true;
    status?: "all";
  }
) => Promise<CollectionServiceResult>;

/** The Drizzle select surface a main row's structures are read through. */
export interface StructureSelect {
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): Promise<Record<string, unknown>[]>;
      };
    };
  };
}

/**
 * What {@link CollectionMutationService.judgeEntryUpdate} answers: whether the
 * update is allowed now, and whether it still is of the row a transaction has
 * locked. Named so a published declaration states the transaction type from
 * `@nextlyhq/adapter-drizzle`, which `nextly` depends on, rather than whichever
 * adapter's re-export the compiler reaches first.
 */
export interface EntryUpdateJudgement {
  allowed: boolean;
  stillAllowed(tx: TransactionContext): Promise<boolean>;
}
