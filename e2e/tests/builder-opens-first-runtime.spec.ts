/**
 * A collection made at runtime, as the Schema Builder makes one, with blocks
 * fields opens in the builder as Pages do, with no restart. With two, which
 * the Schema Builder gives no way to name one of, the builder asks which
 * field to edit rather than guess the first, and the answer goes into the
 * address.
 *
 * Made through the Schema Builder's own calls, which a production build turns
 * off, so this runs on a development server only (`DEV_SPECS`). The rest of
 * where a page opens is `builder-opens-first`.
 *
 * @module tests/builder-opens-first-runtime.spec
 */
import { expect, type Page } from "@playwright/test";

import { block } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createEntry,
  createRuntimeCollection,
  pageWithHeading,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

// The collection made at runtime changes the schema.
test.describe.configure({ lock: [LOCK.schema], timeout: 180_000 });

const RUN = Date.now().toString(36);

/** The link a list row draws for `title`. */
const rowLink = (page: Page, title: string) =>
  page
    .getByRole("table", { name: "Entries table" })
    .getByRole("link", { name: title, exact: true });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a runtime collection with two blocks fields opens in the builder, which asks which field", async ({
  page,
}) => {
  // Made through the Schema Builder's own calls while the site runs: the
  // rule reads the collection as it is now, so no restart is needed.
  const slug = `opens_first_${RUN}`;
  const api = page.request;
  try {
    await createRuntimeCollection(api, slug, [
      { name: "body", type: "blocks", label: "Body" },
      { name: "aside", type: "blocks", label: "Aside" },
    ]);
    const id = await createEntry(api, slug, {
      title: "Two fields",
      body: pageWithHeading("body-heading", "In the body"),
      aside: pageWithHeading("aside-heading", "In the aside"),
    });

    await gotoAdmin(page, `/collections/${slug}`);
    await rowLink(page, "Two fields").click();
    // In the builder, with no field named: it asks which, never guessing.
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/${slug}/${id}/builder$`)
    );
    await expect(
      page.getByRole("heading", { name: "Which field do you want to edit?" })
    ).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Body", exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/${slug}/${id}/builder\\?field=body$`)
    );
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(await block(page, "body-heading")).toBeVisible();
    // Its list is named by the collection's plural label.
    await expect(
      page.getByRole("button", { name: "Back to Runtime pages" })
    ).toBeVisible();
  } finally {
    await removeRuntimeCollection(api, slug);
    await removeMigrationsOf(slug);
  }
});
