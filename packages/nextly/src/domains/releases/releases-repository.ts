/**
 * Repository for `nextly_releases` and `nextly_release_members`.
 *
 * Built on the same narrow database port the versions repository uses, so one
 * instance works with either the adapter or a transaction context. Column
 * names are the Drizzle property names (camelCase); the adapter maps them to
 * snake_case.
 *
 * The reads here answer only "which memberships exist"; whether a membership
 * is IN EFFECT is `resolveReleaseEffect`'s judgement, and keeping that in one
 * pure place is what stops a read and the materialisation that follows it
 * disagreeing about the same release.
 *
 * @module domains/releases/releases-repository
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { getDialectTables } from "../../database/index";
import { NextlyError } from "../../errors";
import { getNextlyLogger } from "../../observability/logger";
import { readRevalidateConfig } from "../../revalidation/intent-builders";
import type {
  CacheRevalidator,
  RevalidateConfig,
  RevalidationIntent,
} from "../../revalidation/types";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { releasesTables } from "../../schemas/releases";
import {
  RELEASE_ASSEMBLABLE_FROM,
  RELEASE_ASSEMBLABLE_WITH_PUBLISH_FROM,
  RELEASE_CANCELLABLE_FROM,
  RELEASE_DELETABLE_FROM,
  RELEASE_STATES,
  RELEASE_STATES_AFFECTING_CONTENT,
  type ReleaseMemberAction,
  type ReleaseKind,
  type ReleaseState,
} from "../../schemas/releases/types";
import type { VersionScopeKind } from "../../schemas/versions/types";
import type { RowLockServer } from "../../shared/lib/row-lock";
import { uuidV7 } from "../../utils/uuid-v7";
import { rowLockServer } from "../audit/audit-log-writer";
import { recordSettingsActivityIn } from "../audit/record-settings-activity";
import type { OperationalNoticeKind } from "../notices/notice-kinds";
import {
  NoticesService,
  noticeDedupeKey,
  type NoticesDb,
  type NoticesWriter,
} from "../notices/notices-service";
import type {
  VersionsDbApi,
  VersionsSelectOptions,
  VersionsWhere,
  VersionsWhereCondition,
} from "../versions/db-api";

import type { RELEASE_ACTIVITY_COLLECTION } from "./release-activity";
import {
  tallyByDay,
  placedWithinCondition,
  type ReleaseCalendarDay,
  type ReleaseTimeSpan,
  type ZonedDay,
} from "./release-calendar";
import { isDueAt, releaseDueCondition } from "./release-due";
import {
  documentEventPayload,
  hasStartedAt,
  keptAsRecord,
  readOneUnderLock,
  recordReleaseEvent,
  type ReleaseContentEventKind,
  runHistoryOf,
  SYSTEM_RELEASE_EVENT_ACTOR,
  type ReleaseEventActor,
  type ReleaseEventInput,
  type ReleaseStopReason,
  type LockingReadTx,
  type ReleaseEventTx,
  type ReleaseRunHistory,
} from "./release-events";
import { releaseMemberKey } from "./release-member-key";
import type { enqueueReleaseNoticeEmail } from "./release-notice-email";
import { RELEASE_OVERDUE_NOTICE } from "./release-overdue-notice";
import {
  asJson,
  enqueueReleasePublisherAlerts,
  type ReleasePublisherAlertsInput,
} from "./release-publisher-alerts";
import type {
  ReleaseRecheckDocument,
  ReleaseRecheckTarget,
} from "./release-recheck";
import { releaseRevalidationIntent } from "./release-revalidation";
import { endSetAsideReleaseIn, type ReleaseRunEnds } from "./release-run-rows";
import { NO_DECISIONS } from "./release-scope";
import type { ReleaseDecisions } from "./release-scope";
import { RELEASE_STOPPED_NOTICE } from "./release-stopped-notice";
import {
  RELEASE_MEMBERS_TABLE as MEMBERS,
  RELEASES_TABLE as RELEASES,
} from "./release-tables";
import {
  overdueCutoff,
  releaseTabQuery,
  type ReleaseAttentionReason,
  type ReleaseTab,
  type ReleaseTabOrder,
  type ReleaseTabQuery,
} from "./release-tabs";
import type { DueMember } from "./resolve-release-effect";
import {
  resolveReleaseEffect,
  winnerAuthorCanAct,
} from "./resolve-release-effect";
import { invalidateTransitionCacheFor } from "./transition-cache-registry";

/**
 * The database surface this repository needs.
 *
 * Aliased rather than restated: it is the same narrow port — insert, select,
 * update, delete — and a second declaration of the same shape would drift from
 * this one silently, which is the divergence this codebase has a rule about.
 */
/**
 * The versions port, plus the one capability materialisation needs.
 *
 * `VersionsDbApi.update` returns nothing, which is enough for everything that
 * edits a stored version. Marking a release published is different: it is a
 * state transition that must happen exactly once even though the runner
 * delivering it is AT-LEAST-ONCE, so the write has to say whether it was the
 * one that moved the row. Widened here rather than in the versions port,
 * because that port's own note says any widening should be a deliberate act.
 */
export type ReleasesDbApi = Omit<VersionsDbApi, "select"> & {
  /**
   * The versions port's select, with the text-matching operator the list
   * search needs. Widened here rather than in the versions port, which says a
   * widening there should be a deliberate act for its own readers.
   */
  select<T = unknown>(
    table: string,
    options?: ReleasesSelectOptions
  ): Promise<T[]>;
  /**
   * How many rows match, counted by the database.
   *
   * A list's total is the count of everything its query matches, and the only
   * other way to learn that number is to read every matching row and measure
   * the array — which transfers the whole table to report one integer.
   */
  count(table: string, options?: { where?: ReleasesWhere }): Promise<number>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: VersionsWhere
  ): Promise<number>;
  /**
   * Run `work` so that either all of its writes land or none do.
   *
   * REQUIRED rather than optional, which is safe for a reason worth stating:
   * the transaction context cannot satisfy `ReleasesDbApi` in the first place,
   * because it carries no `updateCount` of the adapter's shape — so the only
   * thing that ever satisfies this port is the adapter itself, and the adapter
   * always has a transaction. An optional member would buy nothing and would
   * hand every caller a silent non-atomic fallback to forget about.
   */
  transaction<T>(work: (tx: ReleasesTxApi) => Promise<T>): Promise<T>;
  // The rest of the notices service's surface, which owners' notices are
  // recorded through; only the adapter satisfies this port, and it has each.
} & Pick<NoticesDb, "dialect" | "tableExists" | "upsert" | "getDrizzle">;

/**
 * The database surface a release transition needs INSIDE a transaction.
 *
 * The statements the atomic paths perform, and no others: a fenced
 * compare-and-set on the release, the read of the revision that compare-and-set
 * is fenced on, the member write it guards, and the owner's notice a
 * transition records with it (`NoticesWriter`), with the job that emails the
 * notice's copy (`insert`, into the jobs table), and the reads it takes under
 * a row lock (`getDrizzle`). Each is declared
 * in the adapter's `TransactionContext` shape, narrowed to the where clause and
 * options this repository uses, so the transaction context satisfies it
 * without adapting. Kept separate from {@link ReleasesDbApi} rather than
 * reusing it, because a transaction context genuinely cannot do everything the
 * adapter can — declaring the wider type here would promise a caller counts,
 * nested transactions and revalidation that are either unavailable or actively
 * wrong before the commit.
 */
export interface ReleasesTxApi
  extends NoticesWriter,
    Pick<
      TransactionContext,
      "getDrizzle" | "savepoint" | "rollbackToSavepoint" | "releaseSavepoint"
    > {
  /**
   * Hold one row's lock until the transaction ends. Taken on the release
   * before its revision is read, so two membership changes to one release
   * queue behind each other rather than both reading the same revision and
   * the second missing its own fence.
   */
  lockRow(table: string, id: string): Promise<void>;
  select<T = unknown>(
    table: string,
    options?: VersionsSelectOptions
  ): Promise<T[]>;
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: { returning?: string[] | "*" }
  ): Promise<T>;
  delete(table: string, where: VersionsWhere): Promise<number>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: VersionsWhere
  ): Promise<number>;
}

/**
 * Rows created after `after` in created order: a later instant, or the same
 * instant and a later id. Members and releases both carry these two columns.
 * Written with the port's own operators, which have no "greater than": at or
 * after, and not the same.
 */
function addedAfter(after: { createdAt: Date; id: string }): ReleasesWhere {
  return {
    or: [
      {
        and: [
          { column: "createdAt", op: ">=", value: after.createdAt },
          { column: "createdAt", op: "!=", value: after.createdAt },
        ],
      },
      {
        and: [
          { column: "createdAt", op: "=", value: after.createdAt },
          { column: "id", op: ">=", value: after.id },
          { column: "id", op: "!=", value: after.id },
        ],
      },
    ],
  };
}

/**
 * Releases after `after` in the soonest order (`scheduleOrderQuery`): a later
 * scheduled instant, with none after every instant, then by {@link addedAfter}
 * among releases sharing the instant. The same values the order sorts by, so a
 * read resuming here passes over no release a removal earlier in the order
 * would otherwise shift past it.
 */
function soonestAfter(after: {
  scheduledAt: Date | null;
  createdAt: Date;
  id: string;
}): ReleasesWhere {
  const sameInstantAfter = addedAfter(after);
  if (after.scheduledAt === null) {
    return {
      and: [{ column: "scheduledAt", op: "IS NULL" }, sameInstantAfter],
    };
  }
  return {
    or: [
      {
        and: [
          { column: "scheduledAt", op: ">=", value: after.scheduledAt },
          { column: "scheduledAt", op: "!=", value: after.scheduledAt },
        ],
      },
      { column: "scheduledAt", op: "IS NULL" },
      {
        and: [
          { column: "scheduledAt", op: "=", value: after.scheduledAt },
          sameInstantAfter,
        ],
      },
    ],
  };
}

/**
 * The rows a release holds: the one selection every read of membership uses,
 * so a list, a count and the limit judged under the release lock cannot come
 * to count different sets.
 */
function membersOf(releaseIds: readonly string[]) {
  // Inferred rather than annotated: it is read both through the port and
  // inside a transaction, whose where types differ only in name.
  return {
    and: [
      {
        column: "releaseId",
        op: "IN" as const,
        value: [...new Set(releaseIds)],
      },
    ],
  };
}
/**
 * Read ONLY to answer whether a member's author may still act, and whether a
 * stopped release's owner still has an account to be told on. This module
 * owns no user behaviour and writes nothing here; the alternative is resolving
 * an identity per document on the hot read path, which is the cost the whole
 * memo in `pending-transition-cache` exists to avoid.
 */
const USERS = "users";

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const USER_ID_CHUNK = 500;

/**
 * People told per transaction by the publishers' job: each commits on its own,
 * so the job's writes are never one long transaction.
 */
const PUBLISHER_CHUNK = 100;

/**
 * The publishers' job's people, in the order of their alerts' unique key
 * (the notice's dedupe key, a hex digest), as the unique index stores them.
 *
 * Two runs of the job at once write the same alerts. On MySQL a run whose
 * insert meets the other's uncommitted row waits for a shared lock that also
 * covers the gap before that row; were the other run's next insert to fall
 * in that gap, it would wait on the first in turn, and MySQL would end one of
 * them as a deadlock. Written in key order, every later insert lands after
 * the row being waited on, never in the gap before it, so the waiting run
 * only waits. The order of the writes changes nothing else, on any dialect.
 */
function inUniqueKeyOrder<TData>(
  kind: OperationalNoticeKind<TData>,
  input: Pick<ReleasePublisherAlertsInput, "releaseId" | "occurrence">,
  userIds: readonly string[]
): string[] {
  // The key `NoticesService.record` writes: the person, the kind and its
  // subject type, the release and the occurrence.
  const keyed = userIds.map(userId => ({
    userId,
    key: noticeDedupeKey({
      userId,
      kind: kind.key,
      subjectType: kind.subjectType,
      subjectId: input.releaseId,
      occurrence: input.occurrence,
    }),
  }));
  // Lowercase hex, so code-unit order is the index's order under MySQL's
  // case-insensitive collations and under a binary one alike.
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.map(entry => entry.userId);
}

/**
 * Of these people, the ones whose account still exists, read on `tx` or the
 * pool: one statement per {@link USER_ID_CHUNK} ids rather than one per person.
 */
async function existingUsers(
  tx: Pick<ReleasesTxApi, "select">,
  userIds: readonly string[]
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let at = 0; at < userIds.length; at += USER_ID_CHUNK) {
    const rows = await tx.select<{ id: string }>(USERS, {
      columns: ["id"],
      where: {
        and: [
          {
            column: "id",
            op: "IN",
            value: userIds.slice(at, at + USER_ID_CHUNK),
          },
        ],
      },
    });
    for (const row of rows) found.add(String(row.id));
  }
  return found;
}

/**
 * Queue the email of a notice just recorded on `tx` (`release-notice-email`), loading that module
 * here rather than at import. It brings the notices' email job and the email queue, which the
 * request and dispatcher paths that import this repository without recording a notice never run;
 * a started process has it loaded already, since the job registry registers its job at boot.
 */
async function queueReleaseNoticeEmail(
  ...args: Parameters<typeof enqueueReleaseNoticeEmail>
): Promise<void> {
  const email = await import("./release-notice-email");
  await email.enqueueReleaseNoticeEmail(...args);
}

/** One release to stop, with the instant the pass planned against. */
export interface BlockRequest {
  id: string;
  scheduledAt: Date;
  /**
   * The revision the caller judged the release at, when it judged one: the
   * stop then misses if anything about the release moved since, as a
   * schedule does.
   */
  revision?: number;
  /**
   * Why the caller is stopping this release, for its `release.stopped`
   * webhook event only: the stop itself is the same whatever the reason.
   */
  reason?: ReleaseStopReason;
}

/** The document a member points at. */
export interface DocumentRef {
  scopeKind: VersionScopeKind;
  scopeSlug: string;
  entryId: string;
  /** `null` is the unlocalized document. */
  locale: string | null;
}

/**
 * Which end of the scheduled timeline a release listing is taken from.
 *
 * Named rather than a boolean, because both ends are real questions and neither
 * is the negation of the other: `"latest"` serves "what happened recently",
 * `"soonest"` serves "what ships next". A `soonestFirst: false` would read as
 * the absence of a preference rather than as the other choice.
 */
export const RELEASE_LIST_ORDERS = ["soonest", "latest"] as const;

/**
 * Declared as a const array with the type DERIVED from it, the way this
 * codebase spells every other closed vocabulary. A bare type union has no
 * runtime form, so nothing can check a value against it -- and this particular
 * field fails silently when unchecked: an unrecognised order does not throw and
 * does not return nothing, it returns the OPPOSITE END of the schedule, which
 * reads as a working query.
 */
export type ReleaseListOrder = (typeof RELEASE_LIST_ORDERS)[number];

/**
 * A condition the release list can put to the database: the versions port's
 * operators, plus the one the search uses to match text.
 */
export interface ReleasesWhereCondition
  extends Omit<VersionsWhereCondition, "op"> {
  op: VersionsWhereCondition["op"] | "ICONTAINS";
}

/** A where clause over {@link ReleasesWhereCondition}s. */
export interface ReleasesWhere {
  and?: (ReleasesWhereCondition | ReleasesWhere)[];
  or?: (ReleasesWhereCondition | ReleasesWhere)[];
}

/** The versions port's select options, over the wider where clause. */
export interface ReleasesSelectOptions
  extends Omit<VersionsSelectOptions, "where"> {
  where?: ReleasesWhere;
}

/**
 * What narrows a release listing, whichever way it is ordered or paged.
 */
export interface ReleaseListFilters {
  /** Only these releases. An empty list means none, not "no filter". */
  ids?: string[];
  state?: string;
  /** Only releases of this kind: `release` leaves out single-document ones. */
  kind?: ReleaseKind;
  scheduledAfter?: Date;
  scheduledBefore?: Date;
  /**
   * Only releases placed in this span, from `start` up to but not including
   * `end`: a day in a zone, as `zonedDay` works it out. A published release is
   * placed at the instant it went out, any other at its scheduled instant
   * (`placedWithinCondition`).
   */
  placedWithin?: ReleaseTimeSpan;
  /**
   * Text the title or the description contains, without regard to case.
   * Matched literally: `%` and `_` are characters to find, not wildcards.
   */
  search?: string;
}

/**
 * One page of a release listing.
 *
 * `tab` takes the tab's own conditions and order; without one, the filters are
 * ordered by scheduled instant, latest first unless `order` says otherwise.
 */
export interface ReleasePageQuery extends ReleaseListFilters {
  tab?: ReleaseTab;
  /** One part of the attention tab only. Ignored with any other tab. */
  reason?: ReleaseAttentionReason;
  /** The moment overdue is judged at. Required with a tab. */
  now?: Date;
  order?: ReleaseListOrder;
  offset?: number;
  limit?: number;
}

export interface ReleasePage {
  rows: ReleaseRow[];
  /** Every release the query matches, across all pages. */
  total: number;
}

/**
 * The search, as a condition that ignores case on every engine.
 *
 * `ICONTAINS` is the adapter's literal substring match without regard to
 * case, even under a case-sensitive collation: a typed `%` or `_` is searched for,
 * not read as a wildcard, and a MySQL column under a case-sensitive collation
 * still matches "Spring" for "spring".
 */
export function releaseSearchCondition(
  column: "title" | "description",
  search: string
): ReleasesWhereCondition {
  return { column, op: "ICONTAINS", value: search };
}

export interface ReleaseRow {
  id: string;
  title: string;
  description: string | null;
  scheduledAt: Date | null;
  timezone: string | null;
  state: ReleaseState;
  kind: ReleaseKind;
  publishedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  revision: number;
}

/**
 * How many documents a release holds, and what it does with them.
 */
export interface ReleaseMemberCounts {
  total: number;
  /** Documents the release puts live. */
  goLive: number;
  /** Documents the release takes down. */
  comeDown: number;
}

/** A field a rename can change. */
export type ReleaseDetailsField = "title" | "description";

/**
 * What a rename wrote: the release as the write left it, and which fields it
 * changed (none when the release already read that way).
 */
export interface ReleaseDetailsWrite {
  row: ReleaseRow;
  changed: ReleaseDetailsField[];
}

export interface ReleaseMemberRow {
  id: string;
  releaseId: string;
  scopeKind: VersionScopeKind;
  scopeSlug: string;
  entryId: string;
  locale: string | null;
  action: ReleaseMemberAction;
  memberKey: string;
  /**
   * 1 for the member of a single-document release, null otherwise: the column
   * the database holds unique per release, so a single release cannot take a
   * second member. Written by {@link ReleasesRepository.addMember} from the
   * release's kind.
   */
  singleSlot: number | null;
  createdBy: string | null;
  createdAt: Date;
}

/**
 * A member as the drain reads it: with its applied mark.
 *
 * Internal bookkeeping, kept off {@link ReleaseMemberRow} so no member read
 * a caller receives (the Direct API, REST) carries it: every read of that
 * shape selects {@link MEMBER_COLUMNS}, and only {@link
 * ReleasesRepository.listMembersOf}, the drain's read, adds the mark.
 */
export interface DrainMemberRow extends ReleaseMemberRow {
  /**
   * The release revision this member's action was last applied for, or null
   * when no write of it has landed. Written only in the transaction of the
   * content write itself; see {@link recordMemberApplied}. Read it through
   * {@link memberAppliedFor}, never on its own: a mark for any revision but
   * the release's current one describes a release that has since moved.
   */
  appliedRevision: number | null;
}

/**
 * The columns of {@link ReleaseMemberRow}, which every member read a caller
 * receives selects. Listed rather than left to `SELECT *`, so a bookkeeping
 * column the table gains (the applied mark) never reaches a response.
 */
