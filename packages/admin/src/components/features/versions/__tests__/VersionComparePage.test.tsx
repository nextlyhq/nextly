/**
 * The comparison page. Three things it must not do, each of which reads as
 * working software while being wrong:
 *
 * paint one document's comparison under another document's heading; send a
 * viewer who may only READ the document to a page their permission refuses; and
 * nest a second primary landmark inside the one the dashboard shell provides.
 * The two versions are chosen by name in one card, "Compare" and "with".
 */
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

const { useVersionsMock, canMock, navigateMock, diffMountMock, baselineMock } =
  vi.hoisted(() => ({
    useVersionsMock: vi.fn(),
    canMock: vi.fn(),
    navigateMock: vi.fn(),
    diffMountMock: vi.fn(),
    baselineMock: vi.fn(),
  }));

/**
 * The server's answer for a baseline with nothing to compare with: what these
 * tests' documents say of every baseline, unless a test says otherwise. The
 * page's own opening ask (what is live against the newest) is refused too, so
 * it opens on the newest change.
 */
const NOTHING_TO_COMPARE = {
  data: undefined,
  error: Object.assign(new Error("Validation failed."), {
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
  }),
  isLoading: false,
  isError: true,
};

// Stubbed so these tests stay about the page. The real view fetches a diff of
// its own; what matters here is whether it is asked to START OVER.
//
// It records MOUNTS, not renders, and the distinction is the whole test. React
// re-renders a reused instance with the new props, so a stub recording renders
// sees the new document either way and cannot tell a remount from a reuse —
// which is the broken behaviour it exists to catch.
vi.mock("../diff/VersionDiffView", () => ({
  VersionDiffView: (props: Record<string, unknown>) => {
    // The props as they were at MOUNT, held in a ref so the effect below needs
    // no dependency on them. A ref is stable, so the empty dependency list is
    // honest rather than suppressed — and mount-time props are exactly what a
    // remount counter should record.
    const mounted = useRef(props);
    useEffect(() => {
      diffMountMock(mounted.current);
    }, []);
    return <div data-testid="diff-view" />;
  },
}));

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersions: (...a: unknown[]) => useVersionsMock(...a),
  // The rail's summary lines fetch one of these each. They are not what these
  // tests are about, so they answer nothing and stay quiet.
  useVersionDiff: () => ({ data: undefined, isLoading: false, isError: false }),
  // Read only for a version a refused baseline names; none is refused here.
  useVersion: () => ({ data: undefined }),
  // Asked for the page's opening pair and for the baselines its choices
  // offer; refused unless a test says otherwise.
  useBaselineDiff: (...a: unknown[]) => baselineMock(...a),
  scopeKey: (s: { kind: string; slug: string; entryId?: string }) => [
    s.kind,
    s.slug,
    s.entryId ?? "",
  ],
}));

// Marking a version seen is the page's own concern, tested beside its choices.
vi.mock("../useMarkVersionSeen", () => ({ useMarkVersionSeen: vi.fn() }));

vi.mock("@admin/hooks/useCan", () => ({
  useCan: (...a: unknown[]) => canMock(...a) as boolean,
}));

// Two languages configured, so whether the page offers Languages is the
// document's to say.
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: true,
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English" },
      { code: "es", label: "Spanish" },
    ],
    getLocale: () => undefined,
  }),
}));

vi.mock("@admin/lib/navigation", () => ({
  navigateTo: (...a: unknown[]) => navigateMock(...a),
}));

import { versionTime } from "../history-story-text";
import { VersionComparePage } from "../VersionComparePage";
import { versionsHref } from "../versions-href";

import {
  choose,
  offersVersion,
  openPicker,
  pickedValue,
  picker,
  pickerOptions,
  versionOption,
} from "./version-picker";

const row = (versionNo: number, locale: string | null = null) => ({
  id: `v${versionNo}`,
  versionNo,
  status: "draft" as const,
  isAutosave: false,
  label: null,
  locale,
  sourceVersionNo: null,
  createdBy: "u1",
  author: { id: "u1", name: "Ada Lovelace" },
  createdAt: new Date("2026-01-01").toISOString(),
  updatedAt: new Date("2026-01-01").toISOString(),
});

