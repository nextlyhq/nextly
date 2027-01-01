/**
 * The release list as a rendered screen: its tabs and their counts, what it
 * asks the server for, what a row says, its empty states, the single-document
 * filter and the row menu.
 *
 * The data hooks are stubbed, so what is under test is the screen's own
 * decisions: which question it sends, and how it lays out the answer. The
 * server's rule for which tab a release is in is tested where it lives.
 *
 * @module components/features/releases/__tests__/ReleaseList.test
 */
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";

const mocks = vi.hoisted(() => ({
  listPage: vi.fn(),
  tabCounts: vi.fn(),
  readiness: vi.fn(),
  refetchCounts: vi.fn(),
  usersRead: vi.fn(),
  refetchList: vi.fn(),
  navigateTo: vi.fn(),
  setSearchParams: vi.fn(),
  searchParams: {} as Record<string, string>,
  can: vi.fn(),
}));

const idleMutation = {
  mutate: vi.fn(),
  reset: vi.fn(),
  isPending: false,
  isError: false,
  error: null,
};

vi.mock("@admin/hooks/queries/useReleases", () => ({
  useReleaseListPage: (...args: unknown[]) => mocks.listPage(...args),
  useReleaseTabCounts: (...args: unknown[]) => mocks.tabCounts(...args),
  useReleasesReadiness: (ids: readonly string[], listReadAt: number) =>
    mocks.readiness(ids, listReadAt),
  useReleaseBlockers: () => ({ data: { items: [] }, isFetching: false }),
  useScheduleRelease: () => idleMutation,
  useCancelRelease: () => idleMutation,
  usePublishReleaseNow: () => idleMutation,
  useDeleteRelease: () => idleMutation,
}));
// Every users read the admin can make, watched: the table must make none.
vi.mock("@admin/services/userApi", () => ({
  getUserById: mocks.usersRead,
  fetchUsers: mocks.usersRead,
  userApi: { getUserById: mocks.usersRead, fetchUsers: mocks.usersRead },
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "u-me", name: "Mobeen Abdullah", email: "m@example.com" },
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (permission: string) => mocks.can(permission),
}));
vi.mock("@admin/hooks/useSearchParams", () => ({
  useSearchParams: () => mocks.searchParams,
}));
vi.mock("@admin/lib/navigation", () => ({
  navigateTo: mocks.navigateTo,
  setSearchParams: mocks.setSearchParams,
}));
// The reader is in New York, whatever zone the machine running this is in.
vi.mock("../release-timezone", async importOriginal => ({
  ...(await importOriginal<typeof import("../release-timezone")>()),
  readerZone: () => "America/New_York",
}));

import {
  useReleaseZoneChoice,
  type ReleaseZoneChoice,
} from "../release-calendar-zones";
import { ReleaseList } from "../ReleaseList";

/**
 * The list as the Releases page holds it: the page keeps "Hide single
 * documents", so the switch outlives the list while another view is shown.
 */
function ListOnPage({
  zoneChoice,
  ...props
}: {
  onCreate?: () => void;
  /** A fixed choice from the page, in place of one that follows the control. */
  zoneChoice?: ReleaseZoneChoice;
}) {
  const [hideSingles, setHideSingles] = useState(false);
  const own = useReleaseZoneChoice();
  return (
    <ReleaseList
      {...props}
      hideSingles={hideSingles}
      onHideSinglesChange={setHideSingles}
      zoneChoice={zoneChoice ?? own}
    />
  );
}

/** Choose `zone` in the zone control above the list. */
async function chooseZone(search: string, name: RegExp) {
  await userEvent.click(screen.getByRole("button", { name: /^Times in/ }));
  await userEvent.type(
    await screen.findByPlaceholderText("Search time zones"),
    search
  );
  await userEvent.click(await screen.findByRole("option", { name }));
}

const NO_CAPABILITIES = {
  schedule: false,
  cancel: false,
  addMember: false,
  removeMember: false,
  publishNow: false,
  update: false,
  delete: false,
};

