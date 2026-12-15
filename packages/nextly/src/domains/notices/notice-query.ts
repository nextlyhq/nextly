/**
 * Which of a person's notices a read, a count or a mark covers, as ONE filter
 * for all of them, so a page, its total, the Inbox's counts and "Mark all
 * read" can never disagree about what is in a tab.
 *
 * ## Grouping
 *
 * A kind may say how its items group (`group`, stored as `group_key`). A
 * person's LIVE items of one group — unread, or for an alert still open —
 * show as one row: the newest of them, standing for the rest. "Newest" is
 * judged among the items the same filter selects, so a group never hides
 * behind a member the reader cannot see in that view (an unread but fixed
 * alert, say, in a list of open ones). That is decided in the query, with a
 * `NOT EXISTS` over a newer live member of the same group, so the page, its
 * total and every count collapse the same rows, and a group counts once. An
 * item read, Done or fixed is no longer live and stands alone again.
 *
 * Read with the dialect's own Drizzle builders rather than the adapter's
 * generic `select`, whose `where` cannot say "no newer member exists".
 *
 * @module domains/notices/notice-query
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import {
  aliasedTable,
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { NextlyError } from "../../errors";
import { noticesTables } from "../../schemas/notices";
import { affectedRowCount } from "../../shared/lib/affected-row-count";

import type { NoticeIntent } from "./notice-kinds";

/**
 * The Inbox's tabs: "For you", what people did that involves the person, and
 * "Alerts", what on the site needs fixing.
 *
 * @experimental
 */
export const NOTICE_TABS = ["for-you", "alerts"] as const;

/** @experimental */
export type NoticeTab = (typeof NOTICE_TABS)[number];

/** The intent each tab lists. */
const INTENT_OF = {
  "for-you": "activity",
  alerts: "operational",
} as const satisfies Record<NoticeTab, NoticeIntent>;

/**
 * Every intent is listed in some tab: this stops compiling if an intent is
 * added without one, so {@link tabOfIntent} cannot leave a kind with no tab.
 */
const EVERY_INTENT_HAS_A_TAB: [
  Exclude<NoticeIntent, (typeof INTENT_OF)[NoticeTab]>,
] extends [never]
  ? true
  : never = true;

/**
 * The tab an intent's notices are listed in: {@link INTENT_OF} read the
 * other way, so the tab a kind is offered under and the tab that lists its
 * notices are one mapping.
 *
 * @experimental
 */
export function tabOfIntent(intent: NoticeIntent): NoticeTab {
  const tab = NOTICE_TABS.find(each => INTENT_OF[each] === intent);
  if (tab === undefined || !EVERY_INTENT_HAS_A_TAB) {
    throw NextlyError.internal({
      logContext: { reason: "notice-intent-without-tab", intent },
    });
  }
  return tab;
}

/** Which of a person's notices a read, a count or a mark covers. */
export interface NoticeFilter {
  /** Only unread ones; absent or false means read and unread alike. */
  unread?: boolean;
  /** Only one tab's; absent means both. Either way, not the Done ones. */
  tab?: NoticeTab;
  /**
   * Only alerts still open (experimental): what the Inbox's popover lists
   * under Alerts, where a fixed alert no longer belongs.
   */
  open?: boolean;
  /** Only critical ones; with `open`, what marks the Inbox button. */
  critical?: boolean;
  /** Only Done ones, in place of the two tabs. */
  done?: boolean;
  /**
   * Only the live members of one group, by its stored key, listed apart
   * rather than as the one row they collapse into (experimental): what the
   * Inbox page shows under a collapsed row it opens. Read beside a filter narrowed to the
   * group's one kind, since a group never spans two.
   */
  group?: string;
}

/** One notice as the reads take it from the table. */
export interface NoticeRow {
  id: string;
  userId: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  occurrence: string;
  data: unknown;
  createdAt: Date;
  updatedAt: Date;
  readAt: Date | null;
  intent: NoticeIntent;
  groupKey: string | null;
  resolvedAt: Date | null;
  doneAt: Date | null;
  critical: boolean;
}

/** The notices table, as each dialect declares it. */
type NoticesTable = ReturnType<typeof noticesTables>["nextlyNotices"];

/**
 * The select chain these reads make, in the form all three dialects share:
 * each dialect's builder differs in type, not in these calls.
 */
interface QueryChain extends PromiseLike<Record<string, unknown>[]> {
  where(condition: SQL | undefined): QueryChain;
  orderBy(...columns: unknown[]): QueryChain;
  limit(n: number): QueryChain;
  offset(n: number): QueryChain;
  groupBy(...columns: unknown[]): QueryChain;
}

