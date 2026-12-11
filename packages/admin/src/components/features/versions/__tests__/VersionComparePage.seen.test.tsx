/**
 * A comparison marks what the reader has seen: the newer of its two versions,
 * once per visit, however often the page draws while it is on screen, and
 * whichever side the reader put the newer version on. A baseline comparison
 * marks only a pair resolved for the document on screen, and stays the pair
 * it resolved once that mark has moved the baseline it was resolved from.
 */
import { focusManager, onlineManager } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { act, render, screen, waitFor } from "@admin/__tests__/utils";

const { useVersionsMock, markSeenMock, baselineDiffMock, versionDiffMock } =
  vi.hoisted(() => ({
    useVersionsMock: vi.fn(),
    versionDiffMock: vi.fn(),
    markSeenMock: vi.fn(() =>
      Promise.resolve({ message: "Marked as seen.", item: {} })
    ),
    baselineDiffMock: vi.fn(),
  }));

// The diff view is the real one, drawn from the mocked comparison below, so a
// mark can only follow its own report that the comparison is on screen.
// The baseline comparison is the real hook, so what it keeps and refetches is
// what these tests watch; only the API beneath it is replaced.
vi.mock("@admin/hooks/queries/useVersions", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/hooks/queries/useVersions")>();
  return {
    useVersions: (...a: unknown[]) => useVersionsMock(...a),
    useBaselineDiff: actual.useBaselineDiff,
    useVersionDiff: (...a: unknown[]) => versionDiffMock(...a),
    // Read only for a version a refused baseline names; none is refused here.
    useVersion: () => ({ data: undefined }),
    scopeKey: actual.scopeKey,
  };
});

vi.mock("@admin/services/versionApi", () => ({
  versionApi: { markSeen: markSeenMock, diffFromBaseline: baselineDiffMock },
}));

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

import type { ServerBaseline } from "../version-pairing";
import { VersionComparePage } from "../VersionComparePage";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

/** The pair's comparison as the diff view reads it: arrived and drawn. */
const DIFF_DRAWN = {
  // No field an editor wrote, so the history rail draws no summary line.
  data: { from: 4, to: 5, locale: null, hasChanges: false, fields: [] },
  isSuccess: true,
  isPlaceholderData: false,
  isLoading: false,
  isError: false,
};

const row = (versionNo: number) => ({
  id: `v${versionNo}`,
  versionNo,
  status: "draft" as const,
  isAutosave: false,
  label: null,
  locale: null,
  sourceVersionNo: null,
  createdBy: "u1",
  author: { id: "u1", name: "Ada Lovelace" },
  createdAt: new Date("2026-01-01").toISOString(),
  updatedAt: new Date("2026-01-01").toISOString(),
});

function page(from: number, to: number) {
  return (
    <VersionComparePage
      scope={scope}
      documentHref="/admin/collections/posts/e1"
      readOnlyHref="/admin/collections/posts"
      from={from}
      to={to}
    />
  );
}

/**
 * The line a drawn comparison opens with, naming its two versions: present
 * only while a comparison's fields are on screen, not while one loads.
 */
const comparisonLine = () =>
  screen.queryByText(
    (_, element) =>
      element?.tagName === "P" &&
      /^Changes from Version \d+ to Version \d+\./.test(
        element.textContent ?? ""
      )
  );

describe("VersionComparePage, what it marks as seen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    versionDiffMock.mockReturnValue(DIFF_DRAWN);
    useVersionsMock.mockReturnValue({
      data: { pages: [{ items: [row(5), row(4), row(3)] }] },
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });
  });

  it("marks the newer version once, however often the page draws", () => {
    const { rerender } = render(page(4, 5));
    rerender(page(4, 5));
    rerender(page(4, 5));

    expect(markSeenMock).toHaveBeenCalledTimes(1);
    expect(markSeenMock).toHaveBeenCalledWith(scope, 5);
  });

  it("marks the newer version when the reader put it on the left", () => {
    render(page(5, 3));

    expect(markSeenMock).toHaveBeenCalledTimes(1);
    expect(markSeenMock).toHaveBeenCalledWith(scope, 5);
  });

  // Seen means drawn: a comparison still loading, one that failed, or the
  // previous pair's answer shown while this one loads has shown none of this
  // pair's fields, so the reader's last-viewed version stays where it was.
  it("marks nothing while the comparison is still loading", () => {
    versionDiffMock.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPlaceholderData: false,
      isLoading: true,
      isError: false,
    });
    render(page(4, 5));

    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("marks nothing when the comparison failed to load", () => {
    versionDiffMock.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPlaceholderData: false,
      isLoading: false,
      isError: true,
    });
    render(page(4, 5));

    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("marks nothing while another pair's answer stands in for this one", () => {
    versionDiffMock.mockReturnValue({ ...DIFF_DRAWN, isPlaceholderData: true });
    render(page(4, 5));

    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("marks nothing when the history failed and only its failure is on screen", () => {
    // The pair's own comparison would load, but the page shows the history's
    // failure in its place, so none of the pair's fields were drawn.
    useVersionsMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });
    render(page(4, 5));

    expect(
      screen.getByText("This document's history could not be loaded.")
    ).toBeInTheDocument();
    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("marks the newer version once its comparison arrives", () => {
    versionDiffMock.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isPlaceholderData: false,
      isLoading: true,
      isError: false,
    });
    const { rerender } = render(page(4, 5));
    expect(markSeenMock).not.toHaveBeenCalled();

    versionDiffMock.mockReturnValue(DIFF_DRAWN);
    rerender(page(4, 5));

    expect(markSeenMock).toHaveBeenCalledTimes(1);
    expect(markSeenMock).toHaveBeenCalledWith(scope, 5);
  });
});

