/**
 * A person's own notices: writing them once per occurrence, and reading,
 * counting, marking and filing them away for the one person they are
 * addressed to.
 *
 * ## Once per occurrence, replaced when it changes
 *
 * A notice is identified by who it is for, its kind, what it is about and
 * WHICH occurrence — a release that stops twice gives two notices; one stop
 * seen by two passes, or retried, gives one. That identity is stored as a
 * digest under a unique index, and written with an insert that leaves an
 * existing row alone rather than failing: a writer runs inside the change it
 * reports, and on PostgreSQL a unique violation would abort that whole
 * transaction. A repeat whose snapshot is the same changes nothing, so a retry
 * never makes a read item unread. A repeat whose snapshot differs replaces the
 * stored one: the new text, moved to the top, unread again (and open again,
 * for an alert). The answer says whether this call created the notice, so a
 * caller that also sends an email sends it for the first only.
 *
 * ## Tabs, alerts and Done
 *
 * A notice is listed in the tab its kind's intent names, copied onto the row
 * when it is written. An alert stays open until its area resolves it
 * ({@link NoticesService.resolve}), or until its kind's `resolve` check finds
 * the problem over when the person's open alerts are read; then it is fixed
 * for everyone who received it. A person may file an item away as Done,
 * except an alert still open.
 *
 * ## Nobody is told of their own act
 *
 * A writer passes who acted; the notice is not written for that person,
 * whatever the kind.
 *
 * ## Before `nextly migrate`
 *
 * The table arrives through `nextly migrate`, so an installation can run code
 * that writes notices before it has the table. Reads then answer with nothing,
 * and a write is skipped with a warning naming the table and the command —
 * never failing the change it rides on. Presence is probed outside any
 * transaction, because a statement against a missing table would abort it.
 *
 * @module domains/notices/notices-service
 */
import { createHash } from "node:crypto";

import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";

import { runDetachedFromRequest } from "../../auth/caller-scope";
import { NextlyError } from "../../errors";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { canonicalJson } from "../../shared/lib/canonical-json";
import { uuidV7 } from "../../utils/uuid-v7";
import type { VersionsWhere, VersionsWhereCondition } from "../versions/db-api";
import { createWorkScope } from "../widgets/batch-scope";
import type { WidgetScope } from "../widgets/widget-scope";

import { holdsAudience } from "./notice-audience";
import {
  ALERT_CHECK_FRESH_MS,
  isCriticalItem,
  noticeKindSource,
  registeredNoticeKind,
  NOTICE_REFERENCE_MAX,
  registeredNoticeKinds,
  type ActivityNoticeKind,
  type NoticeAudience,
  type NoticeIntent,
  type NoticeKind,
  type NoticeSource,
  type OperationalNoticeKind,
} from "./notice-kinds";
import {
  dateOf,
  groupIdentity,
  NoticeQuery,
  tabOfIntent,
  type NoticeFilter,
  type NoticeRow,
  type NoticeTab,
} from "./notice-query";
import {
  NoticeSettings,
  siteEmailOf,
  type NoticeSetting,
  type NoticeSettingChange,
} from "./notice-settings";
import { queueNoticeSummary, summaryTiming } from "./notice-summary-queue";
import { isSystemAlertsAudience, nobodyReceivesWarning } from "./system-alerts";

export { NOTICE_TABS, type NoticeTab } from "./notice-query";

/**
 * The order a person's notices page in: the most recently written first. The
 * id is time-ordered, so it breaks ties in the order the notices were made.
 * Each tab's index ends in these columns, so a page is read in index order
 * rather than sorted.
 */
export const NOTICE_PAGE_ORDER = [
  { column: "updatedAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

/**
 * What a write needs: the adapter, or its transaction. A write reads the row
 * that stands and changes it in the same place, so a replace stands or falls
 * with the change it reports. A notice whose email is summed up queues its
 * window's summary job on it too, so the job stands or falls with the notice.
 */
export interface NoticesWriter extends Pick<TransactionContext, "insert"> {
  upsert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options: { conflictColumns: string[]; updateColumns?: string[] }
  ): Promise<T>;
  select<T = unknown>(
    table: string,
    options?: {
      where?: VersionsWhere;
      columns?: string[];
      limit?: number;
    }
  ): Promise<T[]>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: VersionsWhere
  ): Promise<number>;
}

/** The database surface the notices service reads and writes through. */
export interface NoticesDb extends NoticesWriter {
  readonly dialect: SupportedDialect;
  tableExists(table: string): Promise<boolean>;
  select<T = unknown>(
    table: string,
    options?: {
      where?: VersionsWhere;
      columns?: string[];
      orderBy?: { column: string; direction?: "asc" | "desc" }[];
      limit?: number;
      offset?: number;
    }
  ): Promise<T[]>;
  count(table: string, options?: { where?: VersionsWhere }): Promise<number>;
  delete(table: string, where: VersionsWhere): Promise<number>;
  /** The dialect's own Drizzle database, for the reads that collapse groups. */
  getDrizzle<T = unknown>(): T;
  /** Run `work` so that either all of its writes land or none do. */
  transaction<T>(work: (tx: NoticesWriter) => Promise<T>): Promise<T>;
}

/** Where warnings go. */
export interface NoticesLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

/** One notice to write. */
export interface RecordNoticeInput<TData> {
  /** The registered kind; its schema types and validates `data`. */
  kind: NoticeKind<TData>;
  /** The one person it is for. */
  userId: string;
  /** What it is about, of the kind's subject type. */
  subjectId: string;
  /**
   * Which occurrence: the same value again is the same notice. Chosen by the
   * kind's writer, such as the revision at which a release stopped.
   */
  occurrence: string;
  /** The kind's snapshot of the subject. */
  data: TData;
  /**
   * The person whose act this reports, if a person's: they are not told of
   * their own act, whatever the kind. `null` or absent for the site's own
   * work, such as a scheduled run.
   *
   * @experimental
   */
  actor?: string | null;
  /**
   * What a repeat of a notice the person already has does. `"replace"`, the
   * default, rewrites it when its content changed (new text, back on top,
   * unread again) and leaves it alone when it is the same. `"keep"` always
   * leaves the standing notice as it is: for a writer that reports the same
   * occurrence from a second path whose snapshot differs, where the first
   * report is the one the person should keep. `"reopen"` replaces as
   * `"replace"` does, and also opens again an alert already fixed when the
   * same report comes back unchanged: for an area that reports a standing
   * condition, which can be over and then back under the same occurrence.
   *
   * @experimental
   */
  onRepeat?: "replace" | "keep" | "reopen";
  /**
   * Whether a changed repeat must leave the standing notice as it is, judged
   * against that notice's snapshot: for a writer whose snapshots are read
   * from a store that only grows, where two passes can overlap and the one
   * that read it earlier can finish last. Asked inside the compare-and-swap,
   * against the row as read on each attempt, so a newer write landing
   * between the read and the update is judged in turn. A stored snapshot the
   * kind's schema no longer reads, or a predicate that throws, keeps nothing.
   * Absent: every changed repeat replaces, as `onRepeat` says.
   *
   * @experimental
   */
  keepStanding?: (standing: TData) => boolean;
}

/** One alert for everyone its kind's audience reaches. @experimental */
export type RecordForAudienceInput<TData> = Omit<
  RecordNoticeInput<TData>,
  "userId" | "kind"
> & { kind: OperationalNoticeKind<TData> };

/** One person's write of an alert recorded for an audience. @experimental */
export type AudienceRecordResult = RecordNoticeResult & { userId: string };

/**
 * What fixing an alert writes through: a read of its open items and a
 * counted update. The adapter and its transactions both have it.
 *
 * @experimental
 */
export type NoticesCloser = Pick<NoticesWriter, "select" | "updateCount">;

/**
 * An open alert as it was read, by its last write time: what a close that
 * must not outrun a newer report of the same problem asks for again.
 *
 * @experimental
 */
export interface OpenAlertAsRead {
  id: string;
  subjectId: string;
  updatedAt: Date | null;
}

/** What a write did. */
export interface RecordNoticeResult {
  /** True only for the call that created the notice. */
  created: boolean;
  /** The notice's id, or `null` when the write was skipped. */
  id: string | null;
  /**
   * True when an existing notice was replaced by a changed repeat.
   *
   * @experimental
   */
  replaced?: boolean;
}

/**
 * One notice as stored, as far as a writer's follow-up needs it: whom it is
 * for, what it is about, and its snapshot.
 */
export type StoredNotice = Pick<
  NoticeRow,
  "id" | "userId" | "kind" | "subjectId" | "data"
>;

/** One notice as its person sees it. */
export interface NoticeView {
  id: string;
  kind: string;
  title: string;
  body?: string;
  subject: {
    type: string;
    id: string;
    /** Where it is in the admin; `null` when it has none or is gone. */
    link: string | null;
    /** The subject no longer exists. */
    gone: boolean;
  };
  /** When it was first written. */
  createdAt: Date;
  /**
   * When it was last written: a changed repeat moves it here. The list is in
   * this order.
   *
   * @experimental
   */
  updatedAt: Date;
  readAt: Date | null;
  /** Its tab: `activity` is For you, `operational` Alerts. @experimental */
  intent: NoticeIntent;
  /** An alert of a critical kind. @experimental */
  critical: boolean;
  /** When an alert was fixed; `null` while open, and on activity. @experimental */
  resolvedAt: Date | null;
  /** When the person marked it Done. @experimental */
  doneAt: Date | null;
  /**
   * The group this row stands for, with how many live items it holds, or
   * `null` for an item alone.
   *
   * @experimental
   */
  group: { key: string; count: number } | null;
  /**
   * The plugin its kind comes from, as the admin names it, or `null` for one
   * of core's.
   *
   * @experimental
   */
  source: NoticeSource | null;
}

/** A page of a person's notices. */
export interface NoticePage {
  rows: NoticeView[];
  total: number;
  page: number;
  limit: number;
}

/**
 * The Inbox's counts in one answer.
 *
 * @experimental
 */
export interface InboxCounts {
  /**
   * Unread items in both tabs, each collapsed group once: For you's unread,
   * and the alerts both unread and still open.
   */
  total: number;
  /** Unread items in For you. */
  forYou: number;
  /** Open alerts, read or not, each collapsed group once. */
  alerts: number;
  /** Open alerts of a critical kind: while above 0 the Inbox button is marked. */
  critical: number;
}

