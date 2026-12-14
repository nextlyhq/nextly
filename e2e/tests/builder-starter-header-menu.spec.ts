/**
 * A new site's starter header draws its page links with a Menu.
 *
 * - The browser tests start on a fresh database, whose boot seeds the
 *   starter before any page exists: its Menu holds no links. The builder
 *   draws three grey "Page 1", "Page 2", "Page 3" links there, tagged
 *   "Sample", and the published page draws no menu at all.
 * - Those samples last until the Menu's links are first written: an author
 *   who adds a link and removes it again gets "No links yet · Add link",
 *   through a save and a reload, and the published page still draws no menu.
 * - The same header holding three pages, as the seed makes it for a site
 *   that has them, on a published page with JavaScript off: the links in a
 *   row on a laptop, "☰ Menu" on a phone opening them as a panel. Captured
 *   at 390 and 1440 wide, light and dark, closed and open.
 *
 * The seed with pages is proven against a real database in the plugin's
 * `starter-seed.integration.test.ts`; here the stored starter is read back
 * and drawn by the real site.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-starter-header-menu.spec
 */
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
} from "@playwright/test";

import { canvasRoot, clickBlock, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

// The site style's lock too: the first test presses the Device radiogroup's
// Mobile and the dark preview switch, and both are the site style's. A spec
// storing breakpoints (`builder-settings`, "Small" in Mobile's place) or the
// variables' dark values, run beside this one on the other worker, took
// Mobile or the switch away while this test waited for it.
test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteDefaultLayout, LOCK.siteStyle],
});

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

type Row = Record<string, unknown>;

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

/** A page, and its id. */
async function createPage(
  api: APIRequestContext,
  name: string,
  options: {
    status?: "draft" | "published";
    nodes?: unknown[];
    layout?: string;
  } = {}
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `${name} ${STAMP}`,
        slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
        status: options.status ?? "published",
        content: { formatVersion: 1, kind: "page", nodes: options.nodes ?? [] },
        ...(options.layout === undefined ? {} : { layout: options.layout }),
      },
    }),
    `creating ${name}`
  );
}

/** Every node of a stored document, depth first. */
function nodesOf(content: unknown): Row[] {
  const found: Row[] = [];
  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes as Row[]) {
      found.push(node);
      for (const slot of Object.values((node.slots ?? {}) as Row)) walk(slot);
    }
  };
  walk((content as { nodes?: unknown } | null)?.nodes);
  return found;
}

/** The site default's header component, as stored. */
async function starterHeader(page: Page): Promise<Row> {
  await gotoAdmin(page, "/");
  const choices = (await (
    await page.request.get(`${PLUGIN}/layouts/choices`)
  ).json()) as {
    items: { id: string; regions: { area: string; componentId: string }[] }[];
    meta: { defaultLayout: string | null };
  };
  const main = choices.items.find(
    item => item.id === choices.meta.defaultLayout
  );
  const id = main?.regions.find(
    region => region.area === "header"
  )?.componentId;
  expect(id, "the default set has a header").toBeDefined();
  const read = await page.request.get(
    `${API}/collections/components/entries/${String(id)}`
  );
  expect(read.ok(), await read.text()).toBe(true);
  const body = (await read.json()) as { item?: Row } & Row;
  return body.item ?? body;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(canvasFrame(page).locator(".nx-canvas").first()).toBeVisible({
    timeout: 60_000,
  });
}