function release(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    title: "Spring launch",
    description: "Homepage, pricing page and three launch posts",
    // 07:00 on 17 October in Karachi, 22:00 the evening before in New York.
    scheduledAt: "2026-10-17T02:00:00.000Z",
    timezone: "Asia/Karachi",
    state: "scheduled",
    kind: "release",
    publishedAt: null,
    createdBy: "u-me",
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
    can: NO_CAPABILITIES,
    memberCounts: { total: 6, goLive: 5, comeDown: 1 },
    ...over,
  };
}

function page(items: unknown[], total = items.length, readAt = 1) {
  return {
    dataUpdatedAt: readAt,
    data: { items, meta: { total, hasNext: false } },
    isPending: false,
    isError: false,
    isFetching: false,
  };
}

function counts(
  over: Partial<Record<"upcoming" | "attention" | "drafts" | "done", number>>
) {
  return {
    counts: { upcoming: 0, attention: 0, drafts: 0, done: 0, ...over },
    isPending: false,
    isError: false,
  };
}

/** The page's readiness read, answering each id asked with these problems. */
function readinessAnswering(
  entry: (releaseId: string) => Record<string, unknown>
) {
  return (ids: readonly string[]) => ({
    isError: false,
    data: { items: ids.map(entry) },
  });
}

const ONE_DOCUMENT_TO_FIX = (releaseId: string) => ({
  releaseId,
  checked: true,
  // One document with two problems is one document to fix.
  hard: [{ memberId: "m2" }, { memberId: "m2" }],
  soft: [],
});

/** The desktop table; the narrow card view renders the same rows beside it. */
function table() {
  return within(screen.getByRole("table"));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchParams = {};
  mocks.can.mockReturnValue(true);
  mocks.listPage.mockReturnValue(page([release()]));
  mocks.tabCounts.mockReturnValue(
    counts({ upcoming: 3, attention: 1, drafts: 2, done: 12 })
  );
  mocks.readiness.mockImplementation(readinessAnswering(ONE_DOCUMENT_TO_FIX));
});

describe("the release list's tabs", () => {
  it("shows the four tabs, each with its count", () => {
    render(<ListOnPage />);
    expect(screen.getByRole("tab", { name: "Upcoming, 3" })).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Needs attention, 1" })
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Drafts, 2" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Done, 12" })).toBeTruthy();
  });

  it("names each tab with words that hold what it shows", () => {
    render(<ListOnPage />);
    // A tab's spoken name must contain its visible words, in order (WCAG
    // 2.5.3), so a person saying what they see reaches it. Read as axe reads
    // them: words only, and anything in brackets in the name set aside, as
    // a reader may not say it.
    const words = (text: string | null, name = false) =>
      (name ? (text ?? "").replace(/\([^()]*\)/g, " ") : (text ?? ""))
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .toLowerCase();
    for (const tab of screen.getAllByRole("tab")) {
      expect(words(tab.getAttribute("aria-label"), true)).toContain(
        words(tab.textContent)
      );
    }
  });

  it("opens on Upcoming and asks for its first page of twenty", () => {
    render(<ListOnPage />);
    expect(
      screen
        .getByRole("tab", { name: "Upcoming, 3" })
        .getAttribute("aria-selected")
    ).toBe("true");
    expect(mocks.listPage).toHaveBeenLastCalledWith({
      tab: "upcoming",
      page: 1,
      limit: 25,
    });
  });

  it("opens the tab the address names, narrowed to the part it names", () => {
    mocks.searchParams = { tab: "attention", reason: "overdue" };
    render(<ListOnPage />);
    expect(mocks.listPage).toHaveBeenLastCalledWith({
      tab: "attention",
      page: 1,
      limit: 25,
      reason: "overdue",
    });
    expect(screen.getByText(/Showing only overdue releases/)).toBeTruthy();
  });

  it("ignores a reason carried onto a tab that has no parts", () => {
    mocks.searchParams = { tab: "drafts", reason: "overdue" };
    render(<ListOnPage />);
    expect(mocks.listPage).toHaveBeenLastCalledWith({
      tab: "drafts",
      page: 1,
      limit: 25,
    });
  });

  it("moves to another tab through the address, dropping the narrowing", async () => {
    const user = userEvent.setup();
    render(<ListOnPage />);
    await user.click(screen.getByRole("tab", { name: "Drafts, 2" }));
    expect(mocks.setSearchParams).toHaveBeenCalledWith({
      tab: "drafts",
      reason: null,
    });
  });
});

