import {
  defineNoticeKind,
  pluginAdminSlug,
  type NoticeKind,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { monthName, monthOf, MONTH, startsAgainOn } from "../ledger/month";
import { personIdsOf, scopeKey } from "../ledger/spend";
import { ledgerOf, type LedgerSite } from "../ledger/started";
import { spendTable } from "../ledger/tables";
import { allOf, wholeNumber, type SpendScope } from "../ledger/totals";
import { AI_PLUGIN_NAME } from "../name";
import { AI_PERMISSION_REFS } from "../permissions";
import type { AIRuntime } from "../runtime";

import { formatUsd } from "./money";
import {
  BUDGET_MARKS,
  budgetsFor,
  marksReached,
  type AppliedBudget,
  type BudgetMark,
  type Budgets,
  type BudgetSubject,
} from "./rules";
import { budgetsInMonth, budgetStatuses } from "./status";
import { readBudgets } from "./store";

/** The budget alerts' kind key, in the package's own namespace. */
export const BUDGET_NOTICE_KEY: string = `${pluginAdminSlug(AI_PLUGIN_NAME)}.budget`;

/**
 * What a budget alert records: which budget (the site's, one person's, one
 * task's), the month, the mark it reached, the limit then, and when that
 * budget's limit was set. Never what was run or sent. The time the limit was
 * set is what reopens an alert fixed by a raise once a later save lowers the
 * budget to the same limit again: core reopens an alert whose snapshot
 * changed, and only that. A save that leaves a budget's limit alone leaves
 * its time alone too, so that budget's standing alerts are recorded again
 * unchanged, and core leaves them as they are, read or not.
 */
interface BudgetNoticeData {
  scope: "site" | "person" | "task";
  personId: string | null;
  taskOwner: string | null;
  taskName: string | null;
  month: string;
  mark: BudgetMark;
  limitMicroUsd: number;
  limitSetAt: string | null;
}

// Typed by the interface above, so the declaration names the data without
// reading the schema, and the two can't drift apart.
const BUDGET_NOTICE_DATA: z.ZodType<BudgetNoticeData> = z.object({
  scope: z.enum(["site", "person", "task"]),
  personId: z.string().nullable(),
  taskOwner: z.string().nullable(),
  taskName: z.string().nullable(),
  month: z.string().regex(MONTH),
  mark: z.union([z.literal(80), z.literal(100)]),
  limitMicroUsd: z.number().int().nonnegative(),
  limitSetAt: z.string().nullable(),
});

/** The budget alerts' kind, as the plugin declares it. */
export type BudgetNoticeKind = Extract<
  NoticeKind<BudgetNoticeData>,
  { intent: "operational" }
>;

/**
 * The subject of one budget's alert for one mark in one month: one alert per
 * budget, per mark, per month, so a run recorded again, or two runs reaching
 * a mark at once, never make a second. The budget is named as its spend
 * counter is.
 */
function subjectOf(month: string, mark: BudgetMark, scope: SpendScope): string {
  return `${month}|${mark}|${scopeKey(scope)}`;
}

/** What one alert says. */
function wordsOf(data: BudgetNoticeData): { title: string; body: string } {
  const whose =
    data.scope === "site"
      ? "The site's monthly AI budget"
      : data.scope === "person"
        ? `The monthly AI budget of the person ${data.personId ?? ""}`
        : `The monthly AI budget of the task ${data.taskOwner ?? ""}/${data.taskName ?? ""}`;
  const after =
    data.mark === 100
      ? "The runs it covers are refused until"
      : "It starts again on";
  return {
    title: `${whose} is ${data.mark}% used`,
    body: `${monthName(data.month)}: at least ${data.mark}% of its ${formatUsd(data.limitMicroUsd)} limit is used (estimated). ${after} ${startsAgainOn(data.month)} (UTC)${data.mark === 100 ? ", unless the budget is raised" : ""}.`,
  };
}

/**
 * Of `subjectIds`, the alerts whose budget is no longer at their mark: of a
 * month that has ended, of a budget since removed, or of one raised above
 * what is used. Asked by the Inbox when it reads open alerts, so an alert
 * closes once the month changes without anyone saving anything. Answers none
 * before the plugin has started, and the alerts stay open.
 */
async function fixedOf(
  runtime: AIRuntime,
  subjectIds: readonly string[]
): Promise<ReadonlySet<string>> {
  const ledger = ledgerOf(runtime);
  if (ledger === undefined) return new Set();
  const month = monthOf(new Date());
  const budgets = await readBudgets(ledger.db);
  const fixed = new Set<string>();
  const standing: {
    subjectId: string;
    mark: BudgetMark;
    budget: AppliedBudget;
  }[] = [];
  for (const subjectId of subjectIds) {
    const [subjectMonth, mark, ...key] = subjectId.split("|");
    const budget = budgetsInMonth(budgets, personOf(key.join("|"))).find(
      each => scopeKey(each.scope) === key.join("|")
    );
    const reached = BUDGET_MARKS.find(each => String(each) === mark);
    if (
      subjectMonth !== month ||
      budget === undefined ||
      reached === undefined
    ) {
      fixed.add(subjectId);
    } else {
      standing.push({ subjectId, mark: reached, budget });
    }
  }
  const statuses = await budgetStatuses(
    ledger.db,
    month,
    standing.map(each => each.budget)
  );
  for (const [index, each] of standing.entries()) {
    if (!statuses[index]?.marksReached.includes(each.mark)) {
      fixed.add(each.subjectId);
    }
  }
  return fixed;
}

/** The person a subject's budget key names, as a list of one, or none. */
function personOf(key: string): string[] {
  return key.startsWith("person:") ? [key.slice("person:".length)] : [];
}

/** One kind per runtime, so the kind a site declares is the one its alerts use. */
const kinds = new WeakMap<AIRuntime, BudgetNoticeKind>();

/**
 * The budget alerts' kind for `runtime`'s plugin: an alert in the Inbox for
 * everyone who may manage the AI settings, when a monthly budget reaches 80%
 * and again 100% of its limit, open until the month ends or the budget is
 * raised past what is used.
 */
export function budgetNoticeKind(runtime: AIRuntime): BudgetNoticeKind {
  const held = kinds.get(runtime);
  if (held !== undefined) return held;
  const kind = defineNoticeKind({
    key: BUDGET_NOTICE_KEY,
    intent: "operational",
    label: "AI budget used",
    subjectType: "ai-budget",
    data: BUDGET_NOTICE_DATA,
    render: data => wordsOf(data),
    audience: {
      action: AI_PERMISSION_REFS.manage.action,
      resource: AI_PERMISSION_REFS.manage.resource,
    },
    resolve: subjectIds => fixedOf(runtime, subjectIds),
  });
  kinds.set(runtime, kind);
  return kind;
}

/** An alert's snapshot for `budget` reaching `mark` in `month`. */
function dataOf(
  budget: AppliedBudget,
  month: string,
  mark: BudgetMark
): BudgetNoticeData {
  const { scope } = budget;
  return {
    scope: scope.kind,
    personId: scope.kind === "person" ? scope.personId : null,
    taskOwner: scope.kind === "task" ? scope.owner : null,
    taskName: scope.kind === "task" ? scope.name : null,
    month,
    mark,
    limitMicroUsd: budget.limitMicroUsd,
    limitSetAt: budget.limitSetAt,
  };
}

/**
 * Fixes `budget`'s alert for `mark` in `month` unless its spend has reached
 * that mark: the spend read under its counter's row lock, in the
 * transaction the fix is made in, so a run adding to the counter waits for
 * the fix and its own alert, recorded after, isn't closed by a fix that read
 * the spend before it. A budget with no counter has spent nothing this
 * month. Answers whether the mark turned out to be reached after all.
 */
async function fixUnlessReached(
  ledger: LedgerSite,
  runtime: AIRuntime,
  month: string,
  budget: AppliedBudget,
  mark: BudgetMark
): Promise<boolean> {
  const notices = ledger.notices;
  if (notices === undefined) return false;
  const kind = budgetNoticeKind(runtime);
  return ledger.db.transaction(async tx => {
    const table = tx.table(spendTable);
    const counter = await tx
      .select(spendTable)
      .where(
        allOf(eq(table.month, month), eq(table.scope, scopeKey(budget.scope)))
      )
      .lock("update")
      .first();
    const spent = wholeNumber(counter?.costMicroUsd);
    if (marksReached(spent, budget.limitMicroUsd).includes(mark)) return true;
    await notices.resolve(kind, {
      subjectId: subjectOf(month, mark, budget.scope),
      tx,
    });
    return false;
  });
}

/**
 * Brings the alerts of `applied` in `month` in line with what is used: an
 * alert for each mark a budget has reached, and, for a budget in `changed`
 * (one a save added or changed), each mark it hasn't marked fixed. A budget
 * nobody changed is never fixed here: within a month its spend only grows,
 * so a mark it hasn't reached has no alert to fix, and a read that says
 * otherwise is one a run has overtaken. Recording is idempotent (one alert
 * per budget, mark and month), so what is found standing is recorded again
 * harmlessly.
 *
 * The budgets are taken in the order of their scopes' keys, past `after`'s
 * when one is given, and `late` is read before each: out of time, it
 * answers where it stopped, the key of the last budget it finished, for the
 * next pass to carry on past.
 */
async function bringAlertsInLine(
  ledger: LedgerSite,
  runtime: AIRuntime,
  month: string,
  applied: readonly AppliedBudget[],
  changed: ReadonlySet<string>,
  late: () => boolean,
  after: string | null
): Promise<InLine> {
  const notices = ledger.notices;
  if (notices === undefined) return { done: true };
  const ordered = applied
    .map(budget => ({ key: scopeKey(budget.scope), budget }))
    .filter(each => after === null || each.key > after)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (ordered.length === 0) return { done: true };
  const kind = budgetNoticeKind(runtime);
  const statuses = await budgetStatuses(
    ledger.db,
    month,
    ordered.map(each => each.budget)
  );
  let finished = after;
  for (const status of statuses) {
    // Read between budgets, so a pass out of time stops with the rest left.
    if (late()) return { done: false, after: finished };
    for (const mark of BUDGET_MARKS) {
      const reached =
        status.marksReached.includes(mark) ||
        (changed.has(scopeKey(status.budget.scope)) &&
          (await fixUnlessReached(
            ledger,
            runtime,
            month,
            status.budget,
            mark
          )));
      if (reached) {
        await notices.record(kind, {
          subjectId: subjectOf(month, mark, status.budget.scope),
          occurrence: "reached",
          data: dataOf(status.budget, month, mark),
        });
      }
    }
    finished = scopeKey(status.budget.scope);
  }
  return { done: true };
}

/**
 * How far {@link bringAlertsInLine} got: every budget, or those up to the
 * one whose scope's key is `after` (none of them when it is null).
 */
type InLine =
  | { readonly done: true }
  | { readonly done: false; readonly after: string | null };

/**
 * Where an alerts catch-up out of time carries on: in `month`, past the
 * budget whose scope's key is `after`, or from the first when it is null.
 * The nightly job hands it to the pass it queues, in the job's input: a
 * type rather than an interface, so it is the JSON a job's input is.
 */
export type AlertsCursor = {
  readonly month: string;
  readonly after: string | null;
};

/**
 * After a run's row is written: an alert for each mark this run took a
 * budget that applies to it across, and for no other. `costsAfter` is each
 * counter's cost after the run's add, read under the lock the add took, so
 * of runs at once exactly one sees each mark crossed; a mark already
 * reached records nothing more, the save of the budgets and the alerts' own
 * check catching up whatever a run could not. Never throws: the alert tells
 * the owner about the run and is no part of it, so a failure is logged and
 * the run stands.
 */
export async function alertMarksCrossed(
  ledger: LedgerSite,
  runtime: AIRuntime,
  subject: BudgetSubject,
  month: string,
  run: {
    readonly costMicroUsd: number;
    readonly costsAfter: ReadonlyMap<string, number>;
  }
): Promise<void> {
  try {
    const notices = ledger.notices;
    if (notices === undefined || run.costMicroUsd <= 0) return;
    const budgets = await readBudgets(ledger.db);
    const kind = budgetNoticeKind(runtime);
    for (const budget of budgetsFor(budgets, subject)) {
      const after = run.costsAfter.get(scopeKey(budget.scope));
      if (after === undefined) continue;
      const before = marksReached(
        after - run.costMicroUsd,
        budget.limitMicroUsd
      );
      for (const mark of marksReached(after, budget.limitMicroUsd)) {
        if (before.includes(mark)) continue;
        await notices.record(kind, {
          subjectId: subjectOf(month, mark, budget.scope),
          occurrence: "reached",
          data: dataOf(budget, month, mark),
        });
      }
    }
  } catch (error) {
    ledger.logger.warn("An AI budget alert could not be recorded", {
      kind: "ai-budget-alert-not-recorded",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Brings this month's alerts of `budgets` in line with what is used, for the
 * site, each task, and each person who used AI in `month` (read from their
 * spend counters, the only people a per-person budget can have alerts for).
 * Answers those people. What a budgets save and the nightly catch-up both
 * do, so the two can't differ.
 */
async function monthInLine(
  ledger: LedgerSite,
  runtime: AIRuntime,
  month: string,
  budgets: Budgets,
  before: Budgets | null,
  late: () => boolean = () => false,
  after: string | null = null
): Promise<{ personIds: readonly string[]; progress: InLine }> {
  const personIds = await personIdsOf(ledger.db, month);
  const applied = budgetsInMonth(budgets, personIds);
  const progress = await bringAlertsInLine(
    ledger,
    runtime,
    month,
    applied,
    before === null
      ? new Set()
      : changedScopes(budgetsInMonth(before, personIds), applied),
    late,
    after
  );
  return { personIds, progress };
}

/**
 * Of `after`, the budgets a save added or whose limit it changed, by scope:
 * those whose limit was set at another time than in `before`, or that
 * `before` lacks.
 */
function changedScopes(
  before: readonly AppliedBudget[],
  after: readonly AppliedBudget[]
): Set<string> {
  const held = new Map(
    before.map(budget => [scopeKey(budget.scope), budget] as const)
  );
  return new Set(
    after.flatMap(budget => {
      const scope = scopeKey(budget.scope);
      const was = held.get(scope);
      return was !== undefined &&
        was.limitMicroUsd === budget.limitMicroUsd &&
        was.limitSetAt === budget.limitSetAt
        ? []
        : [scope];
    })
  );
}

/**
 * After the budgets are saved: this month's alerts for the budgets before and
 * after, in line with the new limits. A budget raised past what is used, or
 * removed, has its alerts fixed; one lowered to a mark already used gets its
 * alert. Never throws: the budgets are saved whether or not their alerts,
 * or the people they are for, could be read and brought in line.
 */
export async function alertBudgetsSaved(
  ledger: LedgerSite,
  runtime: AIRuntime,
  month: string,
  before: Budgets,
  after: Budgets
): Promise<void> {
  try {
    const { personIds } = await monthInLine(
      ledger,
      runtime,
      month,
      after,
      before
    );
    const kept = new Set(
      budgetsInMonth(after, personIds).map(budget => scopeKey(budget.scope))
    );
    // A budget gone from the settings holds nothing back any more, so each
    // of its marks is fixed.
    const gone = budgetsInMonth(before, personIds).filter(
      budget => !kept.has(scopeKey(budget.scope))
    );
    const notices = ledger.notices;
    if (notices === undefined) return;
    const kind = budgetNoticeKind(runtime);
    for (const budget of gone) {
      for (const mark of BUDGET_MARKS) {
        await notices.resolve(kind, {
          subjectId: subjectOf(month, mark, budget.scope),
        });
      }
    }
  } catch (error) {
    // The budgets are saved either way; their alerts catch up at the next
    // save, the nightly catch-up, or when the Inbox next reads them.
    ledger.logger.warn("The AI budget alerts could not be brought up to date", {
      kind: "ai-budget-alerts-not-updated",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The nightly catch-up: `month`'s alerts brought in line with what is used,
 * as a budgets save brings them. A run records an alert only for a mark it
 * crossed, so one whose alert couldn't be written leaves that mark without
 * one; this records it within a day. A mark's alert that already stands is
 * recorded again unchanged, which leaves it as it is. Never throws: it is
 * the job's side work, and a failure is logged and tried again the next
 * night.
 *
 * Out of time, it answers where it stopped, and the pass handed that
 * (`from`) carries on past the budgets already done rather than from the
 * first, so a month with more budgets than one pass reaches is caught up
 * across passes. A cursor of another month is the catch-up of a month
 * over, and this one starts from the first. A budget or person added
 * behind where a sweep has got to waits for the next night's.
 */
export async function catchUpAlerts(
  ledger: LedgerSite,
  runtime: AIRuntime,
  month: string,
  late: () => boolean,
  from: AlertsCursor | null = null
): Promise<AlertsCursor | "done"> {
  const after = from !== null && from.month === month ? from.after : null;
  // Out of time before it starts: the next pass catches up from here.
  if (late()) return { month, after };
  try {
    // No budget changed: marks reached get their alert, and none is fixed.
    const { progress } = await monthInLine(
      ledger,
      runtime,
      month,
      await readBudgets(ledger.db),
      null,
      late,
      after
    );
    return progress.done ? "done" : { month, after: progress.after };
  } catch (error) {
    ledger.logger.warn("The AI budget alerts could not be caught up", {
      kind: "ai-budget-alerts-not-caught-up",
      error: error instanceof Error ? error.message : String(error),
    });
    // Tried again the next night, not at once: a failure isn't time.
    return "done";
  }
}