const MEMBER_COLUMNS = [
  "id",
  "releaseId",
  "scopeKind",
  "scopeSlug",
  "entryId",
  "locale",
  "action",
  "memberKey",
  "singleSlot",
  "createdBy",
  "createdAt",
] as const satisfies readonly (keyof ReleaseMemberRow)[];

/**
 * Fails to compile when {@link ReleaseMemberRow} gains a field the list above
 * leaves out, which would otherwise read back as undefined from every member
 * read.
 */
type UnselectedMemberField = Exclude<
  keyof ReleaseMemberRow,
  (typeof MEMBER_COLUMNS)[number]
>;
type AssertEveryMemberFieldSelected = [UnselectedMemberField] extends [never]
  ? true
  : UnselectedMemberField;
const _everyMemberFieldSelected: AssertEveryMemberFieldSelected = true;

/**
 * Whether a member's action has been applied for the release as it now
 * stands: marked, by its own write, for exactly this revision.
 *
 * The ONE reading of the mark. Every move of a release raises its revision
 * (`advanceRevision`, and scheduling), so a mark left by an earlier pass is
 * stale the moment the release is rescheduled, cancelled, renamed or has its
 * membership changed, and nothing needs to clear it.
 */
export function memberAppliedFor(
  member: Pick<DrainMemberRow, "appliedRevision">,
  revision: number
): boolean {
  return member.appliedRevision === revision;
}

/**
 * Take a member's applied mark back, inside the transaction of a write that
 * left its document without the member's action: a hook that writes the
 * document back after the action's own write committed, say. Idempotent.
 */
export async function forgetMemberApplied(
  tx: Pick<ReleasesTxApi, "updateCount">,
  memberId: string
): Promise<void> {
  await tx.updateCount(
    MEMBERS,
    { appliedRevision: null },
    { and: [{ column: "id", op: "=", value: memberId }] }
  );
}

/**
 * Mark a member applied for `revision`, inside the transaction of the content
 * write that applied it, so the mark commits exactly when the write does: a
 * write that rolls back leaves no mark, and one that commits cannot be left
 * without it.
 *
 * Every other member naming the same document loses its mark in the same
 * transaction. The document now carries THIS member's action, so a mark that
 * said another member's action was in place is no longer true of it: without
 * this, a release whose member lost the document to another release's write,
 * and later won it back, would be passed over with the other action in place.
 *
 * The first member a run applies also records that its release started
 * publishing, in this same transaction (`recordRunStart`).
 *
 * Idempotent: a write that runs its transaction again writes the same values.
 */
export async function recordMemberApplied(
  tx: ReleaseEventTx & LockingReadTx & Pick<ReleasesTxApi, "lockRow">,
  member: { id: string; revision: number; ref: DocumentRef },
  server: RowLockServer
): Promise<void> {
  await holdRunningRelease(tx, member, server);
  await markMemberApplied(tx, member);
  await recordRunStart(tx, member);
}

/**
 * Hold the release a member belongs to for the rest of the content write, or
 * refuse the write unless that release is still the run the write was
 * planned for: still there, still `scheduled`, at the revision the run
 * planned against, and still holding the member. A release deleted,
 * cancelled, rescheduled, renamed, or with its documents or their actions
 * changed since has moved on, every such move raises its revision, and the
 * document must not take an action the release no longer asks for.
 *
 * The release row is locked first, as every release write takes it, and the
 * release and the member are then read again under lock. A move of the
 * release is a write on the same row, so it either committed before this
 * lock and is seen, or waits for this write, which then records the run's
 * start. The reads are locked ones because a plain read on MySQL would answer
 * from the snapshot taken before the move committed. The member's own release
 * is read first, plainly: a member never moves between releases.
 */
async function holdRunningRelease(
  tx: ReleaseEventTx & LockingReadTx & Pick<ReleasesTxApi, "lockRow">,
  member: { id: string; revision: number },
  server: RowLockServer
): Promise<void> {
  const [row] = await tx.select<{ releaseId: string }>(MEMBERS, {
    columns: ["releaseId"],
    where: { and: [{ column: "id", op: "=", value: member.id }] },
  });
  if (
    row !== undefined &&
    (await isRunAsPlanned(tx, row.releaseId, member, server))
  ) {
    return;
  }
  throw NextlyError.conflict({
    logContext: {
      reason: "release-moved-during-write",
      memberId: member.id,
      revision: member.revision,
    },
  });
}

/** Whether release `releaseId`, read under its lock, is the run as planned. */
async function isRunAsPlanned(
  tx: ReleaseEventTx & LockingReadTx & Pick<ReleasesTxApi, "lockRow">,
  releaseId: string,
  member: { id: string; revision: number },
  server: RowLockServer
): Promise<boolean> {
  await tx.lockRow(RELEASES, releaseId);
  const { nextlyReleases: releases, nextlyReleaseMembers: members } =
    releasesTables(server.dialect);
  const release = await readOneUnderLock(tx, server, releases, releaseId, {
    state: releases.state,
    revision: releases.revision,
  });
  if (
    release?.state !== "scheduled" ||
    Number(release.revision) !== member.revision
  ) {
    return false;
  }
  const held = await readOneUnderLock(tx, server, members, member.id, {
    id: members.id,
  });
  return held !== undefined;
}

/**
 * Record that this member's release started publishing at `member.revision`,
 * unless an earlier write of the same run already did: the event a deletion
 * reads to know the release put content live.
 *
 * In the transaction of the content write that applied the member, so the
 * start stands exactly when a document of the run was written. The release
 * is read from the member, since the run names only the member.
 */
async function recordRunStart(
  tx: ReleaseEventTx,
  member: { id: string; revision: number }
): Promise<void> {
  const [row] = await tx.select<{ releaseId: string }>(MEMBERS, {
    columns: ["releaseId"],
    where: { and: [{ column: "id", op: "=", value: member.id }] },
  });
  if (row === undefined) return;
  if (await hasStartedAt(tx, row.releaseId, member.revision)) return;
  await recordReleaseEvent(tx, row.releaseId, {
    kind: "started",
    actor: SYSTEM_RELEASE_EVENT_ACTOR,
    payload: { revision: member.revision },
  });
}

/**
 * Whether an earlier pass wrote part of these releases: a member holds a
 * receipt for its release's current revision. Read on `tx`, the stop's own,
 * in runs of release ids ({@link idBatches}), so a component of more releases
 * than one statement may bind is still asked whole; each run's receipts are
 * judged against that run's own releases.
 */
