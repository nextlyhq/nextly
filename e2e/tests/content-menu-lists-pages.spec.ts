/**
 * Pages, a content collection the Page Builder declares while its own rail
 * item lists only its libraries, belongs to Content: the Content menu lists
 * it, and its screens keep that menu beside them and Content lit in the rail.
 *
 * That holds for a person who may read Pages alone. The Page Builder's own
 * collections are the control: their screens keep the Page Builder's menu.
 *
 * Reads only the rows it names, never how many there are, so it needs no lock
 * against specs adding collections.
 *
 * @module tests/content-menu-lists-pages.spec
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser } from "./support/limited-user";
import { waitForShellAnswers } from "./support/shell-geometry";

/** The Content menu beside the page, with Pages and another collection in it. */
async function expectContentMenu(page: Page): Promise<void> {
  const panel = page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
  await expect(
    panel.getByRole("link", { name: "Pages", exact: true })
  ).toBeVisible();
  await expect(
    panel.getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Pages is in the Content menu, whose other collections stay beside its list and its form", async ({
  page,
}) => {
  // Content's own address leads to a list, with the Content menu beside it.
  await gotoAdmin(page, "/collections");
  await waitForShellAnswers(page);
  await expectContentMenu(page);

  // The menu's link opens the Pages list, and the menu stays.
  await page
    .getByTestId("sub-sidebar")
    .getByRole("link", { name: "Pages", exact: true })
    .click();
  await page.waitForURL(/\/admin\/collections\/pages$/);
  await waitForShellAnswers(page);
  await expectContentMenu(page);
  await expect(
    page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Page Builder" })
  ).toHaveCount(0);

  // Pages was the last list opened, so Content opens it again, in Content.
  await gotoAdmin(page, "/collections");
  await page.waitForURL(/\/admin\/collections\/pages$/);
  await waitForShellAnswers(page);
  await expectContentMenu(page);
});

test("a person who may read Pages alone is taken to Pages, in the Content menu", async ({
  browser,
  page,
  baseURL,
}) => {
  const reader = await signInAsLimitedUser(
    browser,
    page.request,
    baseURL ?? "",
    ["read-pages"]
  );
  try {
    const view = await reader.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(view, "/collections");
    await view.waitForURL(/\/admin\/collections\/pages$/);
    await waitForShellAnswers(view);
    const panel = view
      .getByTestId("sub-sidebar")
      .getByRole("navigation", { name: "Content" });
    await expect(
      panel.getByRole("link", { name: "Pages", exact: true })
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Posts", exact: true })
    ).toHaveCount(0);
  } finally {
    await reader.context.close();
  }
});

test("a library the Page Builder lists keeps the Page Builder's menu", async ({
  page,
}) => {
  await gotoAdmin(page, "/collections/components");
  await waitForShellAnswers(page);
  const panel = page.getByTestId("sub-sidebar");
  await expect(
    panel
      .getByRole("group", { name: "Library" })
      .getByRole("link", { name: /^Components, / })
  ).toBeVisible();
  await expect(panel.getByRole("navigation", { name: "Content" })).toHaveCount(
    0
  );
});