/**
 * What a person's read may narrow to beyond the filter: one kind (the Inbox
 * page's kind filter). A group (the filter's `group`) is read with it.
 *
 * @experimental
 */
export interface NoticeKindScope {
  /** Only this kind's items; a kind the person may not see reads as empty. */
  kind?: string;
}

/**
 * A kind a person may receive, as the Inbox page's kind filter offers it: its
 * key, its label, and the view its items are listed in.
 *
 * @experimental
 */
export interface ReceivableNoticeKind {
  key: string;
  label: string;
  tab: NoticeTab;
}

/** Notices per page when the caller asks for none, and the most it may. */
export const DEFAULT_NOTICE_PAGE_SIZE = 20;
export const MAX_NOTICE_PAGE_SIZE = 100;

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/**
 * The identity of a notice, as one digest: who, which kind, what about, which
 * occurrence. Each part is encoded before joining, so no value can carry a
 * separator into its neighbour and collide with a different notice.
 */
export function noticeDedupeKey(input: {
  userId: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  occurrence: string;
}): string {
  const joined = [
    input.userId,
    input.kind,
    input.subjectType,
    input.subjectId,
    input.occurrence,
  ]
    .map(encodeURIComponent)
    .join(":");
  return createHash("sha256").update(joined, "utf8").digest("hex");
}

/** A notice's identity under its kind: the key its write is deduplicated on. */
function identityOf(
  kind: Pick<NoticeKind<unknown>, "key" | "subjectType">,
  notice: { userId: string; subjectId: string; occurrence: string }
): string {
  return noticeDedupeKey({
    userId: notice.userId,
    kind: kind.key,
    subjectType: kind.subjectType,
    subjectId: notice.subjectId,
    occurrence: notice.occurrence,
  });
}

/**
 * Whether this person may see a kind's items now: its audience's permission,
 * where it names one, and its own `visible`. Each narrows; neither widens. The
 * list, the counts, the marks and the email all ask this one question.
 *
 * @experimental
 */
export async function kindVisibleTo(
  kind: NoticeKind<unknown>,
  userId: string,
  // The notice being recorded, when one is: see the kind's `visible`.
  recording?: { subjectId: string; data: unknown }
): Promise<boolean> {
  if (
    kind.audience !== undefined &&
    !(await holdsAudience(userId, kind.audience))
  ) {
    return false;
  }
  if (
    kind.alsoHolding !== undefined &&
    !(await holdsAudience(userId, kind.alsoHolding))
  ) {
    return false;
  }
  // Asked of the person it is for, apart from the request that asks.
  return runDetachedFromRequest(
    () => kind.visible === undefined || kind.visible(userId, recording)
  );
}

/** How long a check answers for here: {@link ALERT_CHECK_FRESH_MS}, or 0 in a test. */
let alertCheckFreshMs = ALERT_CHECK_FRESH_MS;

/**
 * For a test that changes what a check finds and reads the Inbox again at
 * once, as the alerts' own tests do: on, every read checks, as one more than
 * {@link ALERT_CHECK_FRESH_MS} later would; off, the product's interval again.
 */
export function checkAlertsOnEveryReadForTests(on: boolean): void {
  alertCheckFreshMs = on ? 0 : ALERT_CHECK_FRESH_MS;
}

export class NoticesService {
  /** Once seen, the table stays; absence is probed again on each call. */
  private tableKnownPresent = false;
  private warnedMissing = false;

  /** Says, at most hourly per kind, that a system alert reaches nobody. */
  private readonly warnNobodyReceives: ReturnType<typeof nobodyReceivesWarning>;

  /** Each person's notification settings, read and written on the same db. */
  private readonly settings: NoticeSettings;

  /**
   * Each alert kind's check, by its key: when the last one ended well, and
   * the one under way ({@link checkWhenDue}). Kept per install, so a check
   * of one site never answers for another's.
   */
  private readonly checks = new Map<
    string,
    { endedAt?: number; running?: Promise<void> }
  >();

  constructor(
    private readonly deps: {
      db: NoticesDb;
      logger?: NoticesLogger;
      /** Everyone holding an audience's permission now (`notice-audience`). */
      audienceHolders?: (audience: NoticeAudience) => Promise<string[]>;
    }
  ) {
    this.settings = new NoticeSettings(deps.db);
    this.warnNobodyReceives = nobodyReceivesWarning(deps.logger);
  }

  /**
   * Whether the notices table exists, probed now if it has not been seen.
   *
   * Ask it before opening a transaction that will record a notice: inside
   * one, `record` never probes, because the probe goes through the pool and a
   * pool whose one connection the transaction holds would wait for it
   * forever.
   */
  async ready(): Promise<boolean> {
    return this.tablePresent();
  }

  /**
   * {@link ready}, asked through a transaction the caller holds open, for a
   * caller with nothing to ask before it opened: the probe is a statement on
   * `tx`, not on another connection. Throws when the table, or the columns
   * `nextly migrate` adds, can't be read; on PostgreSQL that fails `tx`, so
   * run it where the failure is contained (a savepoint) and read a throw as
   * "not ready".
   *
   * @experimental
   */
  async readyWithin(tx: NoticesWriter): Promise<true> {
    if (this.tableKnownPresent) return true;
    await tx.select(NOTICES_TABLE, { columns: [...INBOX_COLUMNS], limit: 1 });
    this.tableKnownPresent = true;
    return true;
  }

  /**
   * Write a notice, once per occurrence, or replace it with a changed repeat.
   *
   * Pass the caller's transaction as `tx` so the notice stands or falls with
   * the change it reports. With `tx`, the table is taken as present only if
   * {@link ready} found it before the transaction opened; otherwise nothing
   * is written. Nothing is written for the person whose act it reports
   * (`actor`).
   */
  async record<TData>(
    input: RecordNoticeInput<TData>,
    tx?: NoticesWriter
  ): Promise<RecordNoticeResult> {
    const parsed = checkedNoticeData(input);
    const data = jsonSnapshot(input.kind, parsed);
    // Nobody is told of their own act. After the checks, so a bad call is
    // refused the same whoever makes it.
    if (input.actor !== undefined && input.actor === input.userId) {
      return { created: false, id: null };
    }
    // Inside the caller's transaction the pool is never asked: see `ready`.
    const present =
      tx === undefined ? await this.tablePresent() : this.tableKnownPresent;
    if (!present) return { created: false, id: null };
    // A notice whose email is summed up queues its summary with it, so the
    // two are written in one transaction: the caller's, or one of its own.
    if (tx === undefined && summaryTiming(input.kind) !== null) {
      return this.deps.db.transaction(own => this.record(input, own));
    }

    const writer = tx ?? this.deps.db;
    const now = new Date();
    const groupKey = groupKeyOf(input.kind, parsed);
    const row = {
      id: uuidV7(),
      userId: input.userId,
      kind: input.kind.key,
      subjectType: input.kind.subjectType,
      subjectId: input.subjectId,
      occurrence: input.occurrence,
      dedupeKey: identityOf(input.kind, input),
      data,
      intent: input.kind.intent,
      critical: isCriticalItem(input.kind, parsed),
      groupKey,
      createdAt: now,
      updatedAt: now,
      readAt: null,
      resolvedAt: null,
      doneAt: null,
    };
    // Insert, or keep the row already there: an upsert that names nothing
    // to update keeps the existing row on every dialect and answers with the
    // row that stands, without raising on the repeat. Its id says whether it
    // is the one just made.
    const stored = await writer.upsert<{ id?: string } | null>(
      NOTICES_TABLE,
      row,
      { conflictColumns: ["dedupeKey"], updateColumns: [] }
    );
    // Created only when the row that stands is the one just made. No row at all
    // means a kept row vanished between the conflict and its read-back (its
    // person deleted, or retention ran): nothing was created, and answering
    // with the id generated here would claim a notice that was never stored.
    if (stored === null || stored === undefined || stored.id === undefined) {
      return { created: false, id: null };
    }
    if (stored.id === row.id) {
      await queueNoticeSummary(writer, {
        kind: input.kind,
        userId: row.userId,
        id: row.id,
        recordedAt: now,
      });
      return { created: true, id: row.id };
    }
    if (input.onRepeat === "keep") return { created: false, id: stored.id };
    const reportedAt = await this.replaceIfChanged(
      writer,
      stored.id,
      { data, groupKey, updatedAt: now, critical: row.critical },
      {
        kind: input.kind,
        reopen: input.onRepeat === "reopen",
        keepStanding: input.keepStanding,
      }
    );
    const replaced = reportedAt !== null;
    // A repeat that reported it anew, unread and open again, is new to the
    // summary of the window it now stands in, by the time written on it; a
    // quiet one is not.
    if (reportedAt !== null) {
      await queueNoticeSummary(writer, {
        kind: input.kind,
        userId: input.userId,
        id: stored.id,
        recordedAt: reportedAt,
      });
    }
    return { created: false, id: stored.id, ...(replaced ? { replaced } : {}) };
  }

  /**
   * Record an alert for everyone its kind's audience reaches now, each their
   * own item: a person who has it already is left as they are (the same
   * occurrence again), and a person given the permission since receives it.
   * Of the audience's holders, only those who also hold the kind's
   * `alsoHolding`, found the same way, are written for, so nobody holds an
   * item they could never be shown. Read and written on the pool, one person
   * at a time, never inside a transaction: the holders are read first, and
   * the writes follow.
   *
   * A system alert that reaches nobody (no one holds "Receive system alerts"
   * and can open its screen) is recorded for nobody, and the install says so
   * in its log at most once an hour for each kind; its own screen shows the
   * problem.
   *
   * @returns each person's write, with whom it was for, in no particular
   *   order
   * @experimental
   */
  // Public API for a kind that declares an audience, such as the email check's.
  async recordForAudience<TData>(
    input: RecordForAudienceInput<TData>
  ): Promise<AudienceRecordResult[]> {
    const audience = input.kind.audience;
    const holders = this.deps.audienceHolders;
    if (audience === undefined || holders === undefined) {
      throw NextlyError.internal({
        logContext: {
          detail: `Notice kind "${input.kind.key}" names no audience, or no way to find its holders is configured.`,
          reason: "notice-kind-without-audience",
          kind: input.kind.key,
        },
      });
    }
    if (!(await this.tablePresent())) return [];
    const also = input.kind.alsoHolding;
    const alsoHeld = also === undefined ? null : new Set(await holders(also));
    const held = await holders(audience);
    const recipients = held.filter(
      userId => alsoHeld === null || alsoHeld.has(userId)
    );
    if (recipients.length === 0 && isSystemAlertsAudience(audience)) {
      this.warnNobodyReceives(input.kind.key, held.length, also);
    }
    const results: AudienceRecordResult[] = [];
    for (const userId of recipients) {
      results.push({ ...(await this.record({ ...input, userId })), userId });
    }
    return results;
  }

