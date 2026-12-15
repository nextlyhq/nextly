/**
 * The builder's two ways into settings: the left bar's gear opens the site's
 * Settings (General, Screen sizes, Code), and the right panel's "All page
 * settings…", with nothing selected, opens the page's own fields: its
 * Details, in place of the canvas, for a page; a component's or a design's
 * Settings dialog otherwise.
 *
 * @module support/settings-doors
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { selection } from "../canvas/editor-driver";

/** The site's Settings dialog, as the builder draws it. */
export function siteSettings(page: Page): Locator {
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

/**
 * A page's Details, drawn in place of the canvas. Found by the shell's own
 * mark as well as its name: the form's side panel inside it has a section
 * named "Details" of its own.
 */
export function pageDetails(page: Page): Locator {
  return page
    .getByRole("region", { name: "Details" })
    .and(page.locator("[data-builder-details]"));
}

/**
 * Open the site's Settings from the left bar's gear, on `tab` where one is
 * named, in the editor already on screen.
 */
export async function openSiteSettings(
  page: Page,
  tab?: "General" | "Screen sizes" | "Code"
): Promise<Locator> {
  await page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Settings" })
    .click();
  const dialog = siteSettings(page);
  await expect(dialog).toBeVisible();
  if (tab !== undefined) {
    await dialog.getByRole("tab", { name: tab }).click();
  }
  return dialog;
}

/**
 * Open a page's Details from the right panel's "All page settings…", with
 * nothing selected on the canvas, in the editor already on screen.
 */
export async function openPageSettings(page: Page): Promise<Locator> {
  // Esc until nothing is selected, as an author leaves a block: the right
  // panel then shows the page's own settings.
  for (let press = 0; press < 4; press += 1) {
    if ((await selection(page)).length === 0) break;
    await page.keyboard.press("Escape");
  }
  await expect.poll(() => selection(page)).toEqual([]);
  await page
    .getByRole("complementary", { name: "Right panel" })
    .getByRole("button", { name: /^All .* settings…$/ })
    .click();
  const details = pageDetails(page);
  await expect(details).toBeVisible();
  return details;
}

/** Back to the canvas from a page's Details, by the bar's switch. */
export async function showPage(page: Page): Promise<void> {
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Page" })
    .click();
  await expect(pageDetails(page)).toBeHidden();
}
