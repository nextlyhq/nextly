/**
 * Keys typed in the editor go where focus is, in the real editor.
 *
 * - The panel letters (A, L, P) switch the left panel from the canvas, and
 *   never from a blank spot of the Style tab, a menu or a dialog.
 * - Ctrl/Cmd+A selects every block from the canvas, and nothing more from
 *   the right panel.
 * - Space on a focused style tile changes the style and says so with an
 *   Undo, which puts the old style back; Backspace there deletes nothing.
 * - Typing straight after a triple-click on a Link field puts every letter
 *   in its search, and the left panel stays as it was.
 *
 * Safe to write against: the suite owns its database, and the homepage is
 * emptied after each test.
 *
 * @module builder-keys-follow-focus.spec
 */
import { expect, type Page } from "@playwright/test";

import {
  block,
  clearSelection,
  clickBlock,
  emptyHomepage,
  openEditorWith,
  selection,
  structure,
} from "./canvas/editor-driver";
import { appliedStyleRow, blockStyleTiles } from "./support/inspector-top";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage] });

const FIRST = "keys-first";
const SECOND = "keys-second";
const BUTTON = "keys-button";

/** A Section holding a heading. */
function section(id: string, words: string) {
  return {
    id,
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true },
    slots: {
      children: [
        {
          id: `${id}-heading`,
          type: "core/heading",
          version: 1,
          props: { text: words, level: "h2" },
        },
      ],
    },
  };
}

const BUTTON_NODE = {
  id: BUTTON,
  type: "core/button",
  version: 1,
  props: { label: "Get a quote" },
};

const inspector = (page: Page) => page.getByTestId("inspector");
const rail = (page: Page) =>
  page.getByRole("navigation", { name: "Editor panels" });
const railItem = (page: Page, name: string) =>
  rail(page).getByRole("button", { name, exact: true });

/** Which left panel is open, by its rail item, or none. */
async function openPanel(page: Page): Promise<string | null> {
  for (const name of ["Add", "Layers", "Pages", "Components", "Design"]) {
    const item = railItem(page, name);
    if ((await item.count()) === 0) continue;
    if ((await item.getAttribute("aria-pressed")) === "true") return name;
  }
  return null;
}

/** Open one left panel from its rail item, unless it is already open. */
async function showPanel(page: Page, name: string): Promise<void> {
  const item = railItem(page, name);
  if ((await item.getAttribute("aria-pressed")) !== "true") await item.click();
  await expect(item).toHaveAttribute("aria-pressed", "true");
}

/** Select a block and open the Style tab, with its "Applied style" row. */
async function styleTabOf(page: Page, id: string): Promise<void> {
  await clearSelection(page);
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
  await inspector(page)
    .getByRole("tab", { name: "Style", exact: true })
    .click();
  await expect(appliedStyleRow(page)).toBeVisible();
}

/**
 * Ctrl/Cmd+A as the editor reads it: the editor takes Cmd for its shortcuts
 * on a platform that reports itself as Apple's, and Ctrl elsewhere, and the
 * test browser may report a platform other than the machine it runs on.
 */
async function selectAllKeys(page: Page): Promise<string> {
  const apple = await page.evaluate(() => {
    const nav = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    return /mac|iphone|ipad|ipod/i.test(
      nav.userAgentData?.platform ?? navigator.platform ?? ""
    );
  });
  return apple ? "Meta+a" : "Control+a";
}

/** Click a blank spot of the right panel, below what it holds. */
async function clickBlankOfPanel(page: Page): Promise<void> {
  const panel = page.getByRole("complementary", { name: "Right panel" });
  const box = await panel.boundingBox();
  if (box === null) throw new Error("[e2e] the right panel has no box");
  await page.mouse.click(box.x + box.width - 6, box.y + box.height - 6);
  // Focus is on the panel, not on nothing: a key is the panel's.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement?.closest('[aria-label="Right panel"]') !== null
      )
    )
    .toBe(true);
}

