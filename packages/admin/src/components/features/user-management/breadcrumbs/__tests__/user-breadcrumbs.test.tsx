/**
 * The user fields screens' trail, Builders › User fields › Edit Field, links
 * Builders and User fields only where the schema builder is on, as those pages
 * are offered: elsewhere each is a plain label, so no crumb leads to an
 * address the admin does not offer. The Users screens keep Settings › Users.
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

const crumbs = () =>
  screen.getByRole("navigation").textContent?.replace(/\s+/g, " ").trim();

describe("the user fields screens' trail", () => {
  it("reads Builders › User fields on the list", () => {
    render(<UserBreadcrumbs currentPage="fields" />);
    expect(
      screen.getByRole("link", { name: "Builders" }).getAttribute("href")
    ).toBe("/admin/builder/collections");
    expect(screen.getByText("User fields")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "User fields" })).toBeNull();
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.queryByText("Users")).toBeNull();
  });

  it.each(["fields-create", "fields-edit"] as const)(
    "links User fields on %s where the builder is on",
    page => {
      render(<UserBreadcrumbs currentPage={page} />);
      expect(
        screen.getByRole("link", { name: "User fields" }).getAttribute("href")
      ).toBe("/admin/builder/user-fields");
      expect(screen.getByRole("link", { name: "Builders" })).toBeTruthy();
    }
  );

  it.each([
    ["fields", false],
    ["fields-create", false],
    ["fields-edit", false],
    ["fields-edit", undefined],
  ] as const)(
    "links neither Builders nor User fields on %s while the builder is not said to be on (%s)",
    (page, showBuilder) => {
      branding.showBuilder = showBuilder;
      render(<UserBreadcrumbs currentPage={page} />);
      expect(screen.queryByRole("link", { name: "User fields" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Builders" })).toBeNull();
      // The control: the crumbs are drawn, as text.
      expect(screen.getByText("User fields")).toBeTruthy();
      expect(screen.getByText("Builders")).toBeTruthy();
    }
  );
});

describe("the Users screens' trail", () => {
  it("keeps Settings › Users", () => {
    render(<UserBreadcrumbs currentPage="edit" />);
    expect(screen.getByRole("link", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Users" })).toBeTruthy();
    expect(crumbs()).not.toContain("Builders");
  });
});
