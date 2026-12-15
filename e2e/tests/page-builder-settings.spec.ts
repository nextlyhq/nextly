/**
 * The Page Builder's Settings, in a browser: one screen, two doors. Opened
 * from the admin's Page Builder menu and from the builder's gear, it shows
 * the same tabs (General, Fonts, Screen sizes, Code) and the same values: the
 * homepage on General, the site's screen sizes on Screen sizes. The page's
 * own settings stay in the builder's right panel.
 *
 * @module tests/page-builder-settings.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { openSiteSettings } from "./support/settings-doors";
import { storeSiteBreakpoints } from "./support/site-breakpoints";
import { test } from "./support/test";

// The site's breakpoints are stored and cleared here. The homepage is only
// read, and no spec chooses another.
test.describe.configure({ lock: [LOCK.siteStyle], timeout: 180_000 });

const ENTRIES = "/admin/api/collections/pages/entries";
const SETTINGS_PAGE = "/plugins/nextlyhq-plugin-page-builder/settings";
const STAMP = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

/** A breakpoint only this run names, so both doors are seen reading it. */
const LABEL = `Kiosk ${STAMP}`;

/** What the screen shows: its tabs, the homepage, and the screen sizes. */
async function valuesOf(screen: Locator): Promise<{
  tabs: string[];
  homepage: string;
  sizes: string;
}> {
  await expect(screen.getByRole("tab", { name: "Code" })).toBeVisible();
  const tabs = await screen.getByRole("tab").allTextContents();
  const homepageField = screen.getByRole("combobox", { name: "Homepage" });
  await expect(homepageField).toBeVisible();
  const homepage = (await homepageField.textContent()) ?? "";
  await screen.getByRole("tab", { name: "Screen sizes" }).click();
  await expect(screen.getByText(LABEL)).toBeVisible();
  // The list of screen sizes alone, not a removal's status line above it.
  const sizes = (
    await screen
      .getByRole("region", { name: "Screen sizes" })
      .getByRole("listitem")
      .allTextContents()
  ).join(" | ");
  await screen.getByRole("tab", { name: "General" }).click();
  return { tabs, homepage: homepage.trim(), sizes };
}

async function createPage(page: Page): Promise<string> {
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Settings doors ${STAMP}`,
      slug: `settings-doors-${STAMP}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes: [] },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

test("opens the same Settings from the admin menu and from the builder's gear", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await storeSiteBreakpoints(page.request, {
    viewport: [
      { id: "tablet", label: "Tablet", maxWidth: 1024 },
      { id: "kiosk", label: LABEL, maxWidth: 800 },
    ],
    container: [],
  });
  try {
    // The admin's door: Page Builder → Settings, under Site.
    await gotoAdmin(page, "/plugins/nextlyhq-plugin-page-builder/overview");
    await page
      .getByTestId("sub-sidebar")
      .getByRole("group", { name: "Site" })
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${SETTINGS_PAGE}$`));
    await expect(
      page.getByRole("heading", { name: "Settings", level: 1 })
    ).toBeVisible();
    const admin = await valuesOf(page.locator(".nx-pb-settings-page"));
    expect(admin.tabs).toEqual(["General", "Fonts", "Screen sizes", "Code"]);

    // The builder's door: the gear at the foot of the left bar.
    const id = await createPage(page);
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const dialog = await openSiteSettings(page);
    expect(await valuesOf(dialog)).toEqual(admin);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // The page's own settings stay in the right panel.
    await expect(
      page
        .getByRole("complementary", { name: "Right panel" })
        .getByRole("region", { name: "Page settings" })
    ).toBeVisible();
  } finally {
    await storeSiteBreakpoints(page.request, null);
  }
});
