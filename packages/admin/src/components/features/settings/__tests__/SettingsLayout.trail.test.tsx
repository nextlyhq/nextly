/**
 * A settings page's trail starts at Settings, which has a page of its own and
 * so is a link, then the page's parent where it has one, then the page; it
 * names no Dashboard step before it.
 */
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";

import { SettingsLayout } from "../SettingsLayout";

/** The trail's steps as read, separators left out. */
function steps(): (string | undefined)[] {
  const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
  return within(trail)
    .getAllByRole("listitem")
    .map(item => item.textContent?.trim());
}

describe("a settings page's trail", () => {
  it("starts at Settings, a link, and names the page last", () => {
    renderWithProviders(
      <SettingsLayout title="General" crumb="General">
        <p>Body</p>
      </SettingsLayout>
    );

    expect(steps()).toEqual(["Settings", "General"]);
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(trail).getByRole("link", { name: "Settings" })
    ).toHaveAttribute("href", "/admin/settings");
    expect(within(trail).queryByText(/Dashboard/)).toBeNull();
  });

  it("puts the page's parent between Settings and the page", () => {
    renderWithProviders(
      <SettingsLayout
        title="Edit role"
        crumb="Editor"
        parentCrumb={{ label: "Roles", href: "/admin/settings/roles" }}
      >
        <p>Body</p>
      </SettingsLayout>
    );

    expect(steps()).toEqual(["Settings", "Roles", "Editor"]);
  });
});
