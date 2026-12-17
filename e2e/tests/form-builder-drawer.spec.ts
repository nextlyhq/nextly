/**
 * The form editor's field settings at every window width, placed by the same
 * rule as the Schema Builder's drawer: docked at the window's right edge,
 * 480px wide and full height, with all five tabs in sight, from 1280px while
 * the list keeps 480px beside it; over the list, which keeps its full width,
 * below that; and a full-screen sheet with a back control and a one-button
 * tab menu on a phone.
 *
 * The form is never saved: a field added to a new form opens its settings,
 * which is all this reads.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const TABS = ["General", "Validation", "Display", "Conditions", "Advanced"];

const docked = (page: Page) =>
  page.getByRole("complementary", { name: "Field settings" });
const overlaid = (page: Page) =>
  page.getByRole("dialog", { name: "Field settings" });
const list = (page: Page) => page.locator('ul[aria-label="Form fields"]');

/** A new form's builder at `width`, with one text field whose settings are open. */
async function formWithField(page: Page, width: number, height = 900) {
  await page.setViewportSize({ width, height });
  await gotoAdmin(page, "/collections/forms/create");
  await page
    .getByRole("navigation", { name: "Form pages" })
    .getByRole("link", { name: /^Builder/ })
    .click();
  await page.getByRole("button", { name: "Add field" }).first().click();
  // The picker by its name: on a narrow window the new field's settings
  // open as a dialog of their own as the picker closes.
  const picker = page.getByRole("dialog", { name: "Add a field" });
  const search = picker.getByRole("combobox", { name: "Search field types" });
  await search.fill("text");
  await search.press("Enter");
  await picker.getByRole("textbox", { name: "Label" }).fill("Company");
  await picker.getByRole("button", { name: "Add field" }).click();
  await expect(picker).toHaveCount(0);
}

/** Reopens the field's settings from its row. */
async function openCompany(page: Page) {
  await list(page)
    .getByRole("button", { name: /^Company/ })
    .first()
    .click();
}

async function expectTabsFit(drawer: Locator) {
  const row = drawer.getByRole("tablist");
  await expect(row).toBeVisible();
  await expect(drawer.getByRole("tab")).toHaveText(TABS);
  const measured = await row.evaluate(tabList => {
    const fit = tabList.parentElement as HTMLElement;
    const box = fit.getBoundingClientRect();
    return {
      inside: [...tabList.querySelectorAll('[role="tab"]')]
        .map(tab => tab.getBoundingClientRect())
        .every(
          tab => tab.left >= box.left - 0.5 && tab.right <= box.right + 0.5
        ),
      rowScroll: [fit.scrollWidth, fit.clientWidth],
      listScroll: [tabList.scrollWidth, tabList.clientWidth],
    };
  });
  expect(measured.inside).toBe(true);
  expect(measured.rowScroll[0]).toBe(measured.rowScroll[1]);
  expect(measured.listScroll[0]).toBe(measured.listScroll[1]);
}

test.describe("the form editor's field settings", () => {
  for (const width of [1280, 1440, 1920]) {
    test(`dock at the right edge, 480px wide and full height, every tab in sight, at ${width}px`, async ({
      page,
    }) => {
      await formWithField(page, width);
      const drawer = docked(page);
      await expect(drawer).toBeVisible();
      const box = await drawer.boundingBox();
      const viewport = page.viewportSize();
      expect(Math.round(box!.width)).toBe(480);
      expect(Math.round(box!.x + box!.width)).toBe(viewport!.width);
      await drawer.getByRole("tab", { name: "Display" }).click();
      const after = await drawer.boundingBox();
      expect(Math.round(after!.y + after!.height)).toBe(viewport!.height);
      await expectTabsFit(drawer);
    });
  }

  for (const width of [1024, 768]) {
    test(`open over the list at ${width}px, the list keeping its width, closed by ✕ and by Escape`, async ({
      page,
    }) => {
      await formWithField(page, width);
      const drawer = overlaid(page);
      await expect(drawer).toBeVisible();
      await expect(docked(page)).toHaveCount(0);
      await expectTabsFit(drawer);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      const listWidth = (await list(page).boundingBox())?.width;

      await openCompany(page);
      await expect(overlaid(page)).toBeVisible();
      expect((await list(page).boundingBox())?.width).toBe(listWidth);
      await overlaid(page)
        .getByRole("button", { name: "Close field settings" })
        .click();
      await expect(overlaid(page)).toHaveCount(0);
    });
  }

  for (const width of [390, 320]) {
    test(`are a full-screen sheet with a back control and a tab menu at ${width}px`, async ({
      page,
    }) => {
      await formWithField(page, width, 844);
      const sheet = overlaid(page);
      await expect(sheet).toBeVisible();
      const box = await sheet.boundingBox();
      expect(Math.round(box!.width)).toBe(page.viewportSize()!.width);
      const menu = sheet.getByRole("button", {
        name: "Field settings sections: General",
      });
      await expect(menu).toBeVisible();
      await menu.click();
      await expect(page.getByRole("menuitemradio")).toHaveText(TABS);
      await page.keyboard.press("Escape");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
      await sheet.getByRole("button", { name: "Back to fields" }).click();
      await expect(sheet).toHaveCount(0);
    });
  }
});
