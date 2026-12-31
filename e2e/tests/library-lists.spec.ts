/**
 * The Page Builder's library lists match the admin's other lists, in a
 * browser 1280 px wide:
 *
 * - Components and Collection templates say "Used on" for each row, and no
 *   list says "Reuse"; Sections, whose rows are copied into pages, say so
 *   under the title instead.
 * - No Slug column and no API button until the reader turns them on in
 *   Columns.
 * - Buttons in sentence case: "New ▾" on Components (New component, New
 *   header, New footer), "New section", "New collection template".
 * - Each row's ⋯ is in view without scrolling sideways, with every column on.
 * - One breadcrumb: the lists, a component's form and the plugin's own pages
 *   all start at "Page Builder".
 *
 * Seeds its own component, named with one stamp, and searches the list for
 * it, so components other specs add meanwhile change nothing it checks.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/library-lists.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const CARD = `Lists card ${STAMP}`;

/** The row of the list naming `title`. */
function row(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ hasText: title });
}

/** The trail in the admin's top bar. */
function trail(page: Page): Locator {
  return page.getByRole("navigation", { name: "Breadcrumb" });
}

/** Turn `name` on in the list's Columns menu. */
async function turnOn(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Columns" }).click();
  const item = page.getByRole("menuitemcheckbox", { name, exact: true });
  await expect(item).toHaveAttribute("aria-checked", "false");
  await item.click();
  await page.keyboard.press("Escape");
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("the Components list: Used on, no Slug or API until turned on, New ▾, the ⋯ in view", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  const created = await page.request.post(
    `${API}/collections/components/entries`,
    {
      data: {
        title: CARD,
        slug: `lists-card-${STAMP}`,
        content: { formatVersion: 1, kind: "component", nodes: [] },
        status: "published",
      },
    }
  );
  expect(created.ok(), await created.text()).toBe(true);
  // Counted through first: a server no scheduler drains, and no migrate has
  // counted, reads every count as a floor, which says "None found" rather
  // than "Not used".
  await countEveryPage(page.request);

  await gotoAdmin(page, "/collections/components");
  await expect(
    page.getByRole("columnheader", { name: "Used on" })
  ).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Reuse" })).toHaveCount(
    0
  );
  await expect(page.getByRole("columnheader", { name: "Slug" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "API" })).toHaveCount(0);

  await page.getByPlaceholder("Search Components...").fill(STAMP);
  // A new component no page uses.
  await expect(row(page, CARD)).toContainText("Not used");

  // The trail starts at the Page Builder, linking to its overview.
  await expect(
    trail(page).getByRole("link", { name: "Page Builder" })
  ).toHaveAttribute("href", /\/admin\/plugins\/nextlyhq-plugin-page-builder/);

  // Slug and the API button, once turned on in Columns.
  await turnOn(page, "Slug");
  await expect(page.getByRole("columnheader", { name: "Slug" })).toBeVisible();
  await turnOn(page, "API button");
  await expect(page.getByRole("button", { name: "API" })).toBeVisible();

  // With every column on, the row's ⋯ is still in view.
  for (const name of ["Description", "Category", "ID"]) {
    const item = page.getByRole("menuitemcheckbox", { name, exact: true });
    await page.getByRole("button", { name: "Columns" }).click();
    if ((await item.getAttribute("aria-checked")) === "false") {
      await item.click();
    }
    await page.keyboard.press("Escape");
  }
  await expect(
    row(page, CARD).getByRole("button", { name: /^Actions for / })
  ).toBeInViewport({ ratio: 1 });

  // New ▾: a component, a header or a footer; a header opens the form with
  // Use as set to Header, under the same trail.
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "New component",
    "New header",
    "New footer",
  ]);
  await page.getByRole("menuitem", { name: "New header" }).click();
  await expect(page).toHaveURL(
    /\/collections\/components\/create\?use-as=header$/
  );
  await expect(page.getByRole("combobox", { name: "Use as" })).toHaveText(
    "Header"
  );
  await expect(
    trail(page).getByRole("link", { name: "Page Builder" })
  ).toBeVisible();
});

test("the Sections list says what a section is, with no Used on or Reuse, and New section", async ({
  page,
}) => {
  await gotoAdmin(page, "/collections/patterns");
  await expect(
    page.getByText(
      "Sections are copied into pages; editing one here doesn't change pages that already use it."
    )
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New section" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Used on" })).toHaveCount(
    0
  );
  await expect(page.getByRole("columnheader", { name: "Reuse" })).toHaveCount(
    0
  );
  await expect(page.getByRole("columnheader", { name: "Slug" })).toHaveCount(0);
});

test("the Collection templates list offers New collection template, in sentence case", async ({
  page,
}) => {
  // A site's templates are shared by the whole suite, so none is made here:
  // the list's Used on column is held by the plugin's own tests.
  await gotoAdmin(page, "/collections/templates");
  await expect(
    page.getByRole("button", { name: "New collection template" })
  ).toBeVisible();
  await expect(
    trail(page).getByRole("link", { name: "Page Builder" })
  ).toBeVisible();
});

test("the plugin's own pages start their trail where its lists do", async ({
  page,
}) => {
  await gotoAdmin(page, "/plugins/nextlyhq-plugin-page-builder/fonts");
  await expect(
    trail(page).getByRole("link", { name: "Page Builder" })
  ).toBeVisible();
  await expect(trail(page)).not.toContainText("Dashboard");
});
