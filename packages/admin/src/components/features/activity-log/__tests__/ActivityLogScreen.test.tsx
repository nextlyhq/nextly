// @vitest-environment jsdom
/**
 * The page's states: loading, a first page that failed, a new site, nothing
 * matching, rows left out, a short or empty page with more behind it, a
 * later page failing, a filter the read refused, and Load more.
 *
 * @module components/features/activity-log/__tests__/ActivityLogScreen.test
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { dayKeyOf, startOfDay, zoneLabel } from "../activity-log-time";
import type { ActivityLogItem, ActivityLogPage } from "../activity-log-types";
import { QUERY_GC_TIME, QUERY_STALE_TIME } from "@admin/constants/query";

import { ActivityLogScreen } from "../ActivityLogScreen";

import { agentPublish, choices, item, personSave, signIn } from "./fixtures";

const api = vi.hoisted(() => ({
  listActivityLog: vi.fn(),
  getActivityLogFilters: vi.fn(),
  getActivityLogRow: vi.fn(),
}));
vi.mock("@admin/services/activityLogApi", () => api);

const media = vi.hoisted(() => ({ wide: true }));
vi.mock("@admin/hooks/useMediaQuery", () => ({
  useMediaQuery: () => media.wide,
}));
vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  useAdminDateFormatter: () => ({ timezone: "UTC", timeFormat: undefined }),
}));
vi.mock("@admin/components/features/widgets/frame/collection-label", () => ({
  useCollectionLabel: () => (slug: string) =>
    slug === "posts" ? "Blog posts" : slug,
}));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress:
    () => (doc: { slug: string; id?: string }, options?: { locale?: string }) =>
      `/admin/collections/${doc.slug}/${doc.id ?? ""}${
        options?.locale ? `?locale=${options.locale}` : ""
      }`,
}));
vi.mock("@admin/hooks/queries/useCollections", () => ({
  useCollectionSchema: () => ({ data: undefined }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingleSchema: () => ({ data: undefined }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => true,
    canAccessCollection: () => true,
  }),
}));
vi.mock("@admin/components/features/settings/SettingsLayout", () => ({
  SettingsLayout: ({
    title,
    description,
    actions,
    children,
  }: {
    title: string;
    description: string;
    actions?: ReactNode;
    children: ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      <p>{description}</p>
      {actions}
      {children}
    </div>
  ),
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

// The admin's router announces each history move; the page listens for it.
const realPush = window.history.pushState.bind(window.history);
const realReplace = window.history.replaceState.bind(window.history);
beforeEach(() => {
  window.history.pushState = (...args: Parameters<History["pushState"]>) => {
    realPush(...args);
    window.dispatchEvent(new Event("locationchange"));
  };
  window.history.replaceState = (
    ...args: Parameters<History["replaceState"]>
  ) => {
    realReplace(...args);
    window.dispatchEvent(new Event("locationchange"));
  };
  realReplace(null, "", "/admin/settings/activity-log");
  media.wide = true;
  api.listActivityLog.mockReset();
  api.getActivityLogFilters.mockReset();
  api.getActivityLogRow.mockReset();
  api.getActivityLogFilters.mockResolvedValue(choices());
});
afterEach(() => {
  window.history.pushState = realPush;
  window.history.replaceState = realReplace;
});

function page(
  items: ActivityLogItem[],
  meta: { hasNext?: boolean; nextBefore?: string; incomplete?: boolean } = {}
): ActivityLogPage {
  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: 50,
      totalPages: 1,
      hasNext: meta.hasNext ?? false,
      hasPrev: false,
      ...(meta.nextBefore ? { nextBefore: meta.nextBefore } : {}),
      incomplete: meta.incomplete ?? false,
    },
  };
}

/** A 400 naming `path`, as the read refuses a filter. */
function refusal(path: string, code = "INVALID") {
  return Object.assign(new Error("Validation failed."), {
    status: 400,
    code: "VALIDATION_ERROR",
    data: { errors: [{ path, code, message: "No." }] },
  });
}

