"use client";

/**
 * The parts of the Usage page, each drawn from what the page read: the
 * budget notice, the month and its CSV, the summary and the site budget's
 * meter, the monthly budgets, where the cost went, and the prices.
 *
 * @module admin/client/UsageParts
 */
import { Button, Progress } from "@nextlyhq/plugin-sdk/admin";
import { useState, type JSX } from "react";

import type {
  BudgetsAnswer,
  BudgetUse,
  UsageCounts,
  UsageLine,
} from "../contract";

import { Disclosure, Panel, Refusal } from "./parts";
import { downloadUsageCsv } from "./usage-download";
import { lineName, taskLabel, type PriceRow } from "./usage-model";
import type { BudgetKind, BudgetTask } from "./UsageDialogs";
import { count, monthName, nextMonthStart, usd } from "./words";

/** Opens a budget's dialog. */
export type OpenBudget = (kind: BudgetKind, task: BudgetTask | null) => void;

/** The site budget's notice, with the way to change or raise it. */
export function BudgetNoticeBox({
  notice,
  onOpen,
}: {
  notice: { mark: 80 | 100; text: string };
  onOpen: OpenBudget;
}): JSX.Element {
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <p className="text-sm text-foreground">{notice.text}</p>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onOpen("site", null)}
        >
          {notice.mark === 100 ? "Raise budget" : "Change budget"}
        </Button>
      </div>
    </div>
  );
}

/** The month shown, and its usage as CSV. */
export function MonthBar({
  month,
  thisMonth,
  months,
  onMonth,
}: {
  month: string;
  thisMonth: string;
  months: readonly string[];
  onMonth: (month: string) => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <select
        aria-label="Month"
        value={month}
        onChange={event => onMonth(event.target.value)}
        className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
      >
        {months.map(each => (
          <option key={each} value={each}>
            {each === thisMonth
              ? `${monthName(each)} (so far)`
              : monthName(each)}
          </option>
        ))}
      </select>
      <DownloadCsv month={month} />
    </div>
  );
}

/** The month's CSV, downloaded through the admin's request flow; why not, if it couldn't be. */
function DownloadCsv({ month }: { month: string }): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    setRefused(null);
    setRefused(await downloadUsageCsv(month));
    setBusy(false);
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-busy={busy || undefined}
        onClick={() => void download()}
      >
        Download CSV
      </Button>
      {refused === null ? null : (
        <div className="basis-full">
          <Refusal>{refused}</Refusal>
        </div>
      )}
    </>
  );
}

/** The site budget's meter, written out as well as drawn. */
function BudgetMeter({
  use,
  month,
}: {
  use: BudgetUse;
  month: string;
}): JSX.Element {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="text-foreground">
          Site budget: {usd(use.estimatedUsedMicroUsd)} of{" "}
          {usd(use.limitMicroUsd)} · {use.percent}%
        </span>
        <span className="text-muted-foreground">
          Starts again {nextMonthStart(month)}
        </span>
      </div>
      <Progress
        value={Math.min(100, use.percent)}
        variant={use.percent >= 100 ? "error" : "default"}
        aria-label={`${use.percent}% of the site budget used`}
      />
    </div>
  );
}

/** The offer of a site budget where there is none. */
function NoBudget({ onOpen }: { onOpen: OpenBudget }): JSX.Element {
  return (
    <p className="text-sm text-muted-foreground">
      No monthly budget.{" "}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0"
        onClick={() => onOpen("site", null)}
      >
        Set a site budget
      </Button>
    </p>
  );
}

/** The month's estimated cost and runs, and this month's site budget. */
export function UsageSummary({
  total,
  month,
  isNow,
  siteUse,
  offerBudget,
  onOpen,
}: {
  total: UsageCounts | undefined;
  month: string;
  isNow: boolean;
  siteUse: BudgetUse | undefined;
  /** Whether to offer a site budget: this month, with none set. */
  offerBudget: boolean;
  onOpen: OpenBudget;
}): JSX.Element {
  return (
    <Panel>
      <div className="grid gap-3 p-4">
        <p className="flex flex-wrap items-baseline gap-2">
          <span className="text-2xl font-semibold text-foreground">
            {total === undefined ? "…" : usd(total.estimatedCostMicroUsd)}
          </span>
          <span className="text-sm text-muted-foreground">
            {isNow
              ? "estimated so far this month"
              : `estimated in ${monthName(month)}`}
          </span>
        </p>
        {total === undefined ? null : (
          <p className="text-sm text-muted-foreground">
            {count(total.runs)} run{total.runs === 1 ? "" : "s"}
          </p>
        )}
        {isNow && siteUse !== undefined ? (
          <BudgetMeter use={siteUse} month={month} />
        ) : null}
        {offerBudget ? <NoBudget onOpen={onOpen} /> : null}
      </div>
    </Panel>
  );
}

