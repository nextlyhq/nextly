// Why: the settings panel's five tabs must all be in sight at once, with
// nothing scrolling sideways, wherever the drawer is docked or opened over
// the list; where even the compact row cannot fit (a phone), one menu button
// names the open tab and lists every tab. A surface that fills fewer tabs
// shows only those, in the same order, so no tab opens onto a placeholder.
// jsdom lays nothing out, so the overflow is stated through the two widths
// the row compares, and the rest reads what is drawn.
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import { usersFieldSurface } from "@admin/components/features/settings/UserFieldForm/users-field-surface";
import { toSnakeName } from "@admin/lib/builder";

import { FieldSettingsPanel } from "../settings-panel";
import type { FieldSettingsSurface } from "../settings-panel/types";

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({}),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    retry: () => {},
    isBrandingUnavailable: false,
  }),
}));

const ENTRIES: FieldSettingsSurface = {
  surface: "entries",
  deriveName: toSnakeName,
  conditions: "sibling",
};

function renderPanel(surface: FieldSettingsSurface = ENTRIES) {
  return render(
    <FieldSettingsPanel
      surface={surface}
      field={{
        id: "f-1",
        name: "title",
        label: "Title",
        type: "text",
        validation: {},
      }}
      ancestors={[]}
      siblings={[]}
      saved={false}
      onChange={() => {}}
    />
  );
}

/**
 * Makes the tab row read as wider than the panel: the list's content as
 * 600px in a 300px row, as on a phone.
 */
function crowdTheRow(): () => void {
  const scroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollWidth"
  );
  const client = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientWidth"
  );
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === "tabs-list" ? 600 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === "tabs-list-fit" ? 300 : 0;
    },
  });
  return () => {
    if (scroll)
      Object.defineProperty(HTMLElement.prototype, "scrollWidth", scroll);
    if (client)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", client);
  };
}

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

const tabNames = () =>
  screen.getAllByRole("tab").map(tab => tab.textContent?.trim());

describe("the settings panel's tab row", () => {
  it("shows the five tabs in the board's order, with nothing to scroll", () => {
    renderPanel();
    expect(tabNames()).toEqual([
      "General",
      "Validation",
      "Display",
      "Conditions",
      "Advanced",
    ]);
    const row = screen.getByRole("tablist");
    // Not inside the sideways scroller other tab lists use.
    expect(
      row.closest("[data-slot='tabs-list-scroller']")
    ).not.toBeInTheDocument();
    expect(row.parentElement).toHaveAttribute("data-slot", "tabs-list-fit");
    // No menu while the row fits.
    expect(
      screen.queryByRole("button", { name: /Field settings sections/ })
    ).not.toBeInTheDocument();
  });

  it("becomes one menu button naming the open tab where the row cannot fit, listing every tab", async () => {
    restore = crowdTheRow();
    const user = userEvent.setup();
    renderPanel();
    const menu = screen.getByRole("button", {
      name: "Field settings sections: General",
    });
    // The row stays, to be measured again, but out of sight and out of the
    // tab order (`invisible`), and lifted out of the flow; nothing scrolls.
    const row = screen.getByRole("tablist", { hidden: true });
    expect(row.className).toMatch(/(^|\s)invisible(\s|$)/);
    expect(row.className).toMatch(/(^|\s)absolute(\s|$)/);

    await user.click(menu);
    expect(
      screen.getAllByRole("menuitemradio").map(item => item.textContent)
    ).toEqual(["General", "Validation", "Display", "Conditions", "Advanced"]);
    await user.click(screen.getByRole("menuitemradio", { name: "Display" }));

    // The chosen tab opens, and the button names it.
    expect(
      screen.getByRole("button", { name: "Field settings sections: Display" })
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Hidden" })).toBeInTheDocument();
  });
});

describe("the user fields surface", () => {
  it("shows only the tabs it fills, in order, and no placeholder", () => {
    renderPanel(usersFieldSurface(false));
    expect(tabNames()).toEqual(["General", "Validation", "Display"]);
    expect(
      screen.queryByText(/Fields here are always shown/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/no advanced settings here/)
    ).not.toBeInTheDocument();
  });
});
