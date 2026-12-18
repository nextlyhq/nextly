/**
 * The navigation drawer on a phone: one column, every entry named.
 *
 * Below the width at which the rail and its panel are on screen, the menu
 * opens as a drawer. It is one column, not the desktop's icon rail with a
 * panel beside it: a list of the rail's entries, each with its icon and its
 * name, and an entry's panel in that same column, with a way back to the list.
 *
 * Opened from a trail's "< Content", the drawer opens on the Content panel,
 * the place the reader asked to go back to.
 *
 * The Single's form claims its document when it opens, so this file holds
 * that document's lock.
 *
 * @module tests/admin-phone-drawer.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.siteSettings] });

const PHONE = { width: 390, height: 844 } as const;

/** Opens the drawer from the bar's menu button. */
async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open the navigation menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation menu" });
  await expect(drawer).toBeVisible();
  return drawer;
}

test("names every entry in one column, within the phone's width", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);

  // Each entry says its name in words, not by an icon alone.
  for (const name of ["Content", "Media Library", "Settings"]) {
    await expect(drawer.getByText(name, { exact: true })).toBeVisible();
  }

  // One column: inside the window, never wider.
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);
});

test("shows an entry's panel in the same column, with a way back to the list", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);

  await drawer.getByRole("button", { name: "Content", exact: true }).click();
  const posts = drawer.getByRole("link", { name: "Posts", exact: true });
  await expect(posts).toBeVisible();
  // The list of entries steps aside for the panel, rather than sitting beside it.
  await expect(drawer.getByText("Media Library", { exact: true })).toBeHidden();

  await drawer.getByRole("button", { name: "Back to the menu" }).click();
  await expect(
    drawer.getByRole("button", { name: "Content", exact: true })
  ).toBeVisible();
  await expect(posts).toBeHidden();
});

test("opens on the Content panel from a trail's Content", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/singles/site-settings");
  await waitForShellAnswers(page);

  await page
    .getByRole("banner")
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("button", { name: "Content" })
    .click();
  const drawer = page.getByRole("dialog", { name: "Navigation menu" });
  await expect(
    drawer.getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();

  // Choosing a list there goes to it, and the drawer closes on the way.
  await drawer.getByRole("link", { name: "Posts", exact: true }).click();
  await page.waitForURL(/\/admin\/collections\/posts/);
  await expect(drawer).toBeHidden();
});
