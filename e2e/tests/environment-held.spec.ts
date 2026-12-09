/**
 * The held banner in the running admin.
 *
 * The suite's own site is not held: the admin asks, is told so, and draws no
 * banner. A held site's answer, given in place of the server's (a held start
 * needs a database copied under another deploy, which the suite's one server
 * cannot be), draws the banner page-wide on every page: across the whole
 * window, above the rail and the top bar, with the stamp, the deploy, what
 * waits and whom to ask.
 *
 * Reads only; it shares nothing with other specs.
 *
 * @module tests/environment-held.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

/** What the server answers for a production copy started as staging. */
const HELD = {
  held: true,
  environment: "staging",
  source: "config",
  reason: {
    kind: "differs-from-stamp",
    stamped: "production",
    environment: "staging",
  },
  sameDatabase: false,
  waiting: [
    { kind: "email", count: 3 },
    { kind: "webhook-delivery", count: 12 },
  ],
  adopt: { may: false, ask: ["Sara Malik"] },
};

const HELD_ROUTE = "**/api/environment/held";

/** The held banner, by the mark the admin gives it. */
const bannerOf = (page: Page) => page.locator("[data-held-banner]");

test.describe("the held banner", () => {
  test("is not drawn on a site that is not held", async ({ page }) => {
    const answered = page.waitForResponse(
      response =>
        new URL(response.url()).pathname.endsWith("/api/environment/held") &&
        response.request().method() === "GET"
    );
    await gotoAdmin(page, "/");
    const answer = await answered;
    expect(answer.status()).toBe(200);
    expect(await answer.json()).toEqual({ held: false });
    await expect(bannerOf(page)).toHaveCount(0);
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    test(`runs across the whole window above the rail and the top bar, on every page, at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.route(HELD_ROUTE, route => route.fulfill({ json: HELD }));
      for (const path of ["/", "/collections/posts"]) {
        await gotoAdmin(page, path);
        const banner = bannerOf(page);
        await expect(banner).toBeVisible();
        await expect(banner.getByRole("alert")).toContainText(
          "This site is held: nothing is sent"
        );
        await expect(banner).toContainText(
          "This site is held: nothing is sent"
        );
        await expect(banner).toContainText(
          "This database was stamped live. This deploy says staging."
        );
        await expect(banner).toContainText(
          "Waiting: 3 emails · 12 webhook deliveries"
        );
        await expect(banner).toContainText(
          "Only admins and super admins can adopt this copy. Ask Sara Malik."
        );

        // Page-wide: from the window's left edge to its right, at the top,
        // with the top bar (and, where it shows, the rail) below it.
        const box = await banner.boundingBox();
        expect(box).not.toBeNull();
        if (box === null) return;
        expect(box.x).toBe(0);
        expect(Math.round(box.width)).toBe(viewport.width);
        const header = await page.locator("main").evaluate(main => {
          const top = main.parentElement?.querySelector("header");
          return top?.getBoundingClientRect().top ?? null;
        });
        expect(header).not.toBeNull();
        expect(header ?? 0).toBeGreaterThanOrEqual(box.y + box.height - 1);
        const rail = page.getByRole("navigation").first();
        if (viewport.width >= 1024 && (await rail.isVisible())) {
          const railBox = await rail.boundingBox();
          expect(railBox?.y ?? 0).toBeGreaterThanOrEqual(
            box.y + box.height - 1
          );
        }
      }
    });
  }
});
