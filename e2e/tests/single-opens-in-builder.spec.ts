/**
 * A Single whose main field is the page builder opens in the builder, as a
 * page does: the playground's Homepage (a title and a page layout) from the
 * sidebar, its search and the Content screen's row. In the builder, the ⋯
 * menu holds no way to the form: the Single's Details draws its fields and
 * side panel, and History is in the editor's own bar. The form is still at
 * its own address, whose bar and card both lead back. The back
 * arrow reads "Back to content", asks while work is unsaved and opens the
 * Content screen; there is no "Exit editor". Contact details, whose first
 * field is not the builder, opens as a form, and a reader who may only read
 * the Homepage gets its form, read-only.
 *
 * @module tests/single-opens-in-builder.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { STORAGE_STATE } from "../global-setup";

import { block, clickBlock, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { mainMenuRow } from "./support/document-bar";
import { pageDetails } from "./support/settings-doors";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

// The Homepage's layout and its edit lock are shared with other specs.
test.describe.configure({ lock: [LOCK.homepage], timeout: 180_000 });

const HOMEPAGE_API = "/admin/api/singles/homepage";
const BUILDER_URL = /\/admin\/singles\/homepage\/builder\?field=layout$/;
const FORM_URL = /\/admin\/singles\/homepage$/;

const FIRST = "00000000-0000-4000-8000-00000000f601";
const SECOND = "00000000-0000-4000-8000-00000000f602";

function heading(id: string, text: string) {
  return { id, type: "core/heading", version: 1, props: { text, level: "h2" } };
}

/** The Homepage's layout, two headings, so one can go and the page keeps one. */
async function seed(page: Page): Promise<void> {
  const stored = await page.request.patch(HOMEPAGE_API, {
    data: {
      layout: {
        formatVersion: 1,
        kind: "page",
        nodes: [heading(FIRST, "First"), heading(SECOND, "Second")],
      },
      _overwrite: true,
    },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );
}

/** The sidebar's Content list, where its Singles are. */
function contentList(page: Page): Locator {
  return page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
}

/**
 * Where Content lands, by the rail's own entry, with the panel beside it. The
 * tests here share an account, so the list Content keeps is set to Posts
 * first: a Homepage kept by an earlier test would open in its builder, which
 * draws no panel. A test that means Content to reopen a kept one sets it
 * after, by opening it from the panel.
 */
async function openContent(page: Page): Promise<void> {
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const kept = await page.request.patch("/admin/api/me/preferences", {
    data: { contentLastList: "collection:posts" },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(kept.ok(), await kept.text()).toBe(true);
  // The page read the preferences once, before that write: loaded again, it
  // reads the list just kept.
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Content", exact: true })
    .click();
  await expect(contentList(page)).toBeVisible();
}

const canvas = (page: Page) => page.getByRole("region", { name: "Canvas" });

async function builderOpen(page: Page): Promise<void> {
  await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
}

async function moreMenu(page: Page): Promise<void> {
  await page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: "More actions" })
    .click();
}

const leaveQuestion = (page: Page) =>
  page.getByRole("alertdialog", { name: "Unsaved Changes" });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.describe("where a Single opens", () => {
  test("the sidebar's Homepage opens the builder, whose Details holds the form's panel, and its form leads back", async ({
    page,
  }) => {
    await seed(page);
    await openContent(page);
    const link = contentList(page).getByRole("link", {
      name: "Homepage",
      exact: true,
    });
    await expect(link).toHaveAttribute("href", BUILDER_URL);
    await link.click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);

    // The editor keeps History in its own bar, so its ⋯ has no way to the
    // form, whose versions it was the way to.
    await expect(
      page.getByRole("button", { name: "History", exact: true })
    ).toBeVisible();
    await moreMenu(page);
    await expect(
      page.getByRole("menuitem", { name: "Open in the content editor" })
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The form's side panel is in the Single's Details.
    await page
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Details" })
      .click();
    const panel = pageDetails(page).getByRole("complementary", {
      name: "Document panel",
    });
    for (const section of [
      "What this is",
      "Last changed",
      "Shown on (from the builder)",
      "Details",
    ]) {
      await expect(panel.getByRole("region", { name: section })).toBeVisible({
        timeout: 60_000,
      });
    }

    // The form is still at its own address.
    await gotoAdmin(page, "/singles/homepage");
    await expect(page).toHaveURL(FORM_URL);
    await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible({
      timeout: 60_000,
    });

    // The form leads back by its bar, on the main button's menu, and by the
    // card. The row is a link, to its address.
    await expect(await mainMenuRow(page, "Open in builder")).toHaveAttribute(
      "href",
      BUILDER_URL
    );
    await page.keyboard.press("Escape");
    await page
      .locator('[data-slot="page-builder-card"]')
      .getByRole("link", { name: "Open in builder", exact: true })
      .click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);
  });

  test("the Content panel's link opens it there too", async ({ page }) => {
    await openContent(page);
    const link = contentList(page).getByRole("link", {
      name: "Homepage",
      exact: true,
    });
    await expect(link).toHaveAttribute("href", BUILDER_URL);
    await link.click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);
  });

  test("Contact details, whose first field is not the builder, opens as a form", async ({
    page,
  }) => {
    await openContent(page);
    const link = contentList(page).getByRole("link", {
      name: "Contact details",
      exact: true,
    });
    await expect(link).toHaveAttribute(
      "href",
      /\/admin\/singles\/contact-details$/
    );
    await link.click();
    await expect(page).toHaveURL(/\/admin\/singles\/contact-details$/);
    await expect(canvas(page)).toHaveCount(0);
  });
});

