/**
 * Media's first page leaves with its route, in a real browser against a
 * real server.
 *
 * What a unit test cannot see: the list request on the wire while the
 * screen's code is still on its way, the screen taking that answer rather
 * than asking again, a folder opened without the request that brought a page
 * of its files, and a person who may not read Media getting the no-access
 * page with nothing else going wrong.
 */
import { expect, type Page, type Route } from "@playwright/test";

import { STORAGE_STATE } from "../global-setup";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser } from "./support/limited-user";
import { pngBuffer } from "./support/media-files";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** Media's list read: the collection address, with or without a query. */
const MEDIA_LIST = /\/admin\/api\/media(\?|$)/;
/** A folder's contents, which bring a page of its files. */
const FOLDER_CONTENTS = /\/admin\/api\/media\/folders\/[^/?]+\/contents/;
/** The Page Builder's per-collection designs read. */
const ENTRY_DESIGNS = /\/templates\/entry-designs/;

const railLink = (page: Page) =>
  page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: /^Media( Library)?$/ });

/** Every admin API request the page sends from now on, by address. */
function recordApi(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/admin/api/")) {
      sent.push(`${url.pathname}${url.search}`);
    }
  });
  return sent;
}

/** A folder made through the admin's own endpoint; its id. */
async function createFolder(
  page: Page,
  name: string,
  parentId?: string
): Promise<string> {
  const made = await page.request.post("/admin/api/media/folders", {
    data: parentId === undefined ? { name } : { name, parentId },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const body = (await made.json()) as { item: { id: string } };
  return body.item.id;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Media's list is asked for while the screen's code is held, and only once", async ({
  page,
}) => {
  const tag = uniqueTag();
  // A picture of its own, so the library has a tile to draw on any database.
  const uploaded = await page.request.post("/admin/api/media", {
    multipart: {
      file: {
        name: `first-page-${tag}.png`,
        mimeType: "image/png",
        buffer: pngBuffer(90, 0, { width: 64, height: 48 }),
      },
    },
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);

  await gotoAdmin(page, "/dashboard");
  await waitForShellAnswers(page);

  // From here, every script the page asks for is held: Media's screen code
  // cannot arrive until it is let through.
  const heldScripts: Route[] = [];
  let holding = true;
  await page.route(/\.js(\?|$)/, route => {
    if (!holding) return route.continue();
    heldScripts.push(route);
  });
  const sent = recordApi(page);

  await railLink(page).click();
  await expect(page).toHaveURL(/\/admin\/media/);
  // The list's first page is on the wire with the code still held.
  await expect
    .poll(() => sent.filter(path => MEDIA_LIST.test(path)))
    .toEqual([expect.stringMatching(/^\/admin\/api\/media\?page=1&limit=24&/)]);
  // POPULATION CONTROL: the screen's code really was held back, so the read
  // above did not wait for it.
  expect(heldScripts.length).toBeGreaterThan(0);

  holding = false;
  await page.unroute(/\.js(\?|$)/);
  await Promise.all(
    heldScripts.splice(0).map(route => route.continue().catch(() => {}))
  );
  await expect(
    page.getByRole("button", { name: new RegExp(`^first-page-${tag}`) })
  ).toBeVisible({ timeout: 30_000 });
  // The screen took that answer: one list read for the visit.
  await page.waitForTimeout(1_000);
  expect(sent.filter(path => MEDIA_LIST.test(path))).toHaveLength(1);
});

test("a folder opens with its name and trail, and without its files read again", async ({
  page,
}) => {
  const tag = uniqueTag();
  const parent = `Trips ${tag}`;
  const child = `Coast ${tag}`;
  const parentId = await createFolder(page, parent);
  await createFolder(page, child, parentId);

  await gotoAdmin(page, "/media");
  const sent = recordApi(page);
  await page.getByRole("button", { name: parent, exact: true }).click();
  await page.getByRole("button", { name: child, exact: true }).click();

  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(trail).toContainText(parent);
  await expect(trail).toContainText(child);
  // The list of the folder's own items is read; its contents never are.
  await expect
    .poll(() => sent.filter(path => path.includes(`folderId=`)).length)
    .toBeGreaterThan(0);
  expect(sent.filter(path => FOLDER_CONTENTS.test(path))).toEqual([]);
});

test("the list view asks the Page Builder nothing about Media", async ({
  page,
}) => {
  await gotoAdmin(page, "/media");
  const sent = recordApi(page);
  await page.getByRole("button", { name: "List view" }).click();
  await expect(page.getByRole("table").first()).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(sent.filter(path => ENTRY_DESIGNS.test(path))).toEqual([]);
});

test("a person who may not read Media gets the no-access page and nothing else", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  const limited = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-posts",
  ]).finally(() => admin.dispose());
  try {
    const page = await limited.context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const sent = recordApi(page);
    await gotoAdmin(page, "/media");
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    await page.waitForTimeout(1_000);
    // The early read may have gone (the route cannot know the answer yet),
    // refused by the server; nothing asks again, and nothing breaks.
    expect(
      sent.filter(path => MEDIA_LIST.test(path)).length
    ).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await expect(page.getByRole("button", { name: "List view" })).toHaveCount(
      0
    );
  } finally {
    await limited.context.close();
  }
});

test("a signed-out tab on Media is asked to sign in as on any other screen", async ({
  browser,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  // Media's list is asked for as its route resolves, before the admin knows
  // whether the browser is signed in. Refused, it must not move the visitor
  // to the sign-in page itself: wherever Users (the control, which asks
  // nothing early) leaves a signed-out visitor, Media leaves them too.
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    const landing = async (screen: string): Promise<string> => {
      await page.goto(`/admin/${screen}`);
      await expect(page.getByLabel(/email/i).first()).toBeVisible({
        timeout: 30_000,
      });
      // Long enough for a late refusal to have moved the page.
      await page.waitForTimeout(2_000);
      const url = new URL(page.url());
      return `${url.pathname}${url.search}`.replaceAll(screen, "SCREEN");
    };
    const users = await landing("users");
    expect(await landing("media")).toBe(users);
  } finally {
    await context.close();
  }
});
