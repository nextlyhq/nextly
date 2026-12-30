/**
 * A plugin's page nobody may frame, in a browser: it opens at the address kept
 * for such pages, whose answer carries `frame-ancestors 'none'` and
 * `X-Frame-Options: DENY`, and a page of the same site that frames it is shown
 * nothing of it, while the plugin's other page, framed the same way, is shown.
 *
 * The page is the playground's placement fixture's
 * (`apps/playground/src/plugins/placement-fixture`).
 */
import { expect, type Page } from "@playwright/test";

import { ADMIN, gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PLUGIN = "placement-fixture-unplaced";
const UNFRAMED = `/alone/${PLUGIN}/unframed`;
const FRAMED = `/plugins/${PLUGIN}/hub`;

/** Frames `path` in the page open now, and gives the frame. */
async function frameIt(page: Page, path: string) {
  await page.evaluate(src => {
    const frame = document.createElement("iframe");
    frame.id = "framed-by-this-site";
    frame.src = src;
    document.body.append(frame);
  }, `${ADMIN}${path}`);
  return page.frameLocator("#framed-by-this-site");
}

test("opens at its own address, which is sent both refusals", async ({
  page,
}) => {
  const answered = page.waitForResponse(
    response => new URL(response.url()).pathname === `${ADMIN}${UNFRAMED}`
  );
  await gotoAdmin(page, UNFRAMED);
  const headers = (await answered).headers();
  expect(headers["content-security-policy"]).toContain(
    "frame-ancestors 'none'"
  );
  expect(headers["x-frame-options"]).toBe("DENY");
  await expect(
    page.getByRole("heading", { name: "Placement fixture: unframed" })
  ).toBeVisible({ timeout: 30_000 });
});

test("is not shown inside a page of the same site, where the plugin's other page is", async ({
  page,
}) => {
  // The control: this site may frame the plugin's other page.
  await gotoAdmin(page, "/inbox");
  const other = await frameIt(page, FRAMED);
  await expect(
    other.getByRole("heading", { name: "Placement fixture: hub" })
  ).toBeVisible({ timeout: 30_000 });

  await gotoAdmin(page, "/inbox");
  const refused = page.waitForEvent("console", {
    predicate: message =>
      /frame-ancestors|X-Frame-Options/.test(message.text()),
  });
  const framed = await frameIt(page, UNFRAMED);
  await refused;
  await expect(framed.getByRole("heading")).toHaveCount(0);
});

test("is not shown when a page already in a frame moves to it", async ({
  page,
}) => {
  await gotoAdmin(page, "/inbox");
  const framed = await frameIt(page, FRAMED);
  await expect(
    framed.getByRole("heading", { name: "Placement fixture: hub" })
  ).toBeVisible({ timeout: 30_000 });
  const refused = page.waitForEvent("console", {
    predicate: message =>
      /frame-ancestors|X-Frame-Options/.test(message.text()),
  });
  // A move inside the admin, which loads no document of its own.
  await framed
    .locator("body")
    .evaluate(
      (_body, to) => window.history.pushState(null, "", to),
      `${ADMIN}${UNFRAMED}`
    );
  await refused;
  await expect(
    framed.getByRole("heading", { name: "Placement fixture: unframed" })
  ).toHaveCount(0);
});
