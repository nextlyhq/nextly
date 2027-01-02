/**
 * Every block shows its kind's standard Style groups, and settings that make
 * no sense on it aren't offered up front, while staying reachable:
 *
 * - a Divider has no Text or Background, and its Border no corner radius;
 *   "Find a setting" still finds the radius to add, and once added and set
 *   it stays drawn with its value;
 * - a Spacer has no Text or Background, and its Spacing only a margin;
 * - a Button's Background shows Color and Gradient with "+ Image", which
 *   brings the image's rows in; with an image set they show on their own;
 * - a Section's Background shows the image up front;
 * - the border style menu lists the common styles first, the rest under
 *   "More".
 *
 * Each test makes its own page, named uniquely.
 *
 * @module tests/builder-standard-groups.spec
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { settleTransitions } from "./support/axe-scan.mjs";
import { findSettingField } from "./support/inspector-top";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const DIVIDER = "00000000-0000-4000-8000-00000000e301";
const SPACER = "00000000-0000-4000-8000-00000000e302";
const BUTTON = "00000000-0000-4000-8000-00000000e303";
const SECTION = "00000000-0000-4000-8000-00000000e304";

/** A draft page holding a Divider, a Spacer, a Button and a Section. */
async function createPage(
  request: APIRequestContext,
  buttonStyles?: Record<string, unknown>
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Standard groups ${stamp}`,
      slug: `standard-groups-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          { id: DIVIDER, type: "core/divider", version: 1, props: {} },
          { id: SPACER, type: "core/spacer", version: 1, props: {} },
          {
            id: BUTTON,
            type: "core/button",
            version: 1,
            props: { label: "Go" },
            ...(buttonStyles === undefined
              ? {}
              : { styles: { base: { base: buttonStyles } } }),
          },
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section" },
            styles: { base: { base: { minHeight: "120px" } } },
            slots: { children: [] },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** Open the builder on the page. */
async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/**
 * Select a block through Layers, as an author picks one the canvas makes
 * hard to hit (a one-pixel line), and show its Style tab.
 */
async function selectStyle(page: Page, nodeId: string): Promise<void> {
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  if ((await layers.getAttribute("aria-pressed")) !== "true") {
    await layers.click();
  }
  const tree = page.getByRole("tree", { name: "Layers" });
  await expect(tree).toBeVisible();
  await tree.locator(`[data-nx-layer="${nodeId}"]`).click();
  await expect(page.locator("[data-block-card]")).toBeVisible();
  await page.getByRole("tab", { name: "Style" }).click();
}

/** The open Style tab's panel. */
function stylePanel(page: Page) {
  return page.locator('[role="tabpanel"]:not([hidden])');
}

/** A group's heading in the Style tab, by its name. */
function heading(page: Page, label: string) {
  return stylePanel(page)
    .locator("button[aria-expanded]", { hasText: new RegExp(`^${label}`) })
    .first();
}

/** Open a group of the Style tab and give back its body. */
async function openGroup(page: Page, label: string) {
  const button = heading(page, label);
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) !== "true") {
    await button.click();
  }
  // Found by its heading, read from inside the section.
  return stylePanel(page).locator("[data-section]", {
    has: page.locator("button[aria-expanded]", {
      hasText: new RegExp(`^${label}`),
    }),
  });
}

