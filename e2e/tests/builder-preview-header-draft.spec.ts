/**
 * Preview shows the header as the builder shows it: a header saved as a draft
 * appears around the page in "Preview this version", while the published page
 * keeps the published header. Pressed while the header is edited, Preview
 * saves the header's draft first (never publishing it) and opens the preview
 * with it, instead of a window that closes at once.
 *
 * A preview link changed by one character shows no draft header at all.
 *
 * Seeded through the admin API: a header and a footer component, a published
 * set made the site's default, and a page of its own per test. The site's
 * previous default is put back afterwards.
 *
 * @module tests/builder-preview-header-draft.spec
 */
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { block, canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { replaceWords } from "./support/rich-field";
import { storedWords } from "./support/stored-page";
import { test } from "./support/test";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteDefaultLayout],
  timeout: 240_000,
});

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const COMPONENTS = `${API}/collections/components/entries`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const BRAND = `Harbour ${STAMP}`;
const LINK = "Shop";
const BAR = /^Editing the site header · changes show on (at least )?\d+ pages?/;

interface Seeded {
  header: string;
  previousDefault: string | null;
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

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

async function component(
  api: APIRequestContext,
  slug: string,
  area: "header" | "footer",
  nodes: readonly object[]
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: slug,
        slug: `${slug}-${STAMP}`,
        area,
        content: { formatVersion: 1, kind: "component", nodes },
        status: "published",
      },
    }),
    `creating ${slug}`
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

/** The site's address, which a preview link is built on. */
async function useThisSite(page: Page, baseURL: string): Promise<void> {
  const saved = await page.request.patch(`${API}/general-settings`, {
    data: { siteUrl: baseURL },
  });
  expect(saved.ok(), `saving the site URL: ${saved.status()}`).toBe(true);
}

async function seed(page: Page): Promise<Seeded> {
  if (seeded !== undefined) return seeded;
  await gotoAdmin(page, "/");
  const api = page.request;
  const choices = (await (
    await api.get(`${PLUGIN}/layouts/choices`)
  ).json()) as { meta: { defaultLayout: string | null } };
  const header = await component(api, "preview-header", "header", [
    heading("brand", BRAND),
    {
      id: "shop",
      type: "core/button",
      version: 1,
      props: { label: LINK, href: "/shop" },
    },
  ]);
  const footer = await component(api, "preview-footer", "footer", [
    heading("legal", `Quay Ltd ${STAMP}`),
  ]);
  const set = await idOf(
    await api.post(`${API}/collections/layouts/entries`, {
      data: {
        title: `Preview ${STAMP}`,
        slug: `preview-${STAMP}`,
        areas: [
          { area: "header", component: header },
          { area: "footer", component: footer },
        ],
        status: "published",
      },
    }),
    "creating the set"
  );
  await makeDefault(page, set);
  seeded = { header, previousDefault: choices.meta.defaultLayout };
  return seeded;
}

