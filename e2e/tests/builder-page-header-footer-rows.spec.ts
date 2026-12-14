/**
 * A page's own header and footer, chosen in the builder: Page settings shows
 * a Header and a Footer row, each "Site default" until changed; selecting
 * the header (or footer) on the canvas offers "Use another header on this
 * page" (or footer), which sets the same row. Saved, the choice is this
 * page's alone: another page keeps following the site.
 *
 * Seeded through the admin API: a header and a footer in a published set
 * made the site's default, a published Promo header marked "Use as:
 * Header", and two pages naming nothing. The site's previous default is put
 * back afterwards.
 *
 * @module tests/builder-page-header-footer-rows.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { canvasRoot, clearSelection, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteDefaultLayout],
  timeout: 120_000,
});

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const SITE_HEADER = `Site header ${STAMP}`;
const SITE_FOOTER = `Site footer ${STAMP}`;
const PROMO = `Promo ${STAMP}`;
const PROMO_TEXT = `Black Friday ${STAMP}`;

interface Seeded {
  readonly chooser: string;
  readonly other: string;
  readonly footerless: string;
  readonly previousDefault: string | null;
}

let seeded: Seeded | undefined;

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

function heading(id: string, text: string) {
  return { id, type: "core/heading", version: 1, props: { text, level: "h2" } };
}

async function component(
  api: APIRequestContext,
  title: string,
  text: string,
  area?: "header" | "footer"
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title,
        slug: title.toLowerCase().replaceAll(" ", "-"),
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [heading("h", text)],
        },
        status: "published",
        ...(area === undefined ? {} : { area }),
      },
    }),
    `creating ${title}`
  );
}

async function makeDefault(page: Page, id: string): Promise<void> {
  const csrf = (await (await page.request.get(`${API}/auth/csrf`)).json()) as {
    token: string;
  };
  const made = await page.request.post(`${PLUGIN}/layouts/${id}/make-default`, {
    headers: { "x-csrf-token": csrf.token, origin: new URL(page.url()).origin },
    data: {},
  });
  expect(made.ok(), `make-default: ${made.status()} ${await made.text()}`).toBe(
    true
  );
}

async function pageNamed(
  api: APIRequestContext,
  name: string
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `${name} ${STAMP}`,
        slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [heading("body", `${name} body`)],
        },
      },
    }),
    `creating ${name}`
  );
}

async function seed(page: Page): Promise<Seeded> {
  if (seeded !== undefined) return seeded;
  await gotoAdmin(page, "/");
  const api = page.request;
  const choices = (await (
    await api.get(`${PLUGIN}/layouts/choices`)
  ).json()) as { meta: { defaultLayout: string | null } };
  const header = await component(api, `Main header ${STAMP}`, SITE_HEADER);
  const footer = await component(api, `Main footer ${STAMP}`, SITE_FOOTER);
  await component(api, PROMO, PROMO_TEXT, "header");
  const set = await idOf(
    await api.post(`${API}/collections/layouts/entries`, {
      data: {
        title: `Rows ${STAMP}`,
        slug: `rows-${STAMP}`,
        areas: [
          { area: "header", component: header },
          { area: "footer", component: footer },
        ],
        status: "published",
      },
    }),
    "creating the set"
  );
  seeded = {
    chooser: await pageNamed(api, "Chooses its header"),
    other: await pageNamed(api, "Follows the site"),
    footerless: await pageNamed(api, "Drops its footer"),
    previousDefault: choices.meta.defaultLayout,
  };
  await makeDefault(page, set);
  return seeded;
}

test.afterAll(async ({ browser }) => {
  if (seeded?.previousDefault == null) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await makeDefault(page, seeded.previousDefault);
  } finally {
    await page.close();
  }
});

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(await region(page, "header")).toContainText(SITE_HEADER, {
    timeout: 30_000,
  });
}

async function region(page: Page, area: "header" | "footer") {
  return (await canvasRoot(page)).locator(`[data-nx-region="${area}"]`);
}

/** The right panel's Page settings, shown while nothing is selected. */
function pageSettings(page: Page): Locator {
  return page
    .getByRole("complementary", { name: "Right panel" })
    .getByRole("region", { name: "Page settings" });
}

