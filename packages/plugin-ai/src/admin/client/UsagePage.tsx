"use client";

/**
 * Settings › AI › Usage: what AI on the site costs, estimated from each
 * provider's prices; this month's notices at 80% and 100% of a budget; the
 * monthly budgets, the site's shown and the rest behind a disclosure; where
 * the cost went, by task, person, model or provider, for this month or an
 * earlier one, with a CSV download; and the prices the estimates come from.
 *
 * @module admin/client/UsagePage
 */
import {
  apiErrorMessage,
  Button,
  PageFrame,
  PageHeader,
  Progress,
  toastMutationResult,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { pluginRouteFullPath } from "nextly/config";
import { useState, type JSX } from "react";

import type { AIProviderKind } from "../../options";
import {
  AI_PACKAGE,
  AI_ROUTES,
  type BudgetUse,
  type BudgetsAnswer,
  type PeopleView,
  type PricesAnswer,
  type SettingsStatus,
  type UsageAnswer,
  type UsageLine,
} from "../contract";

import { Disclosure, Panel, Refusal, Section } from "./parts";
import {
  BudgetDialog,
  PriceDialog,
  type BudgetKind,
  type BudgetTask,
} from "./UsageDialogs";
import {
  count,
  currentMonth,
  monthBefore,
  monthName,
  monthOnly,
  nextMonthStart,
  providerName,
  usd,
} from "./words";

/** The page's intro, as the AI settings' wording has it. */
const INTRO =
  "What AI on this site costs, estimated from each provider’s prices.";

/**
 * Where the admin serves its API, ahead of a plugin route's own path: a
 * download is a plain link, sent with the session's cookie, so it names the
 * whole address rather than going through the route hooks.
 */
const ADMIN_API = "/admin/api";

/** How many earlier months the month list offers, beside this one. */
const EARLIER_MONTHS = 12;

/** The ways the cost can be broken down. */
const GROUPS = [
  { by: "task", label: "Task" },
  { by: "person", label: "Person" },
  { by: "model", label: "Model" },
  { by: "provider", label: "Provider" },
] as const;

type GroupBy = (typeof GROUPS)[number]["by"];

/** A task as the page names it: the key test by its own name, others by theirs. */
export function taskLabel(owner: string, name: string): string {
  if (owner === AI_PACKAGE && name === "test") return "Test my key";
  const words = name.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The budget notice for this month's site budget, at its highest mark reached. */
export function budgetNotice(
  use: BudgetUse | undefined,
  month: string
): { mark: 80 | 100; text: string } | null {
  if (use === undefined) return null;
  const marks = use.marksReached;
  const name = monthOnly(month);
  const used = `${usd(use.estimatedUsedMicroUsd)} of ${usd(use.limitMicroUsd)}`;
  const reopens = nextMonthStart(month);
  if (marks.includes(100)) {
    return {
      mark: 100,
      text: `${name}’s site budget is used up: ${used}. AI runs are refused until ${reopens}, or until the budget is raised. Test my key still runs.`,
    };
  }
  if (marks.includes(80)) {
    return {
      mark: 80,
      text: `80% of ${name}’s site budget is used: ${used}. At ${usd(use.limitMicroUsd)}, AI runs stop until ${reopens}.`,
    };
  }
  return null;
}

/** What one line of the breakdown is named, and its second line. */
function lineName(
  line: UsageLine,
  people: Readonly<Record<string, string | null>>,
  nameOf: (provider: string) => string
): { name: string; sub: string | null } {
  switch (line.by) {
    case "task":
      return {
        name: taskLabel(line.taskOwner, line.taskName),
        sub: line.taskOwner,
      };
    case "person":
      return {
        name:
          line.personId === null
            ? "Site code"
            : (people[line.personId] ?? "Unnamed person"),
        sub: null,
      };
    case "model":
      return {
        name: line.model ?? "No model",
        sub: line.provider === null ? null : nameOf(line.provider),
      };
    case "provider":
      return {
        name: line.provider === null ? "No provider" : nameOf(line.provider),
        sub: null,
      };
  }
}

/** The budgets as the budgets route takes them, from what it answered. */
function budgetsBody(budgets: BudgetsAnswer): {
  site: string | null;
  perPerson: string | null;
  tasks: { owner: string; name: string; limitUsd: string }[];
} {
  return {
    site: budgets.site?.limitUsd ?? null,
    perPerson: budgets.perPerson?.limitUsd ?? null,
    tasks: budgets.tasks.map(task => ({
      owner: task.owner,
      name: task.name,
      limitUsd: task.limitUsd,
    })),
  };
}

/** What a refused write says, from the admin's parsed error. */
function refusalOf(error: unknown): string {
  return apiErrorMessage(error, "It couldn’t be saved. Try again.");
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

/** A model's listed price as the price table shows it: dollars per million, or a dash. */
function perMillion(micro: number | undefined): string {
  return micro === undefined ? "—" : usd(micro);
}

export function AIUsagePage(): JSX.Element {
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [by, setBy] = useState<GroupBy>("task");
  const [moreBudgets, setMoreBudgets] = useState(false);
  const [showPrices, setShowPrices] = useState(false);
  const [budgetFor, setBudgetFor] = useState<{
    kind: BudgetKind;
    task: BudgetTask | null;
  } | null>(null);
  const [priceFor, setPriceFor] = useState<{
    provider: string;
    model: string;
  } | null>(null);
  const isNow = month === thisMonth;

  const usage = usePluginRoute<UsageAnswer>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.usage(month),
    staleTime: 0,
  });
  const budgets = usePluginRoute<BudgetsAnswer>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.budgets,
    staleTime: 0,
  });
  const settings = usePluginRoute<SettingsStatus>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.settings,
  });
  const prices = usePluginRoute<PricesAnswer>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.prices,
    enabled: showPrices || priceFor !== null,
    staleTime: 0,
  });
  const lines = usage.data?.items ?? [];
  const personIds = [
    ...new Set(
      lines.flatMap(line =>
        line.by === "person" && line.personId !== null ? [line.personId] : []
      )
    ),
  ];
  const people = usePluginRoute<PeopleView>({
    plugin: AI_PACKAGE,
    path: `${AI_ROUTES.people}?ids=${personIds.map(encodeURIComponent).join(",")}`,
    enabled: personIds.length > 0,
  });
  const providers = settings.data?.providers ?? [];
  const nameOf = (id: string): string => {
    const provider = providers.find(each => each.id === id);
    return provider === undefined ? id : providerName(id, provider.kind);
  };

  const total = usage.data?.meta.monthTotal;
  const siteUse = usage.data?.meta.budgets?.find(use => use.budget === "site");
  const notice = isNow ? budgetNotice(siteUse, month) : null;
  const shown = lines.filter(line => line.by === by);
  const groupLabel = GROUPS.find(each => each.by === by)?.label ?? "Task";
  const months = Array.from({ length: EARLIER_MONTHS + 1 }, (_, back) =>
    monthBefore(thisMonth, back)
  );
  const budgetTasks: BudgetTask[] = [
    ...new Map(
      [
        ...lines.flatMap(line =>
          line.by === "task"
            ? [{ owner: line.taskOwner, name: line.taskName }]
            : []
        ),
        ...(budgets.data?.tasks ?? []),
        { owner: AI_PACKAGE, name: "test" },
      ].map(task => [
        `${task.owner} ${task.name}`,
        {
          owner: task.owner,
          name: task.name,
          label: taskLabel(task.owner, task.name),
        },
      ])
    ).values(),
  ];

  const saveBudget = async (
    kind: BudgetKind,
    amount: string | null,
    task: BudgetTask | null
  ): Promise<string | null> => {
    const current = budgets.data;
    if (current === undefined) return "The budgets haven’t been read yet.";
    const body = budgetsBody(current);
    if (kind === "site") body.site = amount;
    if (kind === "person") body.perPerson = amount;
    if (kind === "task" && task !== null) {
      body.tasks = body.tasks.filter(
        each => !(each.owner === task.owner && each.name === task.name)
      );
      if (amount !== null) {
        body.tasks.push({
          owner: task.owner,
          name: task.name,
          limitUsd: amount,
        });
      }
    }
    try {
      await writePluginRoute({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.budgets,
        method: "PUT",
        body,
      });
      budgets.refetch();
      usage.refetch();
      toastMutationResult(
        amount === null
          ? "Budget removed. Recorded in the activity log."
          : `Budget saved: $${amount} a month, from now on. Recorded in the activity log.`,
        undefined
      );
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const savePrice = async (
    provider: string,
    model: string,
    price: { readonly inUsd: string; readonly outUsd: string } | null
  ): Promise<string | null> => {
    const kept = (prices.data?.overrides ?? []).filter(
      each => !(each.provider === provider && each.model === model)
    );
    const overrides = [
      ...kept.map(each => ({
        provider: each.provider,
        model: each.model,
        inUsdPerMillion: each.inUsdPerMillion,
        outUsdPerMillion: each.outUsdPerMillion,
      })),
      ...(price === null
        ? []
        : [
            {
              provider,
              model,
              inUsdPerMillion: price.inUsd,
              outUsdPerMillion: price.outUsd,
            },
          ]),
    ];
    try {
      await writePluginRoute({
        plugin: AI_PACKAGE,
        path: AI_ROUTES.prices,
        method: "PUT",
        body: { overrides },
      });
      prices.refetch();
      toastMutationResult(
        price === null
          ? `Your price for ${model} removed. Recorded in the activity log.`
          : `Your price for ${model} saved. Recorded in the activity log.`,
        undefined
      );
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  /** The price rows: each configured provider's listed models, then the owner's own prices for models the list lacks. */
  const priceRows = providers.flatMap(provider => {
    const list = prices.data?.list[provider.kind as AIProviderKind];
    const listed = Object.entries(list?.models ?? {}).map(
      ([model, periods]) => {
        const latest = periods.at(-1);
        return { provider: provider.id, model, listed: latest };
      }
    );
    const own = (prices.data?.overrides ?? []).filter(
      each =>
        each.provider === provider.id &&
        !listed.some(row => row.model === each.model)
    );
    return [
      ...listed.map(row => ({
        ...row,
        own: (prices.data?.overrides ?? []).find(
          each => each.provider === row.provider && each.model === row.model
        ),
      })),
      ...own.map(each => ({
        provider: each.provider,
        model: each.model,
        listed: undefined,
        own: each,
      })),
    ];
  });

  const site = budgets.data?.site ?? null;
  const perPerson = budgets.data?.perPerson ?? null;
  const taskBudgets = budgets.data?.tasks ?? [];
  const hasMore = perPerson !== null || taskBudgets.length > 0;
  const priceTarget =
    priceFor === null
      ? null
      : (priceRows.find(
          row =>
            row.provider === priceFor.provider && row.model === priceFor.model
        ) ?? null);

  return (
    <PageFrame type="form">
      <PageHeader title="AI usage" description={INTRO} />
      <div className="grid gap-8">
        {notice === null ? null : (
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
                onClick={() => setBudgetFor({ kind: "site", task: null })}
              >
                {notice.mark === 100 ? "Raise budget" : "Change budget"}
              </Button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Month"
            value={month}
            onChange={event => setMonth(event.target.value)}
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
          <a
            href={`${ADMIN_API}${pluginRouteFullPath(AI_PACKAGE, AI_ROUTES.usageCsv(month))}`}
            download={`ai-usage-${month}.csv`}
            className="inline-flex h-[var(--nx-control-height-md)] items-center rounded-md border border-border bg-background px-4 text-sm text-foreground"
          >
            Download CSV
          </a>
        </div>
        {usage.error ? (
          <div className="grid justify-items-start gap-2">
            <Refusal>
              {apiErrorMessage(usage.error, "Usage couldn’t be read.")}
            </Refusal>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={usage.refetch}
            >
              Try again
            </Button>
          </div>
        ) : (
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
              <p className="text-sm text-muted-foreground">
                {total === undefined
                  ? ""
                  : `${count(total.runs)} run${total.runs === 1 ? "" : "s"}`}
              </p>
              {isNow && siteUse !== undefined ? (
                <div className="grid gap-2">
                  <div className="flex flex-wrap justify-between gap-2 text-sm">
                    <span className="text-foreground">
                      Site budget: {usd(siteUse.estimatedUsedMicroUsd)} of{" "}
                      {usd(siteUse.limitMicroUsd)} · {siteUse.percent}%
                    </span>
                    <span className="text-muted-foreground">
                      Starts again {nextMonthStart(month)}
                    </span>
                  </div>
                  <Progress
                    value={Math.min(100, siteUse.percent)}
                    variant={siteUse.percent >= 100 ? "error" : "default"}
                    aria-label={`${siteUse.percent}% of the site budget used`}
                  />
                </div>
              ) : isNow && budgets.data !== undefined && site === null ? (
                <p className="text-sm text-muted-foreground">
                  No monthly budget.{" "}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto px-0"
                    onClick={() => setBudgetFor({ kind: "site", task: null })}
                  >
                    Set a site budget
                  </Button>
                </p>
              ) : null}
            </div>
          </Panel>
        )}
        {isNow ? (
          <Section id="ai-budgets" title="Monthly budgets">
            <Panel>
              <div className="divide-y divide-border">
                <BudgetRow
                  label="Site budget"
                  does="Every AI run on the site, each month."
                  value={site === null ? "None" : `$${site.limitUsd} a month`}
                  action={site === null ? "Set" : "Change"}
                  onAct={() => setBudgetFor({ kind: "site", task: null })}
                />
                <div className="p-2">
                  <Disclosure
                    open={moreBudgets}
                    controls="ai-more-budgets"
                    onToggle={() => setMoreBudgets(value => !value)}
                  >
                    {hasMore
                      ? "Budgets for each person and task"
                      : "Budgets for each person and task (none)"}
                  </Disclosure>
                </div>
                {moreBudgets ? (
                  <div id="ai-more-budgets" className="divide-y divide-border">
                    <BudgetRow
                      label="Each person"
                      does="The same monthly limit for every person, their agents included."
                      value={
                        perPerson === null
                          ? "None"
                          : `$${perPerson.limitUsd} a month`
                      }
                      action={perPerson === null ? "Set" : "Change"}
                      onAct={() => setBudgetFor({ kind: "person", task: null })}
                    />
                    {taskBudgets.map(task => {
                      const label = taskLabel(task.owner, task.name);
                      return (
                        <BudgetRow
                          key={`${task.owner} ${task.name}`}
                          label={`Task: ${label}`}
                          does="A monthly limit for one task."
                          value={`$${task.limitUsd} a month`}
                          action="Change"
                          onAct={() =>
                            setBudgetFor({
                              kind: "task",
                              task: {
                                owner: task.owner,
                                name: task.name,
                                label,
                              },
                            })
                          }
                        />
                      );
                    })}
                    <BudgetRow
                      label="Each task"
                      does="A monthly limit for one task, such as Alt text."
                      value={
                        taskBudgets.length === 0
                          ? "None"
                          : `${taskBudgets.length} set`
                      }
                      action="Add"
                      onAct={() => setBudgetFor({ kind: "task", task: null })}
                    />
                  </div>
                ) : null}
              </div>
            </Panel>
            <p className="text-sm text-muted-foreground">
              You get a notice at 80% and at 100%, here and in the Inbox. At
              100%, AI runs stop until the 1st. Test my key always runs.
            </p>
          </Section>
        ) : null}
        <Section id="ai-where" title="Where it went">
          <Panel>
            <div className="p-3">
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
                    onClick={() => setBy(group.by)}
                  >
                    {group.label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">
                  Estimated cost by {groupLabel.toLowerCase()},{" "}
                  {monthName(month)}
                  {isNow ? " (so far)" : ""}
                </caption>
                <thead>
                  <tr className="border-y border-border text-left text-muted-foreground">
                    <th scope="col" className="px-4 py-2 font-medium">
                      {groupLabel}
                    </th>
                    <th
                      scope="col"
                      className="hidden px-4 py-2 text-right font-medium sm:table-cell"
                    >
                      Runs
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2 text-right font-medium"
                    >
                      Cost (estimated)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3}
                        className="px-4 py-3 text-muted-foreground"
                      >
                        No AI runs in {monthName(month)}
                        {isNow ? " yet" : ""}.
                      </td>
                    </tr>
                  ) : (
                    shown.map((line, index) => {
                      const named = lineName(
                        line,
                        people.data?.people ?? {},
                        nameOf
                      );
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
                    })
                  )}
                </tbody>
                {total === undefined ? null : (
                  <tfoot>
                    <tr className="font-medium">
                      <th
                        scope="row"
                        className="px-4 py-2 text-left text-foreground"
                      >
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
          </Panel>
          <div className="grid gap-3">
            <div>
              <Disclosure
                open={showPrices}
                controls="ai-prices"
                onToggle={() => setShowPrices(value => !value)}
              >
                How costs are estimated
              </Disclosure>
            </div>
            {showPrices ? (
              <div id="ai-prices" className="grid gap-3">
                <p className="text-sm text-muted-foreground">
                  From Nextly’s price list, in US dollars per million tokens, or
                  your own price for a model. Your provider’s bill is what you
                  pay. A model with no price is refused while a budget applies.
                </p>
                {prices.error ? (
                  <Refusal>
                    {apiErrorMessage(
                      prices.error,
                      "The prices couldn’t be read."
                    )}
                  </Refusal>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">
                        Prices per million tokens
                      </caption>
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
                        {priceRows.map(row => (
                          <tr
                            key={`${row.provider} ${row.model}`}
                            className="border-b border-border"
                          >
                            <td className="px-4 py-2 text-foreground">
                              <span className="font-mono">{row.model}</span>
                              <span className="block text-xs text-muted-foreground">
                                {nameOf(row.provider)}
                                {row.own
                                  ? row.listed === undefined
                                    ? " · Not in the list · your price"
                                    : " · your price"
                                  : ""}
                              </span>
                            </td>
                            <td className="px-4 py-2 text-right text-foreground">
                              {row.own
                                ? usd(row.own.inMicroUsdPerMillion)
                                : perMillion(row.listed?.inMicroUsdPerMillion)}
                            </td>
                            <td className="px-4 py-2 text-right text-foreground">
                              {row.own
                                ? usd(row.own.outMicroUsdPerMillion)
                                : perMillion(row.listed?.outMicroUsdPerMillion)}
                            </td>
                            <td className="px-4 py-2 text-right">
                              <Button
                                type="button"
                                variant="link"
                                size="sm"
                                className="h-auto px-0"
                                aria-label={`${row.own ? "Change your price for" : "Set your own price for"} ${row.model}`}
                                onClick={() =>
                                  setPriceFor({
                                    provider: row.provider,
                                    model: row.model,
                                  })
                                }
                              >
                                {row.own ? "Change" : "Set your own"}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </Section>
      </div>
      {budgetFor === null ? null : (
        <BudgetDialog
          open
          kind={budgetFor.kind}
          current={
            budgetFor.kind === "site"
              ? (site?.limitUsd ?? null)
              : budgetFor.kind === "person"
                ? (perPerson?.limitUsd ?? null)
                : budgetFor.task === null
                  ? null
                  : (taskBudgets.find(
                      each =>
                        each.owner === budgetFor.task?.owner &&
                        each.name === budgetFor.task.name
                    )?.limitUsd ?? null)
          }
          tasks={budgetTasks}
          task={budgetFor.task}
          onSave={(amount, task) => saveBudget(budgetFor.kind, amount, task)}
          onClose={() => setBudgetFor(null)}
        />
      )}
      {priceFor === null ? null : (
        <PriceDialog
          open
          provider={priceFor.provider}
          providerName={nameOf(priceFor.provider)}
          model={priceFor.model}
          current={
            priceTarget?.own
              ? {
                  inUsd: priceTarget.own.inUsdPerMillion,
                  outUsd: priceTarget.own.outUsdPerMillion,
                }
              : null
          }
          onSave={price => savePrice(priceFor.provider, priceFor.model, price)}
          onClose={() => setPriceFor(null)}
        />
      )}
    </PageFrame>
  );
}
