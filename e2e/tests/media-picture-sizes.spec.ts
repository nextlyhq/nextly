/**
 * Which file each of Media's pictures loads, in a real browser, at pixel
 * density 1 and 2.
 *
 * A grid tile draws the admin's 320 px thumbnail and a list row the 96 px
 * one, at every screen density: no `srcset` asks a sharper screen for the
 * 480 px thumbnail or the original. A unit test reads the `src` it is given;
 * this reads `currentSrc`, the file the browser actually chose and loaded,
 * and the picture's own size once it arrived.
 *
 * @module tests/media-picture-sizes.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { dropFiles, pngBuffer } from "./support/media-files";
import { test } from "./support/test";

/** A name no other run or test shares. */
const unique = (stem: string) =>
  `${stem}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** Upload one 640 by 400 picture from the Media page, and close the tray. */
async function uploadPicture(page: Page, name: string): Promise<void> {
  await dropFiles(page, [
    { name, buffer: pngBuffer(90, 0, { width: 640, height: 400 }) },
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: /uploaded/ })
  ).toContainText("1 uploaded", { timeout: 30_000 });
  await page.getByRole("button", { name: "Close uploads" }).click();
}

/** The file the browser loaded for `picture`, once it has arrived. */
async function loadedFile(
  picture: Locator
): Promise<{ file: string; width: number }> {
  await expect
    .poll(() => picture.evaluate(image => (image as HTMLImageElement).complete))
    .toBe(true);
  return picture.evaluate(image => {
    const loaded = image as HTMLImageElement;
    return { file: loaded.currentSrc, width: loaded.naturalWidth };
  });
}

/**
 * The stored name an admin thumbnail of `file` takes: `thumb_320_<stem>.webp`,
 * after the unique prefix local storage gives it (`<uuid>-thumb_320_…`). The
 * 480 px thumbnail is `thumb_<stem>…` and the original `<stem>…`, so neither
 * matches.
 */
const thumbnailOf = (box: 96 | 320, stem: string) =>
  new RegExp(`[/-]thumb_${box}_${stem}[^/]*\\.webp$`);

for (const density of [1, 2] as const) {
  test.describe(`at pixel density ${density}`, () => {
    test.use({ deviceScaleFactor: density });

    test("a grid tile loads the 320 px thumbnail and a list row the 96 px one", async ({
      page,
    }) => {
      const stem = unique(`density-${density}`);
      const name = `${stem}.png`;
      await gotoAdmin(page, "/media", "light");
      await uploadPicture(page, name);

      // A fresh page, in the grid. The view follows the person on the server,
      // and another test of the same person may have left it on the list, so
      // the grid is chosen here rather than assumed.
      await page.reload();
      await page
        .getByRole("button", { name: "Grid view", exact: true })
        .click();
      const tile = page.locator(
        `div[role="button"][data-row-id] img[alt="${name}"]`
      );
      await expect(tile).toBeVisible({ timeout: 30_000 });
      const inGrid = await loadedFile(tile);
      expect(inGrid.file).toMatch(thumbnailOf(320, stem));
      // The whole 640 by 400 picture fitted inside 320 by 320.
      expect(inGrid.width).toBe(320);

      await page
        .getByRole("button", { name: "List view", exact: true })
        .click();
      const row = page
        .getByRole("table")
        .locator(`tr[data-row-id] img[alt="${name}"]`);
      await expect(row).toBeVisible();
      const inList = await loadedFile(row);
      expect(inList.file).toMatch(thumbnailOf(96, stem));
      expect(inList.width).toBe(96);
    });
  });
}
