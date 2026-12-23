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
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useRef, useState, type JSX } from "react";

import {
  AI_PACKAGE,
  AI_ROUTES,
  PEOPLE_PER_READ,
  type BudgetsAnswer,
  type PeopleView,
  type PricesAnswer,
  type SettingsStatus,
  type UsageAnswer,
  type UsageLine,
} from "../contract";

import { useDraftOpen } from "./fresh-draft";
import { Refusal, Section } from "./parts";
import {
  budgetNotice,
  budgetsWith,
  budgetTasks,
  monthsOffered,
  priceRows,
  type BudgetChange,
  type PriceRow,
} from "./usage-model";
import {
  BudgetDialog,
  PriceDialog,
  type BudgetKind,
  type BudgetTask,
  type TypedPrice,
} from "./UsageDialogs";
import {
  BudgetNoticeBox,
  BudgetsSection,
  MonthBar,
  PricesSection,
  UsageSummary,
  WhereItWent,
  type BreakdownRead,
  type GroupBy,
} from "./UsageParts";
import { currentMonth, providerName } from "./words";
import { sendWrite } from "./writes";

/** The page's intro, as the AI settings' wording has it. */
const INTRO =
  "What AI on this site costs, estimated from each provider’s prices.";

/** A route of the package's, read as the page takes it. */
function useAIRead<T extends object>(
  path: string,
  options: { enabled?: boolean; fresh?: boolean } = {}
) {
  return usePluginRoute<T>({
    plugin: AI_PACKAGE,
    path,
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    ...(options.fresh ? { staleTime: 0 } : {}),
  });
}

/** The owner's prices with one model's set or removed, as the prices route takes them. */
function pricesWith(
  prices: PricesAnswer | undefined,
  row: Pick<PriceRow, "provider" | "model">,
  price: TypedPrice | null
) {
  const kept = (prices?.overrides ?? [])
    .filter(
      each => !(each.provider === row.provider && each.model === row.model)
    )
    .map(({ provider, model, inUsdPerMillion, outUsdPerMillion }) => ({
      provider,
      model,
      inUsdPerMillion,
      outUsdPerMillion,
    }));
  if (price === null) return kept;
  return [
    ...kept,
    {
      provider: row.provider,
      model: row.model,
      inUsdPerMillion: price.inUsd,
      outUsdPerMillion: price.outUsd,
    },
  ];
}

/** The amount a budget's dialog opens on: the one set now, or none. */
function currentAmount(
  budgets: BudgetsAnswer | undefined,
  kind: BudgetKind,
  task: BudgetTask | null
): string | null {
  const limits = {
    site: budgets?.site,
    person: budgets?.perPerson,
    task: budgets?.tasks.find(
      each => each.owner === task?.owner && each.name === task.name
    ),
  };
  return limits[kind]?.limitUsd ?? null;
}

/** Which budget a dialog's save changes. */
function changeOf(
  kind: BudgetKind,
  amount: string | null,
  task: BudgetTask | null
): BudgetChange {
  if (kind === "task" && task !== null) return { kind: "task", task, amount };
  return { kind: kind === "person" ? "person" : "site", amount };
}

/** What a budget save's toast says. */
function budgetSaved(amount: string | null): string {
  return amount === null
    ? "Budget removed. Recorded in the activity log."
    : `Budget saved: $${amount} a month, from now on. Recorded in the activity log.`;
}

/** The people this month's breakdown names, once each. */
function peopleIn(lines: UsageAnswer["items"]): string[] {
  const ids = lines.flatMap(line =>
    line.by === "person" && line.personId !== null ? [line.personId] : []
  );
  return [...new Set(ids)];
}

