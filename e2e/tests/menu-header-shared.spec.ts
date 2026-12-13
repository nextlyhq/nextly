/**
 * A Menu added to the site header while editing it in place, as an author
 * does it: "Edit header", Add › Menu, three pages ticked, one given a
 * sub-link, "Publish header", Done. Then two pages that use that header,
 * opened by a visitor on the site's two public routes (`/<page>`, read as
 * the visitor, and `/site/<page>`, the cached posture), both draw the same
 * menu: "Main menu", its three links in a row and a dropdown on a laptop,
 * and "☰" opening the links as a panel on a phone.
 *
 * Seeded through the admin API: the pages, a header component holding the
 * site's name, and a set of its own placing it, which the two pages use. It
 * holds the site default's lock: on a site whose default has no header yet,
 * the first header published fills it.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/menu-header-shared.spec
 */
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

import { canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The site's default set is never chosen here, but the first header anyone
// publishes fills an empty default, and these seeds publish one.
test.describe.configure({
  mode: "serial",
  timeout: 240_000,
  lock: [LOCK.siteDefaultLayout],
});

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const BRAND = `Harbour Works ${STAMP}`;

/** The pages the menu links to, by title and address. */
const LINKED = {
  home: { title: `Home ${STAMP}`, slug: `home-${STAMP}` },
  services: { title: `Services ${STAMP}`, slug: `services-${STAMP}` },
  repairs: { title: `Repairs ${STAMP}`, slug: `repairs-${STAMP}` },
  about: { title: `About ${STAMP}`, slug: `about-${STAMP}` },
} as const;

/** The two pages that use the header, and their public addresses. */
const FIRST = { title: `First ${STAMP}`, slug: `first-${STAMP}` };
const SECOND = { title: `Second ${STAMP}`, slug: `second-${STAMP}` };

async function idOf(
  response: {
    ok(): boolean;
    status(): number;
    text(): Promise<string>;
    json(): Promise<unknown>;
  },
  what: string
): Promise<string> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

async function createPage(
  api: APIRequestContext,
  page: { title: string; slug: string },
  layout?: string
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: page.title,
        slug: page.slug,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "intro",
              type: "core/heading",
              version: 1,
              props: { text: `Welcome to ${page.title}`, level: "h1" },
            },
          ],
        },
        ...(layout === undefined ? {} : { layout }),
      },
    }),
    `creating ${page.title}`
  );
}

let seeded: { first: string } | undefined;

/** The pages, the header and its set; the first page's id. */
async function seed(page: Page): Promise<{ first: string }> {
  if (seeded !== undefined) return seeded;
  await gotoAdmin(page, "/");
  const api = page.request;
  for (const linked of Object.values(LINKED)) await createPage(api, linked);
  const header = await idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: `Shared header ${STAMP}`,
        slug: `shared-header-${STAMP}`,
        area: "header",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "brand",
              type: "core/heading",
              version: 1,
              props: { text: BRAND, level: "h2" },
            },
          ],
        },
        status: "published",
      },
    }),
    "creating the header"
  );
  const set = await idOf(
    await api.post(`${API}/collections/layouts/entries`, {
      data: {
        title: `Shared menu ${STAMP}`,
        slug: `shared-menu-${STAMP}`,
        areas: [{ area: "header", component: header }],
        status: "published",
      },
    }),
    "creating the set"
  );
  const first = await createPage(api, FIRST, set);
  await createPage(api, SECOND, set);
  seeded = { first };
  return seeded;
}

