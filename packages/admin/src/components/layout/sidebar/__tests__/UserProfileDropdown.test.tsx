// @vitest-environment jsdom
/**
 * The person's menu holds four rows: who they are (name, email and role, as
 * plain text), Account settings, the theme as one row of three buttons, and
 * Sign out after a divider. The interface language lives on Account settings
 * and the help links in the rail's Help item, so neither is drawn here.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "@admin/__tests__/utils";
import { ThemeProvider } from "@admin/context/providers/ThemeProvider";
import { navigateTo } from "@admin/lib/navigation";

import { UserProfileDropdown } from "../UserProfileDropdown";

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

afterEach(() => {
  vi.mocked(navigateTo).mockReset();
  window.localStorage.clear();
});

const ADA = {
  id: "u1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  roleNames: ["Admin"],
};

/**
 * The menu inside the admin's own container and theme, as the admin draws
 * it, beside a page with a link of its own.
 */
function renderMenu(onLogout: () => void = () => {}) {
  return render(
    <div className="nextly-admin" data-testid="admin">
      <ThemeProvider>
        <main data-testid="page">
          <a href="#content">Skip to content</a>
        </main>
        <UserProfileDropdown user={ADA} onLogout={onLogout} />
      </ThemeProvider>
    </div>
  );
}

const trigger = () => screen.getByRole("button", { name: "User profile menu" });

/** Every row a person can act on in `menu`, in order: items and radios. */
const rowsOf = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(trigger());
  return screen.findByRole("menu");
}

