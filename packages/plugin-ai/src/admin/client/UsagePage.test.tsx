// @vitest-environment jsdom

/**
 * The Usage page: this month's site budget notice at 80% and 100%, or none;
 * the summary and its meter; the site budget shown and the rest behind a
 * disclosure; where the cost went, by task, person, model or provider, as a
 * table with its caption and total; the CSV link for the month chosen; and a
 * budget saved as the whole set with one change. In both modes' tokens.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  usePluginRoute: vi.fn(),
  writePluginRoute: vi.fn(),
  readPluginRoute: vi.fn(),
  toastMutationResult: vi.fn(),
}));

import {
  readPluginRoute,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import {
  PEOPLE_PER_READ,
  USAGE_LINES_PER_READ,
  type BudgetUse,
  type BudgetsAnswer,
  type PricesAnswer,
  type SettingsStatus,
  type UsageAnswer,
  type UsageLine,
} from "../contract";

import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { budgetNotice } from "./usage-model";
import { AIUsagePage } from "./UsagePage";
import { currentMonth } from "./words";

const read = vi.mocked(usePluginRoute);
const write = vi.mocked(writePluginRoute);

const MONTH = currentMonth();
const COUNTS = { runs: 0, tokensIn: 0, tokensOut: 0, estimatedCostMicroUsd: 0 };
const LINES: UsageLine[] = [
  {
    by: "task",
    taskOwner: "@nextlyhq/plugin-ai",
    taskName: "test",
    ...COUNTS,
    runs: 3,
    estimatedCostMicroUsd: 1_200,
  },
  {
    by: "task",
    taskOwner: "@acme/x",
    taskName: "alt-text",
    ...COUNTS,
    runs: 1_239,
    estimatedCostMicroUsd: 12_398_800,
  },
  {
    by: "person",
    personId: "u1",
    ...COUNTS,
    runs: 1_242,
    estimatedCostMicroUsd: 12_400_000,
  },
  {
    by: "model",
    provider: "openai",
    model: "gpt-5-mini",
    ...COUNTS,
    runs: 1_242,
    estimatedCostMicroUsd: 12_400_000,
  },
  {
    by: "provider",
    provider: "openai",
    ...COUNTS,
    runs: 1_242,
    estimatedCostMicroUsd: 12_400_000,
  },
];
const SITE_USE: BudgetUse = {
  budget: "site",
  limitMicroUsd: 20_000_000,
  estimatedUsedMicroUsd: 12_400_000,
  percent: 62,
  marksReached: [],
};

function answers(options: {
  budgets?: BudgetsAnswer;
  siteUse?: BudgetUse | null;
  /** How many lines each grouping has in all, where more than are sent. */
  totalOf?: Partial<Record<UsageLine["by"], number>>;
  /** The month's lines, where not the usual few. */
  lines?: readonly UsageLine[];
  /** A grouping whose read fails, or is still being read. */
  failBy?: UsageLine["by"];
  pendingBy?: UsageLine["by"];
  /** Whether the people route refuses. */
  peopleFail?: boolean;
  /** Whether the settings read fails, with nothing in hand. */
  settingsFail?: boolean;
  /** The prices route's answer, or that it is still being read. */
  prices?: PricesAnswer;
  pricesPending?: boolean;
  /** A route being read again, its last answer still in hand. */
  refreshing?: "/prices" | "/budgets";
  /** A route whose read again failed, its last answer still in hand. */
  refreshFailed?: "/prices" | "/budgets";
}): void {
  const lines = options.lines ?? LINES;
  const budgets: BudgetsAnswer = options.budgets ?? {
    site: { limitMicroUsd: 20_000_000, limitUsd: "20" },
    perPerson: null,
    tasks: [],
  };
  // As the route answers: one grouping's lines when `by` names it, counted
  // alone, with whether a next page holds more.
  const usage = (path: string): UsageAnswer => {
    const by = new URLSearchParams(path.split("?")[1]).get("by");
    const items = lines.filter(line => by === null || line.by === by);
    const total =
      (by === null ? undefined : options.totalOf?.[by as UsageLine["by"]]) ??
      items.length;
    return {
      items,
      meta: {
        month: MONTH,
        total,
        hasNext: total > items.length,
        monthTotal: {
          ...COUNTS,
          runs: 1_242,
          estimatedCostMicroUsd: 12_400_000,
        },
        budgets: options.siteUse === null ? [] : [options.siteUse ?? SITE_USE],
        note: "Every cost is estimated.",
      },
    };
  };
  const settings = {
    storedKeys: true,
    providers: [{ id: "openai", kind: "openai" }],
    roles: {},
    unusedKeys: [],
  } as unknown as SettingsStatus;
  // As the people route answers: each id's name, refusing more than 200 at once.
  const people = (path: string) => {
    const ids = (new URLSearchParams(path.split("?")[1]).get("ids") ?? "")
      .split(",")
      .filter(id => id !== "");
    if (ids.length > 200 || options.peopleFail === true) {
      return new Error("Ask for at most 200 people.");
    }
    return {
      people: Object.fromEntries(
        ids.map(id => [id, id === "u1" ? "Ada Lovelace" : `Name of ${id}`])
      ),
    };
  };
  read.mockImplementation(({ path, enabled }) => {
    const by = new URLSearchParams(path.split("?")[1]).get("by");
    const answer: unknown =
      enabled === false
        ? undefined
        : path.startsWith("/usage")
          ? by !== null && by === options.failBy
            ? new Error("The usage couldn’t be read.")
            : usage(path)
          : path === "/budgets"
            ? budgets
            : path === "/prices"
              ? options.prices
              : path === "/settings"
                ? options.settingsFail === true
                  ? new Error("The AI settings couldn’t be read.")
                  : settings
                : path.startsWith("/admin-view/people")
                  ? people(path)
                  : undefined;
    const pending =
      (by !== null && by === options.pendingBy) ||
      (path === "/prices" && options.pricesPending === true);
    const refreshFailed = path === options.refreshFailed;
    return {
      data: answer instanceof Error || pending ? undefined : answer,
      pending,
      error:
        answer instanceof Error
          ? answer
          : refreshFailed
            ? new Error("The read again failed.")
            : null,
      refetch: () => {},
      fetching: pending || path === options.refreshing,
    } as ReturnType<typeof usePluginRoute>;
  });
}