describe("a release's row", () => {
  it("says when it runs in the reader's zone, and as scheduled where that differs", () => {
    render(<ListOnPage />);
    const row = table();
    expect(row.getByText(/Fri, Oct 16, 2026 10:00\sPM/)).toBeTruthy();
    expect(row.getByText(/your time/)).toBeTruthy();
    expect(
      row.getByText(/Sat, Oct 17, 2026 7:00\sAM Asia\/Karachi/)
    ).toBeTruthy();
  });

  it("names the zone its times are in above the list, starting at the reader's own", () => {
    render(<ListOnPage />);
    expect(
      screen.getByRole("button", { name: /^Times in/ })
    ).toHaveAccessibleName(/^Times in America\/New York \(your time zone\)/);
  });

  it("reads every time in the zone chosen above it, with the release's own zone only where it differs", async () => {
    render(<ListOnPage />);
    // In the zone it was scheduled in, the one time is the scheduled one.
    await chooseZone("Karachi", /Asia\/Karachi/);
    let row = table();
    expect(row.getByText(/Sat, Oct 17, 2026 7:00\sAM/)).toBeTruthy();
    expect(row.queryByText(/as scheduled/)).toBeNull();
    expect(row.queryByText(/your time/)).toBeNull();

    // In a third zone, the time is read there and named, and the release's
    // own zone stands beside it; "your time" would no longer be true.
    await chooseZone("London", /Europe\/London/);
    row = table();
    expect(row.getByText(/Sat, Oct 17, 2026 3:00\sAM/)).toBeTruthy();
    expect(row.getByText(/Europe\/London/)).toBeTruthy();
    expect(row.getByText(/7:00\sAM Asia\/Karachi/)).toBeTruthy();
    expect(row.queryByText(/your time/)).toBeNull();
  });

  it("is read in the zone the page hands it, and hands a change back rather than keeping its own", async () => {
    const onChange = vi.fn();
    render(
      <ListOnPage
        zoneChoice={{
          zone: "Asia/Karachi",
          reader: "America/New_York",
          onChange,
        }}
      />
    );
    expect(table().getByText(/Sat, Oct 17, 2026 7:00\sAM/)).toBeTruthy();
    await chooseZone("London", /Europe\/London/);
    expect(onChange).toHaveBeenCalledWith("Europe/London");
    // The page decides: until it hands the new zone back, the list stays.
    expect(
      screen.getByRole("button", { name: /^Times in/ })
    ).toHaveAccessibleName(/^Times in Asia\/Karachi/);
    expect(table().getByText(/Sat, Oct 17, 2026 7:00\sAM/)).toBeTruthy();
  });

  it("says what it does, how many documents are ready, its state and its owner", () => {
    render(<ListOnPage />);
    const row = table();
    expect(row.getByText(/6 documents/)).toBeTruthy();
    expect(row.getByText(/5 go live, 1 comes down/)).toBeTruthy();
    // One document with two problems is one document to fix.
    expect(row.getByText("5 of 6 ready")).toBeTruthy();
    expect(row.getByText("1 needs a fix")).toBeTruthy();
    // In the text red, which holds 4.5:1 on the row in both themes; the
    // brighter red is for fills and marks, and as small text it falls short.
    expect(row.getByText("1 needs a fix")).toHaveClass("text-danger-text");
    expect(row.getByText("1 needs a fix")).not.toHaveClass("text-destructive");
    expect(row.getByText("Scheduled")).toBeTruthy();
    expect(row.getByText("You")).toBeTruthy();
  });

  it("calls a scheduled release in Needs attention overdue, and a blocked one stopped", () => {
    mocks.searchParams = { tab: "attention" };
    mocks.listPage.mockReturnValue(
      page([
        release({ id: "a", title: "Late one" }),
        release({ id: "b", title: "Stuck one", state: "blocked" }),
      ])
    );
    render(<ListOnPage />);
    expect(table().getByText("Overdue")).toBeTruthy();
    expect(table().getByText("Stopped")).toBeTruthy();
  });

  it("describes a release that only takes documents down", () => {
    mocks.listPage.mockReturnValue(
      page([release({ memberCounts: { total: 2, goLive: 0, comeDown: 2 } })])
    );
    mocks.readiness.mockImplementation(
      readinessAnswering(releaseId => ({
        releaseId,
        checked: true,
        hard: [],
        soft: [],
      }))
    );
    render(<ListOnPage />);
    expect(table().getByText(/come down/)).toBeTruthy();
    expect(table().getByText(/2 documents/)).toBeTruthy();
    expect(table().queryByText(/go live/)).toBeNull();
    expect(table().getByText("All 2 ready")).toBeTruthy();
  });

  it("marks a single-document release", () => {
    mocks.listPage.mockReturnValue(
      page([release({ kind: "single", title: "Pricing page" })])
    );
    render(<ListOnPage />);
    expect(table().getByText("Single document")).toBeTruthy();
    // The row's link holds the title and the mark; a screen reader must
    // hear them as two words, not one run together.
    expect(
      table().getByRole("link", { name: /^Pricing page Single document\b/ })
    ).toBeTruthy();
  });

  it("sends the reader to a release the page's read left unchecked", () => {
    mocks.readiness.mockImplementation(
      readinessAnswering(releaseId => ({
        releaseId,
        checked: false,
        reason: "over-member-limit",
      }))
    );
    render(<ListOnPage />);
    expect(table().getByText("Open to check")).toBeTruthy();
  });

  it("asks the readiness of the whole page in one read, for the rows with documents", () => {
    mocks.listPage.mockReturnValue(
      page([
        release({ id: "r1" }),
        release({
          id: "r2",
          title: "Empty one",
          memberCounts: { total: 0, goLive: 0, comeDown: 0 },
        }),
        release({ id: "r3", title: "Third" }),
      ])
    );
    render(<ListOnPage />);
    // Every render asks the same one question; never one per row.
    for (const [ids] of mocks.readiness.mock.calls) {
      expect(ids).toEqual(["r1", "r3"]);
    }
    expect(table().getAllByText("5 of 6 ready")).toHaveLength(2);
    expect(table().getByText("No documents yet")).toBeTruthy();
  });

  it("does not ask a finished release whether it is ready", () => {
    mocks.searchParams = { tab: "done" };
    mocks.listPage.mockReturnValue(
      page([
        release({
          state: "published",
          publishedAt: "2026-10-10T09:00:00.000Z",
        }),
      ])
    );
    render(<ListOnPage />);
    expect(table().getByText(/5 went live, 1 came down/)).toBeTruthy();
    expect(mocks.readiness).toHaveBeenLastCalledWith([], expect.any(Number));
  });

  it("names other people's releases from the list itself, with no users request", () => {
    mocks.listPage.mockReturnValue(
      page([
        release({
          id: "a",
          createdBy: "u-aqib",
          owner: { id: "u-aqib", name: "Aqib Qureshi" },
        }),
        release({
          id: "b",
          title: "Old one",
          createdBy: "u-sara",
          owner: { id: "u-sara", name: "Sara Malik" },
        }),
      ])
    );
    render(<ListOnPage />);
    expect(table().getByText("Aqib Qureshi")).toBeTruthy();
    expect(table().getByText("Sara Malik")).toBeTruthy();
    expect(mocks.usersRead).not.toHaveBeenCalled();
  });

  it("labels an owner who is gone as unavailable", () => {
    mocks.listPage.mockReturnValue(
      page([release({ createdBy: "u-gone", owner: null })])
    );
    render(<ListOnPage />);
    expect(table().getByText("Owner unavailable")).toBeTruthy();
    expect(mocks.usersRead).not.toHaveBeenCalled();
  });
});

