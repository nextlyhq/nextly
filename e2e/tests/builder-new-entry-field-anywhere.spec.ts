/**
 * A collection whose Page Builder field is not its first field makes its
 * entries the way Pages does. The fixture's Stories lay out a title, then a
 * list of featured entries, then the Page Builder field: "+ New" on their list
 * asks only for the title, makes a draft and lands in the page editor on it,
 * with nothing asking for the form to be filled or saved first; and a row of
 * the list opens the page editor too.
 *
 * @module tests/builder-new-entry-field-anywhere.spec
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const SLUG = "list-stories";
const ENTRIES = `/admin/api/collections/${SLUG}/entries`;

/** The stored stories titled `title`, every status. */
async function storedTitled(
  request: APIRequestContext,
  title: string
): Promise<Record<string, unknown>[]> {
  const response = await request.get(
    `${ENTRIES}?status=all&limit=5&where[title][equals]=${encodeURIComponent(title)}`
  );
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { items: Record<string, unknown>[] })
    .items;
}

/** The page editor's address for a story, on its Page Builder field. */
const editorOf = (id = "[^/]+") =>
  new RegExp(`/collections/${SLUG}/${id}/builder\\?field=content$`);

test.describe("a collection whose Page Builder field comes after its other fields", () => {
  test('"+ New" asks only for the title and lands in the page editor on a draft', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const title = `Story ${Date.now()}`;
    await gotoAdmin(page, `/collections/${SLUG}`);
    await page.getByRole("button", { name: /^New / }).click();

    const dialog = page.getByRole("dialog", { name: "New story" });
    await expect(dialog).toBeVisible();
    const titleField = dialog.getByRole("textbox", { name: "Title" });
    await expect(titleField).toBeFocused();
    // Only the title is asked: not the featured entries or anything else.
    await expect(dialog.getByRole("textbox")).toHaveCount(1);
    await expect(dialog.getByRole("combobox")).toHaveCount(0);

    await titleField.fill(title);
    await dialog.getByRole("button", { name: "Create page" }).click();

    // Straight into the page editor: the create form is never shown, so
    // nothing offers to save it first.
    await expect(page).toHaveURL(editorOf(), { timeout: 60_000 });
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      page.getByRole("button", { name: /open builder$/i })
    ).toHaveCount(0);

    const [stored] = await storedTitled(page.request, title);
    expect(stored).toMatchObject({ title, status: "draft" });
    expect(page.url()).toContain(`/${String(stored?.id)}/builder`);
  });

  test("a row of the list opens the page editor, not the form", async ({
    page,
  }) => {
    const title = `Row story ${Date.now()}`;
    const created = await page.request.post(ENTRIES, {
      data: { title, status: "draft" },
    });
    expect(created.ok(), `creating a story: ${created.status()}`).toBe(true);
    const id = ((await created.json()) as { item: { id: string } }).item.id;

    await gotoAdmin(page, `/collections/${SLUG}`);
    await page
      .getByRole("table", { name: "Entries table" })
      .getByRole("link", { name: title, exact: true })
      .click();
    await expect(page).toHaveURL(editorOf(id), { timeout: 60_000 });
  });
});
