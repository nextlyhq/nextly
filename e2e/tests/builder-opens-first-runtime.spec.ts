/**
 * A collection made at runtime, as the Schema Builder makes one, whose main
 * field is a blocks field opens in the builder as Pages do, with no restart:
 * on its first blocks field, asking nothing.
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

test("a runtime collection whose main field is a blocks field opens on it, with two blocks fields and no question", async ({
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
    // On the first blocks field, by the address: no field is asked for.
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