describe("the row menu", () => {
  it("offers only what the server says this reader may do", async () => {
    const user = userEvent.setup();
    mocks.listPage.mockReturnValue(
      page([
        release({
          state: "draft",
          scheduledAt: null,
          can: {
            ...NO_CAPABILITIES,
            schedule: true,
            cancel: true,
            delete: true,
          },
        }),
      ])
    );
    render(<ListOnPage />);
    // Named for the release it acts on.
    await user.click(
      table().getByRole("button", { name: "Actions for Spring launch" })
    );
    expect(await screen.findByText("Schedule…")).toBeTruthy();
    expect(screen.getByText("Delete…")).toBeTruthy();
    // A draft that may be deleted is not also offered a discard.
    expect(screen.queryByText("Discard…")).toBeNull();
    expect(screen.queryByText("Publish now…")).toBeNull();
  });
  it("names each action for a scheduled release", async () => {
    const user = userEvent.setup();
    mocks.listPage.mockReturnValue(
      page([
        release({
          can: {
            ...NO_CAPABILITIES,
            schedule: true,
            publishNow: true,
            cancel: true,
          },
        }),
      ])
    );
    render(<ListOnPage />);
    await user.click(table().getByRole("button", { name: /^Actions for / }));
    expect(await screen.findByText("Reschedule…")).toBeTruthy();
    expect(screen.getByText("Publish now…")).toBeTruthy();
    expect(screen.getByText("Cancel release…")).toBeTruthy();
    expect(screen.queryByText("Delete…")).toBeNull();
  });

  it("offers a draft that may not be deleted a discard instead", async () => {
    const user = userEvent.setup();
    mocks.listPage.mockReturnValue(
      page([
        release({
          state: "draft",
          scheduledAt: null,
          can: { ...NO_CAPABILITIES, cancel: true },
        }),
      ])
    );
    render(<ListOnPage />);
    await user.click(table().getByRole("button", { name: /^Actions for / }));
    expect(await screen.findByText("Discard…")).toBeTruthy();
    expect(screen.getByText("Open")).toBeTruthy();
  });
});