/** A failed usage read, with a way to ask again. */
function UsageReadFailure({
  error,
  retry,
}: {
  error: Error;
  retry: () => void;
}): JSX.Element {
  return (
    <div className="grid justify-items-start gap-2">
      <Refusal>{apiErrorMessage(error, "Usage couldn’t be read.")}</Refusal>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** Whether a read in hand is finished and succeeded: not being read again, not failed. */
function isFresh(read: {
  data?: unknown;
  fetching: boolean;
  error: Error | null;
}): boolean {
  // Offline, a read waits (paused) rather than runs, and says it isn't
  // fetching: what is in hand may be older than the last save.
  return (
    read.data !== undefined &&
    !read.fetching &&
    read.error === null &&
    navigator.onLine !== false
  );
}

/**
 * One whole-set save at a time across the page. The budgets and prices
 * routes replace their whole set, and a dialog's own lock goes with the
 * dialog: closed while saving, another could send the same old set and undo
 * the first. Held from sending until the answer; the read after it is
 * waited for by the saves themselves.
 */
function useOneSaveAtATime() {
  const sending = useRef(false);
  return async (send: () => Promise<string | null>) => {
    if (sending.current) {
      return "Another save is still being sent. Try again once it’s done.";
    }
    sending.current = true;
    try {
      return await send();
    } finally {
      sending.current = false;
    }
  };
}

/**
 * This month's budgets, once read; or why they couldn't be, with Try again,
 * in place of controls that would save a set that may lack the newest.
 */
function BudgetsArea({
  budgets,
  onOpen,
}: {
  budgets: {
    data?: BudgetsAnswer;
    error: Error | null;
    refetch: () => unknown;
  };
  onOpen: (kind: BudgetKind, task: BudgetTask | null) => void;
}): JSX.Element | null {
  if (budgets.error) {
    return (
      <Section id="ai-budgets" title="Monthly budgets">
        <UsageReadFailure
          error={budgets.error}
          retry={() => void budgets.refetch()}
        />
      </Section>
    );
  }
  if (budgets.data === undefined) return null;
  return (
    <Section id="ai-budgets" title="Monthly budgets">
      <BudgetsSection budgets={budgets.data} onOpen={onOpen} />
    </Section>
  );
}

/**
 * Saves the budgets with one changed, as the whole set the budgets route
 * takes. Before the stored budgets are read, or while they are read again
 * after the last save, the set in hand may lack the newest budget, which the
 * save would undo, so it waits for the read.
 */
function saveBudgetTo(
  budgets: {
    data?: BudgetsAnswer;
    fetching: boolean;
    error: Error | null;
    refetch: () => unknown;
  },
  change: BudgetChange,
  alsoStale: () => void
): Promise<string | null> {
  // A failed read leaves the last answer in hand, which may lack the newest.
  if (budgets.data === undefined || budgets.error) {
    return Promise.resolve("The budgets haven’t been read yet.");
  }
  if (budgets.fetching || navigator.onLine === false) {
    return Promise.resolve(
      "The budgets are being read again after the last save. Try again in a moment."
    );
  }
  return sendWrite(
    {
      plugin: AI_PACKAGE,
      path: AI_ROUTES.budgets,
      method: "PUT",
      body: budgetsWith(budgets.data, change),
    },
    budgetSaved(change.amount),
    () => {
      void budgets.refetch();
      alsoStale();
    }
  );
}

/**
 * Saves one model's price, or removes it, as the whole set the prices route
 * takes. A save before the stored prices are read, or while they are read
 * again after the last save, would send a set without the newest prices and
 * replace them, so it waits for the read.
 */
function savePriceTo(
  prices: {
    data?: PricesAnswer;
    fetching: boolean;
    error: Error | null;
    refetch: () => unknown;
  },
  row: PriceRow,
  price: TypedPrice | null
): Promise<string | null> {
  if (prices.data === undefined || !isFresh(prices)) {
    return Promise.resolve("The prices haven’t been read yet.");
  }
  return sendWrite(
    {
      plugin: AI_PACKAGE,
      path: AI_ROUTES.prices,
      method: "PUT",
      body: { overrides: pricesWith(prices.data, row, price) },
    },
    `Your price for ${row.model} ${price === null ? "removed" : "saved"}. Recorded in the activity log.`,
    () => void prices.refetch()
  );
}

/** Where the breakdown's read stands, for the table to draw. */
function breakdownRead(read: {
  data?: unknown;
  error: Error | null;
  refetch: () => unknown;
}): BreakdownRead {
  if (read.error) {
    return {
      kind: "failed",
      message: apiErrorMessage(read.error, "Usage couldn’t be read."),
      retry: () => void read.refetch(),
    };
  }
  return read.data === undefined ? { kind: "reading" } : { kind: "read" };
}

/** One read of the names of up to {@link PEOPLE_PER_READ} people. */
function usePeopleRead(ids: readonly string[]) {
  return useAIRead<PeopleView>(
    `${AI_ROUTES.people}?ids=${ids.map(encodeURIComponent).join(",")}`,
    { enabled: ids.length > 0 }
  );
}

/**
 * The names of the people a breakdown page names, read in batches the
 * people route takes. A page holds at most `USAGE_LINES_PER_READ`
 * lines, so three batches of {@link PEOPLE_PER_READ} always cover it
 * (a test holds the two numbers to that); a fixed number of reads, since a
 * hook can't be called a varying number of times.
 */
function usePeopleNamed(ids: readonly string[]) {
  const batch = (index: number) =>
    ids.slice(index * PEOPLE_PER_READ, (index + 1) * PEOPLE_PER_READ);
  const reads = [
    usePeopleRead(batch(0)),
    usePeopleRead(batch(1)),
    usePeopleRead(batch(2)),
  ];
  const names: Record<string, string | null> = {};
  for (const read of reads) Object.assign(names, read.data?.people ?? {});
  return {
    names,
    error: reads.find(read => read.error)?.error ?? null,
    retry: () => reads.forEach(read => void read.refetch()),
  };
}

/** The routes the page reads: the month's usage, the budgets, the providers, the prices when wanted, and the people named. */
function useUsageReads(month: string, by: GroupBy, pricesWanted: boolean) {
  // The month's whole, its budgets and the tasks a budget can name come with
  // the task lines; the breakdown reads the grouping chosen, on its own pages.
  // The same address when tasks are chosen, so it is read once.
  const usage = useAIRead<UsageAnswer>(AI_ROUTES.usage(month, "task"), {
    fresh: true,
  });
  const breakdown = useAIRead<UsageAnswer>(AI_ROUTES.usage(month, by), {
    fresh: true,
  });
  const budgets = useAIRead<BudgetsAnswer>(AI_ROUTES.budgets, { fresh: true });
  const settings = useAIRead<SettingsStatus>(AI_ROUTES.settings);
  const prices = useAIRead<PricesAnswer>(AI_ROUTES.prices, {
    enabled: pricesWanted,
    fresh: true,
  });
  const taskLines = usage.data?.items ?? [];
  const { lines, more } = breakdownOf(breakdown.data);
  const people = usePeopleNamed(peopleIn(lines));
  const { priceTable, pricesError, retryPrices, nameOf } = pricesOf(
    settings,
    prices
  );
  return {
    usage,
    breakdown,
    budgets,
    prices,
    people,
    taskLines,
    lines,
    more,
    priceTable,
    pricesError,
    retryPrices,
    nameOf,
  };
}

/** The breakdown's lines, and how many it has in all where it has more than were sent. */
function breakdownOf(answer: UsageAnswer | undefined): {
  lines: readonly UsageLine[];
  more: { shown: number; total: number } | null;
} {
  const lines = answer?.items ?? [];
  const more =
    answer?.meta.hasNext === true
      ? { shown: lines.length, total: answer.meta.total }
      : null;
  return { lines, more };
}

/** A read as the page holds it. */
interface HeldRead<T> {
  data?: T;
  fetching: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/**
 * The price table and what it needs from the settings: rows only once both
 * the prices and the settings are freshly read (a price set before then
 * would be saved with a set lacking the newest prices, and without the
 * settings no provider's models are known), else why not, with a retry.
 */
function pricesOf(
  settings: HeldRead<SettingsStatus>,
  prices: HeldRead<PricesAnswer>
) {
  const providers = settings.data?.providers ?? [];
  const nameOf = (id: string): string => {
    const provider = providers.find(each => each.id === id);
    return provider === undefined ? id : providerName(id, provider.kind);
  };
  // The settings' failure counts only while there are none in hand.
  const failed =
    (settings.data === undefined ? settings.error : null) ?? prices.error;
  const priceTable =
    prices.data !== undefined && isFresh(prices) && settings.data !== undefined
      ? priceRows(providers, prices.data, settings.data.roles)
      : null;
  return {
    priceTable,
    pricesError:
      failed === null
        ? null
        : apiErrorMessage(failed, "The prices couldn’t be read."),
    retryPrices: () => {
      if (settings.error) void settings.refetch();
      if (prices.error) void prices.refetch();
    },
    nameOf,
  };
}

/** A budget's dialog as the page holds it. */
interface BudgetTarget {
  readonly kind: BudgetKind;
  readonly task: BudgetTask | null;
}

/** The page's open form, a budget's or a price's, if any. */
function UsageForms({
  budgetFor,
  budgetsFresh,
  priceFor,
  budgets,
  tasks,
  nameOf,
  saveBudget,
  savePrice,
  closeBudget,
  closePrice,
}: {
  budgetFor: BudgetTarget | null;
  priceFor: PriceRow | null;
  budgets: BudgetsAnswer | undefined;
  tasks: readonly BudgetTask[];
  nameOf: (provider: string) => string;
  saveBudget: (change: BudgetChange) => Promise<string | null>;
  savePrice: (
    row: PriceRow,
    price: TypedPrice | null
  ) => Promise<string | null>;
  closeBudget: () => void;
  closePrice: () => void;
  /** Whether the budgets in hand are a finished, successful read. */
  budgetsFresh: boolean;
}): JSX.Element | null {
  // A draft starts from the amount in hand and keeps what is typed, so it
  // opens only once the budgets are freshly read (during the read after a
  // save, the amount in hand is the old one), then stays open.
  const budgetOpen = useDraftOpen(budgetFor, budgetsFresh);
  if (budgetFor !== null) {
    if (!budgetOpen) return null;
    return (
      <BudgetDialog
        kind={budgetFor.kind}
        current={currentAmount(budgets, budgetFor.kind, budgetFor.task)}
        tasks={tasks}
        task={budgetFor.task}
        onSave={(amount, task) =>
          saveBudget(changeOf(budgetFor.kind, amount, task))
        }
        onClose={closeBudget}
      />
    );
  }
  if (priceFor === null) return null;
  const own = priceFor.own;
  return (
    <PriceDialog
      providerName={nameOf(priceFor.provider)}
      model={priceFor.model}
      current={
        own === undefined
          ? null
          : { inUsd: own.inUsdPerMillion, outUsd: own.outUsdPerMillion }
      }
      onSave={price => savePrice(priceFor, price)}
      onClose={closePrice}
    />
  );
}

export function AIUsagePage(): JSX.Element {
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [showPrices, setShowPrices] = useState(false);
  const [budgetFor, setBudgetFor] = useState<BudgetTarget | null>(null);
  const [priceFor, setPriceFor] = useState<PriceRow | null>(null);
  const [by, setBy] = useState<GroupBy>("task");
  const isNow = month === thisMonth;
  const reads = useUsageReads(month, by, showPrices || priceFor !== null);
  const oneSave = useOneSaveAtATime();
  const { usage, budgets, prices, people, lines, nameOf } = reads;

  const total = usage.data?.meta.monthTotal;
  const siteUse = usage.data?.meta.budgets?.find(use => use.budget === "site");
  const notice = isNow ? budgetNotice(siteUse, month) : null;
  const openBudget = (kind: BudgetKind, task: BudgetTask | null) =>
    setBudgetFor({ kind, task });

  const saveBudget = (change: BudgetChange): Promise<string | null> =>
    oneSave(() =>
      saveBudgetTo(budgets, change, () => {
        usage.refetch();
        reads.breakdown.refetch();
      })
    );

  const savePrice = (row: PriceRow, price: TypedPrice | null) =>
    oneSave(() => savePriceTo(prices, row, price));

  return (
    <PageFrame type="form">
      <PageHeader title="AI usage" description={INTRO} />
      <div className="grid gap-8">
        {notice === null ? null : (
          <BudgetNoticeBox notice={notice} onOpen={openBudget} />
        )}
        <MonthBar
          month={month}
          thisMonth={thisMonth}
          months={monthsOffered(thisMonth)}
          onMonth={setMonth}
        />
        {usage.error ? (
          <UsageReadFailure error={usage.error} retry={usage.refetch} />
        ) : (
          <UsageSummary
            total={total}
            month={month}
            isNow={isNow}
            siteUse={siteUse}
            offerBudget={isNow && budgets.data?.site === null}
            onOpen={openBudget}
          />
        )}
        {isNow ? <BudgetsArea budgets={budgets} onOpen={openBudget} /> : null}
        <Section id="ai-where" title="Where it went">
          <WhereItWent
            by={by}
            onBy={setBy}
            read={breakdownRead(reads.breakdown)}
            lines={lines}
            more={reads.more}
            namesFailed={people.error === null ? null : people.retry}
            total={total}
            month={month}
            isNow={isNow}
            people={people.names}
            nameOf={nameOf}
          />
          <PricesSection
            open={showPrices}
            onToggle={() => setShowPrices(value => !value)}
            rows={reads.priceTable}
            error={reads.pricesError}
            onRetry={reads.retryPrices}
            nameOf={nameOf}
            onPrice={setPriceFor}
          />
        </Section>
      </div>
      <UsageForms
        budgetFor={budgetFor}
        priceFor={priceFor}
        budgets={budgets.data}
        tasks={budgetTasks(reads.taskLines, budgets.data)}
        nameOf={nameOf}
        saveBudget={saveBudget}
        savePrice={savePrice}
        closeBudget={() => setBudgetFor(null)}
        closePrice={() => setPriceFor(null)}
        budgetsFresh={isFresh(budgets)}
      />
    </PageFrame>
  );
}