function renderScreen(address = "") {
  realReplace(null, "", `/admin/settings/activity-log${address}`);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ActivityLogScreen />
    </QueryClientProvider>
  );
}

describe("the page's states", () => {
  it("shows placeholder rows, busy, while the first page is read, the filters usable", () => {
    api.listActivityLog.mockReturnValue(new Promise(() => undefined));
    renderScreen();
    expect(
      screen.getByLabelText("Loading activity").getAttribute("aria-busy")
    ).toBe("true");
    expect(screen.getByLabelText("Type")).toBeTruthy();
    expect(screen.queryByText(/shown, newest first/)).toBeNull();
  });

  it("says a first page that failed couldn't be loaded, and tries again", async () => {
    api.listActivityLog.mockRejectedValueOnce(new Error("offline"));
    api.listActivityLog.mockResolvedValueOnce(page([personSave()]));
    renderScreen();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The Activity log couldn’t be loaded.");
    expect(alert.textContent).toContain(
      "Check your connection and try again. Nothing was changed."
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
  });

  it("says a new site has nothing yet", async () => {
    api.listActivityLog.mockResolvedValue(page([]));
    renderScreen();
    expect(
      await screen.findByText("Nothing has happened on this site yet.")
    ).toBeTruthy();
  });

  it("says nothing matches the filters, and clears them", async () => {
    api.listActivityLog.mockResolvedValue(page([]));
    renderScreen("?type=security");
    expect(
      await screen.findByText("Nothing matches these filters.")
    ).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Clear filters" })[0]
    );
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("counts what is shown in a status message, filtered and in the site's zone", async () => {
    api.listActivityLog.mockResolvedValue(
      page([personSave()], { hasNext: true, nextBefore: "c1" })
    );
    renderScreen("?type=content");
    const count = await screen.findByText(/shown, newest first/);
    expect(count.textContent).toBe(
      "1+ shown, newest first · filtered · times in UTC"
    );
    expect(count.closest("[role=status]")).toBeTruthy();
  });

  it("says exactly what rows keep: names, and old → new only for the short list", async () => {
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen();
    const note = await screen.findByText(
      /Rows keep the names of changed fields/
    );
    expect(note.textContent?.replace(/\s+/g, " ")).toBe(
      "Rows keep the names of changed fields, not their values, content or secrets, except old → new for a role’s name and permissions, a few on/off switches and the site name. An entry’s own History holds its versions."
    );
  });

  it("says rows may be missing when a check couldn't be answered, keeping the rows", async () => {
    api.listActivityLog.mockResolvedValue(
      page([personSave()], { incomplete: true })
    );
    renderScreen();
    expect(
      await screen.findByText(
        "Some rows may be missing, because a permission check couldn’t be answered just now."
      )
    ).toBeTruthy();
    expect(screen.getByText("Sara Malik")).toBeTruthy();
  });
});

describe("the site's time zone", () => {
  it("groups days and reads Today in the zone the read gives, whatever General Settings say", async () => {
    // General Settings answer UTC here, as the mock above says: a reader
    // without the settings permission gets no zone from them at all. The
    // zone is neither UTC nor this machine's, so only the read's zone passes.
    api.getActivityLogFilters.mockResolvedValue(
      choices({ timezone: "America/Santiago" })
    );
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen("?date=today");
    const count = await screen.findByText(/shown, newest first/);
    const now = new Date();
    expect(count.textContent).toContain(
      `times in ${zoneLabel("America/Santiago", now)}`
    );
    const [params] = api.listActivityLog.mock.calls[0] as [URLSearchParams];
    expect(params.get("from")).toBe(
      startOfDay(
        dayKeyOf(now, "America/Santiago"),
        "America/Santiago"
      ).toISOString()
    );
  });

  it("uses the reader's own zone where the site sets none", async () => {
    api.getActivityLogFilters.mockResolvedValue(choices({ timezone: null }));
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen();
    const count = await screen.findByText(/shown, newest first/);
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(count.textContent).toContain(
      `times in ${zoneLabel(own, new Date())}`
    );
  });

  it("waits for the zone: no row grouped, and no date read, until it arrives", async () => {
    let answer: (value: ReturnType<typeof choices>) => void = () => undefined;
    api.getActivityLogFilters.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen("?date=7d");
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(api.listActivityLog).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Loading activity")).toBeTruthy();
    expect(screen.queryByText("Sara Malik")).toBeNull();
    await act(async () => answer(choices({ timezone: "Asia/Karachi" })));
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
    expect(api.listActivityLog).toHaveBeenCalledTimes(1);
  });

  it("reads a list without a date filter meanwhile, and draws it only once the zone arrives", async () => {
    let answer: (value: ReturnType<typeof choices>) => void = () => undefined;
    api.getActivityLogFilters.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen();
    await waitFor(() => expect(api.listActivityLog).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(screen.queryByText("Sara Malik")).toBeNull();
    expect(screen.getByLabelText("Loading activity")).toBeTruthy();
    await act(async () => answer(choices({ timezone: "Asia/Karachi" })));
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
    // The zone arriving doesn't read the list again.
    expect(api.listActivityLog).toHaveBeenCalledTimes(1);
  });

  it("says the page couldn't be loaded when the zone can't be read, and tries both again", async () => {
    api.getActivityLogFilters
      .mockReset()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(choices());
    api.listActivityLog.mockResolvedValue(page([personSave()]));
    renderScreen();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Sara Malik")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
  });
});

describe("while AI is turned off for the site", () => {
  /** The choices the read offers while AI is off: no Agents, and no agent filter. */
  function offeredWithAIOff() {
    const { agents: _a, doors: _d, plugins: _p, ...rest } = choices();
    return {
      ...rest,
      sources: rest.sources.filter(source => source.id !== "agents"),
    };
  }

  /** The Source choices a reader can pick, the ones drawn disabled left out. */
  async function pickableSources(): Promise<string[]> {
    await userEvent.click(screen.getByLabelText("Source"));
    const options = await screen.findAllByRole("option");
    const pickable = options
      .filter(option => option.getAttribute("aria-disabled") !== "true")
      .map(option => option.textContent ?? "");
    await userEvent.keyboard("{Escape}");
    return pickable;
  }

  it("still lists agents' past rows, and offers no Agents and no People and agents", async () => {
    api.getActivityLogFilters.mockResolvedValue(offeredWithAIOff());
    api.listActivityLog.mockResolvedValue(page([agentPublish()]));
    renderScreen();
    // The agent's past row, in its own wording.
    expect(await screen.findByText("Docs Agent")).toBeTruthy();
    const offered = await pickableSources();
    // The positive control: the Source choices are open, People among them.
    expect(offered).toContain("People");
    expect(offered).not.toContain("Agents");
    expect(offered).not.toContain("People and agents");
  });

  it("can't reach the Agents box, even from an old link that names an agent", async () => {
    // The positive control: with AI on, the same link opens the box.
    api.getActivityLogFilters.mockResolvedValue(choices());
    api.listActivityLog.mockResolvedValue(page([agentPublish()]));
    const on = renderScreen("?source=agents&agent=Docs%20Agent");
    expect(await screen.findByRole("group", { name: "Agents" })).toBeTruthy();
    on.unmount();

    api.getActivityLogFilters.mockResolvedValue(offeredWithAIOff());
    renderScreen("?source=agents&agent=Docs%20Agent");
    expect(await screen.findByText("Docs Agent")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Agents" })).toBeNull();
    const offered = await pickableSources();
    expect(offered).not.toContain("Agents");
    expect(offered).not.toContain("People and agents");
  });
});

describe("coming back to the page", () => {
  it("reads the list again after an edit elsewhere, within the admin's cache time", async () => {
    // The admin's own cache settings: rows are fresh for five minutes.
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: QUERY_STALE_TIME,
          gcTime: QUERY_GC_TIME,
          refetchOnWindowFocus: false,
        },
      },
    });
    const show = () =>
      render(
        <QueryClientProvider client={client}>
          <ActivityLogScreen />
        </QueryClientProvider>
      );
    api.listActivityLog
      .mockResolvedValueOnce(page([personSave()]))
      .mockResolvedValueOnce(
        page([
          personSave({
            id: "activity:after-edit",
            target: {
              kind: "entry",
              slug: "posts",
              id: "post-9",
              label: "Edited just now",
              exists: true,
            },
          }),
          personSave(),
        ])
      );
    const first = show();
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
    // The reader leaves to edit an entry, and comes back.
    first.unmount();
    show();
    expect(await screen.findByText("“Edited just now”")).toBeTruthy();
    expect(api.listActivityLog).toHaveBeenCalledTimes(2);
  });
});

