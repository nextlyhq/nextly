// @vitest-environment jsdom
/**
 * One breadcrumb on every Page Builder screen. The plugin's own pages (Fonts,
 * Settings, Connected fields to fix) draw the admin's own trail, in the top
 * bar as the admin's lists and documents draw theirs, starting at "Page
 * Builder" and linking to the overview. The admin starts the trail of every
 * collection the plugin's own menu entry lists at that same step, named by
 * the plugin's label and linking where its entry opens (its landing, the
 * overview), so Components, its documents and these pages share one parent.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OVERVIEW_PAGE_HREF } from "../overview/contract";

const drawn = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  Breadcrumbs: ({ items }: { items: unknown[] }) => {
    drawn.items = items;
    return null;
  },
}));

const { PageBuilderBreadcrumb } = await import("./page-breadcrumb");

afterEach(() => {
  cleanup();
  drawn.items = [];
});

describe("the Page Builder's breadcrumb", () => {
  it("is the admin's trail: Page Builder, linking to the overview, then the page", () => {
    render(<PageBuilderBreadcrumb page="Fonts" />);
    expect(drawn.items).toEqual([
      { label: "Page Builder", href: OVERVIEW_PAGE_HREF },
      { label: "Fonts" },
    ]);
  });

});
