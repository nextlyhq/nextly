/**
 * What the builder keeps for an author in the browser, and where they change
 * it.
 *
 * The single-letter shortcuts switch is a setting, so it is in Settings, under
 * "Only for you", and not at the foot of Help's list of shortcuts. And every
 * choice the builder keeps is spelled under the admin's own prefix, so
 * signing out clears it, even from a page that never opened the editor; a
 * choice kept under the older `nx-pb-` spelling is moved there the first time
 * the editor opens, so nobody loses it.
 *
 * Each test signs in an account of its own, since one of them signs out.
 *
 * @module builder-kept-choices.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { openSiteSettings } from "./support/settings-doors";
import { fileAccount, test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** A new browser signed in as a fresh account of this file. */
async function signedIn(
  browser: Browser,
  baseURL: string,
  seat: number
): Promise<Page> {
  const state = await fileAccount(baseURL, test.info(), seat);
  const context = await browser.newContext({
    storageState: { cookies: state.cookies, origins: [] },
  });
  return context.newPage();
}

/** A page of the account's own, opened in the editor at a desktop width. */
async function openOwnPage(page: Page, name: string): Promise<void> {
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Kept choices ${name}`,
      slug: `kept-choices-${name}-${Date.now()}`,
      content: { formatVersion: 1, kind: "page", nodes: [] },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** A button of the editor's left bar. */
function railItem(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name, exact: true });
}

/** Every key this page's origin keeps, in both of the browser's storages. */
function storedKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...Object.keys(window.localStorage),
    ...Object.keys(window.sessionStorage),
  ]);
}

/** The builder's keys, in either spelling it has used. */
const BUILDER_KEY = /^(?:nx-pb-|nextly[:.-](?:page-)?builder)/;

test("the single-letter shortcuts switch is in Settings, not in Help, and still works", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const page = await signedIn(browser, baseURL, 1);
  try {
    await openOwnPage(page, "switch");

    await railItem(page, "Help").click();
    const help = page.getByRole("dialog", { name: "Help" });
    await expect(help).toBeVisible();
    await expect(help.getByText("Open or close Layers")).toBeVisible();
    await expect(
      help.getByRole("switch", { name: "Single-letter shortcuts" })
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();

    const settings = await openSiteSettings(page);
    const keys = settings
      .getByRole("region", { name: "Only for you" })
      .getByRole("switch", { name: "Single-letter shortcuts" });
    await expect(keys).toBeChecked();
    await keys.click();
    await expect(keys).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    // Off: L no longer opens Layers.
    await page.locator("body").press("l");
    await expect(railItem(page, "Layers")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  } finally {
    await page.context().close();
  }
});

test("moves a choice kept under the old spelling, and signing out leaves nothing of the builder's", async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const page = await signedIn(browser, baseURL, 2);
  try {
    await openOwnPage(page, "sign-out");
    // The shell's record names the author: their id, for the old spelling.
    await expect
      .poll(async () =>
        (await storedKeys(page)).find(key =>
          key.startsWith("nextly.builder.shell:")
        )
      )
      .toBeDefined();
    const shell = (await storedKeys(page)).find(key =>
      key.startsWith("nextly.builder.shell:")
    );
    const userId = shell?.slice("nextly.builder.shell:".length) ?? "";
    expect(userId).not.toBe("");

    // A Pages panel fold kept under the old spelling, before this change.
    await page.evaluate(
      key => window.localStorage.setItem(key, JSON.stringify(["pages"])),
      `nx-pb-pages-folds:${userId}`
    );
    await page.reload();
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const pagesItem = railItem(page, "Pages");
    if ((await pagesItem.getAttribute("aria-pressed")) !== "true") {
      await pagesItem.click();
    }
    // Still folded: the choice was read, and now lives under the new key.
    await expect(
      page
        .getByRole("region", { name: "Pages" })
        .first()
        .getByRole("button", { name: /^Pages, \d+$/ })
    ).toHaveAttribute("aria-expanded", "false");
    const moved = await storedKeys(page);
    expect(moved).toContain(`nextly:page-builder:pages-folds:${userId}`);
    expect(moved).not.toContain(`nx-pb-pages-folds:${userId}`);

    // Signed out from a page that never opened the editor.
    await gotoAdmin(page, "/");
    await page.reload();
    expect(
      (await storedKeys(page)).filter(key => BUILDER_KEY.test(key)).length
    ).toBeGreaterThan(0);
    await page
      .getByTestId("rail-account")
      .getByRole("button", { name: "User profile menu" })
      .click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/admin\/login/, { timeout: 30_000 });
    expect(
      (await storedKeys(page)).filter(key => BUILDER_KEY.test(key)),
      "the builder's keys kept after signing out"
    ).toEqual([]);
  } finally {
    await page.context().close();
  }
});
