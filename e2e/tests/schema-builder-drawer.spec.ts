/**
 * The Schema Builder's field drawer at every window width: its five tabs all
 * in sight with nothing scrolling sideways wherever it is docked or opened
 * over the list; docked at the window's right edge, 480px wide and full
 * height from 1280px while the list keeps 480px beside it; over the list,
 * which keeps its full width, below that; and a full-screen sheet with a back
 * control and a one-button tab menu on a phone.
 *
 * The collection is made at runtime, since the playground's own collections
 * are code-first and open read-only.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

// Creating a collection changes the schema and the dashboard's cards, as for
// the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const TABS = ["General", "Validation", "Display", "Conditions", "Advanced"];

const slug = `drawer_${Date.now()}`;

test.beforeAll(async ({ request }) => {
  await createRuntimeCollection(request, slug, [
    {
      name: "headline",
      type: "text",
      label: "Headline",
      required: false,
      unique: false,
      index: false,
    },
    {
      // A long label, so the condition picker has to cut it to fit its card.
      name: "first_draft_author",
      type: "text",
      label:
        "The name of the person who wrote the very first draft of this article",
      required: false,
      unique: false,
      index: false,
    },
  ]);
});

test.afterAll(async ({ request }) => {
  await removeRuntimeCollection(request, slug);
  // The migrations its apply wrote go when the run ends.
  await removeMigrationsOf(slug);
});

/** The docked drawer, and the drawer drawn over the list or as a sheet. */
const docked = (page: Page) =>
  page.getByRole("complementary", { name: "Field settings" });
const overlaid = (page: Page) =>
  page.getByRole("dialog", { name: "Field settings" });

/**
 * The outline the drawer sits beside or over. By the element, not its role:
 * opened over the list, the drawer is a modal dialog, which takes the page
 * behind it out of the accessibility tree while it is open, though the list
 * is still drawn there and keeps its width.
 */
const outline = (page: Page) => page.locator('[role="tree"]').first();

async function openBuilder(page: Page, width: number, height = 900) {
  await page.setViewportSize({ width, height });
  await gotoAdmin(page, `/builder/collections/${slug}`);
  await expect(outline(page)).toBeVisible();
}

async function openHeadline(page: Page) {
  await page.locator('[role="treeitem"][data-path="headline"]').first().click();
}

/**
 * Every tab's box inside the tab row, the row scrolling nothing sideways, and
 * the tabs in the board's order.
 */
async function expectTabsFit(drawer: Locator) {
  const row = drawer.getByRole("tablist");
  await expect(row).toBeVisible();
  await expect(drawer.getByRole("tab")).toHaveText(TABS);
  const measured = await row.evaluate(list => {
    const fit = list.parentElement as HTMLElement;
    const box = fit.getBoundingClientRect();
    const tabs = [...list.querySelectorAll('[role="tab"]')].map(tab =>
      tab.getBoundingClientRect()
    );
    return {
      inside: tabs.every(
        tab => tab.left >= box.left - 0.5 && tab.right <= box.right + 0.5
      ),
      rowScroll: [fit.scrollWidth, fit.clientWidth],
      listScroll: [list.scrollWidth, list.clientWidth],
    };
  });
  expect(measured.inside).toBe(true);
  expect(measured.rowScroll[0]).toBe(measured.rowScroll[1]);
  expect(measured.listScroll[0]).toBe(measured.listScroll[1]);
}

/** The drawer's box, and the window's. */
async function boxes(page: Page, drawer: Locator) {
  const box = await drawer.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error("the drawer or window has no box");
  return { box, viewport };
}

