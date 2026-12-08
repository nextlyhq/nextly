/**
 * The dashboard's one-time usage data notice in a browser: drawn under the
 * greeting at 390, 1024 and 1440 px in light and dark and held to axe's WCAG
 * 2.2 AA scan; reached by Tab after "Customize dashboard" and dismissed by
 * keyboard, with focus handed to the heading and "Notice dismissed."
 * announced; "Review in Settings" opening the switch and counting as seen;
 * and never asked for, nor drawn, for someone who may read general settings
 * but not change them.
 *
 * No release sends a site's usage data yet, so the server owes no one a
 * notice: the first test shows that real answer, and the others fake the
 * notice's read and dismissal in the browser to draw it. That the server
 * answers once per person per version is its own integration test's. The
 * admin sends nothing to the usage-data ingest address throughout.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { fileAccount, test } from "./support/test";

const NOTICE_ROUTE = "/admin/api/usage-data/notice";
const DISMISS_ROUTE = "/admin/api/usage-data/notice/dismiss";
const INGEST_HOST = "telemetry.nextlyhq.com";
const THEMES: readonly Theme[] = ["light", "dark"];
const WIDTHS = [390, 1024, 1440] as const;
const TITLE = "This site now shares anonymous usage data";

const theNotice = (page: Page) => page.getByRole("region", { name: TITLE });
const dismissButton = (page: Page) =>
  page.getByRole("button", { name: "Dismiss the usage data notice" });
const reviewLink = (page: Page) =>
  page.getByRole("link", { name: "Review in Settings" });

/**
 * Answer the notice's read with version 1 and its dismissal with "none owed",
 * as the server will once a release sends more, recording each dismissal's
 * body and every request the page makes.
 */
async function fakeNoticeOwed(page: Page) {
  const seen = { dismissals: [] as unknown[], requests: [] as string[] };
  page.on("request", request => seen.requests.push(request.url()));
  await page.route(`**${NOTICE_ROUTE}`, route =>
    route.fulfill({ json: { version: 1 } })
  );
  await page.route(`**${DISMISS_ROUTE}`, route => {
    seen.dismissals.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        message: "Usage data notice dismissed.",
        item: { version: null },
      },
    });
  });
  return seen;
}

test("no notice is owed while no release sends a site's usage data", async ({
  page,
}) => {
  const answer = await page.request.get(NOTICE_ROUTE);
  expect(answer.ok(), await answer.text()).toBe(true);
  expect(await answer.json()).toEqual({ version: null });

  const reads: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === NOTICE_ROUTE)
      reads.push(request.url());
  });
  await gotoAdmin(page, "/");
  // The control: the dashboard asked, so its absence is the server's answer.
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  await expect(theNotice(page)).toHaveCount(0);
});

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`the notice under the greeting at ${width} px (${theme})`, async ({
      page,
    }) => {
      const seen = await fakeNoticeOwed(page);
      await page.setViewportSize({ width, height: 900 });
      await gotoAdmin(page, "/", theme);
      const notice = theNotice(page);
      await expect(notice).toBeVisible();
      await expect(
        notice.getByText(
          "From this release, the site sends Nextly a small daily summary"
        )
      ).toBeVisible();
      await expect(reviewLink(page)).toHaveAttribute(
        "href",
        "/admin/settings#usage-data"
      );
      // Straight under the greeting's row, above the cards.
      const row = await page
        .getByTestId("dashboard-greeting-row")
        .boundingBox();
      const box = await notice.boundingBox();
      expect(row && box && box.y >= row.y + row.height).toBe(true);
      // The dismiss button is the design's 32 px square, over 2.5.8's 24.
      const x = await dismissButton(page).boundingBox();
      expect([x?.width, x?.height]).toEqual([32, 32]);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth
      );
      expect(overflow).toBe(false);
      await expectNoAxeViolations(page);
      expect(
        seen.requests.filter(u => new URL(u).host === INGEST_HOST)
      ).toEqual([]);
    });
  }
}

test("by keyboard: Tab reaches it after Customize dashboard, and Enter on the X dismisses it", async ({
  page,
}) => {
  const seen = await fakeNoticeOwed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/");
  await expect(theNotice(page)).toBeVisible();

  await page.getByRole("button", { name: "Customize dashboard" }).focus();
  await page.keyboard.press("Tab");
  await expect(reviewLink(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dismissButton(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(theNotice(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: "Notice dismissed." })
  ).toHaveCount(1);
  expect(seen.dismissals).toEqual([{ version: 1 }]);
  expect(seen.requests.filter(u => new URL(u).host === INGEST_HOST)).toEqual(
    []
  );
});

test("Review in Settings opens the switch, with focus on it, and counts as seen", async ({
  page,
}) => {
  const seen = await fakeNoticeOwed(page);
  await page.setViewportSize({ width: 390, height: 900 });
  await gotoAdmin(page, "/");
  await reviewLink(page).click();
  await expect(page).toHaveURL(/\/admin\/settings#usage-data$/);
  await expect(
    page.getByRole("switch", { name: "Share anonymous usage data" })
  ).toBeFocused();
  expect(seen.dismissals).toEqual([{ version: 1 }]);
});

test.describe("for someone who may read general settings but not change them", () => {
  let reader: LimitedUser | undefined;
  let admin: APIRequestContext | undefined;

  test.beforeAll(async ({ browser, playwright }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "";
    if (!baseURL) throw new Error("[e2e] No baseURL configured.");
    admin = await playwright.request.newContext({
      baseURL,
      storageState: await fileAccount(baseURL, testInfo),
    });
    reader = await signInAsLimitedUser(browser, admin, baseURL, [
      "read-settings",
    ]);
  });
  test.afterAll(async () => {
    await reader?.context.close();
    await admin?.dispose();
  });

  test("the notice is never asked for, nor drawn", async () => {
    const page = await reader!.context.newPage();
    // Owed, as far as the browser is told, so only the admin's own gate
    // keeps it away.
    const seen = await fakeNoticeOwed(page);
    await gotoAdmin(page, "/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The dashboard has settled: its other reads have gone out, the
    // permissions the gate is decided by among them, so the recorder is
    // shown to have been listening.
    await page.waitForLoadState("networkidle");
    expect(
      seen.requests.some(u => new URL(u).pathname.endsWith("/me/permissions"))
    ).toBe(true);
    expect(
      seen.requests.filter(u => new URL(u).pathname.startsWith(NOTICE_ROUTE))
    ).toEqual([]);
    await expect(theNotice(page)).toHaveCount(0);
    // And the route itself refuses them.
    const refused = await page.request.get(NOTICE_ROUTE);
    expect(refused.status()).toBe(403);
  });
});
