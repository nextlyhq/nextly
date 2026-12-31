/**
 * The held banner in the running admin.
 *
 * The admin asks whether the site is held inside its startup request, which
 * every page sends as it loads, so no page sends a request of the held
 * route's own. The suite's own site is not held: the startup request's part
 * says so, and no banner is drawn. A held site's answer, given in that part
 * in place of the server's (a held start needs a database copied under
 * another deploy, which the suite's one server cannot be), draws the banner
 * page-wide on every page: across the whole window, above the rail and the
 * top bar, with the stamp, the deploy, what waits and whom to ask. The held
 * route asked on its own would still answer not held, so a drawn banner can
 * only have come from the startup request.
 *
 * Reads only; it shares nothing with other specs.
 *
 * @module tests/environment-held.spec
 */
import { expect, type Page, type Route } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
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

/** The held route's path within the admin API, as the startup request names it. */
const HELD_PATH = "/environment/held";

/** One part of the startup request's answer. */
interface StartupPart {
  path: string;
  status: number;
  body: unknown;
}

/** Whether `url` is the admin's startup request, naming the held route. */
const startupNamingHeld = (url: URL) =>
  url.pathname.endsWith("/api/startup") &&
  url.searchParams.getAll("path").includes(HELD_PATH);

/** The held banner, by the mark the admin gives it. */
const bannerOf = (page: Page) => page.locator("[data-held-banner]");

/** Each request of the held route's own the page sends, from now on. */
function heldRouteRequests(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith(`/api${HELD_PATH}`))
      sent.push(request.url());
  });
  return sent;
}

/**
 * Answer held in the startup request's part for the held route, as a held
 * site's server would; the rest of the answer is the server's own.
 */
async function answerHeldAtStartup(page: Page): Promise<void> {
  await page.route(startupNamingHeld, async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // Aborted rather than thrown when the read is given up: a throw out of
    // the handler prints the request, session cookie included.
    let response: Awaited<ReturnType<Route["fetch"]>>;
    try {
      response = await route.fetch();
    } catch {
      await route.abort().catch(() => {});
      return;
    }
    const body = (await response.json()) as { parts?: StartupPart[] };
    for (const part of body.parts ?? []) {
      if (part.path === HELD_PATH) {
        part.status = 200;
        part.body = HELD;
      }
    }
    await route.fulfill({ response, json: body }).catch(() => {});
  });
}

test.describe("the held banner", () => {
  test("is not drawn on a site that is not held, told so in the startup request", async ({
    page,
  }) => {
    const sent = heldRouteRequests(page);
    const answered = page.waitForResponse(
      response =>
        startupNamingHeld(new URL(response.url())) &&
        response.request().method() === "GET"
    );
    await gotoAdmin(page, "/");
    const answer = await answered;
    expect(answer.status()).toBe(200);
    const { parts } = (await answer.json()) as { parts: StartupPart[] };
    // Not held, with the site's environment facts the mark draws beside it.
    expect(parts.find(part => part.path === HELD_PATH)).toMatchObject({
      path: HELD_PATH,
      status: 200,
      body: { held: false, site: { environment: expect.any(String) } },
    });
    await waitForShellAnswers(page);
    await expect(bannerOf(page)).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    test(`runs across the whole window above the rail and the top bar, on every page, at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await answerHeldAtStartup(page);
      const sent = heldRouteRequests(page);
      for (const path of ["/", "/collections/posts"]) {
        await gotoAdmin(page, path);
        const banner = bannerOf(page);
        await expect(banner).toBeVisible();
        // Drawn from the startup request: the held route was not asked.
        expect(sent).toEqual([]);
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