  /**
   * Mark an alert fixed for everyone who received it: every open alert of
   * this kind about this subject, or only of one occurrence of it. Its area
   * calls this from the change that fixes the problem, with that change's
   * transaction where it has one.
   *
   * @returns how many alerts this call fixed
   * @experimental
   */
  async resolve<TData>(
    input: {
      kind: OperationalNoticeKind<TData>;
      subjectId: string;
      occurrence?: string;
      /**
       * Every occurrence but this one: for an area whose problem is one
       * standing item at a time, closing the ones a newer report replaced.
       *
       * @experimental
       */
      exceptOccurrence?: string;
    },
    tx?: NoticesCloser
  ): Promise<number> {
    // The type allows only an alert's kind; a value cast past it is refused.
    const intent: string = input.kind.intent;
    if (intent !== "operational") {
      throw NextlyError.internal({
        logContext: {
          detail: `Notice kind "${input.kind.key}" is not an alert, so nothing of it is fixed.`,
          reason: "notice-resolve-not-alert",
          kind: input.kind.key,
        },
      });
    }
    const present =
      tx === undefined ? await this.tablePresent() : this.tableKnownPresent;
    if (!present) return 0;
    return this.closeAlerts(input.kind, input, tx ?? this.deps.db);
  }

  /**
   * Take away every For-you item of `kind` about `subjectId`, read or not, for
   * an area whose item asks something of its reader that is over now (an
   * approval request decided, withdrawn or expired): a record of something
   * that happened stays, and an item that only asked for an answer goes.
   * Nothing while the table does not exist yet.
   *
   * @returns how many items this call took away
   * @experimental
   */
  // Reached through an area's own handle on the service (`domains/agent-access/approvals`).
  // fallow-ignore-next-line unused-class-member
  async remove<TData>(input: {
    kind: NoticeKind<TData>;
    subjectId: string;
  }): Promise<number> {
    // An alert is fixed, never taken away: it is a record of the problem.
    const intent: string = input.kind.intent;
    if (intent !== "activity") {
      throw NextlyError.internal({
        logContext: {
          detail: `Notice kind "${input.kind.key}" is an alert, so it is fixed rather than taken away.`,
          reason: "notice-remove-alert",
          kind: input.kind.key,
        },
      });
    }
    if (!(await this.tablePresent())) return 0;
    return this.deps.db.delete(NOTICES_TABLE, {
      and: [
        { column: "kind", op: "=", value: input.kind.key },
        { column: "subjectType", op: "=", value: input.kind.subjectType },
        { column: "subjectId", op: "=", value: input.subjectId },
      ],
    });
  }

  /**
   * Mark the items of an activity kind about these subjects read for everyone
   * who has them, of one occurrence: for an area whose item is over once its
   * subject is, such as a translation brought up to date, which nobody has to
   * open first. An alert is fixed instead ({@link resolve}): reading it would
   * leave it open.
   *
   * Takes several subjects because one change can end the items of several at
   * once (every language of a document brought up to date), read in one
   * select. `over`, when given, is asked with the subjects that have an unread
   * item, and answers those whose item is over: the area's question is asked
   * only where there is something to mark. Each item is marked only while it
   * is as it was read, its write time unchanged, as {@link resolveIfUnchanged}
   * closes alerts: one written again while `over` was asked is about a later
   * state, and is left to the settlement that wrote it. No clock is compared,
   * so a process whose clock runs ahead leaves nothing unread.
   *
   * Subjects are matched exactly, as {@link openAlerts} matches them, so two
   * that differ only in case are never taken for each other.
   *
   * @returns how many items this call marked read
   * @experimental
   */
  async markReadForSubjects<TData>(input: {
    kind: ActivityNoticeKind<TData>;
    subjectIds: readonly string[];
    occurrence: string;
    over?: (subjectIds: readonly string[]) => Promise<ReadonlySet<string>>;
  }): Promise<number> {
    // The type allows only an activity kind; a value cast past it is refused.
    const intent: string = input.kind.intent;
    if (intent !== "activity") {
      throw NextlyError.internal({
        logContext: {
          detail: `Notice kind "${input.kind.key}" is an alert, so it is fixed, not read.`,
          reason: "notice-read-for-subject-not-activity",
          kind: input.kind.key,
        },
      });
    }
    if (input.subjectIds.length === 0 || !(await this.tablePresent())) {
      return 0;
    }
    const wanted = new Set(input.subjectIds);
    const unread = (
      await this.deps.db.select<{
        id: string;
        subjectId: string;
        occurrence: string;
        updatedAt: Date | null;
      }>(NOTICES_TABLE, {
        columns: ["id", "subjectId", "occurrence", "updatedAt"],
        where: {
          and: [
            { column: "kind", op: "=", value: input.kind.key },
            { column: "subjectType", op: "=", value: input.kind.subjectType },
            { column: "subjectId", op: "IN", value: [...wanted] },
            { column: "occurrence", op: "=", value: input.occurrence },
            { column: "readAt", op: "IS NULL" },
          ],
        },
      })
    ).filter(
      row => wanted.has(row.subjectId) && row.occurrence === input.occurrence
    );
    if (unread.length === 0) return 0;
    const over =
      input.over === undefined
        ? wanted
        : await input.over([...new Set(unread.map(row => row.subjectId))]);
    return this.markReadIfUnchanged(
      unread.filter(row => over.has(row.subjectId))
    );
  }

  /**
   * Mark these unread items read where each is still as it was read, its write
   * time unchanged: two parameters a row, so each statement stays inside
   * SQLite's limit.
   */
  private async markReadIfUnchanged(
    items: ReadonlyArray<{ id: string; updatedAt: Date | null }>
  ): Promise<number> {
    let marked = 0;
    const perStatement = ID_CHUNK / 2;
    for (let at = 0; at < items.length; at += perStatement) {
      marked += await this.deps.db.updateCount(
        NOTICES_TABLE,
        { readAt: new Date() },
        {
          and: [
            { column: "readAt", op: "IS NULL" },
            {
              or: items.slice(at, at + perStatement).map(row => ({
                and: [
                  { column: "id", op: "=", value: row.id },
                  row.updatedAt === null
                    ? { column: "updatedAt", op: "IS NULL" }
                    : { column: "updatedAt", op: "=", value: row.updatedAt },
                ],
              })),
            },
          ],
        }
      );
    }
    return marked;
  }

  /**
   * Everyone's open alerts of `kind` about these subjects, with their last
   * write times: read before asking whether their problem is over, so that
   * {@link resolveIfUnchanged} closes only what the answer was about. None
   * while the table does not exist yet. Subjects are matched exactly, so two
   * that differ only in case, which MySQL's usual collation compares as
   * equal, are never taken for each other.
   *
   * @experimental
   */
  async openAlerts<TData>(
    kind: OperationalNoticeKind<TData>,
    subjectIds: readonly string[]
  ): Promise<OpenAlertAsRead[]> {
    if (subjectIds.length === 0 || !(await this.tablePresent())) return [];
    const wanted = new Set(subjectIds);
    return (
      await this.deps.db.select<OpenAlertAsRead>(NOTICES_TABLE, {
        columns: ["id", "subjectId", "updatedAt"],
        where: {
          and: [
            { column: "kind", op: "=", value: kind.key },
            { column: "subjectType", op: "=", value: kind.subjectType },
            { column: "resolvedAt", op: "IS NULL" },
            { column: "subjectId", op: "IN", value: [...wanted] },
          ],
        },
      })
    ).filter(row => wanted.has(row.subjectId));
  }

  /**
   * Fix these alerts, read by {@link openAlerts} before their problem was
   * found over, for everyone: each only while it is still the report that
   * was read, its write time unchanged. One written again since (its problem
   * reported anew, even by a write that began before the read and landed
   * after it) stays open.
   *
   * @returns how many alerts this call fixed
   * @experimental
   */
  async resolveIfUnchanged(
    alerts: readonly OpenAlertAsRead[]
  ): Promise<number> {
    let fixed = 0;
    // Two parameters a row, so each statement stays inside SQLite's limit.
    const perStatement = ID_CHUNK / 2;
    for (let at = 0; at < alerts.length; at += perStatement) {
      fixed += await this.deps.db.updateCount(
        NOTICES_TABLE,
        { resolvedAt: new Date() },
        {
          and: [
            { column: "resolvedAt", op: "IS NULL" },
            {
              or: alerts.slice(at, at + perStatement).map(row => ({
                and: [
                  { column: "id", op: "=", value: row.id },
                  row.updatedAt === null
                    ? { column: "updatedAt", op: "IS NULL" }
                    : { column: "updatedAt", op: "=", value: row.updatedAt },
                ],
              })),
            },
          ],
        }
      );
    }
    return fixed;
  }

  /**
   * Mark a subject's open alerts of one kind fixed, for everyone: those of
   * `occurrence` when given, every occurrence but `exceptOccurrence` when
   * that is, and every occurrence otherwise. The subject and the
   * occurrence are matched exactly, as a notice's identity tells them apart,
   * though MySQL's usual collation would compare two that differ in case as
   * equal.
   */
  private async closeAlerts<TData>(
    kind: OperationalNoticeKind<TData>,
    scope: {
      subjectId: string;
      occurrence?: string;
      exceptOccurrence?: string;
    },
    writer: NoticesCloser
  ): Promise<number> {
    const conditions: VersionsWhereCondition[] = [
      { column: "kind", op: "=", value: kind.key },
      { column: "subjectType", op: "=", value: kind.subjectType },
      { column: "subjectId", op: "=", value: scope.subjectId },
      { column: "resolvedAt", op: "IS NULL" },
    ];
    if (scope.occurrence !== undefined) {
      conditions.push({
        column: "occurrence",
        op: "=",
        value: scope.occurrence,
      });
    }
    const open = await writer.select<{
      id: string;
      subjectId: string;
      occurrence: string;
    }>(NOTICES_TABLE, {
      columns: ["id", "subjectId", "occurrence"],
      where: { and: conditions },
    });
    const ids = open
      .filter(
        row =>
          row.subjectId === scope.subjectId &&
          (scope.occurrence === undefined ||
            row.occurrence === scope.occurrence) &&
          row.occurrence !== scope.exceptOccurrence
      )
      .map(row => row.id);
    return this.updateByIds(
      ids,
      { resolvedAt: new Date() },
      [{ column: "resolvedAt", op: "IS NULL" }],
      writer
    );
  }

