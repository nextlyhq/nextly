/**
 * Media's first page is asked for as its route resolves, before the admin
 * knows whether the browser is signed in. Refused, that early read must not
 * send the visitor to the sign-in page itself: the route's guard decides,
 * and keeps the address Media was opened on.
 *
 * The case that shows it: a browser that has signed in here before but whose
 * session is gone. The guard then draws the frame, not the sign-in form,
 * until the session check answers, so nothing holds a redirect back while
 * the early read's refusal arrives. The check is held here until well after
 * that refusal, so the order is certain on any machine.
 *
 * Only a production build can ask this: under `next dev` the playground signs
 * a visitor in by itself, so there is no signed-out visit to watch.
 *
 * @module tests/production/media-early-read-signed-out
 */
import { expect, type Page } from "@playwright/test";

import { keepFromVisitors } from "../support/visitor-read";
import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";

/** The admin's record that this browser has signed in here before. */
const SIGNED_IN_HERE_KEY = "nextly:admin:signed-in-here";

/** Media's list read: the collection address, with or without a query. */
const MEDIA_LIST = /\/admin\/api\/media(\?|$)/;

/**
 * Opens `/admin/<screen>` signed out, holding the session check until, on
 * Media, the early read's refusal has had time to act. Returns the address
 * once the sign-in form is drawn, with the screen's name made generic, and,
 * on Media, the address while the check was still held.
 */
async function signedOutLanding(
  page: Page,
  screen: string
): Promise<{ landed: string; whileHeld: string | null }> {
  let release = () => {};
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/admin/api/startup**", async route => {
    try {
      await released;
      await route.continue();
    } catch {
      // The page went away while the check was held.
    }
  });
  const refused =
    screen === "media"
      ? page.waitForResponse(
          response =>
            MEDIA_LIST.test(response.url()) && response.status() === 401
        )
      : null;

  await page.goto(`/admin/${screen}`, { waitUntil: "commit" });
  let whileHeld: string | null = null;
  if (refused !== null) {
    // The early read went out and was refused while the check is held.
    await refused;
    await page.waitForTimeout(1_500);
    whileHeld = new URL(page.url()).pathname;
  }
  release();
  await expect(page.getByRole("textbox", { name: /email/i })).toBeVisible({
    timeout: 60_000,
  });
  // Long enough for a late refusal to have moved the page.
  await page.waitForTimeout(1_500);
  const url = new URL(page.url());
  await page.unroute("**/admin/api/startup**");
  return {
    landed: `${url.pathname}${url.search}`.replaceAll(screen, "SCREEN"),
    whileHeld,
  };
}

test.use({ storageState: { cookies: [], origins: [] } });

test("a signed-out visit to Media is left to the route's guard, as on any other screen", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const open = async (screen: string) => {
    // A browser that signed in here before, with no session now.
    const context = await browser.newContext({
      baseURL,
      storageState: {
        cookies: [],
        origins: [
          {
            origin: baseURL,
            localStorage: [{ name: SIGNED_IN_HERE_KEY, value: "1" }],
          },
        ],
      },
    });
    try {
      return await signedOutLanding(await context.newPage(), screen);
    } finally {
      await context.close();
    }
  };

  // Visitors may read Media unless the site says otherwise (the Public role
  // holds `read-media`), and then the early read is answered, not refused:
  // taken away here, as a site keeping its media private does, so a
  // signed-out browser's early read is refused.
  const owner = await browser.newContext({ baseURL });
  const restore = await keepFromVisitors(
    await signIn(await owner.newPage()),
    "media"
  );
  let users: Awaited<ReturnType<typeof open>>;
  let media: Awaited<ReturnType<typeof open>>;
  try {
    // The control: Users asks nothing ahead of its guard.
    users = await open("users");
    media = await open("media");
  } finally {
    await restore();
    await owner.close();
  }
  // Refused, the early read moved nothing: still on Media's address.
  expect(media.whileHeld).toBe("/admin/media");
  // And the guard then left the visitor where it leaves one on Users.
  expect(media.landed).toBe(users.landed);
});
