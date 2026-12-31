/**
 * An entry opens where its collection's fields say, the same from every link
 * meant to open it. The fixture's builder-first pages have their Page Builder
 * field after an excerpt, not first, and say nothing about where they open:
 * a list row, a row found by the list's search and a row of the dashboard's
 * Continue card all open the builder, and a middle click opens it in a new
 * tab. Opening the form by its own address keeps working and changes
 * nothing about where the next click lands. A reader who may only read opens
 * the builder too, marked View only, as everyone else does; a row opened in
 * a second language opens its translation page in that language; and with
 * the builder's views not published, as on a site without the plugin, every
 * row opens the form.
 */
import { expect, type Page, type Route } from "@playwright/test";

import { STORAGE_STATE } from "../global-setup";

import { gotoAdmin } from "./support/admin";
import { openMainMenu, SAVE_NAME } from "./support/document-bar";
import { signInAsLimitedUser } from "./support/limited-user";
import { LOCK } from "./support/locks";
import { createEntry } from "./support/runtime-collection";
import { test } from "./support/test";

// Reads the dashboard's Continue card, which other specs arrange.
test.describe.configure({ lock: [LOCK.dashboard] });

const SLUG = "builder-first-pages";
const LIST = `/collections/${SLUG}`;
const RUN = Date.now().toString(36);

/** The builder's address for an entry, on the field the collection names. */
const builderAt = (id: string) =>
  new RegExp(`/admin/collections/${SLUG}/${id}/builder\\?field=sections$`);
/** The form's address for an entry, with nothing after it. */
const formAt = (id: string) => new RegExp(`/admin/collections/${SLUG}/${id}$`);

/** A new draft of the collection, saved by whoever `page` is signed in as. */
async function savePage(page: Page, title: string): Promise<string> {
  return createEntry(page.request, SLUG, {
    title,
    excerpt: "A short summary.",
    status: "draft",
  });
}

/** The link a list row draws for `title`. */
const rowLink = (page: Page, title: string) =>
  page
    .getByRole("table", { name: "Entries table" })
    .getByRole("link", { name: title, exact: true });

const excerpt = (page: Page) =>
  page.locator("main").getByRole("textbox", { name: "Excerpt", exact: true });

test("a list row opens the builder, and the form's own address still opens the form", async ({
  page,
}) => {
  const title = `Opens in builder ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, LIST);
  await expect(rowLink(page, title)).toHaveAttribute("href", builderAt(id));
  await rowLink(page, title).click();
  await expect(page).toHaveURL(builderAt(id));
  await expect(excerpt(page)).toHaveCount(0);

  // An old link or a bookmark to the form keeps opening the form.
  await gotoAdmin(page, `${LIST}/${id}`);
  await expect(excerpt(page)).toHaveValue("A short summary.");
  // Where the builder's views are published, the form's document bar offers
  // the way back in: the row the test with them unpublished finds absent.
  const menu = await openMainMenu(page);
  await expect(
    menu.getByRole("menuitem", { name: "Open in builder" })
  ).toBeVisible();
});

test("opening the form changes nothing about where the next click lands", async ({
  page,
}) => {
  const title = `No memory ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, `${LIST}/${id}`);
  await expect(excerpt(page)).toBeVisible();
  await gotoAdmin(page, LIST);
  await rowLink(page, title).click();
  await expect(page).toHaveURL(builderAt(id));
});

test("a row found by the list's search opens the builder", async ({ page }) => {
  const title = `Found by search ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, LIST);
  await page.getByRole("searchbox").first().fill(title);
  await expect(rowLink(page, title)).toHaveCount(1);
  await rowLink(page, title).click();
  await expect(page).toHaveURL(builderAt(id));
});

test("a middle click on a row opens the builder in a new tab", async ({
  page,
  context,
}) => {
  const title = `New tab ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, LIST);
  const listUrl = page.url();
  const opened = context.waitForEvent("page");
  await rowLink(page, title).click({ button: "middle" });
  const tab = await opened;
  await tab.waitForLoadState();
  await expect(tab).toHaveURL(builderAt(id));
  expect(page.url()).toBe(listUrl);
  await tab.close();
});

