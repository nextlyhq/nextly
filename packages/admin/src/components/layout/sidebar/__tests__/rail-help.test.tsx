// @vitest-environment jsdom
/**
 * The rail's Help item: a "?" button named Help, directly above the avatar,
 * whose menu holds Documentation, GitHub and Discord from the admin's one list
 * of help links, each opening in a new tab and marked as leaving the admin.
 * A plugin's `header.hide` takes a link away here as it does in the command
 * palette, and Help itself goes when nothing is left in it.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { render } from "@admin/__tests__/utils";
import { HELP_LINKS } from "@admin/components/shared/command-palette/help-links";

import { RailHelp } from "../RailHelp";

type Hidden = ReadonlySet<"github" | "discord" | "docs" | "notifications">;

function renderHelp(hidden: Hidden = new Set()) {
  return render(<RailHelp hidden={hidden} pluginItems={[]} />);
}

const helpButton = () => screen.getByRole("button", { name: "Help" });

describe("the rail's Help item", () => {
  it("is a button named Help that opens the admin's one list of help links", async () => {
    const user = userEvent.setup();
    renderHelp();
    await user.click(helpButton());
    const menu = await screen.findByRole("menu");
    const links = within(menu).getAllByRole("menuitem");
    expect(links.map(link => link.textContent)).toEqual(
      HELP_LINKS.map(link => link.label)
    );
    expect(links.map(link => link.getAttribute("href"))).toEqual(
      HELP_LINKS.map(link => link.href)
    );
  });

  it("opens each link in a new tab, marked as leaving the admin", async () => {
    const user = userEvent.setup();
    renderHelp();
    await user.click(helpButton());
    for (const name of ["Documentation", "GitHub", "Discord"]) {
      const link = screen.getByRole("menuitem", { name });
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link).toHaveAccessibleDescription("Opens in a new tab");
    }
  });

  it("leaves out a link a plugin hides", async () => {
    const user = userEvent.setup();
    renderHelp(new Set(["github"]));
    await user.click(helpButton());
    expect(
      within(screen.getByRole("menu"))
        .getAllByRole("menuitem")
        .map(link => link.textContent)
    ).toEqual(["Documentation", "Discord"]);
  });

  it("is not drawn when a plugin hides every link and nothing else is in it", () => {
    renderHelp(new Set(["docs", "github", "discord"]));
    expect(screen.queryByRole("button", { name: "Help" })).toBeNull();
  });

  it("closes on Escape and gives focus back to the button", async () => {
    const user = userEvent.setup();
    renderHelp();
    helpButton().focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(helpButton());
  });
});
