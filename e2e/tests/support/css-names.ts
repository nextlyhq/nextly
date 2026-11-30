/**
 * The builder's "Show CSS names" preference, set as an author sets it: from
 * the block panel's ⋯ menu, which shows once a block is selected. While it is
 * off, the Design editors fold their "Code name" line away, so a spec that
 * reads a code name turns it on first.
 *
 * The preference is the signed-in author's and outlives the test, so a spec
 * that turns it on turns it off again before it ends.
 */
import { expect, type Page } from "@playwright/test";

import { clearSelection, clickBlock, selection } from "../canvas/editor-driver";

/**
 * Turns "Show CSS names" on or off, selecting the block `blockId` to reach
 * the menu and leaving nothing selected afterwards.
 */
export async function setCssNamesShown(
  page: Page,
  blockId: string,
  shown: boolean
): Promise<void> {
  await clickBlock(page, blockId);
  await expect.poll(() => selection(page)).toEqual([blockId]);
  await page
    .getByTestId("inspector")
    .getByRole("button", { name: "Panel options" })
    .click();
  const item = page.getByRole("menuitemcheckbox", { name: "Show CSS names" });
  if ((await item.getAttribute("aria-checked")) === String(shown)) {
    await page.keyboard.press("Escape");
  } else {
    await item.click();
  }
  await expect(item).toHaveCount(0);
  await clearSelection(page);
}
