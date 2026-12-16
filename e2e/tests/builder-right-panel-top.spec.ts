/**
 * The right panel's compact top, in the real editor.
 *
 * - With a Section selected, at the panel's default 320px, the top reads in
 *   order: "Page settings | Block", the block's one line (its name, ⓘ, ⌕ and
 *   ⋯), the tabs, then on Style the editing bar and the "Applied style" row;
 *   the first Style group starts no lower than 240px from the panel's top,
 *   and is open.
 * - Scrolled to the end of a long Style tab, the block's line, the tabs and
 *   the editing bar stay in view, the bar under the tabs rather than over
 *   them.
 *
 * Safe to write against: the suite owns its database, and the homepage is
 * emptied after each test.
 *
 * @module builder-right-panel-top.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  clearSelection,
  clickBlock,
  emptyHomepage,
  openEditorWith,
  selection,
} from "./canvas/editor-driver";
import { appliedStyleRow, openPanelMenu } from "./support/inspector-top";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage] });

const SECTION_ID = "panel-top-section";

/** A Section holding a heading. */
const SECTION = {
  id: SECTION_ID,
  type: "core/section",
  version: 1,
  props: { as: "section", contained: true },
  slots: {
    children: [
      {
        id: `${SECTION_ID}-heading`,
        type: "core/heading",
        version: 1,
        props: { text: "A section", level: "h2" },
      },
    ],
  },
};

/** The most the first Style group may sit below the panel's top. */
const FIRST_GROUP_MAX = 240;

const rightPanel = (page: Page) =>
  page.getByRole("complementary", { name: "Right panel" });
const inspector = (page: Page) => page.getByTestId("inspector");

/** A box that must be drawn. */
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not drawn");
  return box;
}

/**
 * The right panel at `width`, dragged by its divider as an author drags it,
 * and the width it reached.
 */
async function setPanelWidth(page: Page, width: number): Promise<number> {
  const handle = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  const now = async () => Math.round((await boxOf(rightPanel(page))).width);
  for (let attempt = 0; attempt < 3 && (await now()) !== width; attempt++) {
    const grip = await boxOf(handle);
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + ((await now()) - width), y, { steps: 6 });
    await page.mouse.up();
  }
  return now();
}

/** Select the Section and open its Style tab at the panel's default width. */
async function sectionStyle(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(page, [SECTION], SECTION_ID);
  await clearSelection(page);
  await clickBlock(page, SECTION_ID);
  await expect.poll(() => selection(page)).toEqual([SECTION_ID]);
  await inspector(page)
    .getByRole("tab", { name: "Style", exact: true })
    .click();
  const width = await setPanelWidth(page, 320);
  expect(Math.abs(width - 320), `reached ${width}px`).toBeLessThanOrEqual(2);
}

test.describe("the right panel's top", () => {
  test.describe.configure({ timeout: 180_000 });

  test.afterEach(async ({ page }) => {
    await emptyHomepage(page);
  });

  test("reads choice, block, tabs, bar, applied style, and the first group opens within 240px", async ({
    page,
  }) => {
    await sectionStyle(page);
    const panel = rightPanel(page);
    const parts = [
      panel.getByRole("group", { name: "Panel shows" }),
      inspector(page).getByRole("button", { name: "Find a setting" }),
      inspector(page).getByRole("tablist"),
      inspector(page).getByRole("region", { name: "What you're editing" }),
      appliedStyleRow(page),
      inspector(page).locator("[role=tabpanel] [data-section]").first(),
    ];
    const tops: number[] = [];
    for (const part of parts) {
      await expect(part).toBeVisible();
      tops.push((await boxOf(part)).y);
    }
    // Each part below the one before it.
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
    // The block's line is one line: ⓘ, ⌕ and ⋯ beside its name.
    const name = inspector(page).locator(".nx-block-card__title");
    for (const tool of [
      inspector(page).getByRole("button", { name: "About this block" }),
      inspector(page).getByRole("button", { name: "Find a setting" }),
      inspector(page).getByRole("button", { name: /^Actions for / }),
    ]) {
      const box = await boxOf(tool);
      const title = await boxOf(name);
      expect(
        Math.abs(box.y + box.height / 2 - (title.y + title.height / 2))
      ).toBeLessThanOrEqual(4);
    }
    await expect(appliedStyleRow(page)).toHaveText(/^Applied style\s*Plain/);
    // The first Style group, counted from the panel's own top, which holds
    // the Page settings | Block choice.
    const first = parts[parts.length - 1] as Locator;
    const offset = (await boxOf(first)).y - (await boxOf(panel)).y;
    expect(offset, `the first group at ${offset}px`).toBeLessThanOrEqual(
      FIRST_GROUP_MAX
    );
    await expect(first).toHaveAttribute("data-state", "open");
  });

  test("keeps the block's line, the tabs and the editing bar in view as Style scrolls", async ({
    page,
  }) => {
    await sectionStyle(page);
    await openPanelMenu(page);
    await page.getByRole("menuitem", { name: "Expand all" }).click();
    const head = inspector(page).locator("[data-inspector-head]");
    const bar = inspector(page).getByRole("region", {
      name: "What you're editing",
    });
    // The panel's own scroll, scrolled to its end.
    const scrolled = await head.evaluate(element => {
      let node = element.parentElement;
      while (node !== null) {
        const overflow = getComputedStyle(node).overflowY;
        if (
          /(auto|scroll)/.test(overflow) &&
          node.scrollHeight > node.clientHeight
        ) {
          node.scrollTop = node.scrollHeight;
          return node.scrollTop;
        }
        node = node.parentElement;
      }
      return 0;
    });
    expect(scrolled, "the panel scrolled").toBeGreaterThan(200);
    const panel = await boxOf(rightPanel(page));
    const headBox = await boxOf(head);
    const barBox = await boxOf(bar);
    // Both in the panel's view, the bar under the head and not under it.
    expect(headBox.y).toBeGreaterThanOrEqual(panel.y - 1);
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(
      panel.y + panel.height
    );
    expect(barBox.y).toBeGreaterThanOrEqual(headBox.y + headBox.height - 1);
    await expect(
      head.getByRole("tab", { name: "Style", exact: true })
    ).toBeInViewport();
  });
});
