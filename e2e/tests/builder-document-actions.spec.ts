/**
 * The page editor's document actions, in a real browser, as the entry form
 * has them:
 *
 * - "Delete page…" in the ⋯ menu asks first, naming the page; confirmed, the
 *   page is deleted and the Pages list opens;
 * - on a page a review workflow holds (the playground's Reviewed layouts),
 *   the workflow's step takes Publish's place in the Page view: Submit for
 *   review, then Approve, which approves it there, with the stage shown
 *   beside Save;
 * - a required field a draft left empty holds back publishing: the checks
 *   say so, and its check opens Details with the field in focus.
 *
 * What the component tests can't see: the editor's actions reaching the
 * server and the admin's way back to the list, the review state read after
 * each step, and the editor's reveal of a field in Details.
 *
 * @module tests/builder-document-actions.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { createEntry } from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

const RUN = Date.now().toString(36);

/** A page holding one heading, so the canvas has something to draw. */
const CONTENT = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "00000000-0000-4000-8000-00000000d001",
      type: "core/heading",
      version: 1,
      props: { text: "Hello", level: "h2" },
    },
  ],
};

/** The editor's top bar, by its own name. */
const bar = (page: Page) => page.locator('header[aria-label="Editor actions"]');
const canvas = (page: Page) => page.getByRole("region", { name: "Canvas" });
const pair = (page: Page) => page.getByTestId("document-save-publish");

let admin: APIRequestContext;

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
});

test.afterAll(async () => {
  await admin?.dispose();
});

/** Opens `id` of `collection` in the page editor, on the Page view. */
async function openEditor(
  page: Page,
  collection: string,
  id: string
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(
    page,
    `/collections/${collection}/${id}/builder?field=content`
  );
  await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
  await expect(bar(page)).toBeVisible();
}

test("Delete page… asks first, then deletes the page and opens the Pages list", async ({
  page,
}) => {
  const title = `Deleted from the editor ${RUN}`;
  const id = await createEntry(admin, "pages", {
    title,
    slug: `deleted-from-editor-${RUN}`,
    status: "draft",
    content: CONTENT,
  });
  await openEditor(page, "pages", id);

  await bar(page).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete page…" }).click();
  const ask = page.getByRole("alertdialog", { name: `Delete “${title}”?` });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Delete page" }).click();

  await expect(page).toHaveURL(/\/admin\/collections\/pages(\?.*)?$/, {
    timeout: 30_000,
  });
  const read = await admin.get(
    `/admin/api/collections/pages/entries/${id}?status=all`
  );
  expect(read.status()).toBe(404);
});

test("approves a page from the Page view, the step in Publish's place", async ({
  page,
}) => {
  const id = await createEntry(admin, "reviewed-layouts", {
    title: `Reviewed in the editor ${RUN}`,
    summary: "What this layout is for.",
    content: CONTENT,
  });
  await openEditor(page, "reviewed-layouts", id);

  // In Drafting, submitting leads; nothing reads Publish beside it.
  const submit = pair(page).getByRole("button", { name: "Submit for review" });
  await expect(submit).toBeVisible({ timeout: 30_000 });
  await expect(pair(page).locator('[data-action="publish"]')).toHaveCount(0);
  await submit.click();

  // In review: Approve leads, the stage beside Save, Request changes on
  // its arrow.
  const approve = pair(page).getByRole("button", { name: "Approve" });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  await expect(pair(page).getByTestId("document-review-stage")).toHaveAttribute(
    "title",
    /^Review stage: In review/
  );
  await pair(page)
    .getByRole("button", { name: "More ways to publish" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: /^Request changes/ })
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // Approved from the Page view, the canvas still on screen.
  await approve.click();
  await expect(pair(page).getByTestId("document-review-stage")).toHaveAttribute(
    "title",
    /^Review stage: Approved/,
    { timeout: 30_000 }
  );
  await expect(canvas(page)).toBeVisible();
});

test("a required field left empty holds back publishing, and its check opens it in Details", async ({
  page,
}) => {
  // A draft may wait for its summary; publishing may not.
  const id = await createEntry(admin, "reviewed-layouts", {
    title: `Waiting for a summary ${RUN}`,
    content: CONTENT,
  });
  await openEditor(page, "reviewed-layouts", id);

  const checks = bar(page).getByRole("button", { name: /^\d+ checks?: / });
  await expect(checks).toHaveAccessibleName(/1 holds back publishing/, {
    timeout: 30_000,
  });
  await checks.click();
  const list = page.getByRole("dialog", { name: "Page checks" });
  await expect(list.getByText(/^1 holds back publishing · /)).toBeVisible();
  await list
    .getByRole("region", { name: "Holds back publishing" })
    .getByRole("button", { name: /^Summary\./ })
    .click();

  // Details, with the field in focus.
  await expect(page).toHaveURL(/[?&]view=details/);
  await expect(page.getByRole("textbox", { name: "Summary" })).toBeFocused({
    timeout: 15_000,
  });
});