  /**
   * Which of these notices are already recorded, in the order given: for a
   * writer that would otherwise open a transaction for each one only to find
   * it standing. Asked of the identity `record` writes, so it answers as a
   * write would, in one read through that identity's unique index. None are,
   * while the table does not exist yet.
   */
  async recorded<TData>(
    kind: NoticeKind<TData>,
    notices: readonly Pick<
      RecordNoticeInput<TData>,
      "userId" | "subjectId" | "occurrence"
    >[]
  ): Promise<boolean[]> {
    if (notices.length === 0 || !(await this.tablePresent())) {
      return notices.map(() => false);
    }
    const keys = notices.map(notice => identityOf(kind, notice));
    const rows = await this.deps.db.select<{ dedupeKey: string }>(
      NOTICES_TABLE,
      {
        columns: ["dedupeKey"],
        where: {
          and: [{ column: "dedupeKey", op: "IN", value: [...new Set(keys)] }],
        },
      }
    );
    const stored = new Set(rows.map(row => row.dedupeKey));
    return keys.map(key => stored.has(key));
  }

  /**
   * What each of these notices holds as recorded, in the order given: for a
   * writer whose repeat depends on what the standing notice already told the
   * person. `null` for one not recorded; `{ data: null }` for one recorded
   * whose snapshot no longer reads as the kind's. Asked of the identity
   * `record` writes, as {@link recorded} asks it, in one read through that
   * identity's unique index. None are, while the table does not exist yet.
   *
   * @experimental
   */
  async recordedData<TData>(
    kind: NoticeKind<TData>,
    notices: readonly Pick<
      RecordNoticeInput<TData>,
      "userId" | "subjectId" | "occurrence"
    >[]
  ): Promise<Array<{ data: TData | null } | null>> {
    if (notices.length === 0 || !(await this.tablePresent())) {
      return notices.map(() => null);
    }
    const keys = notices.map(notice => identityOf(kind, notice));
    const rows = await this.deps.db.select<{
      dedupeKey: string;
      data: unknown;
    }>(NOTICES_TABLE, {
      columns: ["dedupeKey", "data"],
      where: {
        and: [{ column: "dedupeKey", op: "IN", value: [...new Set(keys)] }],
      },
    });
    const stored = new Map(rows.map(row => [row.dedupeKey, row.data]));
    return keys.map(key => {
      if (!stored.has(key)) return null;
      const raw = stored.get(key);
      const parsed = kind.data.safeParse(
        typeof raw === "string" ? storedObject(raw) : raw
      );
      return { data: parsed.success ? parsed.data : null };
    });
  }

  /**
   * One notice by its id, as stored, or `null` when there is none: for the
   * follow-up work of the feature that wrote it, such as the email that copies
   * it. Not a person's read — `find` is — so neither the person nor the kind's
   * `visible` narrows it.
   */
  async byId(id: string): Promise<StoredNotice | null> {
    if (!(await this.tablePresent())) return null;
    const [row] = await this.deps.db.select<StoredNotice>(NOTICES_TABLE, {
      columns: ["id", "userId", "kind", "subjectId", "data"],
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    });
    return row ?? null;
  }

  /**
   * A page of this person's notices, the most recently written first: both
   * tabs, or one, each live group as one row. Open alerts on it are first
   * asked of their kinds, so one fixed by a path that did not say so is shown
   * fixed.
   */
  async find(
    query: { userId: string; page?: number; limit?: number } & NoticeFilter &
      NoticeKindScope
  ): Promise<NoticePage> {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_NOTICE_PAGE_SIZE;
    assertPaging(page, limit);
    assertGroupWithKind(query, query.kind);
    // Before the answer that shows nothing, which also stands for every
    // kind turned off, so the person's read still closes fixed alerts. And
    // before the kinds are read: a check may record the person's first alert
    // of a kind, which only then counts among the kinds they hold.
    await this.settleIfAlertsShown(query);
    const reads = await this.queryFor(query.userId, query, query.kind);
    if (reads === null) return { rows: [], total: 0, page, limit };
    if (
      query.group !== undefined &&
      !(await this.groupGiven(reads.query, query.userId))
    ) {
      return { rows: [], total: 0, page, limit };
    }
    const [rows, total] = await Promise.all([
      reads.query.page((page - 1) * limit, limit),
      reads.query.count(),
    ]);
    // A group's members listed apart each stand alone, so none is drawn as
    // the group's row; otherwise each live group's size is read for its row.
    const sizes =
      query.group !== undefined
        ? null
        : await reads.query.groupSizes(
            rows.flatMap(row =>
              row.groupKey === null || !isLive(row)
                ? []
                : [{ kind: row.kind, groupKey: row.groupKey }]
            )
          );
    return {
      rows: await this.viewsOf(rows, query.userId, sizes),
      total,
      page,
      limit,
    };
  }

  /**
   * How many rows this person's filter shows, each live group once: all of
   * them, the unread ones, one tab's, or its open alerts.
   */
  async count(
    query: { userId: string } & NoticeFilter & NoticeKindScope
  ): Promise<number> {
    assertGroupWithKind(query, query.kind);
    // Settled before the kinds are read, as `find` does.
    await this.settleIfAlertsShown(query);
    const reads = await this.queryFor(query.userId, query, query.kind);
    if (reads === null) return 0;
    return reads.query.count();
  }

  /**
   * The kinds this person may receive now, in the order they were registered:
   * what the Inbox page's kind filter offers. Decided by the same rule as
   * every read and mark ({@link kindVisibleTo}), so the filter never offers a
   * kind whose items the person would not be shown.
   *
   * @experimental
   */
  async kinds(userId: string): Promise<ReceivableNoticeKind[]> {
    // Only kinds shown in their Inbox: one turned off in the app would only
    // ever list nothing.
    const shown = await this.settings.shownInApp(
      userId,
      await visibleKinds(userId)
    );
    return shown.map(kind => ({
      key: kind.key,
      label: kind.label,
      // The tab that lists its items, by the one intent-to-tab mapping.
      tab: tabOfIntent(kind.intent),
    }));
  }

  /**
   * This person's notification settings: one row per kind they may receive,
   * in the order kinds were registered, with their two switches, the kind's
   * defaults, how its email goes, what is locked, and the site's own switch.
   *
   * @experimental
   */
  async settingsOf(
    userId: string,
    /** Whether the site sends email, where the caller has asked already. */
    sendsEmail?: boolean
  ): Promise<NoticeSetting[]> {
    return this.settings.list(userId, await visibleKinds(userId), sendsEmail);
  }

  /**
   * Change one kind's switches for this person. A kind they may not receive
   * is refused as one that does not exist, and so are the changes its rules
   * forbid (Email on a kind never emailed, both off on a critical one).
   *
   * @returns the kind's row as it now stands
   * @experimental
   */
  async updateSetting(
    userId: string,
    kindKey: string,
    change: NoticeSettingChange
  ): Promise<NoticeSetting> {
    const kind = (await visibleKinds(userId)).find(
      each => each.key === kindKey
    );
    if (kind === undefined) {
      throw NextlyError.notFound({
        message: "There is no such notification setting.",
        logContext: { reason: "notice-setting-unknown-kind", kind: kindKey },
      });
    }
    return this.settings.update(userId, kind, change);
  }

  /**
   * Every one of this person's kinds back at its defaults.
   *
   * @returns how many stored choices were removed
   * @experimental
   */
  async resetSettings(userId: string): Promise<number> {
    return this.settings.reset(userId);
  }

  /**
   * Whether a kind's email goes to this person: their Email is on for it, and
   * the kind's site switch over its email, where it has one, is not off
   * (such as "Email system alerts"). What a notice's email asks as it is
   * sent, so turning either off stops one already queued.
   *
   * @experimental
   */
  async emailWanted(
    userId: string,
    kind: NoticeKind<unknown>
  ): Promise<boolean> {
    if (!(await this.settings.emailOn(userId, kind))) return false;
    return (await siteEmailOf(kind)) !== "off";
  }

  /**
   * The Inbox's counts in one answer, each live group once: unread in both
   * tabs and in For you, the open alerts, and the open critical ones.
   *
   * An alert counts as unread only while it is open: once fixed it no longer
   * asks for anyone's attention, and it has left the popover, so a number on
   * the button would point at nothing. It keeps its read state all the same.
   * `total` is For you's unread plus the unread open alerts; a group never
   * spans the two tabs, so each is counted once.
   *
   * @experimental
   */
  async counts(userId: string): Promise<InboxCounts> {
    // Settled first, so a person who turned every kind off still closes
    // their fixed alerts by reading.
    await this.settleOpenAlerts(userId);
    const kinds = await this.kindsFor(userId);
    if (kinds === null) return { total: 0, forYou: 0, alerts: 0, critical: 0 };
    const db = this.deps.db;
    const of = (filter: NoticeFilter) =>
      new NoticeQuery(db, userId, kinds, filter);
    // One statement, so every number is read from the same moment and the
    // button, the tabs and the red mark cannot disagree mid-write.
    const counted = await NoticeQuery.countsOf(db, userId, {
      forYou: of({ tab: "for-you", unread: true }),
      unreadAlerts: of({ tab: "alerts", open: true, unread: true }),
      alerts: of({ tab: "alerts", open: true }),
      critical: of({ tab: "alerts", open: true, critical: true }),
    });
    return {
      total: counted.forYou + counted.unreadAlerts,
      forYou: counted.forYou,
      alerts: counted.alerts,
      critical: counted.critical,
    };
  }

