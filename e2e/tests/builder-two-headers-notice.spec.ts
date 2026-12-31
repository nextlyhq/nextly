/**
 * A page that shows two headers: the site's header is drawn around it, and
 * it has a header block of its own too. The notice above the canvas says so,
 * with its three ways on, and a dismissal that holds for the page until its
 * own header block changes. The same for footers.
 *
 * Seeded through the admin API, as a copy of a real site's page that built
 * its own header and footer before the site had one: a header Section with
 * the site's navigation, the body, and a footer Section, drawn inside the
 * site's default header and footer, made for this spec. A second page places
 * a component marked "Use as: Header" instead. The site's previous default
 * header and footer are put back after.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-two-headers-notice.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import {
  block,
  canvasRoot,
  clickBlock,
  selection,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { replaceWords } from "./support/rich-field";
import {
  component as sitePart,
  partComponent,
  readSiteParts,
  setSiteParts,
  type SiteParts,
} from "./support/site-parts";
import { test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const SITE_HEADER = `Site header ${STAMP}`;
const HEADER_WORDS =
  "This page shows two headers: the site header and a header block on the page.";
const FOOTER_WORDS =
  "This page shows two footers: the site footer and a footer block on the page.";

interface Seeded {
  ownBlocks: string;
  placed: string;
}

let seeded: Seeded | undefined;
/**
 * The site's default header and footer before this spec made its own the
 * defaults, kept BEFORE the change, so a seed that fails part-way still puts
 * them back.
 */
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

function heading(id: string, text: string) {
  return { id, type: "core/heading", version: 1, props: { text, level: "h2" } };
}

function section(id: string, as: string, children: unknown[]) {
  return {
    id,
    type: "core/section",
    version: 1,
    props: { as, contained: true },
    slots: { children },
  };
}

/** The page as a site built it: its own header and footer around the body. */
function ownBlocksNodes(headerId: string) {
  return [
    section(headerId, "header", [heading(`${headerId}-nav`, "Home · Work")]),
    heading("body", "Page body"),
    section("own-footer", "footer", [heading("footer-text", "© Foursight")]),
  ];
}

async function component(
  api: APIRequestContext,
  name: string,
  area: "header" | "footer" | null
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: `${name} ${STAMP}`,
        slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
        ...(area === null ? {} : { area }),
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [heading(`${name}-text`, `${name} ${STAMP}`)],
        },
        status: "published",
      },
    }),
    `creating ${name}`
  );
}

async function pageEntry(
  api: APIRequestContext,
  name: string,
  nodes: unknown[]
): Promise<string> {
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `${name} ${STAMP}`,
        slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
        content: { formatVersion: 1, kind: "page", nodes },
      },
    }),
    `creating ${name}`
  );
}

async function seed(page: Page): Promise<Seeded> {
  if (seeded !== undefined) return seeded;
  await gotoAdmin(page, "/");
  const api = page.request;
  const before = await readSiteParts(api);
  const header = await partComponent(api, {
    title: `Site header ${STAMP}`,
    slug: `site-header-${STAMP}`,
    area: "header",
    nodes: [heading("h", SITE_HEADER)],
  });
  const footer = await partComponent(api, {
    title: `Site footer ${STAMP}`,
    slug: `site-footer-${STAMP}`,
    area: "footer",
    nodes: [heading("Site footer-text", `Site footer ${STAMP}`)],
  });
  previousDefault = before;
  await setSiteParts(page, {
    header: sitePart(header),
    footer: sitePart(footer),
  });
  const marked = await component(api, "Own header", "header");
  seeded = {
    ownBlocks: await pageEntry(api, "Own blocks", ownBlocksNodes("own-header")),
    placed: await pageEntry(api, "Placed header", [
      {
        id: "placed-header",
        type: "nextly/component-instance",
        version: 1,
        props: { componentId: marked },
      },
      heading("body", "Page body"),
    ]),
  };
  return seeded;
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

/** Open the builder on a page, with the site's header drawn on its canvas. */
async function openBuilder(page: Page, pageId: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
  await expect(
    (await canvasRoot(page)).locator('[data-nx-region="header"]')
  ).toContainText(SITE_HEADER, { timeout: 30_000 });
}

function notice(page: Page, area: "header" | "footer") {
  return page.locator(`[data-two-regions="${area}"]`);
}

test("says the page shows two headers and two footers", async ({ page }) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);

  await expect(notice(page, "header")).toContainText(HEADER_WORDS);
  await expect(notice(page, "footer")).toContainText(FOOTER_WORDS);
  await expect(notice(page, "header").getByRole("status")).toHaveText(
    HEADER_WORDS
  );
});

