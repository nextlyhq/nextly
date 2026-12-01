/**
 * The page holds still while the site's header draws, as the builder opens.
 *
 * The site's header links to its pages through a Collection list, which reads
 * the pages collection after the canvas first draws. Drawn at once, the header
 * was a line high until its links came, then grew by 150px or more, pushing
 * every block below it down after the author had seen them. The canvas now
 * keeps a header it has drawn whole before at that height while its links are
 * on their way.
 *
 * Here a header whose links are such a list, as starter headers stored
 * before the header held a Menu are, is made the site default's, and the
 * editor is opened once, so the header is drawn whole in this
 * browser, then opened again with the list's read held back, and the page's
 * first block is watched on every frame from the moment the editor opens:
 * from the first frame it is painted to after the header's links have come,
 * it never moves.
 *
 * @module tests/builder-header-holds-page-still.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { canvasRoot, structure } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// Changes the site's default header & footer set, and puts it back after.
test.describe.configure({ lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const PAGES = `${API}/collections/pages/entries`;
const HERO = "00000000-0000-4000-8000-0000000cb601";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** The default before this file changed it, put back at the end. */
let previousDefault: string | null | undefined;

/** A write to a plugin route, with the admin's CSRF token. */
async function pluginPost(
  page: Page,
  path: string,
  method: "post" | "patch" = "post",
  data: unknown = {}
) {
  const csrf = (await (await page.request.get(`${API}/auth/csrf`)).json()) as {
    token: string;
  };
  const written = await page.request[method](`${PLUGIN}${path}`, {
    headers: { "x-csrf-token": csrf.token, origin: new URL(page.url()).origin },
    data,
  });
  expect(
    written.ok(),
    `${path}: ${written.status()} ${await written.text()}`
  ).toBe(true);
}

/** A header whose links to the site's pages are a Collection list. */
const LIST_HEADER = {
  formatVersion: 1,
  kind: "component",
  nodes: [
    {
      id: "list-header",
      type: "core/section",
      version: 1,
      props: { as: "header", contained: true },
      slots: {
        children: [
          {
            id: "list-header-bar",
            type: "core/box",
            version: 1,
            props: { as: "div", contained: false },
            styles: {
              base: {
                base: {
                  display: "flex",
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "16px",
                },
              },
            },
            slots: {
              children: [
                {
                  id: "list-header-name",
                  type: "core/button",
                  version: 1,
                  props: { label: "Header still", href: "/" },
                },
                {
                  id: "list-header-pages",
                  type: "core/collection-loop",
                  version: 1,
                  props: {
                    collection: "pages",
                    sort: "createdAt",
                    limit: 5,
                    as: "div",
                    contained: false,
                  },
                  styles: {
                    base: {
                      base: {
                        display: "flex",
                        flexDirection: "row",
                        flexWrap: "wrap",
                        gap: "8px",
                      },
                    },
                  },
                  slots: {
                    children: [
                      {
                        id: "list-header-pages-link",
                        type: "core/button",
                        version: 1,
                        props: { label: "Page", entryCollection: "pages" },
                        bindings: {
                          label: {
                            $bind: "title",
                            source: "item",
                            fallback: "Page",
                          },
                          entryId: { $bind: "id", source: "item" },
                        },
                      },
                    ],
                  },
                },
                {
                  id: "list-header-contact",
                  type: "core/button",
                  version: 1,
                  props: { label: "Contact us", href: "/contact" },
                },
              ],
            },
          },
        ],
      },
    },
  ],
};

/**
 * The site's default made a set whose header links to the site's pages
 * through a Collection list, as starter headers stored before the header
 * held a Menu do. Made here, not taken from the site: other specs edit the
 * seeded starter header in place, and a new site's starter holds a Menu.
 */
async function listHeaderDefault(page: Page): Promise<void> {
  await gotoAdmin(page, "/");
  const choices = (await (
    await page.request.get(`${PLUGIN}/layouts/choices`)
  ).json()) as { meta: { defaultLayout: string | null } };
  previousDefault = choices.meta.defaultLayout;
  // The set is made the default BEFORE the header is published: a site's
  // first published header fills a seeded default that still holds its
  // untouched starter, and other specs read that starter.
  const set = await page.request.post(`${API}/collections/layouts/entries`, {
    data: {
      title: `Header still ${STAMP}`,
      slug: `header-still-${STAMP}`,
      areas: [],
      status: "published",
    },
  });
  expect(set.ok(), `creating the set: ${set.status()}`).toBe(true);
  const id = ((await set.json()) as { item: { id: string } }).item.id;
  await pluginPost(page, `/layouts/${id}/make-default`);
  const header = await page.request.post(
    `${API}/collections/components/entries`,
    {
      data: {
        title: `List header ${STAMP}`,
        slug: `list-header-${STAMP}`,
        area: "header",
        content: LIST_HEADER,
        status: "published",
      },
    }
  );
  expect(header.ok(), `creating the header: ${header.status()}`).toBe(true);
  const headerId = ((await header.json()) as { item: { id: string } }).item.id;
  await pluginPost(page, `/layouts/${id}/areas/header`, "patch", {
    component: headerId,
  });
}

test.afterAll(async ({ browser }) => {
  if (previousDefault === undefined || previousDefault === null) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await pluginPost(page, `/layouts/${previousDefault}/make-default`);
  } finally {
    await page.close();
  }
});

