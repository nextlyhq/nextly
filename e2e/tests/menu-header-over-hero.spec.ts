/**
 * A floating header over a hero, built as an author would: a saved section
 * (`e2e/fixtures/floating-header`: a rounded white bar 16px from the top of
 * the window, cutting off what overflows it, holding a logo, a Menu, and
 * cart, notifications and profile icons) placed in the site header while
 * editing it in place, and published. On the live page, over the page's
 * full-width hero, read as a visitor in light and dark:
 *
 * - at 1440px the bar floats over the hero, its links in a row, its icons
 *   beside them, and a dropdown opens past the bar's cut edge, fully on
 *   screen, with nothing drawn over its links;
 * - at 390px "☰" shows in the bar, legible on it, and opens the links as a
 *   panel under the bar, fully on screen and legible.
 *
 * Captured at both widths, light and dark, closed and open, beside the run
 * (`test.info().outputPath`).
 *
 * Seeded through the admin API: the linked pages, the saved section, a
 * header component and a set of its own placing it, and the page with the
 * hero, which uses that set. It holds the site default's lock: on a site
 * whose default has no header yet, the first header published fills it. The
 * saved section is deleted afterwards, so no later spec's Saved sections tab
 * lists it.
 *
 * @module tests/menu-header-over-hero.spec
 */
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  floatingHeaderNodes,
  heroNodes,
} from "../fixtures/floating-header/floating-header";

import { canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The site's default set is never chosen here, but the first header anyone
// publishes fills an empty default, and this seed publishes one.
test.describe.configure({
  mode: "serial",
  timeout: 300_000,
  lock: [LOCK.siteDefaultLayout],
});

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const SECTION = `Floating header ${STAMP}`;
const HERO = `Machines that work ${STAMP}`;

const PAGES = {
  home: { title: `Home ${STAMP}`, slug: `home-${STAMP}` },
  machines: { title: `Machines ${STAMP}`, slug: `machines-${STAMP}` },
  tractors: { title: `Tractors ${STAMP}`, slug: `machines-${STAMP}/tractors` },
  harvesters: {
    title: `Harvesters ${STAMP}`,
    slug: `machines-${STAMP}/harvesters`,
  },
  dealers: { title: `Find a dealer ${STAMP}`, slug: `dealers-${STAMP}` },
} as const;

const SHOWROOM = { title: `Showroom ${STAMP}`, slug: `showroom-${STAMP}` };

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
  nodes: unknown[] = [],
  layout?: string
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: page.title,
        slug: page.slug,
        status: "published",
        content: { formatVersion: 1, kind: "page", nodes },
        ...(layout === undefined ? {} : { layout }),
      },
    }),
    `creating ${page.title}`
  );
}

let seeded: { showroom: string; section: string } | undefined;

async function seed(
  page: Page
): Promise<{ showroom: string; section: string }> {
  if (seeded !== undefined) return seeded;
  await gotoAdmin(page, "/");
  const api = page.request;
  const ids: Record<string, string> = {};
  for (const [key, linked] of Object.entries(PAGES)) {
    ids[key] = await createPage(api, linked);
  }
  const picked = (id: string, key: string) => ({
    id,
    entryCollection: "pages",
    entryId: ids[key]!,
  });
  // The test setup's saved section: the floating header, its Menu linking
  // the pages above, Machines with a dropdown.
  const section = await idOf(
    await api.post(`${API}/collections/patterns/entries`, {
      data: {
        title: SECTION,
        slug: `floating-header-${STAMP}`,
        granularity: "section",
        status: "published",
        content: {
          formatVersion: 1,
          kind: "pattern",
          nodes: floatingHeaderNodes([
            picked("home", "home"),
            {
              ...picked("machines", "machines"),
              children: [
                picked("tractors", "tractors"),
                picked("harvesters", "harvesters"),
              ],
            },
            picked("dealers", "dealers"),
          ]),
        },
      },
    }),
    "creating the saved section"
  );
  // A header holding only a heading, which the saved section replaces.
  const header = await idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: `Hero header ${STAMP}`,
        slug: `hero-header-${STAMP}`,
        area: "header",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "placeholder",
              type: "core/heading",
              version: 1,
              props: { text: `Old header ${STAMP}`, level: "h2" },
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
        title: `Hero set ${STAMP}`,
        slug: `hero-set-${STAMP}`,
        areas: [{ area: "header", component: header }],
        status: "published",
      },
    }),
    "creating the set"
  );
  const showroom = await createPage(api, SHOWROOM, heroNodes(HERO), set);
  seeded = { showroom, section };
  return seeded;
}

