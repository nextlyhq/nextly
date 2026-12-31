/**
 * Starter pages in a browser, from the playground's test starter
 * ("Welcome": a Heading in the brand colour, an empty Image and a Button):
 *
 * - an empty page's ready-made pages list it, its preview drawn in the
 *   site's own colours after the Primary colour is changed (the New page
 *   dialog asks only for a title and offers none);
 * - a page made from it through the New page route holds a copy of its
 *   blocks under new ids;
 * - an empty page in the builder starts from it once its ready-made pages
 *   are opened from the start area's one line, and one Undo empties the
 *   page again, the start area folded as before;
 * - made and opened with every other site out of reach, no image is broken
 *   and nothing is asked of another site.
 *
 * @module tests/builder-starter-pages.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.siteStyle] });

const ENTRIES = "/admin/api/collections/pages/entries";
const SITE_STYLE = "/admin/api/singles/site-style";

/** The playground's test starter, as `apps/playground/src/starter-pages.ts` writes it. */
const STARTER = {
  label: "Welcome",
  heading: "Welcome to our site",
  ids: ["welcome", "welcome-title", "welcome-image", "welcome-button"],
};

/** The Primary colour the site is changed to, and how a browser reads it. */
const CHANGED_PRIMARY = { value: "#c2185b", rgb: "rgb(194, 24, 91)" };

const PLUGIN = "/admin/api/plugins/@nextlyhq/plugin-page-builder";

/** Opens the builder on page `id`, and its start area's ready-made pages. */
async function openReadyMade(page: Page, id: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const area = page.locator(".nx-page-start");
  await area
    .getByRole("button", { name: /^Or start from a ready-made page \(\d+\)$/ })
    .click({ timeout: 60_000 });
  return area;
}

/** The site's stored variables, to put back once the suite is done. */
async function storedTokens(request: APIRequestContext): Promise<unknown> {
  const response = await request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  return ((body.item ?? body) as Record<string, unknown>).tokens ?? null;
}

