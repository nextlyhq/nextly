/**
 * Where a click on Content lands: the list the person last opened from the
 * Content panel, kept for them on the server, so it outlives the page; and
 * where `/admin/content`, `/admin/collections` and `/admin/singles` go, which
 * is the same place. A reader who may open no collection and no Single is
 * told so on a page that starts at the rail's edge, with no empty column.
 *
 * The list kept is the panel's last collection, never its first, so a landing
 * that always opened the first item would not pass.
 *
 * @module tests/content-landing.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { mainColumnBox, waitForShellAnswers } from "./support/shell-geometry";
import { fileAccount, test } from "./support/test";

/** The three addresses that lead where Content does. */
const OLD_ADDRESSES = ["/content", "/collections", "/singles"] as const;

/** The rail's link to a section, at the wide layout. */
const railLink = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });

/** The Content panel's links to a collection's list, in the order it draws them. */
async function panelCollectionLists(page: Page): Promise<string[]> {
  const hrefs = await page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" })
    .locator('a[href^="/admin/collections/"]')
    .evaluateAll(links => links.map(link => link.getAttribute("href") ?? ""));
  return hrefs.filter(href => /^\/admin\/collections\/[^/]+$/.test(href));
}

let admin: APIRequestContext;
/** May read Media and nothing else. */
let mediaOnly: LimitedUser;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  mediaOnly = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-media",
  ]);
});

test.afterAll(async () => {
  await mediaOnly?.context.close();
  await admin?.dispose();
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Content opens the list last opened from its panel, and so do its three old addresses", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await railLink(page, "Content").click();
  await waitForShellAnswers(page);

  const lists = await panelCollectionLists(page);
  expect(
    lists.length,
    "the panel lists two collections or more"
  ).toBeGreaterThan(1);
  const kept = lists[lists.length - 1];
  // The separating property: the list kept is not where an empty memory lands.
  expect(kept).not.toBe(lists[0]);

  await page.getByTestId("sub-sidebar").locator(`a[href="${kept}"]`).click();
  await page.waitForURL(url => url.pathname === kept);

  // Away, then Content again: the kept list, not the panel's first.
  await railLink(page, "Settings").click();
  await page.waitForURL(/\/admin\/settings/);
  await waitForShellAnswers(page);
  await railLink(page, "Content").click();
  await page.waitForURL(url => url.pathname === kept);

  // The rail links to Content's own address, which forwards in place of
  // itself: one Back returns to Settings, not to the address in between.
  await page.goBack();
  await page.waitForURL(/\/admin\/settings/);
  await page.goForward();
  await page.waitForURL(url => url.pathname === kept);
  await waitForShellAnswers(page);

  // On the kept list, Content again: one history entry, ending on that list.
  const before = await page.evaluate(() => history.length);
  await railLink(page, "Content").click();
  await expect
    .poll(() => page.evaluate(() => [history.length, location.pathname]))
    .toEqual([before + 1, kept]);

  // A fresh page reads the kept list from the server, and each old address
  // leads to it, in place of itself so Back skips the bounce.
  for (const address of OLD_ADDRESSES) {
    await gotoAdmin(page, address);
    await page.waitForURL(url => url.pathname === kept);
  }
});

test("a reader of Media alone is told there is no content to open, with no empty column", async () => {
  const page = await mediaOnly.context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  // The dashboard owns no panel: its column starts at the rail's edge.
  const atTheRail = await mainColumnBox(page);
  // No Content entry is offered to a reader with nothing in it.
  await expect(railLink(page, "Content")).toHaveCount(0);

  for (const address of OLD_ADDRESSES) {
    await gotoAdmin(page, address);
    await waitForShellAnswers(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "No content you can open" })
    ).toBeVisible();
    // No redirect: the page stays at the address asked.
    expect(new URL(page.url()).pathname).toBe(`/admin${address}`);
    // And no empty panel column beside the rail.
    expect((await mainColumnBox(page)).x).toBe(atTheRail.x);
  }
  await page.close();
});

test("a new Post starts from the command palette's New Post and from the Posts list's New", async ({
  page,
}) => {
  const createPost = /\/admin\/collections\/posts\/create$/;
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  await page.keyboard.type("New Post");
  await page.keyboard.press("Enter");
  await page.waitForURL(createPost);

  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await page
    .locator('main a[href="/admin/collections/posts/create"]')
    .first()
    .click();
  await page.waitForURL(createPost);
});
