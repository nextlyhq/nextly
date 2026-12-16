/**
 * The Content menu lists a plugin's content collection placed outside
 * Collections, as the Content table does: the playground's Pages, which the
 * Page Builder declares while its own rail item lists only its libraries.
 * Both are drawn from the server's one answer to which collections Content
 * lists, so a collection is in the menu exactly when it is in the table.
 *
 * Reads only the Pages rows, never how many rows either holds, so it needs no
 * lock against specs adding collections.
 *
 * @module tests/content-menu-lists-pages.spec
 */
import { expect } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";

test("Pages is listed in the Content menu, as in the Content table", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/content");
  await waitForShellAnswers(page);

  // The Content panel beside the overview: Pages under its Collections.
  const panel = page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
  const menuPages = panel.getByRole("link", { name: "Pages", exact: true });
  await expect(menuPages).toBeVisible();
  await expect(menuPages).toHaveAttribute("href", "/admin/collections/pages");

  // The Content table lists it too.
  const table = page
    .locator("main")
    .getByRole("table", { name: /^Collections/ })
    .getByRole("link", { name: "Pages", exact: true });
  await expect(table.first()).toBeVisible();

  // The menu's link opens the Pages list.
  await menuPages.click();
  await page.waitForURL(/\/admin\/collections\/pages$/);
});