/** One budget row: what it limits, its amount, and its button. */
function BudgetRow({
  label,
  does,
  value,
  action,
  onAct,
}: {
  label: string;
  does: string;
  value: string;
  action: string;
  onAct: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="font-medium text-foreground">{label}</p>
        <p className="text-sm text-muted-foreground">{does}</p>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-sm text-foreground">{value}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${action} ${label.toLowerCase()}`}
          onClick={onAct}
        >
          {action}
        </Button>
      </div>
    </div>
  );
}

/** A limit as a row shows it. */
function monthly(limit: { limitUsd: string } | null): string {
  return limit === null ? "None" : `$${limit.limitUsd} a month`;
}

/** The budgets each person and each task have. */
function MoreBudgets({
  budgets,
  onOpen,
}: {
  budgets: BudgetsAnswer;
  onOpen: OpenBudget;
}): JSX.Element {
  return (
    <div id="ai-more-budgets" className="divide-y divide-border">
      <BudgetRow
        label="Each person"
        does="The same monthly limit for every person, their agents included."
        value={monthly(budgets.perPerson)}
        action={budgets.perPerson === null ? "Set" : "Change"}
        onAct={() => onOpen("person", null)}
      />
      {budgets.tasks.map(task => {
        const label = taskLabel(task.owner, task.name);
        return (
          <BudgetRow
            key={`${task.owner} ${task.name}`}
            label={`Task: ${label}`}
            does="A monthly limit for one task."
            value={monthly(task)}
            action="Change"
            onAct={() =>
              onOpen("task", { owner: task.owner, name: task.name, label })
            }
          />
        );
      })}
      <BudgetRow
        label="Each task"
        does="A monthly limit for one task, such as Alt text."
        value={
          budgets.tasks.length === 0 ? "None" : `${budgets.tasks.length} set`
        }
        action="Add"
        onAct={() => onOpen("task", null)}
      />
    </div>
  );
}

/** The monthly budgets: the site's shown, each person's and each task's behind a disclosure. */
export function BudgetsSection({
  budgets,
  onOpen,
}: {
  budgets: BudgetsAnswer;
  onOpen: OpenBudget;
}): JSX.Element {
  const [more, setMore] = useState(false);
  const hasMore = budgets.perPerson !== null || budgets.tasks.length > 0;
  return (
    <>
      <Panel>
        <div className="divide-y divide-border">
          <BudgetRow
            label="Site budget"
            does="Every AI run on the site, each month."
            value={monthly(budgets.site)}
            action={budgets.site === null ? "Set" : "Change"}
            onAct={() => onOpen("site", null)}
          />
          <div className="p-2">
            <Disclosure
              open={more}
              controls="ai-more-budgets"
              onToggle={() => setMore(value => !value)}
            >
              {hasMore
                ? "Budgets for each person and task"
                : "Budgets for each person and task (none)"}
            </Disclosure>
          </div>
          {more ? <MoreBudgets budgets={budgets} onOpen={onOpen} /> : null}
        </div>
      </Panel>
      <p className="text-sm text-muted-foreground">
        You get a notice at 80% and at 100%, here and in the Inbox. At 100%, AI
        runs stop until the 1st, Test my key among them.
      </p>
    </>
  );
}

/** The ways the cost can be broken down. */
const GROUPS = [
  { by: "task", label: "Task", plural: "tasks" },
  { by: "person", label: "Person", plural: "people" },
  { by: "model", label: "Model", plural: "models" },
  { by: "provider", label: "Provider", plural: "providers" },
] as const;

/** How the cost is broken down: by task, person, model or provider. */
export type GroupBy = (typeof GROUPS)[number]["by"];

/**
 * Where the chosen grouping's read stands: read (its lines are the answer,
 * none meaning no runs), still being read, or refused, with a way to ask again.
 */
export type BreakdownRead =
  | { readonly kind: "read" }
  | { readonly kind: "reading" }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly retry: () => void;
    };

/** How many lines the grouping has in all, where the page shows fewer. */
export interface MoreLines {
  readonly shown: number;
  readonly total: number;
}