describe("the list's empty states", () => {
  it.each([
    ["upcoming", "Nothing is scheduled"],
    ["attention", "Nothing needs attention"],
    ["drafts", "No drafts"],
    ["done", "Nothing has run yet"],
  ])("says what the %s tab holds when it is empty", (tab, title) => {
    mocks.searchParams = { tab };
    mocks.listPage.mockReturnValue(page([]));
    render(<ListOnPage />);
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("offers the drafts from an empty Upcoming when there are some to schedule", async () => {
    const user = userEvent.setup();
    mocks.listPage.mockReturnValue(page([]));
    render(<ListOnPage />);
    await user.click(screen.getByRole("button", { name: "View drafts" }));
    expect(mocks.setSearchParams).toHaveBeenCalledWith({
      tab: "drafts",
      reason: null,
    });
  });

  it("explains what a release is when there are none at all", () => {
    const onCreate = vi.fn();
    mocks.listPage.mockReturnValue(page([]));
    mocks.tabCounts.mockReturnValue(counts({}));
    render(<ListOnPage onCreate={onCreate} />);
    expect(
      screen.getByRole("heading", { name: "Plan your first release" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /New release/ })).toBeTruthy();
    // Nothing to search or filter yet.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("a read that failed", () => {
  const failedCounts = () => ({
    counts: {
      upcoming: undefined,
      attention: undefined,
      drafts: undefined,
      done: undefined,
    },
    isPending: false,
    isError: true,
    refetch: mocks.refetchCounts,
  });

  it("shows the error with a retry on Needs attention, never 'Nothing needs attention'", async () => {
    const user = userEvent.setup();
    mocks.searchParams = { tab: "attention" };
    mocks.tabCounts.mockReturnValue(failedCounts());
    mocks.listPage.mockReturnValue({ ...page([]), refetch: mocks.refetchList });
    render(<ListOnPage />);
    expect(
      screen.queryByRole("heading", { name: "Nothing needs attention" })
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Plan your first release" })
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: /Try Again/ }));
    expect(mocks.refetchCounts).toHaveBeenCalled();
    expect(mocks.refetchList).toHaveBeenCalled();
  });

  it("keeps the rows a successful list read returned, with their controls", () => {
    mocks.searchParams = { tab: "attention" };
    mocks.tabCounts.mockReturnValue(failedCounts());
    mocks.listPage.mockReturnValue(page([release({ title: "Late one" })]));
    render(<ListOnPage />);
    expect(table().getByText("Late one")).toBeTruthy();
    expect(
      screen.getByPlaceholderText("Search by title or description")
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Hide single documents" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try Again/ })).toBeTruthy();
  });

  it("shows the error with a retry when the list read itself failed", () => {
    mocks.listPage.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      isFetching: false,
      refetch: mocks.refetchList,
    });
    render(<ListOnPage />);
    expect(screen.getByRole("button", { name: /Try Again/ })).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Nothing is scheduled" })
    ).toBeNull();
  });
});

