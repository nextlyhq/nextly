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

  // Pressed until the list's end, however many entries the site's plugins
  // add: More goes once the end is in view. Each press scrolls by most of what
  // the list shows (three quarters of it), smoothly; the next waits until this
  // one's own destination is reached, kept within the furthest the list can
  // scroll. The bound only stops a list that never ends from running forever.
  for (let press = 0; press < 40 && (await more.isVisible()); press += 1) {
    const destination = await railList(page).evaluate(list =>
      Math.min(
        list.scrollTop + Math.max(list.clientHeight * 0.75, 1),
        list.scrollHeight - list.clientHeight
      )
    );
    await more.click();
    await expect
      .poll(() => railList(page).evaluate(list => list.scrollTop))
      .toBeGreaterThanOrEqual(destination - 1);
  }

  await expect(lastEntry(page)).toBeInViewport({ ratio: 1 });
  await expect(more).toBeHidden();
  await expect(page.locator('[data-rail-fade="top"]')).toBeAttached();
});

test("shows no cue where every entry is in view", async ({ page }) => {
  // A window tall enough for every entry the site's plugins add: the list's
  // overflow at a first height, measured, is added to it.
  const first = { width: 1440, height: 1200 };
  await page.setViewportSize(first);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const overflow = await railList(page).evaluate(
    list => list.scrollHeight - list.clientHeight
  );
  await page.setViewportSize({
    width: first.width,
    height: first.height + Math.max(overflow, 0) + 40,
  });

  await expect(lastEntry(page)).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "More", exact: true })
  ).toHaveCount(0);
  await expect(page.locator("[data-rail-fade]")).toHaveCount(0);
});
