/**
 * A closed menu that shows what its choice writes: a Section's HTML tag, which
 * reads "Section — a themed part of the page" and `<section>`.
 *
 * The tag is the short, exact part and always shows whole, inside the field.
 * The words show beside it, cut with an ellipsis, where there is room for
 * some of them; where there is not, at the panel's narrowest, they are
 * dropped rather than cut to a couple of letters ("Se…"), and the tag shows
 * alone. Either way the field's text keeps both, for a screen reader.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { openPanelSection } from "./support/builder-chrome";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SECTION = "00000000-0000-4000-8000-00000000d301";

/** Opens the builder on a new draft page holding one Section, selected. */
async function openSection(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Option value fit ${stamp}`,
      slug: `option-value-fit-${stamp}`,
      status: "draft",
      // Without the site's header and footer, whose regions on the canvas
      // would take the click meant for the Section.
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section" },
            styles: { base: { base: { minHeight: "200px" } } },
            slots: { children: [] },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  await gotoAdmin(page, `/collections/pages/${item.id}/builder?field=content`);
  const block = canvasBlock(page, SECTION).first();
  await expect(block).toBeVisible({ timeout: 60_000 });
  await block.click({ position: { x: 6, y: 6 } });
  const inspector = page.getByRole("complementary", { name: "Right panel" });
  await expect(inspector.locator("[data-block-card]")).toContainText("Section");
  await inspector.getByRole("tab", { name: "Advanced", exact: true }).click();
  // The HTML section starts folded, since it is not the Advanced tab's first.
  await openPanelSection(page, "Advanced", "HTML");
  return inspector;
}

/**
 * Moves the divider by its arrow keys until the panel stops changing: to its
 * narrowest (`ArrowRight`) or its widest (`ArrowLeft`). Answers the width.
 */
async function panelTo(
  page: Page,
  inspector: Locator,
  key: "ArrowRight" | "ArrowLeft"
): Promise<number> {
  const handle = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  const now = async () =>
    Math.round((await inspector.boundingBox())?.width ?? 0);
  for (let press = 0; press < 80; press++) {
    const before = await now();
    await handle.press(key);
    if ((await now()) === before) break;
  }
  return now();
}

/** Where the closed field's words and tag are drawn, against its line. */
async function layoutOf(field: Locator) {
  return field.evaluate(element => {
    const value = element.querySelector('[data-slot="select-value"]');
    const row = value?.querySelector(":scope > .nx-inspector__option");
    const words = row?.querySelector(".nx-inspector__option-words");
    const tag = row?.querySelector(".nx-inspector__option-value");
    if (!value || !row || !words || !tag) return null;
    const line = row.getBoundingClientRect();
    const field = value.getBoundingClientRect();
    const wordsBox = words.getBoundingClientRect();
    const tagBox = tag.getBoundingClientRect();
    return {
      text: element.textContent,
      // The tag inside the field and not cut.
      tagInside:
        tagBox.left >= field.left - 0.5 && tagBox.right <= field.right + 0.5,
      tagWhole: tag.scrollWidth <= tag.clientWidth,
      tagOnLine: Math.abs(tagBox.top - line.top) < 1,
      // The words on the line drawn, or wrapped below it, where it hides them.
      wordsOnLine: Math.abs(wordsBox.top - line.top) < 1,
      wordsBelowLine: wordsBox.top >= line.bottom - 0.5,
      wordsWidth: wordsBox.width,
      // The words' box ends inside the field, cut there if they are long.
      wordsInside: wordsBox.right <= field.right + 0.5,
    };
  });
}

test.describe("a closed menu's chosen option beside what it writes", () => {
  test.describe.configure({ timeout: 180_000 });

  test("shows the tag whole, alone at the panel's narrowest and after the words where there is room", async ({
    page,
  }) => {
    const inspector = await openSection(page);
    const field = inspector.getByRole("combobox", { name: "HTML tag" });
    await field.scrollIntoViewIfNeeded();
    await expect(field).toBeVisible();

    const narrowest = await panelTo(page, inspector, "ArrowRight");
    expect(narrowest).toBeLessThanOrEqual(320);
    await expect
      .poll(async () => (await layoutOf(field))?.wordsBelowLine, {
        message: `the words dropped at ${narrowest}px`,
      })
      .toBe(true);
    const narrow = await layoutOf(field);
    expect(narrow, `at ${narrowest}px`).toMatchObject({
      tagInside: true,
      tagWhole: true,
      tagOnLine: true,
      wordsOnLine: false,
    });
    // Dropped from sight, not from the field's text.
    expect(narrow?.text).toContain("Section — a themed part of the page");
    expect(narrow?.text).toContain("<section>");

    const widest = await panelTo(page, inspector, "ArrowLeft");
    await expect
      .poll(async () => (await layoutOf(field))?.wordsOnLine, {
        message: `the words shown at ${widest}px`,
      })
      .toBe(true);
    const wide = await layoutOf(field);
    expect(wide, `at ${widest}px`).toMatchObject({
      tagInside: true,
      tagWhole: true,
      tagOnLine: true,
      wordsInside: true,
    });
    // More than a couple of letters: at least the 6em the words are given.
    expect(wide?.wordsWidth ?? 0).toBeGreaterThan(60);
  });
});