/** The dialect's Drizzle database, as far as these reads use it. */
export interface NoticeQueryDb {
  readonly dialect: SupportedDialect;
  getDrizzle<T = unknown>(): T;
}

interface DrizzleSelect {
  select(fields: Record<string, unknown>): { from(table: unknown): QueryChain };
  update(table: unknown): {
    set(values: Record<string, unknown>): {
      where(condition: SQL | undefined): Promise<unknown>;
    };
  };
}

/** Each row's group key with its kind: a group never spans two kinds. */
export function groupIdentity(kind: string, groupKey: string): string {
  return JSON.stringify([kind, groupKey]);
}

/**
 * A person's notices, for one filter: the reads the notices service makes,
 * each through the same conditions.
 */
export class NoticeQuery {
  private readonly table: NoticesTable;
  private readonly newer: NoticesTable;

  constructor(
    private readonly db: NoticeQueryDb,
    /** The person whose notices these are. */
    private readonly userId: string,
    /** The kinds the person may see now; none means nothing is read. */
    private readonly kinds: readonly string[],
    private readonly filter: NoticeFilter
  ) {
    this.table = noticesTables(db.dialect).nextlyNotices;
    // The same table again, under another name, for the newer member a
    // collapsed group's other rows are hidden behind.
    this.newer = aliasedTable(this.table, "nextly_notices_newer");
  }

  /** A page of rows, newest written first, each group as its newest member. */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async page(offset: number, limit: number): Promise<NoticeRow[]> {
    const t = this.table;
    const rows = await this.drizzle()
      .select({
        id: t.id,
        userId: t.userId,
        kind: t.kind,
        subjectType: t.subjectType,
        subjectId: t.subjectId,
        occurrence: t.occurrence,
        data: t.data,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        readAt: t.readAt,
        intent: t.intent,
        groupKey: t.groupKey,
        resolvedAt: t.resolvedAt,
        doneAt: t.doneAt,
        critical: t.critical,
      })
      .from(t)
      .where(this.shown())
      .orderBy(...this.order())
      .limit(limit)
      .offset(offset);
    return rows.map(rowOf);
  }

  /** How many rows the filter shows: a collapsed group counts once. */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async count(): Promise<number> {
    const [row] = await this.countStatement();
    // A driver may answer an aggregate as a string; the number is the same.
    return Number(row?.n ?? 0);
  }

  /**
   * Several of one person's counts in one statement, each a filter's
   * {@link count}: one read of the database, so they agree with each other
   * however the person's notices change while it runs. Each is a scalar
   * subquery, selected once beside one of the person's rows; a person with
   * no rows at all has every count 0.
   */
  static async countsOf<K extends string>(
    db: NoticeQueryDb,
    userId: string,
    queries: Record<K, NoticeQuery>
  ): Promise<Record<K, number>> {
    const keys = Object.keys(queries) as K[];
    const table = noticesTables(db.dialect).nextlyNotices;
    const fields = Object.fromEntries(
      keys.map(key => [key, sql`(${queries[key].countStatement()})`])
    );
    const [row] = await db
      .getDrizzle<DrizzleSelect>()
      .select(fields)
      .from(table)
      .where(eq(table.userId, userId))
      .limit(1);
    return Object.fromEntries(
      keys.map(key => [key, Number(row?.[key] ?? 0)])
    ) as Record<K, number>;
  }

  /**
   * Which of `kinds` this person holds at least one notice of, in any state:
   * unread, read, an alert fixed or open, or filed away as Done. One
   * statement, grouped by kind, so a person with many items of a kind still
   * answers one row for it.
   */
  static async kindsHeld(
    db: NoticeQueryDb,
    userId: string,
    kinds: readonly string[]
  ): Promise<Set<string>> {
    if (kinds.length === 0) return new Set();
    const table = noticesTables(db.dialect).nextlyNotices;
    const rows = await db
      .getDrizzle<DrizzleSelect>()
      .select({ kind: table.kind })
      .from(table)
      .where(and(eq(table.userId, userId), inArray(table.kind, [...kinds])))
      .groupBy(table.kind);
    const held = new Set<string>();
    for (const row of rows) {
      if (typeof row.kind === "string") held.add(row.kind);
    }
    return held;
  }

  /** The statement {@link count} runs, for one to embed it. */
  private countStatement(): QueryChain {
    return this.drizzle()
      .select({ n: count() })
      .from(this.table)
      .where(this.shown());
  }

  /**
   * Set `values` on every row the filter matches, in one statement: for a
   * write that covers whole groups anyway, such as "Mark all read".
   *
   * @returns how many rows changed
   */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async update(values: Record<string, unknown>): Promise<number> {
    const result = await this.drizzle()
      .update(this.table)
      .set(values)
      .where(this.matches(this.table));
    return affectedRowCount(result, this.db.dialect);
  }

