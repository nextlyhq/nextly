/**
 * The Schema Builder for a keyboard and a screen reader, in light and dark:
 * every pointer target in the list at least 24 by 24; text that axe reads at
 * 4.5:1 and more over the list, the drawer and the picker; the controls'
 * edges at 3:1 against the drawer (axe has no rule for that, so it is
 * measured); and focus that follows the work, from the toolbar's Add field to
 * the new field's Label and back to its row.
 *
 * The collection is made at runtime, since the playground's own collections
 * are code-first and open read-only.
 */
import { expect, type Page } from "@playwright/test";

import { contrastRatio, gotoAdmin, toRgb, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const slug = `a11y_${Date.now()}`;
const text = (name: string, label: string) => ({
  name,
  type: "text",
  label,
  required: false,
  unique: false,
  index: false,
});

test.beforeAll(async ({ request }) => {
  await createRuntimeCollection(request, slug, [
    text("headline", "Headline"),
    text("summary", "Summary"),
  ]);
});

test.afterAll(async ({ request }) => {
  await removeRuntimeCollection(request, slug);
  // The migrations its apply wrote go when the run ends.
  await removeMigrationsOf(slug);
});

async function openBuilder(page: Page, theme: Theme = "light") {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/builder/collections/${slug}`, theme);
  await expect(page.getByTestId("field-row-summary")).toBeVisible({
    timeout: 30_000,
  });
}

const drawer = (page: Page) =>
  page.getByRole("complementary", { name: "Field settings" });

test("every pointer target in the list is at least 24 by 24", async ({
  page,
}) => {
  await openBuilder(page);
  // Every button in the list and each container's "Add field here". The "+"
  // between two rows is left out on purpose: rows sit 6px apart, so a 24px
  // target there would take clicks meant for them, and adding before a row
  // has full-size equivalents (the row menu's Add above and Add below, and
  // "/"), as WCAG 2.5.8 allows.
  const small = await page
    .locator(
      '[role="tree"] button:not([data-testid^="add-before-"]), [data-testid^="add-inside-"]'
    )
    .evaluateAll(elements =>
      elements
        .filter(element => {
          const style = getComputedStyle(element);
          return style.display !== "none";
        })
        .map(element => {
          const box = element.getBoundingClientRect();
          return {
            what:
              element.getAttribute("data-testid") ??
              element.getAttribute("aria-label") ??
              element.textContent?.trim() ??
              element.tagName,
            width: Math.round(box.width),
            height: Math.round(box.height),
          };
        })
        .filter(each => each.width < 24 || each.height < 24)
    );
  expect(small).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`reads at AA over the list, the drawer and the picker, in ${theme}`, async ({
    page,
  }) => {
    await openBuilder(page, theme);
    await expectNoAxeViolations(page, { include: '[role="tree"]' });

    await page.getByTestId("field-row-summary").click();
    await expect(drawer(page)).toBeVisible();
    await expectNoAxeViolations(page, {
      include: 'aside[aria-label="Field settings"]',
    });

    // The controls' edges, measured: 3:1 against the drawer.
    const background = await toRgb(
      page,
      await drawer(page).evaluate(el => getComputedStyle(el).backgroundColor)
    );
    for (const control of [
      drawer(page).getByRole("textbox", { name: "Label" }),
      drawer(page).getByRole("textbox", { name: "Help text" }),
      drawer(page).getByRole("radiogroup", { name: "Width in the form" }),
    ]) {
      const edge = await toRgb(
        page,
        await control.evaluate(el => getComputedStyle(el).borderTopColor)
      );
      expect(contrastRatio(edge, background)).toBeGreaterThanOrEqual(3);
    }

    // Closed by its own control, so the picker is checked on its own.
    await drawer(page)
      .getByRole("button", { name: "Close field settings" })
      .click();
    await expect(drawer(page)).toHaveCount(0);
    await page
      .getByTestId("builder-toolbar")
      .getByRole("button", { name: "Add field" })
      .click();
    await expectNoAxeViolations(page, { include: '[role="dialog"]' });
  });
}

test("focus follows the work: toolbar Add field, a type, a label, then its Label, then back to its row", async ({
  page,
}) => {
  await openBuilder(page);
  await page
    .getByTestId("builder-toolbar")
    .getByRole("button", { name: "Add field" })
    .click();
  const search = page.getByRole("combobox", { name: "Search field types" });
  await expect(search).toBeFocused();
  await search.fill("text");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Notes");
  await page.keyboard.press("Enter");

  // The drawer opens on the new field, with focus in its Label.
  const label = drawer(page).getByRole("textbox", { name: "Label" });
  await expect(label).toBeFocused();
  await expect(label).toHaveValue("Notes");

  // Closing it puts focus back on the field's row, never on the page.
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByTestId("field-row-notes")).toBeFocused();
});
