/**
 * The writes of one entry from an editor, as a spec waits for them.
 *
 * Save and Publish write the entry at the same address; only Publish sends
 * the status "published". A spec that took any write for the publish could
 * go on before the page was live, and then read the page as it was.
 *
 * @module tests/support/entry-writes
 */
import {
  expect,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

/** Whether `request` writes the entry `id` itself, not something under it. */
export function writesEntry(request: Request, id: string): boolean {
  return (
    ["PATCH", "PUT"].includes(request.method()) &&
    new URL(request.url()).pathname.endsWith(`/entries/${id}`)
  );
}

/** Whether `request` puts what it writes live. */
function publishes(request: Request): boolean {
  const body = JSON.parse(request.postData() ?? "{}") as { status?: unknown };
  return body.status === "published";
}

/** The next write of the entry that is stored, and not the other requests under its path. */
export function entryWrite(
  page: Page,
  id: string,
  options: { timeout?: number } = {}
): Promise<Response> {
  return page.waitForResponse(
    response => writesEntry(response.request(), id) && response.ok(),
    options
  );
}

/**
 * Press Publish in the top bar, and wait until the entry is live: its own
 * publish stored, and the bar saying so. What a visitor sees may be read
 * after.
 */
export async function publishFromBar(page: Page, id: string): Promise<void> {
  const publish = page.locator('[data-topbar="end"] [data-action="publish"]');
  await expect(publish).toHaveText(/^Publish( changes)?$/);
  const published = page.waitForResponse(
    response =>
      writesEntry(response.request(), id) &&
      publishes(response.request()) &&
      response.ok()
  );
  await publish.click();
  await published;
  await expect(publish).toHaveText("Published", { timeout: 30_000 });
}