describe("the person's menu", () => {
  it("holds who they are, Account settings, the theme row, a divider and Sign out, in that order", async () => {
    const user = userEvent.setup();
    renderMenu();
    const menu = await openMenu(user);

    // Every row a person can act on, in order: the three theme buttons are
    // one row's group.
    expect(
      rowsOf(menu).map(
        item => item.getAttribute("aria-label") ?? item.textContent
      )
    ).toEqual(["Account settings", "Light", "Dark", "System", "Sign out"]);

    // The theme buttons sit in one group named Theme.
    const theme = within(menu).getByRole("group", { name: "Theme" });
    expect(
      within(theme)
        .getAllByRole("menuitemradio")
        .map(item => item.getAttribute("aria-label"))
    ).toEqual(["Light", "Dark", "System"]);

    // One divider, between the theme row and Sign out.
    const separators = within(menu).getAllByRole("separator");
    expect(separators).toHaveLength(1);
    const signOut = within(menu).getByRole("menuitem", { name: "Sign out" });
    expect(
      separators[0].compareDocumentPosition(signOut) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      theme.compareDocumentPosition(separators[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("says who they are as text, not a link: name, then email and role", async () => {
    const user = userEvent.setup();
    renderMenu();
    const menu = await openMenu(user);

    const who = within(menu).getByTestId("user-menu-identity");
    expect(who.textContent).toContain("Ada Lovelace");
    expect(who.textContent).toContain("ada@example.com · Admin");
    expect(within(who).queryByRole("link")).toBeNull();
    expect(rowsOf(who)).toEqual([]);
  });

  it("cuts a long email short before the role, and bounds a long role, so neither leaves the menu", async () => {
    const user = userEvent.setup();
    renderMenu();
    const menu = await openMenu(user);

    // The browser cuts what is marked to truncate, and only within the width
    // it is given. jsdom draws no layout, so this reads the marks that decide
    // it: the email truncates and may shrink; the role keeps its width up to
    // the line's greater part, then truncates too; the two never nest.
    const email = within(menu).getByText("ada@example.com");
    const role = within(menu).getByText("Admin");
    expect(email).toHaveClass("truncate", "min-w-0");
    expect(email).not.toHaveClass("shrink-0");
    expect(role).toHaveClass("truncate", "shrink-0", "max-w-[60%]");
    expect(email.contains(role) || role.contains(email)).toBe(false);
    // The whole line stays readable on hover.
    expect(email.parentElement).toHaveAttribute(
      "title",
      "ada@example.com · Admin"
    );
  });

  it("offers no interface language, Documentation, GitHub or Discord", async () => {
    const user = userEvent.setup();
    renderMenu();
    const menu = await openMenu(user);

    for (const words of [
      /interface language/i,
      /follow the browser/i,
      /documentation/i,
      /github/i,
      /discord/i,
      /help and community/i,
    ]) {
      expect(within(menu).queryByText(words)).toBeNull();
    }
  });

  it("opens Account settings", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    await user.click(
      screen.getByRole("menuitem", { name: "Account settings" })
    );
    expect(navigateTo).toHaveBeenCalledWith("/admin/account");
  });

  it("signs out", async () => {
    const user = userEvent.setup();
    const onLogout = vi.fn();
    renderMenu(onLogout);
    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});

describe("the person's menu's theme row", () => {
  it("marks the current theme, applies a pick at once and keeps the menu open", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    const theme = screen.getByRole("group", { name: "Theme" });
    // POSITIVE CONTROL: the admin starts light, following the device.
    expect(
      within(theme)
        .getByRole("menuitemradio", { name: "System" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(screen.getByTestId("admin")).not.toHaveClass("dark");

    await user.click(
      within(theme).getByRole("menuitemradio", { name: "Dark" })
    );

    expect(screen.getByTestId("admin")).toHaveClass("dark");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(
      within(theme)
        .getByRole("menuitemradio", { name: "Dark" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(
      within(theme)
        .getByRole("menuitemradio", { name: "System" })
        .getAttribute("aria-checked")
    ).toBe("false");
  });
});

describe("the theme row's look", () => {
  it("marks the chosen theme with the admin's neutral tokens, never the site's brand colours", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    const theme = screen.getByRole("group", { name: "Theme" });
    const buttons = within(theme).getAllByRole("menuitemradio");
    // POSITIVE CONTROL: one button is chosen, and it is drawn raised.
    const chosen = buttons.filter(
      button => button.getAttribute("aria-checked") === "true"
    );
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toHaveClass("bg-background", "shadow-sm");
    // A site's branding sets the accent and primary colours; no button's
    // fill or text reads them.
    const brand = /(^|\s)(bg|text)-(accent|primary)(\/|\s|$)/;
    for (const button of [...buttons, theme]) {
      expect(button.className).not.toMatch(brand);
    }
  });
});

describe("the person's menu by keyboard", () => {
  it("reaches every row, moves through the theme group with the arrow keys, and gives focus back on Escape", async () => {
    const user = userEvent.setup();
    renderMenu();
    trigger().focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);

    const focused = () =>
      document.activeElement?.getAttribute("aria-label") ??
      document.activeElement?.textContent;
    // Opened from the keyboard, the first row has focus; Down walks the rest.
    const walked: (string | null | undefined)[] = [focused()];
    for (let step = 0; step < 4; step += 1) {
      await user.keyboard("{ArrowDown}");
      walked.push(focused());
    }
    expect(walked).toEqual([
      "Account settings",
      "Light",
      "Dark",
      "System",
      "Sign out",
    ]);

    // Inside the theme group, Left and Right move between its buttons and
    // wrap at either end.
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(focused()).toBe("Dark");
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe("System");
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe("Light");
    await user.keyboard("{ArrowLeft}");
    expect(focused()).toBe("System");

    // Enter picks the focused theme and keeps the menu open.
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("reaches a theme button by typing its first letter, as any other row", async () => {
    const user = userEvent.setup();
    renderMenu();
    trigger().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("d");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Dark");
  });

  it("leaves the page announced while the menu is open, and closes on a click outside", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    expect(
      screen.getByTestId("page").closest("[aria-hidden='true']")
    ).toBeNull();

    await user.click(screen.getByTestId("page"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