async function writeTokens(
  request: APIRequestContext,
  tokens: unknown
): Promise<void> {
  // A variable's removal is refused until every page is counted.
  await countEveryPage(request);
  const written = await request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

/** One stored page by id, every status. */
async function storedById(
  request: APIRequestContext,
  id: string
): Promise<Record<string, unknown>> {
  const response = await request.get(`${ENTRIES}/${id}?status=all`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as Record<string, unknown> & {
    item?: Record<string, unknown>;
  };
  return body.item ?? body;
}

/** Every node id in a stored page body. */
function idsIn(content: unknown): string[] {
  const document = (
    typeof content === "string" ? JSON.parse(content) : content
  ) as { nodes?: unknown[] };
  const ids: string[] = [];
  const walk = (nodes: unknown[]) => {
    for (const node of nodes as {
      id: string;
      slots?: Record<string, unknown[]>;
    }[]) {
      ids.push(node.id);
      for (const children of Object.values(node.slots ?? {})) walk(children);
    }
  };
  walk(document.nodes ?? []);
  return ids;
}

/** An empty page, made through the entries API. */
async function emptyPage(request: APIRequestContext, title: string) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title,
      slug: `starter-${stamp}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes: [] },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The kinds of request a page's blocks load what they show by. */
const LOADED: ReadonlySet<string> = new Set(["image", "media", "document"]);

/**
 * Every request the page makes to another site is refused, as an offline
 * browser would refuse it, and those a page's blocks would show (a picture,
 * a video, an embedded frame) are recorded.
 */
async function cutOffOtherSites(page: Page, origin: string): Promise<string[]> {
  const asked: string[] = [];
  await page.context().route("**/*", async route => {
    try {
      const url = route.request().url();
      if (url.startsWith("data:") || url.startsWith("blob:")) {
        await route.continue();
        return;
      }
      if (new URL(url).origin === origin) {
        await route.continue();
        return;
      }
      // What a page draws from: a picture, a video, an embedded frame.
      if (LOADED.has(route.request().resourceType())) asked.push(url);
      await route.abort("internetdisconnected");
    } catch {
      // A page closed mid-request has nothing left to answer.
    }
  });
  return asked;
}

test.describe("starter pages", () => {
  let tokensBefore: unknown = null;

  test.beforeAll(async ({ request }) => {
    tokensBefore = await storedTokens(request);
  });

  test.afterAll(async ({ request }) => {
    await writeTokens(request, tokensBefore);
  });

  test("an empty page previews the starter in the site's changed colour, and a page made from it is a copy under new ids", async ({
    page,
  }) => {
    await writeTokens(page.request, {
      tokens: [
        {
          name: "color.primary",
          kind: "color",
          values: { light: CHANGED_PRIMARY.value },
        },
      ],
    });
    const area = await openReadyMade(
      page,
      await emptyPage(page.request, `Preview ${Date.now()}`)
    );
    // The preview is the starter's own blocks, drawn in the site's colour.
    const tile = area
      .locator(".nx-page-start__tile")
      .filter({ has: page.getByRole("button", { name: STARTER.label }) });
    const heading = tile
      .locator(".nx-page-start__tile-thumb")
      .getByText(STARTER.heading);
    await expect(heading).toBeAttached({ timeout: 30_000 });
    await expect(heading).toHaveCSS("color", CHANGED_PRIMARY.rgb);

    // Made through the New page route, which takes a starter by id.
    const csrf = (await (
      await page.request.get("/admin/api/auth/csrf")
    ).json()) as { token: string };
    const created = await page.request.post(`${PLUGIN}/pages`, {
      headers: {
        "x-csrf-token": csrf.token,
        origin: new URL(page.url()).origin,
      },
      data: {
        collection: "pages",
        title: `From a starter ${Date.now()}`,
        starter: "e2e-welcome",
      },
    });
    expect(
      created.ok(),
      `creating from the starter: ${created.status()} ${await created.text()}`
    ).toBe(true);
    const id = ((await created.json()) as { item: { id: string } }).item.id;

    // The body is the starter's blocks under new ids.
    const ids = idsIn((await storedById(page.request, id)).content);
    expect(ids).toHaveLength(STARTER.ids.length);
    for (const each of ids) expect(STARTER.ids).not.toContain(each);
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(
      (await canvasRoot(page)).getByText(STARTER.heading)
    ).toBeVisible({ timeout: 60_000 });
  });

  test("an empty page starts from the starter in the builder, and one Undo empties it", async ({
    page,
  }) => {
    const title = `Empty ${Date.now()}`;
    const id = await emptyPage(page.request, title);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const area = page.locator(".nx-page-start");
    // Folded behind one line: no starter tile until it is pressed.
    const line = area.getByRole("button", {
      name: /^Or start from a ready-made page \(\d+\)$/,
    });
    await expect(line).toBeVisible({ timeout: 60_000 });
    await expect(area.getByRole("button", { name: STARTER.label })).toHaveCount(
      0
    );
    await line.click();
    await expect(
      area.getByRole("button", { name: "Hide ready-made pages" })
    ).toHaveAttribute("aria-expanded", "true");
    await area.getByRole("button", { name: STARTER.label }).click();

    const canvas = await canvasRoot(page);
    await expect(canvas.getByText(STARTER.heading)).toBeVisible();
    await expect(area).toHaveCount(0);

    // One step: a single Undo, and the page is empty again.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(canvas.getByText(STARTER.heading)).toHaveCount(0);
    // Back, the start area opens folded again.
    await expect(
      page.locator(".nx-page-start").getByRole("button", {
        name: /^Or start from a ready-made page \(\d+\)$/,
      })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  test("with every other site out of reach, a page made from the starter shows no broken image and asks nothing of another site", async ({
    page,
  }) => {
    const id = await emptyPage(page.request, `Offline ${Date.now()}`);
    await gotoAdmin(page, "/collections/pages", "light");
    const asked = await cutOffOtherSites(page, new URL(page.url()).origin);
    const area = await openReadyMade(page, id);
    await area.getByRole("button", { name: STARTER.label }).click();
    const canvas = await canvasRoot(page);
    await expect(canvas.getByText(STARTER.heading)).toBeVisible({
      timeout: 60_000,
    });

    // The Image shows its empty state, never a broken picture.
    await expect(page.getByText("Add an image").first()).toBeVisible();
    const broken = await canvas
      .locator("img")
      .evaluateAll(
        images =>
          images.filter(
            image =>
              image instanceof HTMLImageElement &&
              image.complete &&
              image.naturalWidth === 0
          ).length
      );
    expect(broken).toBe(0);
    expect(asked).toEqual([]);
  });
});
