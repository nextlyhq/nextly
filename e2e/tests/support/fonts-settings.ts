/**
 * The site's Fonts screen, as the specs reach it: Settings › Fonts for those
 * who may change the site's design, from the builder's "Manage fonts…" and a
 * saved link to the admin's Fonts page alike, and the read-only screen over
 * the Design panel for those who may only read it. The installed fonts are
 * rows of the admin's table, each with its details and its row menu's Remove.
 */
import { expect, type Locator, type Page } from "@playwright/test";

/** The Design panel, opened from the rail unless it was left open. */
export async function designPanel(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  const rail = page.getByRole("navigation", { name: "Editor panels" });
  await rail.waitFor();
  const open = await panel
    .waitFor({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!open) {
    await rail.getByRole("button", { name: "Design", exact: true }).click();
  }
  return panel;
}

/** The Fonts screen in Settings, the builder's dialog or the admin's page. */
export function settingsFonts(page: Page): Locator {
  return page
    .getByRole("tabpanel", { name: "Fonts" })
    .getByRole("region", { name: "Fonts" });
}

/** The screen's jobs: which font Headings and Body text use. */
export function fontJobs(fonts: Locator): Locator {
  return fonts.getByRole("list", { name: "What each font is for" });
}

/**
 * Design → Text → "Manage fonts…", and the screen it opens: Settings on
 * Fonts for someone who may change the design, and the read-only screen over
 * the Design panel for someone who may only read it.
 */
export async function manageFonts(
  page: Page,
  as: "editor" | "reader" = "editor"
): Promise<Locator> {
  const panel = await designPanel(page);
  await panel.getByRole("tab", { name: /^Text/ }).click();
  await panel.getByRole("button", { name: "Manage fonts…" }).click();
  const fonts =
    as === "editor"
      ? settingsFonts(page)
      : panel.getByRole("region", { name: "Fonts" });
  await expect(fontJobs(fonts)).toBeVisible({ timeout: 30_000 });
  return fonts;
}

/** A font's row in the table of installed fonts. */
export function fontRow(fonts: Locator, family: string): Locator {
  return fonts
    .getByRole("table")
    .getByRole("row")
    .filter({
      has: fonts.page().locator("[data-font-family]", {
        hasText: new RegExp(`^${escaped(family)}$`),
      }),
    });
}

/** A font's Used cell: its jobs, then how many places use it. */
export function fontUsed(fonts: Locator, family: string): Locator {
  return fontRow(fonts, family).locator(".nx-font-table__used");
}

/** A font's details, opened from its row. */
export async function fontDetails(
  fonts: Locator,
  family: string
): Promise<Locator> {
  await fontRow(fonts, family)
    .getByRole("button", { name: /^Details/ })
    .click();
  const open = fonts.getByRole("table").getByRole("region", { name: family });
  await expect(open).toBeVisible();
  return open;
}

/** Remove, chosen from a font's row menu: the question it asks. */
export async function askRemove(
  fonts: Locator,
  family: string
): Promise<Locator> {
  await fontRow(fonts, family)
    .getByRole("button", { name: `Actions for ${family}` })
    .click();
  await fonts
    .page()
    .getByRole("menuitem", { name: "Remove", exact: true })
    .click();
  const ask = fonts.getByRole("group", { name: `Remove ${family}` });
  await expect(ask).toBeVisible();
  return ask;
}

/** Add font ▾ → Upload a font file, and the editor it opens. */
export async function openUpload(page: Page, fonts: Locator): Promise<Locator> {
  await fonts.getByRole("button", { name: "Add font" }).click();
  await page.getByRole("menuitem", { name: "Upload a font file" }).click();
  const editor = page.getByRole("dialog", { name: "Upload a font file" });
  await expect(editor).toBeVisible();
  return editor;
}

/** Upload `file` under `family`, leaving its editor open for another style. */
export async function uploadFont(
  page: Page,
  fonts: Locator,
  family: string,
  file: string
): Promise<Locator> {
  const editor = await openUpload(page, fonts);
  const chooser = page.waitForEvent("filechooser");
  await editor.getByRole("button", { name: "Choose file" }).click();
  await (await chooser).setFiles(file);
  await editor.getByLabel("Family").fill(family);
  await editor
    .getByRole("checkbox", {
      name: "I have the right to use this font on the web",
    })
    .check();
  await editor.getByRole("button", { name: "Upload" }).click();
  // The editor stays open for the next style once this one is stored.
  await expect(editor.getByText("No file chosen")).toBeVisible({
    timeout: 30_000,
  });
  return editor;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
