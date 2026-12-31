/**
 * The dashboard kit's cards link to the schema builder's screens only for a
 * reader who may open them: one the server lets change the schema. For anyone
 * else, for a reader whose answer has not arrived, and where a site draws the
 * kit outside the admin's providers, the Entries, Models, Field Groups and
 * Singles cards keep their figures without a link, and the empty content
 * card offers no way to start one.
 *
 * The plausible broken card links everyone to the builder, which refuses a
 * reader who may not change the schema with "You don't have access to this
 * page".
 *
 * @module components/features/dashboard/builder-links.test
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DashboardStats } from "@admin/types/dashboard/stats";

/** The workspace answer the cards are given; `"no provider"` asks the real hook outside any provider. */
const reader = vi.hoisted(() => ({
  workspace: {} as
    | { showBuilder?: boolean; mayChangeSchema?: boolean }
    | "no provider",
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/context/providers/BrandingProvider")
    >();
  return {
    ...actual,
    useBranding: () =>
      reader.workspace === "no provider"
        ? actual.useBranding()
        : reader.workspace,
  };
});

const stats = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("@admin/hooks/queries", () => ({
  useDashboardStats: () => ({
    data: stats.data,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/queries/useDashboardStats", () => ({
  useDashboardStats: () => ({
    data: stats.data,
    isLoading: false,
    error: null,
  }),
}));

const { ProjectStatsGrid } = await import("./ProjectStatsGrid");
const { ContentStatusWidget } = await import("./ContentStatusWidget");

const SUMMARY: DashboardStats = {
  content: {
    totalEntries: 12,
    totalMedia: 13,
    contentTypes: 14,
    recentChanges24h: 15,
  },
  status: { published: 0, draft: 0 },
  collectionCounts: [],
  users: 21,
  roles: 22,
  permissions: 23,
  fieldGroups: 24,
  singles: 25,
  apiKeys: 26,
};

const SCHEMA_CHANGER = { showBuilder: true, mayChangeSchema: true };
const NON_CHANGER = { showBuilder: true, mayChangeSchema: false };

/** Where the card titled `title` links, or null where it is drawn without one. */
function cardLink(title: string): string | null {
  const card = screen.getByText(title);
  return card.closest("a")?.getAttribute("href") ?? null;
}

beforeEach(() => {
  reader.workspace = {};
  stats.data = SUMMARY;
});

describe("the project figures' model cards", () => {
  it("link to the builder's lists for a reader who may change the schema", () => {
    reader.workspace = SCHEMA_CHANGER;
    render(<ProjectStatsGrid />);

    expect(cardLink("Entries")).toBe("/admin/builder/collections");
    expect(cardLink("Models")).toBe("/admin/builder/collections");
    expect(cardLink("Field Groups")).toBe("/admin/builder/field-groups");
    expect(cardLink("Singles")).toBe("/admin/builder/singles");
  });

  it.each([
    ["a reader who may not change the schema", NON_CHANGER],
    ["a reader whose answer has not arrived", {}],
    ["a site drawing the kit outside the admin's providers", "no provider"],
  ] as const)("keep their figures without a link for %s", (_who, workspace) => {
    reader.workspace = workspace;
    render(<ProjectStatsGrid />);

    for (const title of ["Entries", "Models", "Field Groups", "Singles"]) {
      expect(cardLink(title)).toBeNull();
    }
    // The control: the figures are drawn, and a card the reader may open still links.
    expect(screen.getByText("25")).toBeTruthy();
    expect(cardLink("Media")).toBe("/admin/media");
  });
});

describe("the empty content card", () => {
  it("offers the Collections screen to a reader who may change the schema", () => {
    reader.workspace = SCHEMA_CHANGER;
    render(<ContentStatusWidget />);

    expect(
      screen
        .getByRole("link", { name: /Launch Initial Entry/ })
        .getAttribute("href")
    ).toBe("/admin/builder/collections");
  });

  it.each([
    ["a reader who may not change the schema", NON_CHANGER],
    ["a reader whose answer has not arrived", {}],
    ["a site drawing the kit outside the admin's providers", "no provider"],
  ] as const)("offers no way to start one to %s", (_who, workspace) => {
    reader.workspace = workspace;
    render(<ContentStatusWidget />);

    expect(
      screen.queryByRole("link", { name: /Launch Initial Entry/ })
    ).toBeNull();
    // The control: the empty card is drawn.
    expect(screen.getByText("No active content detected")).toBeTruthy();
  });
});