describe("readiness while the page stays open", () => {
  it("asks again when the list polls, and shows a release that stopped being ready", () => {
    mocks.readiness.mockImplementation(
      readinessAnswering(releaseId => ({
        releaseId,
        checked: true,
        hard: [],
        soft: [],
      }))
    );
    mocks.listPage.mockReturnValue(page([release()], 1, 1000));
    const { rerender } = render(<ListOnPage />);
    expect(table().getByText("All 6 ready")).toBeTruthy();

    // The list polls and comes back with the same release; meanwhile one of
    // its documents lost a required field.
    mocks.readiness.mockImplementation(readinessAnswering(ONE_DOCUMENT_TO_FIX));
    mocks.listPage.mockReturnValue(page([release()], 1, 2000));
    rerender(<ListOnPage />);
    expect(mocks.readiness).toHaveBeenLastCalledWith(["r1"], 2000);
    expect(table().getByText("1 needs a fix")).toBeTruthy();
  });
});

describe("the open tab and its count", () => {
  it("reads the page again when the open tab's own count changes", () => {
    mocks.searchParams = { tab: "attention" };
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 3, attention: 0, drafts: 2, done: 12 })
    );
    mocks.listPage.mockReturnValue({ ...page([]), refetch: mocks.refetchList });
    const { rerender } = render(<ListOnPage />);
    expect(
      screen.getByRole("heading", { name: "Nothing needs attention" })
    ).toBeTruthy();
    expect(mocks.refetchList).not.toHaveBeenCalled();

    // A release turned overdue: the counts poll first and see it.
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 2, attention: 1, drafts: 2, done: 12 })
    );
    rerender(<ListOnPage />);
    expect(mocks.refetchList).toHaveBeenCalledTimes(1);

    // The page's own read then lists it.
    mocks.listPage.mockReturnValue({
      ...page([release({ title: "Late one" })]),
      refetch: mocks.refetchList,
    });
    rerender(<ListOnPage />);
    expect(table().getByText("Late one")).toBeTruthy();
  });

  it("does not read the page again for another tab's count, or an unchanged one", () => {
    mocks.listPage.mockReturnValue({
      ...page([release()]),
      refetch: mocks.refetchList,
    });
    const { rerender } = render(<ListOnPage />);
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 3, attention: 5, drafts: 2, done: 13 })
    );
    rerender(<ListOnPage />);
    rerender(<ListOnPage />);
    expect(mocks.refetchList).not.toHaveBeenCalled();
  });
});

describe("paging when a tab shrinks", () => {
  // 25 rows through jsdom and userEvent: over the default 10s whenever the
  // suite runs under the pre-push hook's worker cap, which it failed four
  // pushes in a row on while passing every solo run.
  it("moves back to the last page when the only row on a later page goes", async () => {
    const user = userEvent.setup();
    // The pager reads the server's total, not the rows it is handed, so one
    // row stands for a full first page: rendering 25 rows made this the
    // slowest test in the suite while testing nothing more.
    const rows = [release({ id: "r0", title: "Release 0" })];
    let total = 26;
    mocks.listPage.mockImplementation(({ page: number }: { page: number }) =>
      number === 1 ? page(rows, total) : page([], total)
    );
    const { rerender } = render(<ListOnPage />);
    await user.click(screen.getByRole("button", { name: "Go to next page" }));
    expect(mocks.listPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 })
    );

    // The only release on page 2 is published: the next answer (a poll, or
    // the refresh after the action) has one release fewer and no page 2.
    total = 25;
    rerender(<ListOnPage />);
    await waitFor(() =>
      expect(mocks.listPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 })
      )
    );
    expect(screen.getByText(/Showing 1.25 of 25/)).toBeTruthy();
  }, 30_000);
});