  /**
   * Mark this person's notices read: the ones named, or every unread one,
   * in both tabs or in one ("Mark all read" marks the tab shown).
   *
   * Only the person's own rows, only unread ones, and only what they may see
   * now, by the filter `find` and `count` apply: a notice keeps the time it
   * was first read, one hidden by its kind is not marked read unseen, and an
   * id that belongs to someone else changes nothing and says nothing about
   * whether it exists. A collapsed row's id marks its whole group, as one row
   * stood for it. "Every unread one" reaches the notices no page has loaded.
   *
   * @returns how many notices this call marked.
   */
  async markRead(
    input: { userId: string; open?: boolean } & (
      | { ids: string[] }
      | { all: true; tab?: NoticeTab }
    )
  ): Promise<number> {
    if ("ids" in input && input.ids.length === 0) return 0;
    // `open` is the view the person was shown, the open alerts: a row of it
    // reads only the open members it stood for, and "Mark all read" only
    // the open alerts, never fixed ones that have left that view unseen.
    const open = input.open === true ? { open: true } : {};
    if (!("ids" in input)) {
      // Every unread one of the tab: one filtered statement, since every
      // member of every group is covered anyway.
      const reads = await this.queryFor(input.userId, {
        unread: true,
        tab: input.tab,
        ...open,
      });
      return reads === null ? 0 : reads.query.update({ readAt: new Date() });
    }
    // Named rows are looked up read or not: an open alert already read still
    // heads its group in Alerts, and opening it reads the members under it.
    // The write marks only those still unread.
    const ids = await this.idsCovered(input.userId, open, input.ids);
    return this.updateByIds(ids, { readAt: new Date() }, [
      { column: "readAt", op: "IS NULL" },
      // Still in the open view as it is written: an alert fixed since it was
      // looked up keeps its read state, as fixing it leaves it.
      ...(input.open === true ? OPEN_ALERT : []),
    ]);
  }

  /**
   * Make this person's named notices unread again ("Mark as unread").
   *
   * Unread is `readAt` being empty, so this clears the time the notice was
   * read; reading it again records the new time. There is one read time, not
   * a first-read time kept beside it.
   *
   * The same reach as `markRead`: the person's own rows, of a kind they may
   * see now; an id that is someone else's, or already unread, changes nothing.
   *
   * @returns how many notices this call made unread.
   * @experimental
   */
  async markUnread(input: { userId: string; ids: string[] }): Promise<number> {
    if (input.ids.length === 0) return 0;
    const ids = await this.idsCovered(input.userId, {}, input.ids);
    return this.updateByIds(ids, { readAt: null }, [
      { column: "readAt", op: "IS NOT NULL" },
    ]);
  }

  /**
   * File this person's named notices away as Done. An alert still open
   * cannot be: it stays until it is fixed, and a request that names one is
   * refused whole, so nothing is filed away while the person is told no.
   * The same reach as `markRead` otherwise.
   *
   * @returns how many notices this call marked Done.
   * @experimental
   */
  async markDone(input: { userId: string; ids: string[] }): Promise<number> {
    if (input.ids.length === 0) return 0;
    const kinds = await this.kindsFor(input.userId);
    if (kinds === null) return 0;
    // An alert fixed by a path that did not say so is not refused for it.
    await this.settleOpenAlerts(input.userId);
    // Everything the named rows stand for, groups included, so a request
    // that would reach an open alert through its group is refused whole too.
    const ids = await this.idsCovered(input.userId, {}, input.ids);
    // Asked before the write and again after it, in one transaction: an
    // alert reopened between the two (a changed repeat) is skipped by the
    // write's own condition, and the second answer then refuses the whole
    // request, so nothing is filed away while the person is told no.
    return this.deps.db.transaction(async tx => {
      await refuseOpenAlerts(tx, ids);
      const marked = await this.updateByIds(
        ids,
        { doneAt: new Date() },
        [
          { column: "doneAt", op: "IS NULL" },
          {
            or: [
              { column: "intent", op: "=", value: "activity" },
              { column: "resolvedAt", op: "IS NOT NULL" },
            ],
          },
        ],
        tx
      );
      await refuseOpenAlerts(tx, ids);
      return marked;
    });
  }

  /**
   * Bring this person's named Done notices back to their tab.
   *
   * @returns how many notices this call brought back.
   * @experimental
   */
  async markUndone(input: { userId: string; ids: string[] }): Promise<number> {
    if (input.ids.length === 0) return 0;
    const ids = await this.idsCovered(input.userId, { done: true }, input.ids);
    // Brought back counts as recorded now: retention keeps an item 90 days
    // from its last record, and one kept only because it was Done would
    // otherwise be deleted on the next pass, just after its person restored
    // it. It also lists at the top of its tab, where they are looking.
    return this.updateByIds(ids, { doneAt: null, updatedAt: new Date() }, [
      { column: "doneAt", op: "IS NOT NULL" },
    ]);
  }

  /**
   * Delete notices past the Inbox's windows at `now`, at most `limit` of
   * them: see {@link deleteExpiredNotices}.
   *
   * Bounded so a retention pass over a large backlog takes it in turns.
   *
   * @returns how many were deleted.
   */
  async pruneExpired(now: Date, limit: number): Promise<number> {
    if (!(await this.tablePresent())) return 0;
    return deleteExpiredNotices(this.deps.db, now, limit);
  }

  /**
   * A changed repeat replaces the stored notice: its new snapshot and group,
   * its new time at the top, unread, not Done, and for an alert open again,
   * since its problem has just been reported. An identical repeat changes
   * nothing. Read and written through `writer`, the caller's transaction
   * where it gave one.
   *
   * A changed repeat of an open alert that its kind finds the same problem
   * ({@link OperationalNoticeKind.quietRepeat}) only rewrites what the item
   * says, keeping its read state, time and place. With `reopen`, an
   * identical repeat of an alert already fixed opens it again.
   *
   * @returns the time written on a notice reported anew, or `null` when the
   *   repeat changed nothing or only rewrote what it says
   *
   * The write asks that the row is still as it was read, by its last write
   * time and whether it was fixed: when another repeat replaced it in
   * between, or a close fixed it (which moves no write time), the row is
   * read again and compared with what now stands. So a repeat identical to
   * another leaves its read state alone, and one landing as its alert is
   * closed is a report anew that opens it again, never a quiet rewrite of a
   * fixed alert.
   */
  private async replaceIfChanged<TData>(
    writer: NoticesWriter,
    id: string,
    next: {
      data: unknown;
      groupKey: string | null;
      updatedAt: Date;
      critical: boolean;
    },
    repeat: {
      kind: NoticeKind<TData>;
      reopen: boolean;
      keepStanding: ((standing: TData) => boolean) | undefined;
    }
  ): Promise<Date | null> {
    for (let attempt = 0; attempt < REPLACE_ATTEMPTS; attempt += 1) {
      const [current] = await writer.select<{
        data: unknown;
        updatedAt: Date | null;
        resolvedAt: Date | null;
      }>(NOTICES_TABLE, {
        columns: ["data", "updatedAt", "resolvedAt"],
        where: { and: [{ column: "id", op: "=", value: id }] },
        limit: 1,
      });
      if (current === undefined) return null;
      // Judged on the row as read this attempt: the update below asks that
      // it is still so, and reads and judges it again when it is not.
      if (keepsStanding(repeat, current.data)) return null;
      const how = repeatOf(current, next.data, repeat);
      if (how === "unchanged") return null;
      const quiet = how === "quiet";
      // The time a report anew writes, past the one standing on the row.
      const reportedAt = writtenAfter(next.updatedAt, current.updatedAt);
      const changed = await writer.updateCount(
        NOTICES_TABLE,
        repeatWrite(next, quiet ? null : reportedAt),
        { and: [{ column: "id", op: "=", value: id }, ...stillAsRead(current)] }
      );
      // A quiet rewrite is not a replacement: nothing was reported anew.
      if (changed > 0) return quiet ? null : reportedAt;
    }
    return null;
  }

  /**
   * {@link settleOpenAlerts}, for a read that can show or count an alert: a
   * read of For you alone cannot, so it is not held up by the alert checks.
   */
  private async settleIfAlertsShown(
    query: { userId: string } & NoticeFilter
  ): Promise<void> {
    if (query.tab === "for-you") return;
    await this.settleOpenAlerts(query.userId);
  }

  /**
   * Settle this person's open alerts as a read of their Inbox does
   * ({@link settleOpenAlerts}): for an email about to tell them of an alert,
   * so it tells only of what their Inbox would still show open.
   *
   * @experimental
   */
  async settleAlertsOf(userId: string): Promise<void> {
    await this.settleOpenAlerts(userId);
  }

  /**
   * Ask each kind with a `resolve` or `link` whether this person's open
   * alerts are over, and fix those that are, for everyone who received them:
   * a subject its kind finds fixed, or one that is gone. So an alert closes
   * even when the path that fixed its problem did not say so, and the list,
   * the counts and the red mark agree as soon as anyone reads them.
   *
   * Every such kind is asked, whether or not the person may still see it: an
   * alert of a kind they have lost, or turned off in the app, stays out of
   * their view, but still closes once its problem is fixed, so retention can
   * remove it in time.
   */
  private async settleOpenAlerts(userId: string): Promise<void> {
    // Run before a read knows it has anything to show, so it waits for the
    // table itself.
    if (!(await this.tablePresent())) return;
    // This read's shared work, a view of its own for each kind, handed to
    // the kind's check and to its fixed-check below, so a kind asking its
    // store in both reads it once in this read. Never one view for all: a
    // key one kind chooses, a plugin's among them, never meets another's.
    const views = new Map<string, WidgetScope>();
    const read = (key: string): WidgetScope => {
      let view = views.get(key);
      if (view === undefined) {
        view = createWorkScope();
        views.set(key, view);
      }
      return view;
    };
    // First, the problems only a read finds: their alerts are recorded or
    // fixed now, so this read already shows them as they stand.
    await this.checkProblemsFoundByReading(read);
    const asked: OperationalNoticeKind<unknown>[] = [];
    for (const kind of registeredNoticeKinds()) {
      if (
        kind.intent === "operational" &&
        (kind.resolve !== undefined || kind.link !== undefined)
      ) {
        asked.push(kind);
      }
    }
    if (asked.length === 0) return;
    // Every open alert, so none waits behind newer ones that stay open. One
    // row per occurrence, which a person has few of.
    const mine = await this.deps.db.select<{ kind: string; subjectId: string }>(
      NOTICES_TABLE,
      {
        columns: ["kind", "subjectId"],
        where: {
          and: [
            { column: "userId", op: "=", value: userId },
            { column: "kind", op: "IN", value: asked.map(kind => kind.key) },
            { column: "intent", op: "=", value: "operational" },
            { column: "resolvedAt", op: "IS NULL" },
          ],
        },
      }
    );
    for (const kind of asked) {
      const subjects = [
        ...new Set(
          mine.filter(row => row.kind === kind.key).map(row => row.subjectId)
        ),
      ];
      for (let at = 0; at < subjects.length; at += ID_CHUNK) {
        await this.settleSubjects(
          kind,
          subjects.slice(at, at + ID_CHUNK),
          read(kind.key)
        );
      }
    }
  }

