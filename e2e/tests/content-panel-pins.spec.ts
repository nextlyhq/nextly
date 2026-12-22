/**
 * The Content panel's Pinned: a person pins a collection from its row with
 * the keyboard alone (Tab to its Pin control, then Enter), and it shows under
 * Pinned, kept on the server; and a collection pin this browser kept before
 * pins moved to the server is moved there once, on the first load, and
 * forgotten in the browser's storage.
 *
 * Its own account, so no other spec's pins are read here.
 *
 * @module tests/content-panel-pins.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { fileAccount, test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";

test.describe.configure({ mode: "serial" });

const PINS = "/admin/api/dashboard/pins";
const DEVICE_COLLECTION_PINS = "nextly:sidebar:pinned-collections";
const MOVED = "nextly:sidebar:pins-moved";

let admin: APIRequestContext;
let page: Page;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const storageState = await fileAccount(baseURL, testInfo);
  admin = await playwright.request.newContext({ baseURL, storageState });
  page = await (await browser.newContext({ baseURL, storageState })).newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await page?.context().close();
  await admin?.dispose();
});

/** The person's pins, as the server answers them. */
async function serverPins(): Promise<
  Array<{ targetType: string; targetSlug: string; entryId: string }>
> {
  const answer = await admin.get(PINS);
  expect(answer.ok(), await answer.text()).toBe(true);
  return ((await answer.json()) as { items: never[] }).items;
}

/** Remove every pin the person holds, so each test starts with none. */
async function unpinAll(): Promise<void> {
  for (const pin of await serverPins()) {
    const removed = await admin.delete(PINS, {
      data:
        pin.targetType === "collection"
          ? pin
          : { targetType: pin.targetType, targetSlug: pin.targetSlug },
    });
    expect(removed.ok(), await removed.text()).toBe(true);
  }
}

/** The panel's list of content. */
function contentList(): Locator {
  return page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
}

/** Open the Content panel from the rail. */
async function openContent(): Promise<void> {
  await waitForShellAnswers(page);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Content", exact: true })
    .click();
  await expect(contentList()).toBeVisible();
}

test("pins a collection with the keyboard alone, and shows it under Pinned", async () => {
  await unpinAll();
  await gotoAdmin(page, "/");
  await openContent();
  const posts = contentList().getByRole("link", { name: "Posts" }).first();
  await posts.focus();
  // The row's control is the next stop after its link, named for the item.
  await page.keyboard.press("Tab");
  const pin = contentList().getByRole("button", { name: "Pin Posts" });
  await expect(pin).toBeFocused();
  const pinned = page.waitForResponse(
    response =>
      response.request().method() === "POST" && response.url().endsWith(PINS)
  );
  await page.keyboard.press("Enter");
  expect((await pinned).ok()).toBe(true);

  await expect(
    contentList().getByText("Pinned", { exact: true })
  ).toBeVisible();
  expect(
    (await serverPins()).map(each => [each.targetType, each.targetSlug])
  ).toContainEqual(["collection-list", "posts"]);
});

test("moves a collection pin this browser kept to the server once, then forgets it here", async () => {
  await unpinAll();
  await gotoAdmin(page, "/");
  // As a browser that kept its pins before they moved to the server.
  await page.evaluate(
    ([key, moved]) => {
      window.localStorage.setItem(key, JSON.stringify(["posts"]));
      window.localStorage.removeItem(moved);
    },
    [DEVICE_COLLECTION_PINS, MOVED]
  );
  const moving = page.waitForResponse(
    response =>
      response.request().method() === "POST" && response.url().endsWith(PINS)
  );
  await page.reload();
  expect((await moving).ok()).toBe(true);

  await expect
    .poll(async () =>
      (await serverPins()).map(each => [each.targetType, each.targetSlug])
    )
    .toContainEqual(["collection-list", "posts"]);
  await expect
    .poll(() =>
      page.evaluate(
        ([key, moved]) => [
          window.localStorage.getItem(key),
          window.localStorage.getItem(moved),
        ],
        [DEVICE_COLLECTION_PINS, MOVED]
      )
    )
    .toEqual([null, "1"]);

  // Moved once: a later load sends no pin.
  let sent = 0;
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith(PINS)) sent++;
  });
  await page.reload();
  await waitForShellAnswers(page);
  expect(sent).toBe(0);
});