test.describe("keys follow focus", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  test.afterEach(async ({ page }) => {
    await emptyHomepage(page);
  });

  test("the panel letters switch from the canvas, never from the Style tab, a menu or a dialog", async ({
    page,
  }) => {
    await openEditorWith(page, [section(FIRST, "First")], FIRST);
    await showPanel(page, "Design");
    await styleTabOf(page, FIRST);

    await clickBlankOfPanel(page);
    for (const key of ["l", "p", "a"]) await page.keyboard.press(key);
    expect(await openPanel(page)).toBe("Design");

    // A menu: the block's own, opened on the canvas.
    await (await block(page, FIRST)).click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("l");
    expect(await openPanel(page)).toBe("Design");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    // A dialog: Help. The rail is hidden from the accessibility tree while
    // the dialog is open, so the panel is read once it has closed.
    await railItem(page, "Help").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("p");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await openPanel(page)).toBe("Design");

    // The canvas: the same key switches the panel.
    await clickBlock(page, FIRST);
    await page.keyboard.press("l");
    await expect(railItem(page, "Layers")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  test("Ctrl/Cmd+A selects every block from the canvas, and nothing more from the right panel", async ({
    page,
  }) => {
    await openEditorWith(
      page,
      [section(FIRST, "First"), section(SECOND, "Second")],
      FIRST
    );
    await styleTabOf(page, FIRST);
    const selectAll = await selectAllKeys(page);
    await clickBlankOfPanel(page);
    await page.keyboard.press(selectAll);
    expect(await selection(page)).toEqual([FIRST]);

    await clickBlock(page, FIRST);
    await page.keyboard.press(selectAll);
    await expect
      .poll(async () => [...(await selection(page))].sort())
      .toEqual([FIRST, SECOND].sort());
  });

  test("Space on a focused style tile says so, Undo puts the old style back, and Backspace deletes nothing", async ({
    page,
  }) => {
    await openEditorWith(page, [section(FIRST, "First")], FIRST);
    await styleTabOf(page, FIRST);
    // The tiles, in the cards the row's "Change" opens, opened again where
    // a click elsewhere closed them.
    const tile = async (name: RegExp) =>
      (await blockStyleTiles(page)).getByRole("radio", { name });

    const hero = await tile(/Hero/);
    await hero.focus();
    await page.keyboard.press("Space");
    // The keyboard steps with the cards still open.
    await expect(hero).toHaveAttribute("aria-checked", "true");
    const notice = page.locator(".nx-notices__item");
    await expect(notice).toContainText("Style changed to Hero");

    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(appliedStyleRow(page)).toContainText("Plain");
    await expect(await tile(/Plain/)).toHaveAttribute("aria-checked", "true");
    await expect(notice).toHaveCount(0);

    // A click on a tile is meant, and says nothing: it closes the cards,
    // and the row names the choice.
    await (await tile(/Hero/)).click();
    await expect(appliedStyleRow(page)).toContainText("Hero");
    await expect(notice).toHaveCount(0);

    await (await tile(/Hero/)).focus();
    await page.keyboard.press("Backspace");
    expect(await structure(page)).toContain(FIRST);
  });

  test("typing straight after a triple-click on Link puts every letter in its search", async ({
    page,
  }) => {
    await openEditorWith(page, [BUTTON_NODE], BUTTON);
    await showPanel(page, "Add");
    await clearSelection(page);
    await clickBlock(page, BUTTON);
    await expect.poll(() => selection(page)).toEqual([BUTTON]);
    const link = inspector(page).getByRole("button", { name: /^Link:/ });

    // No pause between the click and the typing.
    await link.click({ clickCount: 3 });
    await page.keyboard.type("/pal");

    await expect(
      page.getByRole("combobox", { name: /^Search pages/ })
    ).toHaveValue("/pal");
    expect(await openPanel(page)).toBe("Add");
    await expect(page.locator(".nx-insert-panel__search input")).toHaveValue(
      ""
    );
  });
});