  /**
   * Ask each alert kind with a `check` to record or fix its alerts as its
   * problem stands now, once it is due ({@link checkWhenDue}). One that
   * fails is logged, and the read goes on with its alerts as they stand, so
   * one unhealthy kind never takes the Inbox down with it.
   */
  private async checkProblemsFoundByReading(
    read: (key: string) => WidgetScope
  ): Promise<void> {
    for (const kind of registeredNoticeKinds()) {
      if (kind.intent !== "operational" || kind.check === undefined) continue;
      await this.checkWhenDue(kind.key, kind.check, read(kind.key));
    }
  }

  /**
   * Run a kind's check when its last one ended at least
   * {@link ALERT_CHECK_FRESH_MS} ago, or never ended well: every screen of
   * the admin reads the Inbox's counts, and a check reads its store each
   * time it runs, while the problems it finds are minutes in the making. A
   * read arriving while the check runs waits for that one rather than
   * starting its own. A check that fails is logged, and forgotten, so the
   * next read checks again rather than trusting nothing for half a minute.
   */
  private async checkWhenDue(
    key: string,
    check: (read?: WidgetScope) => Promise<void>,
    read: WidgetScope
  ): Promise<void> {
    const last = this.checks.get(key);
    if (last?.running !== undefined) return last.running;
    if (
      last?.endedAt !== undefined &&
      Date.now() - last.endedAt < alertCheckFreshMs
    ) {
      return;
    }
    const running = (async () => {
      try {
        await check(read);
        this.checks.set(key, { endedAt: Date.now() });
      } catch (error) {
        this.checks.delete(key);
        this.deps.logger?.warn(
          `Could not check whether "${key}" alerts stand; they are shown as they were.`,
          {
            kind: key,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      }
    })();
    this.checks.set(key, { ...last, running });
    await running;
  }

  /**
   * Close everyone's open alerts of `kind` about these subjects that its
   * check finds fixed. Each is closed only while it is still the report the
   * check was asked about: its last write time is read before the check, and
   * the close asks for that time again. A report written again in between
   * (its problem back) stays open, even one whose write took its time before
   * the check and committed after it.
   */
  private async settleSubjects(
    kind: OperationalNoticeKind<unknown>,
    subjects: readonly string[],
    read: WidgetScope
  ): Promise<void> {
    const open = await this.openAlerts(kind, subjects);
    if (open.length === 0) return;
    const fixed = await this.subjectsFixedOrNone(
      kind,
      [...new Set(open.map(row => row.subjectId))],
      read
    );
    await this.resolveIfUnchanged(open.filter(row => fixed.has(row.subjectId)));
  }

  /**
   * {@link subjectsFixed}, or none when the kind cannot answer now (its store
   * unreachable, say): its alerts stay open, as an undecided check leaves
   * them, and the other kinds are still asked, so one unhealthy kind never
   * takes the Inbox down with it.
   */
  private async subjectsFixedOrNone<TData>(
    kind: OperationalNoticeKind<TData>,
    ids: readonly string[],
    read: WidgetScope
  ): Promise<ReadonlySet<string>> {
    try {
      return await subjectsFixed(kind, ids, read);
    } catch (error) {
      this.deps.logger?.warn(
        `Could not check whether "${kind.key}" alerts are fixed; they stay open.`,
        {
          kind: kind.key,
          error: error instanceof Error ? error.message : String(error),
        }
      );
      return new Set();
    }
  }

  /**
   * Whether the person was given the key of the group a group query names:
   * the group's first live item (a group query reads open first, then
   * newest, the order a group is represented by), the row the list shows
   * with that key, is one whose snapshot they may read. The key is a digest of the snapshot, so
   * answering for a key never shown to them (a guess at a withheld snapshot's
   * contents) would say whether the guess was right; it answers as an empty
   * group instead.
   */
  private async groupGiven(
    query: NoticeQuery,
    userId: string
  ): Promise<boolean> {
    const [head] = await query.page(0, 1);
    if (head === undefined) return false;
    const [shown] = await this.viewsOf([head], userId, new Map());
    return shown?.group !== null && shown?.group !== undefined;
  }

  /**
   * The kinds this person may see, narrowed to `kind` when one is asked for,
   * and the query for a filter over them. A kind they may not see, or none
   * registered, reads as nothing, the same answer as a kind with no items, so
   * the answer says nothing about it.
   */
  private async queryFor(
    userId: string,
    filter: NoticeFilter,
    kind?: string
  ): Promise<{ kinds: string[]; query: NoticeQuery } | null> {
    assertGroupWithKind(filter, kind);
    const visible = await this.kindsFor(userId);
    if (visible === null) return null;
    const kinds =
      kind === undefined ? visible : visible.filter(key => key === kind);
    if (kinds.length === 0) return null;
    return {
      kinds,
      query: new NoticeQuery(this.deps.db, userId, kinds, filter),
    };
  }

  /**
   * The registered kinds this person may see now ({@link kindVisibleTo}), or
   * `null` when there are none, or no table yet.
   */
  private async kindsFor(userId: string): Promise<string[] | null> {
    if (!(await this.tablePresent())) return null;
    // Those they receive, less those they turned off in the app: hidden from
    // their Inbox, counts and marks, though still recorded (and emailed,
    // where their Email is on). A kind they hold nothing of adds nothing
    // here, so its own check is not asked (see visibleKinds).
    const seen = await visibleKinds(userId, keys =>
      NoticeQuery.kindsHeld(this.deps.db, userId, keys)
    );
    const kinds = (await this.settings.shownInApp(userId, seen)).map(
      kind => kind.key
    );
    return kinds.length === 0 ? null : kinds;
  }

  /** The ids a mark covers: the filter's rows among those named, or all. */
  private async idsCovered(
    userId: string,
    filter: NoticeFilter,
    among: readonly string[] | undefined
  ): Promise<string[]> {
    const reads = await this.queryFor(userId, filter);
    if (reads === null) return [];
    if (among === undefined) return reads.query.ids();
    // A collapsed row stands for its group: marking it marks the group's
    // other live members the same filter covers.
    return reads.query.idsWithGroups(among);
  }

  /**
   * Set `data` on these rows, in statement-sized runs, where each still
   * meets `still`: the condition the mark changes, asked again in the write
   * so a row changed since is counted once, by whoever changed it.
   */
  private async updateByIds(
    ids: readonly string[],
    data: Record<string, unknown>,
    still: (VersionsWhereCondition | VersionsWhere)[],
    writer: NoticesCloser = this.deps.db
  ): Promise<number> {
    let changed = 0;
    for (let at = 0; at < ids.length; at += ID_CHUNK) {
      changed += await writer.updateCount(NOTICES_TABLE, data, {
        and: [idIn([...ids.slice(at, at + ID_CHUNK)]), ...still],
      });
    }
    return changed;
  }

  /**
   * Render a page for `userId`: each kind's text, and its links and readable notices resolved
   * once per kind. A notice whose subject the person may not read is shown without its text or
   * link, but still shown, so the count and the list agree.
   */
  private async viewsOf(
    rows: NoticeRow[],
    userId: string,
    // `null` for a group's members listed apart: each is drawn alone.
    groupSizes: ReadonlyMap<string, number> | null
  ): Promise<NoticeView[]> {
    const links = new Map<string, ReadonlyMap<string, string> | null>();
    const readable = new Map<string, ReadonlyMap<string, unknown>>();
    const sources = new Map<string, NoticeSource | null>();
    for (const kindKey of new Set(rows.map(row => row.kind))) {
      sources.set(kindKey, await noticeKindSource(kindKey));
      const kind = registeredNoticeKind(kindKey);
      if (kind?.readable !== undefined) {
        // A snapshot that no longer parses is shown as no longer showable whatever is decided.
        const judged = rows
          .filter(row => row.kind === kindKey)
          .flatMap(row => {
            const parsed = kind.data.safeParse(row.data);
            return parsed.success
              ? [{ id: row.id, subjectId: row.subjectId, data: parsed.data }]
              : [];
          });
        readable.set(
          kindKey,
          (await runDetachedFromRequest(() =>
            kind.readable?.(userId, judged)
          )) ?? new Map()
        );
      }
      if (kind?.link === undefined) {
        links.set(kindKey, null);
        continue;
      }
      const ids = rows
        .filter(row => row.kind === kindKey)
        .map(r => r.subjectId);
      links.set(kindKey, await kind.link([...new Set(ids)]));
    }
    // A group's members listed apart each stand alone; otherwise a live row
    // stands for its group, with the group's size.
    const groupFor = (row: NoticeRow): NoticeView["group"] =>
      groupSizes === null ? null : groupOf(row, groupSizes);
    return rows.flatMap(row => {
      const kind = registeredNoticeKind(row.kind);
      // Filtered in the query; a kind unregistered since is skipped, not shown
      // half-rendered.
      if (kind === undefined) return [];
      const known = links.get(row.kind) ?? null;
      const link = known?.get(row.subjectId) ?? null;
      const gone = known !== null && link === null;
      const group = groupFor(row);
      const state = stateOf(row, { link, gone }, group);
      const source = sources.get(row.kind) ?? null;
      // A subject the person may not read, or one that is gone, which no rule can be asked of
      // any more: nothing of what the snapshot says, failing closed whoever reads it.
      const judged = readable.get(row.kind);
      if (judged !== undefined && (gone || !judged.has(row.id))) {
        return [
          {
            id: row.id,
            kind: row.kind,
            title: UNSHOWN_NOTICE_TITLE,
            ...(gone && kind.goneText !== undefined
              ? { body: kind.goneText }
              : {}),
            ...state,
            subject: { ...state.subject, link: null },
            // Its group key is a digest of the snapshot the person may not
            // read: kept back, so denied rows cannot be matched by it.
            group: null,
            source,
          },
        ];
      }
      // The snapshot as the person may see it, where the kind decides that; as stored otherwise.
      const shown = judged?.get(row.id);
      const parsed = kind.data.safeParse(shown ?? row.data);
      const text = parsed.success
        ? kind.render(parsed.data, {
            subjectGone: gone,
            grouped: group?.count ?? 1,
          })
        : // A snapshot written before its kind's schema changed. Shown
          // plainly rather than dropped, so the count and the list agree.
          { title: UNSHOWN_NOTICE_TITLE };
      return [
        {
          id: row.id,
          kind: row.kind,
          title: text.title,
          ...(text.body === undefined ? {} : { body: text.body }),
          ...state,
          source,
        },
      ];
    });
  }

  /**
   * Whether the table exists yet with the columns this version writes,
   * warning once when it does not. A table from before `nextly migrate` added
   * the Inbox's columns counts as absent: a notice written to it inside a
   * caller's transaction would fail, and take the change it reports with it.
   */
  private async tablePresent(): Promise<boolean> {
    if (this.tableKnownPresent) return true;
    let present: boolean;
    try {
      present = await this.deps.db.tableExists(NOTICES_TABLE);
    } catch {
      // An unanswerable probe is treated as present: the statement that
      // follows then reports the real problem rather than this hiding it.
      present = true;
    }
    if (present && !(await this.inboxColumnsReadable())) {
      this.warnOnce(
        `Notices are not being recorded or shown: the "${NOTICES_TABLE}" table predates this version. Run \`nextly migrate\` to bring it up to date.`
      );
      return false;
    }
    if (present) {
      this.tableKnownPresent = true;
      return true;
    }
    this.warnOnce(
      `Notices are not being recorded or shown: the "${NOTICES_TABLE}" table does not exist yet. Run \`nextly migrate\` to create it.`
    );
    return false;
  }

  /** Whether the columns `nextly migrate` adds for the Inbox can be read. */
  private async inboxColumnsReadable(): Promise<boolean> {
    try {
      await this.deps.db.select(NOTICES_TABLE, {
        columns: [...INBOX_COLUMNS],
        limit: 1,
      });
      return true;
    } catch {
      return false;
    }
  }

  private warnOnce(message: string): void {
    if (this.warnedMissing) return;
    this.warnedMissing = true;
    this.deps.logger?.warn(message, { table: NOTICES_TABLE });
  }
}

/** The notices columns `nextly migrate` adds for the Inbox. */
const INBOX_COLUMNS = [
  "intent",
  "critical",
  "groupKey",
  "updatedAt",
  "resolvedAt",
  "doneAt",
] as const;

/**
 * An item that still asks for its person: unread, or an alert still open, and
 * not Done. The same rule `notice-query` collapses groups by.
 */
function isLive(
  row: Pick<NoticeRow, "readAt" | "intent" | "resolvedAt" | "doneAt">
): boolean {
  if (row.doneAt !== null) return false;
  return (
    row.readAt === null ||
    (row.intent === "operational" && row.resolvedAt === null)
  );
}

/** The group an item is filed under by its kind, or `null` for none. */
function groupKeyOf<TData>(
  kind: NoticeKind<TData>,
  data: TData
): string | null {
  const key = kind.group?.(data) ?? null;
  if (key === null) return null;
  // Stored as its digest: fixed in length, and compared exactly on every
  // dialect, where MySQL's usual collation would fold "Team-A" and "team-a"
  // into one group that PostgreSQL and SQLite keep apart.
  return createHash("sha256").update(key).digest("hex");
}

/**
 * A write's snapshot, once its kind and references are found sound: a kind
 * must be registered to be written, so nothing is stored that the reader
 * could not show, and its data must match the kind's schema.
 */
export function checkedNoticeData<TData>(
  input: RecordNoticeInput<TData>
): TData {
  if (registeredNoticeKind(input.kind.key) !== input.kind) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice kind "${input.kind.key}" is not registered. Register it with registerNoticeKind() from its feature's DI registration.`,
        reason: "notice-kind-unregistered",
        kind: input.kind.key,
      },
    });
  }
  const parsed = input.kind.data.safeParse(input.data);
  if (!parsed.success) {
    throw NextlyError.internal({
      logContext: {
        detail: `Notice data does not match kind "${input.kind.key}".`,
        reason: "notice-data-invalid",
        kind: input.kind.key,
        issues: parsed.error.issues.map(issue => issue.path.join(".")),
      },
    });
  }
  assertReferencesFit(input.kind.key, input.subjectId, input.occurrence);
  return parsed.data;
}

