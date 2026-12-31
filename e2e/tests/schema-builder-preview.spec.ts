/**
 * Where the Schema Builder's form preview sits: a column beside the field
 * list on a window with room for the list beside the preview and a docked
 * drawer (1920 px), and in the list's place, with a way back, on one without
 * it (1280 px).
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const text = (name: string, label: string, width?: string) => ({
  name,
  type: "text",
  label,
  required: false,
  unique: false,
  index: false,
  ...(width ? { admin: { width } } : {}),
});

async function openPreview(page: Page, slug: string): Promise<void> {
  await gotoAdmin(page, `/builder/collections/${slug}`);
  await expect(page.getByRole("tree")).toBeVisible();
  await page.getByRole("button", { name: "Preview the form" }).click();
}

test.describe("the Builder's form preview", () => {
  let slug = "";

  test.beforeEach(async ({ page }, info) => {
    slug = `preview_${info.workerIndex}_${Date.now()}`;
    await createRuntimeCollection(page.request, slug, [
      text("first_name", "First name", "50%"),
      text("last_name", "Last name", "50%"),
    ]);
  });

  test.afterEach(async ({ page }) => {
    await removeRuntimeCollection(page.request, slug);
  });

  test("sits beside the list on a wide window, the list still there", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openPreview(page, slug);

    const preview = page.getByRole("region", { name: "What editors see" });
    await expect(preview).toBeVisible();
    await expect(page.getByRole("tree")).toBeVisible();
    const [list, column] = await Promise.all([
      page.getByRole("tree").boundingBox(),
      preview.boundingBox(),
    ]);
    if (list === null || column === null) throw new Error("no boxes");
    // Beside, to its right, at the board's 360 px.
    expect(column.x).toBeGreaterThanOrEqual(list.x + list.width - 1);
    expect(Math.round(column.width)).toBe(360);
    await expect(
      page.getByRole("button", { name: "Back to the fields" })
    ).toHaveCount(0);
  });

  test("takes the list's place on a narrower window, with a way back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPreview(page, slug);

    await expect(
      page.getByRole("region", { name: "What editors see" })
    ).toBeVisible();
    await expect(page.getByRole("tree")).toHaveCount(0);
    await page.getByRole("button", { name: "Back to the fields" }).click();
    await expect(page.getByRole("tree")).toBeVisible();
  });
});