/** A visitor's page, signed in to nothing. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  options: { width: number; colorScheme: "light" | "dark"; script: boolean }
): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: options.script,
    storageState: { cookies: [], origins: [] },
    viewport: { width: options.width, height: 800 },
    colorScheme: options.colorScheme,
  });
  return context.newPage();
}

const siteHeader = (page: Page) =>
  page.locator('header[data-nextly-region="header"]');

test("a fresh site's starter header holds an empty Menu: grey Sample links in the builder, no menu on the published page", async ({
  page,
}) => {
  const header = await starterHeader(page);
  const menus = nodesOf(header.content).filter(
    node => node.type === "core/menu"
  );
  // The boot seeded it before the site had a page: no links, never written.
  expect(menus).toHaveLength(1);
  expect(menus[0]?.props).toEqual({ samplesWhenEmpty: true });
  expect(
    nodesOf(header.content).some(node => node.type === "core/collection-loop")
  ).toBe(false);

  const id = await createPage(page.request, "Fresh");
  await openBuilder(page, id);
  const region = (await canvasRoot(page)).locator('[data-nx-region="header"]');
  await expect(region).toContainText("Contact us", { timeout: 30_000 });
  const tagged = region.locator("[data-nx-list-sample]");
  await expect(tagged).toHaveCount(1);
  await expect(tagged.locator("li")).toHaveText(["Page 1", "Page 2", "Page 3"]);
  // Grey, tagged "Sample" by the canvas, and the tag clear of every word.
  const look = await tagged.evaluate(list => {
    const tag = getComputedStyle(list, "::before");
    const top = list.getBoundingClientRect().top;
    const words = [...list.querySelectorAll("li")].map(
      item => item.getBoundingClientRect().top - top
    );
    return {
      opacity: Number(getComputedStyle(list.firstElementChild!).opacity),
      tag: tag.content,
      tagHeight: Number.parseFloat(tag.height),
      firstWord: Math.min(...words),
    };
  });
  expect(look.opacity).toBeLessThan(1);
  expect(look.tag).toBe('"Sample"');
  expect(look.firstWord).toBeGreaterThanOrEqual(look.tagHeight);
  // Samples, not the empty state of a Menu an author emptied.
  await expect(page.locator(".nx-menu-empty__plate")).toHaveCount(0);
  // The tag covers neither the site's name nor Contact us, on a laptop's
  // canvas and a phone's, light and dark.
  const devices = page.getByRole("radiogroup", { name: "Device" });
  for (const device of ["Desktop", "Mobile"] as const) {
    await devices
      .getByRole("radio", { name: new RegExp(`^${device}`) })
      .click();
    for (const scheme of ["light", "dark"] as const) {
      const dark = page.getByRole("button", { name: "Preview in dark mode" });
      if (
        ((await dark.getAttribute("aria-pressed")) === "true") !==
        (scheme === "dark")
      ) {
        await dark.click();
      }
      await expect(tagged.locator("li").first()).toBeVisible();
      const overlaps = await region.evaluate(header => {
        const list = header.querySelector("[data-nx-list-sample]")!;
        const box = list.getBoundingClientRect();
        const tag = getComputedStyle(list, "::before");
        const width = Number.parseFloat(tag.width);
        const height = Number.parseFloat(tag.height);
        const chip = {
          left: box.right - width,
          right: box.right,
          top: box.top,
          bottom: box.top + height,
        };
        return [...header.querySelectorAll('a[href="/"], a[href="/contact"]')]
          .map(link => link.getBoundingClientRect())
          .filter(
            rect =>
              rect.left < chip.right &&
              rect.right > chip.left &&
              rect.top < chip.bottom &&
              rect.bottom > chip.top
          ).length;
      });
      expect(overlaps, `${device}, ${scheme}`).toBe(0);
      await region.screenshot({
        path: test
          .info()
          .outputPath(`builder-starter-${device.toLowerCase()}-${scheme}.png`),
      });
    }
  }

  // The published page: the name and Contact us, and no menu.
  const published = await page.request.get(`/fresh-${STAMP}`);
  expect(published.ok()).toBe(true);
  const html = await published.text();
  const drawn =
    /<header data-nextly-region="header">[\s\S]*?<\/header><\/div><\/header>/.exec(
      html
    )?.[0];
  expect(drawn).toBeDefined();
  expect(drawn).toContain("Contact us");
  expect(drawn).not.toContain("<nav");
  expect(drawn).not.toContain("Page 1");
  expect(drawn).not.toContain("Sample");
});

test("a starter Menu whose links were added and removed shows No links yet after a save and a reload, not samples", async ({
  page,
}) => {
  // The starter's Menu as the seed stores it, on a page of its own, so the
  // site's starter is left untouched for the other specs.
  const id = await createPage(page.request, "Round trip", {
    status: "draft",
    nodes: [
      {
        id: "menu",
        type: "core/menu",
        version: 1,
        props: { samplesWhenEmpty: true },
      },
    ],
  });
  await openBuilder(page, id);
  // This page's Menu only: the site's own starter header above it draws
  // its samples too.
  const root = (await canvasRoot(page)).locator('[data-nx-node="menu"]');
  await expect(root.locator("[data-nx-list-sample] li")).toHaveCount(3, {
    timeout: 30_000,
  });

  await clickBlock(page, "menu");
  await page.getByRole("tab", { name: "Content" }).click();
  const links = page.locator('[data-content-control="menu-links"]');
  await links.getByRole("button", { name: "Add link" }).click();
  const search = page.getByRole("combobox", { name: /Search pages or paste/ });
  await search.fill("https://example.com/round-trip");
  await search.press("Enter");
  await expect(links.getByRole("button", { name: /^Move / })).toHaveCount(1);
  await expect(root.locator("[data-nx-list-sample]")).toHaveCount(0);

  await page
    .getByRole("button", {
      name: "More actions for https://example.com/round-trip",
    })
    .click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(links.getByRole("button", { name: /^Move / })).toHaveCount(0);
  const plate = page.locator(".nx-menu-empty__plate");
  await expect(plate).toContainText("No links yet");
  await expect(root.locator("[data-nx-list-sample]")).toHaveCount(0);

  await pressSave(page);
  // As saved: the list written, empty, beside the starter's ask for samples.
  await expect
    .poll(async () => {
      const nodes = await storedPageNodes(
        page.request,
        `${API}/collections/pages/entries`,
        id
      );
      return nodes.find(node => node.type === "core/menu")?.props;
    })
    .toEqual({ samplesWhenEmpty: true, links: [] });

  await page.reload();
  await expect(page.locator(".nx-menu-empty__plate")).toContainText(
    "No links yet",
    { timeout: 60_000 }
  );
  await expect(
    (await canvasRoot(page)).locator(
      '[data-nx-node="menu"] [data-nx-list-sample]'
    )
  ).toHaveCount(0);

  // Published as stored: still no menu on the page a visitor reads.
  const published = await page.request.patch(
    `${API}/collections/pages/entries/${id}`,
    { data: { status: "published", _overwrite: true } }
  );
  expect(published.ok(), await published.text()).toBe(true);
  const live = await page.request.get(`/round-trip-${STAMP}`);
  expect(live.ok(), `the published page: ${live.status()}`).toBe(true);
  const html = await live.text();
  // CONTROL: the page drew, inside the site's header.
  expect(html).toContain('data-nextly-region="header"');
  expect(html).not.toContain("data-nx-menu");
  expect(html).not.toContain("Page 1");
});

const TITLES = ["Home", "About", "Work"] as const;

let menuCheck: string | undefined;

/**
 * A published page whose header is the site's starter header with its Menu
 * holding three pages by reference, as the seed makes it for a site that
 * has them, and the page's path.
 */
