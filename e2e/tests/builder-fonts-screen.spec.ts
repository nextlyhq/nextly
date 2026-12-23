/**
 * The one Fonts screen, every way in: Design → Type "Manage fonts…" and a
 * font picker's "Manage fonts…" open the site's Settings on Fonts with the
 * canvas kept, and the admin's Page Builder → Settings, or a saved Fonts link,
 * opens the same Settings on Fonts. A font added on either surface is in the
 * other: the admin's page lists it, and the builder's font picker offers it. A
 * role that may only read the site's design keeps the read-only screen over
 * the Design panel in the builder, is not offered the admin page, and is
 * refused by the routes.
 *
 * Fonts are added by upload here, which needs no catalogue and so runs on a
 * production server too; the catalogue's add is `builder-fonts.spec.ts`'s.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page } from "@playwright/test";

import { block, clickBlock, openEditorWith } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import {
  designPanel,
  fontJobs,
  fontRow,
  manageFonts,
  settingsFonts,
  uploadFont,
} from "./support/fonts-settings";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { writeHeaders } from "./support/usage-count";

// The homepage is reseeded and the site's fonts changed and restored.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_FILE = path.join(
  HERE,
  "..",
  "fixtures",
  "fonts",
  "fixture-latin-wght-normal.woff2"
);

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";
const ADD_FONT = "/admin/api/plugins/@nextlyhq/plugin-page-builder/site/fonts";
/** The admin's Fonts page, under the admin's root. */
const FONTS_PAGE = "/plugins/nextlyhq-plugin-page-builder/fonts";
/** The admin's Settings page, which the Fonts address moves to. */
const SETTINGS_PAGE = "/plugins/nextlyhq-plugin-page-builder/settings";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

const HEADING = "screen-heading";
const NODES = [
  {
    id: HEADING,
    type: "core/heading",
    version: 1,
    props: { text: "A heading for the Fonts screen", level: "h1" },
  },
];

async function storedFonts(page: Page): Promise<unknown> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return item.fonts ?? null;
}

async function restoreFonts(page: Page, fonts: unknown): Promise<void> {
  const response = await page.request.patch(SITE_STYLE, {
    data: { fonts, _overwrite: true },
  });
  expect(response.ok(), `restoring the fonts: ${response.status()}`).toBe(true);
}

/** Upload the fixture font on a Fonts screen under `family`, then close its editor. */
async function addFont(
  page: Page,
  fonts: Locator,
  family: string
): Promise<void> {
  await uploadFont(page, fonts, family, FONT_FILE);
  await page.keyboard.press("Escape");
  await expect(fontRow(fonts, family)).toBeVisible({ timeout: 30_000 });
}

/** The heading's Font control in the inspector, opened on its list. */
async function openFontPicker(page: Page): Promise<Locator> {
  await clickBlock(page, HEADING);
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: "Style" })
    .click();
  const font = page.getByRole("button", { name: /^Font,/ });
  if (!(await font.isVisible())) {
    await page.getByRole("button", { name: /^Text(\s?has changes)?$/ }).click();
  }
  await font.click();
  return page.getByRole("listbox");
}