/**
 * Of these subjects with open alerts of `kind`, the ones whose problem is
 * over: its `resolve` answers, and a kind that can tell answers for a gone
 * subject too, and none when it cannot ask, so its link is not read as
 * "gone" here. A kind without one is asked only whether the subject is gone.
 */
async function subjectsFixed<TData>(
  kind: OperationalNoticeKind<TData>,
  ids: readonly string[],
  read: WidgetScope
): Promise<ReadonlySet<string>> {
  if (kind.resolve !== undefined) return kind.resolve(ids, read);
  if (kind.link === undefined) return new Set();
  const links = await kind.link(ids);
  return new Set(ids.filter(id => !links.has(id)));
}

/** The group a live row stands for, with its size, or `null` for one alone. */
function groupOf(
  row: NoticeRow,
  groupSizes: ReadonlyMap<string, number>
): NoticeView["group"] {
  if (row.groupKey === null || !isLive(row)) return null;
  return {
    key: row.groupKey,
    count: groupSizes.get(groupIdentity(row.kind, row.groupKey)) ?? 1,
  };
}

/** What a view says of a row whatever its text: its subject, times and tab. */
function stateOf(
  row: NoticeRow,
  subject: { link: string | null; gone: boolean },
  group: NoticeView["group"]
) {
  return {
    subject: { type: row.subjectType, id: row.subjectId, ...subject },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    readAt: row.readAt,
    intent: row.intent,
    critical: row.critical,
    resolvedAt: row.resolvedAt,
    doneAt: row.doneAt,
    group,
  };
}

/**
 * Whether two snapshots say the same: compared as JSON with each object's
 * keys in one order, since a database may hand a stored object back with its
 * keys reordered (MySQL and PostgreSQL's `jsonb` both do), or as text.
 */
/**
 * What a repeat does to the notice standing: nothing when it says the same
 * (unless it opens a fixed alert again, with `reopen`), a quiet rewrite when
 * its kind finds it the same problem still open, and otherwise a report
 * anew.
 */
function repeatOf<TData>(
  current: { data: unknown; resolvedAt: Date | null },
  next: unknown,
  repeat: { kind: NoticeKind<TData>; reopen: boolean }
): "unchanged" | "quiet" | "anew" {
  const fixed = current.resolvedAt !== null && current.resolvedAt !== undefined;
  if (sameSnapshot(current.data, next)) {
    return repeat.reopen && fixed ? "anew" : "unchanged";
  }
  // The same problem still open, only its words moved.
  return !fixed && repeatsQuietly(repeat.kind, current.data, next)
    ? "quiet"
    : "anew";
}

/**
 * Whether a changed repeat is the same problem by its kind's own rule
 * ({@link OperationalNoticeKind.quietRepeat}): both snapshots read through
 * the kind's schema, so one stored before the schema changed is never
 * judged quiet.
 */
function repeatsQuietly<TData>(
  kind: NoticeKind<TData>,
  stored: unknown,
  next: unknown
): boolean {
  if (kind.intent !== "operational" || kind.quietRepeat === undefined) {
    return false;
  }
  const standing = kind.data.safeParse(
    typeof stored === "string" ? storedObject(stored) : stored
  );
  const reported = kind.data.safeParse(next);
  return (
    standing.success &&
    reported.success &&
    kind.quietRepeat(standing.data, reported.data)
  );
}

/**
 * What a repeat writes on its row: what the item says, and for a report anew
 * at `reportedAt`, its place back on top; `null` for a quiet rewrite.
 */
function repeatWrite(
  next: { data: unknown; groupKey: string | null; critical: boolean },
  reportedAt: Date | null
): Record<string, unknown> {
  return {
    data: next.data,
    groupKey: next.groupKey,
    critical: next.critical,
    // Reported anew: back on top, unread, not Done, open again. A quiet
    // repeat keeps all four.
    ...(reportedAt === null
      ? {}
      : {
          updatedAt: reportedAt,
          readAt: null,
          doneAt: null,
          resolvedAt: null,
        }),
  };
}

/**
 * A notice row still as it was read: its last write time, and fixed or not,
 * so a close landing first makes the write miss. Every repeat's write moves
 * the row (its data at least), so on MySQL, which counts changed rows, 0
 * still means a miss.
 */
function stillAsRead(current: {
  updatedAt: Date | null;
  resolvedAt: Date | null | undefined;
}): VersionsWhereCondition[] {
  return [
    current.updatedAt === null
      ? { column: "updatedAt", op: "IS NULL" }
      : { column: "updatedAt", op: "=", value: current.updatedAt },
    current.resolvedAt === null || current.resolvedAt === undefined
      ? { column: "resolvedAt", op: "IS NULL" }
      : { column: "resolvedAt", op: "=", value: current.resolvedAt },
  ];
}

/**
 * The write time of a report written again: `now`, or the instant just after
 * the time it replaces when the clock has not moved past it. So the write
 * time always changes, and an alert check that read the row before it
 * ({@link NoticesService.settleSubjects}) misses it, even when the first
 * report and its repeat fall in the same millisecond.
 */
function writtenAfter(now: Date, replaced: unknown): Date {
  const before = dateOf(replaced);
  if (before === null || before.getTime() < now.getTime()) return now;
  return new Date(before.getTime() + 1);
}

/**
 * Whether the writer's `keepStanding` keeps the notice standing, read through
 * the kind's schema. A snapshot the schema no longer reads, or a predicate
 * that throws, keeps nothing: the repeat then replaces as it would without
 * one, and the record never fails over the question.
 */
function keepsStanding<TData>(
  repeat: {
    kind: NoticeKind<TData>;
    keepStanding?: ((standing: TData) => boolean) | undefined;
  },
  stored: unknown
): boolean {
  if (repeat.keepStanding === undefined) return false;
  const read = repeat.kind.data.safeParse(
    typeof stored === "string" ? storedObject(stored) : stored
  );
  if (!read.success) return false;
  try {
    return repeat.keepStanding(read.data);
  } catch {
    return false;
  }
}