describe("the search while the counts read again", () => {
  it("keeps the search box, its focus and its text while a search recounts", async () => {
    const user = userEvent.setup();
    const recounting = {
      counts: {
        upcoming: undefined,
        attention: undefined,
        drafts: undefined,
        done: undefined,
      },
      isPending: true,
      isError: false,
    };
    const answered = counts({ upcoming: 3, attention: 1, drafts: 2, done: 12 });
    mocks.tabCounts.mockImplementation(({ search }: { search: string }) =>
      search ? recounting : answered
    );
    render(<ListOnPage />);
    const box = screen.getByPlaceholderText("Search by title or description");
    await user.click(box);
    await user.type(box, "spring");
    await waitFor(() =>
      expect(mocks.tabCounts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "spring" })
      )
    );
    const still = screen.getByPlaceholderText("Search by title or description");
    expect(still).toBe(box);
    expect(document.activeElement).toBe(box);
    expect((box as HTMLInputElement).value).toBe("spring");
    // The counts being read again show as empty pills, not as stale numbers.
    expect(screen.queryByText("12")).toBeNull();
  });
});

describe("the counts' first read", () => {
  it("holds the toolbar back until the counts first answer, then draws it", () => {
    mocks.tabCounts.mockReturnValue({
      counts: {
        upcoming: undefined,
        attention: undefined,
        drafts: undefined,
        done: undefined,
      },
      isPending: true,
      isError: false,
    });
    const { rerender } = render(<ListOnPage />);
    expect(
      screen.queryByPlaceholderText("Search by title or description")
    ).toBeNull();
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 3, attention: 1, drafts: 2, done: 12 })
    );
    rerender(<ListOnPage />);
    expect(
      screen.getByPlaceholderText("Search by title or description")
    ).toBeTruthy();
  });
});