describe("the page's clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves Today on at the site's midnight while the page stays open, and a custom range with it", async () => {
    // Only the clock and the minute tick are faked; the reads still settle.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    // 23:59 on 7 Dec in Santiago, three hours behind UTC in December.
    vi.setSystemTime(new Date("2026-12-08T02:59:00.000Z"));
    api.getActivityLogFilters.mockResolvedValue(
      choices({ timezone: "America/Santiago" })
    );
    api.listActivityLog.mockResolvedValue(
      page([personSave({ at: "2026-12-08T01:00:00.000Z" })])
    );
    renderScreen();
    expect(await screen.findByText("Today, 7 Dec")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(await screen.findByText("Yesterday, 7 Dec")).toBeTruthy();
    expect(screen.queryByText("Today, 7 Dec")).toBeNull();
    await userEvent.click(screen.getByLabelText("Date"));
    await userEvent.click(
      screen.getByRole("option", { name: "Custom range…" })
    );
    await waitFor(() =>
      expect(window.location.search).toBe("?from=2026-12-02&to=2026-12-08")
    );
  });
});

describe("a page with more behind it", () => {
  it("reads on past an empty first page, then says the rest isn't checked yet, never that it's empty", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c1" }))
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c2" }))
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c3" }));
    renderScreen();
    expect(
      await screen.findByText(
        "Nothing you can see in the newest part of the log."
      )
    ).toBeTruthy();
    expect(api.listActivityLog).toHaveBeenCalledTimes(3);
    const befores = api.listActivityLog.mock.calls.map(([params]) =>
      (params as URLSearchParams).get("before")
    );
    expect(befores).toEqual([null, "c1", "c2"]);
    expect(
      screen.queryByText("Nothing has happened on this site yet.")
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("shows the rows a read on found", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c1" }))
      .mockResolvedValueOnce(page([personSave()], { hasNext: false }));
    renderScreen();
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
  });

  it("loads more under the first page's own filters, says what it found, and keeps focus", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c1" })
      )
      .mockResolvedValueOnce(
        page([personSave(), personSave()], { hasNext: true, nextBefore: "c2" })
      );
    renderScreen("?date=7d");
    const more = await screen.findByRole("button", { name: "Load more" });
    more.focus();
    await act(async () => fireEvent.click(more));
    expect(await screen.findByText("2 older rows loaded")).toBeTruthy();
    const [first, second] = api.listActivityLog.mock.calls.map(
      ([params]) => params as URLSearchParams
    );
    expect(second.get("before")).toBe("c1");
    expect(second.get("from")).toBe(first.get("from"));
    expect(document.activeElement?.textContent).toBe("Load more");
  });

  it("gives way to the end of the list, focus on the first row it loaded", async () => {
    const later = signIn({ id: "security:later" });
    api.listActivityLog
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c1" })
      )
      .mockResolvedValueOnce(page([later], { hasNext: false }));
    renderScreen();
    await act(async () =>
      fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    );
    expect(
      await screen.findByText("That’s everything kept for these filters.")
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-details-for")).toBe(
        "security:later"
      )
    );
  });

  it("says a failed Load more failed, never that there's nothing more, and tries again", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c1" })
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        page([signIn({ id: "security:later" })], { hasNext: false })
      );
    renderScreen();
    await act(async () =>
      fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    );
    expect(
      await screen.findByText(
        "Couldn’t load more rows. What loaded before is still here."
      )
    ).toBeTruthy();
    expect(await screen.findByText("Couldn’t load more rows.")).toBeTruthy();
    expect(screen.queryByText(/everything kept/)).toBeNull();
    expect(screen.getByText("Sara Malik")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    const line = screen.getByText(
      "Couldn’t load more rows. What loaded before is still here."
    ).parentElement as HTMLElement;
    await act(async () =>
      fireEvent.click(
        Array.from(line.querySelectorAll("button")).find(
          button => button.textContent === "Try again"
        ) as HTMLElement
      )
    );
    expect(await screen.findByText("1 older row loaded")).toBeTruthy();
    expect(
      screen.queryByText(
        "Couldn’t load more rows. What loaded before is still here."
      )
    ).toBeNull();
  });

  it("ignores a Load more whose filters changed while it ran", async () => {
    let finish: (value: ActivityLogPage) => void = () => undefined;
    api.listActivityLog
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c1" })
      )
      .mockReturnValueOnce(
        new Promise<ActivityLogPage>(resolve => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(
        page([signIn({ id: "security:a" }), signIn({ id: "security:b" })])
      );
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    act(() => {
      window.history.replaceState(null, "", "?type=security");
    });
    await waitFor(() =>
      expect(
        document.querySelector('[data-details-for="security:b"]')
      ).toBeTruthy()
    );
    await act(async () => {
      finish(page([personSave(), personSave()], { hasNext: false }));
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(screen.queryByText(/older rows? loaded/)).toBeNull();
    expect(document.activeElement?.hasAttribute("data-details-for")).toBe(
      false
    );
  });

  it("moves focus to the Load more a load drew, when rows replace the empty panel", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c1" }))
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c2" }))
      .mockResolvedValueOnce(page([], { hasNext: true, nextBefore: "c3" }))
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c4" })
      );
    renderScreen();
    const first = await screen.findByRole("button", { name: "Load more" });
    first.focus();
    await act(async () => fireEvent.click(first));
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute("data-load-more")).toBe(true)
    );
    expect(document.activeElement).not.toBe(first);
  });

  it("moves focus to the end of the list when the last page was empty", async () => {
    api.listActivityLog
      .mockResolvedValueOnce(
        page([personSave()], { hasNext: true, nextBefore: "c1" })
      )
      .mockResolvedValueOnce(page([], { hasNext: false }));
    renderScreen();
    await act(async () =>
      fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    );
    await waitFor(() =>
      expect(document.activeElement?.hasAttribute("data-list-end")).toBe(true)
    );
    expect(document.activeElement?.textContent).toBe(
      "That’s everything kept for these filters."
    );
  });
});

