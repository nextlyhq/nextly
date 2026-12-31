/**
 * The builder's SEO tab is the SEO plugin's own, shown in the page's Details
 * exactly where the page's edit page shows its SEO tab, and once. The
 * playground runs the SEO plugin as the founder's configuration does: it
 * names its own types and leaves the Page Builder's Pages out. So a Page has
 * no SEO tab in either place, and the right panel says SEO is turned off for
 * Pages. An SEO page, which the plugin edits and which the builder can open,
 * has the tab: the right panel says in one line what it has and opens it,
 * and one Save stores what is typed there.
 *
 * @module tests/builder-seo-tab.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { clearSelection, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { createEntry } from "./support/runtime-collection";
import {
  openPageSettings as openDetails,
  showPage,
} from "./support/settings-doors";
import { test } from "./support/test";

// The dashboard SEO spec counts the SEO pages before and after it writes its
// own, so a page written here must not land in between.
test.describe.configure({ lock: [LOCK.dashboard], timeout: 180_000 });

const RUN = Date.now().toString(36);

const canvas = (page: Page) => page.getByRole("region", { name: "Canvas" });
const seoTab = (scope: Page | Locator) =>
  scope.getByRole("tab", { name: /^SEO\b/ });
const pagePanel = (page: Page) =>
  page
    .getByRole("complementary", { name: "Right panel" })
    .getByRole("region", { name: "Page settings" });

async function openBuilder(page: Page, path: string): Promise<void> {
  await gotoAdmin(page, path);
  await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
}

test("a page whose type the SEO plugin leaves out has no SEO tab in either place, and says SEO is turned off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const id = await createEntry(page.request, "pages", {
    title: `No SEO here ${RUN}`,
    slug: `no-seo-here-${RUN}`,
    content: { formatVersion: 1, kind: "page", nodes: [] },
  });

  // The entry page draws no SEO tab for Pages.
  await gotoAdmin(page, `/collections/pages/${id}`);
  await expect(page.getByTestId("document-bar")).toBeVisible();
  await expect(seoTab(page)).toHaveCount(0);

  // Nor does the builder's Details.
  await openBuilder(page, `/collections/pages/${id}/builder?field=content`);
  const details = await openDetails(page);
  await expect(
    details.getByRole("textbox", { name: "Title", exact: true })
  ).toBeVisible();
  await expect(seoTab(details)).toHaveCount(0);
  await showPage(page);

  // The right panel's page settings say SEO is turned off.
  await clearSelection(page);
  await expect(
    pagePanel(page).getByText("SEO is turned off for Pages.")
  ).toBeVisible();
});

test("where the SEO plugin edits the page's type, Details has one SEO tab, the entry page's: typed there, read by the right panel, saved once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const id = await createEntry(page.request, "seo-pages", {
    title: `Built and found ${RUN}`,
    slug: `built-and-found-${RUN}`,
    excerpt: "An excerpt the description falls back to.",
  });
  const typed = `Typed in the builder ${RUN}`;

  await openBuilder(page, `/collections/seo-pages/${id}/builder?field=body`);
  const details = await openDetails(page);
  // One SEO tab: the form's own, and not a second copy from the builder.
  await expect(seoTab(details)).toHaveCount(1);
  // And the plugin's section in the form's side panel, once too.
  await expect(
    details
      .getByRole("complementary", { name: "Document panel" })
      .getByRole("region", { name: "Search", exact: true })
  ).toHaveCount(1);
  await seoTab(details).click();
  await details.getByLabel("Title on Google").fill(typed);
  await expect(details.getByTestId("seo-search-title")).toHaveText(typed);
  await showPage(page);

  // The right panel says in one line what the tab's own answer has, and
  // names the page's fields that are in Details.
  await clearSelection(page);
  const search = pagePanel(page).getByRole("region", {
    name: "Search results",
  });
  await expect(search.getByTestId("seo-search-line")).toHaveText(
    "Title and description set"
  );
  await expect(pagePanel(page)).toContainText(
    "Excerpt, Author, Published at and 1 more field are in Details."
  );

  // Open SEO goes back to Details, on the SEO tab.
  await search.getByRole("button", { name: "Open SEO" }).click();
  await expect(seoTab(details)).toHaveAttribute("aria-selected", "true");
  await expect(details.getByLabel("Title on Google")).toHaveValue(typed);
  await showPage(page);

  // One Save stores it.
  await pressSave(page);
  await expect
    .poll(async () => {
      const read = await page.request.get(
        `/admin/api/collections/seo-pages/entries/${id}?depth=0`
      );
      const item = (await read.json()) as {
        seo?: { metaTitle?: unknown } | null;
      };
      return item.seo?.metaTitle;
    })
    .toBe(typed);
});