test("lists both in Page checks, and selects the page's own header from there", async ({
  page,
}) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);
  await page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: /^(\d+ checks?|Checks)\b/ })
    .click();
  const content = page
    .getByRole("dialog", { name: "Page checks" })
    .getByRole("region", { name: "Content and data" });
  // In the notice's own words, whether or not the notice is dismissed.
  await expect(content).toContainText("Two headers on this page");
  await expect(content).toContainText(HEADER_WORDS);
  await expect(content).toContainText("Two footers on this page");
  await content
    .getByRole("button", { name: /^Two headers on this page/ })
    .click();
  await expect.poll(() => selection(page)).toEqual(["own-header"]);
});

test("selects the page's own header block", async ({ page }) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);

  await notice(page, "header")
    .getByRole("button", { name: "Select the page's header" })
    .click();
  await expect.poll(() => selection(page)).toEqual(["own-header"]);
});

/** The page's Header or Footer row, in the right panel's Page settings. */
function partRow(page: Page, name: "Header" | "Footer") {
  return page
    .getByRole("complementary", { name: "Right panel" })
    .getByRole("region", { name: "Page settings" })
    .getByRole("combobox", { name, exact: true });
}

/** The notice's way to the page's own choice. */
async function changeInPageSettings(
  page: Page,
  area: "header" | "footer"
): Promise<void> {
  await notice(page, area)
    .getByRole("button", { name: "Change in Page settings" })
    .click();
}

test("goes to the page's header choice in the right panel, keeping what was being typed in a block", async ({
  page,
}) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);
  const words = `Typed and not left ${STAMP}`;

  await clickBlock(page, "body");
  await replaceWords(
    page
      .getByRole("complementary", { name: "Right panel" })
      .getByRole("textbox", { name: "Text", exact: true }),
    words
  );
  await changeInPageSettings(page, "header");

  // The page chooses its header in its own row, which the notice lands on.
  await expect(partRow(page, "Header")).toBeFocused();
  expect(await selection(page)).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(await block(page, "body")).toHaveText(words);
});

test("shows a hidden right panel first, and lands on the footer's row for the footer", async ({
  page,
}) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);
  const toggle = page.getByRole("button", { name: "Right panel", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await changeInPageSettings(page, "footer");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(partRow(page, "Footer")).toBeFocused();
});

test("points out a placed component used as the header", async ({ page }) => {
  const { placed } = await seed(page);
  await openBuilder(page, placed);

  await expect(notice(page, "header")).toContainText(HEADER_WORDS);
  await expect(notice(page, "footer")).toHaveCount(0);
});

test("a dismissal holds after a reload, and ends when the header block changes", async ({
  page,
}) => {
  const { ownBlocks } = await seed(page);
  await openBuilder(page, ownBlocks);

  await notice(page, "header").getByRole("button", { name: "Dismiss" }).click();
  await expect(notice(page, "header")).toHaveCount(0);
  // Only the header's notice: the footer's is its own.
  await expect(notice(page, "footer")).toContainText(FOOTER_WORDS);

  await page.reload();
  await openBuilder(page, ownBlocks);
  await expect(notice(page, "footer")).toContainText(FOOTER_WORDS);
  await expect(notice(page, "header")).toHaveCount(0);

  // The page's own header block replaced by another: the notice is back.
  // An update says which version it changes, or is refused as unversioned.
  const read = await page.request.get(
    `${API}/collections/pages/entries/${ownBlocks}?status=all`
  );
  expect(read.ok(), `read: ${read.status()}`).toBe(true);
  const stored = (await read.json()) as {
    _rev?: unknown;
    item?: { _rev?: unknown };
  };
  const changed = await page.request.patch(
    `${API}/collections/pages/entries/${ownBlocks}`,
    {
      data: {
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: ownBlocksNodes("new-header"),
        },
        _rev: stored.item?._rev ?? stored._rev,
      },
    }
  );
  expect(changed.ok(), `update: ${changed.status()}`).toBe(true);
  await openBuilder(page, ownBlocks);
  await expect(notice(page, "header")).toContainText(HEADER_WORDS);
});