async function menuCheckPath(page: Page): Promise<string> {
  if (menuCheck !== undefined) return menuCheck;
  const titles = TITLES;
  const pageIds: string[] = [];
  for (const title of titles) {
    pageIds.push(await createPage(page.request, title));
  }
  // The starter header as the seed stored it on this site, with its Menu
  // holding the three pages by reference, as the seed makes it for a site
  // that has them.
  const starter = await starterHeader(page);
  const content = JSON.parse(
    JSON.stringify(starter.content),
    (_key, value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      (value as Row).type === "core/menu"
        ? {
            ...(value as Row),
            props: {
              links: pageIds.map((entryId, index) => ({
                id: `starter-header-menu-${String(index + 1)}`,
                entryCollection: "pages",
                entryId,
              })),
            },
          }
        : value
  ) as unknown;
  const header = await idOf(
    await page.request.post(`${API}/collections/components/entries`, {
      data: {
        title: `Starter with pages ${STAMP}`,
        slug: `starter-with-pages-${STAMP}`,
        area: "header",
        content,
        status: "published",
      },
    }),
    "creating the header"
  );
  const set = await idOf(
    await page.request.post(`${API}/collections/layouts/entries`, {
      data: {
        title: `Starter menu ${STAMP}`,
        slug: `starter-menu-${STAMP}`,
        areas: [{ area: "header", component: header }],
        status: "published",
      },
    }),
    "creating the set"
  );
  await createPage(page.request, "Menu check", { layout: set });
  const path = `/menu-check-${STAMP}`;
  menuCheck = path;
  return path;
}

test("the starter header with three pages, on a published page with JavaScript off: its links in a row on a laptop", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const path = await menuCheckPath(page);
  const titles = TITLES;
  for (const colorScheme of ["light", "dark"] as const) {
    // A laptop: the links in a row, no ☰.
    const wide = await visitor(browser, baseURL, {
      width: 1440,
      colorScheme,
      script: false,
    });
    await wide.goto(path);
    const wideNav = siteHeader(wide).getByRole("navigation", {
      name: "Main menu",
    });
    for (const title of titles) {
      await expect(
        wideNav.getByRole("link", { name: `${title} ${STAMP}` })
      ).toBeVisible();
    }
    await expect(
      wideNav.getByRole("button", { name: "Menu", exact: true })
    ).toBeHidden();
    await expect(
      siteHeader(wide).getByRole("link", { name: "Contact us" })
    ).toBeVisible();
    await siteHeader(wide).screenshot({
      path: test.info().outputPath(`starter-menu-1440-${colorScheme}.png`),
    });
    if (colorScheme === "light") {
      // The header exactly as the site serves it, kept beside the shots.
      const html = await (await wide.request.get(path)).text();
      await test.info().attach("published-header.html", {
        contentType: "text/html",
        body:
          /<header data-nextly-region="header">[\s\S]*?<\/header><\/div><\/header>/.exec(
            html
          )?.[0] ?? "",
      });
    }
    await wide.context().close();
  }
});