test.describe("the standard Style groups", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a Divider shows no Text, Background or corner radius, and still reaches it", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectStyle(page, DIVIDER);
    await expect(heading(page, "Border")).toBeVisible();
    await expect(heading(page, "Text")).toHaveCount(0);
    await expect(heading(page, "Background")).toHaveCount(0);
    const border = await openGroup(page, "Border");
    await expect(border.locator('[data-property="border"]')).toBeVisible();
    await expect(border.locator('[data-property="borderRadius"]')).toHaveCount(
      0
    );
    await expect(border.locator('[data-property="outline"]')).toHaveCount(0);

    // Found by "Find a setting", opened from its ⌕, and added from there.
    await (await findSettingField(page)).fill("radius");
    const add = stylePanel(page).getByRole("button", {
      name: /^Add border-radius/,
    });
    await expect(add).toBeVisible();
    await add.click();
    const row = stylePanel(page).locator('[data-css-property="borderRadius"]');
    await expect(row).toBeVisible();
    const value = row.getByRole("textbox").first();
    await value.fill("8");
    await value.press("Enter");
    await expect(value).toHaveValue("8");
  });

  test("a Spacer shows only its margin, and no Text or Background", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectStyle(page, SPACER);
    await expect(heading(page, "Text")).toHaveCount(0);
    await expect(heading(page, "Background")).toHaveCount(0);
    const spacing = await openGroup(page, "Spacing");
    await expect(spacing.locator('[data-property="margin"]')).toBeVisible();
    await expect(spacing.locator('[data-property="padding"]')).toHaveCount(0);
  });

  test('a Button\'s background image waits behind "+ Image"', async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectStyle(page, BUTTON);
    const background = await openGroup(page, "Background");
    await expect(
      background.locator('[data-property="backgroundColor"]')
    ).toBeVisible();
    await expect(
      background.locator('[data-property="backgroundGradient"]')
    ).toBeVisible();
    await expect(
      background.locator('[data-property="background"]')
    ).toHaveCount(0);
    const reveal = background.getByRole("button", { name: "+ Image" });
    // A hit area of at least 24 by 24 pixels.
    const box = await reveal.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
    // Nothing above it moves as it is pressed. Measured within the group:
    // focus moving into the rows that take its place may scroll the panel,
    // which moves the group and everything in it alike.
    const colourInGroup = async () => {
      const row = await background
        .locator('[data-property="backgroundColor"]')
        .boundingBox();
      const group = await background.boundingBox();
      if (row === null || group === null) return null;
      return { ...row, x: row.x - group.x, y: row.y - group.y };
    };
    const above = await colourInGroup();
    await reveal.click();
    const image = background.locator('[data-property="background"]');
    await expect(image).toBeVisible();
    await expect(reveal).toHaveCount(0);
    expect(await colourInGroup()).toEqual(above);
    // Focus is in the rows that took its place.
    expect(
      await image.evaluate(element =>
        element.contains(element.ownerDocument.activeElement)
      )
    ).toBe(true);
    await settleTransitions(page);
    const results = await new AxeBuilder({ page })
      .include('[role="tabpanel"]:not([hidden])')
      .withTags(AA_TAGS)
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test('a Button holding an image shows its rows without "+ Image", after another block', async ({
    page,
  }) => {
    const id = await createPage(page.request, {
      background: { url: "https://example.com/stripes.png" },
    });
    await openBuilder(page, id);
    await selectStyle(page, BUTTON);
    let background = await openGroup(page, "Background");
    await expect(
      background.locator('[data-property="background"]')
    ).toBeVisible();
    await selectStyle(page, SECTION);
    await selectStyle(page, BUTTON);
    background = await openGroup(page, "Background");
    await expect(
      background.locator('[data-property="background"]')
    ).toBeVisible();
    await expect(
      background.getByRole("button", { name: "+ Image" })
    ).toHaveCount(0);
  });

  test("a Section shows its background image up front", async ({ page }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectStyle(page, SECTION);
    const background = await openGroup(page, "Background");
    await expect(
      background.locator('[data-property="background"]')
    ).toBeVisible();
    await expect(
      background.getByRole("button", { name: "+ Image" })
    ).toHaveCount(0);
  });

  test("the border style menu lists the common styles, the rest under More", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectStyle(page, SECTION);
    const border = await openGroup(page, "Border");
    const style = border
      .locator(
        '[data-property="border"] .nx-style-inspector__select [role="combobox"]'
      )
      .first();
    await style.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox.getByRole("option")).toHaveText([
      "Solid",
      "Dashed",
      "Dotted",
      "Double",
      "None",
      "Groove",
      "Ridge",
      "Inset",
      "Outset",
      "Hidden",
    ]);
    await expect(
      listbox.getByRole("group", { name: "More" }).getByRole("option")
    ).toHaveText(["Groove", "Ridge", "Inset", "Outset", "Hidden"]);
    // Escape gives focus back to the menu's button.
    await page.keyboard.press("Escape");
    await expect(style).toBeFocused();
  });
});