/** The buttons choosing how the cost is broken down. */
function GroupChoice({
  by,
  onBy,
}: {
  by: GroupBy;
  onBy: (by: GroupBy) => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Group by"
      className="inline-flex flex-wrap gap-1 rounded-md border border-border p-1"
    >
      {GROUPS.map(group => (
        <Button
          key={group.by}
          type="button"
          size="sm"
          variant={by === group.by ? "secondary" : "ghost"}
          aria-pressed={by === group.by}
          onClick={() => onBy(group.by)}
        >
          {group.label}
        </Button>
      ))}
    </div>
  );
}

/** The table's rows: each line's name, runs and cost, or that there were none. */
function BreakdownRows({
  lines,
  month,
  isNow,
  people,
  nameOf,
}: {
  lines: readonly UsageLine[];
  month: string;
  isNow: boolean;
  people: Readonly<Record<string, string | null>>;
  nameOf: (provider: string) => string;
}): JSX.Element {
  if (lines.length === 0) {
    return (
      <tr>
        <td colSpan={3} className="px-4 py-3 text-muted-foreground">
          No AI runs in {monthName(month)}
          {isNow ? " yet" : ""}.
        </td>
      </tr>
    );
  }
  return (
    <>
      {lines.map((line, index) => {
        const named = lineName(line, people, nameOf);
        return (
          <tr key={index} className="border-b border-border">
            <td className="px-4 py-2 text-foreground">
              {named.name}
              {named.sub === null ? null : (
                <span className="block text-xs text-muted-foreground">
                  {named.sub}
                </span>
              )}
            </td>
            <td className="hidden px-4 py-2 text-right text-foreground sm:table-cell">
              {count(line.runs)}
            </td>
            <td className="px-4 py-2 text-right text-foreground">
              {usd(line.estimatedCostMicroUsd)}
            </td>
          </tr>
        );
      })}
    </>
  );
}

/** Where the cost went: the breakdown chosen, as a table with its caption and total. */
/** A row across the table saying the grouping is being read, or why it couldn't be. */
function BreakdownState({
  read,
}: {
  read: Exclude<BreakdownRead, { kind: "read" }>;
}): JSX.Element {
  return (
    <tr>
      <td colSpan={3} className="px-4 py-3 text-muted-foreground">
        {read.kind === "reading" ? (
          <span role="status">Reading the usage…</span>
        ) : (
          <div className="grid justify-items-start gap-2">
            <Refusal>{read.message}</Refusal>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={read.retry}
            >
              Try again
            </Button>
          </div>
        )}
      </td>
    </tr>
  );
}

