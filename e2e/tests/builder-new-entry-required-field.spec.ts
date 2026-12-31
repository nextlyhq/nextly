/**
 * A new entry of a collection with drafts, a Page Builder field and a second
 * required field is made from its title alone. The fixture's Summary stories
 * require a summary: "+ New" asks only for the title, saves a draft with the
 * summary still empty and lands in the page editor on it; Publish then holds
 * the entry back, naming the summary, and leads to it; and once the summary
 * is filled the entry publishes.
 *
 * @module tests/builder-new-entry-required-field.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const SLUG = "summary-stories";
const ENTRIES = `/admin/api/collections/${SLUG}/entries`;

/** The stored story titled `title`, whatever its status. */
async function storedTitled(
  request: APIRequestContext,
  title: string
): Promise<Record<string, unknown> | undefined> {
  const response = await request.get(
    `${ENTRIES}?status=all&limit=5&where[title][equals]=${encodeURIComponent(title)}`
  );
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { items: Record<string, unknown>[] })
    .items[0];
}

const publishButton = (page: Page) =>
  page.locator('[data-topbar="end"] [data-action="publish"]');

test.describe("a new entry whose collection has a second required field", () => {
  test('"+ New" saves a draft with the field empty, and Publish asks for it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const title = `Summary story ${Date.now()}`;
    await gotoAdmin(page, `/collections/${SLUG}`);
    await page.getByRole("button", { name: /^New / }).click();

    const dialog = page.getByRole("dialog", { name: "New summary story" });
    await expect(dialog).toBeVisible();
    // Only the title is asked, not the required summary.
    await expect(dialog.getByRole("textbox")).toHaveCount(1);
    await dialog.getByRole("textbox", { name: "Title" }).fill(title);
    await dialog.getByRole("button", { name: "Create page" }).click();

    // Straight into the page editor, on a saved draft whose summary is empty.
    await expect(page).toHaveURL(
      new RegExp(`/collections/${SLUG}/[^/]+/builder\\?field=content$`),
      { timeout: 60_000 }
    );
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const draft = await storedTitled(page.request, title);
    expect(draft).toMatchObject({ title, status: "draft" });
    expect(draft?.summary ?? null).toBeNull();

    // Publish holds it back and names the summary, with a way to it.
    await publishButton(page).click();
    await expect(
      page.getByText("Summary is required.", { exact: false }).first()
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByRole("button", { name: "Show me Summary" })
    ).toBeVisible();
    expect(await storedTitled(page.request, title)).toMatchObject({
      status: "draft",
    });

    // Filled, it publishes.
    const filled = await page.request.patch(`${ENTRIES}/${String(draft?.id)}`, {
      data: { summary: "What this story is about", _overwrite: true },
    });
    expect(filled.ok(), `filling the summary: ${filled.status()}`).toBe(true);
    const published = await page.request.patch(
      `${ENTRIES}/${String(draft?.id)}`,
      { data: { status: "published", _overwrite: true } }
    );
    expect(published.ok(), `publishing: ${published.status()}`).toBe(true);
    expect(await storedTitled(page.request, title)).toMatchObject({
      status: "published",
      summary: "What this story is about",
    });
  });
});
