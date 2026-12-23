/**
 * The Page Builder's Settings, in a browser: one screen, two doors. Opened
 * from the admin's Page Builder menu and from the builder's gear, it shows
 * the same tabs (General, Fonts, Screen sizes, Code) and the same values: the
 * homepage on General, the site's screen sizes on Screen sizes. The page's
 * own settings stay in the builder's right panel. Someone who may change only
 * the site's design gets in by the same menu item, to the Fonts tab alone.
 *
 * @module tests/page-builder-settings.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
  signInWithSiteRole,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { openSiteSettings } from "./support/settings-doors";
import { storeSiteBreakpoints } from "./support/site-breakpoints";
import { test } from "./support/test";

// The site's breakpoints are stored and cleared here. The homepage is only
// read, and no spec chooses another.
test.describe.configure({ lock: [LOCK.siteStyle], timeout: 180_000 });

const ENTRIES = "/admin/api/collections/pages/entries";
const SETTINGS_PAGE = "/plugins/nextlyhq-plugin-page-builder/settings";
const FONTS_PAGE = "/plugins/nextlyhq-plugin-page-builder/fonts";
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

test("someone who may change only the design reaches Settings from the menu, sees only Fonts, and an address cannot show them another tab", async ({
  browser,
  page,
}) => {
  const baseURL = test.info().project.use.baseURL ?? "";
  const designer = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    ...PAGE_EDITOR_PERMISSIONS,
    "read-site-style",
    "update-site-style",
  ]);
  try {
    const view = await designer.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(view, "/plugins/nextlyhq-plugin-page-builder/overview");
    const site = view
      .getByTestId("sub-sidebar")
      .getByRole("group", { name: "Site" });
    await expect(site.getByRole("link")).toHaveText(["Settings"]);
    await site.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(view).toHaveURL(new RegExp(`${SETTINGS_PAGE}$`));

    const onlyFonts = async () => {
      await expect(view.getByRole("tab")).toHaveText(["Fonts"]);
      await expect(view.getByRole("tab", { name: "Fonts" })).toHaveAttribute(
        "aria-selected",
        "true"
      );
    };
    await onlyFonts();
    // A tab the address names is shown only to those it is for.
    await gotoAdmin(view, `${SETTINGS_PAGE}?tab=code`);
    await onlyFonts();
  } finally {
    await designer.context.close();
  }
});

for (const role of ["content-editor", "page-builder"]) {
  test(`someone with the ready-made ${role} role is listed the libraries and no Settings, and is refused its page`, async ({
    browser,
    page,
  }) => {
    const baseURL = test.info().project.use.baseURL ?? "";
    const client = await signInWithSiteRole(
      browser,
      page.request,
      baseURL,
      role
    );
    try {
      const view = await client.context.newPage();
      await view.setViewportSize({ width: 1440, height: 900 });
      await gotoAdmin(view, "/plugins/nextlyhq-plugin-page-builder/overview");
      const panel = view.getByTestId("sub-sidebar");
      // The control: the panel has drawn, with what this role may open.
      for (const library of [
        "Components",
        "Sections",
        "Collection templates",
      ]) {
        await expect(
          panel.getByRole("link", { name: new RegExp(`^${library}\\b`) })
        ).toBeVisible();
      }
      await expect(panel.getByRole("group", { name: "Site" })).toHaveCount(0);
      await expect(
        panel.getByRole("link", { name: /^(Settings|Fonts)$/ })
      ).toHaveCount(0);
      for (const address of [SETTINGS_PAGE, FONTS_PAGE]) {
        await gotoAdmin(view, address);
        await expect(
          view.getByRole("heading", {
            name: "You don't have access to this page",
          })
        ).toBeVisible();
      }
    } finally {
      await client.context.close();
    }
  });
}
