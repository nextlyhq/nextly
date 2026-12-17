/**
 * The builder's two ways into settings: the left bar's gear opens the site's
 * Settings (General, Screen sizes, Code), and the top bar's "Page | Details"
 * shows the page's own fields, its Details, in place of the canvas.
 *
 * @module support/settings-doors
 */
import { expect, type Locator, type Page } from "@playwright/test";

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
 * Open a page's Details from the bar's "Page | Details", in the editor
 * already on screen, whatever is selected on the canvas.
 */
export async function openPageSettings(page: Page): Promise<Locator> {
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Details" })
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