test("a Continue card row opens the builder", async ({ page }) => {
  const title = `Continue in builder ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, "");
  const row = page
    .getByTestId("widget-cell-core/continue")
    .getByTestId("entity-row")
    .filter({ hasText: title });
  const link = row.getByRole("link", { name: title });
  await expect(link).toHaveAttribute("href", builderAt(id));
  await link.click();
  await expect(page).toHaveURL(builderAt(id));
});

test("a row opened in a second language opens its translation page", async ({
  page,
}) => {
  const title = `In Spanish ${RUN}`;
  const id = await savePage(page, title);

  await gotoAdmin(page, LIST);
  const row = page
    .getByRole("table", { name: "Entries table" })
    .getByRole("row")
    .filter({ hasText: title });
  await row.getByRole("button", { name: /^Open in Spanish/ }).click();
  await expect(page).toHaveURL(
    `/admin/translations/collections/${SLUG}/${id}?locale=es`
  );
  // The Excerpt, to be written in Spanish: the entry holds none yet, and the
  // English it was saved with is not shown in its place.
  await expect(
    page
      .getByRole("group", { name: "Excerpt", exact: true })
      .locator('[data-slot="translation-target"]')
      .getByRole("textbox", { name: "Excerpt", exact: true })
  ).toHaveValue("");
});

test("a reader who may only read opens the builder, marked View only", async ({
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  const title = `Read only ${RUN}`;
  let reader;
  let id: string;
  try {
    id = await createEntry(admin, SLUG, {
      title,
      excerpt: "A short summary.",
      status: "draft",
    });
    reader = await signInAsLimitedUser(browser, admin, baseURL, [
      `read-${SLUG}`,
    ]);
  } finally {
    await admin.dispose();
  }
  try {
    const page = await reader.context.newPage();
    await gotoAdmin(page, LIST);
    // Where everyone else lands, so a reader sees the page as it is drawn;
    // the editor offers them nothing that edits it.
    await expect(rowLink(page, title)).toHaveAttribute("href", builderAt(id));
    await rowLink(page, title).click();
    await expect(page).toHaveURL(builderAt(id));
    await expect(page.getByTestId("builder-view-only")).toContainText(
      "View only",
      { timeout: 60_000 }
    );
  } finally {
    await reader.context.close();
  }
});

/**
 * The workspace half of the admin's metadata, which lists the plugins, with
 * every plugin's document views taken out.
 */
async function withoutDocumentViews(route: Route): Promise<void> {
  try {
    const response = await route.fetch();
    const body = (await response.json()) as {
      plugins?: Record<string, unknown>[];
    };
    for (const plugin of body.plugins ?? []) delete plugin.documentViews;
    await route.fulfill({ response, json: body });
  } catch {
    // The page went away mid-request; nothing is left to answer.
  }
}

test("with the builder's views not published, a row opens the form", async ({
  page,
}) => {
  const title = `No builder ${RUN}`;
  const id = await savePage(page, title);

  // The startup request carries the same answer in one batch; refused, the
  // admin asks each path on its own, so the metadata comes from the route below.
  await page.route(
    url => url.pathname.endsWith("/startup"),
    async route => {
      try {
        await route.abort();
      } catch {
        // The page went away mid-request.
      }
    }
  );
  await page.route(
    url => url.pathname.endsWith("/admin-meta/workspace"),
    withoutDocumentViews
  );
  await gotoAdmin(page, LIST);
  await expect(rowLink(page, title)).toHaveAttribute("href", formAt(id));
  await rowLink(page, title).click();
  await expect(excerpt(page)).toHaveValue("A short summary.");
  // The admin offers no way into the builder where its views are not
  // published. Asked of the document bar's menu, where the admin lists a
  // document's other views, opened, with a row it always holds seen first:
  // counting the words "Open in builder" across the page answered before
  // the page builder field's own card had drawn, so it passed or failed by
  // timing. That card is the plugin's field, which a site without the plugin
  // does not draw at all; removing only the views from the metadata, as this
  // does, leaves it on the form with a way in of its own.
  const menu = await openMainMenu(page);
  await expect(menu.getByRole("menuitem", { name: SAVE_NAME })).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Open in builder" })
  ).toHaveCount(0);
});