function listing(items: ReturnType<typeof row>[], overrides = {}) {
  return {
    data: { pages: [{ items }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    ...overrides,
  };
}

const collection = (entryId: string) => ({
  kind: "collection" as const,
  slug: "posts",
  entryId,
});

beforeEach(() => {
  vi.clearAllMocks();
  canMock.mockReturnValue(true);
  useVersionsMock.mockReturnValue(listing([row(9), row(8)]));
  baselineMock.mockReturnValue(NOTHING_TO_COMPARE);
});

describe("VersionComparePage — landmarks", () => {
  it("does not nest a second primary landmark", () => {
    // `DashboardLayout` already wraps every private page in the document's one
    // `main`. A second inside it makes landmark navigation announce two
    // primary regions on every comparison.
    const { container } = render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    expect(container.querySelectorAll("main")).toHaveLength(0);
    expect(
      screen.getByRole("region", { name: "Comparison" })
    ).toBeInTheDocument();
  });
});

describe("VersionComparePage — the way back", () => {
  it("leads back to the document when the viewer can edit it", () => {
    canMock.mockReturnValue(true);
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        documentTitle="Launch notes"
        listCrumb={{ label: "Posts", href: "/admin/collections/posts" }}
      />
    );

    const trail = screen.getByRole("navigation", { name: /breadcrumb/i });
    expect(within(trail).getByRole("link", { name: "Posts" })).toHaveAttribute(
      "href",
      "/admin/collections/posts"
    );
    expect(
      within(trail).getByRole("link", { name: "Launch notes" })
    ).toHaveAttribute("href", "/admin/collections/posts/e1");
    expect(within(trail).getByText("Compare")).toBeInTheDocument();
  });

  it("MUST NOT send a read-only viewer to a page their permission refuses", () => {
    // Reading a history needs `read-posts`; the editor needs `update-posts`. A
    // colleague can open a shared comparison, read it, and be sent to
    // permission-denied by the one way back always on screen.
    canMock.mockReturnValue(false);
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        documentTitle="Launch notes"
      />
    );

    expect(screen.getByRole("link", { name: "Launch notes" })).toHaveAttribute(
      "href",
      "/admin/collections/posts"
    );
  });

  /**
   * A stand-in name replaced by the real one changes width and moves every
   * crumb after it, so until the names are final the row is held blank. The
   * control is the test above: with them final, the same props draw the
   * trail whole.
   */
  it("holds the trail's row blank until its names are final", () => {
    canMock.mockReturnValue(true);
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        documentTitle="posts · e1"
        listCrumb={{ label: "posts", href: "/admin/collections/posts" }}
        trailKnown={false}
      />
    );

    expect(screen.queryByText("posts · e1")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: /breadcrumb/i })
    ).not.toBeInTheDocument();
    // The row is still there, as tall as the trail and hidden from both
    // sight and assistive technology, so the heading under it stays put.
    const held = document.querySelector('[aria-hidden="true"].invisible');
    expect(held?.querySelector("nav ol li")).not.toBeNull();
  });

  it("asks about the permission the edit route actually guards", () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );
    expect(canMock).toHaveBeenCalledWith("update-posts");
  });
});

describe("VersionComparePage — one comparison never paints under another", () => {
  it("starts over when the DOCUMENT changes under the same pair", () => {
    // Two entries' histories can carry the same version numbers, and the diff
    // query keeps previous data while the next one loads. Without the document
    // in the key the previous entry's comparison stays on screen under the new
    // entry's heading.
    const { rerender } = render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
        from={8}
        to={9}
      />
    );
    expect(diffMountMock).toHaveBeenCalledTimes(1);

    rerender(
      <VersionComparePage
        scope={collection("e2")}
        documentHref="/b"
        readOnlyHref="/list"
        from={8}
        to={9}
      />
    );

    // A second MOUNT is the evidence. Reusing the instance would leave the
    // previous document's diff painted while the new one loads.
    expect(diffMountMock).toHaveBeenCalledTimes(2);
    const scopes = (
      diffMountMock.mock.calls as [{ scope: { entryId: string } }][]
    ).map(([props]) => props.scope.entryId);
    expect(scopes).toEqual(["e1", "e2"]);
  });
});