function sameSnapshot(stored: unknown, next: unknown): boolean {
  const read = typeof stored === "string" ? storedObject(stored) : stored;
  return canonicalJson(read) === canonicalJson(next);
}

/**
 * A snapshot a driver handed back as JSON text, decoded, when that text is an
 * object or a list. A snapshot that is itself a string comes back decoded
 * already, and parsing it again would turn "42" into 42.
 */
function storedObject(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? parsed : text;
  } catch {
    return text;
  }
}

/**
 * Refuse, with the Done route's conflict, when any of these notices is an
 * alert still open: read through `writer`, so inside a transaction it sees
 * what that transaction is about to commit.
 */
async function refuseOpenAlerts(
  writer: NoticesWriter,
  ids: readonly string[]
): Promise<void> {
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const open = await writer.select<{ id: string }>(NOTICES_TABLE, {
      columns: ["id"],
      where: {
        and: [
          idIn([...ids.slice(at, at + ID_CHUNK)]),
          { column: "intent", op: "=", value: "operational" },
          { column: "resolvedAt", op: "IS NULL" },
          { column: "doneAt", op: "IS NULL" },
        ],
      },
      limit: 1,
    });
    if (open.length > 0) {
      throw NextlyError.conflict({
        message:
          "An alert can't be marked Done while its problem is still open.",
        logContext: { reason: "notice-done-open-alert" },
      });
    }
  }
}

/**
 * How many times a changed repeat reads and writes again when other repeats
 * keep replacing the same notice under it; past that, the latest one stands.
 */
const REPLACE_ATTEMPTS = 3;

/** An alert still open and not Done: the open view's rows. */
const OPEN_ALERT: VersionsWhereCondition[] = [
  { column: "intent", op: "=", value: "operational" },
  { column: "resolvedAt", op: "IS NULL" },
  { column: "doneAt", op: "IS NULL" },
];

/** The notices a mark names, each once. */
function idIn(ids: string[]): VersionsWhereCondition {
  return { column: "id", op: "IN", value: [...new Set(ids)] };
}

/** What a notice that cannot be shown to its person says in its place. */
const UNSHOWN_NOTICE_TITLE = "This notice can no longer be shown.";

/**
 * Refuse a group read without its kind: a group is one kind's, and its key
 * alone could name another kind's group. Asked before a read settles any
 * alert, so a request refused writes nothing.
 */
function assertGroupWithKind(filter: NoticeFilter, kind?: string): void {
  if (filter.group !== undefined && kind === undefined) {
    throw NextlyError.invalidInput({
      message: "A group is read with its kind.",
      logContext: { reason: "notice-group-without-kind" },
    });
  }
}

/**
 * The registered kinds a person may see now ({@link kindVisibleTo}), in the
 * order they were registered: what every read and mark covers, and what the
 * kind filter offers.
 *
 * `heldOf`, when given, answers which kinds the person holds a notice of, and
 * a kind with a `visible` of its own that they hold none of is left out
 * without asking it. A read, a count or a mark finds nothing of such a kind
 * whatever `visible` would say, and the kind's check can cost several reads
 * of its own (a plugin's, read as the person), on every Inbox read. The kind
 * filter and the notification settings pass none: they offer a kind before
 * any item of it exists.
 */
async function visibleKinds(
  userId: string,
  heldOf?: (kinds: string[]) => Promise<ReadonlySet<string>>
): Promise<NoticeKind<unknown>[]> {
  const registered = registeredNoticeKinds();
  const checked = registered
    .filter(kind => kind.visible !== undefined)
    .map(kind => kind.key);
  const held =
    heldOf === undefined || checked.length === 0 ? null : await heldOf(checked);
  const kinds: NoticeKind<unknown>[] = [];
  for (const kind of registered) {
    if (held !== null && kind.visible !== undefined && !held.has(kind.key)) {
      continue;
    }
    if (await kindVisibleTo(kind, userId)) kinds.push(kind);
  }
  return kinds;
}

/**
 * Refuse a subject id or occurrence longer than its column holds on MySQL,
 * on every dialect, so one cannot store what another truncates.
 */
function assertReferencesFit(
  kind: string,
  subjectId: string,
  occurrence: string
): void {
  if (
    subjectId.length <= NOTICE_REFERENCE_MAX &&
    occurrence.length <= NOTICE_REFERENCE_MAX
  ) {
    return;
  }
  throw NextlyError.internal({
    logContext: {
      detail: `A notice's subject id and occurrence must be at most ${NOTICE_REFERENCE_MAX} characters.`,
      reason: "notice-reference-too-long",
      kind,
    },
  });
}

/** What a stored snapshot must survive: JSON, exactly as written. */
const UNSTORABLE = Symbol("unstorable");

/**
 * The kind's data as it will be stored and read back. It must survive JSON
 * storage and still satisfy the kind's schema, or a snapshot that passes now —
 * a `bigint`, a `Date` — would fail the insert, or fail the same schema when
 * the notice is read.
 */
function jsonSnapshot(
  kind: {
    key: string;
    data: { safeParse(value: unknown): { success: boolean } };
  },
  data: unknown
): unknown {
  let stored: unknown;
  try {
    // `undefined` (and a function) has no JSON form at all: stringify
    // answers undefined, which is as unstorable as a bigint.
    const text: string | undefined = JSON.stringify(data);
    stored = text === undefined ? UNSTORABLE : JSON.parse(text);
  } catch {
    stored = UNSTORABLE;
  }
  if (stored !== UNSTORABLE && kind.data.safeParse(stored).success) {
    return stored;
  }
  throw NextlyError.internal({
    logContext: {
      detail: `Notice data for kind "${kind.key}" does not survive JSON storage: use only JSON values (no bigint or Date).`,
      reason: "notice-data-not-json",
      kind: kind.key,
    },
  });
}

/**
 * The part of the database pruning needs: reading the oldest ids and deleting
 * them. Narrower than {@link NoticesDb} so the retention pass, which prunes
 * several areas through one adapter, does not have to offer the notices
 * service's whole surface. `tableExists`, when offered, lets a database from
 * before notices be passed over quietly.
 */
export interface NoticesPruneDb {
  select<T = unknown>(
    table: string,
    options: {
      columns: string[];
      // Nested: retention asks "past its window, and not an open alert".
      where: VersionsWhere;
      orderBy: { column: string; direction: "asc" | "desc" }[];
      limit: number;
    }
  ): Promise<T[]>;
  // Nested too: the delete asks the read's conditions again.
  delete(table: string, where: VersionsWhere): Promise<number>;
  tableExists?(table: string): Promise<boolean>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long the Inbox keeps an item after it was last recorded: its first
 * record, its latest replacement, or, for an alert, its fix, whichever is
 * latest. Fixed rather than configured, so no other setting moves it.
 */
export const NOTICE_KEPT_MS = 90 * DAY_MS;

/** How long the Inbox keeps a Done item, counted from when it was marked Done. */
export const DONE_NOTICE_KEPT_MS = 365 * DAY_MS;

/**
 * Remove up to `limit` notices past the Inbox's windows at `now`, oldest
 * first: an item {@link NOTICE_KEPT_MS} after it was last recorded, a Done item
 * {@link DONE_NOTICE_KEPT_MS} after it was marked Done, and never an alert
 * that is still open.
 */
export async function deleteExpiredNotices(
  db: NoticesPruneDb,
  now: Date,
  limit: number
): Promise<number> {
  const prunable = expiredAt(now);
  const old = await db.select<{ id: string }>(NOTICES_TABLE, {
    // The ids alone: every row also carries its snapshot, which a delete
    // by id never needs to read.
    columns: ["id"],
    where: { and: prunable },
    orderBy: [{ column: "createdAt", direction: "asc" }],
    limit,
  });
  if (old.length === 0) return 0;
  // Asked again as the rows are deleted: an alert reopened, or an item
  // reported again, between the read and the delete is no longer prunable.
  return db.delete(NOTICES_TABLE, {
    and: [
      { column: "id", op: "IN", value: old.map(row => row.id) },
      ...prunable,
    ],
  });
}

/**
 * What makes a notice expired at `now`. Both cutoffs are instants computed
 * here and passed as values, never date arithmetic in SQL, so every dialect
 * compares the same instants.
 */
function expiredAt(now: Date): (VersionsWhereCondition | VersionsWhere)[] {
  const recordedBefore = new Date(now.getTime() - NOTICE_KEPT_MS);
  const doneBefore = new Date(now.getTime() - DONE_NOTICE_KEPT_MS);
  return [
    // Every expired notice was first recorded before the shorter cutoff (a
    // Done one is marked Done after it is recorded), so this holds for both
    // windows and lets the `createdAt` index find them, oldest first.
    { column: "createdAt", op: "<", value: recordedBefore },
    // An alert still open stays until it is fixed, however old.
    {
      or: [
        { column: "intent", op: "=", value: "activity" },
        { column: "resolvedAt", op: "IS NOT NULL" },
      ],
    },
    {
      or: [
        // Not Done: kept from when it was last recorded. A changed repeat
        // keeps its first `createdAt` but is as new as its `updatedAt`, and an
        // alert fixed today is as new as its fix, so a long-open alert is
        // still shown fixed rather than gone at once.
        {
          and: [
            { column: "doneAt", op: "IS NULL" },
            {
              or: [
                { column: "updatedAt", op: "IS NULL" },
                { column: "updatedAt", op: "<", value: recordedBefore },
              ],
            },
            {
              or: [
                { column: "resolvedAt", op: "IS NULL" },
                { column: "resolvedAt", op: "<", value: recordedBefore },
              ],
            },
          ],
        },
        // Done: kept from when it was marked Done, however old the item.
        { column: "doneAt", op: "<", value: doneBefore },
      ],
    },
  ];
}

/** Refuse a page or size that is not a safe whole number in range. */
function assertPaging(page: number, limit: number): void {
  const offset = (page - 1) * limit;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_NOTICE_PAGE_SIZE ||
    !Number.isSafeInteger(offset)
  ) {
    throw NextlyError.invalidInput({
      message: `\`page\` must be a whole number from 1, and \`limit\` from 1 to ${MAX_NOTICE_PAGE_SIZE}.`,
      logContext: { reason: "invalid-notice-paging", page, limit },
    });
  }
}
