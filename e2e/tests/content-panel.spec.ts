/**
 * The Content panel is one list: the rail's Content item opens it with the
 * collections under a Collections heading and the Singles under a Singles
 * heading, each with its count, a Single marked in words. Its one box,
 * "Search or jump to…", opens the command palette holding what was typed and
 * never filters the panel; a Single opens straight into its editor, and a
 * heading the person folds stays folded after a reload.
 *
 * Reads the whole collection set (each heading's count), so it holds the
 * schema lock against a spec creating collections meanwhile.
 *
 * @module tests/content-panel.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { waitForShellAnswers } from "./support/shell-geometry";

test.describe.configure({ lock: [LOCK.schema] });

/** The panel's list of content, where its headings and links are. */
function contentList(page: Page): Locator {
  return page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" });
}

/** A heading's button: named by its label and its count. */
function heading(page: Page, label: "Collections" | "Singles"): Locator {
  return contentList(page).getByRole("button", {
    name: new RegExp(`^${label}, \\d+$`),
  });
}

/**
 * The count a heading shows, read from its name. A heading whose list is still
 * arriving is named without a count, so this waits for the settled one.
 */
async function countOf(page: Page, label: "Collections" | "Singles") {
  await expect(heading(page, label)).toHaveAccessibleName(
    new RegExp(`^${label}, \\d+$`)
  );
  const name = await heading(page, label).getAttribute("aria-label");
  return Number(name?.split(", ")[1]);
}

/** Both headings' counts settled: each list has fully arrived. */
async function countsSettled(page: Page) {
  for (const label of ["Collections", "Singles"] as const) {
    await expect(
      contentList(page).getByRole("button", {
        name: new RegExp(`^${label}, \\d+$`),
      })
    ).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  // The rail's entry opens where Content lands, with the panel beside it.
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Content", exact: true })
    .click();
  await expect(contentList(page)).toBeVisible();
});

test("lists Collections then Singles, each heading with its count", async ({
  page,
}) => {
  const collections = heading(page, "Collections");
  const singles = heading(page, "Singles");
  await expect(collections).toBeVisible();
  await expect(singles).toBeVisible();
  // Collections first, in one list with no switch between the kinds.
  const top = async (locator: Locator) => (await locator.boundingBox())?.y;
  expect(await top(collections)).toBeLessThan((await top(singles)) ?? 0);
  await expect(
    page.getByRole("navigation", { name: "Content type" })
  ).toHaveCount(0);

  expect(await countOf(page, "Collections")).toBeGreaterThan(0);
  expect(await countOf(page, "Singles")).toBeGreaterThan(0);
  await expect(
    contentList(page).getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();
  await expect(
    contentList(page).getByRole("link", {
      name: "Homepage",
      exact: true,
    })
  ).toBeVisible();
});

test("its box opens the command palette holding what was typed, and leaves the panel as it was", async ({
  page,
}) => {
  // Read only once both lists have arrived: a heading still loading shows no
  // count.
  await countsSettled(page);
  const before = {
    collections: await countOf(page, "Collections"),
    singles: await countOf(page, "Singles"),
  };

  await page
    .getByTestId("sub-sidebar")
    .getByRole("button", { name: /^Search or jump to…/ })
    .focus();
  await page.keyboard.type("page");

  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  await expect(palette.getByPlaceholder("Search or jump to…")).toHaveValue(
    "page"
  );
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  // The panel lists what it listed before: nothing was filtered.
  expect({
    collections: await countOf(page, "Collections"),
    singles: await countOf(page, "Singles"),
  }).toEqual(before);
  await expect(
    contentList(page).getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();
  // An absence check sees hidden elements too: a hidden copy of the page
  // holding the old search field would otherwise pass it. Both halves keep
  // them: the test-id lookup through `includingHidden`, and the role lookup,
  // which leaves hidden elements out unless asked.
  await expect(
    includingHidden(page)
      .getByTestId("sub-sidebar")
      .getByRole("textbox", { includeHidden: true })
  ).toHaveCount(0);
});

test("a Single opens straight into its editor, with no list page first", async ({
  page,
}) => {
  const link = contentList(page).getByRole("link", {
    name: "Site Settings",
    exact: true,
  });
  await expect(link).toBeVisible();
  await link.click();
  await page.waitForURL(/\/admin\/singles\/site-settings$/);
  // The editor itself, its own field in view, not a list of entries.
  await expect(page.getByRole("textbox", { name: /Site Name/ })).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("a folded heading stays folded after a reload", async ({ page }) => {
  const singles = heading(page, "Singles");
  const homepage = contentList(page).getByRole("link", {
    name: "Homepage",
    exact: true,
  });
  await expect(homepage).toBeVisible();

  await singles.click();
  await expect(singles).toHaveAttribute("aria-expanded", "false");
  await expect(homepage).toBeHidden();

  // The overview's own address opens the panel beside it.
  await page.reload();
  await waitForShellAnswers(page);
  await expect(heading(page, "Singles")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await expect(homepage).toBeHidden();
  // Only the folded heading: Collections stays open.
  await expect(heading(page, "Collections")).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(
    contentList(page).getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();
});
