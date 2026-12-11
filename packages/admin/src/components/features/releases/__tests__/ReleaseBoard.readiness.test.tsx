/**
 * Each board tile says whether its release is ready, and why a stopped one
 * stopped, in words.
 *
 * The tile keeps its time, its document count and its owner, and adds one
 * line: the list row's own readiness words for the same answer, or, on a
 * stopped release, the one problem that stopped it. The board reads readiness
 * as the list does, once per column for the releases that have something to
 * check, never for Done.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { ReleaseReadinessListResponse } from "@admin/services/releaseApi";
import type {
  Release,
  ReleaseListParams,
  ReleaseListTab,
  ReleaseReadinessEntry,
  ReleaseReadinessFinding,
} from "@admin/types/releases";

const { fetchReleases, fetchReleasesReadiness } = vi.hoisted(() => ({
  fetchReleases: vi.fn(),
  fetchReleasesReadiness: vi.fn(),
}));

vi.mock("@admin/services/releaseApi", async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchReleases,
  fetchReleasesReadiness,
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: { id: "me", name: "Ana Ruiz" } }),
}));
vi.mock("../release-timezone", async importOriginal => ({
  ...(await importOriginal<object>()),
  readerZone: () => "UTC",
}));

import { useReleaseZoneChoice } from "../release-calendar-zones";
import { ReleaseBoard } from "../ReleaseBoard";
import { ReleaseDocumentsCell } from "../ReleaseListCells";

function release(
  over: Partial<Release> & { id: string; total?: number }
): Release {
  const { total = 3, ...rest } = over;
  return {
    title: over.id,
    description: null,
    scheduledAt: null,
    timezone: null,
    state: "draft",
    memberCounts: { total, goLive: total, comeDown: 0 },
    owner: { id: "u2", name: "Sam Okafor" },
    publishedAt: null,
    createdBy: "u2",
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-20T09:00:00.000Z",
    ...rest,
  };
}

function finding(memberId: string, code: string): ReleaseReadinessFinding {
  return {
    memberId,
    code,
    source: "core",
    action: "publish",
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId: `e-${memberId}`,
  };
}

function checked(
  releaseId: string,
  hard: ReleaseReadinessFinding[] = []
): ReleaseReadinessEntry {
  return { releaseId, checked: true, hard, soft: [] };
}

const AUTUMN = release({
  id: "r-autumn",
  title: "Autumn launch",
  state: "scheduled",
  scheduledAt: "2026-11-28T09:00:00.000Z",
  total: 14,
});
const SPRING = release({
  id: "r-spring",
  title: "Spring launch",
  state: "scheduled",
  scheduledAt: "2026-11-29T09:00:00.000Z",
  total: 6,
});
const OVERSIZED = release({
  id: "r-big",
  title: "Catalogue import",
  state: "scheduled",
  scheduledAt: "2026-11-30T09:00:00.000Z",
  total: 250,
});
const PRICING = release({
  id: "r-pricing",
  title: "Pricing update",
  createdBy: "me",
});
const EMPTY = release({ id: "r-empty", title: "Careers page", total: 0 });
const DOCS = release({
  id: "r-docs",
  title: "Docs refresh",
  state: "blocked",
  scheduledAt: "2026-11-22T09:00:00.000Z",
  total: 1,
});
const BANNER = release({
  id: "r-banner",
  title: "Black Friday banner",
  state: "blocked",
  scheduledAt: "2026-11-22T09:00:00.000Z",
  total: 1,
});
const LATE = release({
  id: "r-late",
  title: "Late post",
  state: "scheduled",
  scheduledAt: "2026-11-20T09:00:00.000Z",
  total: 2,
});
const PUBLISHED = release({
  id: "r-news",
  title: "October newsletter",
  state: "published",
  publishedAt: "2026-10-31T09:00:00.000Z",
  total: 6,
});
const CANCELLED = release({
  id: "r-off",
  title: "Called off",
  state: "cancelled",
  total: 2,
});

const columns: Record<ReleaseListTab, Release[]> = {
  drafts: [PRICING, EMPTY],
  upcoming: [AUTUMN, SPRING, OVERSIZED],
  attention: [DOCS, BANNER, LATE],
  done: [PUBLISHED, CANCELLED],
};

/** What the checks answer, by release. */
const READINESS: Record<string, ReleaseReadinessEntry> = {
  "r-pricing": checked("r-pricing"),
  "r-autumn": checked("r-autumn"),
  "r-spring": checked("r-spring", [
    finding("m1", "REQUIRED_FIELD_MISSING"),
    finding("m1", "FIELD_INVALID"),
  ]),
  "r-big": { releaseId: "r-big", checked: false, reason: "over-member-limit" },
  "r-docs": checked("r-docs", [finding("m2", "AUTHOR_MAY_NOT_ACT")]),
  "r-banner": checked("r-banner", [finding("m3", "NOT_APPROVED")]),
  "r-late": checked("r-late"),
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchReleases.mockImplementation(async (params: ReleaseListParams) => {
    const items = columns[params.tab as ReleaseListTab];
    return { items, meta: { total: items.length, hasNext: false } };
  });
  fetchReleasesReadiness.mockImplementation(
    async (ids: readonly string[]): Promise<ReleaseReadinessListResponse> => ({
      items: ids.flatMap(id => {
        const entry = READINESS[id];
        return entry ? [entry] : [];
      }),
      meta: { total: ids.length },
    })
  );
});

