import { expect } from "@playwright/test";

import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";

import { dropFiles, pngBuffer } from "../support/media-files";

/**
 * A file uploaded to a PRODUCTION server is served at once, at its URL.
 *
 * The default local storage writes into `.nextly/uploads`, outside
 * `public/`, so Next.js has no static file for it and the app's uploads
 * route serves it. A production server is where that has to hold: `next
 * start` serves only what `public/` held when it started, while `next dev`
 * reads `public/` on every request, so the same upload served under `next
 * dev` proves nothing about a deployment.
 *
 * Every upload here is made after the server started, which is the case
 * that matters, and the file is fetched by a visitor with no session, as a
 * page's image is.
 *
 * @module tests/production/uploads-after-start
 */

test("an image uploaded after the server started is served at its URL straight away", async ({
  page,
  request,
}) => {
  // Signed in as the file's one sign-in: dev auto-login is blocked here.
  await signIn(page);

  await page.goto("/admin/media");
  // The upload's own answer carries the URL the file was given, so the
  // file is asked for at that URL whether or not the library shows it.
  const uploaded = page.waitForResponse(
    response =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/admin/api/media"
  );
  await dropFiles(page, [{ name: "after-start.png", buffer: pngBuffer(140) }]);
  const answer = await uploaded;
  expect(answer.status()).toBe(201);
  const { item } = (await answer.json()) as { item: { url: string } };
  expect(item.url).toMatch(/^\/uploads\//);

  // A visitor's request, without the editor's session, for the stored file.
  const served = await request.get(item.url, { headers: { cookie: "" } });
  expect(served.status(), `GET ${item.url}`).toBe(200);
  expect(served.headers()["content-type"]).toBe("image/png");
  expect(served.headers()["x-content-type-options"]).toBe("nosniff");
  // Served by the route, not as a static file: its generated name is kept
  // by any cache for a year, while visitors may read media.
  expect(served.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable"
  );

  // And the library shows it: an image that failed to load has no natural
  // width.
  const image = page.getByRole("img", { name: "after-start.png" }).first();
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate(img => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
});
