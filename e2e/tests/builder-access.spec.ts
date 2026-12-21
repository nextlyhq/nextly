/**
 * An author, who may read and edit Posts and holds none of the schema-change
 * permissions, is not offered the Builders, and is told they can't open a
 * builder address, with no builder screen drawn.
 *
 * Only a browser shows this whole: the server's answer for the reader, the
 * rail drawn from it, and the guard in front of each builder screen are three
 * layers, and a component test stubs at least one.
 *
 * It runs on the dev server (`DEV_SPECS` in `playwright.config.ts`): a
 * production build turns the builder off, and its guard sends every reader to
 * the dashboard before this page can say no.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { fileAccount, test } from "./support/test";

import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { waitForShellAnswers } from "./support/shell-geometry";

// One signed-in user for the whole file: signing in spends the auth budget.
test.describe.configure({ mode: "serial" });

let admin: APIRequestContext;
let author: LimitedUser;
let page: Page;

/** The rail's entries, each named by its label, once the rail has settled. */
function rail(page: Page): Locator {
  return page.locator("aside[data-shell-answers] nav");
}

/** Every address of the schema builder's screens. */
const BUILDER_ADDRESSES = [
  "/builder/collections",
  "/builder/collections/new",
  "/builder/collections/posts",
  "/builder/singles",
  "/builder/singles/new",
  "/builder/field-groups",
  "/builder/field-groups/new",
  "/builder/schema-changes",
];

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  author = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-posts",
    "update-posts",
  ]);
  page = await author.context.newPage();
});

test.afterAll(async () => {
  await author?.context.close();
  await admin?.dispose();
});

test("an author's rail has no Builders entry", async () => {
  await gotoAdmin(page, "");
  // Content is the control that the rail was read at all; Content can be drawn
  // while Builders is still undecided, so its absence is read once every answer
  // the rail waits on is in.
  await expect(rail(page).getByRole("link", { name: "Content" })).toBeVisible();
  await waitForShellAnswers(page);
  await expect(rail(page).getByRole("link", { name: "Builders" })).toHaveCount(
    0
  );
});

for (const address of BUILDER_ADDRESSES) {
  test(`an author is told they can't open ${address}`, async () => {
    await gotoAdmin(page, address);
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    // No builder screen behind it: neither the Builders panel nor a field tree.
    await expect(
      page.getByRole("navigation", { name: "Builders" })
    ).toHaveCount(0);
    await expect(page.getByRole("tree", { name: "Fields" })).toHaveCount(0);
  });
}
