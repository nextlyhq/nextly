/**
 * The first header an author publishes takes the starter's place as the
 * site's default header, once, and the builder says so: "<Name> now shows on
 * every page.", "Pages that chose a different header keep theirs." and
 * "Change in Header & footer", which opens the Pages panel. The site's default
 * footer stays the starter's. A second header published later changes nothing
 * and says nothing.
 *
 * It runs by itself, on a fresh database whose fill is still to come (every
 * other run spends the fill as it starts, `support/claim-first-fill`), so the
 * site's default header and footer are the boot's own seed, the untouched
 * starter ones. This spec holds the site default's lock, and puts the starter
 * back as the site's default header when it is done. The fill happens once per
 * site, so no later publish in the run fills the default again; and only
 * someone's publish fills, so the playground's own seeded header never does.
 *
 * Its run's dev server is started for it alone, so nothing has compiled the
 * builder before it: a component used nowhere in particular, which fills
 * nothing, is published in the builder first, under the hook's own limit.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-first-header-fills-default.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  component,
  readSiteParts,
  setSiteParts,
  type SiteParts,
} from "./support/site-parts";
import { fileAccount, test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const FIRST = `Acme header ${STAMP}`;
const SECOND = `Second header ${STAMP}`;
const ANYWHERE = `Anywhere component ${STAMP}`;

/**
 * The site's default header and footer as the boot seeded them, read before
 * this spec changed anything.
 */
let seeded: SiteParts | undefined;

/**
 * A draft component holding one heading, used as the header when `area` says
 * so, and otherwise "Anywhere": no area, so its publish fills nothing.
 */
async function draftComponent(
  api: APIRequestContext,
  title: string,
  area?: "header"
): Promise<string> {
  const created = await api.post(`${API}/collections/components/entries`, {
    data: {
      title,
      slug: title.toLowerCase().replace(/\s+/g, "-"),
      ...(area === undefined ? {} : { area }),
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "title",
            type: "core/heading",
            version: 1,
            props: { text: title, level: "h2" },
          },
        ],
      },
    },
  });
  expect(
    created.ok(),
    `creating ${title}: ${created.status()} ${await created.text()}`
  ).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function statusOf(api: APIRequestContext, id: string): Promise<unknown> {
  const read = await api.get(
    `${API}/collections/components/entries/${id}?status=all`
  );
  expect(read.ok(), `reading component ${id}`).toBe(true);
  const body = (await read.json()) as {
    item?: { status?: unknown };
    status?: unknown;
  };
  return body.item?.status ?? body.status;
}

/**
 * Open a component in the builder and publish it from the top bar, until the
 * builder has asked what the publish filled.
 */
async function publishInBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/components/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  const asked = page.waitForResponse(
    response =>
      response.url().includes("/default-layout/fill-notices") &&
      response.request().method() === "POST",
    { timeout: 30_000 }
  );
  await page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: "Publish", exact: true })
    .click();
  expect((await asked).ok(), "the builder asked what was filled").toBe(true);
  expect(await statusOf(page.request, id)).toBe("published");
}

const headline = (title: string) => `${title} now shows on every page.`;

// This run's dev server compiles each route on its first request, and no run
// before it on the server compiled the builder: the editor, its canvas's own
// page and the publish's routes. On a CI runner that compile took most of the
// first test's time, and the test ran out while the publish was still being
// answered, before the builder asked what it filled. So the builder is opened
// and a component published once here, under the hook's own limit, first.
// The component is used "Anywhere", which fills nothing, so the fill is still
// to come when the first test publishes its header.
test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const context = await browser.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    const page = await context.newPage();
    await gotoAdmin(page, "/");
    await publishInBuilder(page, await draftComponent(page.request, ANYWHERE));
  } finally {
    await context.close();
  }
});

test.afterAll(async ({ browser }) => {
  if (seeded === undefined) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    // The starter back as the site's default, as the boot seeded it.
    await setSiteParts(page, seeded);
  } finally {
    await page.close();
  }
});

test("the first header published in the builder takes the starter's place as the site's default header, and says so", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  seeded = await readSiteParts(page.request);
  const starterHeader =
    seeded.header?.kind === "component" ? seeded.header.id : undefined;
  expect(
    starterHeader,
    "the site's default header is the starter"
  ).toBeTruthy();
  expect(seeded.footer?.kind, "the site's default footer is the starter").toBe(
    "component"
  );

  const first = await draftComponent(page.request, FIRST, "header");
  await publishInBuilder(page, first);

  const toast = page
    .locator("[data-sonner-toast]")
    .filter({ hasText: headline(FIRST) });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(toast).toContainText(
    "Pages that chose a different header keep theirs."
  );
  const link = toast.getByRole("button", { name: "Change in Header & footer" });
  await expect(link).toBeVisible();

  // The header filled; the footer, which no publish filled, is the starter's.
  expect(await readSiteParts(page.request)).toEqual({
    header: component(first),
    footer: seeded.footer,
  });
  // The starter stays in Components, published.
  expect(await statusOf(page.request, starterHeader ?? "")).toBe("published");

  // In the builder, the link opens the Pages panel.
  await link.click();
  await expect(
    page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Pages" })
  ).toHaveAttribute("aria-pressed", "true");
});

test("a second header published later changes nothing and says nothing", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  const before = await readSiteParts(page.request);
  const second = await draftComponent(page.request, SECOND, "header");
  await publishInBuilder(page, second);
  // Asked and answered: nothing was waiting, so nothing is said.
  await expect(page.getByText(/now shows on every page\./)).toBeHidden();
  expect(await readSiteParts(page.request)).toEqual(before);
});
