/**
 * A site with one header & footer, in a real browser on the dev server: the
 * Pages panel's "Site header" and "Site footer" rows, and the footer opened
 * selected.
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
});
