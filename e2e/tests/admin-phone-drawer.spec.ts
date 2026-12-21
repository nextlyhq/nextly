/**
 * The navigation drawer on a phone: one column, every entry named.
 *
 * Below the width at which the rail and its panel are on screen, the menu
 * opens as a drawer. It is one column, not the desktop's icon rail with a
 * panel beside it: a list of the rail's entries, each with its icon and its
 * name, and an entry's panel in that same column, with a way back to the list.
 *
 * Opened from a trail's "< Content", the drawer opens on the Content panel,
 * the place the reader asked to go back to.
 *
 * An editor whose panel the reader folded away still opens the drawer on its
 * panel: the fold gives a wide editor room beside the panel, and the drawer
 * lies over the page, so it does not apply there.
 *
 * The Single's form claims its document when it opens, so this file holds
 * that document's lock.
 *
 * @module tests/admin-phone-drawer.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { createEntry } from "./support/runtime-collection";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.siteSettings] });

const PHONE = { width: 390, height: 844 } as const;
const WIDE = { width: 1440, height: 900 } as const;

/** Where the admin keeps the person's preferences, the editor's fold among them. */
const PREFERENCES_PATH = "/admin/api/me/preferences";

/**
 * Keep the editor's panel `state` for the signed-in person, as the toggle at
 * the bar's left end would. The server takes the write from the admin's own
 * origin, so a page of the admin must be loaded first.
 */
async function keepEditorPanel(
  page: Page,
  state: "open" | "folded"
): Promise<void> {
  const answer = await page.request.patch(PREFERENCES_PATH, {
    data: { editorPanel: state },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(answer.ok(), `keeping the panel ${state}: ${answer.status()}`).toBe(
    true
  );
}

/** Opens the drawer from the bar's menu button. */
async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open the navigation menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation menu" });
  await expect(drawer).toBeVisible();
  return drawer;
}

test("names every entry in one column, within the phone's width", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);

  // Each entry says its name in words, not by an icon alone.
  for (const name of ["Content", "Media Library", "Settings"]) {
    await expect(drawer.getByText(name, { exact: true })).toBeVisible();
  }

  // One column: inside the window, never wider.
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);
});

test("shows an entry's panel in the same column, with a way back to the list", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);

  await drawer.getByRole("button", { name: "Content", exact: true }).click();
  const posts = drawer.getByRole("link", { name: "Posts", exact: true });
  await expect(posts).toBeVisible();
  // The list of entries steps aside for the panel, rather than sitting beside it.
  await expect(drawer.getByText("Media Library", { exact: true })).toBeHidden();

  await drawer.getByRole("button", { name: "Back to the menu" }).click();
  await expect(
    drawer.getByRole("button", { name: "Content", exact: true })
  ).toBeVisible();
  await expect(posts).toBeHidden();
});

test("opens on the Content panel from a trail's Content", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await gotoAdmin(page, "/singles/site-settings");
  await waitForShellAnswers(page);

  await page
    .getByRole("banner")
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("button", { name: "Content" })
    .click();
  const drawer = page.getByRole("dialog", { name: "Navigation menu" });
  await expect(
    drawer.getByRole("link", { name: "Posts", exact: true })
  ).toBeVisible();

  // Choosing a list there goes to it, and the drawer closes on the way.
  await drawer.getByRole("link", { name: "Posts", exact: true }).click();
  await page.waitForURL(/\/admin\/collections\/posts/);
  await expect(drawer).toBeHidden();
});

test("opens on the panel from entry and Single editors whose panel is folded away", async ({
  page,
}) => {
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const title = `Phone drawer fold ${stamp}`;
  const id = await createEntry(page.request, "block-pages", {
    title,
    slug: `phone-drawer-fold-${stamp}`,
  });
  await page.setViewportSize(WIDE);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await keepEditorPanel(page, "folded");
  try {
    // Wide first, where the fold shows: the editor draws its panel folded.
    await gotoAdmin(page, `/collections/block-pages/${id}`);
    await expect(
      page.getByRole("textbox", { name: "Title", exact: true })
    ).toHaveValue(title, { timeout: 60_000 });
    await waitForShellAnswers(page);
    await expect(
      page.getByRole("button", { name: "Show the panel" })
    ).toBeVisible();

    // On the phone, the menu button opens the drawer on the editor's panel,
    // with its way back to the list.
    await page.setViewportSize(PHONE);
    const drawer = await openDrawer(page);
    await expect(
      drawer.getByRole("navigation", { name: "Content" })
    ).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "Back to the menu" })
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Back to the menu" }).click();
    await expect(
      drawer.getByRole("button", { name: "Content", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    // A Single's editor, folded too (checked wide), where the narrow bar's way
    // back is "< Content": it opens the drawer on the Content panel. An
    // entry's way back is the link to its list instead, so the entry above
    // opens the drawer by the menu button.
    await page.setViewportSize(WIDE);
    await gotoAdmin(page, "/singles/site-settings");
    await waitForShellAnswers(page);
    await expect(
      page.getByRole("button", { name: "Show the panel" })
    ).toBeVisible();
    await page.setViewportSize(PHONE);
    await page
      .getByRole("banner")
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Content" })
      .click();
    await expect(
      drawer.getByRole("navigation", { name: "Content" })
    ).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "Back to the menu" })
    ).toBeVisible();
  } finally {
    await keepEditorPanel(page, "open");
  }
});

test("keeps entries in view and the foot in reach on a short phone screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: PHONE.width, height: 480 });
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  const drawer = await openDrawer(page);

  // The named list keeps entries in view, and nothing runs past the width.
  await expect(
    drawer.getByRole("button", { name: "Content", exact: true })
  ).toBeInViewport({ ratio: 1 });
  const column = drawer
    .locator("aside")
    .filter({ has: page.getByTestId("rail-account") });
  expect(
    await column.evaluate(node => node.scrollWidth <= node.clientWidth)
  ).toBe(true);

  // The account menu, the foot's last item, is in reach: focused, the column
  // scrolls it into view.
  const account = column.getByRole("button", { name: "User profile menu" });
  await account.focus();
  await expect(account).toBeInViewport({ ratio: 1 });
});
