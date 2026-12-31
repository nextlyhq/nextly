/**
 * Page checks' accessibility items on a real page: a second main heading
 * when the site header already has one, a button that only says "Click
 * here", and an embed with no title, each listed under Accessibility, with
 * the header read before the page.
 *
 * Seeded through the admin API: a published header component holding a
 * Heading 1, made the site's default header with no footer, and a page with
 * its own Heading 1. The site's previous default header and footer are put
 * back.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-accessibility-checks.spec
 */
import { expect, type Page } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  component,
  NONE,
  partComponent,
  readSiteParts,
  setSiteParts,
  type SiteParts,
} from "./support/site-parts";
import { test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const SITE_TITLE = `Site title ${STAMP}`;

/** The site's defaults before this spec changed them, kept before the change. */
let previousDefault: SiteParts | undefined;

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

function heading(id: string, text: string, level: string) {
  return { id, type: "core/heading", version: 1, props: { text, level } };
}

async function seed(page: Page): Promise<string> {
  await gotoAdmin(page, "/");
  const api = page.request;
  const before = await readSiteParts(api);
  const header = await partComponent(api, {
    title: `Titled header ${STAMP}`,
    slug: `titled-header-${STAMP}`,
    area: "header",
    nodes: [heading("site-title", SITE_TITLE, "h1")],
  });
  previousDefault = before;
  // No footer, so the checks count only the header's and the page's own.
  await setSiteParts(page, { header: component(header), footer: NONE });
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Checked page ${STAMP}`,
        slug: `checked-page-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            heading("page-title", "Our services", "h1"),
            {
              id: "vague-button",
              type: "core/button",
              version: 1,
              props: { label: "Click here", href: "/services", type: "button" },
            },
            {
              id: "untitled-embed",
              type: "core/embed",
              version: 1,
              props: { src: "https://example.com/player", title: "" },
            },
          ],
        },
      },
    }),
    "creating the page"
  );
}

test.afterAll(async ({ browser }) => {
  if (previousDefault === undefined) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await setSiteParts(page, previousDefault);
  } finally {
    await page.close();
  }
});

test("lists a second main heading, a vague button and an untitled embed", async ({
  page,
}) => {
  const id = await seed(page);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(
    (await canvasRoot(page)).locator('[data-nx-region="header"]')
  ).toContainText(SITE_TITLE, { timeout: 30_000 });

  const chip = page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: /^(\d+ checks?|Checks)\b/ });
  // The header's Heading 1 is read first, so the page's is the second.
  await expect(chip).toHaveText("3 checks");
  await chip.click();
  const list = page.getByRole("dialog", { name: "Page checks" });
  await expect(list).toContainText("More than one main heading (H1)");
  await expect(list).toContainText("Button text doesn’t say where it goes");
  await expect(list).toContainText("Embed has no title");

  // Choosing the heading's item opens its Level, the setting that fixes it.
  await list
    .getByRole("button", { name: /More than one main heading \(H1\)/ })
    .click();
  await expect(
    page.locator(".nx-inspector").getByLabel("Level", { exact: true })
  ).toBeFocused();
});

test("lists text with too little contrast, and text over an image as not checked", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  const id = await idOf(
    await page.request.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Contrast page ${STAMP}`,
        slug: `contrast-page-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            heading("main", "Our work", "h1"),
            {
              id: "pale-text",
              type: "core/text",
              version: 1,
              props: { text: "Barely there" },
              styles: { base: { base: { color: "#e5e7eb" } } },
            },
            {
              id: "hero",
              type: "core/section",
              version: 1,
              props: { as: "section", contained: true },
              styles: {
                base: {
                  base: {
                    backgroundGradient: "linear-gradient(#1f2937, #f9fafb)",
                  },
                },
              },
              slots: {
                children: [
                  {
                    id: "over-picture",
                    type: "core/text",
                    version: 1,
                    props: { text: "Over the picture" },
                  },
                ],
              },
            },
          ],
        },
      },
    }),
    "creating the contrast page"
  );
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  await page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: /^(\d+ checks?|Checks)\b/ })
    .click();
  const list = page.getByRole("dialog", { name: "Page checks" });
  await expect(list).toContainText("Text contrast is too low: 1.2:1");
  await expect(list).toContainText(
    "Contrast not checked: text over an image or gradient"
  );
});
