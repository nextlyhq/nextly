/**
 * The SEO section's Overview in a browser, from the plugin as it ships: the
 * playground registers it for this suite's server (`NEXTLY_PLAYGROUND_PLUGINS=
 * seo`, set by `e2e/playwright.config.ts`).
 *
 * First-time setup ends on the Overview, and the SEO item in the rail opens
 * it afterwards; the setup checklist stays hidden across a reload once hidden
 * and comes back when shown; each severity count links to Problems narrowed
 * to it, and the Problems menu item's badge is the errors and warnings the
 * Overview counts; an address not found is offered as a redirect from that
 * address, and the redirect it opens is saved from it; a connection's name
 * keeps its words whole beside a long standing.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { ok } from "./support/releases-api";
import { test } from "./support/test";

// The dashboard SEO spec counts the problem list before and after it writes
// its own pages, so the settings and pages written here must not land in
// between.
test.describe.configure({ lock: [LOCK.dashboard], mode: "serial" });

const API = "/admin/api";
const SEO_API = `${API}/plugins/@nextlyhq/plugin-seo`;
const SETTINGS_API = `${API}/singles/seo-settings`;
const SECTION = "/plugins/nextlyhq-plugin-seo";

/** A suffix that keeps this run's addresses apart from a retry's. */
const run = Date.now().toString(36);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
});

/** Saves `data` into the SEO settings, as a person with every permission. */
async function settle(page: Page, data: Record<string, unknown>) {
  await ok(
    await page.request.patch(SETTINGS_API, {
      data: { ...data, _overwrite: true },
    })
  );
}

/** The number on the Overview's line named `name` in the region `region`. */
async function countOn(page: Page, region: string, name: string) {
  const line = page
    .getByRole("region", { name: region })
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(line).toBeVisible();
  return Number((await line.innerText()).replace(/\D+/g, ""));
}

