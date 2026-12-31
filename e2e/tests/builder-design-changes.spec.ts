/**
 * Design changes wait for Publish: a change of a site variable shows in the
 * builder's "Publish design changes" and in Preview at once, while a visitor
 * keeps the published value; published from the list, it reaches the page.
 *
 * Seeded through the admin API, as the Design panel writes: one variable of
 * this run's own, published, and a published page of its own. The change is
 * written the way the panel saves it, a write of the `site-style` Single.
 *
 * @module tests/builder-design-changes.spec
 */
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { publishDesignChanges } from "./support/design-changes";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteStyle],
  timeout: 240_000,
});

const API = "/admin/api";
const SITE_STYLE = `${API}/singles/site-style`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const VARIABLE = `e2edc${STAMP}`;
const LABEL = `Run color ${STAMP}`;
const SLUG = `design-changes-${STAMP}`;
const PUBLISHED = "#112233";
const DRAFTED = "#445566";

/** The custom property the run's variable is written under, with a value. */
const written = (value: string) => `--site-${VARIABLE}:${value}`;

interface StoredSet {
  tokens: Record<string, unknown>[];
  [key: string]: unknown;
}

/** The site's stored variables, as the Single holds them. */
async function storedTokens(api: APIRequestContext): Promise<StoredSet> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  const set = (
    typeof raw === "string" ? JSON.parse(raw) : raw
  ) as StoredSet | null;
  return set ?? { tokens: [] };
}

/** Write the run's variable at `light`, as the Design panel saves it. */
async function writeVariable(
  api: APIRequestContext,
  light: string
): Promise<void> {
  const set = await storedTokens(api);
  const others = set.tokens.filter(token => token.id !== VARIABLE);
  const response = await api.patch(SITE_STYLE, {
    data: {
      tokens: {
        ...set,
        tokens: [
          ...others,
          {
            id: VARIABLE,
            name: `color.${VARIABLE}`,
            label: LABEL,
            kind: "color",
            values: { light },
          },
        ],
      },
      _overwrite: true,
    },
  });
  expect(
    response.ok(),
    `writing the variable: ${response.status()} ${await response.text()}`
  ).toBe(true);
}

/** The site's address, which a preview link is built on. */
async function useThisSite(page: Page, baseURL: string): Promise<void> {
  const saved = await page.request.patch(`${API}/general-settings`, {
    data: { siteUrl: baseURL },
  });
  expect(saved.ok(), `saving the site URL: ${saved.status()}`).toBe(true);
}

/** A published page of this run's own, answering its id. */
async function createPage(api: APIRequestContext): Promise<string> {
  const created = await api.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Design changes ${STAMP}`,
      slug: SLUG,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "intro",
            type: "core/heading",
            version: 1,
            props: { text: "Welcome aboard", level: "h2" },
          },
        ],
      },
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The published page as a visitor with no session is served it. */
async function visitorHtml(
  playwright: {
    request: { newContext: (o: object) => Promise<APIRequestContext> };
  },
  baseURL: string
): Promise<string> {
  const visitor = await playwright.request.newContext({ baseURL });
  try {
    const live = await visitor.get(`/${SLUG}`, { timeout: 60_000 });
    expect(live.status()).toBe(200);
    return await live.text();
  } finally {
    await visitor.dispose();
  }
}

/** The tab a Preview opens. */
async function previewFrom(
  context: BrowserContext,
  press: () => Promise<void>
): Promise<Page> {
  const [tab] = await Promise.all([context.waitForEvent("page"), press()]);
  return tab;
}

test.afterAll(async ({ playwright }, testInfo) => {
  // The run's variable taken out again, and that published, so no other
  // spec meets it.
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) return;
  const api = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    await countEveryPage(api);
    const set = await storedTokens(api);
    await api.patch(SITE_STYLE, {
      data: {
        tokens: {
          ...set,
          tokens: set.tokens.filter(token => token.id !== VARIABLE),
        },
        _overwrite: true,
      },
    });
    await publishDesignChanges(api);
  } finally {
    await api.dispose();
  }
});

test("a design change shows in the builder and in Preview, and reaches visitors once published", async ({
  page,
  context,
  playwright,
}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL!;
  await useThisSite(page, baseURL);
  await gotoAdmin(page, "/");
  // The run's variable, published, and a page of its own.
  await writeVariable(page.request, PUBLISHED);
  await publishDesignChanges(page.request);
  const id = await createPage(page.request);
  await expect
    .poll(async () => await visitorHtml(playwright, baseURL), {
      timeout: 60_000,
    })
    .toContain(written(PUBLISHED));

  // Changed as the Design panel saves it: it waits for Publish.
  await writeVariable(page.request, DRAFTED);
  const live = await visitorHtml(playwright, baseURL);
  expect(live).toContain(written(PUBLISHED));
  expect(live).not.toContain(written(DRAFTED));

  // The builder says so, with the change's old and new value.
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  const publishButton = page.getByRole("button", {
    name: /^Publish design changes · \d+$/,
  });
  await expect(publishButton).toBeVisible({ timeout: 30_000 });
  await publishButton.click();
  const row = page.locator(`[data-design-change="token:${VARIABLE}"]`);
  await expect(row).toContainText(LABEL);
  await expect(row).toContainText(PUBLISHED, { ignoreCase: true });
  await expect(row).toContainText(DRAFTED, { ignoreCase: true });
  await page.keyboard.press("Escape");

  // Preview draws the change; a visitor still does not get it.
  const tab = await previewFrom(context, () =>
    page
      .locator('[data-topbar="end"]')
      .getByRole("button", { name: "Preview", exact: true })
      .click()
  );
  await expect(tab.getByText("Welcome aboard")).toBeVisible({
    timeout: 90_000,
  });
  expect(await tab.content()).toContain(written(DRAFTED));
  await tab.close();
  expect(await visitorHtml(playwright, baseURL)).not.toContain(
    written(DRAFTED)
  );

  // Published from the list, it reaches the page.
  await publishButton.click();
  await page.getByRole("button", { name: /^Publish \d+ changes?$/ }).click();
  await expect(publishButton).toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(async () => await visitorHtml(playwright, baseURL), {
      timeout: 60_000,
    })
    .toContain(written(DRAFTED));
});