describe("VersionComparePage — why there is nothing to compare", () => {
  it("MUST NOT tell a document with no versions that it has one", () => {
    // "There is only one version so far" was once said of an empty history,
    // because both were derived from the same empty pair.
    useVersionsMock.mockReturnValue(listing([]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
      />
    );

    const pane = within(screen.getByRole("region", { name: "Comparison" }));
    expect(pane.queryByText(/only one version so far/)).not.toBeInTheDocument();
    expect(pane.getByText(/nothing to compare yet/i)).toBeInTheDocument();
    // With nothing to choose, the choice is not offered.
    expect(screen.getByRole("combobox", { name: "with" })).toBeDisabled();
  });

  it("says a genuine single-version history is exactly that", () => {
    // The control: distinguishing the empty case must not stop this one being
    // reported, which is the ordinary reason a comparison cannot be drawn.
    useVersionsMock.mockReturnValue(listing([row(1)]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
      />
    );

    expect(screen.getByText(/only one version so far/)).toBeInTheDocument();
  });

  it("points at Load older versions when the predecessor is merely unfetched", () => {
    // Neither "no versions" nor "only one version" is true here, and both send
    // the reader to the wrong conclusion about their own document.
    useVersionsMock.mockReturnValue(listing([row(9)], { hasNextPage: true }));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
      />
    );

    expect(screen.getByText(/has not been loaded yet/)).toBeInTheDocument();
    expect(
      screen.queryByText(/only one version so far/)
    ).not.toBeInTheDocument();
    // And the control it points at is there.
    expect(
      screen.getByRole("button", { name: "Load older versions" })
    ).toBeInTheDocument();
  });
});

describe("VersionComparePage — a failed history is not an empty one", () => {
  it("does not call a history that failed to load an empty one", () => {
    // React Query clears `isLoading` on failure while the list stays empty, so
    // an empty history's answer could stand beside the failure.
    useVersionsMock.mockReturnValue(
      listing([], { isError: true, data: undefined })
    );

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
      />
    );

    expect(screen.queryByText(/nothing to compare yet/i)).toBeNull();
    expect(
      screen.getByText("This document's history could not be loaded.")
    ).toBeInTheDocument();
  });

  it("still shows the empty state for a document that genuinely has no history", () => {
    // The control: suppressing the empty state on failure must not suppress it
    // when the document really is new.
    useVersionsMock.mockReturnValue(listing([]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/a"
        readOnlyHref="/list"
      />
    );

    expect(screen.getByText(/nothing to compare yet/i)).toBeInTheDocument();
  });
});

describe("VersionComparePage — choosing the two versions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockReturnValue(true);
    useVersionsMock.mockReturnValue(listing([row(9), row(8), row(7)]));
  });

  /**
   * `navigateTo` skips a push only when its argument equals
   * `window.location.pathname`, and a target carrying `?from=&to=` never does.
   * So choosing the version already on screen pushed another identical entry,
   * and Back then walked through indistinguishable copies of one comparison
   * before leaving the page — which reads as a stuck Back button.
   */
  it("does not push a second entry for the comparison already shown", async () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={8}
        to={9}
      />
    );

    await choose("with", 9);
    await choose("Compare", 8);
    expect(navigateMock).not.toHaveBeenCalled();
  });

  /**
   * The control, and it has to be capable of the other answer: a DIFFERENT
   * pair still navigates. Without it the assertion above would pass on a page
   * whose choices no longer do anything at all.
   */
  it("compares with the older version chosen, keeping the newer one", async () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={8}
        to={9}
      />
    );

    await choose("Compare", 7);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 7, to: 9 })
    );
  });

  it("keeps the older version when the newer one chosen pairs with it", async () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={7}
        to={8}
      />
    );

    await choose("with", 9);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 7, to: 9 })
    );
  });

  it("keeps the older version the page resolved when the address named none", async () => {
    // The ordinary route names no pair: the page resolves one (here 9 and
    // 10), and the Compare picker shows its older side, so choosing another
    // version in "with" keeps that side rather than moving both.
    useVersionsMock.mockReturnValue(listing([row(10), row(9), row(8)]));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );
    expect(pickedValue("Compare")).toBe("9");

    await choose("with", 8);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 9, to: 8 })
    );
  });

  it("asks for the version before when the newer one chosen is the older one shown", async () => {
    // A version compared with itself says nothing.
    useVersionsMock.mockReturnValue(listing([row(10), row(9), row(8)]));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    await choose("with", 9);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: "previous", to: 9 })
    );
  });

  it("swaps the two versions, so the change reads the other way", async () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={7}
        to={9}
      />
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Swap the two versions" })
    );
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 9, to: 7 })
    );
  });

  it("swaps a pair the page resolved from the version before", async () => {
    // The past version's Compare opens `from=previous`: the page draws two
    // versions, and they can be swapped as any two can.
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from="previous"
        to={9}
      />
    );

    const swap = screen.getByRole("button", { name: "Swap the two versions" });
    expect(swap).toBeEnabled();
    await userEvent.click(swap);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 9, to: 8 })
    );
  });

  it("does not offer the version on the other side as the older one", async () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={8}
        to={9}
      />
    );

    const older = await pickerOptions("Compare");
    // A version compared with itself says nothing.
    expect(offersVersion(older, 9)).toBe(false);
    expect(offersVersion(older, 7)).toBe(true);
  });

  it("drops the address's language when the version chosen holds none", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9, null), row(8, "fr"), row(7, "fr")])
    );
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={7}
        to={8}
        locale="fr"
      />
    );

    await choose("with", 9);
    // The choice navigates, to the version before 9 in its own (no)
    // language, and the address's earlier language goes with it.
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: "previous", to: 9 })
    );
    expect(String(navigateMock.mock.calls[0]?.[0])).not.toContain("locale=");
  });

  it("offers no numbered older version until the newer one's language is known", async () => {
    // The newer version lies beyond the loaded page and no comparison has
    // been drawn yet: a number offered now could pair two languages.
    useVersionsMock.mockReturnValue(
      listing([row(9, "fr"), row(8, "de")], { hasNextPage: true })
    );
    // The server has what is published to compare version 20 with.
    baselineMock.mockImplementation(
      (ask: { baseline: string | null; to?: number }) =>
        ask.baseline === "published" && ask.to === 20
          ? {
              data: { from: 18, to: 20, fields: [] },
              isLoading: false,
              isError: false,
            }
          : NOTHING_TO_COMPARE
    );
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={19}
        to={20}
      />
    );

    const older = await pickerOptions("Compare");
    expect(offersVersion(older, 9)).toBe(false);
    expect(offersVersion(older, 8)).toBe(false);
    // The baselines the server answers for stay, since it pairs them itself.
    expect(older).toContain("Currently published");
  });

  it("offers older versions only in the newer one's language", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9, "fr"), row(8, "de"), row(7, "fr")])
    );
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={7}
        to={9}
      />
    );

    const older = await pickerOptions("Compare");
    expect(offersVersion(older, 7)).toBe(true);
    // A pair across two languages is one the server refuses.
    expect(offersVersion(older, 8)).toBe(false);
  });
});

