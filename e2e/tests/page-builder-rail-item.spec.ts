/**
 * The Page Builder's own rail item, in a browser: it sits right after Forms,
 * it opens the Page Builder overview, its panel lists the three libraries with
 * their counts and the bindings report under its own headings, and the
 * Plugins panel no longer lists any of them.
 *
 * Each library goes by one name, the same in the panel and on the overview,
 * and the overview says what each one is in one line.
 *
 * Reads only: nothing here is written, and no number is asserted exactly, so
 * another test adding a saved section meanwhile changes nothing it checks.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

/** The overview's address under the admin, as the rail item opens it. */
const OVERVIEW = "/plugins/nextlyhq-plugin-page-builder/overview";

/** The libraries; headers and footers are components, listed in Components. */
const LIBRARIES = ["Sections", "Components", "Collection templates"];

/** Each library's card on the overview: its name and its one line. */
const OVERVIEW_LINES: ReadonlyArray<readonly [string, string, string]> = [
  [
    "patterns",
    "Sections",
    "Ready-made parts of a page. Add one, then change it freely.",
  ],
  [
    "components",
    "Components",
    "Built once, used on many pages. Edit it once and every page updates.",
  ],
  [
    "templates",
    "Collection templates",
    "The design every blog post (or other entry) uses. Edit it once for all entries.",
  ],
];

/**
 * The names the libraries no longer go by, anywhere an author reads them,
 * the retired Header & footer list's among them.
 */
const OLD_NAMES =
  /\b(?:Layouts?|Patterns?|Templates|Saved sections?|[Hh]eaders? & footers?)\b/;

/** The rail's entries, each named by its label. */
function rail(page: Page): Locator {
  return page.locator("aside[data-shell-answers] nav");
}

/** The rail's entry labels, top to bottom. */
async function railLabels(page: Page): Promise<string[]> {
  return rail(page)
    .locator("a[aria-label], button[aria-label]")
    .evaluateAll(entries =>
      entries.map(entry => entry.getAttribute("aria-label") ?? "")
    );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("sits right after Forms, and opens the overview and its panel", async ({
  page,
}) => {
  await gotoAdmin(page, "");
  await expect
    .poll(async () => {
      const labels = await railLabels(page);
      const forms = labels.indexOf("Forms");
      return forms >= 0 && labels[forms + 1] === "Page Builder";
    })
    .toBe(true);
  await rail(page)
    .getByRole("link", { name: "Page Builder", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${OVERVIEW}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: "Page Builder" })
  ).toBeVisible();

  // The overview's libraries, under Linked and Copies, each counted one with
  // its count.
  const linked = page.getByRole("region", { name: "Linked" });
  const copies = page.getByRole("region", { name: "Copies" });
  for (const kind of ["components", "templates"]) {
    await expect(
      linked
        .getByTestId(`overview-library-${kind}`)
        .getByTestId("overview-library-count")
    ).toHaveText(/^\d+$/);
  }
  await expect(
    copies
      .getByTestId("overview-library-patterns")
      .getByTestId("overview-library-count")
  ).toHaveText(/^\d+$/);
  // A super-admin may create in each, so each offers New.
  await expect(linked.getByRole("link", { name: /^New / })).toHaveCount(2);
  await expect(copies.getByRole("link", { name: /^New / })).toHaveCount(1);
  // The playground's Pages declare a Page Builder field.
  await expect(
    page
      .getByRole("region", { name: "Where it is used" })
      .getByRole("link", { name: "Pages", exact: true })
  ).toBeVisible();

  // The panel beside it: the libraries under Library, each with its number,
  // then Missing fields under Checks only while any are missing, with their
  // number as its badge.
  const panel = page.getByTestId("sub-sidebar");
  const libraryGroup = panel.getByRole("group", { name: "Library" });
  for (const label of LIBRARIES) {
    await expect(
      libraryGroup.getByRole("link", { name: new RegExp(`^${label}, \\d+`) })
    ).toBeVisible();
  }
  // The numbers above came in the one answer the badge's did, so whether
  // the item is left out is decided by now. Which way depends on what other
  // tests left in the run's database: either way, never listed at 0.
  const missing = panel.getByRole("link", { name: /^Missing fields\b/ });
  if ((await missing.count()) > 0) {
    await expect(missing).toHaveAccessibleName(/^Missing fields: [1-9]\d*/);
  }
});

test("names each library once, in the panel and on the overview", async ({
  page,
}) => {
  await gotoAdmin(page, OVERVIEW);
  const families = [
    page.getByRole("region", { name: "Linked" }),
    page.getByRole("region", { name: "Copies" }),
  ];
  for (const [kind, name, line] of OVERVIEW_LINES) {
    const card = page.getByTestId(`overview-library-${kind}`);
    await expect(card.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(card.locator("p")).toHaveText(line);
  }
  for (const family of families) {
    await expect(family).not.toContainText(OLD_NAMES);
  }

  const libraryGroup = page
    .getByTestId("sub-sidebar")
    .getByRole("group", { name: "Library" });
  // The control: the group draws its links, so the check below reads them.
  await expect(libraryGroup.getByRole("link")).toHaveCount(LIBRARIES.length);
  await expect(libraryGroup).not.toContainText(OLD_NAMES);
});

test("reads a new component's area as Use as, Anywhere until chosen, and Anywhere a choice", async ({
  page,
}) => {
  await gotoAdmin(page, "/collections/components/create");
  const useAs = page.locator("main").getByRole("combobox", { name: "Use as" });
  await expect(useAs).toHaveText(/Anywhere/);
  await useAs.click();
  await expect(page.getByRole("option")).toHaveText([
    "Anywhere",
    "Header",
    "Footer",
  ]);
  await page.keyboard.press("Escape");
});

test("leaves the Plugins panel without the Page Builder's items", async ({
  page,
}) => {
  await gotoAdmin(page, "/plugins");
  const panel = page.getByTestId("sub-sidebar");
  await expect(panel.getByText("Plugins", { exact: true })).toBeVisible();
  // The control: the panel lists something besides its heading.
  await expect(panel.getByRole("link").first()).toBeVisible();
  for (const label of [...LIBRARIES, "Missing fields"]) {
    await expect(
      panel.getByRole("link", { name: new RegExp(`^${label}\\b`) })
    ).toHaveCount(0);
  }
});