  /**
   * How many live items each of these groups holds under the filter, by
   * {@link groupIdentity}: the count a collapsed row shows. One statement for
   * a page's groups.
   */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async groupSizes(
    groups: ReadonlyArray<{ kind: string; groupKey: string }>
  ): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    if (groups.length === 0) return sizes;
    const t = this.table;
    const rows = await this.drizzle()
      .select({ kind: t.kind, groupKey: t.groupKey, n: count() })
      .from(t)
      .where(
        and(
          this.matches(t),
          live(t),
          inArray(t.kind, [...new Set(groups.map(g => g.kind))]),
          inArray(t.groupKey, [...new Set(groups.map(g => g.groupKey))])
        )
      )
      .groupBy(t.kind, t.groupKey);
    for (const row of rows) {
      if (typeof row.kind !== "string" || typeof row.groupKey !== "string") {
        continue;
      }
      sizes.set(groupIdentity(row.kind, row.groupKey), Number(row.n));
    }
    return sizes;
  }

  /**
   * The ids of every row the filter covers, collapsed or not, among `ids`
   * when given: what a mark changes. A collapsed row stands for its whole
   * group, so marking reaches every member, not only the one shown.
   */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async ids(among?: readonly string[]): Promise<string[]> {
    const t = this.table;
    const rows = await this.drizzle()
      .select({ id: t.id })
      .from(t)
      .where(
        and(
          this.matches(t),
          among === undefined ? undefined : inArray(t.id, [...new Set(among)])
        )
      );
    return rows.flatMap(row => (typeof row.id === "string" ? [row.id] : []));
  }

  /**
   * The rows among `ids` the filter covers, and every other live member of
   * the groups the live ones among them head: what the rows named stood for,
   * as a mark changes them.
   */
  // Called through the service's `queryFor`, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async idsWithGroups(among: readonly string[]): Promise<string[]> {
    if (among.length === 0) return [];
    const t = this.table;
    const named = await this.drizzle()
      .select({ id: t.id, kind: t.kind, groupKey: t.groupKey })
      .from(t)
      .where(and(this.matches(t), inArray(t.id, [...new Set(among)])));
    const ids = new Set(named.map(row => String(row.id)));
    // Only the row a list shows for its group, its newest live member,
    // stands for the group: one read, Done or fixed stands alone, and so
    // does another member named on its own (opened from the group's items),
    // and marking either marks it alone.
    const heads = await this.drizzle()
      .select({ kind: t.kind, groupKey: t.groupKey })
      .from(t)
      .where(
        and(
          this.shown(),
          live(t),
          isNotNull(t.groupKey),
          inArray(t.id, [...ids])
        )
      );
    const groups = new Set(
      heads.flatMap(row =>
        typeof row.groupKey === "string"
          ? [groupIdentity(String(row.kind), row.groupKey)]
          : []
      )
    );
    if (groups.size === 0) return [...ids];
    const members = await this.drizzle()
      .select({ id: t.id, kind: t.kind, groupKey: t.groupKey })
      .from(t)
      .where(
        and(
          this.matches(t),
          live(t),
          inArray(t.kind, [...new Set(heads.map(row => String(row.kind)))]),
          inArray(t.groupKey, [
            ...new Set(
              heads.flatMap(row =>
                typeof row.groupKey === "string" ? [row.groupKey] : []
              )
            ),
          ])
        )
      );
    for (const member of members) {
      if (
        typeof member.groupKey === "string" &&
        groups.has(groupIdentity(String(member.kind), member.groupKey))
      ) {
        ids.add(String(member.id));
      }
    }
    return [...ids];
  }

  /**
   * The order a page reads in: newest written first, the time-ordered id
   * breaking ties. The Alerts view puts its open alerts ahead of fixed ones,
   * each part newest first, so what still needs fixing never sinks below
   * what is already over; the sort is within one person's alerts.
   */
  private order(): SQL[] {
    const t = this.table;
    const newest = [desc(t.updatedAt), desc(t.id)];
    // A group's members read open first, then newest, the order a group of
    // alerts is represented by (`shown()`), so its first is the row the list
    // shows for it; a group of For-you items has no fixed members.
    if (
      this.filter.done === true ||
      (this.filter.tab !== "alerts" && this.filter.group === undefined)
    ) {
      return newest;
    }
    // False before true on every dialect: an open alert has no fix time.
    return [asc(isNotNull(t.resolvedAt)), ...newest];
  }

  /** The rows shown: those the filter covers, each live group once. */
  private shown(): SQL | undefined {
    const t = this.table;
    // A group's members listed apart: the live ones a collapsed row stands
    // for, none standing for the others.
    if (this.filter.group !== undefined) return and(this.matches(t), live(t));
    const n = this.newer;
    // A live member the group is represented by in place of `t`: an open
    // one over a fixed one, so a group holding a problem still open is never
    // shown as fixed; otherwise the newer. For-you items are never fixed, so
    // theirs is simply the newest.
    const sameState = or(
      and(isNull(n.resolvedAt), isNull(t.resolvedAt)),
      and(isNotNull(n.resolvedAt), isNotNull(t.resolvedAt))
    );
    const newerMember = this.drizzle()
      .select({ id: n.id })
      .from(n)
      .where(
        and(
          this.matches(n),
          live(n),
          eq(n.kind, t.kind),
          eq(n.groupKey, t.groupKey),
          or(
            and(isNull(n.resolvedAt), isNotNull(t.resolvedAt)),
            and(
              sameState,
              or(
                gt(n.updatedAt, t.updatedAt),
                and(eq(n.updatedAt, t.updatedAt), gt(n.id, t.id))
              )
            )
          )
        )
      );
    return and(
      this.matches(t),
      or(isNull(t.groupKey), notLive(t), notExists(asSql(newerMember)))
    );
  }

  /**
   * The filter's conditions on `t`, the table or its alias: the person's own
   * rows, of a kind they may see, in the tab and state asked for.
   */
  private matches(t: NoticesTable): SQL | undefined {
    if (this.kinds.length === 0) {
      // A filter that matches nothing must say so: an empty IN list is not
      // portable, and leaving the condition out would match every kind.
      throw NextlyError.internal({
        logContext: { reason: "notice-query-without-kinds" },
      });
    }
    const conditions: (SQL | undefined)[] = [
      eq(t.userId, this.userId),
      inArray(t.kind, [...this.kinds]),
      this.filter.done === true ? isNotNull(t.doneAt) : isNull(t.doneAt),
    ];
    if (this.filter.tab !== undefined) {
      conditions.push(eq(t.intent, INTENT_OF[this.filter.tab]));
    }
    if (this.filter.unread === true) conditions.push(isNull(t.readAt));
    if (this.filter.open === true) conditions.push(openAlert(t));
    if (this.filter.critical === true) conditions.push(eq(t.critical, true));
    if (this.filter.group !== undefined) {
      conditions.push(eq(t.groupKey, this.filter.group));
    }
    return and(...conditions);
  }

  private drizzle(): DrizzleSelect {
    return this.db.getDrizzle<DrizzleSelect>();
  }
}