describe("VersionComparePage, a baseline comparison it marks as seen", () => {
  const other = { kind: "collection" as const, slug: "posts", entryId: "e2" };

  // Both documents are collection entries, so each has an editor address.
  function baselinePage(pageScope: typeof scope, baseline: ServerBaseline) {
    return (
      <VersionComparePage
        scope={pageScope}
        documentHref={`/admin/collections/posts/${pageScope.entryId}`}
        readOnlyHref="/admin/collections/posts"
        from={baseline}
        to={5}
      />
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    versionDiffMock.mockReturnValue(DIFF_DRAWN);
    useVersionsMock.mockReturnValue({
      data: { pages: [{ items: [row(5), row(4), row(3)] }] },
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });
  });
  // Focus and connection are global singletons; reset them so a simulated
  // return in one test does not carry into the next.
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  it("marks nothing for another document while that document's comparison loads", async () => {
    // The first document resolves; the second never answers, so whatever the
    // page shows for it can only have been carried over from the first.
    baselineDiffMock.mockImplementation((asked: { entryId: string }) =>
      asked.entryId === "e1"
        ? Promise.resolve({
            from: 3,
            to: 5,
            locale: null,
            hasChanges: true,
            fields: [],
            baseline: { name: "published", versionNo: 3 },
          })
        : new Promise(() => {})
    );

    const { rerender } = render(baselinePage(scope, "published"));
    await waitFor(() => expect(markSeenMock).toHaveBeenCalledWith(scope, 5));

    rerender(baselinePage(other, "published"));
    await waitFor(() =>
      expect(baselineDiffMock).toHaveBeenCalledWith(other, "published", {
        to: 5,
      })
    );

    expect(comparisonLine()).toBeNull();
    expect(screen.getByText("Loading comparison…")).toBeInTheDocument();
    expect(markSeenMock).not.toHaveBeenCalledWith(other, expect.anything());
  });

  it("keeps the version last looked at as the baseline after marking the newer one seen", async () => {
    // Once version 5 is marked, "the version last looked at" is version 5
    // itself, and asking again is refused for want of anything to compare.
    const refusal = Object.assign(new Error("Validation failed."), {
      status: 400,
      code: "VALIDATION_ERROR",
      data: {
        errors: [
          {
            path: "baseline",
            code: "NO_BASELINE",
            message: "There is no earlier visit to compare with.",
          },
        ],
      },
    });
    // Version 3 until version 5 is marked, refused after; every other
    // baseline the choices ask about has nothing to compare with.
    let marked = false;
    markSeenMock.mockImplementation(() => {
      marked = true;
      return Promise.resolve({ message: "Marked as seen.", item: {} });
    });
    baselineDiffMock.mockImplementation((_scope: unknown, baseline: string) =>
      baseline === "last-viewed" && !marked
        ? Promise.resolve({
            from: 3,
            to: 5,
            locale: null,
            hasChanges: true,
            fields: [],
            baseline: { name: "last-viewed", versionNo: 3 },
          })
        : Promise.reject(refusal)
    );
    const askedLastViewed = () =>
      baselineDiffMock.mock.calls.filter(call => call[1] === "last-viewed")
        .length;

    render(baselinePage(scope, "last-viewed"));
    await waitFor(() => expect(markSeenMock).toHaveBeenCalledWith(scope, 5));
    expect(comparisonLine()).toBeInTheDocument();
    // The choices' own reads settle before the reader leaves the tab.
    await new Promise(resolve => setTimeout(resolve, 20));
    const before = askedLastViewed();

    // The reader returns to the tab, and then the network comes back.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });

    // Given the chance to refetch: a refetch would have asked again by now.
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(askedLastViewed()).toBe(before);
    expect(comparisonLine()).toBeInTheDocument();
    expect(
      screen.queryByText("There is no earlier visit to compare with.")
    ).toBeNull();
  });
});

describe("VersionComparePage, opened with no versions named", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    versionDiffMock.mockReturnValue(DIFF_DRAWN);
    useVersionsMock.mockReturnValue({
      data: { pages: [{ items: [row(5), row(4), row(3)] }] },
      isLoading: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });
  });

  it("opens on the newest change once the server says nothing is live, and stops asking", async () => {
    // Nothing published to compare version 5 with: the page opens on 4 → 5.
    // The choices also ask what is published for version 5, and their read
    // mounting must not set the page asking, and waiting, all over again.
    const refusal = Object.assign(new Error("Validation failed."), {
      status: 400,
      code: "VALIDATION_ERROR",
      data: {
        errors: [
          {
            path: "baseline",
            code: "NO_BASELINE",
            message: "Nothing is published in this language now.",
          },
        ],
      },
    });
    // Answered after a moment, as over a network: a read that mounts while
    // the answer is on its way is what asks again.
    baselineDiffMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => setTimeout(() => reject(refusal), 20))
    );

    render(
      <VersionComparePage
        scope={scope}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    await waitFor(() => expect(comparisonLine()).toBeInTheDocument());
    await new Promise(resolve => setTimeout(resolve, 200));
    const asked = baselineDiffMock.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(baselineDiffMock.mock.calls.length).toBe(asked);
    // The opening ask and each choice's, once.
    expect(asked).toBeLessThanOrEqual(6);
    expect(comparisonLine()).toBeInTheDocument();
    expect(
      screen.queryByText("Nothing is published in this language now.")
    ).toBeNull();
  });
});
