/**
 * The strip at the top of the Releases page: while any release is stopped or
 * overdue it names each of the first few, linked to its page, says how many
 * there are in all, and leads to the Needs attention tab. With none it is not
 * drawn at all.
 *
 * The API is stubbed rather than the hook, so what is under test includes the
 * question the strip asks: the server's Needs attention tab, never a rule of
 * its own.
 *
 * @module components/features/releases/__tests__/ReleaseAttentionStrip.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import {
  createTestQueryClient,
  render,
  renderHook,
  renderWithProviders,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import type { ReleaseListResponse } from "@admin/services/releaseApi";
import type { Release } from "@admin/types/releases";

const mocks = vi.hoisted(() => ({
  fetchReleases: vi.fn(),
  fetchReleasesReadiness: vi.fn(),
}));

vi.mock("@admin/services/releaseApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/releaseApi")
  >("@admin/services/releaseApi");
  return {
    ...actual,
    fetchReleases: mocks.fetchReleases,
    fetchReleasesReadiness: mocks.fetchReleasesReadiness,
  };
});

import {
  ReleaseAttentionStrip,
  useAttentionStripKnown,
} from "../ReleaseAttentionStrip";

function release(id: string, title: string, state: Release["state"]): Release {
  return {
    id,
    title,
    description: null,
    scheduledAt: "2026-11-04T09:00:00.000Z",
    timezone: "Europe/London",
    state,
    memberCounts: { total: 2, goLive: 2, comeDown: 0 },
  } as Release;
}

/** A hard problem on one member of a release, as the checks report it. */
function hard(releaseId: string, memberId: string) {
  return {
    memberId,
    code: "REQUIRED_FIELD_MISSING",
    source: "core.required-fields",
    action: "publish",
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId: `${releaseId}-${memberId}`,
    detail: { fields: ["title"] },
  };
}

/** The checks' answer for these releases, each with these hard problems. */
function checks(
  entries: Array<{ releaseId: string; hard: ReturnType<typeof hard>[] }>
) {
  return {
    items: entries.map(entry => ({ ...entry, soft: [], checked: true })),
    meta: { total: entries.length },
  };
}

/** The page's zone choice, read on the reader's own clock in London. */
const LONDON = {
  zone: "Europe/London",
  reader: "Europe/London",
  onChange: () => undefined,
};

function answer(items: Release[], total = items.length): ReleaseListResponse {
  return {
    items,
    meta: { total, page: 1, limit: 3, totalPages: 1, hasNext: false },
  } as unknown as ReleaseListResponse;
}

beforeEach(() => {
  mocks.fetchReleases.mockReset();
  mocks.fetchReleasesReadiness.mockReset();
  mocks.fetchReleasesReadiness.mockResolvedValue(checks([]));
});