describe("the list's outline while its reads answer", () => {
  const unanswered = {
    counts: {
      upcoming: undefined,
      attention: undefined,
      drafts: undefined,
      done: undefined,
    },
    isPending: true,
    isError: false,
  };
  const pendingPage = {
    ...page([]),
    data: undefined,
    isPending: true,
  };
  const toolbarOutlines = () =>
    document.querySelectorAll('[data-slot="list-toolbar-outline"]').length;

  it("keeps the toolbar's outline it drew when the counts answer before the page", () => {
    mocks.tabCounts.mockReturnValue(unanswered);
    mocks.listPage.mockReturnValue(pendingPage);
    const { rerender } = render(<ListOnPage />);
    expect(toolbarOutlines()).toBe(1);
    // The counts say no release exists while the page is still on its way:
    // the outline the reader sees stays as it was until the list replaces
    // it whole.
    mocks.tabCounts.mockReturnValue(counts({}));
    rerender(<ListOnPage />);
    expect(toolbarOutlines()).toBe(1);
  });

  // The counts often answer before the page. A toolbar drawn then would
  // stand above the outline's own toolbar and push the whole outline down
  // by its height; held until the page answers too, it arrives with the
  // table, replacing the outline whole.
  it("draws no toolbar over the outline while the page is still on its way", () => {
    mocks.tabCounts.mockReturnValue(unanswered);
    mocks.listPage.mockReturnValue(pendingPage);
    const { rerender } = render(<ListOnPage />);
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 12, attention: 1, drafts: 2, done: 3 })
    );
    rerender(<ListOnPage />);
    expect(
      screen.queryByPlaceholderText("Search by title or description")
    ).toBeNull();
    expect(toolbarOutlines()).toBe(1);
    mocks.listPage.mockReturnValue(page([release()]));
    rerender(<ListOnPage />);
    expect(
      screen.getByPlaceholderText("Search by title or description")
    ).toBeTruthy();
    expect(toolbarOutlines()).toBe(0);
  });

  // A revisit can keep the counts while the page is read afresh (a tab not
  // opened before). The toolbar arrives with the table, so the outline must
  // hold its place whenever the kept counts say a release exists, or the
  // table lands lower than the outline drew it.
  it("holds the toolbar's place when kept counts say a release exists and the page is still on its way", () => {
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 0, attention: 2, drafts: 0, done: 0 })
    );
    mocks.listPage.mockReturnValue(pendingPage);
    render(<ListOnPage />);
    expect(toolbarOutlines()).toBe(1);
  });

  // Once the list has first answered, its real toolbar stays drawn while
  // another tab's first page is read: an outline holding a second toolbar's
  // place under it would leave a gap that closes when the page lands.
  it("holds no second toolbar's place under the real toolbar while another tab's page is read", () => {
    mocks.tabCounts.mockReturnValue(
      counts({ upcoming: 3, attention: 2, drafts: 1, done: 4 })
    );
    mocks.listPage.mockReturnValue(page([release()]));
    const { rerender } = render(<ListOnPage />);
    expect(
      screen.getByPlaceholderText("Search by title or description")
    ).toBeTruthy();
    mocks.listPage.mockReturnValue(pendingPage);
    mocks.searchParams = { tab: "drafts" };
    rerender(<ListOnPage />);
    expect(
      screen.getByPlaceholderText("Search by title or description")
    ).toBeTruthy();
    expect(toolbarOutlines()).toBe(0);
  });

  it("draws no toolbar's place when kept counts say no release exists", () => {
    mocks.tabCounts.mockReturnValue(counts({}));
    mocks.listPage.mockReturnValue(pendingPage);
    render(<ListOnPage />);
    expect(toolbarOutlines()).toBe(0);
  });

  it("never draws a toolbar for a failed count and then takes it away", () => {
    const toolbars = () =>
      document.querySelectorAll('[data-slot="list-toolbar"]').length;
    mocks.tabCounts.mockReturnValue(unanswered);
    mocks.listPage.mockReturnValue(pendingPage);
    const { rerender } = render(<ListOnPage />);
    // The counts fail before the page answers, and the page then answers
    // empty: the failure stands in the list's place, with no toolbar.
    mocks.tabCounts.mockReturnValue({
      ...unanswered,
      isPending: false,
      isError: true,
    });
    rerender(<ListOnPage />);
    mocks.listPage.mockReturnValue(page([]));
    rerender(<ListOnPage />);
    expect(
      screen.getByText(/The number of releases in each tab is unknown/)
    ).toBeTruthy();
    expect(toolbars()).toBe(0);
    // The retry answers that no release exists: still no toolbar.
    mocks.tabCounts.mockReturnValue(counts({}));
    rerender(<ListOnPage />);
    expect(toolbars()).toBe(0);
    expect(toolbarOutlines()).toBe(0);
  });
});

describe("the single-document filter", () => {
  it("hides single-document releases from the list and from the counts", async () => {
    const user = userEvent.setup();
    render(<ListOnPage />);
    await user.click(
      screen.getByRole("switch", { name: "Hide single documents" })
    );
    expect(mocks.listPage).toHaveBeenLastCalledWith({
      tab: "upcoming",
      page: 1,
      limit: 25,
      kind: "release",
    });
    expect(mocks.tabCounts).toHaveBeenLastCalledWith({
      search: "",
      kind: "release",
    });
  });

  it("says the filter, not the tab, is why nothing shows", async () => {
    const user = userEvent.setup();
    render(<ListOnPage />);
    mocks.listPage.mockReturnValue(page([]));
    await user.click(
      screen.getByRole("switch", { name: "Hide single documents" })
    );
    expect(
      screen.getByText(/Single-document releases are hidden/)
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Show single documents" })
    ).toBeTruthy();
  });
});
