/**
 * The Content panel's Views: under the search box and above Recent, they list
 * across every collection and Single the reader may read. A draft saved
 * through the API is counted under Drafts and listed on its page with who
 * edited it; Recently edited lists its save; a release scheduled to publish a
 * post lists the post under Scheduled, named by its release. Each page meets
 * WCAG 2.2 AA in both colour schemes and is used by keyboard alone.
 *
 * Only a browser shows this whole: the server's reads as the person, the
 * panel's numbers and the pages drawing the rows are three layers, and a unit
 * test stubs at least one.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { fileAccount, test } from "./support/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { cancel, release, schedule } from "./support/releases-api";
import { createEntry } from "./support/runtime-collection";
import { waitForShellAnswers } from "./support/shell-geometry";

test.describe.configure({ mode: "serial" });

// Unique to this attempt: a retry runs `beforeAll` again.
const RUN = Date.now().toString(36);
const DRAFT = `Views draft ${RUN}`;
const SCHEDULED = `Views scheduled ${RUN}`;
const RELEASE = `Views release ${RUN}`;

let admin: APIRequestContext;
let page: Page;
let draftId: string;
let releaseId: string;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const storageState = await fileAccount(baseURL, testInfo);
  admin = await playwright.request.newContext({ baseURL, storageState });
  draftId = await createEntry(admin, "posts", {
    title: DRAFT,
    slug: `views-draft-${RUN}`,
    status: "draft",
  });
  const scheduledId = await createEntry(admin, "posts", {
    title: SCHEDULED,
    slug: `views-scheduled-${RUN}`,
    status: "draft",
  });
  releaseId = await release({ request: admin }, RELEASE, scheduledId);
  // A day ahead: never due while the suite runs.
  await schedule(
    { request: admin },
    releaseId,
    new Date(Date.now() + 24 * 60 * 60 * 1000),
    "UTC"
  );
  page = await (await browser.newContext({ baseURL, storageState })).newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  if (releaseId !== undefined) await cancel({ request: admin }, releaseId);
  await page?.context().close();
  await admin?.dispose();
});

/** The Content panel. */
function panel(): Locator {
  return page.getByTestId("sub-sidebar");
}

/** The panel's Views. */
function views(): Locator {
  return panel().getByRole("navigation", { name: "Views" });
}

/**
 * The row naming `title` on a View's page, walking its pages until one holds
 * it: other specs write drafts and schedules beside this one.
 */
async function rowOn(title: string, table: string): Promise<Locator> {
  const rows = page
    .getByRole("table", { name: table })
    .getByRole("row")
    .filter({ hasText: title });
  for (let walked = 0; walked < 20; walked++) {
    await expect(page.getByRole("table", { name: table })).toBeVisible();
    if ((await rows.count()) > 0) return rows;
    const next = page.getByRole("button", { name: "Next" });
    if (!(await next.isVisible()) || (await next.isDisabled())) break;
    await next.click();
  }
  await expect(rows).toHaveCount(1);
  return rows;
}

test("the Views sit under the search box, above Recent and the headings", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);

  await expect(views()).toBeVisible();
  const box = await panel()
    .getByRole("button", { name: /^Search or jump to…/ })
    .boundingBox();
  const viewsBox = await views().boundingBox();
  const headings = await panel()
    .getByRole("navigation", { name: "Content" })
    .boundingBox();
  expect(box!.y).toBeLessThan(viewsBox!.y);
  expect(viewsBox!.y + viewsBox!.height).toBeLessThanOrEqual(headings!.y);
  const recent = panel().getByRole("navigation", { name: "Recent" });
  if (await recent.isVisible()) {
    expect(viewsBox!.y).toBeLessThan((await recent.boundingBox())!.y);
  }
  for (const name of ["Recently edited", "Drafts", "Scheduled"]) {
    await expect(
      views().getByRole("link", { name: new RegExp(`^${name}`) })
    ).toBeVisible();
  }
});

test("Drafts counts the draft and lists it, with who edited it last", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);

  const drafts = views().getByRole("link", { name: /^Drafts, \d+\+?$/ });
  await expect(drafts).toBeVisible({ timeout: 30_000 });
  await drafts.click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Drafts" })
  ).toBeVisible();
  const row = await rowOn(DRAFT, "Drafts");
  await expect(row).toContainText("Posts");
  // Who edited it last is named, from the trail of its save.
  const editedBy = row.getByRole("cell").nth(2);
  await expect(editedBy).not.toHaveText("");
  await row.getByRole("link", { name: DRAFT }).click();
  await expect(page).toHaveURL(new RegExp(`/collections/posts/${draftId}`));
});

test("Recently edited lists the save, and Recent's Show all leads there", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await views().getByRole("link", { name: "Recently edited" }).click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Recently edited" })
  ).toBeVisible();
  await rowOn(DRAFT, "Recently edited");

  // Opening the draft in its editor records it under Recent. The test waits
  // for that record itself: a navigation straight after the open can cancel
  // the request, and then Recent has nothing to list. Its Show all opens the
  // same View.
  const recorded = page.waitForResponse(
    response =>
      response.request().method() === "POST" &&
      response.url().endsWith("/me/recent")
  );
  await gotoAdmin(page, `/collections/posts/${draftId}`);
  expect((await recorded).ok()).toBe(true);
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await panel()
    .getByRole("navigation", { name: "Recent" })
    .getByRole("link", { name: "Show all recently edited" })
    .click();
  await expect(page).toHaveURL(/\/admin\/content\/recent$/);
});

test("Scheduled lists the post its release will publish, named by the release", async () => {
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  await views()
    .getByRole("link", { name: /^Scheduled/ })
    .click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Scheduled" })
  ).toBeVisible();
  const row = await rowOn(SCHEDULED, "Scheduled");
  await expect(row).toContainText("Publish");
  await expect(row.getByRole("link", { name: RELEASE })).toHaveAttribute(
    "href",
    `/admin/releases/${releaseId}`
  );
});

for (const theme of ["light", "dark"] as const) {
  test(`the Views and their pages meet WCAG 2.2 AA in the ${theme} scheme`, async () => {
    await gotoAdmin(page, "/content/drafts", theme);
    await waitForShellAnswers(page);
    await rowOn(DRAFT, "Drafts");
    await expectNoAxeViolations(page);
  });
}

test("a View's page is used by keyboard alone: Tab reaches the draft's link, Enter opens it", async () => {
  await gotoAdmin(page, "/content/drafts");
  await waitForShellAnswers(page);
  const row = await rowOn(DRAFT, "Drafts");
  const link = row.getByRole("link", { name: DRAFT });

  await page.locator("body").focus();
  let reached = false;
  for (let press = 0; press < 120 && !reached; press++) {
    await page.keyboard.press("Tab");
    reached = await link.evaluate(node => node === document.activeElement);
  }
  expect(reached, "Tab reaches the draft's link").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/collections/posts/${draftId}`));
});
