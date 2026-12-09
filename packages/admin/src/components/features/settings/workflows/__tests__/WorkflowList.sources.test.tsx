/**
 * Settings › Workflows says where each workflow and each use of it comes from: the built-in
 * "Review" is "Built in" and a workflow from the site's code "Defined in code"; each collection
 * and Single using one is marked "Set in the Schema Builder" or "Defined in code"; a workflow
 * nothing uses yet says so; and a Schema Builder collection whose workflow fell back at this
 * start is warned of above the list, linking to it in the Builder. The plausible broken list:
 * every workflow "Defined in code", every use unmarked, an empty "Used by", or no warning.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type { WorkflowSummary } from "@admin/types/workflows";

import { WorkflowList } from "../WorkflowList";

import { EDITORIAL } from "./fixtures";

vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
const FALLBACK = {
  kind: "collection" as const,
  slug: "specials",
  workflow: "seasonal-review",
  reason: "missing" as const,
  why: "`seasonal-review` is not defined.",
};
vi.mock("@admin/services/workflowApi", () => ({
  listWorkflowFallbacks: async () => ({
    items: [FALLBACK],
    meta: {
      total: 1,
      page: 1,
      limit: 1,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
  }),
}));

/** The reader's Content menu, the one read the sidebar holds: Events isn't listed. */
const fetchContentMenu = vi.fn(async () => ({
  collections: [
    {
      id: "c1",
      name: "menu-items",
      label: "Menu item",
      labels: { singular: "Menu item", plural: "Menu items" },
    },
    { id: "c2", name: "posts", label: "Blog posts" },
    {
      id: "c3",
      name: "specials",
      label: "Special",
      labels: { singular: "Special", plural: "Specials" },
    },
  ],
  singles: [{ id: "s1", slug: "opening-hours", label: "Opening hours" }],
  groups: [],
}));
vi.mock("@admin/services/collectionApi", () => ({
  fetchContentMenu: () => fetchContentMenu(),
}));

/** The built-in Review, used by two Builder entities. */
const REVIEW: WorkflowSummary = {
  ...EDITORIAL,
  slug: "review",
  label: "Review",
  configPath: null,
  collections: ["menu-items"],
  singles: ["opening-hours"],
  setInBuilder: { collections: ["menu-items"], singles: ["opening-hours"] },
  builtIn: true,
};

/** A code workflow: one collection attached in code, one chosen in the Builder. */
const MENU: WorkflowSummary = {
  ...EDITORIAL,
  slug: "menu-signoff",
  label: "Menu sign-off",
  collections: ["posts", "events"],
  singles: [],
  setInBuilder: { collections: ["events"], singles: [] },
  builtIn: false,
};

/** Listed by the site and attached nowhere yet. */
const UNUSED: WorkflowSummary = {
  ...EDITORIAL,
  slug: "legal",
  label: "Legal",
  collections: [],
  singles: [],
  setInBuilder: { collections: [], singles: [] },
  builtIn: false,
};

const card = (label: string) =>
  screen.getByRole("heading", { name: label }).closest("li") as HTMLElement;

/** The card's header row: the workflow's name and the badge saying where it comes from. */
const header = (label: string) =>
  screen.getByRole("heading", { name: label }).parentElement as HTMLElement;

describe("where each workflow and each use comes from", () => {
  it("labels the built-in Review Built in and a code workflow Defined in code", () => {
    render(<WorkflowList workflows={[REVIEW, MENU]} />);
    expect(within(header("Review")).getByText("Built in")).toBeInTheDocument();
    expect(within(card("Review")).queryByText("Defined in code")).toBeNull();
    // The badge itself, not the "Defined in code" a use of it in code is marked with.
    expect(
      within(header("Menu sign-off")).getByText("Defined in code")
    ).toBeInTheDocument();
    expect(within(card("Menu sign-off")).queryByText("Built in")).toBeNull();
  });

  it("names each use as the Content menu does, by its address where the menu doesn't list it, and marks where it is chosen", async () => {
    fetchContentMenu.mockClear();
    render(<WorkflowList workflows={[REVIEW, MENU]} />);
    await within(card("Review")).findByText("Menu items");
    const uses = (label: string) =>
      within(card(label))
        .getAllByRole("listitem")
        .filter(item => item.textContent?.match(/Schema Builder|in code$/))
        .map(item => item.textContent);
    expect(uses("Review")).toEqual([
      "Menu itemsSet in the Schema Builder",
      "Opening hoursSet in the Schema Builder",
    ]);
    expect(uses("Menu sign-off")).toEqual([
      "Blog postsDefined in code",
      "eventsSet in the Schema Builder",
    ]);
    // One read names every use of every workflow.
    expect(fetchContentMenu).toHaveBeenCalledTimes(1);
  });

  it("says a workflow nothing uses yet is not used yet", () => {
    render(<WorkflowList workflows={[UNUSED]} />);
    expect(within(card("Legal")).getByText("Not used yet")).toBeInTheDocument();
    expect(within(card("Legal")).queryByText("Used by")).toBeNull();
  });

  it("warns of a Builder collection whose workflow fell back, linking to it in the Builder", async () => {
    render(<WorkflowList workflows={[REVIEW]} />);
    expect(
      await screen.findByText("Specials has no review workflow")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open Specials in the Schema Builder" })
    ).toHaveAttribute("href", "/admin/builder/collections/specials");
  });
});
