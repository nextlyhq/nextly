/**
 * A fresh site's starter header and footer: the site's default header and
 * footer the boot seeded, tagged as the starter on the canvas, and drawn
 * around a published page at a phone's width and a laptop's.
 *
 * The browser tests start on a fresh database, so the site's defaults are the
 * boot's own seed; the run's setup spends the first fill and puts the
 * starter back, so no spec's seeded header takes its place. Specs that change
 * the defaults hold the same lock and put the previous ones back, and none
 * edits the starter.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-starter-header-footer.spec
 */
import { expect, type Page } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { readSiteParts } from "./support/site-parts";
import { test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const TITLE = `Starter check ${STAMP}`;
const SLUG = `starter-check-${STAMP}`;

interface Choices {
  items: unknown[];
  meta: {
    defaultLayout: string | null;
    siteParts?: { defaultHeader: string | null; defaultFooter: string | null };
    regionComponents: Record<string, { untouchedStarter?: string }>;
  };
}

let pageId: string | undefined;

async function choices(page: Page): Promise<Choices> {
  const answer = await page.request.get(`${PLUGIN}/layouts/choices`);
  expect(answer.ok(), `choices: ${answer.status()}`).toBe(true);
  return (await answer.json()) as Choices;
}

/** A published page naming no header or footer, so it draws the site's. */
async function seedPage(page: Page): Promise<string> {
  if (pageId !== undefined) return pageId;
  await gotoAdmin(page, "/");
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: TITLE,
      slug: SLUG,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "body",
            type: "core/heading",
            version: 1,
            props: { text: "Page body", level: "h1" },
          },
        ],
      },
    },
  });
  expect(
    created.ok(),
    `page: ${created.status()} ${await created.text()}`
  ).toBe(true);
  pageId = ((await created.json()) as { item: { id: string } }).item.id;
  return pageId;
}

test("the site default header and footer on a fresh site are the untouched starter header and starter footer", async ({
  page,
}) => {
  await seedPage(page);
  const parts = await readSiteParts(page.request);
  expect(parts.header?.kind, "the site's default header").toBe("component");
  expect(parts.footer?.kind, "the site's default footer").toBe("component");
  const header = parts.header?.kind === "component" ? parts.header.id : "";
  const footer = parts.footer?.kind === "component" ? parts.footer.id : "";
  const { items, meta } = await choices(page);
  // No header & footer set is listed or the default: the site's own parts are.
  expect(items).toEqual([]);
  expect(meta.defaultLayout).toBeNull();
  expect(meta.siteParts?.defaultHeader).toBe(header);
  expect(meta.siteParts?.defaultFooter).toBe(footer);
  expect(meta.regionComponents[header]?.untouchedStarter).toBe("header");
  expect(meta.regionComponents[footer]?.untouchedStarter).toBe("footer");
});

test("tags the starter on the canvas, in the builder only", async ({
  page,
}) => {
  const id = await seedPage(page);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  const root = await canvasRoot(page);
  const header = root.locator('[data-nx-region="header"]');
  const footer = root.locator('[data-nx-region="footer"]');
  await expect(header).toContainText("Contact us", { timeout: 30_000 });
  await expect(footer).toContainText("Pages");
  // "©", the year and the name are three texts in a row, spaced by the row.
  await expect(footer).toContainText(
    new RegExp(`©\\s*${String(new Date().getFullYear())}`)
  );

  await expect(header).toHaveAccessibleName(
    "Starter header, from the site default"
  );
  await expect(footer).toHaveAccessibleName(
    "Starter footer, from the site default"
  );
  // The starter's tag, shown inside it while the pointer is on it.
  await header.hover();
  await expect(header.locator(".nx-canvas-region__tag")).toHaveText(
    "Starter header · edit or replace"
  );
  await expect(header.locator(".nx-canvas-region__tag")).toBeVisible();
  await footer.scrollIntoViewIfNeeded();
  await footer.hover();
  await expect(footer.locator(".nx-canvas-region__tag")).toHaveText(
    "Starter footer"
  );

  // The published page carries no builder tag.
  const published = await page.request.get(`/${SLUG}`);
  expect(published.ok()).toBe(true);
  const html = await published.text();
  expect(html).toContain("Contact us");
  expect(html).not.toContain("edit or replace");
});

for (const width of [375, 1280]) {
  test(`draws the starter around a published page at ${width}px: the name and Contact us, and no menu while the site had no pages`, async ({
    page,
  }) => {
    await seedPage(page);
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/${SLUG}`);
    const header = page.locator('header[data-nextly-region="header"]');
    await expect(
      header.getByRole("link", { name: "Contact us" })
    ).toHaveAttribute("href", "/contact");
    // The boot seeded the starter before the site had a page, so its Menu
    // holds no links and draws nothing: the site's name, then Contact us.
    const links = header.getByRole("link");
    await expect(links).toHaveCount(2);
    await expect(header.getByRole("navigation")).toHaveCount(0);
    // Nothing runs off the side of the screen.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const nameBox = await links.nth(0).boundingBox();
    const contact = links.nth(1);
    const contactBox = await contact.boundingBox();
    expect(nameBox !== null && contactBox !== null).toBe(true);
    // The rows the name and Contact us sit in wrap onto more lines.
    const wraps = await contact.evaluate(link => {
      const rows: string[] = [];
      for (let at = link.parentElement; at !== null; at = at.parentElement) {
        if (at.tagName === "HEADER") break;
        const style = getComputedStyle(at);
        if (style.display === "flex") rows.push(style.flexWrap);
      }
      return rows;
    });
    expect(wraps.length).toBeGreaterThan(0);
    expect(wraps.every(value => value === "wrap")).toBe(true);
    if (width === 1280 && nameBox !== null && contactBox !== null) {
      // On a laptop Contact us sits beside the name.
      expect(Math.abs(contactBox.y - nameBox.y)).toBeLessThan(nameBox.height);
    }
    await page.screenshot({
      path: test.info().outputPath(`starter-${width}-light.png`),
      fullPage: true,
    });
    // The site's dark values, where it follows the visitor's preference.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: test.info().outputPath(`starter-${width}-dark.png`),
      fullPage: true,
    });
  });
}