test.describe("the field drawer", () => {
  for (const width of [1440, 1920]) {
    test(`docks at the right edge, 480px wide, with every tab in sight at ${width}px`, async ({
      page,
    }) => {
      await openBuilder(page, width);
      await openHeadline(page);
      const drawer = docked(page);
      await expect(drawer).toBeVisible();
      await expect(overlaid(page)).toHaveCount(0);
      const { box, viewport } = await boxes(page, drawer);
      expect(Math.round(box.width)).toBe(480);
      expect(Math.round(box.x + box.width)).toBe(viewport.width);
      await expectTabsFit(drawer);
    });
  }

  test("runs the full height of the window on a short tab", async ({
    page,
  }) => {
    await openBuilder(page, 1440, 900);
    await openHeadline(page);
    const drawer = docked(page);
    await drawer.getByRole("tab", { name: "Display" }).click();
    const { box, viewport } = await boxes(page, drawer);
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
  });

  for (const width of [1024, 768]) {
    test(`opens over the list at ${width}px, the list keeping its width, closed by ✕ and by Escape`, async ({
      page,
    }) => {
      await openBuilder(page, width);
      const listWidth = (await outline(page).boundingBox())?.width;

      await openHeadline(page);
      const drawer = overlaid(page);
      await expect(drawer).toBeVisible();
      await expect(docked(page)).toHaveCount(0);
      expect((await outline(page).boundingBox())?.width).toBe(listWidth);
      const { box, viewport } = await boxes(page, drawer);
      expect(Math.round(box.width)).toBe(Math.min(480, viewport.width - 48));
      await expectTabsFit(drawer);

      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);

      await openHeadline(page);
      await overlaid(page)
        .getByRole("button", { name: "Close field settings" })
        .click();
      await expect(overlaid(page)).toHaveCount(0);
      expect((await outline(page).boundingBox())?.width).toBe(listWidth);
    });
  }

  for (const width of [390, 320]) {
    test(`is a full-screen sheet with a back control and a tab menu at ${width}px`, async ({
      page,
    }) => {
      await openBuilder(page, width, 844);
      await openHeadline(page);
      const sheet = overlaid(page);
      await expect(sheet).toBeVisible();
      const { box, viewport } = await boxes(page, sheet);
      expect(Math.round(box.width)).toBe(viewport.width);

      // One button names the open tab and lists every tab; nothing scrolls.
      const menu = sheet.getByRole("button", {
        name: "Field settings sections: General",
      });
      await expect(menu).toBeVisible();
      await expect(sheet.getByRole("tablist")).toHaveCount(0);
      await menu.click();
      await expect(page.getByRole("menuitemradio")).toHaveText(TABS);
      await page.getByRole("menuitemradio", { name: "Display" }).click();
      await expect(
        sheet.getByRole("button", { name: "Field settings sections: Display" })
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);

      await sheet.getByRole("button", { name: "Back to fields" }).click();
      await expect(sheet).toHaveCount(0);
    });
  }

  test("offers the six widths on one line at the docked width", async ({
    page,
  }) => {
    await openBuilder(page, 1440);
    await openHeadline(page);
    const drawer = docked(page);
    const widths = drawer
      .getByRole("radiogroup", { name: "Width in the form" })
      .getByRole("radio");
    await expect(widths).toHaveText([
      "25%",
      "33%",
      "50%",
      "66%",
      "75%",
      "100%",
    ]);
    const tops = await widths.evaluateAll(each =>
      each.map(radio => Math.round(radio.getBoundingClientRect().top))
    );
    expect(new Set(tops).size).toBe(1);
  });

  test("keeps a chosen condition source inside its card", async ({ page }) => {
    await openBuilder(page, 1440);
    await openHeadline(page);
    const drawer = docked(page);
    await drawer.getByRole("tab", { name: "Conditions" }).click();
    await drawer.getByRole("button", { name: "Add condition" }).click();
    // Add condition starts on the first field beside this one (the built-in
    // Title); choose the long-label one, which is the case under test.
    await drawer.getByRole("combobox", { name: /^Condition field/ }).click();
    await page
      .getByRole("option", { name: /very first draft of this article/ })
      .click();
    const card = drawer
      .getByText("Show this field when:")
      .locator("xpath=ancestor::div[contains(@class,'rounded-md')][1]");
    const picker = drawer.getByRole("combobox", { name: /^Condition field: / });
    await expect(picker).toBeVisible();
    const [cardBox, pickerBox] = await Promise.all([
      card.boundingBox(),
      picker.boundingBox(),
    ]);
    if (!cardBox || !pickerBox)
      throw new Error("the card or picker has no box");
    expect(pickerBox.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(
      cardBox.x + cardBox.width + 0.5
    );
    // One line: no taller than the picker is drawn for a short label.
    expect(pickerBox.height).toBeLessThanOrEqual(40);
    await expect(picker).toHaveAttribute("title", /very first draft/);
  });
});

