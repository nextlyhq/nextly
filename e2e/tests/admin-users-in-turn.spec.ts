/**
 * Two people signing in to the admin in turn each see their own admin.
 *
 * The admin page is prebuilt: one page for every visitor, which a CDN or the
 * browser may keep. It draws nothing from the session on the server (it is a
 * client page, filled in from the session's own API answers), so what is
 * checked of the server is that each person is sent the very same page, and
 * that nothing of either person is in it. The greeting and navigation then
 * check that the per-person answers the page draws from are not shared. Asked in turn
 * (the super-admin, a reader of tags, then the super-admin again), so an
 * answer kept from either person would show up on the other's next load.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { sharedCacheMayKeep } from "../support/shared-cache.mjs";

import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { waitForShellAnswers } from "./support/shell-geometry";
import { fileAccount, test } from "./support/test";

let admin: APIRequestContext;
let reader: LimitedUser;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  // Not a reader of posts: the fixture plugin hosts a Settings page for those,
  // so they are offered Settings.
  reader = await signInAsLimitedUser(browser, admin, baseURL, ["read-tags"]);
});

test.afterAll(async () => {
  await reader?.context.close();
  await admin?.dispose();
});

/** The dashboard's greeting, which names the person signed in. */
const greeting = (page: Page) =>
  page.locator("main").getByText(/^Good (morning|afternoon|evening), /);

/** A section only someone who may change settings is offered. */
const pluginsLink = (page: Page) =>
  page
    .getByRole("navigation")
    .getByRole("link", { name: "Plugins", exact: true });

/**
 * The name the greeting gives, without its time of day, which changes on its
 * own at noon and at six in the evening.
 */
async function greetedName(page: Page): Promise<string> {
  await expect(greeting(page)).toBeVisible({ timeout: 30_000 });
  const text = (await greeting(page).textContent()) ?? "";
  return text.replace(/^Good (morning|afternoon|evening), /, "");
}

async function dashboard(page: Page): Promise<string> {
  await gotoAdmin(page, "/");
  return greetedName(page);
}

/** The admin page as the first person was sent it, to compare the next with. */
let firstAdminPage: string | undefined;

/**
 * The admin page, as the server sends it to this person: the same bytes as
 * everyone else's, and, from a production server, with cache headers that give
 * a shared cache a lifetime to keep it for. The dev server renders every page afresh and sends
 * `no-store`, so it is held to answering only.
 */
async function expectTheSamePrebuiltPage(page: Page): Promise<void> {
  let response = await page.request.get("/admin");
  expect(response.status()).toBe(200);
  if (process.env.E2E_SERVER !== "production") return;
  // The kept page, which every later visitor is sent. A change to grants
  // anywhere in the install (this spec's own role, or another worker's)
  // expires every content read, and the playground's root layout reads the
  // site code into `/admin` (see `app/layout.tsx`), so the request after one
  // regenerates the page: a MISS, which Next.js answers without a lifetime.
  // The regenerated page is kept, and the next request is served it.
  for (
    let tries = 0;
    response.headers()["x-nextjs-cache"] === "MISS" && tries < 3;
    tries += 1
  ) {
    response = await page.request.get("/admin");
    expect(response.status()).toBe(200);
  }
  expect(response.headers()["x-nextjs-cache"]).toBe("HIT");
  expect(sharedCacheMayKeep(response.headers()["cache-control"])).toBe(true);
  const body = await response.text();
  firstAdminPage ??= body;
  expect(body).toBe(firstAdminPage);
}

/** No Plugins, asked once the shell's permission answer is in. */
async function expectNoPlugins(page: Page): Promise<void> {
  // Before the permission answer arrives the sidebar offers no Plugins to
  // anyone, so an absence read earlier would say nothing.
  await waitForShellAnswers(page);
  await expect(pluginsLink(page)).toHaveCount(0);
}

test("each person signing in sees their own admin, whoever signed in before", async ({
  page,
}) => {
  await expectTheSamePrebuiltPage(page);
  const adminName = await dashboard(page);
  // The control: the super-admin is offered Plugins, so its absence for
  // the reader below is about who is signed in.
  await expect(pluginsLink(page)).toBeVisible();

  const readerPage = await reader.context.newPage();
  await expectTheSamePrebuiltPage(readerPage);
  const readerName = await dashboard(readerPage);
  expect(readerName).not.toBe(adminName);
  await expectNoPlugins(readerPage);

  // The super-admin again, after the reader's render.
  await expectTheSamePrebuiltPage(page);
  await page.reload();
  await expect
    .poll(() => greetedName(page), { timeout: 30_000 })
    .toBe(adminName);
  await expect(pluginsLink(page)).toBeVisible();

  // And the reader once more, after the super-admin's.
  await expectTheSamePrebuiltPage(readerPage);
  await readerPage.reload();
  await expect
    .poll(() => greetedName(readerPage), { timeout: 30_000 })
    .toBe(readerName);
  await expectNoPlugins(readerPage);
  await readerPage.close();
});