test.afterAll(async ({ browser }) => {
  if (seeded === undefined) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    const deleted = await page.request.delete(
      `${API}/collections/patterns/entries/${seeded.section}`
    );
    expect(
      deleted.ok(),
      `deleting the saved section: ${deleted.status()}`
    ).toBe(true);
  } finally {
    await page.close();
  }
});

/** A visitor's page, signed in to nothing. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  width: number,
  colorScheme: "light" | "dark"
): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    viewport: { width, height: 800 },
    colorScheme,
  });
  // Every wait on the visitor's page is bounded, so a part that never shows
  // fails by name rather than at the test's timeout.
  context.setDefaultTimeout(20_000);
  return context.newPage();
}

const siteHeader = (page: Page): Locator =>
  page.locator('header[data-nextly-region="header"]');

type Box = { x: number; y: number; width: number; height: number };

/** That `box` lies inside a window of `width` × 800, to the pixel. */
function expectInWindow(box: Box, width: number, what: string): void {
  expect(box.y, `${what}: top edge`).toBeGreaterThanOrEqual(-0.5);
  expect(box.x, `${what}: left edge`).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width, `${what}: right edge`).toBeLessThanOrEqual(
    width + 0.5
  );
  expect(box.y + box.height, `${what}: bottom edge`).toBeLessThanOrEqual(800.5);
}

/** That the browser hits each control itself at its middle: nothing over it. */
async function expectReachable(controls: Locator): Promise<void> {
  expect(await controls.count(), "controls to read").toBeGreaterThan(0);
  for (const control of await controls.all()) {
    const box = (await control.boundingBox({ timeout: 10_000 }))!;
    const hit = await control.evaluate(
      (element, [x, y]) => {
        const top = document.elementFromPoint(x!, y!);
        return top !== null && (top === element || element.contains(top));
      },
      [box.x + box.width / 2, box.y + box.height / 2]
    );
    expect(hit, `${await control.textContent()} is drawn on top`).toBe(true);
  }
}

/** A part's box once it has finished opening. */
async function settledBox(part: Locator): Promise<Box> {
  await expect
    .poll(() => part.evaluate(element => element.getAnimations().length))
    .toBe(0);
  return (await part.boundingBox({ timeout: 10_000 }))!;
}

/** The bar: the header's top block, holding the menu. */
async function barBox(page: Page): Promise<Box> {
  const box = await page.evaluate(() => {
    const nav = document.querySelector("header[data-nextly-region] nav");
    const root = document.querySelector(
      "header[data-nextly-region] > .nx-pb-page"
    );
    let bar: Element | null = nav;
    while (bar?.parentElement && bar.parentElement !== root) {
      bar = bar.parentElement;
    }
    if (bar === null || bar.parentElement !== root) return null;
    const { x, y, width, height } = bar.getBoundingClientRect();
    return { x, y, width, height };
  });
  if (box === null) throw new Error("the floating bar isn't in the header");
  return box;
}

/** How the white bar holding the menu treats what overflows it. */
async function cutOff(
  page: Page
): Promise<{ overflow: string; rounded: boolean }> {
  return page.evaluate(() => {
    const bar = document.querySelector(
      "header[data-nextly-region] nav"
    )?.parentElement;
    if (!bar) return { overflow: "", rounded: false };
    const look = getComputedStyle(bar);
    return {
      overflow: look.overflow,
      rounded: look.borderTopLeftRadius !== "0px",
    };
  });
}