describe("the status messages", () => {
  it("are mounted from the first paint and keep their node, only their words changing", async () => {
    let finish: (value: ActivityLogPage) => void = () => undefined;
    api.listActivityLog.mockReturnValueOnce(
      new Promise<ActivityLogPage>(resolve => {
        finish = resolve;
      })
    );
    renderScreen();
    const count = screen.getByTestId("activity-count");
    expect(count.getAttribute("role")).toBe("status");
    expect(count.textContent).toBe("");
    const before = screen.getAllByRole("status");
    await act(async () => {
      finish(page([personSave()], { incomplete: true }));
    });
    await screen.findByText("Sara Malik");
    expect(screen.getByTestId("activity-count")).toBe(count);
    expect(count.textContent).toBe("1 shown, newest first · times in UTC");
    const missing = screen.getByText(
      "Some rows may be missing, because a permission check couldn’t be answered just now."
    );
    expect(before).toContain(missing);
  });
});

describe("a filter the read refused", () => {
  it("drops the parameter it names, once, and says so", async () => {
    api.listActivityLog
      .mockRejectedValueOnce(refusal("who"))
      .mockResolvedValueOnce(page([personSave()]));
    renderScreen("?who=user:gone&type=content");
    expect(
      await screen.findByText(
        "A filter in this address wasn’t recognized, so it was left out."
      )
    ).toBeTruthy();
    expect(window.location.search).toBe("?type=content");
    expect(await screen.findByText("Sara Malik")).toBeTruthy();
  });

  it("clears what it said with the reader's next change", async () => {
    api.listActivityLog
      .mockRejectedValueOnce(refusal("who"))
      .mockResolvedValueOnce(page([personSave()]))
      .mockResolvedValueOnce(page([signIn()]));
    renderScreen("?who=user:gone&type=content");
    const words =
      "A filter in this address wasn’t recognized, so it was left out.";
    expect(await screen.findByText(words)).toBeTruthy();
    act(() => {
      window.history.replaceState(null, "", "?type=security");
    });
    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  });

  it("shows the list loading, not failed, while it reads without the refused filter", async () => {
    api.listActivityLog
      .mockRejectedValueOnce(refusal("who"))
      .mockReturnValueOnce(new Promise(() => undefined));
    // Any error drawn, even for one paint, is caught as it is added.
    let alerted = false;
    const watch = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches("[role=alert]") || node.querySelector("[role=alert]"))
          ) {
            alerted = true;
          }
        }
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    renderScreen("?who=user:gone&type=content");
    await waitFor(() => expect(window.location.search).toBe("?type=content"));
    expect(screen.getByLabelText("Loading activity")).toBeTruthy();
    watch.disconnect();
    expect(alerted).toBe(false);
  });

  it("shows a second refusal as the error it is", async () => {
    api.listActivityLog
      .mockRejectedValueOnce(refusal("who"))
      .mockRejectedValueOnce(refusal("type"));
    renderScreen("?who=user:gone&type=content");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(window.location.search).toBe("?type=content");
  });

  it("drops the agent filter when AI is off, and says why", async () => {
    api.listActivityLog
      .mockRejectedValueOnce(refusal("source", "AI_OFF"))
      .mockResolvedValueOnce(page([]));
    renderScreen("?source=agents&agent=Cursor");
    expect(
      await screen.findByText(
        "AI is turned off for this site, so the agent filter isn’t available."
      )
    ).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});

