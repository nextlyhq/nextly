/**
 * The Needs your attention card's rows: each item's severity by shape, its
 * label and count, its reason and one Review; a failed item's "Not all
 * checked" with a Retry that asks the card again; no control that dismisses
 * an item; and every item drawn, however many there are, with nothing folded
 * behind "Show N more".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inFrame } from "@admin/components/features/widgets/__tests__/in-frame";
import { HiddenWhileEmptyContext } from "@admin/components/features/widgets/hidden-while-empty";
import { fireEvent, render, screen, within } from "@admin/__tests__/utils";

import type { ReleaseListResponse } from "@admin/services/releaseApi";

import { NeedsAttention } from "./NeedsAttention";

// The releases a release row names, read from the Releases list's own Needs
// attention tab; answered with none unless a test says otherwise.
const releaseReads = vi.hoisted(() => ({ fetchReleases: vi.fn() }));
vi.mock("@admin/services/releaseApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/releaseApi")
  >("@admin/services/releaseApi");
  return { ...actual, fetchReleases: releaseReads.fetchReleases };
});

function releasesAnswer(
  items: readonly { id: string; title: string; state: string }[]
): ReleaseListResponse {
  return {
    items,
    meta: { total: items.length, page: 1, limit: 3 },
  } as unknown as ReleaseListResponse;
}

beforeEach(() => {
  releaseReads.fetchReleases.mockReset();
  releaseReads.fetchReleases.mockResolvedValue(releasesAnswer([]));
});

const STOPPED = {
  id: "core/stopped-releases",
  kind: "stopped",
  label: "Releases that stopped",
  count: 1,
  severity: "critical",
  link: "releases?tab=attention&reason=stopped",
  reason: "A scheduled publish failed.",
};
const OVERDUE = {
  id: "core/overdue-releases",
  kind: "overdue",
  label: "Overdue releases",
  count: 2,
  severity: "critical",
  link: "releases?tab=attention&reason=overdue",
  reason: "Still scheduled after its time.",
};
const SEO = {
  id: "seo/missing-descriptions",
  kind: "plugin",
  label: "Pages with no description",
  count: 120,
  atLeast: true,
  severity: "warning",
  link: "collections/pages",
};

function draw(
  items: readonly object[],
  props: { refreshing?: boolean; retry?: () => void; revealed?: boolean } = {}
) {
  const card = inFrame(
    <NeedsAttention
      widgetId="core/needs-attention"
      placementId="attention"
      settings={{}}
      size={{ w: 8, h: 3, tier: "medium" }}
      data={{ items }}
      refreshing={props.refreshing ?? false}
      retry={props.retry ?? (() => undefined)}
    />,
    "Needs your attention"
  );
  // As the dashboard holds it: a card it drew without at first, then showed.
  return render(
    props.revealed === true ? (
      <HiddenWhileEmptyContext.Provider
        value={{
          hidden: new Set(),
          revealed: new Set(["attention"]),
          hiddenWhenAnswerEmpty: new Set(),
        }}
      >
        {card}
      </HiddenWhileEmptyContext.Provider>
    ) : (
      card
    )
  );
}

const plugin = (n: number) => ({
  ...SEO,
  id: `seo/item-${n}`,
  label: `Item ${n}`,
  count: n,
});

afterEach(() => vi.restoreAllMocks());

describe("NeedsAttention's release rows", () => {
  it("names each stopped release under its row, linked to its page, from the stopped part of Needs attention", async () => {
    releaseReads.fetchReleases.mockImplementation(
      (params: { reason?: string }) =>
        Promise.resolve(
          params.reason === "stopped"
            ? releasesAnswer([
                { id: "r-1", title: "Autumn launch", state: "blocked" },
              ])
            : releasesAnswer([])
        )
    );
    draw([STOPPED, SEO]);
    const [stopped] = screen.getAllByTestId("needs-attention-item");

    const named = await within(stopped).findByRole("link", {
      name: "Autumn launch",
    });
    expect(named.getAttribute("href")).toMatch(/\/releases\/r-1$/);
    expect(releaseReads.fetchReleases).toHaveBeenCalledWith(
      expect.objectContaining({ tab: "attention", reason: "stopped" })
    );
  });

  it("names each overdue release under its row", async () => {
    releaseReads.fetchReleases.mockImplementation(
      (params: { reason?: string }) =>
        Promise.resolve(
          params.reason === "overdue"
            ? releasesAnswer([
                { id: "r-2", title: "Spring sale", state: "scheduled" },
                { id: "r-3", title: "Price change", state: "scheduled" },
              ])
            : releasesAnswer([])
        )
    );
    draw([OVERDUE]);
    const [overdue] = screen.getAllByTestId("needs-attention-item");

    expect(
      await within(overdue).findByRole("link", { name: "Spring sale" })
    ).toBeInTheDocument();
    expect(
      within(overdue).getByRole("link", { name: "Price change" })
    ).toBeInTheDocument();
  });

  // The names arrive on a read of their own after the card has drawn. The
  // property separating this from a plausible broken card is that the line
  // is in place, empty and of the names' own classes, before they arrive: a
  // card that drew nothing until then would push every row under the release
  // row down when the names land.
  it("holds the names' line, empty, while their read is on its way, and draws the names in it", async () => {
    let answer: (value: ReleaseListResponse) => void = () => {};
    releaseReads.fetchReleases.mockImplementation(
      () =>
        new Promise<ReleaseListResponse>(resolve => {
          answer = resolve;
        })
    );
    draw([STOPPED, SEO]);
    const [stopped] = screen.getAllByTestId("needs-attention-item");
    const held = stopped.querySelector(
      "[aria-hidden='true'].pb-2.pl-9.text-xs"
    );
    expect(held).not.toBeNull();
    expect(held?.textContent?.trim()).toBe("");

    answer(
      releasesAnswer([{ id: "r-1", title: "Autumn launch", state: "blocked" }])
    );
    const names = await within(stopped).findByRole("list", {
      name: "Stopped releases",
    });
    // The same line: the classes that size it are the held one's.
    expect(names.className).toContain("pb-2 pl-9 text-xs");
    expect(
      stopped.querySelector("[aria-hidden='true'].pb-2.pl-9.text-xs")
    ).toBeNull();
  });

  it("reads no releases for a row that is not about releases", () => {
    draw([SEO]);
    expect(releaseReads.fetchReleases).not.toHaveBeenCalled();
  });
});

describe("NeedsAttention", () => {
  it("draws each item with its severity, label and count, reason and one Review, in the answer's order", () => {
    draw([OVERDUE, SEO]);
    const [overdue, seo] = screen.getAllByTestId("needs-attention-item");

    expect(
      within(overdue).getByTestId("needs-attention-critical")
    ).toHaveTextContent("Critical");
    expect(within(overdue).getByTestId("entity-row-title")).toHaveTextContent(
      "Overdue releases · 2"
    );
    expect(within(overdue).getByTestId("entity-row-meta")).toHaveTextContent(
      "Still scheduled after its time."
    );
    const review = within(overdue).getByRole("link", {
      name: "Review overdue releases",
    });
    expect(review).toHaveTextContent("Review");
    expect(review.getAttribute("href")).toMatch(
      /\/releases\?tab=attention&reason=overdue$/
    );

    // Each mark in its status's text colour, never a tinted shade.
    expect(within(overdue).getByTestId("needs-attention-mark")).toHaveClass(
      "text-danger-text"
    );
    expect(within(seo).getByTestId("needs-attention-mark")).toHaveClass(
      "text-warning-text"
    );

    // A plugin's warning: a triangle rather than a circle, its floor capped at "99+", and no
    // reason line when the plugin gave none.
    expect(
      within(seo).getByTestId("needs-attention-warning")
    ).toHaveTextContent("Warning");
    expect(within(seo).queryByTestId("needs-attention-critical")).toBeNull();
    expect(within(seo).getByTestId("entity-row-title")).toHaveTextContent(
      "Pages with no description · 99+"
    );
    expect(within(seo).queryByTestId("entity-row-meta")).toBeNull();
    expect(
      within(seo).getByRole("link", {
        name: "Review pages with no description",
      })
    ).toBeInTheDocument();
  });

  it("offers nothing that dismisses or marks an item read, and never says all is clear", () => {
    draw([STOPPED, SEO]);
    for (const row of screen.getAllByTestId("needs-attention-item")) {
      // Review is the one control a row has.
      expect(
        within(row)
          .getAllByRole("link")
          .map(link => link.textContent)
      ).toEqual(["Review"]);
      expect(within(row).queryByRole("button")).toBeNull();
    }
    expect(screen.queryByText(/dismiss|mark (as )?read|all clear/i)).toBeNull();
  });

  it("says a failed item went unchecked, with a Retry that asks the card again once", () => {
    const retry = vi.fn();
    const { rerender } = draw([{ ...OVERDUE, count: 0, failed: true }], {
      retry,
    });
    const row = screen.getByTestId("needs-attention-item");

    expect(within(row).getByText("Overdue releases")).toBeInTheDocument();
    expect(
      within(row).getByTestId("needs-attention-unchecked")
    ).toHaveTextContent("Not all checked·Retry");
    // No number for a count that is unknown, and no Review into a list that was not read.
    expect(within(row).queryByText(/·\s*0/)).toBeNull();
    expect(within(row).queryByRole("link")).toBeNull();

    const button = within(row).getByRole("button", {
      name: "Retry overdue releases",
    });
    button.focus();
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);

    // While the card is asked again Retry keeps its focus and asks nothing more.
    rerender(
      inFrame(
        <NeedsAttention
          widgetId="core/needs-attention"
          placementId="attention"
          settings={{}}
          size={{ w: 8, h: 3, tier: "medium" }}
          data={{ items: [{ ...OVERDUE, count: 0, failed: true }] }}
          refreshing
          retry={retry}
        />,
        "Needs your attention"
      )
    );
    const waiting = screen.getByRole("button", {
      name: "Retry overdue releases",
    });
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    expect(waiting).toHaveFocus();
    fireEvent.click(waiting);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("draws every one of seven items where it shares no row, with nothing in its footer", () => {
    // Laid out as a body two 52 px rows tall, so a card that folded what its body does not hold,
    // rather than what its row does not, would draw fewer than seven and a "View all".
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const height =
          this.getAttribute("data-testid") === "widget-card-body" ? 104 : 52;
        return DOMRect.fromRect({ width: 600, height });
      }
    );
    const items = [
      STOPPED,
      OVERDUE,
      plugin(5),
      plugin(4),
      plugin(3),
      plugin(2),
      plugin(1),
    ];
    draw(items);
    expect(
      screen
        .getAllByTestId("needs-attention-item")
        .map(row => within(row).getByTestId("entity-row-title").textContent)
    ).toEqual([
      "Releases that stopped · 1",
      "Overdue releases · 2",
      "Item 5 · 5+",
      "Item 4 · 4+",
      "Item 3 · 3+",
      "Item 2 · 2+",
      "Item 1 · 1+",
    ]);
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull();
    expect(screen.queryByText(/more items? shown/)).toBeNull();
    expect(
      within(screen.getByTestId("widget-card-footer")).queryByRole("button")
    ).toBeNull();
  });

  it("carries how many items there are beside its title, read with it", () => {
    draw([STOPPED, OVERDUE, SEO]);
    expect(screen.getByTestId("widget-card-title-count")).toHaveTextContent(
      "3"
    );
    expect(
      screen.getByRole("region", { name: "Needs your attention, 3 items" })
    ).toBeInTheDocument();
  });

  it("says how many items need the reader when it joined the dashboard while they were on it", () => {
    draw([STOPPED, OVERDUE], { revealed: true });
    expect(screen.getByText("2 items need your attention")).toBeInTheDocument();
  });

  it("says nothing of arriving when it was drawn from the start", () => {
    draw([STOPPED, OVERDUE]);
    expect(screen.queryByText(/need your attention/)).toBeNull();
  });

  it("draws the database's danger and couldn't-check items with How to fix, opening the docs in a new tab", () => {
    const docs = "https://nextlyhq.com/docs/database/encrypted-connections";
    draw([
      {
        id: "core/system-connection-unencrypted",
        kind: "system",
        label: "Database connection is not encrypted",
        count: 1,
        single: true,
        severity: "critical",
        reason: "Passwords and data cross the network as plain text.",
        help: docs,
      },
      {
        id: "core/system-connection-unchecked",
        kind: "system",
        label: "Couldn't check the database connection's encryption",
        count: 1,
        single: true,
        severity: "warning",
        reason: "It may cross the network as plain text.",
        help: docs,
      },
    ]);
    const [danger, unchecked] = screen.getAllByTestId("needs-attention-item");
    expect(within(danger).getByTestId("needs-attention-critical")).toBeTruthy();
    expect(danger.textContent).toContain(
      "Database connection is not encrypted"
    );
    expect(danger.textContent).not.toContain("· 1");
    expect(danger.textContent).toContain(
      "Passwords and data cross the network as plain text."
    );
    expect(
      within(unchecked).getByTestId("needs-attention-warning")
    ).toBeTruthy();
    for (const [row, label] of [
      [danger, "database connection is not encrypted"],
      [unchecked, "couldn't check the database connection's encryption"],
    ] as const) {
      const fix = within(row).getByRole("link", {
        name: `How to fix: ${label}`,
      });
      expect(fix.textContent).toBe("How to fix");
      expect(fix.getAttribute("href")).toBe(docs);
      expect(fix.getAttribute("target")).toBe("_blank");
      expect(fix.getAttribute("rel")).toContain("noopener");
    }
  });
});

describe("NeedsAttention held to its row", () => {
  const ITEM_PX = 60;
  const ROOM_PX = 150;

  /**
   * Lays the card out as a dashboard row does: each item 60 px tall, one under the other, the
   * held list 150 px of room, and the cells in the row side by side at one top.
   */
  function layOut() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const cell = (this.getAttribute("data-testid") ?? "").startsWith(
          "widget-cell-"
        );
        return DOMRect.fromRect({ y: 0, width: 600, height: cell ? 300 : 0 });
      }
    );
    const isItem = (element: HTMLElement) =>
      element.getAttribute("data-testid") === "needs-attention-item";
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return isItem(this) ? ITEM_PX : 0;
      }
    );
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
      function (this: HTMLElement) {
        if (!isItem(this) || this.parentElement === null) return 0;
        return Array.from(this.parentElement.children).indexOf(this) * ITEM_PX;
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("data-testid") === "needs-attention-frame"
          ? ROOM_PX
          : 0;
      }
    );
  }

  /** The card in a dashboard cell, with another card's cell beside it or not. */
  function drawInRow(items: readonly object[], beside: boolean) {
    return render(
      <div>
        {beside && <div data-testid="widget-cell-core/setup" />}
        <div data-testid="widget-cell-core/needs-attention">
          {inFrame(
            <NeedsAttention
              widgetId="core/needs-attention"
              placementId="attention"
              settings={{}}
              size={{ w: 6, h: 3, tier: "medium" }}
              data={{ items }}
              refreshing={false}
              retry={() => undefined}
            />,
            "Needs your attention"
          )}
        </div>
      </div>
    );
  }

  const FIVE = [STOPPED, OVERDUE, plugin(3), plugin(2), plugin(1)];

  /** The titles of the items a reader is shown, in order. */
  function shownTitles(scope: HTMLElement = document.body) {
    return within(scope)
      .getAllByTestId("needs-attention-item")
      .filter(row => row.getAttribute("aria-hidden") !== "true")
      .map(row => within(row).getByTestId("entity-row-title").textContent);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the items that fit beside the card in its row, most urgent first, and offers the rest", () => {
    layOut();
    drawInRow(FIVE, true);
    // 150 px holds two 60 px items whole.
    expect(shownTitles()).toEqual([
      "Releases that stopped · 1",
      "Overdue releases · 2",
    ]);
    const hidden = screen
      .getAllByTestId("needs-attention-item")
      .filter(row => row.getAttribute("aria-hidden") === "true");
    expect(hidden).toHaveLength(3);
    for (const row of hidden) expect(row).toHaveAttribute("inert");
    const viewAll = within(screen.getByTestId("widget-card-footer")).getByRole(
      "button",
      { name: "View all, 5 items need your attention" }
    );
    expect(viewAll).toHaveTextContent("View all (5)");

    fireEvent.click(viewAll);
    const dialog = screen.getByRole("dialog", { name: "Needs your attention" });
    expect(shownTitles(dialog)).toEqual([
      "Releases that stopped · 1",
      "Overdue releases · 2",
      "Item 3 · 3+",
      "Item 2 · 2+",
      "Item 1 · 1+",
    ]);
  });

  it("shows its most urgent item however little room its row leaves", () => {
    layOut();
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(10);
    drawInRow(FIVE, true);
    expect(shownTitles()).toEqual(["Releases that stopped · 1"]);
  });

  it("shows every item, with nothing in its footer, where it stands alone in its row", () => {
    layOut();
    drawInRow(FIVE, false);
    expect(shownTitles()).toHaveLength(5);
    expect(screen.queryByTestId("needs-attention-view-all")).toBeNull();
  });
});