/** A visitor's page, signed in to nothing. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  width: number
): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    viewport: { width, height: 800 },
  });
  context.setDefaultTimeout(20_000);
  return context.newPage();
}

const siteHeader = (page: Page): Locator =>
  page.locator('header[data-nextly-region="header"]');

test("a Menu added while editing the header in place, published, shows on every page that uses that header", async ({
  page,
  browser,
  baseURL,
}) => {
  const { first } = await seed(page);

  // The builder, on the first page.
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${first}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(canvasFrame(page).locator(".nx-canvas").first()).toBeVisible({
    timeout: 60_000,
  });
  const region = (await canvasRoot(page)).locator('[data-nx-region="header"]');
  await expect(region).toContainText(BRAND, { timeout: 30_000 });

  // "Edit header", from the header's card.
  await region.click();
  await page
    .getByRole("complementary")
    .getByRole("region", { name: "Site header" })
    .getByRole("button", { name: "Edit header" })
    .click();
  const bar = page.locator(".nx-region-bar");
  await expect(bar).toContainText(/^Editing the .+ header · changes show on/);

  // Add › Menu, after the site's name, like any block.
  await clickBlock(page, "brand");
  await page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  const search = page.getByRole("combobox", { name: "Insert a block" });
  await search.fill("menu");
  await page.getByRole("option", { name: "Menu", exact: true }).click();

  // Its first question: three pages ticked.
  const question = page.locator(".nx-first-add__plate");
  await expect(question).toContainText("Which pages should this menu link to?");
  // Once the first answer is in: the search shows only where the site has
  // more pages than one answer holds, and then narrows to this test's.
  await expect(question.locator('[aria-busy="false"]')).toBeVisible();
  const narrow = question.getByRole("searchbox", { name: "Search pages" });
  if (await narrow.isVisible()) await narrow.fill(STAMP);
  for (const linked of [LINKED.home, LINKED.services, LINKED.about]) {
    await question
      .getByRole("checkbox", { name: new RegExp(`^${linked.title}`) })
      .check();
  }
  await question.getByRole("button", { name: "Add links" }).click();
  await expect(question).toHaveCount(0);

  // Services gets a sub-link, from its row's ⋯ in Content › Links.
  await page.getByRole("tab", { name: "Content" }).click();
  await page
    .getByRole("button", { name: `More actions for ${LINKED.services.title}` })
    .click();
  await page.getByRole("menuitem", { name: "Add sub-link" }).click();
  const picker = page.getByRole("combobox", { name: /Search pages or paste/ });
  await picker.fill(LINKED.repairs.title);
  // The page itself, not "Use … as a URL", which also holds the words.
  await page
    .getByRole("option", { name: new RegExp(`^${LINKED.repairs.title}`) })
    .click();
  await expect(
    page
      .locator('[data-content-control="menu-links"]')
      .getByRole("button", { name: `Move ${LINKED.repairs.title}` })
  ).toBeVisible();
  // The canvas draws the menu in the header, as visitors will see it.
  await expect(
    region.getByRole("link", { name: LINKED.about.title })
  ).toBeVisible();

  // Publish the header, then Done.
  await page.getByRole("button", { name: "Publish header" }).click();
  const ask = page.getByRole("alertdialog", {
    name: /^Publish the header to (at least )?\d+ pages?\?$/,
  });
  await ask.getByRole("button", { name: "Publish header" }).click();
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "The header is published." })
  ).toBeVisible();
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(bar).toHaveCount(0);

  // Two pages on the site, one on each public route, as a visitor.
  for (const path of [`/${FIRST.slug}`, `/site/${SECOND.slug}`]) {
    const wide = await visitor(browser, baseURL, 1440);
    await wide.goto(path);
    // CONTROL: the page itself drew, under the header.
    await expect(wide.getByRole("heading", { level: 1 })).toContainText(
      "Welcome to"
    );
    await expect(siteHeader(wide)).toContainText(BRAND);
    const nav = siteHeader(wide).getByRole("navigation", {
      name: "Main menu",
    });
    for (const linked of [LINKED.home, LINKED.services, LINKED.about]) {
      await expect(
        nav.getByRole("link", { name: linked.title }),
        `${path}: ${linked.title}`
      ).toBeVisible();
    }
    await expect(
      nav.getByRole("link", { name: LINKED.home.title })
    ).toHaveAttribute("href", `/${LINKED.home.slug}`);
    await nav
      .getByRole("button", { name: `More in ${LINKED.services.title}` })
      .click();
    await expect(
      nav.getByRole("link", { name: LINKED.repairs.title })
    ).toBeVisible();
    await wide.context().close();

    // A phone: "☰" in place of the links, opening them.
    const phone = await visitor(browser, baseURL, 390);
    await phone.goto(path);
    const phoneNav = siteHeader(phone).getByRole("navigation", {
      name: "Main menu",
    });
    const menuButton = phoneNav.getByRole("button", {
      name: "Menu",
      exact: true,
    });
    await expect(menuButton, `${path}: ☰ on a phone`).toBeVisible();
    await expect(
      phoneNav.getByRole("link", { name: LINKED.home.title })
    ).toBeHidden();
    await menuButton.click();
    await expect(
      phoneNav.getByRole("link", { name: LINKED.about.title })
    ).toBeVisible();
    await phone.context().close();
  }
});
