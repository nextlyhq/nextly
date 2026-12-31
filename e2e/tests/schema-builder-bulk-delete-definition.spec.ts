/**
 * Deleting several collections at once in the Schema Builder's list takes each
 * out of the definition file, as deleting one does, so the next deploy finds no
 * collection the project no longer has.
 *
 * Two collections are made through the Builder's own calls, both found in the
 * definition file first (the control), then selected in the real list and
 * deleted together through its bulk action and confirmation. The file is read
 * from the playground the server writes it in.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

// Creating and deleting collections changes the schema and the dashboard's
// cards, as for the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
/** The playground's `db.uiSchemaFile`, which its server writes. */
const DEFINITION = path.join(ROOT, "apps/playground/ui-schema.json");

const mark = `bulkdel_${Date.now()}`;
const slugs = [`${mark}_a`, `${mark}_b`];

/** The collections the definition file lists, by slug. */
function listed(): string[] {
  const file = JSON.parse(readFileSync(DEFINITION, "utf8")) as {
    collections?: { slug: string }[];
  };
  return (file.collections ?? []).map(entry => entry.slug);
}

test.beforeAll(async ({ request }) => {
  for (const slug of slugs) {
    await createRuntimeCollection(request, slug, [
      {
        name: "headline",
        type: "text",
        label: "Headline",
        required: false,
        unique: false,
        index: false,
      },
    ]);
  }
});

test.afterAll(async ({ request }) => {
  // Each is gone already when the test passed; one it never reached is not.
  for (const slug of slugs) {
    await removeRuntimeCollection(request, slug);
    await removeMigrationsOf(slug);
  }
});

test("deleting two collections at once in the Schema Builder takes each out of the definition file", async ({
  page,
}) => {
  // The control: the file holds both before the delete.
  expect(listed()).toEqual(expect.arrayContaining(slugs));

  await gotoAdmin(page, "/builder/collections");
  await page.getByPlaceholder("Search collections...").fill(mark);
  for (const slug of slugs) {
    await page
      .getByRole("row")
      .filter({ hasText: slug })
      .getByRole("checkbox", { name: "Select row" })
      .check();
  }
  await page
    .getByRole("region", { name: "Bulk actions" })
    .getByRole("button", { name: "Delete selected" })
    .click();
  await page
    .getByRole("dialog", { name: "Delete 2 Collections?" })
    .getByRole("button", { name: "Delete 2 Collections" })
    .click();

  // The dialog closes once the server has answered that both are gone. The file
  // is written earlier, while the delete still holds the schema lock, which
  // refuses the clean-up after this test.
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 30_000 });

  // Both have left the file, each as a delete of one would take it out.
  const left = listed();
  expect(left).not.toContain(slugs[0]);
  expect(left).not.toContain(slugs[1]);
});