describe("VersionComparePage — a failed next page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockReturnValue(true);
  });

  /**
   * An infinite query flips to `isError` when a LATER page fails, while
   * keeping the pages it already has. Treating that aggregate state as the
   * history failing would discard every version the reader already had for a
   * failure that lost nothing.
   */
  it("keeps the versions it already has when another page fails to load", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9), row(8)], {
        isError: true,
        isFetchNextPageError: true,
        hasNextPage: true,
      })
    );

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    const newer = await pickerOptions("with");
    expect(offersVersion(newer, 9)).toBe(true);
    expect(offersVersion(newer, 8)).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Older versions could not be loaded/
    );
  });

  /**
   * The control. A failure with NOTHING loaded is a genuine load failure and
   * must still be said as one — otherwise the assertion above would be
   * satisfied by a page that ignores errors entirely.
   */
  it("still reports a failure that left nothing on screen", async () => {
    useVersionsMock.mockReturnValue(listing([], { isError: true }));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    // No version is offered: "with" has none to open, and "Compare", opened,
    // lists none.
    expect(picker("with")).toBeDisabled();
    const older = await openPicker("Compare");
    expect(older.queryAllByRole("option", { name: /· v\d+$/ })).toHaveLength(0);
    expect(
      screen.getByText("This document's history could not be loaded.")
    ).toBeInTheDocument();
  });
});