function Board() {
  return (
    <ReleaseBoard onShowTab={() => {}} zoneChoice={useReleaseZoneChoice()} />
  );
}

const tile = (name: RegExp) => screen.findByRole("link", { name });

describe("a board tile's readiness", () => {
  it("keeps the time, the document count and the owner, and adds one readiness line", async () => {
    render(<Board />);

    const autumn = await tile(/Autumn launch/);
    expect(autumn).toHaveTextContent(/Goes live .*(28 Nov|Nov 28)/);
    expect(autumn).toHaveTextContent("14 documents · Sam Okafor");
    await waitFor(() => expect(autumn).toHaveTextContent("All 14 ready"));

    const pricing = await tile(/Pricing update/);
    expect(pricing).toHaveTextContent("3 documents · You");
    await waitFor(() => expect(pricing).toHaveTextContent("All 3 ready"));
  });

  it("says how many documents need a fix, counted by document", async () => {
    render(<Board />);

    const spring = await tile(/Spring launch/);
    await waitFor(() => expect(spring).toHaveTextContent("1 needs a fix"));
    expect(spring).toHaveTextContent("6 documents · Sam Okafor");
  });

  it("leaves an oversized release to its own page", async () => {
    render(<Board />);

    const big = await tile(/Catalogue import/);
    await waitFor(() => expect(big).toHaveTextContent("Open to check"));
  });

  it("says why a stopped release stopped, beside its status", async () => {
    render(<Board />);

    const docs = await tile(/Docs refresh/);
    expect(docs).toHaveTextContent("Stopped");
    await waitFor(() =>
      expect(docs).toHaveTextContent("Author can no longer publish 1 document")
    );
    expect(docs).toHaveTextContent("1 document · Sam Okafor");

    const banner = await tile(/Black Friday banner/);
    await waitFor(() =>
      expect(banner).toHaveTextContent("1 document isn't approved")
    );
  });

  it("is part of the tile's name, so a screen reader hears it with the title", async () => {
    render(<Board />);

    expect(
      await screen.findByRole("link", {
        // Apart from the owner's name, not run on from it.
        name: /Docs refresh.*Sam Okafor Author can no longer publish 1 document/,
      })
    ).toBeInTheDocument();
  });

  it("says an overdue release's readiness beside its status", async () => {
    render(<Board />);

    const late = await tile(/Late post/);
    expect(late).toHaveTextContent("Overdue");
    await waitFor(() => expect(late).toHaveTextContent("All 2 ready"));
  });

  it("says nothing about readiness in Done, or for a release with no documents", async () => {
    render(<Board />);

    // Wait for a checked column to answer, so an absence below is not just
    // an answer still on its way.
    const autumn = await tile(/Autumn launch/);
    await waitFor(() => expect(autumn).toHaveTextContent("All 14 ready"));
    for (const name of [/October newsletter/, /Called off/, /Careers page/]) {
      expect(await tile(name)).not.toHaveTextContent(
        /ready|fix|check|no longer|approved/i
      );
    }
  });

  it("reads readiness once per column, only for releases with something to check", async () => {
    render(<Board />);

    await waitFor(() =>
      expect(fetchReleasesReadiness).toHaveBeenCalledTimes(3)
    );
    const asked = fetchReleasesReadiness.mock.calls.map(([ids]) =>
      [...(ids as string[])].sort()
    );
    expect(asked).toEqual(
      expect.arrayContaining([
        ["r-pricing"],
        ["r-autumn", "r-big", "r-spring"],
        ["r-banner", "r-docs", "r-late"],
      ])
    );
    // Done is never asked, and neither is a release with no documents.
    expect(asked.flat()).not.toContain("r-news");
    expect(asked.flat()).not.toContain("r-empty");
  });

  it("says the check could not be made when the read fails", async () => {
    fetchReleasesReadiness.mockRejectedValue(new TypeError("offline"));
    render(<Board />);

    const autumn = await tile(/Autumn launch/);
    await waitFor(() => expect(autumn).toHaveTextContent("Could not check"));
  });

  it("uses the list row's own words for the same answer", async () => {
    // A tile is the row said smaller: where the row says how ready a release
    // is, the tile's line is words the row says too.
    for (const [subject, words] of [
      [AUTUMN, "All 14 ready"],
      [SPRING, "1 needs a fix"],
      [OVERSIZED, "Open to check"],
    ] as const) {
      const { container, unmount } = render(
        <ReleaseDocumentsCell
          release={subject}
          tab="upcoming"
          readiness={{ status: "known", entry: READINESS[subject.id] }}
        />
      );
      expect(container).toHaveTextContent(words);
      unmount();
    }
    render(<Board />);
    const upcoming = await screen.findByRole("region", { name: /^Scheduled$/ });
    await waitFor(() => {
      expect(
        within(upcoming).getByRole("link", { name: /Autumn/ })
      ).toHaveTextContent("All 14 ready");
      expect(
        within(upcoming).getByRole("link", { name: /Spring/ })
      ).toHaveTextContent("1 needs a fix");
      expect(
        within(upcoming).getByRole("link", { name: /Catalogue/ })
      ).toHaveTextContent("Open to check");
    });
  });
});
