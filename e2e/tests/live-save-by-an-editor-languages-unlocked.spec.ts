/**
 * On a site with one language, someone who may change a collection's entries
 * but not publish them opens a live one, in a collection that keeps no drafts,
 * changes its price and saves: the save goes through and the live entry shows
 * the new price. Publish is not offered to them, there or on a draft.
 *
 * Runs only on a playground started with no languages declared
 * (`E2E_LANGUAGES_UNLOCKED_ONLY=1`), since the playground as it ships
 * declares three.
 *
 * @module tests/live-save-by-an-editor-languages-unlocked.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { STORAGE_STATE } from "../global-setup";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { documentBar, saveFromBar } from "./support/document-bar";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { createEntry, expectOk } from "./support/runtime-collection";
import { startWithEnglishAlone } from "./support/site-languages";
import { test } from "./support/test";

// The site's languages decide what a save does, so no spec changes them meanwhile.
test.describe.configure({ mode: "serial", lock: [LOCK.languages] });

const ENTRIES = "/admin/api/collections/bound-entries/entries";

let admin: APIRequestContext;
let editor: LimitedUser;
let page: Page;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  await startWithEnglishAlone(admin);
  editor = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-bound-entries",
    "update-bound-entries",
    "read-block-pages",
  ]);
  page = await editor.context.newPage();
});

test.afterAll(async () => {
  await editor?.context.close();
  await admin?.dispose();
});

const priceField = () =>
  page.locator("main").getByLabel("Price", { exact: true });

/** The price of the live entry. */
async function livePrice(id: string): Promise<unknown> {
  const response = await admin.get(`${ENTRIES}/${id}?depth=0&status=published`);
  await expectOk(response, `reading entry ${id}`);
  const body = (await response.json()) as Record<string, unknown> & {
    item?: Record<string, unknown>;
  };
  return (body.item ?? body).price;
}

test("an editor who may not publish changes the price of a live entry", async () => {
  const tag = uniqueTag();
  const id = await createEntry(admin, "bound-entries", {
    title: `Live ${tag}`,
    slug: `live-${tag}`,
    price: 10,
    status: "published",
  });
  await gotoAdmin(page, `/collections/bound-entries/${id}`);
  await expect(priceField()).toBeEditable({ timeout: 30_000 });
  await expect(priceField()).toHaveValue("10");
  await expect(
    documentBar(page).getByRole("button", { name: /^Publish/ })
  ).toHaveCount(0);

  await priceField().fill("20");
  const answered = page.waitForResponse(
    response =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `${ENTRIES}/${id}`
  );
  await saveFromBar(page);

  const answer = await answered;
  expect(answer.status(), await answer.text()).toBe(200);
  // The control for what this shows: the save names the status, as the editor sends it.
  expect(answer.request().postDataJSON()).toMatchObject({
    price: 20,
    status: "published",
  });
  await expect(
    documentBar(page).getByText("Saved", { exact: true }).first()
  ).toBeVisible();
  expect(await livePrice(id)).toBe(20);
});

test("control: the same editor is offered no Publish on a draft", async () => {
  const tag = uniqueTag();
  const id = await createEntry(admin, "bound-entries", {
    title: `Draft ${tag}`,
    slug: `draft-${tag}`,
    price: 10,
    status: "draft",
  });
  await gotoAdmin(page, `/collections/bound-entries/${id}`);
  await expect(priceField()).toBeEditable({ timeout: 30_000 });
  await expect(
    documentBar(page).getByRole("button", { name: /^Publish/ })
  ).toHaveCount(0);
});
