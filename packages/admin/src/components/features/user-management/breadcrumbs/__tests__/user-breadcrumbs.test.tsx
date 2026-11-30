/**
 * The user fields screens' trail, Settings › Users › Fields › Edit Field,
 * links Fields to its page only where the schema builder is on, as that page
 * is offered: elsewhere it is a plain label, so no crumb leads to an address
 * the admin does not offer.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserBreadcrumbs } from "..";

/** What the server says of the schema builder, as the branding answer carries it. */
const branding = vi.hoisted(() => ({
  showBuilder: undefined as boolean | undefined,
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ showBuilder: branding.showBuilder }),
}));
vi.mock("@admin/hooks/useSettingsLanding", () => ({
  useSettingsLanding: () => "/admin/settings",
}));

beforeEach(() => {
  branding.showBuilder = true;
});

describe("the user fields screens' trail", () => {
  it.each(["fields-create", "fields-edit"] as const)(
    "links Fields on %s where the builder is on",
    page => {
      render(<UserBreadcrumbs currentPage={page} />);
      expect(
        screen.getByRole("link", { name: "Fields" }).getAttribute("href")
      ).toBe("/admin/users/fields");
    }
  );

  it.each([
    ["fields-create", false],
    ["fields-edit", false],
    ["fields-edit", undefined],
  ] as const)(
    "shows Fields on %s as a plain label while the builder is not said to be on (%s)",
    (page, showBuilder) => {
      branding.showBuilder = showBuilder;
      render(<UserBreadcrumbs currentPage={page} />);
      expect(screen.queryByRole("link", { name: "Fields" })).toBeNull();
      // The control: the crumb is drawn, as text.
      expect(screen.getByText("Fields")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Users" })).toBeTruthy();
    }
  );
});
