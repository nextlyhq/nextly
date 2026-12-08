/**
 * A site with one header & footer, in a real browser on the dev server: the
 * Pages panel's "Site header" and "Site footer" rows, the footer opened
 * selected, and "Use a different header on this page", which makes the page
 * its own header & footer, edits its header in place, is taken back by Undo
 * before a Save, and after a Save is the page's alone.
 *
 * The suite's database holds the header & footers other specs made, so the
 * one-header site is drawn by answering the browser's header & footer reads
 * with the site default and what this file made only. Every write goes to
 * the real server: the new header & footer, its copied header, the Undo's
 * deletes and the page's Save.
 *
 * @module builder-one-header-site.spec
 */
import { expect, type Page, type Route } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { includingHidden, test } from "./support/test";

// Reads the site default and compares other pages' choices with it.
test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;

/** A run's own stamp, so what a test looks for is its own. */
const stamp = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The header & footers this file made, which the reads keep. */
const made = new Set<string>();

interface ChoicesAnswer {
  items: { id: string }[];
  meta: { defaultLayout: string | null; more: boolean; matched: string[] };
}

/**
 * Answer the header & footer choices reads as a one-header site: the site
 * default and what this file made, nothing past them.
 */
async function asOneHeaderSite(page: Page): Promise<void> {
  await page.route(`**${PLUGIN}/layouts/choices**`, async (route: Route) => {
    try {
      const answer = await route.fetch();
      const body = (await answer.json()) as ChoicesAnswer;
      const keep = (id: string) =>
        id === body.meta.defaultLayout || made.has(id);
      body.items = body.items.filter(item => keep(item.id));
      body.meta.more = false;
      body.meta.matched = body.meta.matched.filter(keep);
      await route.fulfill({ response: answer, json: body });
    } catch {
      // A read the page left before it answered: nothing to answer.
      await route.abort().catch(() => undefined);
    }
  });
  page.on("response", response => {
    if (
      response.url().endsWith("/layouts/new") &&
      response.request().method() === "POST" &&
      response.ok()
    ) {
      void response
        .json()
        .then((body: { item?: { id?: string } }) => {
          if (typeof body.item?.id === "string") made.add(body.item.id);
        })
        .catch(() => undefined);
    }
  });
}

/** The item an API write answered. */
async function idOf(
  answer: Awaited<ReturnType<Page["request"]["post"]>>,
  what: string
): Promise<string> {
  expect(
    answer.ok(),
    `${what}: ${answer.status()} ${await answer.text()}`
  ).toBe(true);
  const id = ((await answer.json()) as { item?: { id?: unknown } }).item?.id;
  if (typeof id !== "string") throw new Error(`${what} answered no id`);
  return id;
}

/** A published page following the site default. */
async function makePage(page: Page, title: string): Promise<string> {
  return idOf(
    await page.request.post(`${API}/collections/pages/entries`, {
      data: {
        title,
        slug: `one-header-${stamp()}`,
        status: "published",
        content: { formatVersion: 1, kind: "page", nodes: [] },
      },
    }),
    `creating ${title}`
  );
}

/** What a stored row is, as saved. */
async function stored(
  page: Page,
  collection: string,
  id: string
): Promise<Record<string, unknown> | null> {
  const answer = await page.request.get(
    `${API}/collections/${collection}/entries/${id}?depth=0&draft=true`
  );
  if (answer.status() === 404) return null;
  expect(answer.ok(), `reading ${collection} ${id}`).toBe(true);
  const body = (await answer.json()) as {
    item?: Record<string, unknown>;
  } & Record<string, unknown>;
  return body.item ?? body;
}

/** The id a stored relation names. */
function idIn(value: unknown): string | null {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "object" && value !== null && "id" in value) {
    return String((value as { id: unknown }).id);
  }
  return null;
}