/** An alert not yet fixed. */
function openAlert(t: NoticesTable): SQL | undefined {
  return and(eq(t.intent, "operational"), isNull(t.resolvedAt));
}

/**
 * An item that still asks for the person: unread, or an alert still open,
 * and not Done. Only live items collapse into their group.
 */
function live(t: NoticesTable): SQL | undefined {
  return and(isNull(t.doneAt), or(isNull(t.readAt), openAlert(t)));
}

/** {@link live}'s complement, written out so a NULL never reads as neither. */
function notLive(t: NoticesTable): SQL | undefined {
  return or(
    isNotNull(t.doneAt),
    and(
      isNotNull(t.readAt),
      or(eq(t.intent, "activity"), isNotNull(t.resolvedAt))
    )
  );
}

/** A built subquery, as the `NOT EXISTS` it goes in takes it. */
function asSql(query: QueryChain): SQL {
  return query as unknown as SQL;
}

/** A row as each driver answers it, in one shape. */
function rowOf(row: Record<string, unknown>): NoticeRow {
  return {
    id: String(row.id),
    userId: String(row.userId),
    kind: String(row.kind),
    subjectType: String(row.subjectType),
    subjectId: String(row.subjectId),
    occurrence: String(row.occurrence),
    data: row.data,
    createdAt: dateOf(row.createdAt) ?? new Date(0),
    updatedAt: dateOf(row.updatedAt) ?? new Date(0),
    readAt: dateOf(row.readAt),
    intent: row.intent === "operational" ? "operational" : "activity",
    groupKey: typeof row.groupKey === "string" ? row.groupKey : null,
    resolvedAt: dateOf(row.resolvedAt),
    doneAt: dateOf(row.doneAt),
    // SQLite and MySQL may answer a boolean as 0 or 1.
    critical: Boolean(row.critical),
  };
}

/** A timestamp as a Date, whichever form the driver answered it in. */
export function dateOf(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    return new Date(value);
  }
  return null;
}
