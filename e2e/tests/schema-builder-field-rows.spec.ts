/**
 * The Builder's field rows in a real browser, as the agreed board draws them:
 * a 46 px pitch from one row's top to the next at 1440 px, a place to add
 * between two rows that shows on hover without moving any row, each field's
 * width on its row, and a container row's Focus button shown without a hover.
 *
 * The collection is made at runtime, because the playground's own collections
 * are code-first and open read-only.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { includingHidden, test } from "./support/test";

// Creating a collection changes the schema and the dashboard's cards, as for
// the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

test.use({ viewport: { width: 1440, height: 900 } });

/**
 * Stored as a field the Builder made is stored, with its flags written out, so
 * the Builder reads it as unchanged.
 */
const plain = (
  name: string,
  label: string,
  more: Record<string, unknown> = {}
) => ({
  name,
  type: "text",
  label,
  required: false,
  unique: false,
  index: false,
  ...more,
});

const row = (page: Page, path: string) =>
  page.locator(`[role="treeitem"][data-path="${path}"]`);

/** Each row's top, in the page, in the order given. */
async function topsOf(page: Page, paths: readonly string[]) {
  const tops: number[] = [];
  for (const path of paths) {
    const box = await row(page, path).boundingBox();
    expect(box, `the row ${path} is drawn`).not.toBeNull();
    tops.push(box?.y ?? 0);
  }
  return tops;
}

test.describe("the Builder's field rows", () => {
  // A name of its own for each test: a collection made again under the name
  // of one just removed is not what these tests are about.
  let slug = "";
  const TOP = ["headline", "subtitle", "byline"] as const;

  test.beforeEach(async ({ page }, testInfo) => {
    slug = `field_rows_${Date.now()}_${testInfo.workerIndex}`;
    await createRuntimeCollection(page.request, slug, [
      plain("headline", "Headline"),
      plain("subtitle", "Subtitle", { admin: { width: "50%" } }),
      plain("byline", "Byline"),
      {
        ...plain("address", "Address"),
        type: "group",
        fields: [plain("street", "Street")],
      },
    ]);
    await gotoAdmin(page, `/builder/collections/${slug}`);
    await expect(page.getByRole("tree", { name: "Fields" })).toBeVisible();
  });

  test.afterEach(async ({ page }) => {
    await removeRuntimeCollection(page.request, slug);
  });

  // No empty bar above the toolbar: it is drawn in the shell's one top bar,
  // at the top of the page.
  test("the toolbar sits in the page's top bar, at the top of the frame", async ({
    page,
  }) => {
    const bar = await page.getByRole("banner").boundingBox();
    const toolbar = await page.getByTestId("builder-toolbar").boundingBox();
    expect(bar).not.toBeNull();
    expect(toolbar).not.toBeNull();
    if (!bar || !toolbar) return;
    expect(bar.y).toBe(0);
    expect(toolbar.y).toBeGreaterThanOrEqual(bar.y);
    expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(bar.y + bar.height);
  });

  test("rows sit 46 px apart, top to top", async ({ page }) => {
    const tops = await topsOf(page, TOP);
    for (let i = 1; i < tops.length; i++) {
      expect(tops[i] - tops[i - 1]).toBeCloseTo(46, 0);
    }
  });

  test("the place between two rows shows on hover and moves no row", async ({
    page,
  }) => {
    const before = await topsOf(page, TOP);
    const place = page.getByTestId("add-before-Subtitle");
    await place.hover();
    await expect(place).toHaveCSS("opacity", "1");
    expect(await topsOf(page, TOP)).toEqual(before);
  });

  test("a click at a row's lower edge selects the row, not the place below it", async ({
    page,
  }) => {
    const box = await row(page, "headline").boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1);
    await expect(row(page, "headline")).toHaveAttribute(
      "aria-selected",
      "true"
    );
    // The picker, which a click on the place below would have opened.
    await expect(
      page.getByRole("combobox", { name: "Search field types" })
    ).toHaveCount(0);
  });

  test("a field's width is on its row, and a container offers Focus unhovered", async ({
    page,
  }) => {
    await expect(row(page, "subtitle")).toContainText("50%");
    await expect(row(page, "headline")).not.toContainText("%");
    // Away from every row, so nothing is hovered.
    await page.mouse.move(0, 0);
    await expect(page.getByTestId("focus-address")).toBeVisible();
    // Absent altogether, hidden or not: a field that is no container has none.
    await expect(
      includingHidden(page).getByTestId("focus-headline")
    ).toHaveCount(0);
  });
});
