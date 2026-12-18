/**
 * The rail never hides an entry without a cue.
 *
 * On a window too short for every rail entry, the rail shows that more lie
 * below: a fade at the list's bottom edge and a "More" button, which scrolls
 * the hidden entries into view. Scrolled to the end, the button goes and a
 * fade at the top says entries lie above. On a tall window neither shows.
 *
 * @module tests/admin-rail-overflow.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** The rail's scrolling list of entries. */
function railList(page: Page): Locator {
  return page
    .locator("aside")
    .filter({ has: page.getByTestId("rail-account") })
    .getByRole("navigation");
}

/** The last entry in the rail's list. */
function lastEntry(page: Page): Locator {
  return railList(page).locator("a, button").last();
}

test("shows More and a fade on a short window, and More brings the rest into view", async ({
  page,
}) => {
  // Shorter than the rail's logo, Search, its entries and its foot together.
  await page.setViewportSize({ width: 1440, height: 480 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);

  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toBeVisible();
  await expect(page.locator('[data-rail-fade="bottom"]')).toBeAttached();
  await expect(lastEntry(page)).not.toBeInViewport({ ratio: 1 });

  // Pressed until the list's end: each press scrolls most of a list's height.
  for (let press = 0; press < 5 && (await more.isVisible()); press += 1) {
    await more.click();
    // The scroll is smooth; its end is what the next check reads.
    await expect
      .poll(() => railList(page).evaluate(list => list.scrollTop > 0))
      .toBe(true);
  }

  await expect(lastEntry(page)).toBeInViewport({ ratio: 1 });
  await expect(more).toBeHidden();
  await expect(page.locator('[data-rail-fade="top"]')).toBeAttached();
});

test("shows no cue where every entry is in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);

  await expect(lastEntry(page)).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "More", exact: true })
  ).toHaveCount(0);
  await expect(page.locator("[data-rail-fade]")).toHaveCount(0);
});
