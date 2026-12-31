/**
 * Where a plugin's menu items appear, in a browser: each in the place its
 * author names, or in none.
 *
 * The playground's placement fixtures (`apps/playground/src/plugins/
 * placement-fixture`) put a main page and a guide in the main menu as their
 * own item ("Places"), a settings page under Settings behind a permission an
 * editor lacks, and one page each inside Collections, Singles and Users. A
 * second fixture is put in the retired Plugins place by the site's override,
 * so neither of its pages gets a menu link: its hub opens by its address and
 * links to its hidden page.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { fileAccount, includingHidden, test } from "./support/test";

const PLACED = "/plugins/placement-fixture";
const UNPLACED = "/plugins/placement-fixture-unplaced";

/** The rail's entries, each named by its label. */
function rail(page: Page): Locator {
  return page.locator("aside[data-shell-answers] nav");
}

/** The panel beside the rail. */
function panel(page: Page): Locator {
  return page.getByTestId("sub-sidebar");
}

/** The heading every fixture page draws, naming the page. */
function fixturePage(page: Page, name: string): Locator {
  return page
    .getByTestId("placement-fixture-page")
    .getByRole("heading", { name: `Placement fixture: ${name}` });
}

const NO_PLACE_WARNING = /has no place in the menu/;

let admin: APIRequestContext;
/** Holds the fixture's read permission, not its manage permission. */
let editor: LimitedUser;
/** Holds neither of the fixture's permissions. */
let outsider: LimitedUser;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  editor = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-placement-fixture",
    "read-posts",
  ]);
  outsider = await signInAsLimitedUser(browser, admin, baseURL, ["read-posts"]);
});

test.afterAll(async () => {
  await editor?.context.close();
  await outsider?.context.close();
  await admin?.dispose();
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("puts the main page in the main menu, as the plugin's own item, and its settings page under Settings", async ({
  page,
}) => {
  await gotoAdmin(page, "");
  const places = rail(page).getByRole("link", { name: "Places", exact: true });
  await expect(places).toBeVisible();
  // The rail item opens the main page the plugin marks.
  await places.click();
  await expect(fixturePage(page, "main")).toBeVisible();
  await expect(
    panel(page).getByRole("link", { name: "Places home" })
  ).toBeVisible();
  await expect(
    panel(page).getByRole("link", { name: "Places guide" })
  ).toBeVisible();
  // Its other items are not in its own panel: each is in its own place.
  for (const elsewhere of [
    "Places settings",
    "Places in Collections",
    "Places in Singles",
    "Places in Users",
  ]) {
    await expect(
      panel(page).getByRole("link", { name: elsewhere })
    ).toHaveCount(0);
  }

  await gotoAdmin(page, "/settings");
  const settingsItem = panel(page).getByRole("link", {
    name: "Places settings",
  });
  await expect(settingsItem).toBeVisible();
  await settingsItem.click();
  await expect(fixturePage(page, "settings")).toBeVisible();
});

test("draws each of the other items inside the place it names", async ({
  page,
}) => {
  await gotoAdmin(page, "/settings");
  // Users is the People group of the Settings menu.
  await expect(
    panel(page).getByRole("link", { name: "Places in Users" })
  ).toBeVisible();

  await gotoAdmin(page, `${PLACED}/in-collections`);
  await expect(fixturePage(page, "in-collections")).toBeVisible();
  await expect(
    panel(page).getByRole("link", { name: "Places in Collections" })
  ).toBeVisible();

  await gotoAdmin(page, `${PLACED}/in-singles`);
  await expect(fixturePage(page, "in-singles")).toBeVisible();
  await expect(
    panel(page).getByRole("link", { name: "Places in Singles" })
  ).toBeVisible();
});

test("gives a page with no place no menu link, while it opens by its address and from a link in another of its pages", async ({
  page,
}) => {
  // The control: the placed fixture's link is there to be found.
  await gotoAdmin(page, "/settings");
  await expect(
    panel(page).getByRole("link", { name: "Places settings" })
  ).toBeVisible();
  // The site's override names the retired Plugins place for this plugin, so
  // its item is drawn in no panel: not Settings, where the plugin itself
  // placed it, and not the Plugins panel, which lists no plugin items.
  await expect(
    panel(page).getByRole("link", { name: "Unplaced hub" })
  ).toHaveCount(0);
  await gotoAdmin(page, "/plugins");
  await expect(
    panel(page).getByRole("link", { name: "Unplaced hub" })
  ).toHaveCount(0);

  await gotoAdmin(page, `${UNPLACED}/hub`);
  await expect(fixturePage(page, "hub")).toBeVisible();
  await page.getByRole("link", { name: "Open the hidden page" }).click();
  await expect(fixturePage(page, "hidden")).toBeVisible();
});

test("never shows the start-up warning in the admin", async ({ page }) => {
  for (const address of ["", "/settings", "/plugins", `${UNPLACED}/hub`]) {
    await gotoAdmin(page, address);
    await expect(page.locator("aside[data-shell-answers]")).toBeVisible();
    // Never rendered at all, hidden copies of a kept page included.
    await expect(includingHidden(page).getByText(NO_PLACE_WARNING)).toHaveCount(
      0
    );
  }
});

test("keeps the settings page from an editor without its permission: no link, and the address refused", async () => {
  const page = await editor.context.newPage();
  try {
    await gotoAdmin(page, "");
    // The control: the editor may open the main page, so the item is there.
    await expect(
      rail(page).getByRole("link", { name: "Places", exact: true })
    ).toBeVisible();
    for (const address of ["", "/settings"]) {
      await gotoAdmin(page, address);
      await expect(
        page.getByRole("link", { name: "Places settings" })
      ).toHaveCount(0);
    }
    await gotoAdmin(page, `${PLACED}/settings`);
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    await expect(fixturePage(page, "settings")).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test("sends someone who may not open the marked main page where the item would go without the mark", async () => {
  const page = await outsider.context.newPage();
  try {
    await gotoAdmin(page, "");
    const places = rail(page).getByRole("link", {
      name: "Places",
      exact: true,
    });
    await expect(places).toBeVisible();
    await places.click();
    // The first of its panel's items they may open: the guide.
    await expect(fixturePage(page, "guide")).toBeVisible();
    // Seeing the plugin's item grants nothing: the main page still refuses
    // them by its own permission.
    await gotoAdmin(page, `${PLACED}/main`);
    await expect(
      page.getByRole("heading", { name: "You don't have access to this page" })
    ).toBeVisible();
    await expect(fixturePage(page, "main")).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test("places Nextly's own plugins where their authors chose", async ({
  page,
}) => {
  await gotoAdmin(page, "");
  for (const label of ["SEO", "Forms", "Page Builder"]) {
    await expect(
      rail(page).getByRole("link", { name: label, exact: true })
    ).toBeVisible();
  }
  // AI apps has no pages, so it has no item anywhere.
  await expect(
    rail(page).getByRole("link", { name: /AI apps|plugin-mcp/i })
  ).toHaveCount(0);
});