/** How long the header's list read is held back, in milliseconds. */
const READ_DELAY_MS = 1_200;

/** What the page records on each frame, in the canvas frame's coordinates. */
interface Sample {
  /** The first block's top, from the canvas root's top. */
  readonly top: number;
  /** How many buttons the header draws: its name, its pages, its contact. */
  readonly buttons: number;
  /** The header's height. */
  readonly header: number;
  /** When, in milliseconds since the editor's page started. */
  readonly at: number;
}

/** A page of two sections, the first under the site's header. */
async function createPage(request: APIRequestContext): Promise<string> {
  const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const section = (id: string, text: string) => ({
    id,
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true },
    styles: { base: { base: { minHeight: "220px" } } },
    slots: {
      children: [
        {
          id: `${id}-h`,
          type: "core/heading",
          version: 1,
          props: { text, level: "h2" },
        },
      ],
    },
  });
  const created = await request.post(PAGES, {
    data: {
      title: `Header still ${t}`,
      slug: `header-still-${t}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          section(HERO, "Welcome"),
          section("00000000-0000-4000-8000-0000000cb602", "Plans"),
        ],
      },
    },
  });
  expect(created.ok(), `creating the page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/**
 * Records, on every frame of the editor's window from before the canvas
 * exists, where the first block is whenever it is painted and how far the
 * header is drawn. Runs on each page the window loads.
 */
async function watchFrames(page: Page): Promise<void> {
  await page.addInitScript(hero => {
    if (window !== window.top) return;
    const samples: {
      top: number;
      buttons: number;
      header: number;
      at: number;
    }[] = [];
    Object.assign(window, { nxHeaderStill: samples });
    const sample = (): void => {
      for (const frame of document.querySelectorAll("iframe")) {
        const doc = frame.contentDocument;
        const root = doc?.querySelector(".nx-canvas");
        const block = root?.querySelector(`[data-nx-node="${hero}"]`);
        const view = doc?.defaultView;
        if (!root || !block || !view) continue;
        const box = block.getBoundingClientRect();
        if (box.height === 0) continue;
        if (view.getComputedStyle(block).visibility !== "visible") continue;
        const header = root.querySelector('[data-nx-region="header"]');
        samples.push({
          top: Math.round(box.top - root.getBoundingClientRect().top),
          buttons: header?.querySelectorAll(".nx-bt-core--button").length ?? 0,
          header: Math.round(header?.getBoundingClientRect().height ?? 0),
          at: Math.round(performance.now()),
        });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, HERO);
}

/**
 * Opens the builder on the page and waits until the header's page links have
 * come, then answers every frame recorded meanwhile.
 */
async function openAndWatch(page: Page, id: string): Promise<Sample[]> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(async () => (await structure(page)).length).toBe(4);
  // The header's page links have come: its name, its contact, and more.
  const header = (await canvasRoot(page)).locator('[data-nx-region="header"]');
  await expect
    .poll(() => header.locator(".nx-bt-core--button").count(), {
      timeout: 30_000,
    })
    .toBeGreaterThan(2);
  // A few more frames, for anything still to move after them.
  await page.waitForTimeout(500);
  return await page.evaluate(
    () => (window as unknown as { nxHeaderStill: Sample[] }).nxHeaderStill
  );
}

/** Each change on the way, for the report: when, the top, the header. */
function changesOf(samples: readonly Sample[]): Sample[] {
  return samples.filter(
    (sample, at) =>
      at === 0 ||
      sample.top !== samples[at - 1]?.top ||
      sample.buttons !== samples[at - 1]?.buttons
  );
}

test("a block below the site's header stays where it is first painted while the header's links arrive", async ({
  page,
}) => {
  // The first open of the builder compiles it, on a development server.
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await listHeaderDefault(page);
  const id = await createPage(page.request);
  // The header's list of pages answers late, as on a slow connection.
  await page.route("**/list-entries", async route => {
    try {
      await new Promise(resolve => setTimeout(resolve, READ_DELAY_MS));
      await route.continue();
    } catch {
      // The page closed while the read was held back.
    }
  });
  await watchFrames(page);

  // The first open: the header is drawn whole once in this browser.
  const first = await openAndWatch(page, id);
  await test.info().attach("first open, painted frames", {
    body: JSON.stringify(changesOf(first), null, 2),
    contentType: "application/json",
  });

  // Opened again, a new page load: its links are read afresh, and late.
  const samples = await openAndWatch(page, id);
  await test.info().attach("second open, painted frames", {
    body: JSON.stringify(changesOf(samples), null, 2),
    contentType: "application/json",
  });
  expect(samples.length, "frames with the block painted").toBeGreaterThan(0);
  expect(
    samples.some(sample => sample.buttons > 2),
    "a frame with the header's links drawn"
  ).toBe(true);
  // Painted before the links came, so the frames do cover their arrival.
  expect(
    samples[0]?.buttons,
    "the header's buttons on the first painted frame"
  ).toBeLessThanOrEqual(2);
  // Where it was first painted is where it stays.
  const tops = [...new Set(samples.map(sample => sample.top))];
  expect(tops, "the block's top on every painted frame").toEqual([
    samples[0]?.top,
  ]);
});