test("first-time setup ends on the Overview, which the SEO item opens after", async ({
  page,
}) => {
  await settle(page, { setupStep: 0, setupDismissed: false });

  // The first visit to the section is asked the three questions first.
  await gotoAdmin(page, `${SECTION}/overview`);
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Set up SEO" })
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${SECTION}/settings$`));
  await dialog.getByLabel("Site name").fill("Playground");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(
    dialog.getByRole("heading", { name: "What kind of site is this?" })
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: "Finish" }).click();
  await expect(
    dialog.getByRole("heading", { name: "You're set up" })
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Go to the overview" }).click();

  await expect(page).toHaveURL(new RegExp(`${SECTION}/overview$`));
  await expect(
    page.getByRole("heading", { level: 1, name: "Overview" })
  ).toBeVisible();

  // Opened again from the rail, the section lands on its Overview.
  await gotoAdmin(page, "/");
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "SEO", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`${SECTION}/overview$`));
  await expect(
    page.getByRole("region", { name: "Search health" })
  ).toBeVisible();
});

test("a hidden checklist stays hidden after a reload, until shown again", async ({
  page,
}) => {
  await settle(page, { setupStep: 3 });
  await gotoAdmin(page, `${SECTION}/overview`);
  const setup = page.getByRole("region", { name: "Set up SEO" });
  await expect(setup).toBeVisible();
  await expect(setup.getByText(/^\d+ of \d+ done$/)).toBeVisible();

  await setup.getByRole("button", { name: "Hide" }).click();
  await expect(setup).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("button", { name: /^Show setup · \d+ of \d+$/ })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Set up SEO" })).toHaveCount(0);

  await page.getByRole("button", { name: /^Show setup · \d+ of \d+$/ }).click();
  await expect(page.getByRole("region", { name: "Set up SEO" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Set up SEO" })).toBeVisible();
});

test("completing an item elsewhere marks it done on the Overview", async ({
  page,
}) => {
  await settle(page, { setupStep: 3, patterns: {} });
  await gotoAdmin(page, `${SECTION}/overview`);
  const patterns = page
    .getByRole("region", { name: "Set up SEO" })
    .getByRole("listitem")
    .filter({ hasText: /^Choose title patterns for/ });
  await expect(patterns).toHaveAttribute("data-status", "open");
  await expect(patterns.getByRole("link", { name: "Choose" })).toHaveAttribute(
    "href",
    /\/settings\?tab=types$/
  );

  // A pattern of its own for every type SEO is added to here.
  const own = { title: "{Title} | Playground" };
  await settle(page, {
    patterns: { "seo-pages": own, "seo-tags": own, "single:seo-home": own },
  });
  try {
    await page.reload();
    await expect(patterns).toHaveAttribute("data-status", "done");
    await expect(patterns.getByRole("link")).toHaveCount(0);
  } finally {
    await settle(page, { patterns: {} });
  }
});

test("each count links to Problems narrowed to it, and Problems' badge is the errors and warnings", async ({
  page,
}) => {
  await settle(page, { setupStep: 3 });
  // A page whose title is longer than Google shows: a notice.
  await ok(
    await page.request.post(`${API}/collections/seo-pages/entries`, {
      data: {
        title: `SEO overview ${run} ${"W".repeat(40)}`,
        slug: `seo-overview-${run}`,
      },
    })
  );
  await expect(async () => {
    await gotoAdmin(page, `${SECTION}/overview`);
    expect(await countOn(page, "Search health", "Notices")).toBeGreaterThan(0);
  }).toPass({ timeout: 20_000 });

  const errors = await countOn(page, "Search health", "Errors");
  const warnings = await countOn(page, "Search health", "Warnings");
  // The SEO panel's Problems item, its badge read with its name.
  const badge = page.getByRole("link", { name: /^Problems\b/ }).first();
  if (errors + warnings > 0) {
    await expect(badge).toContainText(String(errors + warnings));
  }

  for (const [name, severity] of [
    ["Errors", "error"],
    ["Warnings", "warning"],
    ["Notices", "notice"],
  ] as const) {
    await expect(
      page
        .getByRole("region", { name: "Search health" })
        .getByRole("link", { name, exact: true })
    ).toHaveAttribute("href", `/admin${SECTION}/problems?severity=${severity}`);
  }
  await page
    .getByRole("region", { name: "Search health" })
    .getByRole("link", { name: "Notices", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`${SECTION}/problems\\?severity=notice$`)
  );
  // Narrowed to notices, counted as the Overview counts them.
  await expect(
    page.getByRole("radio", { name: /^Notices \d+$/ })
  ).toHaveAttribute("aria-checked", "true");
  await expect(
    page.getByRole("heading", { level: 1, name: /Problems/ })
  ).toBeVisible();
});

test("an address not found is redirected from the Overview, the redirect saved from it", async ({
  page,
  baseURL,
}) => {
  await settle(page, { setupStep: 3 });
  // Asked for on the site, as a visitor would, under `/preview/blocks`: that
  // content route answers each request itself, so its `notFoundLogged` logs
  // the miss with Cache Components on or off. The site root's route is
  // public and cached, and logs a miss only under Cache Components: without
  // them it renders an address once and keeps the answer, as
  // tests/production/seo-not-found-log.spec.ts holds. Its status is the
  // playground's to answer, so only the log is read.
  const missing = `/preview/blocks/seo-overview-gone-${run}`;
  await page.request.get(`${baseURL}${missing}`);

  const card = page.getByRole("region", { name: "Not found, last 7 days" });
  await expect(async () => {
    await gotoAdmin(page, `${SECTION}/overview`);
    await expect(card.getByText(missing, { exact: true })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 20_000 });

  await card.getByRole("link", { name: `Redirect ${missing}` }).click();
  await expect(page).toHaveURL(new RegExp(`${SECTION}/redirects\\?from=`));
  const dialog = page.getByRole("dialog", { name: "Add redirect" });
  const from = dialog.getByLabel("From");
  await expect(from).toHaveValue(missing);
  const to = dialog.getByLabel("To");
  if ((await to.inputValue()) === "") await to.fill("/");
  await dialog.getByRole("button", { name: "Add redirect" }).click();

  await expect(async () => {
    const { items } = await ok<{ items: { from: string }[] }>(
      await page.request.get(`${SEO_API}/redirects`)
    );
    // Listed as visitors open it, in the playground's own language prefix.
    expect(items.some(item => item.from.endsWith(missing))).toBe(true);
  }).toPass({ timeout: 10_000 });
});

test("a connection's name keeps its words whole beside a long standing", async ({
  page,
}) => {
  await settle(page, { setupStep: 3 });
  // IndexNow switched on, its last notice answered with `result`; the rest of
  // the answer is the site's own.
  let result = "rate-limited";
  await page.route(
    url =>
      decodeURIComponent(url.pathname).endsWith(
        "/plugins/@nextlyhq/plugin-seo/connections"
      ),
    async route => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        response,
        json: {
          ...body,
          indexNow: {
            switchedOn: true,
            last: { at: new Date().toISOString(), result },
          },
        },
      });
    }
  );

  // A slowed-down notice, and the longest standing a connection's line says.
  for (const [answer, standing] of [
    ["rate-limited", "Failing · slowed down"],
    ["failed", "Failing · check the settings"],
  ] as const) {
    result = answer;
    await gotoAdmin(page, `${SECTION}/overview`);
    const row = page
      .getByRole("region", { name: "Connections" })
      .getByRole("listitem")
      .filter({ hasText: "IndexNow" });
    // The standing came from the answer above, so the row is the one meant.
    await expect(row.getByRole("link", { name: standing })).toBeVisible();

    const drawn = await row.evaluate(li => {
      const [name, end] = [...li.children] as HTMLElement[];
      // How wide each would draw on one line of its own.
      const unwrapped = (el: HTMLElement) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.style.cssText =
          "position:absolute;visibility:hidden;white-space:nowrap;width:max-content";
        li.append(copy);
        const width = copy.getBoundingClientRect().width;
        copy.remove();
        return width;
      };
      const text = document.createRange();
      text.selectNodeContents(name);
      const box = li.getBoundingClientRect();
      const nameBox = name.getBoundingClientRect();
      const endBox = end.getBoundingClientRect();
      return {
        room: box.width,
        // Both whole, and the gap the row keeps between them.
        wanted:
          unwrapped(name) +
          unwrapped(end) +
          (Number.parseFloat(getComputedStyle(li).columnGap) || 0),
        // A word broken across two lines draws its text on two of them.
        nameLines: new Set(
          [...text.getClientRects()].map(rect => Math.round(rect.top))
        ).size,
        endBelowName: endBox.top >= nameBox.bottom - 1,
        endFromRight: box.right - endBox.right,
        // Fractional widths round apart by a pixel without any overflow.
        overflow: Math.max(
          li.scrollWidth - li.clientWidth,
          nameBox.right - box.right,
          endBox.right - box.right
        ),
      };
    });
    // The row has no room for both on one line, so the case is reached.
    expect(drawn.wanted).toBeGreaterThan(drawn.room);
    expect(drawn.nameLines).toBe(1);
    // The standing moves under the name, still on the right.
    expect(drawn.endBelowName).toBe(true);
    expect(Math.abs(drawn.endFromRight)).toBeLessThanOrEqual(1);
    expect(drawn.overflow).toBeLessThanOrEqual(1);
  }
});