/** A published page of its own, so no other test's editor holds its lock. */
async function pageFor(page: Page, slug: string): Promise<string> {
  await seed(page);
  return idOf(
    await page.request.post(`${API}/collections/pages/entries`, {
      data: {
        title: `${slug} ${STAMP}`,
        slug: `${slug}-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [heading("intro", "Welcome aboard")],
        },
        status: "published",
      },
    }),
    `creating ${slug}`
  );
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
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  // Drawn as published or as a draft an earlier test saved: only its
  // presence is fixed.
  await expect(await region(page)).toBeVisible({ timeout: 30_000 });
}

async function region(page: Page): Promise<Locator> {
  return (await canvasRoot(page)).locator('[data-nx-region="header"]');
}

function bar(page: Page): Locator {
  return page.locator(".nx-region-bar");
}

function topBar(page: Page): Locator {
  return page.locator('[data-topbar="end"]');
}

async function editHeader(page: Page): Promise<void> {
  await (await region(page)).click();
  await page
    .getByRole("complementary")
    .getByRole("region", { name: "Site header" })
    .getByRole("button", { name: "Edit header" })
    .click();
  await expect(bar(page)).toContainText(BAR);
}

/** The header's brand and its menu link, changed through the inspector. */
async function changeBrandAndLink(
  page: Page,
  brand: string,
  link: string
): Promise<void> {
  await clickBlock(page, "brand");
  const text = page.getByRole("complementary").getByRole("textbox", {
    name: "Text",
  });
  await replaceWords(text, brand);
  await text.press("Tab");
  await expect(await block(page, "brand")).toContainText(brand);
  await clickBlock(page, "shop");
  const label = page.getByRole("complementary").getByRole("textbox", {
    name: "Label",
    exact: true,
  });
  await label.fill(link);
  await label.press("Tab");
  await expect(await block(page, "shop")).toContainText(link);
}

/**
 * The tab a Preview opens, and the preview link it was sent through, which
 * carries the signed token in its query.
 */
async function previewFrom(
  context: BrowserContext,
  press: () => Promise<void>
): Promise<{ tab: Page; link: string }> {
  const links: string[] = [];
  const seen = (request: { url(): string }) => {
    if (new URL(request.url()).searchParams.has("token")) {
      links.push(request.url());
    }
  };
  context.on("request", seen);
  try {
    const [tab] = await Promise.all([context.waitForEvent("page"), press()]);
    await expect
      .poll(() => links.length, { timeout: 60_000 })
      .toBeGreaterThan(0);
    return { tab, link: links[0]! };
  } finally {
    context.off("request", seen);
  }
}

/** The header's brand words, as published and as its latest saved draft. */
async function headerTexts(
  api: APIRequestContext,
  id: string
): Promise<{ live: string; draft: string }> {
  const textOf = async (query: string) => {
    const response = await api.get(`${COMPONENTS}/${id}${query}`);
    expect(response.ok(), await response.text()).toBe(true);
    const body = (await response.json()) as {
      content?: { nodes?: { id?: string; props?: { text?: unknown } }[] };
    };
    return storedWords(
      body.content?.nodes?.find(node => node.id === "brand")?.props?.text
    );
  };
  return {
    live: await textOf(""),
    draft: await textOf("?status=all&draft=true"),
  };
}

/** The published page as a visitor with no session reads it. */
async function visitorHtml(
  playwright: {
    request: { newContext: (o: object) => Promise<APIRequestContext> };
  },
  baseURL: string,
  path: string
): Promise<string> {
  const visitor = await playwright.request.newContext({ baseURL });
  try {
    const live = await visitor.get(path, { timeout: 60_000 });
    expect(live.status()).toBe(200);
    return await live.text();
  } finally {
    await visitor.dispose();
  }
}

test("a saved header draft is in Preview this version, and only there", async ({
  page,
  context,
  browser,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL!;
  await useThisSite(page, baseURL);
  const id = await pageFor(page, "saved-draft");
  await openBuilder(page, id);

  // Change the logo's words and the menu link, save the header as a draft,
  // and finish editing it.
  const brand = `Lighthouse ${STAMP}`;
  const link = `Store ${STAMP}`;
  await editHeader(page);
  await changeBrandAndLink(page, brand, link);
  await page.getByRole("button", { name: "Save header" }).click();
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "The header is saved as a draft." })
  ).toBeVisible();
  await bar(page).getByRole("button", { name: "Done" }).click();
  await expect(bar(page)).toHaveCount(0);

  // Preview this version: the page inside the draft header.
  await topBar(page).getByRole("button", { name: "Preview options" }).click();
  const { tab, link: previewLink } = await previewFrom(context, () =>
    page.getByRole("menuitem", { name: /Preview this version/ }).click()
  );
  const header = tab.locator('[data-nextly-region="header"]');
  await expect(header).toContainText(brand, { timeout: 90_000 });
  await expect(header).toContainText(link);
  await expect(tab.getByText("Welcome aboard")).toBeVisible();
  await tab.close();

  // The draft is a draft: the live header is unchanged, and a visitor gets it.
  expect(await headerTexts(page.request, seeded!.header)).toEqual({
    live: BRAND,
    draft: brand,
  });
  const html = await visitorHtml(playwright, baseURL, `/saved-draft-${STAMP}`);
  expect(html).toContain(BRAND);
  expect(html).not.toContain(brand);

  // The preview's address changed by one character: no draft header.
  const forged = new URL(previewLink);
  const token = forged.searchParams.get("token")!;
  const last = token.at(-1) === "A" ? "B" : "A";
  forged.searchParams.set("token", `${token.slice(0, -1)}${last}`);
  const stranger = await browser.newContext({ baseURL });
  try {
    const opened = await stranger.request.get(forged.toString(), {
      maxRedirects: 0,
    });
    expect(opened.status()).toBe(404);
    const after = await stranger.request.get(`/saved-draft-${STAMP}`);
    expect(after.status()).toBe(200);
    const served = await after.text();
    expect(served).toContain(BRAND);
    expect(served).not.toContain(brand);
  } finally {
    await stranger.close();
  }
});

test("Preview pressed while the header is edited saves its draft first and opens with it", async ({
  page,
  context,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL!;
  await useThisSite(page, baseURL);
  const id = await pageFor(page, "while-editing");
  await openBuilder(page, id);

  const brand = `Beacon ${STAMP}`;
  await editHeader(page);
  await changeBrandAndLink(page, brand, `Market ${STAMP}`);

  // Pressed with the header's work unsaved: its draft is saved first, and
  // the preview opens with it rather than closing.
  const { tab } = await previewFrom(context, () =>
    topBar(page).getByRole("button", { name: "Preview", exact: true }).click()
  );
  await expect(tab.locator('[data-nextly-region="header"]')).toContainText(
    brand,
    { timeout: 90_000 }
  );
  expect(tab.isClosed()).toBe(false);
  await tab.close();

  // Saved as a draft, never published; still editing the header.
  expect(await headerTexts(page.request, seeded!.header)).toEqual({
    live: BRAND,
    draft: brand,
  });
  await expect(bar(page)).toContainText(BAR);
  const html = await visitorHtml(
    playwright,
    baseURL,
    `/while-editing-${STAMP}`
  );
  expect(html).toContain(BRAND);
  expect(html).not.toContain(brand);
  await bar(page).getByRole("button", { name: "Done" }).click();
  await expect(bar(page)).toHaveCount(0);
});
