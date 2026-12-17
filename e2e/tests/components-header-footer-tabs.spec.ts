/**
 * Headers and footers live in Components, in a browser: the Components list
 * has the tabs All, Headers, Footers and Other, each with its count; a tab
 * lists the components whose "Use as" it names, and Other those used
 * anywhere; and the site's default header is marked "Site default" there.
 *
 * Seeds its own header, footer and "Anywhere" component, named with one
 * stamp, and searches the list for it, so components other specs add
 * meanwhile change nothing it checks. Holds the site default's lock, since it
 * reads which header is the site's default; it changes nothing there.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/components-header-footer-tabs.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { partComponent, readSiteParts } from "./support/site-parts";
import { test } from "./support/test";

// Serial: the second case finds the header the first one made.
test.describe.configure({ mode: "serial", lock: [LOCK.siteDefaultLayout] });

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const HEADER = `Tabs header ${STAMP}`;
const FOOTER = `Tabs footer ${STAMP}`;
const ANYWHERE = `Tabs card ${STAMP}`;

/** One heading, as a component holds it. */
function heading(text: string): object[] {
  return [
    {
      id: "00000000-0000-4000-8000-0000000d7001",
      type: "core/heading",
      version: 1,
      props: { text, level: "h2" },
    },
  ];
}

/** The row of the list naming `title`. */
function row(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ hasText: title });
}

/** The tabs above the list. */
function tabs(page: Page): Locator {
  return page.getByRole("navigation", { name: "Components by use" });
}

/** Open the tab named `label`, and see it marked open. */
async function openTab(page: Page, label: string): Promise<void> {
  await tabs(page)
    .getByRole("link", { name: new RegExp(`^${label}(, \\d+)?$`) })
    .click();
  await expect(
    tabs(page).getByRole("link", { name: new RegExp(`^${label}(, \\d+)?$`) })
  ).toHaveAttribute("aria-current", "page");
}

/** This run's header, footer and "Anywhere" component, made through the API. */
async function seed(page: Page): Promise<void> {
  await gotoAdmin(page, "/");
  await partComponent(page.request, {
    title: HEADER,
    slug: `tabs-header-${STAMP}`,
    area: "header",
    nodes: heading(HEADER),
  });
  await partComponent(page.request, {
    title: FOOTER,
    slug: `tabs-footer-${STAMP}`,
    area: "footer",
    nodes: heading(FOOTER),
  });
  const created = await page.request.post(
    `${API}/collections/components/entries`,
    {
      data: {
        title: ANYWHERE,
        slug: `tabs-card-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: heading(ANYWHERE),
        },
        status: "published",
      },
    }
  );
  expect(created.ok(), await created.text()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("lists headers, footers and the rest under All, Headers, Footers and Other, each counted", async ({
  page,
}) => {
  await seed(page);
  await gotoAdmin(page, "/collections/components");
  for (const label of ["All", "Headers", "Footers", "Other"]) {
    await expect(
      tabs(page).getByRole("link", { name: new RegExp(`^${label}, \\d+$`) })
    ).toBeVisible();
  }
  await expect(
    tabs(page).getByRole("link", { name: /^All, \d+$/ })
  ).toHaveAttribute("aria-current", "page");
  await page.getByPlaceholder("Search Components...").fill(STAMP);
  for (const title of [HEADER, FOOTER, ANYWHERE]) {
    await expect(row(page, title)).toBeVisible();
  }

  const shown: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["Headers", HEADER, [FOOTER, ANYWHERE]],
    ["Footers", FOOTER, [HEADER, ANYWHERE]],
    ["Other", ANYWHERE, [HEADER, FOOTER]],
  ];
  for (const [label, listed, left] of shown) {
    await openTab(page, label);
    await expect(page).toHaveURL(/[?&]where=/);
    await page.getByPlaceholder("Search Components...").fill(STAMP);
    await expect(row(page, listed)).toBeVisible();
    for (const title of left) await expect(row(page, title)).toHaveCount(0);
  }

  // All again: the filter leaves the address, and every one is listed.
  await openTab(page, "All");
  await expect(page).not.toHaveURL(/[?&]where=/);
  await page.getByPlaceholder("Search Components...").fill(STAMP);
  for (const title of [HEADER, FOOTER, ANYWHERE]) {
    await expect(row(page, title)).toBeVisible();
  }
});

test("marks the site's default header Site default on the Headers tab", async ({
  page,
}) => {
  await gotoAdmin(page, "/collections/components");
  const parts = await readSiteParts(page.request);
  // The run's start chooses the site's default header (the starter's).
  expect(parts.header?.kind, "the site's default header").toBe("component");
  const id = parts.header?.kind === "component" ? parts.header.id : "";
  const read = await page.request.get(
    `${API}/collections/components/entries/${id}?status=all`
  );
  expect(read.ok(), await read.text()).toBe(true);
  const body = (await read.json()) as {
    title?: string;
    item?: { title?: string };
  };
  const title = body.item?.title ?? body.title ?? "";
  expect(title, "the default header's title").not.toBe("");

  await openTab(page, "Headers");
  await page.getByPlaceholder("Search Components...").fill(title);
  await expect(row(page, title).first()).toContainText("Site default");
  // This run's own header is not the site's default, and is not marked.
  await page.getByPlaceholder("Search Components...").fill(STAMP);
  await expect(row(page, HEADER)).toBeVisible();
  await expect(row(page, HEADER)).not.toContainText("Site default");
});
