/**
 * The comparison page opened with no versions named: the current draft
 * against what is live where both exist, otherwise the newest version against
 * the one before it, or the first version on its own; on a translated
 * document, the same rule in the language the address names.
 *
 * What is live is the server's to say, so it is stubbed at the hook as the
 * server answers: version 1 published, versions 2 to 4 drafts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

const { useVersionsMock, baselineMock } = vi.hoisted(() => ({
  useVersionsMock: vi.fn(),
  baselineMock: vi.fn(),
}));

// The comparison drawn, as its two versions.
vi.mock("../diff/VersionDiffView", () => ({
  VersionDiffView: (props: { from: number; to: number }) => (
    <div data-testid="diff-view">{`${props.from}-${props.to}`}</div>
  ),
}));

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersions: (...a: unknown[]) => useVersionsMock(...a),
  useBaselineDiff: (...a: unknown[]) => baselineMock(...a),
  useVersion: () => ({ data: undefined }),
  useVersionDiff: () => ({
    data: { fields: [] },
    isSuccess: true,
    isPlaceholderData: false,
    isLoading: false,
    isError: false,
  }),
  scopeKey: (s: { kind: string; slug: string; entryId?: string }) => [
    s.kind,
    s.slug,
    s.entryId ?? "",
  ],
}));

vi.mock("../useMarkVersionSeen", () => ({ useMarkVersionSeen: () => {} }));

vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    locales: [
      { code: "en", label: "English" },
      { code: "es", label: "Spanish" },
    ],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

import { VersionComparePage } from "../VersionComparePage";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

const row = (versionNo: number, status: string, locale: string | null) => ({
  id: `v${versionNo}`,
  versionNo,
  status,
  isAutosave: false,
  label: null,
  locale,
  sourceVersionNo: null,
  createdBy: "u1",
  author: { id: "u1", name: "Ada Lovelace" },
  createdAt: new Date("2026-01-01").toISOString(),
  updatedAt: new Date("2026-01-01").toISOString(),
});

function history(items: ReturnType<typeof row>[]) {
  useVersionsMock.mockReturnValue({
    data: { pages: [{ items }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  });
}

const NOTHING_LIVE = {
  data: undefined,
  isLoading: false,
  isError: true,
  error: Object.assign(new Error("Validation failed."), {
    status: 400,
    code: "VALIDATION_ERROR",
    data: {
      errors: [
        {
          path: "baseline",
          code: "NO_BASELINE",
          message:
            "This is the version that is published, so there is nothing else published to compare it with.",
        },
      ],
    },
  }),
};

/** The server: `published` is `live` for `to`, where there is one. */
function server(live: number | null) {
  baselineMock.mockImplementation(
    (ask: { baseline: string | null; to?: number }) =>
      ask.baseline === "published" && live !== null && ask.to !== undefined
        ? {
            data: {
              from: live,
              to: ask.to,
              fields: [],
              baseline: { name: "published", versionNo: live },
            },
            isLoading: false,
            isError: false,
          }
        : ask.baseline === null
          ? { data: undefined, isLoading: false, isError: false }
          : NOTHING_LIVE
  );
}

function renderPage(props: Record<string, unknown> = {}) {
  return render(
    <VersionComparePage
      scope={scope}
      documentHref="/admin/collections/posts/e1"
      readOnlyHref="/admin/collections/posts"
      {...props}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("VersionComparePage, opened with no versions named", () => {
  it("compares what is published with the current draft where both exist", () => {
    history([
      row(4, "draft", null),
      row(3, "draft", null),
      row(2, "draft", null),
      row(1, "published", null),
    ]);
    server(1);

    renderPage();

    // Asked of the server for the newest, which is the current draft.
    expect(baselineMock).toHaveBeenCalledWith(
      expect.objectContaining({ baseline: "published", to: 4 })
    );
    expect(screen.getByTestId("diff-view")).toHaveTextContent("1-4");
    expect(
      screen.getByText(/what is published \(version 1\)/i)
    ).toBeInTheDocument();
    // Said as the baseline it is, as the prototype opens: published → draft.
    expect(screen.getByRole("combobox", { name: "Compare" })).toHaveValue(
      "published"
    );
  });

  it("compares the newest version with the one before it where there is no draft", () => {
    // Version 3 is what is published: the server has nothing else published
    // to compare it with, so the page opens on the change it made.
    history([
      row(3, "published", null),
      row(2, "draft", null),
      row(1, "published", null),
    ]);
    server(null);

    renderPage();

    expect(screen.getByTestId("diff-view")).toHaveTextContent("2-3");
    // The fallback is a pair of versions, and says so.
    expect(screen.getByRole("combobox", { name: "Compare" })).toHaveValue("2");
    // The fallback is the page's own choice, not a refusal to show.
    expect(
      screen.queryByText(/nothing else published to compare it with/)
    ).toBeNull();
  });

  it("shows the first version on its own where it is the only one", () => {
    history([row(1, "draft", null)]);
    server(null);

    renderPage();

    expect(
      screen.getByText(
        "There is only one version so far, so there is nothing to compare it with."
      )
    ).toBeInTheDocument();
    // Nothing to ask the server: one version pairs with nothing.
    for (const call of baselineMock.mock.calls) {
      expect((call[0] as { to?: number }).to).toBeUndefined();
    }
  });

  it("applies the same rule in the language the address names", () => {
    // English is published (version 5); in Spanish, version 2 is published
    // and version 6 is its draft. The Spanish history lists Spanish alone.
    history([row(6, "draft", "es"), row(2, "published", "es")]);
    server(2);

    renderPage({ locale: "es" });

    expect(baselineMock).toHaveBeenCalledWith(
      expect.objectContaining({ baseline: "published", to: 6, locale: "es" })
    );
    // What is live in Spanish against the Spanish draft: never two drafts,
    // never English.
    expect(screen.getByTestId("diff-view")).toHaveTextContent("2-6");
  });

  it("offers the same choices as a past version's bar", () => {
    history([
      row(4, "draft", null),
      row(3, "draft", null),
      row(2, "draft", null),
      row(1, "published", null),
    ]);
    server(1);

    renderPage();

    const compare = screen.getByRole("combobox", { name: "Compare" });
    const options = within(compare)
      .getAllByRole("option")
      .map(option => option.textContent);
    // The server answers only for what is published here.
    expect(options.slice(0, 2)).toEqual([
      "The version before",
      "Currently published",
    ]);
    expect(options).not.toContain("Current draft");
  });
});