async function componentBegun(
  tx: ReleasesTxApi,
  ids: readonly string[]
): Promise<boolean> {
  for (const run of idBatches(ids)) {
    const releases = await tx.select<{ id: string; revision: number }>(
      RELEASES,
      {
        columns: ["id", "revision"],
        where: { and: [{ column: "id", op: "IN", value: run }] },
      }
    );
    const revisionOf = new Map(releases.map(row => [row.id, row.revision]));
    const receipts = await tx.select<{
      releaseId: string;
      appliedRevision: number | null;
    }>(MEMBERS, {
      columns: ["releaseId", "appliedRevision"],
      where: {
        and: [
          { column: "releaseId", op: "IN", value: run },
          { column: "appliedRevision", op: "IS NOT NULL" },
        ],
      },
    });
    if (
      receipts.some(
        receipt => receipt.appliedRevision === revisionOf.get(receipt.releaseId)
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Move the applied mark to this member, off any other naming its document. */
async function markMemberApplied(
  tx: Pick<ReleasesTxApi, "updateCount">,
  member: { id: string; revision: number; ref: DocumentRef }
): Promise<void> {
  await tx.updateCount(
    MEMBERS,
    { appliedRevision: null },
    {
      and: [
        { column: "scopeKind", op: "=", value: member.ref.scopeKind },
        { column: "scopeSlug", op: "=", value: member.ref.scopeSlug },
        { column: "entryId", op: "=", value: member.ref.entryId },
        { column: "id", op: "!=", value: member.id },
        { column: "appliedRevision", op: "IS NOT NULL" },
      ],
    }
  );
  await tx.updateCount(
    MEMBERS,
    { appliedRevision: member.revision },
    { and: [{ column: "id", op: "=", value: member.id }] }
  );
}

/** A release flush that failed: never thrown, since the write it follows is committed. */
function logReleaseFlushFailure(error: unknown): void {
  getNextlyLogger().warn({
    kind: "release-cache-flush-failed",
    message:
      "A release changed its documents, but their cached reads could not be expired",
    error: error instanceof Error ? error.message : String(error),
  });
}

/** An instant as an event payload keeps it, whatever the driver returned. */
function isoOf(value: Date | string | number): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/**
 * The event a schedule records, from the release as the move found it.
 *
 * A reschedule is a move of a release that already had an instant it was
 * waiting for (`scheduled`) or stopped at (`blocked`); a draft scheduled, or
 * a cancelled release put back on, is scheduled afresh.
 */
function scheduleEvent(
  before: Pick<ReleaseRow, "state" | "scheduledAt">,
  at: Date,
  timezone: string,
  intent: "schedule" | "publish-now"
): Pick<ReleaseEventInput, "kind" | "payload" | "fromState" | "toState"> {
  const states = { fromState: before.state, toState: "scheduled" };
  if (intent === "publish-now") return { kind: "publishNow", ...states };
  if (
    (before.state === "scheduled" || before.state === "blocked") &&
    before.scheduledAt !== null &&
    before.scheduledAt !== undefined
  ) {
    return {
      kind: "rescheduled",
      payload: { from: isoOf(before.scheduledAt), at: isoOf(at), timezone },
      ...states,
    };
  }
  return { kind: "scheduled", payload: { at: isoOf(at), timezone }, ...states };
}

/**
 * One event per field a details change wrote, by `by`, in its transaction:
 * a rename names the title it had and the one it now has.
 */
async function recordDetailsEvents(
  record: (event: ReleaseEventInput) => Promise<void>,
  write: {
    current: Pick<ReleaseRow, "title">;
    next: Pick<ReleaseRow, "title">;
    changed: readonly ReleaseDetailsField[];
  },
  by: ReleaseEventActor
): Promise<void> {
  if (write.changed.includes("title")) {
    await record({
      kind: "renamed",
      actor: by,
      payload: { from: write.current.title, to: write.next.title },
    });
  }
  if (write.changed.includes("description")) {
    await record({ kind: "descriptionChanged", actor: by });
  }
}

export interface NewRelease {
  title: string;
  description?: string | null;
  /** `release` when not given. Fixed once the release exists. */
  kind?: ReleaseKind;
  createdBy?: string | null;
}

export interface NewReleaseMember extends DocumentRef {
  releaseId: string;
  action: ReleaseMemberAction;
  createdBy?: string | null;
}

/**
 * A release as it is first written: a draft, holding nothing, at revision 0.
 *
 * The one shape of a new release, so a release made on its own and one made
 * in the same step as its documents are the same row, and so a caller can
 * check documents against the release before it is written.
 */
export function draftReleaseRow(input: NewRelease): ReleaseRow {
  const now = new Date();
  return {
    // Time-ordered, because the list breaks ties on the id: SQLite stores
    // instants in whole seconds, so releases made within one second share a
    // creation time, and only an id that rises in creation order keeps
    // "newest first" true among them. A random id would order them by chance.
    id: uuidV7(),
    title: input.title,
    description: input.description ?? null,
    scheduledAt: null,
    timezone: null,
    // A new release is always assembled before it is scheduled, so it
    // starts in the one state the read rule never consults.
    state: "draft",
    kind: input.kind ?? "release",
    publishedAt: null,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
  };
}

/**
 * Record `event`, a change to release `releaseId`, on `tx`, the change's own
 * transaction: in the release's history, and, for a change a person or a key
 * made, as its activity row (`recordReleaseChangeIn`), so the two are written
 * together or not at all. Every event of a change made through this
 * repository is recorded through here; the drain's start of a run, made in
 * a content write's transaction, is the system's and writes its history
 * alone.
 */
async function recordChange(
  tx: ReleasesTxApi,
  releaseId: string,
  event: ReleaseEventInput,
  server: RowLockServer
): Promise<void> {
  await recordReleaseEvent(tx, releaseId, event, server);
  await recordReleaseChangeIn(tx, releaseId, event);
}

/**
 * The namespace a release's activity rows are filed under
 * (`RELEASE_ACTIVITY_COLLECTION`), spelled here so the repository loads no
 * more modules for it; the type holds it to the writer's constant.
 */
const RELEASE_ROWS_NAMESPACE: typeof RELEASE_ACTIVITY_COLLECTION =
  "content-releases";

/** The activity row one person's change to a release writes. */
interface ReleaseChangeRow {
  action: "create" | "update" | "delete";
  /** What a person did beyond a change of the release's own details. */
  operation?: string;
  /** For a change of its details: which moved, by name. */
  changedFields?: readonly string[];
}

/**
 * What each release event a person's change records says in the activity
 * log: the row's action and the `operation` it names, or nothing for an
 * event recorded another way. A rename and a new description are one change
 * of the release's details, recorded as one row by the change itself
 * (`updateReleaseDetails`), not one per event; a run started, published or
 * stopped by the drain is the release's run row (`release-run-rows`).
 */
const CHANGE_ROWS: Readonly<
  Partial<Record<ReleaseContentEventKind, ReleaseChangeRow>>
> = {
  created: { action: "create" },
  deleted: { action: "delete" },
  scheduled: { action: "update", operation: "scheduled" },
  rescheduled: { action: "update", operation: "rescheduled" },
  publishNow: { action: "update", operation: "publish-now" },
  cancelled: { action: "update", operation: "cancelled" },
  documentAdded: { action: "update", operation: "member-added" },
  documentRemoved: { action: "update", operation: "member-removed" },
  documentActionChanged: {
    action: "update",
    operation: "member-action-changed",
  },
};

/** Who a release event's row names: a person, a key, or no one. */
function requestActorOf(actor: ReleaseEventActor): RequestActor | null {
  switch (actor.kind) {
    case "person":
      return { type: "user", id: actor.userId };
    case "apiKey":
      return { type: "apiKey", id: actor.keyId };
    case "system":
      return null;
  }
}

/**
 * Record, in `tx`, the activity row of the release event `event` about
 * release `releaseId`, written in the same transaction just before. The row
 * names the release by its id and its title as the transaction now reads it,
 * the state it is in, and for a change to one of its documents that
 * document, as the event names it: its collection or Single, its id, its
 * language and the action it is set to, never anything it holds.
 *
 * Nothing for an event the system recorded (the drain, or trusted code that
 * names no one), or one recorded another way ({@link CHANGE_ROWS}). A row the
 * log refuses fails the change, unless the log is behind the code
 * (`recordSettingsActivityIn`).
 */
async function recordReleaseChangeIn(
  tx: ReleasesTxApi,
  releaseId: string,
  event: ReleaseEventInput
): Promise<void> {
  const row = CHANGE_ROWS[event.kind];
  if (row === undefined) return;
  await writeReleaseRowIn(tx, releaseId, event.actor, {
    ...row,
    ...memberOf(event),
  });
}

/**
 * Write, in `tx`, the activity row of a person's change to release
 * `releaseId`, as `by`: named by the release's id and its title as the
 * transaction reads it, with the state it is in (for a deletion, the one it
 * was deleted in, read before the release's row goes). Nothing for the
 * system, or for a release this transaction no longer holds. Through the
 * strict path (`recordSettingsActivityIn`).
 */
async function writeReleaseRowIn(
  tx: ReleasesTxApi,
  releaseId: string,
  by: ReleaseEventActor,
  row: ReleaseChangeRow & { member?: Record<string, unknown> }
): Promise<void> {
  const actor = requestActorOf(by);
  if (actor === null) return;
  const [release] = await tx.select<{ title: string; state: string }>(
    RELEASES,
    {
      columns: ["title", "state"],
      where: { and: [{ column: "id", op: "=", value: releaseId }] },
    }
  );
  if (release === undefined) return;
  await recordSettingsActivityIn(tx, {
    action: row.action,
    collection: RELEASE_ROWS_NAMESPACE,
    entityId: releaseId,
    entityTitle: release.title,
    ...(row.changedFields === undefined
      ? {}
      : { changedFields: row.changedFields }),
    metadata: {
      state: release.state,
      ...(row.operation === undefined ? {} : { operation: row.operation }),
      ...(row.member === undefined ? {} : { member: row.member }),
    },
    actor,
  });
}

/** What a member's row keeps of the document an event names: who it is, never what it holds. */
const MEMBER_KEYS = [
  "scopeKind",
  "scopeSlug",
  "entryId",
  "locale",
  "action",
  "from",
] as const;

/**
 * The document a membership event names (`documentEventPayload`), by the
 * keys {@link MEMBER_KEYS} lists and no other, so a key the event's payload
 * gains later reaches no row unreviewed; nothing for an event about none.
 */
function memberOf(event: ReleaseEventInput): {
  member?: Record<string, unknown>;
} {
  const payload = event.payload;
  if (
    payload === undefined ||
    payload === null ||
    typeof payload.entryId !== "string"
  ) {
    return {};
  }
  const member: Record<string, unknown> = {};
  for (const key of MEMBER_KEYS) {
    if (key in payload) member[key] = payload[key];
  }
  return { member };
}

/**
 * Lock, on `tx` and before any row of its own, the account of the person
 * `by` names: the first lock of every change a person makes to a release.
 * Their history event and their activity row both check that account under
 * its lock when they are written, after the release's own rows; taken first,
 * a change holds the account before the rows it owns, as a deletion of the
 * account does, so neither waits on the other. A key and the system lock no
 * account. SQLite takes no row lock.
 */
async function lockActorFirst(
  tx: ReleasesTxApi,
  by: ReleaseEventActor,
  server: RowLockServer
): Promise<void> {
  if (by.kind !== "person") return;
  // The existence-check lock every write naming a person takes, as the
  // event's own read of their name does (`readOneUnderLock`); a change
  // names one person, so there is no order among accounts to keep.
  const users = getDialectTables(server.dialect).users;
  await readOneUnderLock(tx, server, users, by.userId, { id: users.id });
}

/**
 * Write a new release and its `release-created` event, by `by`, on `tx`.
 *
 * The id is generated before the insert and the insert asks for nothing
 * back, because MySQL has no RETURNING: a repository that read the inserted
 * row from the insert result would work on SQLite and Postgres and hand back
 * `undefined` on MySQL. `server` is this database's row-lock facts, which
 * the event needs to read a person's name under lock.
 */
async function insertRelease(
  tx: ReleasesTxApi,
  row: ReleaseRow,
  by: ReleaseEventActor,
  server: RowLockServer
): Promise<void> {
  await tx.insert(RELEASES, { ...row }, { returning: [] });
  await recordChange(tx, row.id, { kind: "created", actor: by }, server);
}

/**
 * Write one member of a release, and its `release-document-added` event, by
 * `by`, on `tx`. `kind` is the release's stored kind, read under its lock by
 * the caller, and `server` the row-lock facts, as for `insertRelease`.
 *
 * The one write of a member, for adding one document and for adding several
 * in one step, so the two cannot come to store a member differently.
 */
async function insertMember(
  tx: ReleasesTxApi,
  input: NewReleaseMember,
  kind: ReleaseKind,
  by: ReleaseEventActor,
  server: RowLockServer
): Promise<ReleaseMemberRow> {
  const member: ReleaseMemberRow = {
    // Time-ordered, so members added within one second — one stored
    // instant on SQLite — still list in the order they were added, which
    // `listMembers` promises by breaking creation-time ties on the id.
    id: uuidV7(),
    releaseId: input.releaseId,
    scopeKind: input.scopeKind,
    scopeSlug: input.scopeSlug,
    entryId: input.entryId,
    locale: input.locale,
    action: input.action,
    memberKey: releaseMemberKey(input.releaseId, input),
    // From the release's stored kind, read under the same lock rather
    // than taken from the caller, so no path that adds a member can
    // leave a single release's member without its slot — and so
    // unprotected.
    singleSlot: kind === "single" ? 1 : null,
    createdBy: input.createdBy ?? null,
    createdAt: new Date(),
  };
  // Client-side id and no RETURNING, for the reason `insertRelease` gives.
  await tx.insert(MEMBERS, { ...member }, { returning: [] });
  await recordChange(
    tx,
    input.releaseId,
    {
      kind: "documentAdded",
      actor: by,
      payload: documentEventPayload(member),
    },
    server
  );
  return member;
}

/**
 * What adding several documents in one step writes, and to which release.
 */
export interface MembersWrite {
  /** The release the documents join. */
  releaseId: string;
  /**
   * A new release to write first, in the same transaction, as
   * {@link draftReleaseRow} made it: `releaseId` must be its id. Nothing is
   * left of it when anything after it is refused.
   */
  create?: ReleaseRow;
  /** The documents, written in this order. Each names `releaseId`. */
  members: readonly NewReleaseMember[];
  /** The states the release may be in for the documents to land. */
  allowedStates: readonly ReleaseState[];
  /**
   * Asked, under the release-row lock and inside the transaction, how many
   * documents the release holds and how many of these it does not hold yet;
   * an error it returns refuses the whole step with nothing written.
   */
  refuseWhenHolding?: (held: number, adding: number) => NextlyError | null;
  /**
   * Schedule the release once its documents are in, from one of `from`, in
   * the same transaction: the last step of scheduling a document on its own.
   */
  schedule?: { at: Date; timezone: string; from: readonly ReleaseState[] };
  /** Who did it, recorded with each event. */
  by?: ReleaseEventActor;
}

/**
 * What a {@link MembersWrite} wrote: the release as the transaction left it,
 * and its new members in the order written.
 */
export interface MembersWritten {
  release: ReleaseRow;
  members: ReleaseMemberRow[];
}

/**
 * Refuse a {@link MembersWrite} whose rows name a release other than the one
 * it locks, fences and counts: a release to create under another id, or a
 * document naming another release, would land in a release nobody locked or
 * counted. Asked over the values in hand, before the transaction opens.
 */
function assertNamesOneRelease(write: MembersWrite): void {
  const others = write.members
    .map(member => member.releaseId)
    .filter(releaseId => releaseId !== write.releaseId);
  if (write.create !== undefined && write.create.id !== write.releaseId) {
    others.push(write.create.id);
  }
  if (others.length === 0) return;
  throw NextlyError.internal({
    logContext: {
      reason: "members-write-names-another-release",
      releaseId: write.releaseId,
      others,
    },
  });
}

/**
 * The key a batched lookup groups by.
 *
 * Exported and used by BOTH sides of that lookup so a caller cannot invent a
 * second spelling of the same document — two spellings would silently return
 * an empty member list, which reads exactly like "nothing is scheduled".
 */
/**
 * The due members of each document, keyed by ENTRY.
 *
 * By entry and not by entry-and-locale. A key carrying the locale produced two
 * groups for one document, each resolving its own winner — so an older
 * document-wide publish and a newer takedown could put the SAME id in both the
 * reveal and hide sets, and the two read paths then disagreed about it.
 *
 * A member whose release is not scheduled contributes nothing: an unscheduled
 * release is somebody still deciding, and consulting it would make adding a
 * document to a draft release change what readers see.
 */
function groupMembersByDocument(
  members: ReleaseMemberRow[],
  releases: Map<string, { scheduledAt: Date | null }>
): Map<string, DueMember[]> {
  const grouped = new Map<string, DueMember[]>();
  for (const member of members) {
    const release = releases.get(member.releaseId);
    if (release === undefined || release.scheduledAt === null) continue;
    const bucket = grouped.get(member.entryId) ?? [];
    bucket.push({
      memberId: member.id,
      releaseId: member.releaseId,
      action: member.action,
      scheduledAt: release.scheduledAt,
      createdAt: member.createdAt,
    });
    grouped.set(member.entryId, bucket);
  }
  return grouped;
}

/**
 * A membership change refused because its release is no longer in a state the
 * caller judged it could land on — scheduled, published or cancelled since —
 * or is not there at all. A conflict rather than a refusal of authority: a
 * retry judges the release as it now is.
 */
function releaseMovedConflict(
  releaseId: string,
  change: "add-member" | "remove-member" | "change-member-action"
): NextlyError {
  return NextlyError.conflict({
    logContext: { reason: "release-moved-since-judged", releaseId, change },
  });
}

/**
 * The most ids one lookup binds. SQLite binds at most 999 parameters a
 * statement by default, the fewest of the three dialects, so a list of ids is
 * read in runs of this many, leaving room for the statement's other
 * parameters.
 */
export const IDS_PER_LOOKUP = 500;

/** The due releases a walk reads holding its documents, and the documents past its bound. */
export interface DueHolders {
  holding: Array<{ release: ReleaseRow; members: ReleaseMemberRow[] }>;
  overflow: ReleaseRecheckDocument[];
}

/**
 * Where the next page of members ordered by (document, id) starts: after `last`, or, when its
 * document is past the bound (`skipDocument`), after every member of that document.
 */
function pageAfter(
  last: Pick<ReleaseMemberRow, "entryId" | "id">,
  skipDocument: boolean
): ReleasesWhere {
  const later = after("entryId", last.entryId);
  if (skipDocument) return later;
  return {
    or: [
      later,
      {
        and: [
          { column: "entryId", op: "=" as const, value: last.entryId },
          after("id", last.id),
        ],
      },
    ],
  };
}

/**
 * `column` strictly after `value`, spelled as at-or-after and not equal: the port's conditions
 * have no strict greater-than.
 */
function after(column: string, value: string): ReleasesWhere {
  return {
    and: [
      { column, op: ">=" as const, value },
      { column, op: "!=" as const, value },
    ],
  };
}

/** These ids, once each, in runs of at most {@link IDS_PER_LOOKUP}. */
export function idBatches(ids: readonly string[]): string[][] {
  const unique = [...new Set(ids)];
  const runs: string[][] = [];
  for (let start = 0; start < unique.length; start += IDS_PER_LOOKUP) {
    runs.push(unique.slice(start, start + IDS_PER_LOOKUP));
  }
  return runs;
}

/**
 * The members naming any of these documents, or any document of these
 * scopes, as conditions over the member index's leading columns: one per
 * scope, or, where documents are named, one per run of at most
 * {@link IDS_PER_LOOKUP} of that scope's documents, so no one statement binds
 * more than a dialect allows. Empty when nothing is named.
 */
function memberIndexConditions(
  named: readonly (
    | ReleaseRecheckDocument
    | Pick<ReleaseRecheckDocument, "scopeKind" | "scopeSlug">
  )[]
): ReleasesWhere[] {
  const byScope = new Map<
    string,
    { scopeKind: string; scopeSlug: string; entryIds: Set<string> | null }
  >();
  for (const item of named) {
    const key = JSON.stringify([item.scopeKind, item.scopeSlug]);
    const scope = byScope.get(key) ?? {
      scopeKind: item.scopeKind,
      scopeSlug: item.scopeSlug,
      entryIds: new Set<string>(),
    };
    // A whole scope named once covers every document of it.
    if (!("entryId" in item)) scope.entryIds = null;
    else scope.entryIds?.add(item.entryId);
    byScope.set(key, scope);
  }
  return [...byScope.values()].flatMap(scope => {
    const inScope = [
      { column: "scopeKind", op: "=" as const, value: scope.scopeKind },
      { column: "scopeSlug", op: "=" as const, value: scope.scopeSlug },
    ];
    if (scope.entryIds === null) return [{ and: inScope }];
    return idBatches([...scope.entryIds]).map(ids => ({
      and: [...inScope, { column: "entryId", op: "IN" as const, value: ids }],
    }));
  });
}

export function documentRefKey(ref: DocumentRef): string {
  return [ref.scopeKind, ref.scopeSlug, ref.entryId, ref.locale ?? ""]
    .map(encodeURIComponent)
    .join(":");
}

/**
 * The plain listing's order: by scheduled instant, latest first by default.
 *
 * The product read with no tab, as opposed to `findDueReleases`, which answers
 * the drain's question and nothing else. A window and a limit come from the
 * caller, because a release index and a dashboard widget ask with different
 * bounds, and the bounds are pushed to the database rather than filtered in
 * memory.
 *
 * 🔴 The direction decides WHICH END of the window a `limit` keeps, so it
 * belongs to the caller's question. Descending answers "what happened
 * recently" and stays this method's default; ascending answers "what ships
 * next", which under the descending order returns the FURTHEST-OUT releases
 * while looking correct.
 */
function scheduleOrderQuery(order?: ReleaseListOrder): ReleaseTabQuery {
  const direction = order === "soonest" ? "asc" : "desc";
  return {
    where: [],
    orderBy: [
      // NULLS LAST in BOTH directions, stated rather than defaulted. An
      // unscheduled draft has a null instant, and the default differs per
      // dialect — on PostgreSQL a descending order puts nulls first, so a
      // limited "what ships next" query would return drafts and omit every
      // scheduled release. Ascending is no safer left implicit: PostgreSQL
      // puts nulls last there while SQLite and MySQL put them first, so the
      // same query would answer differently per dialect. A draft is not the
      // next thing to ship under either direction.
      { column: "scheduledAt", direction, nulls: "last" },
      { column: "createdAt", direction },
      // `id` last, so the order is actually total. `createdAt` is not unique
      // and is stored coarsely enough for concurrent releases to tie —
      // especially on SQLite — and two drafts tie on a null `scheduledAt` as
      // well, so without this a limited page can return different rows across
      // query plans and dialects.
      //
      // Both tiebreakers follow `direction` rather than staying descending,
      // so a tie breaks toward the same end the primary key does: under
      // "soonest" the earlier-created of two releases sharing an instant
      // comes first, which is the one a reader means by "next".
      { column: "id", direction },
    ],
  };
}

/**
 * The filters on when a release happens, as conditions: each bound given, and
 * none for a bound left out.
 */
function scheduleWindowConditions(
  filters: Pick<
    ReleaseListFilters,
    "scheduledAfter" | "scheduledBefore" | "placedWithin"
  >
): (VersionsWhereCondition | VersionsWhere)[] {
  const conditions: (VersionsWhereCondition | VersionsWhere)[] = [];
  if (filters.scheduledAfter !== undefined) {
    conditions.push({
      column: "scheduledAt",
      op: ">=",
      value: filters.scheduledAfter,
    });
  }
  if (filters.scheduledBefore !== undefined) {
    conditions.push({
      column: "scheduledAt",
      op: "<=",
      value: filters.scheduledBefore,
    });
  }
  if (filters.placedWithin !== undefined) {
    // The same condition the calendar places a release on its day by, so a
    // day's list and the calendar's count of that day hold the same releases.
    conditions.push(placedWithinCondition(filters.placedWithin));
  }
  return conditions;
}

export class ReleasesRepository {
  /**
   * Where a stop records its owner's notice. Built over this repository's own
   * database, so every repository can stop a release and none can stop one
   * without the notice.
   */
  private readonly notices: NoticesService;
  /** Whether {@link noticesReady} has found the notices table. */
  private noticesSeen = false;

  /**
   * @param revalidator flushed when a release's SCHEDULE changes, so pages
   *   cached before it was scheduled stop serving past the transition. Taken at
   *   construction rather than per call: there is one place per runtime that
   *   knows how to reach the cache, and a per-call parameter is a thing 31 call
   *   sites can each forget. A runtime with no cache passes nothing.
   */
  /**
   * The server's row-lock facts, read from this repository's database, for
   * the locked reads an event naming a person takes.
   */
  private readonly lockServer: RowLockServer;

  constructor(
    private readonly db: ReleasesDbApi,
    private readonly revalidator?: CacheRevalidator,
    // Every collection's and Single's `revalidate` config, read once per
    // flush, so a release's flush skips what opts out and names its extra
    // tags, as any other write does. Without it every member is flushed with
    // its derived tags alone.
    private readonly revalidateConfigs?: () => Promise<{
      collections: ReadonlyArray<{ slug: string; revalidate?: unknown }>;
      singles: ReadonlyArray<{ slug: string; revalidate?: unknown }>;
    }>,
    // Everyone who may publish releases now, read on this same database and
    // on the pool: who a stopped or overdue release alerts beside its creator
    // (`tellAlert`). The install wires it (`wiredReleasesRepository`); a
    // repository built without it, for reads, alerts the creator alone.
    private readonly publishers: () => Promise<readonly string[]> = () =>
      Promise.resolve([])
  ) {
    this.lockServer = rowLockServer(db, db.dialect);
    this.notices = new NoticesService({
      db,
      // The runtime's own log, so a notices table not migrated yet is said
      // once rather than skipped in silence.
      logger: {
        warn: (message, context) =>
          getNextlyLogger().warn({
            kind: "notices-table-missing",
            message,
            ...context,
          }),
      },
    });
  }

  /**
   * Whether the notices table is there to record in, probed on the pool: what
   * every change that reports or fixes a release alert asks before opening
   * its transaction, never inside it, since a transaction holding the pool's
   * only connection would starve the probe. Once it has answered yes it stays
   * yes ({@link noticesSeen}), which a change reads inside its transaction to
   * leave the publishers' job unqueued while there is no table to tell them
   * in.
   */
  private async noticesReady(): Promise<boolean> {
    if (await this.notices.ready()) this.noticesSeen = true;
    return this.noticesSeen;
  }

  /**
   * Record a release event on `tx` with this database's row-lock facts, and
   * its activity row where a person or a key made the change (`recordChange`).
   */
  private recordEvent(
    tx: ReleasesTxApi,
    releaseId: string,
    event: ReleaseEventInput
  ): Promise<void> {
    return recordChange(tx, releaseId, event, this.lockServer);
  }

  /** Lock the account of the person `by` names first, on `tx` (`lockActorFirst`). */
  private lockActor(tx: ReleasesTxApi, by: ReleaseEventActor): Promise<void> {
    return lockActorFirst(tx, by, this.lockServer);
  }

  /**
   * Flush the tags of every document this release names.
   *
   * Best-effort and never throws: a schedule that committed must not be
   * reported as failed because a cache could not be reached, and the bound
   * computed at the next read is a second line of defence for exactly this.
   */
  private async revalidateMembersOf(releaseId: string): Promise<void> {
    // The flush of many releases, asked of one, so the two cannot differ.
    await this.revalidateReleases([releaseId]);
  }

  /**
   * Flush the documents of these releases without moving them: for a
   * component kept scheduled while a hold keeps it from going further. A
   * reader is shown nothing more of such a component from then on, so a page
   * cached with what it projected must not outlive the change. Best-effort
   * and never throws, as every flush here is.
   */
  async revalidateReleases(ids: readonly string[]): Promise<void> {
    // Drop the shared transition memo FIRST, and unconditionally. Flushing tags
    // re-renders the page, and the re-render reads that memo — a stale one
    // hands it the same "nothing scheduled" bound it had before, so the page is
    // cached tag-only again against a release the schedule already knows about.
    // Done even with no revalidator wired: the memo is wrong either way.
    invalidateTransitionCacheFor(this.db);

    if (this.revalidator === undefined || ids.length === 0) return;
    try {
      // Every release's members in runs of ids (`listMembersOf`), and one flush
      // for all of them, however many releases a component holds.
      const intent = await this.revalidationIntentFor(
        await this.listMembersOf([...ids])
      );
      if (intent !== null) await this.revalidator.flush([intent]);
    } catch (error) {
      // Not thrown, for the reason above; logged, so a release whose pages stay
      // stale says why.
      logReleaseFlushFailure(error);
    }
  }

  /**
   * Create a release, with its `release-created` event in the same
   * transaction. `by` is who created it: the system unless a caller says.
   */
  async createRelease(
    input: NewRelease,
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<ReleaseRow> {
    const row = draftReleaseRow(input);
    await this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      await insertRelease(tx, row, by, this.lockServer);
    });
    return row;
  }

  /**
   * Commit a release to an instant, and say whether it moved.
   *
   * FENCED on the states a schedule may legally leave. A `published` release is
   * excluded: moving one back to `scheduled` makes the drain re-apply members
   * whose documents have changed since, republishing or re-withdrawing content
   * nobody asked it to touch. `draft` and `cancelled` are both legitimate
   * sources — the second is how a called-off launch is put back on.
   *
   * And fenced on `expectedRevision`, the release's `revision` as the caller
   * read it. The revision is a counter every scheduling move and every
   * membership change raises by one, so it names one version of the release's
   * schedule AND its contents together. The state fence cannot tell two callers
   * apart when the state did not change: a draft whose only member was removed
   * after the caller judged it is still a draft, and a state-only update would
   * schedule it empty. The revision moved, so this update matches nothing.
   * Every schedule therefore bumps it, and is a compare-and-set on the value
   * read. The caller supplies that value because the adapter has no increment
   * expression: `revision + 1` cannot be written as an update, only as the
   * number one more than a revision somebody read.
   *
   * Answering `false` rather than throwing follows `markReleasesPublished`: the
   * repository reports what the fence did, and the caller decides whether a
   * refusal is a conflict for its transport.
   *
   * A move records its event in the same transaction: `release-scheduled`,
   * `release-rescheduled` for a release that already had an instant it was
   * waiting for or stopped at, or `release-publish-now` when Publish now moves
   * the release to this moment (`intent`). `by` is who moved it. A fence miss
   * writes neither.
   */
  async scheduleRelease(
    id: string,
    at: Date,
    timezone: string,
    from: readonly ReleaseState[],
    expectedRevision: number,
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR,
    intent: "schedule" | "publish-now" = "schedule"
  ): Promise<boolean> {
    // Before the transaction, for the reason `blockReleases` gives, so the
    // move can fix the alerts of a release it sorts (`scheduleOn`).
    await this.noticesReady();
    const moved = await this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      return this.scheduleOn(
        tx,
        id,
        at,
        timezone,
        from,
        expectedRevision,
        by,
        intent
      );
    });
    if (!moved) return false;
    await this.revalidateMembersOf(id);
    return true;
  }

  /**
   * A schedule's fenced move and its event, on `tx`; whether it matched.
   * The whole of {@link scheduleRelease} but the commit and the flush after
   * it, so a step that schedules a release with other writes moves it exactly
   * as scheduling it alone does.
   */
  private async scheduleOn(
    tx: ReleasesTxApi,
    id: string,
    at: Date,
    timezone: string,
    from: readonly ReleaseState[],
    expectedRevision: number,
    by: ReleaseEventActor,
    intent: "schedule" | "publish-now"
  ): Promise<boolean> {
    // Locked before it is read, so what this move replaces is the row the
    // fence below compares against.
    await tx.lockRow(RELEASES, id);
    const [before] = await tx.select<Pick<ReleaseRow, "state" | "scheduledAt">>(
      RELEASES,
      {
        columns: ["state", "scheduledAt"],
        where: { and: [{ column: "id", op: "=", value: id }] },
      }
    );
    if (before === undefined) return false;
    if (
      !(await this.moveSchedule(tx, id, at, timezone, from, expectedRevision))
    ) {
      return false;
    }
    await this.recordEvent(tx, id, {
      ...scheduleEvent(before, at, timezone, intent),
      actor: by,
    });
    // A stopped release resumed or published now, or an overdue one
    // rescheduled, is sorted: its alerts are fixed with the move. Only a
    // release that was stopped or scheduled can have had one.
    if (before.state === "blocked" || before.state === "scheduled") {
      await this.fixSortedAlerts(tx, id);
    }
    return true;
  }

  /** The fenced write of a schedule, on `tx`; whether it matched. */
  private async moveSchedule(
    tx: ReleasesTxApi,
    id: string,
    at: Date,
    timezone: string,
    from: readonly ReleaseState[],
    expectedRevision: number
  ): Promise<boolean> {
    const affected = await tx.updateCount(
      RELEASES,
      {
        scheduledAt: at,
        timezone,
        state: "scheduled" satisfies ReleaseState,
        // Always moves, so MySQL — which counts CHANGED rows rather than
        // matched ones — reports a reschedule to the same instant as the write
        // it is, not as a fence miss.
        revision: expectedRevision + 1,
        updatedAt: new Date(),
        ...(expectedRevision === undefined
          ? {}
          : { revision: expectedRevision + 1 }),
      },
      {
        and: [
          { column: "id", op: "=", value: id },
          { column: "revision", op: "=", value: expectedRevision },
          // The fence IS the declaration, not a copy of it: the admin decides
          // which controls to offer from the same list, so a change here cannot
          // leave a button offering a move the database refuses.
          //
          // NARROWED BY THE CALLER when it has already formed a judgement about
          // this release's state. Scheduling a blocked release is a recovery
          // and is valid only once nothing blocks it, which the service decides
          // from a read; passing the state that read observed makes this update
          // a compare-and-set on it. A release blocked between the two simply
          // fails the fence, rather than being rescheduled with its blockers
          // never examined.
          {
            column: "state",
            op: "IN",
            value: [...from],
          },
        ],
      }
    );
    return affected > 0;
  }

  /**
   * Record that `by` asked for Publish now on a release already due, which
   * Publish now does not move: its history still says who asked. In a short
   * transaction of its own, under the release's lock, and only while the
   * release is still the one the caller judged due, at `expectedRevision`;
   * `false` when it is gone or has moved since (rescheduled, cancelled), so
   * the caller refuses rather than answering a release it did not run.
   */
  async recordPublishNow(
    id: string,
    by: ReleaseEventActor,
    expectedRevision: number
  ): Promise<boolean> {
    return this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      await tx.lockRow(RELEASES, id);
      const [release] = await tx.select<Pick<ReleaseRow, "state" | "revision">>(
        RELEASES,
        {
          columns: ["state", "revision"],
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      if (release === undefined || release.revision !== expectedRevision) {
        return false;
      }
      await this.recordEvent(tx, id, {
        kind: "publishNow",
        actor: by,
        fromState: release.state,
        toState: release.state,
      });
      return true;
    });
  }

  /**
   * Stop a whole component of releases the drain can never apply, ATOMICALLY.
   *
   * Takes a SET rather than one release, because the unit that has to move
   * together is the set of releases sharing a document. Blocking them one
   * statement at a time leaves the component split whenever the process dies
   * partway — and a split component is not a smaller version of the right
   * answer, it is a different one: the surviving release becomes the winner on
   * every document it shares, and can apply the OPPOSITE lifecycle action to
   * the one the whole component would have produced.
   *
   * ## Why ordering cannot substitute for a transaction
   *
   * The previous version blocked earliest-first, reasoning that any surviving
   * prefix leaves the later — and therefore winning — release scheduled. That
   * argument fails for tied instants, and not repairably. `resolveReleaseEffect`
   * breaks a tie on the MEMBER's creation time and then its id, and it does so
   * per document; two releases naming one instant can therefore each win on a
   * different document of the same component. No ordering of RELEASES can
   * preserve a winner that is chosen per member, so there is no comparator that
   * fixes this and the guarantee has to come from atomicity.
   *
   * Fenced on the state AND on the instant the pass planned against, the same
   * pair `isStillDueAt` judges by. State alone is not enough: an editor who
   * postpones a due release between the plan and this write leaves the row in
   * `scheduled`, so a state-only predicate matches and overwrites the schedule
   * they just chose.
   *
   * Fenced on the state AND on the instant the pass planned against, the same
   * pair `isStillDueAt` judges by. State alone is not enough: an editor who
   * postpones a due release between the plan and this write leaves the row in
   * `scheduled`, so a state-only predicate matches and overwrites the schedule
   * they just chose. The release would then never run at the replacement
   * instant, and nothing would say why.
   *
   * REVALIDATES, and the reason is worth stating because the opposite looks
   * right: only a DUE release is ever blocked, and a due release is already in
   * effect for readers — `resolveReleaseEffect` counts every member whose
   * instant has passed. So its projection is live, and stopping it removes
   * something a reader can currently see. A scheduled release whose instant has
   * NOT arrived would indeed need no flush; that is a different release.
   * A release stopped before its instant gains nothing from the flush and
   * loses nothing by it.
   *
   * Each release's creator is told, in the same transaction, once for the
   * revision it stopped at, and the job that tells everyone who may publish
   * releases is queued in it ({@link tellAlert}): the alerts and the stop
   * stand or fall together, so no path into `blocked` can stop a release
   * without them.
   *
   * With `runs`, each release's run is recorded in the same transaction, as
   * stopped for the entry's reason (`release-run-rows`).
   *
   * @returns the ids actually blocked — every id given, or none at all.
   */
  async blockReleases(
    entries: readonly BlockRequest[],
    options: {
      /**
       * Refuse the stop when an earlier pass already wrote part of the
       * component: a member holds a receipt for its release's current
       * revision. Read inside the stop's own transaction, so a receipt written
       * after the caller judged the component still keeps it scheduled, as a
       * stop for a missing approval must (`begunReleases`); stopped, what the
       * pass wrote would stay live for good.
       */
      unlessBegun?: boolean;
      /** The pass's runs, the stopped releases' recorded as they stop. */
      runs?: ReleaseRunEnds;
    } = {}
  ): Promise<readonly string[]> {
    // Before the transaction, never inside it: the probe goes through the
    // pool, which a transaction holding its only connection would starve.
    await this.noticesReady();
    // Whether the stop was refused because a pass began the component, so it
    // stays scheduled; its pages are flushed after all (below), since a
    // reader is shown nothing more of a held component from now on.
    let keptBegun = false;
    const moved = await this.moveComponentWhole(
      entries,
      entry => ({
        set: { state: "blocked" satisfies ReleaseState },
        where: [
          { column: "scheduledAt", op: "=", value: entry.scheduledAt },
          ...(entry.revision === undefined
            ? []
            : [
                {
                  column: "revision",
                  op: "=" as const,
                  value: entry.revision,
                },
              ]),
        ],
      }),
      async (tx, entry, revision) => {
        await this.tellAlert(tx, entry.id, {
          kind: RELEASE_STOPPED_NOTICE,
          occurrence: String(revision),
          data: release => ({
            title: release.title,
            scheduledAt: entry.scheduledAt.toISOString(),
            timezone: release.timezone,
          }),
        });
        // The stop is the system's, whichever event found the problem.
        await this.recordEvent(tx, entry.id, {
          kind: "stopped",
          actor: SYSTEM_RELEASE_EVENT_ACTOR,
          payload: { scheduledAt: isoOf(entry.scheduledAt) },
          fromState: "scheduled",
          toState: "blocked",
          // The caller's reason, carried to the stop's webhook event.
          stopReason: entry.reason,
        });
        // Stopped, the release is no longer overdue: an overdue alert it had
        // is fixed with the stop, which leaves the new stopped alert open.
        await this.fixSortedAlerts(tx, entry.id);
        // The pass's run, where the drain stops it; otherwise (a stop from
        // the release's own screen) what earlier passes kept of it.
        const stopped = {
          outcome: "stopped" as const,
          ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        };
        if (options.runs !== undefined) {
          await options.runs.endIn(tx, entry.id, stopped);
        } else {
          await endSetAsideReleaseIn(tx, entry.id, stopped);
        }
      },
      options.unlessBegun === true
        ? async (tx, ids) => {
            keptBegun = await componentBegun(tx, ids);
            return keptBegun;
          }
        : undefined
    );

    // AFTER THE COMMIT, never inside it. Revalidation makes a change visible to
    // readers and drops the shared transition memo, and doing that from inside
    // the transaction would announce a transition that can still roll back —
    // the reader would then see a release stopped that is still scheduled.
    // One flush for every release the component moved.
    if (moved.length > 0) {
      await this.revalidateReleases(moved.map(entry => entry.id));
    }
    if (keptBegun)
      await this.revalidateReleases(entries.map(entry => entry.id));
    return moved.map(entry => entry.id);
  }

  /**
   * Move every release of one component out of `scheduled`, in ONE
   * transaction, or none of them: the releases moved, or an empty list when
   * any one's fence matched nothing. `moveOf` says what each release's move
   * writes and what else its fence requires; `afterMove`, when given, runs in
   * the same transaction after each release moves, so what it writes stands or
   * falls with the move.
   *
   * A component is the set of releases sharing a document, and it moves
   * together because a split one is not a smaller version of the right answer:
   * the release left behind becomes the winner on every document it shares and
   * can apply the OPPOSITE action to the one the whole component produced.
   *
   * ORDERED BY ID. Correctness under partial failure belongs to the
   * transaction, so the order cannot affect the outcome; it exists so two
   * drains racing on overlapping components take the same row locks in the
   * same sequence and cannot deadlock against each other.
   */
  private async moveComponentWhole<E extends { id: string }>(
    entries: readonly E[],
    moveOf: (entry: E) => {
      set: Record<string, unknown>;
      where: readonly VersionsWhereCondition[];
    },
    afterMove?: (
      tx: ReleasesTxApi,
      entry: E,
      revision: number
    ) => Promise<void>,
    /**
     * Asked first, inside the transaction, with every release of the component
     * locked: true refuses the move, which then moves nothing, as a missed
     * fence does.
     */
    refuse?: (tx: ReleasesTxApi, ids: readonly string[]) => Promise<boolean>
  ): Promise<readonly E[]> {
    if (entries.length === 0) return [];
    const ordered = [...entries].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    );

    // Distinguishes a fence that legitimately matched nothing from a database
    // failure. Both leave the transaction rolled back, and only the first is an
    // ordinary outcome the drain should absorb — so the flag decides, rather
    // than the shape of the error, which a caught-and-rethrown driver error
    // could imitate.
    let fenceMissed = false;
    try {
      await this.db.transaction(async tx => {
        if (refuse) {
          // Locked in id order before the question, so its answer holds
          // until the move commits.
          for (const entry of ordered) await tx.lockRow(RELEASES, entry.id);
          if (
            await refuse(
              tx,
              ordered.map(entry => entry.id)
            )
          ) {
            fenceMissed = true;
            throw NextlyError.conflict({
              logContext: {
                reason: "release-component-begun",
                releaseIds: ordered.map(entry => entry.id),
              },
            });
          }
        }
        for (const entry of ordered) {
          // Each row locked, its revision read and bumped, in id order: every
          // move of a release raises the revision a schedule is fenced on.
          const moved = await this.advanceRevision(
            tx,
            entry.id,
            ["scheduled"],
            moveOf(entry)
          );
          if (moved === null) {
            fenceMissed = true;
            throw NextlyError.conflict({
              logContext: {
                reason: "release-component-moved",
                releaseId: entry.id,
              },
            });
          }
          if (afterMove) await afterMove(tx, entry, moved.revision);
        }
      });
    } catch (error) {
      // A release of the component moved between the plan and this write, so
      // the component is no longer the one that was judged. NOTHING moves
      // rather than the remainder, and the next pass re-plans against what is
      // now true.
      if (fenceMissed) return [];
      throw error;
    }
    return ordered;
  }

  /**
   * Tell a release's creator, inside the transaction of the change being
   * reported, once for `occurrence`: the alert, and, when this call created
   * it, the job that emails its copy (`release-notice-email`). In the same
   * transaction, queue the job that gives everyone who may publish releases
   * the same alert (`release-publisher-alerts`), with the snapshot recorded
   * here, so every person's alert says the same. All commit with the change,
   * so no change is reported without them, and the change's locks are held
   * for a few statements however many publishers the site has: the creator is
   * told at once, the publishers within the next jobs pass.
   *
   * The creator is not told when the release records none, when their account
   * is gone (a notice belongs to a person who exists, and writing one for an
   * account that does not would refuse the whole change), or when the caller
   * found them told already (`creatorTold`). Nobody is told, and no job is
   * queued, when the release no longer meets `still`, the conditions a caller
   * that read it before the transaction requires of it now.
   *
   * @returns whether the release still met `still`, so the creator was told
   *   or found told, and the publishers' job was queued
   */
  private async tellAlert<TData>(
    tx: ReleasesTxApi,
    releaseId: string,
    notice: {
      kind: OperationalNoticeKind<TData>;
      occurrence: string;
      /** The kind's snapshot, from the release as the transaction reads it. */
      data: (release: { title: string; timezone: string | null }) => TData;
      still?: readonly VersionsWhereCondition[];
      /** What a repeat of a notice a person already has does. */
      onRepeat?: "replace" | "keep";
      creatorTold?: boolean;
    }
  ): Promise<boolean> {
    const [release] = await tx.select<{
      title: string;
      createdBy: string | null;
      timezone: string | null;
    }>(RELEASES, {
      columns: ["title", "createdBy", "timezone"],
      where: {
        and: [
          { column: "id", op: "=", value: releaseId },
          ...(notice.still ?? []),
        ],
      },
    });
    if (release === undefined) return false;
    const data = notice.data(release);
    const onRepeat = notice.onRepeat ?? "replace";
    if (notice.creatorTold !== true) {
      await this.tellCreator(tx, release.createdBy, releaseId, {
        kind: notice.kind,
        occurrence: notice.occurrence,
        data,
        onRepeat,
      });
    }
    await this.queuePublisherAlerts(tx, releaseId, {
      key: notice.kind.key,
      occurrence: notice.occurrence,
      data,
      onRepeat,
    });
    return true;
  }

  /**
   * The creator's alert of {@link tellAlert}, with its email job, on `tx`:
   * nobody when the release records no creator or their account is gone.
   */
  private async tellCreator<TData>(
    tx: ReleasesTxApi,
    creator: string | null,
    releaseId: string,
    notice: {
      kind: OperationalNoticeKind<TData>;
      occurrence: string;
      data: TData;
      onRepeat: "replace" | "keep";
    }
  ): Promise<void> {
    if (
      creator === null ||
      !(await existingUsers(tx, [creator])).has(creator)
    ) {
      return;
    }
    const recorded = await this.notices.record(
      { ...notice, userId: creator, subjectId: releaseId },
      tx
    );
    if (recorded.created && recorded.id !== null) {
      await queueReleaseNoticeEmail(tx, notice.kind, recorded.id, new Date());
    }
  }

  /**
   * Queue the publishers' job of {@link tellAlert} on `tx`, with the
   * creator's snapshot: only for the release alerts, only once the notices
   * table was found, and only for a snapshot JSON holds as it is.
   */
  private async queuePublisherAlerts(
    tx: ReleasesTxApi,
    releaseId: string,
    alert: {
      key: string;
      occurrence: string;
      data: unknown;
      onRepeat: "replace" | "keep";
    }
  ): Promise<void> {
    const key = alert.key;
    if (!this.noticesSeen) return;
    if (key !== "releases.stopped" && key !== "releases.overdue") return;
    const json = asJson(alert.data);
    if (json === undefined) return;
    await enqueueReleasePublisherAlerts(
      tx,
      {
        kind: key,
        releaseId,
        occurrence: alert.occurrence,
        data: json,
        onRepeat: alert.onRepeat,
      },
      new Date()
    );
  }

  /**
   * Give everyone who may publish releases now ({@link publishers}) the alert
   * the publishers' job was queued with, each their own, with the job that
   * emails it: the work of `release-publisher-alerts`, outside the
   * transaction of the change it reports. A person who has the alert already
   * is left as they are, so a repeat of the job, or two at once, tells nobody
   * twice: whoever's write lands second finds the row the first made. Written
   * a chunk of people per transaction without the release's lock, then judged
   * in one short transaction that takes it, which fixes the alerts if their
   * occurrence was sorted since ({@link fixIfOccurrenceSorted}), so the
   * publishers' alerts end as the creator's did.
   *
   * @returns how many people this call newly told
   */
  async tellPublishers(input: ReleasePublisherAlertsInput): Promise<number> {
    return input.kind === "releases.stopped"
      ? this.tellPublishersOf(RELEASE_STOPPED_NOTICE, input)
      : this.tellPublishersOf(RELEASE_OVERDUE_NOTICE, input);
  }

  /** {@link tellPublishers}, for one kind, typed by its snapshot. */
  private async tellPublishersOf<TData>(
    kind: OperationalNoticeKind<TData>,
    input: ReleasePublisherAlertsInput
  ): Promise<number> {
    // Before the transaction: the probe and the publishers are read on the
    // pool, which a transaction holding its only connection would starve.
    if (!(await this.noticesReady())) return 0;
    const snapshot = kind.data.safeParse(input.data);
    if (!snapshot.success) {
      getNextlyLogger().warn({
        kind: "release-publisher-alerts-skipped",
        message:
          "A release alert's snapshot no longer reads as its kind's, so its publishers were not told",
        releaseId: input.releaseId,
        noticeKind: kind.key,
      });
      return 0;
    }
    const publishers = await this.publishers();
    const told = await this.toldOf(
      kind,
      publishers.map(userId => ({
        userId,
        subjectId: input.releaseId,
        occurrence: input.occurrence,
      }))
    );
    const untold = inUniqueKeyOrder(
      kind,
      input,
      publishers.filter(
        userId => !(told.get(input.releaseId)?.has(userId) ?? false)
      )
    );
    if (untold.length === 0) return 0;
    // The alerts first, a chunk of people per transaction, each committed
    // and none holding the release's lock: however many publishers a site
    // has, nothing that schedules, cancels or runs the release waits on this
    // fan-out, and a job stopped part-way leaves its chunks told, which its
    // retry then passes over. Written in the alerts' key order
    // ({@link inUniqueKeyOrder}), so two runs at once wait on each other
    // rather than deadlock on MySQL.
    let newlyTold = 0;
    for (let at = 0; at < untold.length; at += PUBLISHER_CHUNK) {
      const chunk = untold.slice(at, at + PUBLISHER_CHUNK);
      newlyTold += await this.db.transaction(tx =>
        this.recordPublishers(tx, kind, input, snapshot.data, chunk)
      );
    }
    // Then one short transaction that takes the release's row lock before it
    // reads anything, and only judges the occurrence. Every chunk committed
    // before it began, so it sees all their rows; a transition that sorted
    // the release meanwhile committed before this lock was granted, so this
    // read sees it too (on MySQL's repeatable read, the snapshot is taken at
    // this first read after the lock); and one that comes after waits for
    // this, then fixes every row already committed.
    await this.db.transaction(async tx => {
      await tx.lockRow(RELEASES, input.releaseId);
      await this.fixIfOccurrenceSorted(tx, kind, input);
    });
    return newlyTold;
  }

  /**
   * One chunk of {@link tellPublishersOf}'s fan-out, on `tx`: each person
   * whose account still exists gets the alert, and, when this created it, its
   * email job; how many this created.
   */
  private async recordPublishers<TData>(
    tx: ReleasesTxApi,
    kind: OperationalNoticeKind<TData>,
    input: ReleasePublisherAlertsInput,
    data: TData,
    userIds: readonly string[]
  ): Promise<number> {
    const people = await existingUsers(tx, userIds);
    let created = 0;
    for (const userId of userIds) {
      if (!people.has(userId)) continue;
      const recorded = await this.notices.record(
        {
          kind,
          userId,
          subjectId: input.releaseId,
          occurrence: input.occurrence,
          data,
          onRepeat: input.onRepeat,
        },
        tx
      );
      if (!recorded.created || recorded.id === null) continue;
      await queueReleaseNoticeEmail(tx, kind, recorded.id, new Date());
      created += 1;
    }
    return created;
  }

  /**
   * Fix the publishers' job's alerts as the occurrence they report already
   * ended. A change that sorts a release fixes every alert of it, the
   * creator's included, so an alert of this occurrence already fixed means
   * this occurrence was sorted: the publishers' alerts of it are fixed too,
   * even when the release has since stopped or missed again, whose newer
   * alerts their own job judges. Where no other alert of this occurrence
   * stands (a release with no creator to tell), the release's own state is
   * asked instead ({@link fixSortedAlerts}). Read and written on `tx`, which
   * holds the release's lock, so no transition lands in between, and which
   * began after every chunk of the publishers' alerts had committed.
   */
  private async fixIfOccurrenceSorted<TData>(
    tx: ReleasesTxApi,
    kind: OperationalNoticeKind<TData>,
    input: ReleasePublisherAlertsInput
  ): Promise<void> {
    // The notices table's own columns, read for this one question: whether
    // the occurrence was already fixed for anyone.
    const [ended] = await tx.select<{ id: string }>(NOTICES_TABLE, {
      columns: ["id"],
      where: {
        and: [
          { column: "kind", op: "=", value: kind.key },
          { column: "subjectId", op: "=", value: input.releaseId },
          { column: "occurrence", op: "=", value: input.occurrence },
          { column: "resolvedAt", op: "IS NOT NULL" },
        ],
      },
      limit: 1,
    });
    if (ended !== undefined) {
      await this.notices.resolve(
        { kind, subjectId: input.releaseId, occurrence: input.occurrence },
        tx
      );
      return;
    }
    await this.fixSortedAlerts(tx, input.releaseId);
  }

  /**
   * Everyone who may publish releases now ({@link publishers}), or nobody
   * while the notices table is not there to tell them in. Read on the pool, so
   * asked before the transaction that tells them opens, never inside it: a
   * transaction holding the pool's only connection would wait on this forever.
   */
  private async publishersIfReady(): Promise<readonly string[]> {
    if (!(await this.noticesReady())) return [];
    return this.publishers();
  }

  /**
   * Mark this release's alerts fixed, for everyone who received them, where
   * the change on `tx` took the release out of Needs attention for that
   * reason: a stopped release resumed, cancelled or published, an overdue one
   * run, rescheduled or cancelled. Asked of the Needs attention tab's own rule
   * (`releaseTabQuery`) on `tx`, as the transaction now leaves the release, so
   * a move that leaves it stopped or overdue fixes nothing, and the alert and
   * the tab never disagree. The Inbox's own check stays behind it, for a path
   * that sorts a release without passing here.
   *
   * Writes only once the caller asked `notices.ready()` before opening `tx`.
   */
  private async fixSortedAlerts(
    tx: ReleasesTxApi,
    releaseId: string
  ): Promise<void> {
    const now = new Date();
    await this.fixIfSorted(
      tx,
      releaseId,
      RELEASE_STOPPED_NOTICE,
      "stopped",
      now
    );
    await this.fixIfSorted(
      tx,
      releaseId,
      RELEASE_OVERDUE_NOTICE,
      "overdue",
      now
    );
  }

  /** One alert of {@link fixSortedAlerts}: fixed unless still `reason`. */
  private async fixIfSorted<TData>(
    tx: ReleasesTxApi,
    releaseId: string,
    kind: OperationalNoticeKind<TData>,
    reason: ReleaseAttentionReason,
    now: Date
  ): Promise<void> {
    const attention = releaseTabQuery("attention", now, "soonest", reason);
    const [still] = await tx.select<{ id: string }>(RELEASES, {
      columns: ["id"],
      where: {
        and: [{ column: "id", op: "=", value: releaseId }, ...attention.where],
      },
    });
    if (still === undefined) {
      await this.notices.resolve({ kind, subjectId: releaseId }, tx);
    }
  }

  /**
   * Tell the creator of each release overdue at `now`, and every person who
   * may publish releases, that it has missed its time, once each for each
   * instant it missed (`release-overdue-notice`).
   *
   * The drain's pass asks this before it runs anything, so a release the
   * runner stopped reaching, or one the pass then fails to run, is reported
   * whatever the pass does next. Overdue is the Needs attention tab's own
   * rule, read through {@link listingFor}, so the notice and the tab never
   * disagree about which releases are late. Each release is told in a
   * transaction of its own, which the creator's alert, its email job and the
   * publishers' job commit in; the publishers are told by that job
   * (`release-publisher-alerts`). A release whose creator and publishers all
   * have the alert is passed over, and one where someone does not, a person
   * given the permission since included, is told again, which tells only
   * those who have not been.
   *
   * @returns how many releases this call told anyone of
   */
  async recordOverdueReleases(now: Date): Promise<number> {
    // Before any transaction, for the reason `blockReleases` gives; with no
    // table yet nobody can be told, and nothing is read.
    if (!(await this.noticesReady())) return 0;
    const listing = this.listingFor({
      tab: "attention",
      reason: "overdue",
      now,
    });
    if (listing === null) return 0;
    const rows = await this.db.select<{
      id: string;
      scheduledAt: Date | string;
      createdBy: string | null;
    }>(RELEASES, {
      columns: ["id", "scheduledAt", "createdBy"],
      where: listing.where,
      orderBy: listing.orderBy,
    });
    if (rows.length === 0) return 0;
    const publishers = await this.publishersIfReady();
    // A creator whose account is gone can never be told, so is not waited
    // for: counted among the people to tell, they would keep the release
    // looking untold on every pass, and each pass would queue the publishers'
    // job again for nothing.
    const creators = await existingUsers(
      this.db,
      rows.flatMap(row => (row.createdBy === null ? [] : [row.createdBy]))
    );
    const overdue = rows.map(row => {
      const creator =
        row.createdBy !== null && creators.has(row.createdBy)
          ? row.createdBy
          : null;
      return {
        id: row.id,
        at: new Date(row.scheduledAt),
        // The missed instant, as the transition to published keys it.
        occurrence: isoOf(row.scheduledAt),
        creator,
        people: [
          ...new Set([...(creator === null ? [] : [creator]), ...publishers]),
        ],
      };
    });
    // The misses already told, person by person, so a release that stays
    // overdue costs each later pass nothing per release before the pass runs
    // what is due.
    const toldOf = await this.toldOf(
      RELEASE_OVERDUE_NOTICE,
      overdue.flatMap(release =>
        release.people.map(userId => ({
          userId,
          subjectId: release.id,
          occurrence: release.occurrence,
        }))
      )
    );
    let told = 0;
    for (const release of overdue) {
      const already = toldOf.get(release.id) ?? new Set<string>();
      if (release.people.every(userId => already.has(userId))) continue;
      const creatorTold =
        release.creator === null || already.has(release.creator);
      if (await this.tellOverdue(release, creatorTold)) told += 1;
    }
    return told;
  }

  /**
   * Of these alerts, the ones already recorded, as who holds each, by
   * release id: one read per {@link USER_ID_CHUNK} people, asked of the
   * identity `record` writes. Read on the pool.
   */
  private async toldOf<TData>(
    kind: OperationalNoticeKind<TData>,
    asked: readonly { userId: string; subjectId: string; occurrence: string }[]
  ): Promise<Map<string, Set<string>>> {
    const answers: boolean[] = [];
    for (let at = 0; at < asked.length; at += USER_ID_CHUNK) {
      answers.push(
        ...(await this.notices.recorded(
          kind,
          asked.slice(at, at + USER_ID_CHUNK)
        ))
      );
    }
    const toldOf = new Map<string, Set<string>>();
    for (const [index, notice] of asked.entries()) {
      if (!answers[index]) continue;
      const told = toldOf.get(notice.subjectId) ?? new Set<string>();
      told.add(notice.userId);
      toldOf.set(notice.subjectId, told);
    }
    return toldOf;
  }

  /**
   * Tell one overdue release's creator, unless `creatorTold`, and queue its
   * publishers' job, in a transaction of its own that holds the release's
   * row lock from its read until it commits: a cancel or move that lands
   * meanwhile waits, and then fixes the alert this wrote. Whether it told.
   * A failure is logged and counts none, so one release that cannot be told
   * leaves the others told, rather than every one after it waiting behind it
   * on every pass.
   */
  private async tellOverdue(
    release: { id: string; at: Date; occurrence: string },
    creatorTold: boolean
  ): Promise<boolean> {
    try {
      return await this.db.transaction(async tx => {
        await tx.lockRow(RELEASES, release.id);
        return this.tellAlert(tx, release.id, {
          kind: RELEASE_OVERDUE_NOTICE,
          occurrence: release.occurrence,
          data: row => ({
            title: row.title,
            scheduledAt: release.occurrence,
            timezone: row.timezone,
            ranAt: null,
          }),
          // Read before the transaction: a release cancelled, run or moved
          // since has not missed this instant.
          still: [
            {
              column: "state",
              op: "=",
              value: "scheduled" satisfies ReleaseState,
            },
            { column: "scheduledAt", op: "=", value: release.at },
          ],
          creatorTold,
        });
      });
    } catch (error) {
      getNextlyLogger().warn({
        kind: "release-overdue-notice-failed",
        message:
          "A release's creator and publishers could not be told it is overdue",
        releaseId: release.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Call a release off, and say whether it moved.
   *
   * Nothing is undone and nothing is written to any document: the read rule
   * consults only the states in `RELEASE_STATES_AFFECTING_CONTENT`, so a
   * cancelled release simply stops being consulted. That is what makes
   * cancelling a due-but-unmaterialised release free, and why there is no
   * restore path here.
   *
   * Fenced away from `published` for the same reason scheduling is: that
   * release already happened, and marking it cancelled would describe history
   * that did not occur while leaving the published content in place.
   *
   * And it bumps the revision, under the release's lock. `cancelled` is a
   * state a schedule may leave, so a state fence alone would let a schedule
   * judged before this cancel put the launch straight back on; the revision
   * moved, so that schedule misses instead.
   */
  async cancelRelease(
    id: string,
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<boolean> {
    // Before the transaction, for the reason `blockReleases` gives, so the
    // cancel can fix the release's alerts.
    await this.noticesReady();
    const moved = await this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      const advanced = await this.advanceRevision(
        tx,
        id,
        RELEASE_CANCELLABLE_FROM,
        { set: { state: "cancelled" satisfies ReleaseState } }
      );
      // `release-cancelled`, by `by`, in the cancel's transaction, and its
      // alerts fixed with it: a cancelled release no longer needs attention.
      if (advanced !== null) {
        await this.recordEvent(tx, id, {
          kind: "cancelled",
          actor: by,
          toState: "cancelled",
        });
        await this.fixSortedAlerts(tx, id);
        // What earlier passes applied of it, recorded as its run, cancelled.
        await endSetAsideReleaseIn(tx, id, { outcome: "cancelled" });
      }
      return advanced;
    });
    if (moved === null) return false;
    // AFTER THE COMMIT, for the reason `blockReleases` gives. Cancelling
    // changes what a read returns just as scheduling does: a page
    // cached with a lifetime derived from this release is now bounded by an
    // instant that will never arrive.
    await this.revalidateMembersOf(id);
    return true;
  }

  /**
   * Change a release's title or description, deciding under the release's
   * lock whether that changes anything, and answer the row as this write
   * left it with the fields it changed; `null` when the release is not there.
   *
   * Decided under the lock rather than from an earlier read, so two requests
   * setting one title cannot both count as the rename: the second finds the
   * title already set, writes nothing, and answers the row as it found it.
   * The answer is the row this transaction wrote, never a read after the
   * commit, which could return another request's later change as this one's.
   *
   * A change is a move like any other: a compare-and-set on the revision and
   * a bump of it (`advanceRevision`), so a schedule judged before this rename
   * misses on the revision and is judged again. Any state: the title is a
   * label, and renaming a release that ran changes nothing it did.
   *
   * `updatedAt` is left as it is, since a rename is not a lifecycle move: on
   * a published or cancelled release it is the instant the release finished,
   * and the Done tab orders by it, so a renamed launch keeps its place there.
   *
   * Nothing to revalidate. A release's title is not content, and no cached
   * page is bounded by it.
   */
  async updateReleaseDetails(
    id: string,
    details: { title?: string; description?: string | null },
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<ReleaseDetailsWrite | null> {
    return this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      await tx.lockRow(RELEASES, id);
      const [current] = await tx.select<ReleaseRow>(RELEASES, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      if (current === undefined) return null;

      const changed: ReleaseDetailsField[] = [];
      const set: Record<string, unknown> = {};
      const next: ReleaseRow = { ...current };
      if (details.title !== undefined && details.title !== current.title) {
        changed.push("title");
        set.title = next.title = details.title;
      }
      if (
        details.description !== undefined &&
        details.description !== current.description
      ) {
        changed.push("description");
        set.description = next.description = details.description;
      }
      if (changed.length === 0) return { row: current, changed };

      const moved = await this.advanceRevision(tx, id, RELEASE_STATES, {
        set,
        keepUpdatedAt: true,
      });
      // Under the lock taken above nothing can have moved the release, so
      // this answers a release that is gone the way the read above does.
      if (moved === null) return null;
      await recordDetailsEvents(
        event => this.recordEvent(tx, id, event),
        { current, next, changed },
        by
      );
      // One row for the change, naming the details that moved, in its own
      // transaction: a rename and a new description saved together are one
      // change, though each records its own event.
      await writeReleaseRowIn(tx, id, by, {
        action: "update",
        changedFields: changed,
      });
      return { row: { ...next, revision: current.revision + 1 }, changed };
    });
  }

  /**
   * Delete a release and its members, in one transaction, and answer the
   * release as this transaction found it under its lock.
   *
   * Fenced on {@link RELEASE_DELETABLE_FROM} through `advanceRevision`, so the
   * release is locked and its state checked by the same compare-and-set as
   * every other move: a release scheduled after the caller judged it is not
   * deleted, and neither are its members. And on `keptAsRecord`, the delete
   * rule, judged from the row and its history as read under that lock: a
   * release that may have put content live is kept. The release's
   * `release-deleted` event, by `by`, is written in the same transaction; it
   * ends the release's history, which is then kept for the activity log's
   * window and removed. A member row names its release with
   * no foreign key on any dialect, so the members are removed here, in the
   * same transaction, rather than left naming a release that is gone.
   *
   * The members are read before they are deleted, for the flush after the
   * commit, as `removeMember` does. A draft or cancelled release is not
   * consulted by a read, so the flush is a precaution for a release that
   * moved between a page's render and this delete, not a change readers see.
   *
   * The answer is the row read under the lock, not one the caller read
   * before: a rename landing between the two would otherwise be recorded
   * against the deleted release under the title it no longer had.
   *
   * `null` when the release is not there or not in a deletable state;
   * nothing is deleted then.
   */
  async deleteRelease(
    id: string,
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<ReleaseRow | null> {
    const ofThisRelease: VersionsWhere = {
      and: [{ column: "releaseId", op: "=", value: id }],
    };
    const removed = await this.db.transaction(async tx => {
      await this.lockActor(tx, by);
      await tx.lockRow(RELEASES, id);
      const [release] = await tx.select<ReleaseRow>(RELEASES, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      if (release === undefined) return null;
      // The history is read only for a release that was scheduled: one that
      // never was is deletable whatever it says.
      const history =
        release.scheduledAt === null || release.scheduledAt === undefined
          ? undefined
          : (await runHistoryOf(tx, [id])).get(id);
      if (keptAsRecord(release, history)) return null;
      if (
        (await this.advanceRevision(tx, id, RELEASE_DELETABLE_FROM)) === null
      ) {
        return null;
      }
      await this.recordEvent(tx, id, {
        kind: "deleted",
        actor: by,
        fromState: release.state,
      });
      const members = await tx.select<ReleaseMemberRow>(MEMBERS, {
        columns: [...MEMBER_COLUMNS],
        where: ofThisRelease,
      });
      await tx.delete(MEMBERS, ofThisRelease);
      await tx.delete(RELEASES, {
        and: [{ column: "id", op: "=", value: id }],
      });
      return { release, members };
    });
    if (removed === null) return null;
    // AFTER THE COMMIT, for the reason `blockReleases` gives.
    await this.flushMembers(removed.members);
    return removed.release;
  }

  /**
   * Drop the transition memo and flush the tags of these members' documents,
   * for members the caller has already removed and read.
   *
   * For a write after which the members can no longer be listed from the
   * release, so `revalidateMembersOf` would find nothing. Best-effort and
   * never throws, for the reason that method gives.
   */
  private async flushMembers(
    members: readonly ReleaseMemberRow[]
  ): Promise<void> {
    invalidateTransitionCacheFor(this.db);
    if (members.length === 0 || this.revalidator === undefined) return;
    try {
      const intent = await this.revalidationIntentFor(members);
      if (intent !== null) await this.revalidator.flush([intent]);
    } catch (error) {
      // Best-effort, as everywhere else this flushes, and logged.
      logReleaseFlushFailure(error);
    }
  }

  /**
   * The intent a release's members flush, with every scope's `revalidate`
   * config read in one query per registry, however many collections and
   * Singles the release spans.
   */
  private async revalidationIntentFor(
    members: readonly ReleaseMemberRow[]
  ): Promise<RevalidationIntent | null> {
    if (members.length === 0 || this.revalidateConfigs === undefined) {
      return releaseRevalidationIntent(members);
    }
    let loaded: Awaited<ReturnType<NonNullable<typeof this.revalidateConfigs>>>;
    try {
      loaded = await this.revalidateConfigs();
    } catch (error) {
      // The settings could not be read: flush the members' own tags anyway,
      // which over-expires an opted-out scope rather than leaving a page stale.
      logReleaseFlushFailure(error);
      return releaseRevalidationIntent(members);
    }
    const { collections, singles } = loaded;
    const configs = new Map<string, RevalidateConfig | undefined>();
    for (const record of collections) {
      configs.set(`collection:${record.slug}`, readRevalidateConfig(record));
    }
    for (const record of singles) {
      configs.set(`single:${record.slug}`, readRevalidateConfig(record));
    }
    return releaseRevalidationIntent(members, (kind, slug) =>
      configs.get(`${kind}:${slug}`)
    );
  }

  /**
   * Inside `tx`, raise this release's revision by one — only while it is in
   * one of `allowedStates` — and answer its kind and the revision it now has,
   * or `null` when it is not there or not in those states.
   *
   * The ONE way a release row moves inside a transaction: every membership
   * change, cancel, block, publish, rename and delete goes through here, so
   * every one of them bumps the revision a schedule is fenced on. `move.set`
   * is what the move writes besides the revision — a new state, a publish
   * instant, a title — and
   * `move.where` narrows the fence further, as the drain's block does with the
   * instant it planned against.
   *
   * The release row is locked first, so the revision read here is the one the
   * update compares against: two moves of one release queue rather than miss
   * each other's fence. The update is a compare-and-set on that revision and
   * on the state, so a schedule that committed in between makes it match
   * nothing; and once it has matched, the row lock it holds until the commit
   * makes a schedule judged against the old revision wait and then miss.
   * SQLite takes no row lock, and needs none: it serializes writers.
   *
   * `updateCount` rather than `update({ returning })`: MySQL has no RETURNING,
   * and the adapter emulates it by re-selecting on a predicate this very write
   * invalidates. The revision always moves, which is also what MySQL —
   * counting changed rows rather than matched ones — needs of a
   * compare-and-set.
   */
  private async advanceRevision(
    tx: ReleasesTxApi,
    releaseId: string,
    allowedStates: readonly ReleaseState[],
    move: {
      set?: Record<string, unknown>;
      where?: readonly VersionsWhereCondition[];
      /**
       * Leave `updatedAt` as it is. For a write that is not a lifecycle move:
       * on a finished release `updatedAt` is the instant it finished, which
       * the Done tab orders by (`release-tabs`).
       */
      keepUpdatedAt?: boolean;
    } = {}
  ): Promise<{ kind: ReleaseKind; revision: number } | null> {
    await tx.lockRow(RELEASES, releaseId);
    const [release] = await tx.select<{ revision: number; kind: ReleaseKind }>(
      RELEASES,
      {
        columns: ["revision", "kind"],
        where: { and: [{ column: "id", op: "=", value: releaseId }] },
      }
    );
    if (release === undefined) return null;
    const affected = await tx.updateCount(
      RELEASES,
      // The revision last, so no `set` can write a value of its own there.
      {
        ...(move.keepUpdatedAt === true ? {} : { updatedAt: new Date() }),
        ...move.set,
        revision: release.revision + 1,
      },
      {
        and: [
          { column: "id", op: "=", value: releaseId },
          { column: "revision", op: "=", value: release.revision },
          { column: "state", op: "IN", value: [...allowedStates] },
          ...(move.where ?? []),
        ],
      }
    );
    return affected === 0
      ? null
      : { kind: release.kind, revision: release.revision + 1 };
  }

  /**
   * What each release's history says about whether it ran, in one read, for
   * the delete rule (`keptAsRecord`) as the service judges it before a write
   * and as the `delete` capability answers it.
   */
  async runHistoriesOf(
    releaseIds: readonly string[]
  ): Promise<Map<string, ReleaseRunHistory>> {
    return runHistoryOf(this.db, releaseIds);
  }

  /** One member by id, so a caller can learn which release it belongs to. */
  async findMember(memberId: string): Promise<ReleaseMemberRow | undefined> {
    const rows = await this.db.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: { and: [{ column: "id", op: "=", value: memberId }] },
    });
    return rows[0];
  }

  /**
   * Whether these author ids resolve to users who can still act.
   *
   * Public because the WRITE path needs the same question the read path asks. A
   * member whose author is deleted or deactivated is recorded, scheduled, and
   * then fails on every drain with `AUTHOR_UNAVAILABLE`, leaving the release
   * scheduled forever — a failure that only ever shows up as content that did
   * not appear.
   */
  async liveAuthors(ids: string[]): Promise<ReadonlySet<string>> {
    return this.liveAuthorIds(ids);
  }

  /**
   * Releases matching some filters, latest scheduled instant first unless
   * `order` says otherwise. The unpaged read the engine and the dashboard use;
   * {@link findReleasePage} is the same read with a page and a true total.
   */
  async findReleases(
    query: ReleaseListFilters & {
      limit?: number;
      offset?: number;
      order?: ReleaseListOrder;
    }
  ): Promise<ReleaseRow[]> {
    const listing = this.listingFor(query);
    if (listing === null) return [];
    return this.selectPage(listing, query);
  }

  /**
   * One page of releases, and how many match in all.
   *
   * With a `tab`, the tab's own conditions and order (`release-tabs`); without
   * one, the filters alone, in scheduled order. The filters narrow either.
   *
   * The rows and the total are two reads, as on every paged list here, not
   * one snapshot: a release that changes state between them (the drain
   * publishing one) can leave them one apart for that response. Holding a
   * transaction open across both to close that would cost every listing for
   * a gap the next request closes by itself.
   */
  async findReleasePage(query: ReleasePageQuery): Promise<ReleasePage> {
    const listing = this.listingFor(query);
    if (listing === null) return { rows: [], total: 0 };
    return {
      rows: await this.selectPage(listing, query),
      total: await this.db.count(RELEASES, { where: listing.where }),
    };
  }

  /**
   * How many releases a listing would hold, without reading them.
   *
   * The question a dashboard asks ("how many need attention?"). It counts the
   * same where clause {@link findReleasePage} counts for its total, built by
   * the same {@link listingFor}, so the two cannot disagree.
   */
  async countReleases(query: ReleasePageQuery): Promise<number> {
    const listing = this.listingFor(query);
    if (listing === null) return 0;
    return this.db.count(RELEASES, { where: listing.where });
  }

  /**
   * Whether a listing would hold any release at all, reading one id rather
   * than counting.
   *
   * The question a dashboard asks before offering a releases card on every
   * load. The same where clause {@link findReleasePage} reads, built by the
   * same {@link listingFor}, so it can never say "yes" where the list would
   * be empty; only the projection and the bound differ.
   *
   * @experimental
   */
  async anyRelease(
    query: Omit<ReleasePageQuery, "offset" | "limit">
  ): Promise<boolean> {
    const listing = this.listingFor(query);
    if (listing === null) return false;
    const rows = await this.db.select<Pick<ReleaseRow, "id">>(RELEASES, {
      where: listing.where,
      columns: ["id"],
      limit: 1,
    });
    return rows.length > 0;
  }

  /**
   * Each of these days' releases, counted by state, with the first `perDay` of
   * them read in full.
   *
   * One read of every release in the window, in the order the list filtered
   * to one day shows them. The counts and the releases each day shows are both
   * taken from it, so they describe the same moment: two reads would let the
   * drain publish a release between them, and a day would count it as
   * scheduled while showing it as published. Counting every release is what
   * makes the counts complete, since a count of a page would only count the
   * page. Releases are one per launch, so a six-week window holds tens of
   * them, and the window is the bound on this read. The port has no grouped
   * count, and a count per day and state would be one query per pair.
   *
   * Through {@link listingFor}, with the plain soonest-first order, so the
   * releases a day shows are the first rows of that day's list and the window
   * narrows by `kind` exactly as the list does.
   */
  async findReleaseCalendar(query: {
    days: readonly ZonedDay[];
    kind?: ReleaseKind;
    perDay: number;
  }): Promise<ReleaseCalendarDay[]> {
    const { days } = query;
    if (days.length === 0) return [];
    const listing = this.listingFor({
      kind: query.kind,
      placedWithin: { start: days[0].start, end: days[days.length - 1].end },
      order: "soonest",
    });
    const rows =
      listing === null
        ? []
        : await this.db.select<ReleaseRow>(RELEASES, {
            where: listing.where,
            orderBy: listing.orderBy,
          });
    const byId = new Map(rows.map(row => [row.id, row]));
    return tallyByDay(days, rows, query.perDay).map(
      ({ firstIds, ...tally }) => ({
        ...tally,
        // From the rows just counted, so a day never shows a release in a
        // state other than the one its counts hold it in.
        releases: firstIds.flatMap(id => byId.get(id) ?? []),
      })
    );
  }

  /**
   * A listing as one where clause and one order: its tab's, or the plain
   * scheduled order, narrowed by the filters. `null` when it can match
   * nothing.
   *
   * The ONE place a listing's conditions are put together, for the page, its
   * total and the count alike.
   */
  private listingFor(
    query: ReleasePageQuery
  ): { where: ReleasesWhere; orderBy: ReleaseTabOrder[] } | null {
    const extra = this.filterConditions(query);
    if (extra === null) return null;
    const tab = this.tabQueryFor(query);
    return { where: { and: [...tab.where, ...extra] }, orderBy: tab.orderBy };
  }

  /** The tab's own query, or the plain scheduled order with no conditions. */
  private tabQueryFor(query: ReleasePageQuery): ReleaseTabQuery {
    if (query.tab === undefined) return scheduleOrderQuery(query.order);
    if (query.now === undefined) {
      // A tab without a moment cannot say which scheduled releases are
      // overdue. Refused rather than defaulted to the clock, so the one place
      // that decides "now" for a request stays the caller.
      throw NextlyError.internal({
        logContext: { reason: "release-tab-without-now", tab: query.tab },
      });
    }
    return releaseTabQuery(query.tab, query.now, query.order, query.reason);
  }

  /**
   * The filters as conditions, or `null` when they can match nothing.
   *
   * `null` rather than a condition that is always false, because an explicitly
   * EMPTY id list means "none of them" — answering it with every release would
   * be the widest possible wrong answer — and `IN ()` is a syntax error on every
   * dialect this supports.
   */
  private filterConditions(
    filters: ReleaseListFilters
  ): (ReleasesWhereCondition | ReleasesWhere)[] | null {
    const conditions: (ReleasesWhereCondition | ReleasesWhere)[] = [];
    if (filters.ids !== undefined) {
      if (filters.ids.length === 0) return null;
      conditions.push({
        column: "id",
        op: "IN",
        value: [...new Set(filters.ids)],
      });
    }
    if (filters.state !== undefined) {
      conditions.push({ column: "state", op: "=", value: filters.state });
    }
    if (filters.kind !== undefined) {
      conditions.push({ column: "kind", op: "=", value: filters.kind });
    }
    conditions.push(...scheduleWindowConditions(filters));
    if (filters.search !== undefined && filters.search.length > 0) {
      // In the WHERE clause, before the count and the page, so the total and
      // every page cover all matching releases. A search applied to a page
      // after reading it finds only what that page happened to hold.
      conditions.push({
        or: [
          releaseSearchCondition("title", filters.search),
          releaseSearchCondition("description", filters.search),
        ],
      });
    }
    return conditions;
  }

  /** One page of a listing's rows, in its order. */
  private selectPage(
    listing: { where: ReleasesWhere; orderBy: ReleaseTabOrder[] },
    page: { offset?: number; limit?: number }
  ): Promise<ReleaseRow[]> {
    return this.db.select<ReleaseRow>(RELEASES, {
      where: listing.where,
      orderBy: listing.orderBy,
      ...(page.offset !== undefined && page.offset > 0
        ? { offset: page.offset }
        : {}),
      ...(page.limit !== undefined ? { limit: page.limit } : {}),
    });
  }

  /**
   * Every scheduled release whose instant has arrived, and no other.
   *
   * Asked of the database, on the `(state, scheduled_at)` index the table
   * carries for exactly this question, so a site with a year of launches
   * planned reads only the ones due rather than every scheduled release.
   * The due boundary is `releaseDueCondition`, the one `resolveReleaseEffect`
   * evaluates too; which member wins is still that function's alone.
   */
  async findDueReleases(now: Date): Promise<ReleaseRow[]> {
    return this.db.select<ReleaseRow>(RELEASES, {
      where: {
        and: [
          { column: "state", op: "=", value: "scheduled" },
          releaseDueCondition(now),
        ],
      },
    });
  }

  /**
   * Move a materialised COMPONENT of releases to `published`, all or none,
   * and say which THIS caller moved: every release given, or none.
   *
   * Fenced on `state = "scheduled"`, and the answer matters. The runner that
   * delivers materialisation is at-least-once by contract, so two passes can
   * apply the same release; the member writes are idempotent and survive that,
   * but the transition is not something to report twice. The fence also refuses
   * a release CANCELLED between the drain reading it and this write — without
   * it, calling a release off during its own materialisation would still mark
   * it published.
   *
   * And fenced on each release's `revision` and `scheduledAt` as the pass
   * planned against them. State alone admits a release POSTPONED, renamed or
   * otherwise moved after the plan was loaded: it is still `scheduled`, so a
   * pass whose actions were applied, or already marked applied, for the old
   * release would mark it published and lose the change. Any move since the
   * plan raised the revision, so it matches nothing.
   *
   * WHOLE OR NOT AT ALL, for the reason `blockReleases` gives: settling the
   * later release of a component while an earlier one, moved since the plan,
   * stays scheduled leaves the earlier one the winner on their shared
   * documents, and the next pass would republish what the component took down.
   *
   * Through `advanceRevision`, so publishing bumps each revision as every
   * other move of a release does.
   *
   * A release that ran past the overdue cutoff tells its creator and every
   * person who may publish releases that it ran late, in the same
   * transaction, keyed on the instant it missed: the key the drain's overdue
   * pass uses ({@link recordOverdueReleases}), so a runner that catches up
   * late still tells them, and one miss is told once whichever saw it first.
   * Having run, the release is sorted, so its alerts are fixed in the same
   * transaction ({@link fixSortedAlerts}): a "ran late" alert is emailed and
   * never stays open.
   *
   * With `runs`, each release's run is recorded in the same transaction, as
   * published (`release-run-rows`).
   */
  async markReleasesPublished(
    entries: readonly { id: string; revision: number; scheduledAt: Date }[],
    at: Date,
    options: { runs?: ReleaseRunEnds } = {}
  ): Promise<readonly string[]> {
    // Asked of the cutoff the Needs attention tab uses, never of arithmetic
    // of its own, so "ran late" and "was overdue" are one judgement.
    const late = (entry: { scheduledAt: Date }) =>
      entry.scheduledAt.getTime() < overdueCutoff(at).getTime();
    // Before the transaction, for the reason `blockReleases` gives: a run
    // fixes any alert its release had, and tells of one that ran late.
    await this.noticesReady();
    const moved = await this.moveComponentWhole(
      entries,
      entry => ({
        set: {
          state: "published" satisfies ReleaseState,
          publishedAt: at,
          updatedAt: at,
        },
        where: [
          { column: "revision", op: "=", value: entry.revision },
          { column: "scheduledAt", op: "=", value: entry.scheduledAt },
        ],
      }),
      // Each release's `release-published`, in the settle's transaction, so a
      // component settles with its events or not at all. The run is the
      // system's.
      async (tx, entry) => {
        await this.recordEvent(tx, entry.id, {
          kind: "published",
          actor: SYSTEM_RELEASE_EVENT_ACTOR,
          fromState: "scheduled",
          toState: "published",
        });
        if (late(entry)) {
          await this.tellRanLate(tx, entry, at);
        }
        await this.fixSortedAlerts(tx, entry.id);
        // The pass's run, where the drain settles it; otherwise what earlier
        // passes kept of it, ended here.
        if (options.runs !== undefined) {
          await options.runs.endIn(tx, entry.id, { outcome: "published" });
        } else {
          await endSetAsideReleaseIn(tx, entry.id, { outcome: "published" });
        }
      }
    );
    return moved.map(entry => entry.id);
  }

  /**
   * The "ran late" alert of {@link markReleasesPublished}, on its
   * transaction.
   */
  private async tellRanLate(
    tx: ReleasesTxApi,
    entry: { id: string; scheduledAt: Date },
    at: Date
  ): Promise<void> {
    const scheduledAt = isoOf(entry.scheduledAt);
    await this.tellAlert(tx, entry.id, {
      kind: RELEASE_OVERDUE_NOTICE,
      occurrence: scheduledAt,
      data: release => ({
        title: release.title,
        scheduledAt,
        timezone: release.timezone,
        ranAt: at.toISOString(),
      }),
      // A person the drain's pass already told keeps "missed its time": the
      // run that follows is the same miss, not a new report.
      onRepeat: "keep",
    });
  }

  /**
   * Whether this member's own write marked it applied for `revision`.
   *
   * Asked after each content write, resolved or rejected, because the
   * promise cannot say: a write commits before its `afterUpdate` hooks run, so
   * one whose hook threw rejects having landed, and one whose hook rewrote the
   * status resolves having applied nothing. The mark is set in the write's own
   * transaction only when the write stored the action's status, so it answers
   * both without reading the document, which a read hook could rewrite.
   */
  async isMemberApplied(memberId: string, revision: number): Promise<boolean> {
    const [row] = await this.db.select<Pick<DrainMemberRow, "appliedRevision">>(
      MEMBERS,
      {
        columns: ["appliedRevision"],
        where: { and: [{ column: "id", op: "=", value: memberId }] },
      }
    );
    return row !== undefined && memberAppliedFor(row, revision);
  }

  /**
   * Whether this release is still scheduled FOR THE SAME INSTANT the plan was
   * built against.
   *
   * Asked immediately before each content write, because cancelling is the one
   * thing a person does to a release BETWEEN a drain reading it and the drain
   * acting on it, and the fence on `markReleasesPublished` comes too late — it
   * stops the row being marked published and cannot un-publish the documents.
   *
   * This narrows the window to a single action rather than closing it: a cancel
   * landing during the write itself is still lost. Closing it entirely would
   * need a claim into a distinct in-progress state, which this schema's
   * `draft | scheduled | published | cancelled` cannot express, and which would
   * trade this race for a worse one — a crash mid-pass would strand the release
   * in a state no later drain picks up.
   */
  async isStillDueAt(id: string, scheduledAt: Date): Promise<boolean> {
    const rows = await this.db.select<{
      state: ReleaseState;
      scheduledAt: Date | null;
    }>(RELEASES, {
      columns: ["state", "scheduledAt"],
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    const row = rows[0];
    if (row === undefined || row.state !== "scheduled") return false;

    // The INSTANT too, not only the state. Postponing a due release leaves it
    // `scheduled`, so a state-only check sees nothing wrong and the stale plan
    // publishes at the moment somebody just moved it away from.
    //
    // Compared in whole seconds: SQLite stores epoch seconds, so a millisecond
    // comparison would hold on two dialects and fail on the third for a
    // difference that is not real.
    if (row.scheduledAt === null) return false;
    return (
      Math.floor(row.scheduledAt.getTime() / 1000) ===
      Math.floor(scheduledAt.getTime() / 1000)
    );
  }

  /**
   * Every member of one release, in the order they were added.
   *
   * Ordered, not left to the database: without an ORDER BY each engine may
   * return rows in whatever order its plan reads them, which happens to be
   * insertion order on a small table and stops being so without notice. The
   * id breaks ties on the creation time, and is time-ordered for that reason
   * (`addMember`).
   *
   * Members added before ids were time-ordered carry random ids, so two of
   * them sharing a creation instant — one second, on SQLite — keep a stable
   * but arbitrary order between themselves. Their creation times still order
   * them against every other member.
   */
  async listMembers(releaseId: string): Promise<ReleaseMemberRow[]> {
    return this.db.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: { and: [{ column: "releaseId", op: "=", value: releaseId }] },
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
  }

  /**
   * At most `limit` members of several releases in one read, each release's
   * in the order {@link listMembers} reads them (added instant, then id), the
   * releases interleaved by that order. A reader walking many releases asks
   * once for a run of them rather than once per release; `limit` bounds the
   * read, and a result that fills it may hold only part of some release.
   * None are read for no ids.
   */
  async listMembersOfReleases(
    releaseIds: readonly string[],
    limit: number
  ): Promise<ReleaseMemberRow[]> {
    if (releaseIds.length === 0) return [];
    return this.db.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: membersOf(releaseIds),
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      limit,
    });
  }

  /**
   * At most `limit` scheduled releases, soonest first: those after `after`
   * (a release's scheduled instant, creation and id) when it is given,
   * otherwise from the first, and none scheduled before `from`. The bounded
   * read for a reader that walks the schedule a batch at a time, resuming each
   * batch by the last release's own values rather than by how many came before,
   * so a release that publishes or is cancelled mid-walk moves no other.
   */
  async listScheduledWindow(window: {
    after?: { scheduledAt: Date | null; createdAt: Date; id: string };
    from?: Date;
    limit: number;
  }): Promise<ReleaseRow[]> {
    const listing = this.listingFor({
      state: "scheduled",
      order: "soonest",
      ...(window.from === undefined ? {} : { scheduledAfter: window.from }),
    });
    if (listing === null) return [];
    return this.selectPage(
      {
        where: {
          and: [
            listing.where,
            ...(window.after ? [soonestAfter(window.after)] : []),
          ],
        },
        orderBy: listing.orderBy,
      },
      { limit: window.limit }
    );
  }

  /**
   * At most `limit` of one release's members, in the order
   * {@link listMembers} reads them: those added after `after` (an added
   * instant and an id) when it is given, otherwise from the first.
   * The bounded read of a release, for a reader that walks it a window at a
   * time rather than loading every member it holds.
   */
  async listMembersWindow(
    releaseId: string,
    window: {
      after?: { createdAt: Date; id: string };
      limit: number;
    }
  ): Promise<ReleaseMemberRow[]> {
    return this.db.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: {
        and: [
          { column: "releaseId", op: "=", value: releaseId },
          ...(window.after ? [addedAfter(window.after)] : []),
        ],
      },
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      limit: window.limit,
    });
  }

  /**
   * Members of many releases in one query per run of
   * {@link IDS_PER_LOOKUP} release ids, not one per release.
   *
   * The materialisation pass loads every due release's members before it writes
   * anything, and asking per release put N serial round trips in front of the
   * first content mutation — worst exactly when N is large, which is when a
   * deployment or an imported schedule leaves many releases due together.
   *
   * The empty case returns without asking: `IN ()` is a syntax error on every
   * dialect this supports, and "no releases" is an ordinary state, not a
   * caller's mistake.
   */
  /**
   * How many members each of these releases holds, keyed by release id; a
   * release holding none is absent. One query that reads the release column
   * only, since the port has no grouped count, and none when there are no ids.
   */
  async memberCountsOf(
    releaseIds: readonly string[]
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (releaseIds.length === 0) return counts;
    const rows = await this.db.select<{ releaseId: string }>(MEMBERS, {
      columns: ["releaseId"],
      where: membersOf(releaseIds),
    });
    for (const row of rows) {
      counts.set(row.releaseId, (counts.get(row.releaseId) ?? 0) + 1);
    }
    return counts;
  }

  async listMembersOf(releaseIds: string[]): Promise<DrainMemberRow[]> {
    // The drain's read, and the one read that carries the applied mark. In
    // runs of release ids ({@link IDS_PER_LOOKUP}), so a backlog of more due
    // releases than one statement may bind is still read; none when no ids.
    const members: DrainMemberRow[] = [];
    for (const ids of idBatches(releaseIds)) {
      members.push(
        ...(await this.db.select<DrainMemberRow>(MEMBERS, {
          columns: [...MEMBER_COLUMNS, "appliedRevision"],
          where: membersOf(ids),
        }))
      );
    }
    return members;
  }

  /**
   * The still-scheduled releases holding what an event names, each with only
   * its members that the event is about, in the order they were added.
   *
   * Scheduled, whatever its instant: a release whose instant has passed and
   * which no drain has run yet is in effect for readers, and is the one an
   * event most needs to reach.
   *
   * Documents and scopes are found by the member index (scope, slug, entry),
   * and their releases by id. Authors are found from the scheduled releases
   * (the state index) and their members (the release index), since a member's
   * author is not indexed. Two queries either way, and none when nothing is
   * named. A list of ids too long for one statement is read in runs
   * ({@link IDS_PER_LOOKUP}).
   */
  async scheduledMembersFor(
    target: ReleaseRecheckTarget
  ): Promise<Array<{ release: ReleaseRow; members: ReleaseMemberRow[] }>> {
    const members = await this.membersNamedBy(target);
    if (members.length === 0) return [];
    const releases: ReleaseRow[] = [];
    for (const ids of idBatches(members.map(member => member.releaseId))) {
      releases.push(
        ...(await this.findReleases({
          ids,
          state: "scheduled" satisfies ReleaseState,
        }))
      );
    }
    return releases.map(release => ({
      release,
      members: members.filter(member => member.releaseId === release.id),
    }));
  }

  /**
   * The due releases holding these documents, each with its members naming them, as a walk of
   * shared documents asks (`dueComponentsHolding`); and the documents held by more than `limit`
   * due releases, named in `overflow`, whose holders are read no further.
   *
   * A walk needs only to learn that such a document is past its bound, so it is not read whole:
   * the members naming the documents are read in pages ordered by document, each of at most
   * `limit + 1` rows, with their releases looked up page by page, and a document is followed
   * until `limit + 1` due releases hold it; the next page starts past its remaining members.
   * Members of releases not due (a draft, a release run long ago) are still read, as before.
   */
  async dueHoldersOf(
    documents: readonly ReleaseRecheckDocument[],
    now: Date,
    limit: number
  ): Promise<DueHolders> {
    const holding = new Map<
      string,
      { release: ReleaseRow; members: ReleaseMemberRow[] }
    >();
    const overflow: ReleaseRecheckDocument[] = [];
    // Each release looked up once: the row while it is scheduled and due, null otherwise.
    const due = new Map<string, ReleaseRow | null>();
    for (const where of memberIndexConditions(documents)) {
      // Each document's due releases counted so far, a release once however many of the
      // document's languages it holds: the bound is on releases, not member rows.
      const counted = new Map<string, Set<string>>();
      const countOf = (entryId: string) => counted.get(entryId)?.size ?? 0;
      let after: ReleasesWhere | null = null;
      let size = limit + 1;
      for (;;) {
        const page = await this.db.select<ReleaseMemberRow>(MEMBERS, {
          columns: [...MEMBER_COLUMNS],
          where: after === null ? where : { and: [where, after] },
          orderBy: [
            { column: "entryId", direction: "asc" },
            { column: "id", direction: "asc" },
          ],
          limit: size,
        });
        await this.lookUpDue(page, due, now);
        for (const member of page) {
          takeDueHolder(member, due, counted, limit, holding, overflow);
        }
        const last = page[page.length - 1];
        if (page.length < size || last === undefined) break;
        ({ after, size } = nextHolderPage(last, countOf(last.entryId), limit));
      }
    }
    return { holding: [...holding.values()], overflow };
  }

  /** Look up each release of these members not already in `due`: its row when due, else null. */
  private async lookUpDue(
    members: readonly ReleaseMemberRow[],
    due: Map<string, ReleaseRow | null>,
    now: Date
  ): Promise<void> {
    const unknown = members
      .map(member => member.releaseId)
      .filter(id => !due.has(id));
    for (const ids of idBatches(unknown)) {
      for (const id of ids) due.set(id, null);
      for (const release of await this.findReleases({
        ids,
        state: "scheduled" satisfies ReleaseState,
      })) {
        if (release.scheduledAt !== null && isDueAt(release.scheduledAt, now)) {
          due.set(release.id, release);
        }
      }
    }
  }

  /** The members an event names, of any release; see `scheduledMembersFor`. */
  private async membersNamedBy(
    target: ReleaseRecheckTarget
  ): Promise<ReleaseMemberRow[]> {
    const inOrder = [
      { column: "createdAt", direction: "asc" as const },
      { column: "id", direction: "asc" as const },
    ];
    if ("documents" in target || "scopes" in target) {
      const members: ReleaseMemberRow[] = [];
      for (const where of memberIndexConditions(
        "documents" in target ? target.documents : target.scopes
      )) {
        members.push(
          ...(await this.db.select<ReleaseMemberRow>(MEMBERS, { where }))
        );
      }
      // Each run is read on its own, so the order members were added in is
      // restored across them.
      return members.sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
    }
    if ("authors" in target && target.authors.length === 0) return [];
    const scheduled = await this.db.select<{ id: string }>(RELEASES, {
      columns: ["id"],
      where: {
        and: [{ column: "state", op: "=", value: "scheduled" }],
      },
    });
    // A run of releases at a time: every scheduled release can be more ids
    // than one statement may bind. Each run holds whole releases, so each
    // release's members still come in the order they were added.
    const members: ReleaseMemberRow[] = [];
    for (const ids of idBatches(scheduled.map(row => row.id))) {
      members.push(
        ...(await this.db.select<ReleaseMemberRow>(MEMBERS, {
          where: {
            and: [
              ...membersOf(ids).and,
              ...("authors" in target
                ? [
                    {
                      column: "createdBy",
                      op: "IN" as const,
                      value: [...new Set(target.authors)],
                    },
                  ]
                : []),
            ],
          },
          orderBy: inOrder,
        }))
      );
    }
    return members;
  }

  /**
   * How many documents each of these releases holds, and how many it puts
   * live and takes down, keyed by release id; a release holding none is
   * absent.
   *
   * ONE query for a whole page of releases, reading the two columns the
   * counts are made of. The port has no grouped count, so the rows are
   * counted here; a page is at most a few hundred releases of at most a few
   * hundred documents each, two short columns a row.
   */
  async memberActionCountsOf(
    releaseIds: readonly string[]
  ): Promise<Map<string, ReleaseMemberCounts>> {
    const counts = new Map<string, ReleaseMemberCounts>();
    if (releaseIds.length === 0) return counts;
    const rows = await this.db.select<{
      releaseId: string;
      action: ReleaseMemberAction;
    }>(MEMBERS, {
      columns: ["releaseId", "action"],
      where: membersOf(releaseIds),
    });
    for (const row of rows) {
      const count = counts.get(row.releaseId) ?? {
        total: 0,
        goLive: 0,
        comeDown: 0,
      };
      count.total += 1;
      if (row.action === "unpublish") count.comeDown += 1;
      else count.goLive += 1;
      counts.set(row.releaseId, count);
    }
    return counts;
  }

  /**
   * The members of many releases in ONE query, each release's in the order
   * {@link listMembers} gives them: by creation time, the id breaking ties.
   *
   * The order is the same one so that anything worked out over a release's
   * members reads the same whether its members were read alone or with a
   * page of others.
   */
  async listMembersInOrderOf(
    releaseIds: readonly string[]
  ): Promise<ReleaseMemberRow[]> {
    if (releaseIds.length === 0) return [];
    return this.db.select<ReleaseMemberRow>(MEMBERS, {
      where: membersOf(releaseIds),
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
  }

  /**
   * Put a document into a release, in one transaction with a bump of the
   * release's revision, and only while the release is in one of
   * `allowedStates`.
   *
   * The states are the CALLER'S judgement of what this change may land on —
   * the assembling states alone, or the committed ones too for a caller who
   * may publish — and the fence makes that judgement hold at the write: a
   * release scheduled after it was judged refuses the member rather than
   * gaining one nobody with the authority approved. The revision bump is what
   * a schedule judged before this add then misses on.
   *
   * @throws NextlyError CONFLICT when the release is not there or not in
   *   `allowedStates`; nothing is written then. A unique violation from the
   *   insert rolls the revision back with it and propagates as the driver
   *   reported it, for the caller to say which index refused.
   */
  async addMember(
    input: NewReleaseMember,
    allowedStates: readonly ReleaseState[],
    /**
     * Asked how many members the release holds, under the release-row lock
     * and inside the insert's transaction; an error it returns refuses the
     * add with nothing written. Under the lock, concurrent adds to one
     * release are judged one after another, so a limit holds however many
     * arrive at once.
     */
    refuseWhenHolding?: (held: number) => NextlyError | null,
    /** Who added it, recorded with `release-document-added` in this write. */
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<ReleaseMemberRow> {
    // Tells a fence miss from a database failure, as in `blockReleases`: the
    // flag decides, not the shape of the error.
    let fenceMissed = false;
    // Held in an object so the refusal set inside the transaction keeps its
    // type once the transaction has thrown it.
    const limit: { refused: NextlyError | null } = { refused: null };
    let row: ReleaseMemberRow;
    try {
      row = await this.db.transaction(async tx => {
        await this.lockActor(tx, by);
        const release = await this.advanceRevision(
          tx,
          input.releaseId,
          allowedStates
        );
        if (release === null) {
          fenceMissed = true;
          throw releaseMovedConflict(input.releaseId, "add-member");
        }
        if (refuseWhenHolding !== undefined) {
          const held = await tx.select<{ memberKey: string }>(MEMBERS, {
            columns: ["memberKey"],
            where: membersOf([input.releaseId]),
          });
          // The same document again is the duplicate it is, however full the
          // release: the unique index refuses it below, as it always has.
          const key = releaseMemberKey(input.releaseId, input);
          if (!held.some(member => member.memberKey === key)) {
            limit.refused = refuseWhenHolding(held.length);
            if (limit.refused !== null) throw limit.refused;
          }
        }
        return insertMember(tx, input, release.kind, by, this.lockServer);
      });
    } catch (error) {
      if (fenceMissed) {
        throw releaseMovedConflict(input.releaseId, "add-member");
      }
      if (limit.refused !== null) throw limit.refused;
      throw error;
    }
    // AFTER THE COMMIT, never inside it, for the reason `blockReleases` gives.
    // Membership can change AFTER a release is scheduled, and then this
    // document's cached pages are bounded by a schedule that did not include
    // it. Flushed here for the same reason scheduling flushes: a bound computed
    // at read time cannot reach into an entry that already exists.
    await this.revalidateMembersOf(input.releaseId);
    return row;
  }

  /**
   * Put several documents into a release in ONE transaction, all of them or
   * none: optionally creating the release first, and optionally scheduling it
   * last. The step that adds several documents at once, and the one that
   * schedules a document on its own, with an existing release or in a new one.
   *
   * Fenced as one add is (`addMember`): the release is locked and its
   * revision bumped while it is in `allowedStates`, and the limit is judged
   * under that lock, over the documents it does not hold yet. A schedule is
   * then fenced on the revision this step left, so nothing can have moved the
   * release between its documents landing and its schedule. Any refusal, a
   * fence missed, or any failure of any write, the last included, rolls back
   * every write before it: no release, no member, no event and no revision
   * bump is left.
   *
   * @throws NextlyError CONFLICT when the release is not there, not in
   *   `allowedStates`, or moved before its schedule; the limit's refusal; and
   *   a unique violation as the driver reported it, for the caller to say
   *   which index refused.
   */
  async addMembers(write: MembersWrite): Promise<MembersWritten> {
    assertNamesOneRelease(write);
    const by = write.by ?? SYSTEM_RELEASE_EVENT_ACTOR;
    // Told apart from a database failure by these, as in `addMember`.
    let fenceMissed = false;
    const limit: { refused: NextlyError | null } = { refused: null };
    // A schedule here can resume a stopped release, which fixes its alerts:
    // probed before the transaction, for the reason `blockReleases` gives.
    if (write.schedule !== undefined) await this.noticesReady();
    let written: MembersWritten;
    try {
      written = await this.db.transaction(async tx => {
        await this.lockActor(tx, by);
        if (write.create !== undefined) {
          await insertRelease(tx, write.create, by, this.lockServer);
        }
        const release = await this.advanceRevision(
          tx,
          write.releaseId,
          write.allowedStates
        );
        if (release === null) {
          fenceMissed = true;
          throw releaseMovedConflict(write.releaseId, "add-member");
        }
        if (write.refuseWhenHolding !== undefined) {
          const held = await tx.select<{ memberKey: string }>(MEMBERS, {
            columns: ["memberKey"],
            where: membersOf([write.releaseId]),
          });
          const keys = new Set(held.map(member => member.memberKey));
          // A document already held is the duplicate it is, however full the
          // release: the unique index refuses it below, as for one add.
          const adding = write.members.filter(
            member => !keys.has(releaseMemberKey(write.releaseId, member))
          ).length;
          limit.refused = write.refuseWhenHolding(held.length, adding);
          if (limit.refused !== null) throw limit.refused;
        }
        const members: ReleaseMemberRow[] = [];
        for (const member of write.members) {
          members.push(
            await insertMember(tx, member, release.kind, by, this.lockServer)
          );
        }
        if (write.schedule !== undefined) {
          const { at, timezone, from } = write.schedule;
          if (
            !(await this.scheduleOn(
              tx,
              write.releaseId,
              at,
              timezone,
              from,
              release.revision,
              by,
              "schedule"
            ))
          ) {
            fenceMissed = true;
            throw releaseMovedConflict(write.releaseId, "add-member");
          }
        }
        // The release as this transaction left it, read inside it, so the
        // answer is this step's and not a later one's.
        const [row] = await tx.select<ReleaseRow>(RELEASES, {
          where: { and: [{ column: "id", op: "=", value: write.releaseId }] },
        });
        return { release: row, members };
      });
    } catch (error) {
      if (fenceMissed) {
        throw releaseMovedConflict(write.releaseId, "add-member");
      }
      if (limit.refused !== null) throw limit.refused;
      throw error;
    }
    // AFTER THE COMMIT, never inside it, for the reason `blockReleases` gives:
    // the documents' cached pages, and the transition memo, now answer to a
    // release that holds them.
    await this.revalidateMembersOf(write.releaseId);
    return written;
  }

  /**
   * Take a member out of its release, in one transaction with a bump of the
   * release's revision, and only while the release is in one of
   * `allowedStates`.
   *
   * Takes the member's release as well as its id, so the release is locked
   * before anything is read: every read in the transaction then sees what the
   * lock holder committed. A member never moves between releases, so the pair
   * the caller read is still the member's.
   *
   * A member already gone is not an error: the caller's intent is satisfied.
   * The revision still moves then, which at worst sends a schedule judged
   * before it round again.
   *
   * @throws NextlyError CONFLICT when the release is not there or not in
   *   `allowedStates`; nothing is deleted then.
   */
  async removeMember(
    member: Pick<ReleaseMemberRow, "id" | "releaseId">,
    allowedStates: readonly ReleaseState[],
    /** Who removed it, recorded with `release-document-removed`. */
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<void> {
    let fenceMissed = false;
    let removed: ReleaseMemberRow | undefined;
    try {
      removed = await this.db.transaction(async tx => {
        await this.lockActor(tx, by);
        if (
          (await this.advanceRevision(tx, member.releaseId, allowedStates)) ===
          null
        ) {
          fenceMissed = true;
          throw releaseMovedConflict(member.releaseId, "remove-member");
        }
        const where: VersionsWhere = {
          and: [
            { column: "id", op: "=", value: member.id },
            { column: "releaseId", op: "=", value: member.releaseId },
          ],
        };
        // The row is read BEFORE the delete: afterwards there is nothing left
        // to say which document's tags to flush, and the projection that
        // release was producing would stay cached with no write to clear it.
        const [row] = await tx.select<ReleaseMemberRow>(MEMBERS, {
          columns: [...MEMBER_COLUMNS],
          where,
        });
        // A member already gone removes nothing, and records nothing.
        if (row !== undefined) {
          await tx.delete(MEMBERS, where);
          await this.recordEvent(tx, member.releaseId, {
            kind: "documentRemoved",
            actor: by,
            payload: documentEventPayload(row),
          });
        }
        return row;
      });
    } catch (error) {
      if (fenceMissed) {
        throw releaseMovedConflict(member.releaseId, "remove-member");
      }
      throw error;
    }

    // After the commit, as for an add.
    await this.flushMembers(removed === undefined ? [] : [removed]);
  }

  /**
   * Take a document out of every release not yet out that would publish it,
   * on the caller's transaction `tx`: a restore from the trash brings the
   * document back as a draft for a person to publish, and a release that
   * still held it would publish it at its instant.
   *
   * Each change is the release's own move, as a removal through the service
   * is: a fenced bump of its revision, recorded by `by`. From an ordinary
   * release the member is removed (`documentRemoved`); a single-document
   * release, whose one document this is, is cancelled instead and keeps it
   * (`cancelled`), as taking that document out cancels it. Answers each
   * release changed. Its reads are flushed by `revalidateReleases` once the
   * caller's transaction commits.
   */
  async withdrawFromOpenReleasesOn(
    tx: ReleasesTxApi,
    document: {
      scopeKind: VersionScopeKind;
      scopeSlug: string;
      entryId: string;
    },
    by: ReleaseEventActor
  ): Promise<{ releaseId: string; title: string; cancelled: boolean }[]> {
    const members = await tx.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: {
        and: [
          { column: "scopeKind", op: "=", value: document.scopeKind },
          { column: "scopeSlug", op: "=", value: document.scopeSlug },
          { column: "entryId", op: "=", value: document.entryId },
          { column: "action", op: "=", value: "publish" },
        ],
      },
    });
    const changed: { releaseId: string; title: string; cancelled: boolean }[] =
      [];
    for (const releaseId of new Set(members.map(member => member.releaseId))) {
      const [release] = await tx.select<{ title: string; kind: ReleaseKind }>(
        RELEASES,
        {
          columns: ["title", "kind"],
          where: { and: [{ column: "id", op: "=", value: releaseId }] },
        }
      );
      if (release === undefined) continue;
      if (release.kind === "single") {
        // Its one document: called off, and kept as the record of it.
        const moved = await this.advanceRevision(
          tx,
          releaseId,
          RELEASE_CANCELLABLE_FROM,
          { set: { state: "cancelled" satisfies ReleaseState } }
        );
        if (moved === null) continue;
        await this.recordEvent(tx, releaseId, {
          kind: "cancelled",
          actor: by,
          toState: "cancelled",
        });
        changed.push({ releaseId, title: release.title, cancelled: true });
        continue;
      }
      // Only a release that has not gone out, nor been called off.
      const moved = await this.advanceRevision(tx, releaseId, [
        ...RELEASE_ASSEMBLABLE_FROM,
        ...RELEASE_ASSEMBLABLE_WITH_PUBLISH_FROM,
      ]);
      if (moved === null) continue;
      for (const member of members) {
        if (member.releaseId !== releaseId) continue;
        await tx.delete(MEMBERS, {
          and: [
            { column: "id", op: "=", value: member.id },
            { column: "releaseId", op: "=", value: releaseId },
          ],
        });
        await this.recordEvent(tx, releaseId, {
          kind: "documentRemoved",
          actor: by,
          payload: documentEventPayload(member),
        });
      }
      changed.push({ releaseId, title: release.title, cancelled: false });
    }
    return changed;
  }

  /**
   * Switch a member between going live and coming down, in one transaction
   * with a bump of the release's revision, and only while the release is in
   * one of `allowedStates` — the fence an add and a removal take, for the same
   * reason: a release committed after the caller judged it refuses the switch.
   *
   * The member is read again under the release's lock, so the answer is the
   * row as stored rather than as the caller last saw it. When it already has
   * `action`, nothing is written and the stored row is the answer: a caller
   * that read the old action, while another switch committed, is told what
   * the member now holds, and is not told a switch it asked for happened when
   * the stored row says otherwise.
   *
   * The member's key does not change, since it names the document and not
   * what happens to it.
   *
   * @throws NextlyError CONFLICT when the release is not there or not in
   *   `allowedStates`, and NOT_FOUND when the member has gone since it was
   *   read; nothing is written then.
   */
  async changeMemberAction(
    member: Pick<ReleaseMemberRow, "id" | "releaseId">,
    action: ReleaseMemberAction,
    allowedStates: readonly ReleaseState[],
    /** Who switched it, recorded with `release-document-action-changed`. */
    by: ReleaseEventActor = SYSTEM_RELEASE_EVENT_ACTOR
  ): Promise<ReleaseMemberRow> {
    const where: VersionsWhere = {
      and: [
        { column: "id", op: "=", value: member.id },
        { column: "releaseId", op: "=", value: member.releaseId },
      ],
    };
    let fenceMissed = false;
    let outcome: { row: ReleaseMemberRow; wrote: boolean } | undefined;
    try {
      outcome = await this.db.transaction(async tx => {
        await this.lockActor(tx, by);
        await tx.lockRow(RELEASES, member.releaseId);
        const [stored] = await tx.select<ReleaseMemberRow>(MEMBERS, {
          columns: [...MEMBER_COLUMNS],
          where,
        });
        if (stored === undefined) return undefined;
        if (stored.action === action) return { row: stored, wrote: false };
        if (
          (await this.advanceRevision(tx, member.releaseId, allowedStates)) ===
          null
        ) {
          fenceMissed = true;
          throw releaseMovedConflict(member.releaseId, "change-member-action");
        }
        await tx.updateCount(MEMBERS, { action }, where);
        await this.recordEvent(tx, member.releaseId, {
          kind: "documentActionChanged",
          actor: by,
          payload: {
            ...documentEventPayload({ ...stored, action }),
            from: stored.action,
          },
        });
        return { row: { ...stored, action }, wrote: true };
      });
    } catch (error) {
      if (fenceMissed) {
        throw releaseMovedConflict(member.releaseId, "change-member-action");
      }
      throw error;
    }
    if (outcome === undefined) {
      // Removed between the caller's read and this write.
      throw NextlyError.notFound({
        logContext: {
          reason: "release-member-not-found",
          memberId: member.id,
          releaseId: member.releaseId,
        },
      });
    }
    // After the commit: the document's cached pages were bounded by the
    // action it had. Nothing to drop when nothing was written.
    if (outcome.wrote) await this.flushMembers([outcome.row]);
    return outcome.row;
  }

  /**
   * Members of releases IN `states` for each of `refs`, in a CONSTANT number of
   * queries — two, and never one per document.
   *
   * `states` decides which releases count, and it defaults to the read path's
   * {@link RELEASE_STATES_AFFECTING_CONTENT} because that is the caller which
   * must never widen by accident: admitting a blocked release here would let a
   * release that has stopped go on deciding what a visitor sees. A surface that
   * wants more — a document's banner, which must keep reporting a release that
   * stopped — asks for it explicitly and says why at the call site.
   *
   * Never call this per row. A listing read resolves its whole result set here
   * and then asks `resolveReleaseEffect` per document, so the database cost
   * does not grow with the page size. Two rather than one because a member row
   * does not carry its release's state or time, and the port this repository
   * is built on has no join: the second query is over the releases those
   * members name, which is bounded by the number of releases, not documents.
   *
   * `now` is accepted but not used as a filter: every member of a scheduled
   * release is returned, and whether its time has come is decided by the pure
   * rule. Filtering here as well would put the same judgement in two places.
   */
  async findDueMembersFor(
    refs: DocumentRef[],
    _now: Date,
    states: readonly ReleaseState[] = RELEASE_STATES_AFFECTING_CONTENT
  ): Promise<Map<string, DueMember[]>> {
    const grouped = new Map<string, DueMember[]>();
    // No refs means no question to ask. Returning early keeps an empty listing
    // from issuing a query whose IN clause would be empty.
    if (refs.length === 0) return grouped;

    const scheduled = await this.db.select<
      ReleaseMemberRow & { scheduledAt: Date | null; state: ReleaseState }
    >(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: {
        and: [
          { column: "entryId", op: "IN", value: refs.map(r => r.entryId) },
          {
            column: "scopeSlug",
            op: "IN",
            value: [...new Set(refs.map(r => r.scopeSlug))],
          },
        ],
      },
    });

    // The release each member belongs to decides whether it counts, and the
    // member row does not carry that. Resolved from a second lookup only
    // when there are members at all, so the common case — nothing scheduled
    // anywhere — still costs the single query above.
    if (scheduled.length === 0) return grouped;
    const releases = await this.loadReleasesInStates(
      scheduled.map(m => m.releaseId),
      states
    );

    const wanted = new Set(refs.map(documentRefKey));
    for (const member of scheduled) {
      const release = releases.get(member.releaseId);
      if (release === undefined || release.scheduledAt === null) continue;
      const key = documentRefKey(member);
      if (!wanted.has(key)) continue;
      const list = grouped.get(key) ?? [];
      list.push({
        memberId: member.id,
        releaseId: member.releaseId,
        action: member.action,
        scheduledAt: release.scheduledAt,
        createdAt: member.createdAt,
        createdBy: member.createdBy,
      });
      grouped.set(key, list);
    }
    return grouped;
  }

  /**
   * The documents in one scope that a due release would PUBLISH.
   *
   * ## Why this exists at all, given `findDueMembersFor`
   *
   * That one decorates documents a read is already holding, which works in one
   * direction only. A read filters `status` in SQL, so a document stored as a
   * draft is excluded by the DATABASE before any decoration runs — and a
   * post-filter cannot add back a row the query never returned. Hiding a
   * published document works; revealing an unpublished one needs the filter
   * itself to know, which is what this answers.
   *
   * ## Why it resolves the effect rather than matching `action = "publish"`
   *
   * A document can belong to several releases — "publish on the 1st",
   * "unpublish on the 20th" is the ordinary case — so from the 20th two members
   * are due at once and the later must win. Matching the action column alone
   * would name a document whose takedown has already come due, the read filter
   * would admit its row, and the per-document decoration would then hide it
   * again. That disagreement surfaces as a listing whose count does not match
   * its contents.
   *
   * Running `resolveReleaseEffect` here means the filter and the decoration
   * reach their answer through the SAME pure rule, so they cannot disagree.
   */
  async findDueDecisions(input: {
    scopeKind: VersionScopeKind;
    scopeSlug: string;
    now: Date;
  }): Promise<ReleaseDecisions> {
    // DOCUMENT-WIDE members only. Per-locale lifecycle does not live on the row
    // this answer filters: a localized document is public "through its main row
    // OR through any one of its translations", and the mutation service keeps a
    // German unpublish from taking the document down for everyone by writing
    // the companion's `_status` and leaving the main row alone. A locale member
    // applied here would contradict that write path in both directions — hiding
    // the whole document for a one-language takedown, and admitting a main row
    // whose companion filter still excludes the newly published translation.
    //
    // So this seam answers only the question the main row can answer. Per-locale
    // release visibility belongs on companion selection and is not built yet;
    // it cannot regress anything today, because releases have no write surface
    // and no locale member can exist.
    const members = await this.db.select<ReleaseMemberRow>(MEMBERS, {
      columns: [...MEMBER_COLUMNS],
      where: {
        and: [
          { column: "scopeKind", op: "=", value: input.scopeKind },
          { column: "scopeSlug", op: "=", value: input.scopeSlug },
          { column: "locale", op: "IS NULL" },
        ],
      },
    });
    if (members.length === 0) return NO_DECISIONS;

    const releases = await this.loadReleasesInStates(
      members.map(m => m.releaseId),
      // The READ path, so the narrow list: a blocked release must not decide
      // what a visitor sees.
      RELEASE_STATES_AFFECTING_CONTENT
    );
    if (releases.size === 0) return NO_DECISIONS;

    const grouped = groupMembersByDocument(members, releases);

    // The WINNER is resolved over every member, then validated. The order
    // matters and the other way round is wrong.
    //
    // Materialisation runs each action as the winning member's `createdBy`, so
    // that "schedule this" cannot become a privilege escalation with a delay on
    // it — and it chooses that winner over ALL members, judging the author
    // afterwards. Removing candidates here before the winner rule would let this
    // seam pick a DIFFERENT member: an earlier publish by an active author beats
    // a later takedown by a deactivated one, while the write path still picks
    // the takedown, fails it, and performs nothing. The release stays scheduled,
    // so reads would project that older publish indefinitely against a document
    // the write path never touches.
    //
    // Validating the winner instead makes the two seams agree by construction:
    // whatever materialisation would attempt is what this projects, and when
    // that attempt cannot be authorised, this projects nothing.
    const decisions: {
      entryId: string;
      effect: string;
      memberId: string | null;
    }[] = [];
    for (const [entryId, due] of grouped) {
      const decision = resolveReleaseEffect({ members: due, now: input.now });
      if (decision.effect === null) continue;
      decisions.push({
        entryId,
        effect: decision.effect,
        memberId: decision.memberId,
      });
    }
    if (decisions.length === 0) return NO_DECISIONS;

    const authorOf = new Map(members.map(m => [m.id, m.createdBy]));
    const live = await this.liveAuthorIds(
      decisions
        .map(d =>
          d.memberId === null ? null : (authorOf.get(d.memberId) ?? null)
        )
        .filter((id): id is string => typeof id === "string" && id !== "")
    );

    const reveal: string[] = [];
    const hide: string[] = [];
    for (const decision of decisions) {
      const author =
        decision.memberId === null
          ? null
          : (authorOf.get(decision.memberId) ?? null);
      // No recorded author, or one who can no longer act. The materialiser
      // reaches the same verdict — there is nobody to act as, and the only
      // fallback is the privileged principal it refuses — so projecting this
      // would show an effect no write could perform.
      if (!winnerAuthorCanAct(author, live)) continue;
      // BOTH directions. Reading only the publish half made a scheduled
      // takedown a no-op: the decision said `unpublish`, the id was simply left
      // out of the reveal set, and the ordinary `status = published` filter went
      // on returning the row it was supposed to withdraw.
      if (decision.effect === "publish") reveal.push(decision.entryId);
      else if (decision.effect === "unpublish") hide.push(decision.entryId);
    }

    // Disjoint, and now actually so: ONE group per document means one winning
    // member, so an id reaches exactly one of these. An earlier version claimed
    // this while grouping per document-AND-locale, which made it false — a
    // document-wide publish and a later locale takedown put the same id in
    // both. Two things now prevent that, and only one of them is load-bearing:
    // the locale filter above means every member of a document groups together
    // regardless of the key, so grouping by entry is what states the intent
    // rather than what enforces it.
    return { reveal, hide };
  }

  /**
   * The earliest instant any SCHEDULED release takes effect, past or future,
   * or `null` when no release is scheduled at all.
   *
   * Drives the cheap check that keeps the release lookup off the common read
   * path. Deliberately NOT filtered to the future: a release whose time has
   * passed but which nothing has materialised yet is affecting reads right
   * now, and its instant is in the past — so a future-only answer would report
   * "nothing pending" for precisely the case the lookup exists to catch.
   *
   * A release leaves `scheduled` when it materialises or is cancelled, so this
   * returns `null` again once nothing is outstanding.
   */
  /**
   * Every scheduled instant, ascending.
   *
   * The whole list rather than the earliest, because two callers ask different
   * questions of it and the earliest answers only one. "Is anything due?" wants
   * an instant at or before now; "how long may this page be cached?" wants the
   * next instant strictly AFTER now — and those differ precisely when an
   * overdue release is still `scheduled`, which is exactly what a release held
   * open by a failed member looks like. Answering the second from the earliest
   * would report tag-only forever while a later release went unbounded.
   *
   * One query either way: it already read every row and discarded all but the
   * first.
   */
  async findScheduledTransitions(): Promise<Date[]> {
    const rows = await this.db.select<{ scheduledAt: Date | null }>(RELEASES, {
      columns: ["scheduledAt"],
      where: {
        and: [
          { column: "state", op: "=", value: "scheduled" },
          { column: "scheduledAt", op: "IS NOT NULL" },
        ],
      },
      orderBy: [{ column: "scheduledAt", direction: "asc" }],
    });
    const instants: Date[] = [];
    for (const row of rows) {
      if (row.scheduledAt !== null) instants.push(row.scheduledAt);
    }
    return instants;
  }

  /**
   * Of the given author ids, those whose user still exists and is still active.
   *
   * A second `IN` query rather than a join, matching {@link loadReleasesInStates}
   * below: the adapter layer is dialect-agnostic and expresses no joins,
   * and two small keyed reads are the shape this repository already pays on a
   * read that reaches here at all.
   *
   * A member with NO recorded author is dropped without asking anybody. That is
   * the same verdict the materialiser reaches — there is nobody to act as, and
   * the only fallback is the privileged principal it refuses — so admitting it
   * here would project an effect no write could ever perform.
   *
   * A failure PROPAGATES rather than resolving to "everyone is live". Answering
   * that on a failed lookup would reinstate exactly the projection this exists to
   * prevent, and it would do so precisely when the database is unhealthy. The
   * caller treating a throw as "no release is due" would be wrong in the other
   * direction, which is why the transition memo above propagates too.
   */
  private async liveAuthorIds(ids: string[]): Promise<ReadonlySet<string>> {
    const authorIds = [...new Set(ids)];
    if (authorIds.length === 0) return new Set();

    const rows = await this.db.select<{ id: string; isActive: boolean }>(
      USERS,
      {
        columns: ["id", "isActive"],
        where: {
          and: [
            { column: "id", op: "IN", value: authorIds },
            // Asked of the database rather than filtered in memory, so a dialect
            // storing this as 0/1 (SQLite) and one storing a real boolean answer
            // the same question. A truthiness check here would read `0` as false
            // on one dialect and the string "0" as TRUE on another.
            { column: "isActive", op: "=", value: true },
          ],
        },
      }
    );
    return new Set(rows.map(r => r.id));
  }

  /**
   * Of these entries, the ones a release whose time has come holds, whatever
   * state it is in now: each may have been shown to visitors by it while still
   * storing `draft`. For the expiry of a write that changed no public status,
   * asked once the write is made. Wider than {@link findDueDecisions}, which
   * says what a visitor is shown at this moment: a delete, and some saves,
   * stop the release before this can be asked, and a stopped release shows
   * nothing. More entries only expire more.
   */
  async heldByDueRelease(input: {
    scopeKind: VersionScopeKind;
    scopeSlug: string;
    entryIds: readonly string[];
    now: Date;
  }): Promise<readonly string[]> {
    if (input.entryIds.length === 0) return [];
    const members = await this.db.select<
      Pick<ReleaseMemberRow, "releaseId" | "entryId">
    >(MEMBERS, {
      columns: ["releaseId", "entryId"],
      where: {
        and: [
          { column: "scopeKind", op: "=", value: input.scopeKind },
          { column: "scopeSlug", op: "=", value: input.scopeSlug },
          { column: "entryId", op: "IN", value: [...new Set(input.entryIds)] },
        ],
      },
    });
    if (members.length === 0) return [];
    const releases = await this.db.select<{
      id: string;
      scheduledAt: Date | null;
    }>(RELEASES, {
      columns: ["id", "scheduledAt"],
      where: {
        and: [
          {
            column: "id",
            op: "IN",
            value: [...new Set(members.map(member => member.releaseId))],
          },
        ],
      },
    });
    const due = new Set(
      releases
        .filter(
          release =>
            release.scheduledAt !== null &&
            new Date(release.scheduledAt).getTime() <= input.now.getTime()
        )
        .map(release => release.id)
    );
    return members
      .filter(member => due.has(member.releaseId))
      .map(member => member.entryId);
  }

  /**
   * Of the given releases, those in `states`, keyed by id.
   *
   * The states are the CALLER'S, and there is no default. Two callers reach
   * here wanting different answers — a content read must see only what may
   * change a page, a document's banner must also see what stopped — and a
   * shared constant baked in here would silently decide for both. It did once:
   * this filtered `scheduled` alone, so the banner's wider list sat one layer
   * above a query that had already dropped every row it named, and the widening
   * could not fire. Requiring the argument makes that a compile error rather
   * than a screen that quietly says nothing.
   */
  private async loadReleasesInStates(
    ids: string[],
    states: readonly ReleaseState[]
  ): Promise<Map<string, { scheduledAt: Date | null }>> {
    const rows = await this.db.select<{
      id: string;
      state: ReleaseState;
      scheduledAt: Date | null;
    }>(RELEASES, {
      columns: ["id", "state", "scheduledAt"],
      where: {
        and: [
          { column: "id", op: "IN", value: [...new Set(ids)] },
          // `IN` even for a single state, so widening the list is a change to
          // the argument and never to the shape of the query.
          { column: "state", op: "IN", value: [...states] },
        ],
      },
    });
    return new Map(rows.map(row => [row.id, { scheduledAt: row.scheduledAt }]));
  }
}

/**
 * Count one member toward its document's due holders (`dueHoldersOf`): a release once however
 * many of the document's languages it holds. A member of a release not due counts nothing; one
 * past the bound reports the document as over it instead of being kept.
 */
function takeDueHolder(
  member: ReleaseMemberRow,
  due: ReadonlyMap<string, ReleaseRow | null>,
  counted: Map<string, Set<string>>,
  limit: number,
  holding: Map<string, { release: ReleaseRow; members: ReleaseMemberRow[] }>,
  overflow: ReleaseRecheckDocument[]
): void {
  const release = due.get(member.releaseId);
  if (!release || (counted.get(member.entryId)?.size ?? 0) > limit) return;
  const releases = counted.get(member.entryId) ?? new Set<string>();
  releases.add(release.id);
  counted.set(member.entryId, releases);
  if (releases.size > limit) {
    overflow.push({
      scopeKind: member.scopeKind,
      scopeSlug: member.scopeSlug,
      entryId: member.entryId,
    });
    return;
  }
  const held = holding.get(release.id) ?? { release, members: [] };
  held.members.push(member);
  holding.set(release.id, held);
}

/**
 * Where the walk's next page of members starts and how many rows it asks for, after `last`, whose
 * document has `counted` due holders so far. A page continuing within that document reads only
 * what it may still need, the bound plus one less those counted, so no more than the bound plus
 * one of its due holders is read; past the bound, the next page starts at another document and is
 * a full one. Releases not due take a row without counting, so a document mostly held by them is
 * read in smaller pages near its bound.
 */
function nextHolderPage(
  last: ReleaseMemberRow,
  counted: number,
  limit: number
): { after: ReleasesWhere; size: number } {
  const pastBound = counted > limit;
  return {
    after: pageAfter(last, pastBound),
    size: pastBound ? limit + 1 : limit + 1 - counted,
  };
}