/** The box of the hero: the page's first section. */
async function heroBox(page: Page): Promise<Box> {
  const box = await page.evaluate(() => {
    const hero = document.querySelector(".nx-pb-part-page section");
    if (hero === null) return null;
    const { x, y, width, height } = hero.getBoundingClientRect();
    return { x, y, width, height };
  });
  if (box === null) throw new Error("the hero isn't drawn");
  return box;
}

/**
 * The text colour of `element` and the first background behind it that
 * isn't transparent, as `rgb()` strings.
 */
async function colours(
  element: Locator
): Promise<{ text: string; background: string }> {
  return element.evaluate(node => {
    let at: Element | null = node;
    let background = "rgb(255, 255, 255)";
    while (at !== null) {
      const fill = getComputedStyle(at).backgroundColor;
      if (fill !== "transparent" && !/rgba\(.*,\s*0\)$/.test(fill)) {
        background = fill;
        break;
      }
      at = at.parentElement;
    }
    return { text: getComputedStyle(node).color, background };
  });
}

/** WCAG's contrast ratio between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const luminance = (colour: string) => {
    const [r, g, bl] = (colour.match(/[\d.]+/g) ?? []).map(Number).map(c => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

test("the floating header is built from the saved section in header editing, and published", async ({
  page,
}) => {
  const { showroom } = await seed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${showroom}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(canvasFrame(page).locator(".nx-canvas").first()).toBeVisible({
    timeout: 60_000,
  });
  const region = (await canvasRoot(page)).locator('[data-nx-region="header"]');
  await expect(region).toContainText(`Old header ${STAMP}`, {
    timeout: 30_000,
  });

  await region.click();
  await page
    .getByRole("complementary")
    .getByRole("region", { name: "Site header" })
    .getByRole("button", { name: "Edit header" })
    .click();
  const bar = page.locator(".nx-region-bar");
  await expect(bar).toContainText(/^Editing the .+ header · changes show on/);

  // The saved section, from Add › Saved sections, after the old heading.
  await clickBlock(page, "placeholder");
  await page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page.getByRole("tab", { name: "Saved sections" }).click();
  // A saved section's tile is named with the Copy mark it draws.
  const tile = page.getByRole("option", {
    name: `${SECTION}, Copy`,
    exact: true,
  });
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await expect(
    region.getByRole("link", { name: PAGES.dealers.title })
  ).toBeVisible({ timeout: 30_000 });

  // The old heading goes.
  await clickBlock(page, "placeholder");
  await page.keyboard.press("Delete");
  await expect(region).not.toContainText(`Old header ${STAMP}`);

  await page.getByRole("button", { name: "Publish header" }).click();
  await page
    .getByRole("alertdialog", {
      name: /^Publish the header to (at least )?\d+ pages?\?$/,
    })
    .getByRole("button", { name: "Publish header" })
    .click();
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "The header is published." })
  ).toBeVisible();
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(bar).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`at 1440px, ${colorScheme}: the bar floats over the hero, links in a row, a dropdown opening past its cut edge`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await seed(page);
    const wide = await visitor(browser, baseURL, 1440, colorScheme);
    await wide.goto(`/${SHOWROOM.slug}`);
    const nav = siteHeader(wide).getByRole("navigation", {
      name: "Main menu",
    });
    const tops = [PAGES.home, PAGES.machines, PAGES.dealers].map(linked =>
      nav.getByRole("link", { name: linked.title })
    );
    for (const link of tops) await expect(link).toBeVisible();
    // In a row: one line, left to right.
    const boxes = await Promise.all(
      tops.map(link => link.boundingBox({ timeout: 10_000 }))
    );
    const ys = boxes.map(box => Math.round(box!.y + box!.height / 2));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(2);
    expect(boxes[0]!.x).toBeLessThan(boxes[2]!.x);
    for (const name of ["Cart", "Notifications", "Profile"]) {
      await expect(siteHeader(wide).getByRole("link", { name })).toBeVisible();
    }
    // Floating over the hero: 16px from the window's top, the hero under it.
    const barAt = await barBox(wide);
    expect(Math.round(barAt.y)).toBe(16);
    // CONTROL: the bar is rounded and cuts off what overflows it, so a
    // dropdown drawn inside it would be clipped.
    expect(await cutOff(wide)).toEqual({ overflow: "hidden", rounded: true });
    await expect(wide.getByRole("heading", { name: HERO })).toBeVisible();
    const hero = await heroBox(wide);
    expect(hero.y).toBeLessThan(barAt.y);
    // The bar over the top of the hero (the landmark itself is 0px tall:
    // the bar is Absolute).
    await wide.screenshot({
      path: test.info().outputPath(`over-hero-1440-${colorScheme}-closed.png`),
      clip: { x: 0, y: 0, width: 1440, height: 240 },
    });

    await nav
      .getByRole("button", { name: `More in ${PAGES.machines.title}` })
      .click();
    const dropdown = nav.locator("[data-nx-menu-dropdown]");
    await expect(dropdown).toBeVisible();
    const box = await settledBox(dropdown);
    expectInWindow(box, 1440, "the dropdown");
    expect(box.y + box.height).toBeGreaterThan(barAt.y + barAt.height);
    await expectReachable(dropdown.getByRole("link"));
    for (const link of await dropdown.getByRole("link").all()) {
      const seen = await colours(link);
      expect(
        contrast(seen.text, seen.background),
        `${await link.textContent()} on the dropdown`
      ).toBeGreaterThanOrEqual(4.5);
    }
    await wide.screenshot({
      path: test.info().outputPath(`over-hero-1440-${colorScheme}-open.png`),
    });
    await wide.context().close();
  });

  test(`at 390px, ${colorScheme}: "☰" shows in the bar and opens the links under it, fully on screen`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await seed(page);
    const phone = await visitor(browser, baseURL, 390, colorScheme);
    await phone.goto(`/${SHOWROOM.slug}`);
    const nav = siteHeader(phone).getByRole("navigation", {
      name: "Main menu",
    });
    const menuButton = nav.getByRole("button", { name: "Menu", exact: true });
    await expect(menuButton).toBeVisible();
    await expect(
      nav.getByRole("link", { name: PAGES.home.title })
    ).toBeHidden();
    await expectReachable(menuButton);
    const onBar = await colours(menuButton);
    expect(
      contrast(onBar.text, onBar.background),
      '"☰" on the bar'
    ).toBeGreaterThanOrEqual(4.5);
    // Nothing runs off the side of the screen.
    expect(
      await phone.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
    ).toBeLessThanOrEqual(0);
    await phone.screenshot({
      path: test.info().outputPath(`over-hero-390-${colorScheme}-closed.png`),
    });

    await menuButton.click();
    const panel = nav.locator("[data-nx-menu-panel]");
    await expect(panel).toBeVisible();
    const box = await settledBox(panel);
    expectInWindow(box, 390, "the panel");
    // Under the bar, not over it.
    const barAt = await barBox(phone);
    expect(Math.abs(box.y - (barAt.y + barAt.height))).toBeLessThanOrEqual(1);
    const close = panel.getByRole("button", { name: "Close menu" });
    await expectReachable(close);
    await expectReachable(panel.getByRole("link"));
    for (const link of await panel.getByRole("link").all()) {
      const seen = await colours(link);
      expect(
        contrast(seen.text, seen.background),
        `${await link.textContent()} in the panel`
      ).toBeGreaterThanOrEqual(4.5);
    }
    // The dropdown's pages, inside their fold.
    await panel.locator("summary").first().click();
    await expectReachable(
      panel.getByRole("link", { name: PAGES.harvesters.title })
    );
    await phone.screenshot({
      path: test.info().outputPath(`over-hero-390-${colorScheme}-open.png`),
    });
    await phone.context().close();
  });
}