test("the starter header with three pages, on a published page with JavaScript off: ☰ Menu on a phone opens its links", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const path = await menuCheckPath(page);
  const titles = TITLES;
  for (const colorScheme of ["light", "dark"] as const) {
    // A phone: ☰ Menu in place of the links, opening them as a panel.
    const narrow = await visitor(browser, baseURL, {
      width: 390,
      colorScheme,
      script: false,
    });
    await narrow.goto(path);
    const nav = siteHeader(narrow).getByRole("navigation", {
      name: "Main menu",
    });
    const menuButton = nav.getByRole("button", { name: "Menu", exact: true });
    await expect(menuButton).toBeVisible();
    await expect(nav.getByRole("link", { name: `Home ${STAMP}` })).toBeHidden();
    // Nothing runs off the side of the screen.
    expect(
      await narrow.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
    ).toBeLessThanOrEqual(0);
    await siteHeader(narrow).screenshot({
      path: test
        .info()
        .outputPath(`starter-menu-390-${colorScheme}-closed.png`),
    });
    await menuButton.click();
    for (const title of titles) {
      await expect(
        nav.getByRole("link", { name: `${title} ${STAMP}` })
      ).toBeVisible();
    }
    await expect(nav.getByRole("button", { name: "Close menu" })).toBeVisible();
    await narrow.screenshot({
      path: test.info().outputPath(`starter-menu-390-${colorScheme}-open.png`),
    });
    await narrow.context().close();
  }
});