beforeEach(() => {
  read.mockReset();
  write.mockReset();
});

describe("the budget notice", () => {
  const use = (marks: number[], used: number): BudgetUse => ({
    ...SITE_USE,
    estimatedUsedMicroUsd: used,
    marksReached: marks,
  });

  it("says nothing below 80%", () => {
    expect(budgetNotice(use([], 12_400_000), "2026-11")).toBeNull();
  });

  it("says 80% is used, how much, and when runs stop", () => {
    expect(budgetNotice(use([80], 16_040_000), "2026-11")).toEqual({
      mark: 80,
      text: "80% of November’s site budget is used: $16.04 of $20.00. At $20.00, AI runs stop until 1 December.",
    });
  });

  it("says the budget is used up, that runs are refused, and that Test my key is refused with them", () => {
    expect(budgetNotice(use([80, 100], 20_000_000), "2026-11")?.text).toBe(
      "November’s site budget is used up: $20.00 of $20.00. AI runs are refused until 1 December, or until the budget is raised. Test my key counts against the budget too, so it’s refused until then."
    );
  });
});

describe("the Usage page", () => {
  it("never says Test my key runs past a used-up budget: it is checked against the budgets too", () => {
    answers({});
    renderIn("light", <AIUsagePage />);
    expect(screen.queryByText(/Test my key (always|still) runs/)).toBeNull();
    expect(
      screen.getByText(
        /At 100%, AI runs stop until the 1st, Test my key among them\./
      )
    ).toBeTruthy();
  });

  it("sums the month, meters the site budget and shows no notice under 80%", () => {
    answers({});
    renderIn("light", <AIUsagePage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "AI usage" })
    ).toBeTruthy();
    expect(
      screen.getByText("estimated so far this month").closest("p")?.textContent
    ).toBe("$12.40estimated so far this month");
    expect(screen.getByText("1,242 runs")).toBeTruthy();
    expect(
      screen.getByText(/Site budget: \$12.40 of \$20.00 · 62%/)
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "62% of the site budget used" })
    ).toBeTruthy();
    expect(screen.queryByText(/budget is used/)).toBeNull();
  });

  it("shows the 100% notice with Raise budget, which opens the site budget", () => {
    answers({
      siteUse: {
        ...SITE_USE,
        percent: 100,
        estimatedUsedMicroUsd: 20_000_000,
        marksReached: [80, 100],
      },
    });
    renderIn("light", <AIUsagePage />);
    const notice = screen
      .getByText(/site budget is used up/)
      .closest("[role=status]") as HTMLElement;
    fireEvent.click(
      within(notice).getByRole("button", { name: "Raise budget" })
    );
    expect(
      screen.getByRole("dialog", { name: "Monthly site budget" })
    ).toBeTruthy();
  });

  it("offers a site budget where there is none", () => {
    answers({
      budgets: { site: null, perPerson: null, tasks: [] },
      siteUse: null,
    });
    renderIn("light", <AIUsagePage />);
    expect(screen.getByText(/No monthly budget\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set a site budget" }));
    expect(
      screen.getByRole("dialog", { name: "Monthly site budget" })
    ).toBeTruthy();
  });

  it("shows the site budget and keeps each person's and each task's behind a disclosure", () => {
    answers({});
    renderIn("light", <AIUsagePage />);
    expect(screen.getByText("$20 a month")).toBeTruthy();
    const more = screen.getByRole("button", {
      name: "Budgets for each person and task (none)",
    });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Each person")).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Each person")).toBeTruthy();
    expect(screen.getByText("Each task")).toBeTruthy();
  });

  it("breaks the cost down by task, then by person, in a table with its caption and total", () => {
    answers({});
    renderIn("light", <AIUsagePage />);
    const table = screen.getByRole("table", { name: /Estimated cost by task/ });
    expect(within(table).getByText("Test my key")).toBeTruthy();
    expect(within(table).getByText("Alt text")).toBeTruthy();
    expect(
      within(table).getByRole("rowheader", { name: "Total" })
    ).toBeTruthy();
    const byPerson = screen.getByRole("button", { name: "Person" });
    fireEvent.click(byPerson);
    expect(byPerson.getAttribute("aria-pressed")).toBe("true");
    const people = screen.getByRole("table", {
      name: /Estimated cost by person/,
    });
    expect(within(people).getByText("Ada Lovelace")).toBeTruthy();
  });

  it("asks for the grouping chosen alone, and says when it has more lines than the page shows", () => {
    answers({ totalOf: { model: 600 } });
    renderIn("light", <AIUsagePage />);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(
      read.mock.calls.some(([options]) => options.path.includes("by=model"))
    ).toBe(true);
    const table = screen.getByRole("table", {
      name: /Estimated cost by model/,
    });
    expect(within(table).getByText(/gpt-5-mini/)).toBeTruthy();
    expect(
      screen.getByText(
        "Showing the first 1 of 600 models. The CSV download has every line."
      )
    ).toBeTruthy();
  });

  it("names every person of a long breakdown, asking for at most 200 at a time", () => {
    const many: UsageLine[] = Array.from({ length: 500 }, (_, index) => ({
      by: "person",
      personId: `p${index + 1}`,
      ...COUNTS,
      runs: 1,
      estimatedCostMicroUsd: 100,
    }));
    answers({ lines: [...LINES, ...many] });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Person" }));
    const table = screen.getByRole("table", {
      name: /Estimated cost by person/,
    });
    expect(within(table).getByText("Name of p1")).toBeTruthy();
    // A full page: the third batch's people are named too.
    expect(within(table).getByText("Name of p401")).toBeTruthy();
    expect(within(table).getByText("Name of p500")).toBeTruthy();
    expect(within(table).queryByText("Unnamed person")).toBeNull();
    const asked = read.mock.calls
      .map(([options]) => options)
      .filter(
        options =>
          options.path.startsWith("/admin-view/people") &&
          options.enabled !== false
      )
      .map(
        options =>
          (new URLSearchParams(options.path.split("?")[1]).get("ids") ?? "")
            .split(",")
            .filter(Boolean).length
      );
    expect(Math.max(...asked)).toBeLessThanOrEqual(200);
    expect(asked.filter(count => count > 0).length).toBeGreaterThanOrEqual(3);
  });

  it("reads names in three batches, which hold a whole page of a breakdown", () => {
    // The page makes exactly three name reads; a larger page or a smaller
    // batch would leave people past the third unnamed.
    expect(3 * PEOPLE_PER_READ).toBeGreaterThanOrEqual(USAGE_LINES_PER_READ);
  });

  it("says when people's names couldn't be read, with Try again", () => {
    answers({ peopleFail: true });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Person" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "People’s names couldn’t be read"
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("says a grouping couldn't be read, with Try again, rather than that there were no runs", () => {
    answers({ failBy: "model" });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "The usage couldn’t be read."
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/No AI runs/)).toBeNull();
  });

  it("says a grouping is being read while it is, rather than that there were no runs", () => {
    answers({ pendingBy: "provider" });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Provider" }));
    expect(screen.getByText("Reading the usage…")).toBeTruthy();
    expect(screen.queryByText(/No AI runs/)).toBeNull();
  });

  it("offers no price to set or change until the prices have been read", () => {
    answers({ pricesPending: true });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "How costs are estimated" })
    );
    expect(screen.getByText("Reading the prices…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /price for/ })).toBeNull();
  });

  it("offers no price to change while the prices are read again after a save", () => {
    answers({
      prices: {
        list: { openai: { models: { "gpt-5": [] } } },
        overrides: [],
      } as unknown as PricesAnswer,
      refreshing: "/prices",
    });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "How costs are estimated" })
    );
    expect(screen.getByText("Reading the prices…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /price for/ })).toBeNull();
  });

  it("refuses a budget save after the read again failed, sending nothing, and says so with Try again", async () => {
    answers({ refreshFailed: "/budgets" });
    renderIn("light", <AIUsagePage />);
    expect(
      screen.queryByRole("button", { name: "Change site budget" })
    ).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "The read again failed."
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });

  it("offers no price to change after the prices' read again failed", () => {
    answers({
      prices: {
        list: { openai: { models: { "gpt-5": [] } } },
        overrides: [],
      } as unknown as PricesAnswer,
      refreshFailed: "/prices",
    });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "How costs are estimated" })
    );
    expect(screen.queryByRole("button", { name: /price for/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "The read again failed."
    );
  });

  it("refuses a second whole-set save while the first is still being sent, even from another dialog", async () => {
    answers({});
    // The first save never answers within the test.
    write.mockReturnValueOnce(new Promise(() => {}));
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "35.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "40" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Another save is still being sent"
    );
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("leaves a newly opened dialog open when an earlier dialog's save finishes after it closed", async () => {
    answers({});
    let finishFirst: (answer: object) => void = () => {};
    write.mockReturnValueOnce(
      new Promise<object>(resolve => (finishFirst = resolve))
    );
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "35.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "40" },
    });
    await act(async () => finishFirst({ message: "Saved.", item: {} }));
    // The new dialog, and what was typed in it, are still there.
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      (screen.getByLabelText("Amount in US dollars") as HTMLInputElement).value
    ).toBe("40");
  });

  it("opens no budget draft while the budgets are read again, so none starts from the old amount", () => {
    answers({ refreshing: "/budgets" });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps an open budget draft, and what was typed, while the budgets are read again in the background", () => {
    answers({});
    const view = renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "42" },
    });
    answers({ refreshing: "/budgets" });
    view.rerender(
      <div className="nextly-admin">
        <AIUsagePage />
      </div>
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      (screen.getByLabelText("Amount in US dollars") as HTMLInputElement).value
    ).toBe("42");
  });

  it("opens no budget draft while the browser is offline, whose reads wait rather than run", () => {
    answers({});
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    online.mockRestore();
  });

  it("says the settings couldn't be read, with Try again, rather than show an empty price table", () => {
    answers({
      settingsFail: true,
      prices: {
        list: { openai: { models: { "gpt-5": [] } } },
        overrides: [],
      } as unknown as PricesAnswer,
    });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "How costs are estimated" })
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "The AI settings couldn’t be read."
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(
      screen.queryByRole("table", { name: "Prices per million tokens" })
    ).toBeNull();
  });

  it("saves a new price with every other price kept", async () => {
    const kept = {
      provider: "openai",
      model: "gpt-5-mini",
      inUsdPerMillion: "0.25",
      outUsdPerMillion: "2",
      inMicroUsdPerMillion: 250_000,
      outMicroUsdPerMillion: 2_000_000,
    };
    answers({
      prices: {
        list: { openai: { models: { "gpt-5": [] } } },
        overrides: [kept],
      } as unknown as PricesAnswer,
    });
    write.mockResolvedValue({ message: "Saved.", item: {} });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "How costs are estimated" })
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Set your own price for gpt-5" })
    );
    fireEvent.change(screen.getByLabelText("In (sent)"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("Out (answered)"), {
      target: { value: "8" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/prices",
          method: "PUT",
          body: {
            overrides: [
              {
                provider: "openai",
                model: "gpt-5-mini",
                inUsdPerMillion: "0.25",
                outUsdPerMillion: "2",
              },
              {
                provider: "openai",
                model: "gpt-5",
                inUsdPerMillion: "1",
                outUsdPerMillion: "8",
              },
            ],
          },
        })
      )
    );
  });

  it("downloads the month's CSV through the admin's request flow, renewing the session first, and leaves budgets out of an earlier month", async () => {
    answers({});
    const order: string[] = [];
    vi.mocked(readPluginRoute).mockImplementation(() => {
      order.push("renew");
      return Promise.resolve({});
    });
    const fetched = vi.fn((url: string) => {
      order.push(url);
      return Promise.resolve(
        new Response("task,runs\n", { status: 200, headers: {} })
      );
    });
    vi.stubGlobal("fetch", fetched);
    URL.createObjectURL = vi.fn(() => "blob:usage");
    URL.revokeObjectURL = vi.fn();
    const clicked = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    renderIn("light", <AIUsagePage />);
    const month = screen.getByRole("combobox", {
      name: "Month",
    }) as HTMLSelectElement;
    const earlier = month.options[1]?.value ?? "";
    fireEvent.change(month, { target: { value: earlier } });
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(order).toEqual([
      "renew",
      `/admin/api/plugins/@nextlyhq/plugin-ai/usage/csv?month=${earlier}`,
    ]);
    // Saved as the file: the answer's bytes, under the month's name.
    await waitFor(() => expect(clicked).toHaveBeenCalled());
    expect(vi.mocked(URL.createObjectURL).mock.calls[0]?.[0]).toBeInstanceOf(
      Blob
    );
    const link = clicked.mock.contexts[0] as HTMLAnchorElement | undefined;
    expect(link?.download).toBe(`ai-usage-${earlier}.csv`);
    expect(
      screen.queryByRole("heading", { name: "Monthly budgets" })
    ).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("says the CSV couldn't be downloaded rather than save an error as the file", async () => {
    answers({});
    vi.mocked(readPluginRoute).mockResolvedValue({});
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 403 })))
    );
    URL.createObjectURL = vi.fn(() => "blob:usage");
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The usage couldn’t be downloaded"
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("saves a changed budget as the whole set, the others as they were", async () => {
    answers({
      budgets: {
        site: { limitMicroUsd: 20_000_000, limitUsd: "20" },
        perPerson: { limitMicroUsd: 2_000_000, limitUsd: "2" },
        tasks: [
          {
            owner: "@acme/x",
            name: "alt-text",
            limitMicroUsd: 5_000_000,
            limitUsd: "5",
          },
        ],
      },
    });
    write.mockResolvedValue({ message: "The AI budgets are saved.", item: {} });
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    fireEvent.change(screen.getByLabelText("Amount in US dollars"), {
      target: { value: "35.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(write).toHaveBeenCalledWith({
      plugin: "@nextlyhq/plugin-ai",
      path: "/budgets",
      method: "PUT",
      body: {
        site: "35.50",
        perPerson: "2",
        tasks: [{ owner: "@acme/x", name: "alt-text", limitUsd: "5" }],
      },
    });
  });

  it("refuses an amount that isn't one before anything is sent", () => {
    answers({});
    renderIn("light", <AIUsagePage />);
    fireEvent.click(screen.getByRole("button", { name: "Change site budget" }));
    const amount = screen.getByLabelText("Amount in US dollars");
    fireEvent.change(amount, { target: { value: "twenty" } });
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(write).not.toHaveBeenCalled();
  });

  it.each(MODES)("takes its colours from the theme's tokens in %s", mode => {
    answers({ siteUse: { ...SITE_USE, percent: 85, marksReached: [80] } });
    const { container } = renderIn(mode, <AIUsagePage />);
    expectThemeColours(container);
  });
});
