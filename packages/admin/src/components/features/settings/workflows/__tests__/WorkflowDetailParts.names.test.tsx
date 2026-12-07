/**
 * A workflow's own page says who uses it under its title as the Workflows list names them: each
 * collection and Single by the Content menu's name, from its one cached read, and by its address
 * where the menu doesn't list it; and "Not used yet" where nothing does. The plausible broken
 * header: the addresses while the list shows names, or a read of its own for each.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { WorkflowSummary } from "@admin/types/workflows";

import { WorkflowHeaderDescription } from "../WorkflowDetailParts";

import { EDITORIAL } from "./fixtures";

/** The reader's Content menu: the `banner` Single isn't listed. */
const fetchContentMenu = vi.fn(async () => ({
  collections: [
    {
      id: "c1",
      name: "posts",
      label: "Post",
      labels: { singular: "Post", plural: "Blog posts" },
    },
    { id: "c2", name: "pages", label: "Pages" },
  ],
  singles: [],
  groups: [],
}));
vi.mock("@admin/services/collectionApi", () => ({
  fetchContentMenu: () => fetchContentMenu(),
}));

describe("the workflow page's Used by", () => {
  it("names each collection and Single as the list does, by its address where the menu doesn't list it", async () => {
    render(<WorkflowHeaderDescription workflow={EDITORIAL} />);
    expect(
      await screen.findByText("Used by Blog posts, Pages and banner")
    ).toBeInTheDocument();
    expect(fetchContentMenu).toHaveBeenCalledTimes(1);
  });

  it("says Not used yet where nothing uses it", () => {
    const unused: WorkflowSummary = {
      ...EDITORIAL,
      collections: [],
      singles: [],
    };
    render(<WorkflowHeaderDescription workflow={unused} />);
    expect(screen.getByText("Not used yet")).toBeInTheDocument();
  });
});