/** Under the table, where people's names couldn't be read: why, and Try again. */
function NamesFailed({ retry }: { retry: () => void }): JSX.Element {
  return (
    <div className="grid justify-items-start gap-2 border-t border-border px-4 py-3">
      <Refusal>
        People’s names couldn’t be read, so they show as Unnamed person.
      </Refusal>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export function WhereItWent({
  by,
  onBy,
  read,
  lines,
  more,
  namesFailed,
  total,
  month,
  isNow,
  people,
  nameOf,
}: {
  by: GroupBy;
  onBy: (by: GroupBy) => void;
  read: BreakdownRead;
  lines: readonly UsageLine[];
  /** Set where people's names couldn't be read: asks for them again. */
  namesFailed: (() => void) | null;
  /** Set where the grouping has more lines than the page was sent. */
  more: MoreLines | null;
  total: UsageCounts | undefined;
  month: string;
  isNow: boolean;
  people: Readonly<Record<string, string | null>>;
  nameOf: (provider: string) => string;
}): JSX.Element {
  const group = GROUPS.find(each => each.by === by) ?? GROUPS[0];
  const label = group.label;
  return (
    <Panel>
      <div className="p-3">
        <GroupChoice by={by} onBy={onBy} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Estimated cost by {label.toLowerCase()}, {monthName(month)}
            {isNow ? " (so far)" : ""}
          </caption>
          <thead>
            <tr className="border-y border-border text-left text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">
                {label}
              </th>
              <th
                scope="col"
                className="hidden px-4 py-2 text-right font-medium sm:table-cell"
              >
                Runs
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Cost (estimated)
              </th>
            </tr>
          </thead>
          <tbody>
            {read.kind === "read" ? (
              <BreakdownRows
                lines={lines.filter(line => line.by === by)}
                month={month}
                isNow={isNow}
                people={people}
                nameOf={nameOf}
              />
            ) : (
              <BreakdownState read={read} />
            )}
          </tbody>
          {total === undefined ? null : (
            <tfoot>
              <tr className="font-medium">
                <th scope="row" className="px-4 py-2 text-left text-foreground">
                  Total
                </th>
                <td className="hidden px-4 py-2 text-right text-foreground sm:table-cell">
                  {count(total.runs)}
                </td>
                <td className="px-4 py-2 text-right text-foreground">
                  {usd(total.estimatedCostMicroUsd)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {namesFailed === null ? null : <NamesFailed retry={namesFailed} />}
      {more === null ? null : (
        <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
          Showing the first {count(more.shown)} of {count(more.total)}{" "}
          {group.plural}. The CSV download has every line.
        </p>
      )}
    </Panel>
  );
}

/** A price row's two amounts: the owner's where set, else the list's, else a dash. */
function rowPrice(row: PriceRow): { inPrice: string; outPrice: string } {
  if (row.own !== undefined) {
    return {
      inPrice: usd(row.own.inMicroUsdPerMillion),
      outPrice: usd(row.own.outMicroUsdPerMillion),
    };
  }
  const listed = row.listed;
  return {
    inPrice: listed === undefined ? "—" : usd(listed.inMicroUsdPerMillion),
    outPrice: listed === undefined ? "—" : usd(listed.outMicroUsdPerMillion),
  };
}

/** What a price row says of where its price comes from. */
function rowSource(row: PriceRow): string {
  if (row.own === undefined) return "";
  return row.listed === undefined
    ? " · Not in the list · your price"
    : " · your price";
}

/** One model's prices, and the way to set the owner's own. */
function PriceTableRow({
  row,
  nameOf,
  onPrice,
}: {
  row: PriceRow;
  nameOf: (provider: string) => string;
  onPrice: (row: PriceRow) => void;
}): JSX.Element {
  const { inPrice, outPrice } = rowPrice(row);
  const own = row.own !== undefined;
  return (
    <tr className="border-b border-border">
      <td className="px-4 py-2 text-foreground">
        <span className="font-mono">{row.model}</span>
        <span className="block text-xs text-muted-foreground">
          {nameOf(row.provider)}
          {rowSource(row)}
        </span>
      </td>
      <td className="px-4 py-2 text-right text-foreground">{inPrice}</td>
      <td className="px-4 py-2 text-right text-foreground">{outPrice}</td>
      <td className="px-4 py-2 text-right">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto px-0"
          aria-label={`${own ? "Change your price for" : "Set your own price for"} ${row.model}`}
          onClick={() => onPrice(row)}
        >
          {own ? "Change" : "Set your own"}
        </Button>
      </td>
    </tr>
  );
}

/** How costs are estimated: the words, and each model's prices. */
export function PricesSection({
  open,
  onToggle,
  rows,
  error,
  onRetry,
  nameOf,
  onPrice,
}: {
  open: boolean;
  onToggle: () => void;
  /** Null until the prices have been read: none can be set before then. */
  rows: readonly PriceRow[] | null;
  error: string | null;
  /** Reads again what failed. */
  onRetry: () => void;
  nameOf: (provider: string) => string;
  onPrice: (row: PriceRow) => void;
}): JSX.Element {
  return (
    <div className="grid gap-3">
      <div>
        <Disclosure open={open} controls="ai-prices" onToggle={onToggle}>
          How costs are estimated
        </Disclosure>
      </div>
      {open ? (
        <div id="ai-prices" className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            From Nextly’s price list, in US dollars per million tokens, or your
            own price for a model. Your provider’s bill is what you pay. A model
            with no price is refused while a budget applies.
          </p>
          {error !== null ? (
            <div className="grid justify-items-start gap-2">
              <Refusal>{error}</Refusal>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRetry}
              >
                Try again
              </Button>
            </div>
          ) : rows === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              Reading the prices…
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <caption className="sr-only">Prices per million tokens</caption>
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th scope="col" className="px-4 py-2 font-medium">
                      Model
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2 text-right font-medium"
                    >
                      In
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2 text-right font-medium"
                    >
                      Out
                    </th>
                    <th scope="col" className="px-4 py-2">
                      <span className="sr-only">Your price</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <PriceTableRow
                      key={`${row.provider} ${row.model}`}
                      row={row}
                      nameOf={nameOf}
                      onPrice={onPrice}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
