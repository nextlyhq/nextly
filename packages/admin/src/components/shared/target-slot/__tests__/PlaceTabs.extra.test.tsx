/**
 * Tabs of another place drawn in a place's strip: a surface that shows a
 * page's content inside its own (a document view showing the form's body)
 * puts its own place's tabs after the page's, in the same row, each kept and
 * shown as the page's own are, and never one the page already has.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminContributionsMeta } from "nextly/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerComponent } from "@admin/lib/plugins/component-registry";

import { PlaceTabs, type PlaceTabEntry } from "..";

const meta = vi.hoisted(() => ({
  contributions: undefined as AdminContributionsMeta | undefined,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ contributions: meta.contributions }),
}));

const FIRST = "@acme/a/admin#FirstTab";
registerComponent(FIRST, (() => <p>first body</p>) as never);

meta.contributions = {
  "user.detail": {
    tab: [
      {
        plugin: "@acme/a",
        id: "acme-a.first",
        kind: "tab",
        label: "First",
        component: FIRST,
      },
    ],
  },
} as AdminContributionsMeta;

/** One tab of another place, as `usePlaceTabs` gives it. */
function extra(id: string, label: string, body: string): PlaceTabEntry {
  return {
    id,
    label,
    trigger: label,
    leftOut: false,
    panel: <p>{body}</p>,
  };
}

function renderStrip(
  extraTabs: readonly PlaceTabEntry[],
  withheld = false
): void {
  render(
    <PlaceTabs
      place="user.detail"
      context={{ userId: "u1", shownUserId: "u2" }}
      contentLabel="General"
      extraTabs={extraTabs}
      withheld={withheld}
    >
      <p>page content</p>
    </PlaceTabs>
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("PlaceTabs with another place's tabs", () => {
  it("draws them after the place's own, in the same row, and shows each", async () => {
    renderStrip([extra("acme-c.extra", "Extra", "extra body")]);

    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "General",
      "First",
      "Extra",
    ]);
    await userEvent.click(screen.getByRole("tab", { name: "Extra" }));
    expect(screen.getByText("extra body")).toBeVisible();
    expect(screen.getByText("page content")).not.toBeVisible();
  });

  it("draws a tab the place already has once, the place's own", () => {
    renderStrip([
      extra("acme-a.first", "First again", "second copy"),
      extra("acme-c.extra", "Extra", "extra body"),
    ]);

    // The other extra tab is drawn, so the copy's absence is its being left
    // out rather than extra tabs being ignored.
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "General",
      "First",
      "Extra",
    ]);
    expect(screen.queryByText("second copy")).toBeNull();
  });

  it("draws none while the page's content is withheld", () => {
    renderStrip([extra("acme-c.extra", "Extra", "extra body")], true);

    expect(screen.queryByRole("tab", { name: "Extra" })).toBeNull();
    expect(screen.queryByText("extra body")).toBeNull();
  });
});