/** Marks the editor's document, so a reload would be seen as one. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>).__fontsScreenMark = true;
  });
}

async function documentKept(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      (window as unknown as Record<string, unknown>).__fontsScreenMark === true
  );
}

test("opens Settings on Fonts from Type and from a font picker, with the canvas kept", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(page, NODES, HEADING);
  await markDocument(page);
  const settings = page.getByRole("dialog", { name: "Settings" });

  // From Type's "Manage fonts…": Settings, open on its Fonts tab.
  const fonts = await manageFonts(page);
  await expect(settings.getByRole("tab", { name: "Fonts" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(await block(page, HEADING)).toBeVisible();
  await expectNoAxeViolations(page, { include: "[data-fonts-screen]" });
  await expect(
    fonts.getByRole("button", { name: "Back to Design" })
  ).toHaveCount(0);

  // Closed by keyboard: the Design panel is where it was.
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const panel = await designPanel(page);
  await expect(panel.getByRole("tab", { name: "Text" })).toHaveAttribute(
    "aria-selected",
    "true"
  );

  // From the inspector's font picker: the same Settings tab.
  const list = await openFontPicker(page);
  await expect(list).toBeVisible();
  await page
    .locator(".nx-font-pick__footer")
    .getByRole("button", { name: "Manage fonts…" })
    .click();
  await expect(settingsFonts(page)).toBeVisible();
  await expect(await block(page, HEADING)).toBeVisible();
  expect(await documentKept(page), "the editor was not reloaded").toBe(true);

  // In the dark theme too, it passes the scan.
  const here = new URL(page.url());
  await gotoAdmin(
    page,
    `${here.pathname.replace(/^\/admin/, "")}${here.search}`,
    "dark"
  );
  await manageFonts(page);
  await expectNoAxeViolations(page, { include: "[data-fonts-screen]" });
});

test("fits Settings at the editor's narrowest window, with no row scrolling sideways", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const before = await storedFonts(page);
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditorWith(page, NODES, HEADING);
    const fonts = await manageFonts(page);
    // A font with a long name, so the table has a row whose text could push it
    // sideways.
    await addFont(page, fonts, `A font with a long family name ${STAMP}`);
    const sideways = await fonts.evaluate(element => {
      const scrolled = [element, ...element.querySelectorAll("*")].find(
        each =>
          each.scrollWidth > each.clientWidth + 1 &&
          getComputedStyle(each).overflowX !== "visible" &&
          getComputedStyle(each).textOverflow !== "ellipsis" &&
          // Text only a screen reader reads sits in a 1px box that is never
          // drawn, so nobody can scroll it; anything drawn is still checked.
          !(each.clientWidth <= 1 && each.clientHeight <= 1)
      );
      return scrolled === undefined ? null : scrolled.className;
    });
    expect(sideways, "nothing on the screen scrolls sideways").toBeNull();
    await expect(fonts.getByRole("table")).toBeVisible();
    await expect(
      fonts.getByRole("heading", { name: "Fonts", level: 2 })
    ).toBeInViewport();
  } finally {
    await restoreFonts(page, before);
  }
});

test("a font added on the admin's Fonts page is in the builder's picker, and one added in the builder is on the page", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedFonts(page);
  const fromAdmin = `Admin Added ${STAMP}`;
  const fromBuilder = `Builder Added ${STAMP}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Page Builder → Settings, from the admin's own panel, then its Fonts tab.
    await gotoAdmin(page, "/plugins/nextlyhq-plugin-page-builder/overview");
    await page
      .getByTestId("sub-sidebar")
      .getByRole("group", { name: "Site" })
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await page.getByRole("tab", { name: "Fonts" }).click();
    await expect(settingsFonts(page)).toBeVisible();

    // A saved Fonts link lands there too, on Fonts, under Settings' own name.
    await gotoAdmin(page, FONTS_PAGE);
    await expect(page).toHaveURL(new RegExp(`${SETTINGS_PAGE}\\?tab=fonts$`));
    await expect(page).toHaveTitle(/^Settings · /);
    await expect(
      page.getByRole("heading", { name: "Settings", level: 1 })
    ).toBeVisible();
    await expect(page.getByRole("tab", { name: "Fonts" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    const adminScreen = settingsFonts(page);
    for (const theme of ["light", "dark"] as const) {
      await gotoAdmin(page, FONTS_PAGE, theme);
      // The jobs are always shown; the table only once the site has a font.
      await expect(fontJobs(adminScreen)).toBeVisible();
      await expectNoAxeViolations(page, { include: "[data-fonts-screen]" });
    }
    await gotoAdmin(page, FONTS_PAGE);
    await addFont(page, adminScreen, fromAdmin);

    // The builder's font picker offers it.
    await openEditorWith(page, NODES, HEADING);
    let list = await openFontPicker(page);
    await expect(
      list.getByRole("option", { name: fromAdmin, exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // The reverse: added from the builder's Settings...
    const builderScreen = await manageFonts(page);
    await addFont(page, builderScreen, fromBuilder);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    list = await openFontPicker(page);
    await expect(
      list.getByRole("option", { name: fromBuilder, exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // ...and listed on the admin's page.
    await gotoAdmin(page, FONTS_PAGE);
    await expect(fontRow(adminScreen, fromBuilder)).toBeVisible({
      timeout: 30_000,
    });
    await expect(fontRow(adminScreen, fromAdmin)).toBeVisible();
  } finally {
    await restoreFonts(page, before);
  }
});

test("a role that may not change the design sees the screen read-only, is not offered the page, and is refused", async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const baseURL = test.info().project.use.baseURL ?? "";
  const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    ...PAGE_EDITOR_PERMISSIONS,
    "read-components",
    "read-site-style",
  ]);
  try {
    const created = await page.request.post(PAGES, {
      data: {
        title: `Fonts screen read-only ${STAMP}`,
        slug: `fonts-screen-read-only-${STAMP}`,
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const id = ((await created.json()) as { item: { id: string } }).item.id;
    const view = await reader.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(view, `/collections/pages/${id}/builder?field=content`);
    await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 30_000,
    });

    // In the builder: the screen opens over Design, shows the fonts, and
    // changes nothing.
    const fonts = await manageFonts(view, "reader");
    await expect(
      fonts.getByText("You can view the site’s fonts but not change them.")
    ).toBeVisible();
    await expect(fonts.getByRole("button", { name: "Add font" })).toHaveCount(
      0
    );

    // In the admin: no Settings item, and no way to it opens. The control:
    // the panel draws the items this role may open (Components, which it may
    // read; Missing fields is left out while nothing is missing).
    await gotoAdmin(view, "/plugins/nextlyhq-plugin-page-builder/overview");
    await expect(
      view
        .getByTestId("sub-sidebar")
        .getByRole("link", { name: /^Components\b/ })
    ).toBeVisible();
    await expect(
      view.getByTestId("sub-sidebar").getByRole("link", {
        name: "Settings",
        exact: true,
      })
    ).toHaveCount(0);
    for (const address of [
      SETTINGS_PAGE,
      `${SETTINGS_PAGE}?tab=fonts`,
      FONTS_PAGE,
    ]) {
      await gotoAdmin(view, address);
      await expect(
        view.getByRole("heading", {
          name: "You don't have access to this page",
        })
      ).toBeVisible();
    }
    await expect(view.getByRole("region", { name: "Fonts" })).toHaveCount(0);

    // And the routes refuse a font change, whichever surface asks.
    const headers = await writeHeaders(reader.context.request);
    const added = await reader.context.request.post(ADD_FONT, {
      headers,
      data: {
        id: "fixture-sans",
        weights: "variable",
        styles: ["normal"],
        subsets: ["latin"],
      },
    });
    expect(added.status(), await added.text()).toBe(403);
    const written = await reader.context.request.patch(SITE_STYLE, {
      headers,
      data: {
        fonts: [
          {
            family: "Refused",
            src: [{ url: "/api/media/none/raw", format: "woff2" }],
          },
        ],
        _overwrite: true,
      },
    });
    expect(written.status(), await written.text()).toBe(403);
  } finally {
    await reader.context.close();
  }
});
