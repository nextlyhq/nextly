/**
 * The builder's two ways into settings: the left bar's gear opens the site's
 * Settings (General, Screen sizes, Code), and the right panel's "All page
 * settings…", with nothing selected, opens the page's own Page settings.
 *
 * @module support/settings-doors
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { selection } from "../canvas/editor-driver";

/** The site's Settings dialog, as the builder draws it. */
export function siteSettings(page: Page): Locator {
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

/** Page settings, as its heading names it after the page. */
export function pageSettingsDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: /^Page settings · / });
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
 * Open Page settings from the right panel, with nothing selected on the
 * canvas, in the editor already on screen.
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
  const dialog = pageSettingsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}