describe("the Releases page's needs-attention strip", () => {
  it("asks for the Needs attention tab, the first few of it", async () => {
    mocks.fetchReleases.mockResolvedValue(answer([]));
    render(<ReleaseAttentionStrip />);

    await waitFor(() => expect(mocks.fetchReleases).toHaveBeenCalled());
    expect(mocks.fetchReleases).toHaveBeenCalledWith(
      expect.objectContaining({ tab: "attention", page: 1, limit: 3 })
    );
  });

  it("names each stopped and overdue release, linked to its page", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([
        release("r-1", "Autumn launch", "blocked"),
        release("r-2", "Spring sale", "scheduled"),
      ])
    );
    render(<ReleaseAttentionStrip />);

    const strip = await screen.findByRole("region", {
      name: "2 releases need attention",
    });
    const autumn = within(strip).getByRole("link", { name: "Autumn launch" });
    expect(autumn).toHaveAttribute("href", "/admin/releases/r-1");
    expect(autumn.closest("li")).toHaveTextContent("Stopped");
    const spring = within(strip).getByRole("link", { name: "Spring sale" });
    expect(spring).toHaveAttribute("href", "/admin/releases/r-2");
    expect(spring.closest("li")).toHaveTextContent("Overdue");
    expect(
      within(strip).getByRole("link", { name: "View all in Needs attention" })
    ).toHaveAttribute("href", "/admin/releases?tab=attention");
  });

  it("says when each was due and why it needs attention, from one read of the checks", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([
        release("r-1", "Autumn launch", "blocked"),
        release("r-2", "Spring sale", "scheduled"),
      ])
    );
    mocks.fetchReleasesReadiness.mockResolvedValue(
      checks([
        { releaseId: "r-1", hard: [hard("r-1", "m-1"), hard("r-1", "m-1")] },
        { releaseId: "r-2", hard: [] },
      ])
    );
    render(<ReleaseAttentionStrip zoneChoice={LONDON} />);

    const strip = await screen.findByRole("region", {
      name: "2 releases need attention",
    });
    const line = (title: string) =>
      within(strip).getByRole("link", { name: title }).closest("li");
    // Read on the page's chosen clock, as the list beside it reads it.
    expect(line("Autumn launch")).toHaveTextContent(
      /Was due Wed, Nov 4, 2026 9:00\sAM/
    );
    // One document with two problems is one document to fix.
    await waitFor(() =>
      expect(line("Autumn launch")).toHaveTextContent("1 document needs a fix")
    );
    expect(line("Spring sale")).toHaveTextContent("Missed its time");
    // Asked of the stopped one only: an overdue release's reason is its time.
    expect(mocks.fetchReleasesReadiness).toHaveBeenCalledTimes(1);
    expect(mocks.fetchReleasesReadiness).toHaveBeenCalledWith(["r-1"]);
  });

  it("says a stopped release whose problems are gone needs only scheduling again", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    mocks.fetchReleasesReadiness.mockResolvedValue(
      checks([{ releaseId: "r-1", hard: [] }])
    );
    render(<ReleaseAttentionStrip zoneChoice={LONDON} />);

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    await waitFor(() =>
      expect(strip).toHaveTextContent("Nothing stops it now")
    );
  });

  it("says a stopped release left with no documents has nothing stopping it", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([
        {
          ...release("r-1", "Autumn launch", "blocked"),
          memberCounts: { total: 0, goLive: 0, comeDown: 0 },
        },
      ])
    );
    render(<ReleaseAttentionStrip zoneChoice={LONDON} />);

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    expect(strip).toHaveTextContent("Nothing stops it now");
  });

  it("names the zone beside the time when the page is read on another clock", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    render(
      <ReleaseAttentionStrip zoneChoice={{ ...LONDON, zone: "Asia/Karachi" }} />
    );

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    expect(strip).toHaveTextContent(
      /Was due Wed, Nov 4, 2026 2:00\sPM Asia\/Karachi/
    );
  });

  it("says no reason while the checks are on their way", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    mocks.fetchReleasesReadiness.mockReturnValue(new Promise(() => {}));
    render(<ReleaseAttentionStrip zoneChoice={LONDON} />);

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    await waitFor(() =>
      expect(mocks.fetchReleasesReadiness).toHaveBeenCalled()
    );
    expect(strip).toHaveTextContent(/Was due/);
    expect(strip).not.toHaveTextContent(/fix|Nothing stops/);
  });

  it("keeps the last reason while a refresh's checks load, then shows the new one", async () => {
    const client = createTestQueryClient();
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    mocks.fetchReleasesReadiness.mockResolvedValue(
      checks([{ releaseId: "r-1", hard: [hard("r-1", "m-1")] }])
    );
    renderWithProviders(<ReleaseAttentionStrip zoneChoice={LONDON} />, {
      queryClient: client,
    });

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    await waitFor(() =>
      expect(strip).toHaveTextContent("1 document needs a fix")
    );
    // The strip's own read refreshes, which asks the checks again under a
    // new key; until they answer, the reason held is the last one.
    let settle: (value: ReturnType<typeof checks>) => void = () => {};
    mocks.fetchReleasesReadiness.mockReturnValue(
      new Promise(resolve => {
        settle = resolve;
      })
    );
    await client.refetchQueries({ queryKey: ["releases"] });
    await waitFor(() =>
      expect(mocks.fetchReleasesReadiness).toHaveBeenCalledTimes(2)
    );
    expect(strip).toHaveTextContent("1 document needs a fix");
    settle(checks([{ releaseId: "r-1", hard: [] }]));
    await waitFor(() =>
      expect(strip).toHaveTextContent("Nothing stops it now")
    );
  });

  it("takes back a reason the checks can no longer vouch for, once they fail", async () => {
    const client = createTestQueryClient();
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    mocks.fetchReleasesReadiness.mockResolvedValue(
      checks([{ releaseId: "r-1", hard: [hard("r-1", "m-1")] }])
    );
    renderWithProviders(<ReleaseAttentionStrip zoneChoice={LONDON} />, {
      queryClient: client,
    });

    const strip = await screen.findByRole("region", {
      name: "1 release needs attention",
    });
    await waitFor(() =>
      expect(strip).toHaveTextContent("1 document needs a fix")
    );
    // The same checks asked again, and failing: the answer held from before
    // is no longer what the checks say.
    mocks.fetchReleasesReadiness.mockRejectedValue(new Error("offline"));
    await client
      .refetchQueries({ queryKey: ["release-page-readiness"] })
      .catch(() => undefined);
    await waitFor(() =>
      expect(mocks.fetchReleasesReadiness).toHaveBeenCalledTimes(2)
    );
    await waitFor(() =>
      expect(strip).not.toHaveTextContent("1 document needs a fix")
    );
    expect(strip).toHaveTextContent(/Was due/);
  });

  it("counts every release that needs attention, beyond the ones it names", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer(
        [
          release("r-1", "One", "blocked"),
          release("r-2", "Two", "blocked"),
          release("r-3", "Three", "scheduled"),
        ],
        5
      )
    );
    render(<ReleaseAttentionStrip />);

    const strip = await screen.findByRole("region", {
      name: "5 releases need attention",
    });
    expect(within(strip).getAllByRole("listitem")).toHaveLength(3);
    expect(strip).toHaveTextContent("and 2 more");
  });

  it("says one release in the singular", async () => {
    mocks.fetchReleases.mockResolvedValue(
      answer([release("r-1", "Autumn launch", "blocked")])
    );
    render(<ReleaseAttentionStrip />);

    expect(
      await screen.findByRole("region", { name: "1 release needs attention" })
    ).toBeInTheDocument();
  });

  it("is not drawn while nothing needs attention", async () => {
    mocks.fetchReleases.mockResolvedValue(answer([]));
    render(<ReleaseAttentionStrip />);

    await waitFor(() => expect(mocks.fetchReleases).toHaveBeenCalled());
    expect(screen.queryByRole("region")).toBeNull();
  });
});

// The page holds what stands under the strip until whether the strip is drawn
// is known, so the strip never lands above the tabs and pushes them down. A
// failed read is known too: the strip then draws nothing, and the page must
// not wait on it for ever.
/** The hook inside a query client of its own, as the admin shell provides one. */
function knownHook() {
  const client = createTestQueryClient();
  return renderHook(() => useAttentionStripKnown(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("whether the strip is drawn is known", () => {
  it("not while its read is on its way, and from its answer on", async () => {
    let settle: (value: ReleaseListResponse) => void = () => {};
    mocks.fetchReleases.mockReturnValue(
      new Promise<ReleaseListResponse>(resolve => {
        settle = resolve;
      })
    );
    const { result } = knownHook();
    expect(result.current).toBe(false);
    settle(answer([]));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("once its read has failed", async () => {
    mocks.fetchReleases.mockRejectedValue(new Error("offline"));
    const { result } = knownHook();
    await waitFor(() => expect(result.current).toBe(true), { timeout: 5000 });
  });
});