describe("versionsHref — the address carries the language", () => {
  const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

  /**
   * The locale travels with the pair. A link shared from a French history has
   * to open the French comparison, named in French, for a reader whose editor
   * was last in English — the destination cannot recover the language from
   * `from` and `to` alone.
   */
  it("carries the locale beside the pair", () => {
    const href = versionsHref(scope, { from: 8, to: 9 }, "fr");
    expect(href).toContain("from=8");
    expect(href).toContain("to=9");
    expect(href).toContain("locale=fr");
  });

  /**
   * The control, and it decides the shape: a non-localized document must carry
   * NO locale rather than an empty one, which would read as a language that
   * failed to resolve rather than one never asked for.
   */
  it("omits the locale entirely when there is none", () => {
    const href = versionsHref(scope, { from: 8, to: 9 }, null);
    expect(href).toContain("from=8");
    expect(href).not.toContain("locale");
  });

  it("still addresses a history with no pair chosen", () => {
    expect(versionsHref(scope)).not.toContain("?");
    expect(versionsHref(scope, undefined, "fr")).toContain("locale=fr");
  });
});

describe("VersionComparePage — choosing a version keeps its language", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockReturnValue(true);
  });

  /**
   * The address is what the page is named from, so a navigation that drops the
   * locale sends the reader to a comparison headed in another language. A
   * history with no language filter lists every language, so the version
   * chosen is routinely not in the language on screen — which is why the
   * CHOSEN version's locale decides, rather than the current address's.
   */
  it("writes the chosen version's locale into the address", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9, "fr"), row(8, "fr"), row(7, "fr")])
    );

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    await choose("with", 8);
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(navigateMock.mock.calls[0]?.[0]).toContain("locale=fr");
  });

  /**
   * An address naming no language means the default one. Naming it on a choice
   * would be a change of language to the admin, whose access check then draws
   * the page anew and takes the focus from the control just used.
   */
  it("leaves an address naming no language as it is for a choice in the default one", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9, "en"), row(8, "en"), row(7, "en")])
    );

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    await choose("with", 8);
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(navigateMock.mock.calls[0]?.[0]).toContain("to=8");
    expect(navigateMock.mock.calls[0]?.[0]).not.toContain("locale=");
  });

  /**
   * The control. A document with no locale must produce no parameter — an
   * empty one reads as a language that failed to resolve rather than one never
   * asked for, and without this the assertion above would pass on a page that
   * always appended something.
   */
  it("writes no locale for a document that has none", async () => {
    useVersionsMock.mockReturnValue(listing([row(9), row(8), row(7)]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    await choose("with", 8);
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(navigateMock.mock.calls[0]?.[0]).not.toContain("locale");
  });
});

describe("VersionComparePage — the language its address names", () => {
  it("lists the versions of that language", () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        locale="de"
      />
    );

    expect(useVersionsMock).toHaveBeenCalledWith(
      expect.objectContaining({ locale: "de" })
    );
  });

  it("lists every language when the address names none", () => {
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    const calls = useVersionsMock.mock.calls as unknown as [
      { locale?: string },
    ][];
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[calls.length - 1][0].locale).toBeUndefined();
  });
});

describe("VersionComparePage — whether it offers Languages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockReturnValue(true);
  });

  it("offers Languages on a translated document, even when its versions loaded so far hold no language", () => {
    // A page of shared-field saves carries no language to tell a translated
    // document by; the document's own schema says.
    useVersionsMock.mockReturnValue(listing([row(9), row(8)]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        entityLocalized
      />
    );

    expect(
      screen.getByRole("combobox", { name: "Languages" })
    ).toBeInTheDocument();
  });

  it("offers none on a document that is not translated, whatever its versions say", () => {
    useVersionsMock.mockReturnValue(listing([row(9, "en"), row(8, "en")]));

    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
      />
    );

    expect(screen.queryByRole("combobox", { name: "Languages" })).toBeNull();
  });
});