function row(page: Page, name: "Header" | "Footer"): Locator {
  return pageSettings(page).getByRole("combobox", { name, exact: true });
}

/** The open menu's option by its bold name. */
function option(page: Page, name: string): Locator {
  return page.getByRole("option").filter({
    has: page.locator('[data-slot="hf-name"]').getByText(name, { exact: true }),
  });
}

/** A page's stored part choices, its draft included. */
async function storedParts(
  page: Page,
  id: string
): Promise<Record<string, unknown>> {
  const read = (await (
    await page.request.get(
      `${API}/collections/pages/entries/${id}?depth=0&draft=true&status=all`
    )
  ).json()) as { item?: Record<string, unknown> } & Record<string, unknown>;
  const stored = read.item ?? read;
  return {
    header: stored.header ?? null,
    noHeader: stored.noHeader === true,
    footer: stored.footer ?? null,
    noFooter: stored.noFooter === true,
  };
}

test("shows a Header and a Footer row in Page settings, each reading Site default", async ({
  page,
}) => {
  const { other } = await seed(page);
  await openBuilder(page, other);
  await clearSelection(page);
  for (const name of ["Header", "Footer"] as const) {
    await expect(row(page, name)).toContainText("Site default");
  }
  await row(page, "Header").click();
  await expect(option(page, "Site default")).toBeVisible();
  await expect(option(page, PROMO)).toBeVisible();
  await expect(option(page, "None")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("picks another header from the canvas: the Header row changes, and no other page does", async ({
  page,
}) => {
  const { chooser, other } = await seed(page);
  const before = await storedParts(page, other);
  await openBuilder(page, chooser);

  await (await region(page, "header")).click();
  const card = page
    .getByRole("complementary")
    .getByRole("region", { name: "Site header" });
  await expect(card.getByRole("button", { name: "Edit header" })).toBeVisible();
  await card
    .getByRole("button", { name: "Use another header on this page" })
    .click();
  await option(page, PROMO).click();

  // The canvas draws the Promo header at once, and the site's footer stays.
  await expect(await region(page, "header")).toContainText(PROMO_TEXT);
  await expect(await region(page, "footer")).toContainText(SITE_FOOTER);

  await clearSelection(page);
  await expect(row(page, "Header")).toContainText(PROMO);
  await expect(row(page, "Footer")).toContainText("Site default");

  await pressSave(page);
  await expect
    .poll(() => storedParts(page, chooser), { timeout: 15_000 })
    .toMatchObject({ noHeader: false, footer: null, noFooter: false });
  expect((await storedParts(page, chooser)).header).not.toBeNull();
  // Another page keeps following the site.
  expect(await storedParts(page, other)).toEqual(before);
  await openBuilder(page, other);
  await expect(await region(page, "header")).toContainText(SITE_HEADER);
});

test("takes the footer off one page from the canvas with None", async ({
  page,
}) => {
  const { footerless, other } = await seed(page);
  const before = await storedParts(page, other);
  await openBuilder(page, footerless);

  await (await region(page, "footer")).click();
  await page
    .getByRole("complementary")
    .getByRole("region", { name: "Site footer" })
    .getByRole("button", { name: "Use another footer on this page" })
    .click();
  await option(page, "None").click();

  await expect(await region(page, "footer")).toHaveCount(0);
  await expect(await region(page, "header")).toContainText(SITE_HEADER);
  await clearSelection(page);
  await expect(row(page, "Footer")).toContainText("None");
  await expect(row(page, "Header")).toContainText("Site default");

  await pressSave(page);
  await expect
    .poll(() => storedParts(page, footerless), { timeout: 15_000 })
    .toEqual({ header: null, noHeader: false, footer: null, noFooter: true });
  expect(await storedParts(page, other)).toEqual(before);
});
