/**
 * The person's menu and the rail's Help item, in a browser.
 *
 * The avatar's menu holds four rows (who they are, Account settings, the
 * theme as one row of three buttons, Sign out) and stays short: about 220px,
 * never more than 240px, on a desktop and a phone. Every row is reached by
 * keyboard, the theme buttons as one group with the arrow keys, and Escape
 * gives focus back to the avatar. Help sits directly above the avatar, and on
 * a phone at the menu drawer's foot.
 *
 * The suite's playground loads a fixture plugin that places one item, "What's
 * new", in the person's menu, under its own divider after the theme row. The
 * keyboard walk passes it, and the menu's height without plugin items is
 * measured by taking that row and its divider away.
 *
 * @module tests/user-menu.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** The avatar's button, in the rail or in the phone's drawer. */
function avatarIn(scope: Page | Locator): Locator {
  return scope.getByRole("button", { name: "User profile menu" });
}

/** On a phone the rail is in the menu drawer, opened from the top bar. */
async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open the navigation menu" }).click();
  const drawer = page.getByRole("dialog", {
    name: "Navigation menu",
    exact: true,
  });
  await expect(drawer).toBeVisible();
  return drawer;
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`the person's menu is about 220px tall at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await gotoAdmin(page, "/");
    await waitForShellAnswers(page);
    const scope = viewport.width < 768 ? await openDrawer(page) : page;
    await avatarIn(scope).click();

    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Sign out" })
    ).toBeVisible();
    const box = await menu.boundingBox();
    expect(box, "the menu is drawn").not.toBeNull();
    // POSITIVE CONTROL: the fixture's item is in the menu.
    await expect(
      menu.getByRole("menuitem", { name: "What's new" })
    ).toBeVisible();
    // The plugins' part: from the divider before the plugin row (and the
    // divider's margin above) to the bottom of the row.
    const pluginPart = await menu.evaluate(element => {
      const rows = Array.from(
        element.querySelectorAll('[role="separator"], [role^="menuitem"]')
      );
      const plugin = rows.find(row => row.textContent?.includes("What's new"));
      const divider = plugin ? rows[rows.indexOf(plugin) - 1] : undefined;
      if (!plugin || divider?.getAttribute("role") !== "separator") return null;
      const marginTop = parseFloat(getComputedStyle(divider).marginTop);
      return (
        plugin.getBoundingClientRect().bottom -
        divider.getBoundingClientRect().top +
        marginTop
      );
    });
    expect(pluginPart, "a divider stands before the plugin row").not.toBeNull();
    const withoutPlugins = box!.height - pluginPart!;
    // About 220px without plugin items: four rows and a divider, never the
    // ten rows it had.
    expect(withoutPlugins).toBeGreaterThanOrEqual(180);
    expect(withoutPlugins).toBeLessThanOrEqual(240);
    // Inside the window, whole.
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  });
}

test("the person's menu by keyboard: every row, the theme group by arrows, Escape back to the avatar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const avatar = avatarIn(page.getByTestId("rail-account"));
  await avatar.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();

  const focusedName = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") ??
        document.activeElement?.textContent?.trim()
    );
  /** Waits for focus to land on `name`: the menu moves it after the key. */
  const expectFocusOn = (name: string) =>
    expect.poll(focusedName, { timeout: 2_000 }).toBe(name);
  // Opened from the keyboard, the first row has focus; Down walks the rest,
  // the fixture plugin's item included.
  await expectFocusOn("Account settings");
  for (const name of ["Light", "Dark", "System", "What's new", "Sign out"]) {
    await page.keyboard.press("ArrowDown");
    await expectFocusOn(name);
  }

  // Back to Light, then across the theme group with Right, wrapping.
  for (const name of ["What's new", "System", "Dark", "Light"]) {
    await page.keyboard.press("ArrowUp");
    await expectFocusOn(name);
  }
  await page.keyboard.press("ArrowRight");
  await expectFocusOn("Dark");
  // Enter applies the theme at once and keeps the menu open.
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(page.locator(".nextly-admin").first()).toHaveClass(/\bdark\b/);
  await expect(
    menu.getByRole("menuitemradio", { name: "Dark" })
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expectFocusOn("System");
  await page.keyboard.press("ArrowRight");
  await expectFocusOn("Light");
  await page.keyboard.press("Enter");
  await expect(page.locator(".nextly-admin").first()).not.toHaveClass(
    /\bdark\b/
  );

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(avatar).toBeFocused();
});

test("Help stands directly above the avatar and opens the help links in new tabs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const foot = page.getByTestId("rail-account");
  const help = foot.getByRole("button", { name: "Help" });
  const helpBox = await help.boundingBox();
  const avatarBox = await avatarIn(foot).boundingBox();
  expect(helpBox && avatarBox).toBeTruthy();
  // Above the avatar, and nothing between them.
  expect(helpBox!.y + helpBox!.height).toBeLessThanOrEqual(avatarBox!.y);
  expect(avatarBox!.y - (helpBox!.y + helpBox!.height)).toBeLessThan(16);

  await help.click();
  const menu = page.getByRole("menu");
  for (const name of ["Documentation", "GitHub", "Discord"]) {
    const link = menu.getByRole("menuitem", { name });
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAccessibleDescription("Opens in a new tab");
  }
});

test("on a phone, Help is at the menu drawer's foot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);
  const help = drawer.getByRole("button", { name: "Help" });
  await expect(help).toBeInViewport({ ratio: 1 });
  const helpBox = await help.boundingBox();
  const avatarBox = await avatarIn(drawer).boundingBox();
  expect(helpBox!.y).toBeLessThan(avatarBox!.y);
  await help.click();
  await expect(
    page.getByRole("menu").getByRole("menuitem", { name: "Documentation" })
  ).toBeVisible();
});
