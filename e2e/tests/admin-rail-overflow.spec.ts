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

/** The rail's column, which scrolls as a whole only where even its list's least height does not fit. */
function railColumn(page: Page): Locator {
  return page
    .locator("aside")
    .filter({ has: page.getByTestId("rail-account") });
}

/** Press Tab until `target` has focus, as a keyboard reader reaches it. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let press = 0; press < 80; press += 1) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the element");
}

/**
 * Whether `target`'s focus ring, reaching `ring` px beyond its box, lies wholly
 * inside the window and every box that clips it: the rail's column, and for
 * an entry the scrolling list it sits in. A rail entry's ring reaches 4px (its
 * 2px ring outside a 2px offset); the account menu's, 2px.
 */
/** How far a rail entry's focus ring reaches: a 2px ring outside a 2px offset. */
const ENTRY_RING = 4;

/** How far the account menu's focus ring reaches: a 2px ring, no offset. */
const ACCOUNT_RING = 2;

async function ringInside(
  page: Page,
  target: Locator,
  clips: Locator[],
  ring: number
): Promise<boolean> {
  const box = await target.boundingBox();
  const size = page.viewportSize();
  if (box === null || size === null) return false;
  const boxes = [{ x: 0, y: 0, width: size.width, height: size.height }];
  for (const clip of clips) {
    const clipBox = await clip.boundingBox();
    if (clipBox === null) return false;
    boxes.push(clipBox);
  }
  return boxes.every(
    clip =>
      box.x - ring >= clip.x &&
      box.x + box.width + ring <= clip.x + clip.width &&
      box.y - ring >= clip.y &&
      box.y + box.height + ring <= clip.y + clip.height
  );
}

test("keeps two entries in view on a window too short for the whole column, and every item in reach by keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);

  // The list never gives way entirely: at least two entries' height.
  const listHeight = await railList(page).evaluate(list => list.clientHeight);
  expect(listHeight).toBeGreaterThanOrEqual(2 * 44);
  await expect(railList(page).locator("a, button").first()).toBeInViewport({
    ratio: 1,
  });
  // Nothing past the rail's width: no sideways scroll on the column.
  expect(
    await railColumn(page).evaluate(
      column => column.scrollWidth <= column.clientWidth
    )
  ).toBe(true);

  // An entry below the list's fold, reached by Tab, scrolls into view whole.
  const last = lastEntry(page);
  await tabTo(page, last);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(
    await ringInside(page, last, [railColumn(page), railList(page)], ENTRY_RING)
  ).toBe(true);

  // The foot's last item, the account menu, is reached too, the column
  // scrolling to it, its focus ring unclipped.
  const account = railColumn(page).getByRole("button", {
    name: "User profile menu",
  });
  await tabTo(page, account);
  await expect(account).toBeInViewport({ ratio: 1 });
  expect(
    await ringInside(page, account, [railColumn(page)], ACCOUNT_RING)
  ).toBe(true);
});

test("leaves the column unscrolled where the window holds it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);

  // The column fits: only the list scrolls, as before.
  expect(
    await railColumn(page).evaluate(
      column =>
        column.scrollHeight <= column.clientHeight &&
        column.scrollWidth <= column.clientWidth
    )
  ).toBe(true);
  // The list takes the room the window gives it, more than its least height.
  const listHeight = await railList(page).evaluate(list => list.clientHeight);
  expect(listHeight).toBeGreaterThan(7 * 16);
});

test("keeps each entry's whole focus ring in view as the keyboard walks the list on a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);

  // Every entry in turn, as Tab reaches it: the list scrolls each into view,
  // with room for the ring outside its offset, never flush with the edge.
  const entries = railList(page).locator("a, button");
  const count = await entries.count();
  expect(count).toBeGreaterThan(2);
  await tabTo(page, entries.first());
  for (let index = 0; index < count; index += 1) {
    const entry = entries.nth(index);
    await expect(entry).toBeFocused();
    expect(
      await ringInside(
        page,
        entry,
        [railColumn(page), railList(page)],
        ENTRY_RING
      ),
      `entry ${index + 1} of ${count}`
    ).toBe(true);
    await page.keyboard.press("Tab");
  }
});
