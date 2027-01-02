/**
 * The "Waiting for my review" view: every part whose next step the reader may take and
 * that waits for them, across collections and Singles, each row naming its document (a link to it),
 * where it lives, its stage, whom it waits for and when it was submitted. Each stage is drawn by its
 * words after the shape of its kind, as the entry list draws it (`stageShapeOf`), read from what
 * the item says of its stage rather than from its name. With nothing waiting it says so; with more
 * waiting than one read counts, the count is a floor.
 *
 * The plausible broken view: the stage's words alone, or a kind read from fewer fields, which
 * draws a part sent back for changes as one still being written. The stages below are named as no
 * kind is.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import type { WaitingRow } from "@admin/hooks/queries/useWaitingForMe";

import { WaitingForMyReview } from "../WaitingForMyReview";

const { waiting } = vi.hoisted(() => ({
  waiting: vi.fn(),
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  useWaitingForMe: (args: { page: number; limit: number }) => waiting(args),
}));

/** What a row's stage shape is read from, for a stage in review unless named otherwise. */
const staged = (
  overrides: Partial<WaitingRow["staged"]> = {}
): WaitingRow["staged"] => ({
  stage: "legal",
  publishable: false,
  reviewStage: true,
  removedStage: null,
  lastMove: null,
  ...overrides,
});

const rows: WaitingRow[] = [
  {
    key: "collection:posts:e1:-",
    title: "Pricing FAQ",
    href: "/admin/collections/posts/e1",
    where: "Posts",
    stage: "Legal check",
    stageColour: null,
    staged: staged(),
    waitingFor: "Editors",
    submitted: "2026-11-02T10:00:00.000Z",
  },
  {
    key: "single:home:s1:=en",
    title: "Home",
    href: "/admin/singles/home",
    where: "Home (English)",
    stage: "In review",
    stageColour: null,
    staged: staged({ stage: "inReview" }),
    waitingFor: "You",
    submitted: "2026-11-03T10:00:00.000Z",
  },
];