describe("a translated change", () => {
  it("links to the translation it changed", async () => {
    api.listActivityLog.mockResolvedValue(page([personSave({ locale: "fr" })]));
    renderScreen();
    const link = await screen.findByRole("link", {
      name: "“Spring menu launch”",
    });
    expect(link.getAttribute("href")).toBe(
      "/admin/collections/posts/post-1?locale=fr"
    );
  });
});

describe("a row's details", () => {
  it("opens from the address, reading a row the pages don't hold", async () => {
    api.listActivityLog.mockResolvedValue(page([]));
    api.getActivityLogRow.mockResolvedValue(signIn());
    renderScreen("?row=security:sign-1");
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("81.2.69.160"));
    expect(api.getActivityLogRow).toHaveBeenCalledWith("security:sign-1");
  });

  it("says a row it can't read isn't available", async () => {
    api.listActivityLog.mockResolvedValue(page([]));
    api.getActivityLogRow.mockRejectedValue(
      Object.assign(new Error("Not found"), { status: 404 })
    );
    renderScreen("?row=activity:gone");
    expect(
      await screen.findByText(
        "This row isn’t available. It may be older than the log keeps, or not one you can see."
      )
    ).toBeTruthy();
  });

  it("opens with a history entry of its own, and filters to an agent's session from it", async () => {
    const agent = item({
      actor: {
        kind: "agent",
        variant: "named",
        source: "agents",
        words: "Docs Agent, for Sara Malik",
        person: { id: "u-sara", name: "Sara Malik" },
        agent: {
          name: "Docs Agent",
          door: "command",
          session: "s-9",
          approvedVia: null,
          decision: null,
        },
      },
    });
    api.listActivityLog.mockResolvedValue(page([agent]));
    renderScreen();
    const before = window.history.length;
    fireEvent.click(
      await screen.findByRole("button", { name: /^Details: Docs Agent saved/ })
    );
    expect(window.history.length).toBe(before + 1);
    expect(new URLSearchParams(window.location.search).get("row")).toBe(
      agent.id
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Show this session" })
    );
    await waitFor(() =>
      expect(window.location.search).toBe("?source=agents&session=s-9")
    );
  });
});