describe("VersionComparePage — its two version choices", () => {
  /** A version with a name of its own. */
  const named = (versionNo: number, label: string) =>
    ({ ...row(versionNo), label }) as unknown as ReturnType<typeof row>;
  /** Twelve versions, the fifth named, so the choices are searchable. */
  const twelve = () =>
    Array.from({ length: 12 }, (_, i) => {
      const versionNo = 12 - i;
      return versionNo === 5 ? named(5, "Launch copy") : row(versionNo);
    });

  it("lists each version leading with its time and author, its name, and its number last", async () => {
    useVersionsMock.mockReturnValue(
      listing([row(9), named(8, "Launch copy"), row(7)])
    );
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={8}
        to={9}
      />
    );

    const when = versionTime(row(9).createdAt);
    const newer = await pickerOptions("with");
    expect(newer).toEqual([
      `${when} · Ada Lovelace · v9`,
      `${when} · Ada Lovelace · “Launch copy” · v8`,
      `${when} · Ada Lovelace · v7`,
    ]);
    // The control shows the choice as the list reads it.
    expect(picker("with")).toHaveTextContent(`${when} · Ada Lovelace · v9`);
    // The admin's select, with no search box while ten or fewer are listed.
    await openPicker("with");
    expect(
      screen.queryByRole("combobox", { name: "Search versions" })
    ).toBeNull();
  });

  it("can be searched past ten versions", async () => {
    useVersionsMock.mockReturnValue(listing(twelve()));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={11}
        to={12}
      />
    );

    const list = await openPicker("with");
    expect(list.getAllByRole("option")).toHaveLength(12);
    await userEvent.type(
      screen.getByRole("combobox", { name: "Search versions" }),
      "Launch"
    );

    expect(list.getAllByRole("option")).toHaveLength(1);
    await userEvent.click(
      list.getByRole("option", { name: /“Launch copy” · v5$/ })
    );
    // The older side stays, as it pairs with the version chosen.
    expect(navigateMock).toHaveBeenCalledWith(
      versionsHref(collection("e1"), { from: 11, to: 5 })
    );
  });

  it("is worked by keyboard alone, both choices", async () => {
    useVersionsMock.mockReturnValue(listing([row(9), row(8), row(7)]));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={8}
        to={9}
      />
    );

    // "with": opened with Enter, the next version reached with an arrow and
    // chosen with Enter; focus comes back to the control.
    picker("with").focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await userEvent.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("option", { name: versionOption(8) })
    ).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(navigateMock).toHaveBeenLastCalledWith(
      versionsHref(collection("e1"), { from: "previous", to: 8 })
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(picker("with")).toHaveFocus();

    // "Compare": the same, from 8 to the version before it.
    picker("Compare").focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await userEvent.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("option", { name: versionOption(7) })
    ).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(navigateMock).toHaveBeenLastCalledWith(
      versionsHref(collection("e1"), { from: 7, to: 9 })
    );
    expect(picker("Compare")).toHaveFocus();

    // Escape closes either without choosing.
    navigateMock.mockClear();
    picker("Compare").focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("is worked by keyboard alone past ten versions, typing to find one", async () => {
    useVersionsMock.mockReturnValue(listing(twelve()));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={11}
        to={12}
      />
    );

    for (const name of ["with", "Compare"] as const) {
      navigateMock.mockClear();
      picker(name).focus();
      await userEvent.keyboard("{Enter}");
      const search = await screen.findByRole("combobox", {
        name: "Search versions",
      });
      // Focus goes to the search box, where typing finds the version.
      expect(search).toHaveFocus();
      await userEvent.keyboard("Launch");
      await userEvent.keyboard("{Enter}");
      expect(navigateMock).toHaveBeenCalledTimes(1);
      expect(String(navigateMock.mock.calls[0]?.[0])).toMatch(
        name === "with" ? /to=5/ : /from=5/
      );
      expect(screen.queryByRole("listbox")).toBeNull();
    }
  });

  it("opens past ten versions with the arrows too, as the shorter list does", async () => {
    useVersionsMock.mockReturnValue(listing(twelve()));
    render(
      <VersionComparePage
        scope={collection("e1")}
        documentHref="/admin/collections/posts/e1"
        readOnlyHref="/admin/collections/posts"
        from={11}
        to={12}
      />
    );

    for (const key of ["{ArrowDown}", "{ArrowUp}"]) {
      picker("with").focus();
      await userEvent.keyboard(key);
      expect(await screen.findByRole("listbox")).toBeInTheDocument();
      expect(picker("with")).toHaveAttribute("aria-expanded", "true");
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("listbox")).toBeNull();
    }
  });
});