describe("WaitingForMyReview", () => {
  it("lists each waiting part with a link to its document, where it lives, its stage and whom it waits for", () => {
    waiting.mockReturnValue({
      rows,
      total: 2,
      totalCapped: false,
      isLoading: false,
    });
    render(<WaitingForMyReview />);

    expect(
      screen.getByRole("heading", { name: "Waiting for my review" })
    ).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Waiting for my review" });
    const pricing = within(table).getByRole("row", { name: /Pricing FAQ/ });
    expect(
      within(pricing).getByRole("link", { name: "Pricing FAQ" })
    ).toHaveAttribute("href", "/admin/collections/posts/e1");
    expect(within(pricing).getByText("Posts")).toBeInTheDocument();
    expect(within(pricing).getByText("Legal check")).toBeInTheDocument();
    expect(within(pricing).getByText("Editors")).toBeInTheDocument();
    const home = within(table).getByRole("row", { name: /Home/ });
    expect(within(home).getByText("Home (English)")).toBeInTheDocument();
    expect(screen.getByText("2 waiting")).toBeInTheDocument();
  });

  it.each<[string, Partial<WaitingRow["staged"]>]>([
    ["drafting", { stage: "writing", reviewStage: false }],
    ["in-review", { stage: "legal", reviewStage: true }],
    ["approved", { stage: "cleared", reviewStage: false, publishable: true }],
    // Sent back: it stands in the same stage as a draft, and only its last move tells them apart.
    [
      "changes-requested",
      {
        stage: "writing",
        reviewStage: false,
        lastMove: { kind: "workflow-request-changes", to: "writing" },
      },
    ],
  ])(
    "draws a stage of the kind %s by its shape, beside its words",
    (shape, fields) => {
      waiting.mockReturnValue({
        rows: [
          {
            ...rows[0],
            stage: "Stage words",
            stageColour: "#16a34a",
            staged: staged(fields),
          },
        ],
        total: 1,
        totalCapped: false,
        isLoading: false,
      });
      render(<WaitingForMyReview />);

      const row = within(
        screen.getByRole("table", { name: "Waiting for my review" })
      ).getByRole("row", { name: /Pricing FAQ/ });
      const stage = row.querySelector("[data-stage-shape]");
      expect(stage).toHaveAttribute("data-stage-shape", shape);
      expect(stage).toHaveTextContent(/^Stage words$/);
      // The shape is for the eye; the words beside it are what is read.
      expect(stage?.querySelector("svg")).toHaveAttribute(
        "aria-hidden",
        "true"
      );
    }
  );

  it("draws a part whose last move into its stage was something else as still being written", () => {
    // Sent back once, then moved on and back by other steps: no longer waiting on the changes.
    waiting.mockReturnValue({
      rows: [
        {
          ...rows[0],
          staged: staged({
            stage: "writing",
            reviewStage: false,
            lastMove: { kind: "workflow-move", to: "writing" },
          }),
        },
      ],
      total: 1,
      totalCapped: false,
      isLoading: false,
    });
    const { container } = render(<WaitingForMyReview />);

    expect(container.querySelector("[data-stage-shape]")).toHaveAttribute(
      "data-stage-shape",
      "drafting"
    );
  });

  it("says when nothing waits for the reader", () => {
    waiting.mockReturnValue({
      rows: [],
      total: 0,
      totalCapped: false,
      isLoading: false,
    });
    render(<WaitingForMyReview />);

    expect(
      screen.getByText("Nothing waits for your review.")
    ).toBeInTheDocument();
  });

  it("draws placeholder rows while the list is read, with no count and no header over no rows", () => {
    waiting.mockReturnValue({
      rows: [],
      total: 0,
      totalCapped: false,
      isLoading: true,
    });
    render(<WaitingForMyReview />);

    // 🔴 Still reading: announced as loading, with neither a "0 waiting"
    // count nor a table named for the view, so it never reads as empty.
    const loading = screen.getByRole("status", {
      name: "Loading Waiting for my review",
    });
    // The placeholder itself: eight body rows, each with a cell for every
    // column the list draws.
    const [, placeholderBody] = within(loading).getAllByRole("rowgroup");
    const placeholderRows = within(placeholderBody!).getAllByRole("row");
    expect(placeholderRows).toHaveLength(8);
    for (const row of placeholderRows) {
      expect(within(row).getAllByRole("cell")).toHaveLength(5);
    }
    expect(
      screen.queryByRole("table", { name: "Waiting for my review" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/waiting$/)).not.toBeInTheDocument();
  });

  it("shows a count that is a floor as one", () => {
    waiting.mockReturnValue({
      rows,
      total: 1000,
      totalCapped: true,
      isLoading: false,
    });
    render(<WaitingForMyReview />);

    expect(screen.getByText("1000+ waiting")).toBeInTheDocument();
  });

  it("says a list it could not read failed, never that nothing waits", () => {
    waiting.mockReturnValue({
      rows: [],
      total: 0,
      totalCapped: false,
      hasNext: false,
      hasPrev: false,
      isLoading: false,
      error: new Error("The server is unavailable."),
    });
    render(<WaitingForMyReview />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The server is unavailable."
    );
    expect(
      screen.queryByText("Nothing waits for your review.")
    ).not.toBeInTheDocument();
  });

  it("reaches every page of the waiting work", async () => {
    waiting.mockImplementation(({ page }: { page: number }) => ({
      rows: page === 1 ? [rows[0]] : [rows[1]],
      total: 2,
      totalCapped: false,
      hasNext: page === 1,
      hasPrev: page > 1,
      isLoading: false,
      error: null,
    }));
    const user = userEvent.setup();
    render(<WaitingForMyReview />);

    expect(
      screen.getByRole("link", { name: "Pricing FAQ" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(waiting).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 })
    );
    expect(screen.getByRole("link", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
});