test.describe("the back arrow on a Single", () => {
  test("Content reopens the Homepage in its builder after the panel opened it, and Back to content leaves it", async ({
    page,
  }) => {
    await seed(page);
    await openContent(page);
    await contentList(page)
      .getByRole("link", { name: "Homepage", exact: true })
      .click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);

    // Away, then Content: the Homepage again, where the panel opened it.
    await gotoAdmin(page, "/settings");
    await waitForShellAnswers(page);
    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Content", exact: true })
      .click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);

    // Its way out leads where Content lands, but never back into it.
    await page
      .getByRole("button", { name: "Back to content", exact: true })
      .click();
    await page.waitForURL(
      url =>
        !url.pathname.startsWith("/admin/singles/homepage") &&
        url.pathname !== "/admin/content"
    );
    expect(new URL(page.url()).pathname).not.toMatch(
      /^\/admin\/singles\/homepage/
    );
    await expect(contentList(page)).toBeVisible();
  });

  test("is Back to content: it asks while work is unsaved, and opens where Content lands once saved", async ({
    page,
  }) => {
    await seed(page);
    // Opened from the Content panel, as a person does, so the Homepage is
    // what the panel last opened: the way out must still not lead back to it.
    await openContent(page);
    await contentList(page)
      .getByRole("link", { name: "Homepage", exact: true })
      .click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);
    await expect(
      page.getByRole("button", { name: "Exit editor", exact: true })
    ).toHaveCount(0);
    const back = page.getByRole("button", {
      name: "Back to content",
      exact: true,
    });

    const second = await block(page, SECOND);
    await clickBlock(page, SECOND);
    await page.keyboard.press("Delete");
    await expect(second).toHaveCount(0);
    await back.click();
    await expect(leaveQuestion(page)).toBeVisible();
    await leaveQuestion(page)
      .getByRole("button", { name: "Keep Editing" })
      .click();
    await expect(page).toHaveURL(BUILDER_URL);

    const stored = page.waitForResponse(
      response =>
        ["PATCH", "PUT", "POST"].includes(response.request().method()) &&
        response.url().includes("/singles/homepage")
    );
    await pressSave(page);
    expect((await stored).ok()).toBe(true);
    await expect(
      page.locator('[data-topbar="end"]').getByText("Unsaved changes")
    ).toHaveCount(0);
    await back.click();
    // Content's own address leads on, in place of itself, to where a click on
    // Content lands: off the builder, with the Content panel beside the page.
    await page.waitForURL(
      url =>
        !url.pathname.startsWith("/admin/singles/homepage") &&
        url.pathname !== "/admin/content"
    );
    // Not the Homepage again, in its builder or its form.
    expect(new URL(page.url()).pathname).not.toMatch(
      /^\/admin\/singles\/homepage/
    );
    await expect(leaveQuestion(page)).toHaveCount(0);
    await expect(contentList(page)).toBeVisible();
  });
});

test("a reader who may only read the Homepage opens it in the page editor, View only, taking no lock", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  let reader;
  try {
    reader = await signInAsLimitedUser(browser, admin, baseURL, [
      "read-homepage",
    ]);
  } finally {
    await admin.dispose();
  }
  try {
    const page = await reader.context.newPage();
    // Every claim of the document's lock the reader's page asks for, from
    // the first request.
    const claims: string[] = [];
    page.on("request", request => {
      const { pathname } = new URL(request.url());
      if (
        request.method() === "POST" &&
        pathname === "/admin/api/document-lock"
      ) {
        claims.push(request.url());
      }
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    // A reader of Singles alone is sent to the Singles table, beside the
    // same Content panel; the Homepage opens in the page editor, as for
    // everyone, marked View only.
    await gotoAdmin(page, "/singles");
    await waitForShellAnswers(page);
    const link = contentList(page).getByRole("link", {
      name: "Homepage",
      exact: true,
    });
    await expect(link).toHaveAttribute("href", BUILDER_URL);
    await link.click();
    await expect(page).toHaveURL(BUILDER_URL);
    await builderOpen(page);
    const mark = page.getByTestId("builder-view-only");
    await expect(mark).toBeVisible({ timeout: 60_000 });
    await expect(mark).toContainText("View only");
    // No tool that edits the page.
    const bar = page.locator('header[aria-label="Editor actions"]');
    for (const name of [/^Undo/, /^Redo/, /^Search/, /^Save/, /^Publish/]) {
      await expect(bar.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(
      page.getByRole("navigation", { name: "Editor panels" })
    ).toHaveCount(0);
    // And no lock taken.
    expect(claims).toEqual([]);
  } finally {
    await reader.context.close();
  }
});
