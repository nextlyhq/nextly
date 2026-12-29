/**
 * Recent brings back the entries a person opened last: opening an entry puts
 * it first under the Content panel's Recent, and first in ⌘K's "Recently
 * visited" while the box is empty; opening one from there puts it first under
 * Recent again.
 *
 * Only a browser shows this whole: the editor's record of the open, the
 * server's answer, and the panel and the palette drawing it on the next page
 * load are three layers, and a unit test stubs at least one.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { fileAccount, test } from "./support/test";

import { gotoAdmin } from "./support/admin";
import { createEntry } from "./support/runtime-collection";
import { waitForShellAnswers } from "./support/shell-geometry";

test.describe.configure({ mode: "serial" });

// Unique to this attempt: a retry runs `beforeAll` again.
const RUN = Date.now().toString(36);
const FIRST = `Recent first ${RUN}`;
const SECOND = `Recent second ${RUN}`;

let admin: APIRequestContext;
let page: Page;
let firstId: string;
let secondId: string;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const storageState = await fileAccount(baseURL, testInfo);
  admin = await playwright.request.newContext({ baseURL, storageState });
  firstId = await createEntry(admin, "posts", {
    title: FIRST,
    slug: `recent-first-${RUN}`,
  });
  secondId = await createEntry(admin, "posts", {
    title: SECOND,
    slug: `recent-second-${RUN}`,
  });
  page = await (await browser.newContext({ baseURL, storageState })).newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await page?.context().close();
  await admin?.dispose();
});

/** The Content panel's Recent. */
function recent(): Locator {
  return page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Recent" });
}

/** The admin's palette, told apart from the editor's by its field. */
function adminPalette(): Locator {
  return page.getByRole("dialog").filter({
    has: page.getByPlaceholder("Search or jump to…"),
  });
}

async function pressModK(): Promise<void> {
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+k" : "Control+k"
  );
}

/** Open an entry in its editor, and wait for the open to be recorded. */
async function openEntry(id: string): Promise<void> {
  const recorded = page.waitForResponse(
    response =>
      response.request().method() === "POST" &&
      response.url().endsWith("/me/recent")
  );
  await gotoAdmin(page, `/collections/posts/${id}`);
  expect((await recorded).ok()).toBe(true);
}

test("an entry opened in its editor is first under Recent", async () => {
  await openEntry(firstId);
  await openEntry(secondId);

  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await expect(recent().getByRole("link").first()).toHaveText(SECOND);
  await expect(recent().getByRole("link").nth(1)).toHaveText(FIRST);
});

test("⌘K with nothing typed lists it first under Recently visited", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await pressModK();
  const group = adminPalette()
    .locator("[cmdk-group]")
    .filter({
      has: page.locator("[cmdk-group-heading]", {
        hasText: "Recently visited",
      }),
    });
  await expect(group.getByRole("option").first()).toHaveText(
    new RegExp(`^${SECOND}`)
  );
  await page.keyboard.press("Escape");
});

test("an entry opened from ⌘K's Recently visited is first under Recent again", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await pressModK();
  const recorded = page.waitForResponse(
    response =>
      response.request().method() === "POST" &&
      response.url().endsWith("/me/recent")
  );
  await adminPalette()
    .getByRole("option", { name: new RegExp(`^${FIRST}`) })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/collections/posts/${firstId}`)
  );
  expect((await recorded).ok()).toBe(true);

  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await expect(recent().getByRole("link").first()).toHaveText(FIRST);
});
