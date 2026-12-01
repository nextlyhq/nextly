/**
 * A Sticky bar at the top of the site header holds at the top of the window
 * on the published page, with its Menu working there, on both public routes
 * (`/<page>`, read as the visitor, and `/site/<page>`, the cached posture):
 *
 * - 600px down the page the bar is still at the window's top;
 * - at 1440px its dropdown opens under its item, fully on screen;
 * - at 390px "☰" opens the panel right under the bar, fully on screen;
 * - the header is still the page's banner, holding the menu, in Chromium's
 *   own accessibility tree.
 *
 * Seeded through the admin API: the linked pages, a header whose bar is
 * Sticky, a set of its own placing it, and a long page using that set. It
 * holds the site default's lock: on a site whose default has no header yet,
 * the first header published fills it.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/site-header-sticky.spec
 */
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({
  mode: "serial",
  timeout: 240_000,
  lock: [LOCK.siteDefaultLayout],
});

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

const PAGES = {
  home: { title: `Home ${STAMP}`, slug: `home-${STAMP}` },
  services: { title: `Services ${STAMP}`, slug: `services-${STAMP}` },
  repairs: { title: `Repairs ${STAMP}`, slug: `repairs-${STAMP}` },
} as const;
const LONG = { title: `Long read ${STAMP}`, slug: `long-read-${STAMP}` };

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

let seeded = false;

async function seed(page: Page): Promise<void> {
  if (seeded) return;
  await gotoAdmin(page, "/");
  const api = page.request;
  const ids: Record<string, string> = {};
  for (const [key, linked] of Object.entries(PAGES)) {
    ids[key] = await createPage(api, linked);
  }
  const picked = (key: string) => ({
    id: key,
    entryCollection: "pages",
    entryId: ids[key]!,
  });
  const header = await idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: `Sticky header ${STAMP}`,
        slug: `sticky-header-${STAMP}`,
        area: "header",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "bar",
              type: "core/box",
              version: 1,
              props: { as: "div", contained: false },
              styles: {
                base: {
                  base: {
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: {
                      blockStart: "12px",
                      blockEnd: "12px",
                      inlineStart: "20px",
                      inlineEnd: "20px",
                    },
                    backgroundColor: "#ffffff",
                    color: "#111827",
                    position: {
                      type: "sticky",
                      inset: { blockStart: "0" },
                      zIndex: 10,
                    },
                  },
                },
              },
              slots: {
                children: [
                  {
                    id: "brand",
                    type: "core/text",
                    version: 1,
                    props: { text: `Harbour ${STAMP}` },
                  },
                  {
                    id: "menu",
                    type: "core/menu",
                    version: 1,
                    props: {
                      links: [
                        picked("home"),
                        {
                          ...picked("services"),
                          children: [picked("repairs")],
                        },
                      ],
                    },
                  },
                ],
              },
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
        title: `Sticky set ${STAMP}`,
        slug: `sticky-set-${STAMP}`,
        areas: [{ area: "header", component: header }],
        status: "published",
      },
    }),
    "creating the set"
  );
  await createPage(
    api,
    LONG,
    [
      {
        id: "long",
        type: "core/box",
        version: 1,
        props: { as: "div", contained: true },
        styles: { base: { base: { minHeight: "3000px" } } },
        slots: {
          children: [
            {
              id: "intro",
              type: "core/heading",
              version: 1,
              props: { text: `A long read ${STAMP}`, level: "h1" },
            },
          ],
        },
      },
    ],
    set
  );
  seeded = true;
}

/** A visitor's page, signed in to nothing, 600px down the long page. */
async function scrolledVisitor(
  browser: Browser,
  baseURL: string | undefined,
  width: number,
  path: string
): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    viewport: { width, height: 800 },
  });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "A long read"
  );
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600);
  return page;
}

/** The bar's box: the block the menu sits in. */
async function barBox(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector(
      'header[data-nextly-region="header"] nav'
    )?.parentElement;
    if (!bar) return null;
    const { top, bottom } = bar.getBoundingClientRect();
    return { top, bottom };
  });
}

for (const route of ["", "/site"] as const) {
  const path = `${route}/${LONG.slug}`;
  // The title names the route, never the stamped address: the runner's
  // processes each make their own stamp.
  const where = route === "" ? "/<page>" : "/site/<page>";

  test(`${where}: the Sticky bar holds at the top 600px down, with its dropdown`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await seed(page);
    const wide = await scrolledVisitor(browser, baseURL, 1440, path);
    const bar = await barBox(wide);
    expect(bar, "the bar is drawn").not.toBeNull();
    expect(Math.round(bar!.top)).toBe(0);
    const nav = wide.getByRole("navigation", { name: "Main menu" });
    const toggle = nav.getByRole("button", {
      name: `More in ${PAGES.services.title}`,
    });
    await expect(toggle).toBeInViewport();
    await toggle.click();
    const repairs = nav.getByRole("link", { name: PAGES.repairs.title });
    await expect(repairs).toBeInViewport();
    // Still 600px down: opening it moved nothing.
    expect(await wide.evaluate(() => window.scrollY)).toBe(600);

    // Chromium's own accessibility tree: the header is still the page's
    // banner, and the menu is inside it.
    const session = await wide.context().newCDPSession(wide);
    const { nodes } = (await session.send("Accessibility.getFullAXTree")) as {
      nodes: {
        nodeId: string;
        parentId?: string;
        ignored?: boolean;
        role?: { value?: string };
        name?: { value?: string };
      }[];
    };
    const byId = new Map(nodes.map(node => [node.nodeId, node]));
    expect(
      nodes.filter(node => !node.ignored && node.role?.value === "banner")
    ).toHaveLength(1);
    const menu = nodes.find(
      node =>
        !node.ignored &&
        node.role?.value === "navigation" &&
        node.name?.value === "Main menu"
    );
    expect(menu).toBeDefined();
    const above: string[] = [];
    for (let at = menu?.parentId; at !== undefined; ) {
      const node = byId.get(at);
      above.push(node?.role?.value ?? "");
      at = node?.parentId;
    }
    expect(above).toContain("banner");
    await wide.context().close();
  });

  test(`${where}: on a phone, "☰" in the held bar opens the panel right under it`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await seed(page);
    const phone = await scrolledVisitor(browser, baseURL, 390, path);
    const bar = await barBox(phone);
    expect(Math.round(bar!.top)).toBe(0);
    const nav = phone.getByRole("navigation", { name: "Main menu" });
    const menuButton = nav.getByRole("button", { name: "Menu", exact: true });
    await expect(menuButton).toBeInViewport();
    await menuButton.click();
    const panel = nav.locator("[data-nx-menu-panel]");
    await expect(panel).toBeVisible();
    await expect
      .poll(() => panel.evaluate(element => element.getAnimations().length))
      .toBe(0);
    const box = (await panel.boundingBox())!;
    expect(Math.abs(box.y - bar!.bottom)).toBeLessThanOrEqual(1);
    expect(box.y + box.height).toBeLessThanOrEqual(800.5);
    await expect(
      panel.getByRole("button", { name: "Close menu" })
    ).toBeInViewport();
    await expect(
      panel.getByRole("link", { name: PAGES.home.title })
    ).toBeInViewport();
    await phone.context().close();
  });
}