async function siteDefault(page: Page): Promise<string> {
  const settings = (await (
    await page.request.get(`${PLUGIN}/site/settings`)
  ).json()) as { defaultLayout: string | null };
  if (settings.defaultLayout === null) throw new Error("no site default");
  return settings.defaultLayout;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

async function openPagesPanel(page: Page): Promise<void> {
  const item = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Pages" });
  if ((await item.getAttribute("aria-pressed")) !== "true") await item.click();
  await expect(
    page.getByRole("button", { name: /^Header & footer, \d+$/ })
  ).toBeVisible();
}

/** The page's own "Header & footer" menu, in the right panel. */
function pageMenu(page: Page) {
  return page
    .getByRole("complementary")
    .getByRole("combobox", { name: "Header & footer" });
}

/** The open menu's option by its bold name. */
function option(page: Page, name: string) {
  return page.getByRole("option").filter({
    has: page.locator('[data-slot="hf-name"]').getByText(name, { exact: true }),
  });
}

const bar = (page: Page) => page.locator(".nx-region-bar");

test.describe("a site with one header & footer", () => {
  test.describe.configure({ timeout: 240_000 });

  test.beforeEach(async ({ page }) => {
    await asOneHeaderSite(page);
  });

  test("shows Site header and Site footer, and opens the footer selected", async ({
    page,
  }) => {
    await gotoAdmin(page, "/");
    const id = await makePage(page, `One header ${stamp()}`);
    await openBuilder(page, id);
    await openPagesPanel(page);
    const group = page.getByRole("list", { name: "Header & footer" });
    await expect(
      group.getByRole("link", { name: /^Site header/ })
    ).toContainText(/Used on (at least )?\d+ pages?/);
    await expect(
      page.getByRole("list", { name: "Headers & footers" })
    ).toHaveCount(0);
    await expect(
      includingHidden(page).getByText("New header & footer")
    ).toHaveCount(0);

    await group.getByRole("link", { name: /^Site footer/ }).click();
    await expect(page).toHaveURL(/\/in-builder\?.*part=footer/);
    await expect(
      page
        .getByRole("complementary")
        .getByRole("region", { name: "Site footer" })
    ).toBeVisible({ timeout: 60_000 });
  });

  test("a different header for one page: edited in place, taken back by Undo, then kept by Save", async ({
    page,
  }) => {
    await gotoAdmin(page, "/");
    const run = stamp();
    const title = `Pricing ${run}`;
    const pricing = await makePage(page, title);
    const other = await makePage(page, `Other ${run}`);
    const defaultId = await siteDefault(page);
    const defaultBefore = await stored(page, "layouts", defaultId);

    await openBuilder(page, pricing);
    await pageMenu(page).click();
    await expect(
      page.getByRole("option").locator('[data-slot="hf-name"]')
    ).toHaveText([
      "Site header & footer",
      "None",
      "Use a different header on this page",
    ]);

    // Made, chosen, and its header edited in place.
    await option(page, "Use a different header on this page").click();
    // Named for the page, and reaching it alone, though no saved page names
    // it yet. The suite's database holds what other specs made, where a
    // bounded read can stop and say the count as a floor ("at least").
    await expect(bar(page)).toContainText(
      new RegExp(
        `Editing the ${title} header · changes show on (at least )?1 page`
      ),
      { timeout: 60_000 }
    );
    await expect(pageMenu(page).locator('[data-slot="hf-name"]')).toHaveText(
      `Header & footer: ${title}`
    );
    const first = [...made].at(-1);
    expect(first).toBeDefined();
    await openPagesPanel(page);
    await expect(
      page.getByRole("list", { name: "Headers & footers" })
    ).toContainText(`Header & footer: ${title}`);

    // Undo before Save: Done first, then the choice and the set go.
    await bar(page).getByRole("button", { name: "Done" }).click();
    await expect(bar(page)).toHaveCount(0);
    // The notice's Undo: the top bar's is the blocks' own history.
    await page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "now has its own header" })
      .getByRole("button", { name: "Undo" })
      .click();
    // Done leaves the header selected, its card in the right panel in place
    // of the page's settings: a click on the ground around the page lets it
    // go, as an author does.
    const named = pageMenu(page).locator('[data-slot="hf-name"]');
    const headerCard = page
      .getByRole("complementary", { name: "Right panel" })
      .getByRole("region", { name: "Site header" });
    await expect(named.or(headerCard)).toBeVisible({ timeout: 30_000 });
    if (await headerCard.isVisible()) {
      const canvas = await page
        .getByRole("region", { name: "Canvas" })
        .boundingBox();
      if (canvas === null) throw new Error("[e2e] the canvas drew no box");
      await page.mouse.click(
        canvas.x + canvas.width / 2,
        canvas.y + canvas.height - 16
      );
    }
    await expect(named).toHaveText(
      "Site header & footer",
      { timeout: 30_000 }
    );
    await expect
      .poll(async () => stored(page, "layouts", first ?? ""))
      .toBeNull();

    // Again, and this time saved.
    await pageMenu(page).click();
    await option(page, "Use a different header on this page").click();
    await expect(bar(page)).toBeVisible({ timeout: 60_000 });
    const second = [...made].at(-1);
    expect(second).not.toBe(first);
    await bar(page).getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => idIn((await stored(page, "pages", pricing))?.layout))
      .toBe(second);

    // The other page and the site default are as they were.
    expect(idIn((await stored(page, "pages", other))?.layout)).toBeNull();
    const defaultAfter = await stored(page, "layouts", defaultId);
    expect(defaultAfter?.areas).toEqual(defaultBefore?.areas);
    expect(defaultAfter?.updatedAt).toEqual(defaultBefore?.updatedAt);
    const own = await stored(page, "layouts", second ?? "");
    const ownAreas = own?.areas as { area: string; component: unknown }[];
    const defaultAreas = defaultBefore?.areas as {
      area: string;
      component: unknown;
    }[];
    const part = (rows: typeof ownAreas, area: string) =>
      idIn(rows.find(row => row.area === area)?.component);
    expect(part(ownAreas, "footer")).toBe(part(defaultAreas, "footer"));
    expect(part(ownAreas, "header")).not.toBe(part(defaultAreas, "header"));
  });
});