// The same drawer on the user fields page: the tabs a user field has, docked
// beside the list from 1280px, over it below that, and a sheet on a phone.
test.describe("the user fields page's field drawer", () => {
  test.describe.configure({ lock: [LOCK.usersRoles] });

  const USER_TABS = ["General", "Validation", "Display"];
  const userField = `drawer_${Date.now()}`;
  let userFieldId = "";

  test.beforeAll(async ({ request }) => {
    const created = await request.post("/admin/api/user-fields", {
      data: {
        name: userField,
        label: "Drawer probe",
        type: "text",
        required: false,
        isActive: true,
      },
    });
    expect(created.status()).toBe(201);
    const body = (await created.json()) as { item?: { id: string } };
    userFieldId = body.item?.id ?? "";
  });

  test.afterAll(async ({ request }) => {
    if (userFieldId)
      await request.delete(`/admin/api/user-fields/${userFieldId}`);
  });

  const list = (page: Page) => page.getByRole("list", { name: "User fields" });

  async function openUserFields(page: Page, width: number, height = 900) {
    await page.setViewportSize({ width, height });
    await gotoAdmin(page, "/builder/user-fields");
    await expect(list(page)).toBeVisible();
  }

  async function openProbe(page: Page) {
    await page
      .getByTestId(`user-field-row-${userField}`)
      .getByRole("button", { name: /Drawer probe/ })
      .first()
      .click();
  }

  for (const width of [1440, 1920]) {
    test(`docks at the right edge, 480px wide, with its tabs in sight at ${width}px`, async ({
      page,
    }) => {
      await openUserFields(page, width);
      await openProbe(page);
      const drawer = docked(page);
      await expect(drawer).toBeVisible();
      const { box, viewport } = await boxes(page, drawer);
      expect(Math.round(box.width)).toBe(480);
      expect(Math.round(box.x + box.width)).toBe(viewport.width);
      // No Conditions or Advanced tab: a user field has neither.
      await expect(drawer.getByRole("tab")).toHaveText(USER_TABS);
    });
  }

  test("runs the full height of the window", async ({ page }) => {
    await openUserFields(page, 1440, 900);
    await openProbe(page);
    const { box, viewport } = await boxes(page, docked(page));
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
  });

  for (const width of [1024, 768]) {
    test(`opens over the list at ${width}px, closed by ✕ and by Escape`, async ({
      page,
    }) => {
      await openUserFields(page, width);
      await openProbe(page);
      await expect(overlaid(page)).toBeVisible();
      await expect(docked(page)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(overlaid(page)).toHaveCount(0);

      await openProbe(page);
      await overlaid(page)
        .getByRole("button", { name: "Close field settings" })
        .click();
      await expect(overlaid(page)).toHaveCount(0);
    });
  }

  for (const width of [390, 320]) {
    test(`is a full-screen sheet with a back control at ${width}px`, async ({
      page,
    }) => {
      await openUserFields(page, width, 844);
      await openProbe(page);
      const sheet = overlaid(page);
      await expect(sheet).toBeVisible();
      const { box, viewport } = await boxes(page, sheet);
      expect(Math.round(box.width)).toBe(viewport.width);
      await sheet.getByRole("button", { name: "Back to fields" }).click();
      await expect(sheet).toHaveCount(0);
    });
  }
});
