/**
 * A collection created in the Schema Builder with the review workflow, in a real browser: the
 * create dialog's "More options" offers "Review workflow" after Status, choosing it turns on and
 * holds Status and Version history, and the first save creates the collection naming it. A new
 * entry of it can't be published past review: Save draft leads, and once saved, Submit for
 * review. Settings › Workflows then lists the collection under the workflow, marked "Set in the
 * Schema Builder", beside the collection the playground's code attaches, marked "Defined in
 * code".
 *
 * What the component tests cannot see: the server taking the choice on create, registering the
 * workflow for the new collection in the running process, and Settings reading where each use
 * comes from.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";
import { leading, publishControl } from "./support/workflow";

// It creates a collection (the schema and the dashboard's cards) and attaches the review
// workflow, whose Settings page every workflow spec reads.
test.describe.configure({
  lock: [LOCK.dashboard, LOCK.schema, LOCK.reviewWorkflow],
});

/** Creates the collection in the dialog with the review workflow, and waits for its editor. */
async function createWithReview(
  page: Page,
  slug: string,
  plural: string
): Promise<void> {
  await gotoAdmin(page, "/builder/collections/new");
  const dialog = page.getByRole("dialog", { name: "New collection" });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Reviewed special");
  // Named by the test, so Settings › Workflows can be read for this collection alone.
  await dialog
    .getByRole("textbox", { name: "Plural name", exact: true })
    .fill(plural);
  await dialog.getByLabel("API address").fill(slug);
  await dialog.getByRole("button", { name: /^More options/ }).click();

  const choice = dialog.getByRole("combobox", { name: "Review workflow" });
  await expect(choice).toHaveValue("");
  await choice.selectOption("review");
  // The switches review needs, on and held on while it is chosen.
  for (const name of ["Status", "Version history"]) {
    const toggle = dialog.getByRole("switch", { name, exact: true });
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeDisabled();
  }
  await expect(
    dialog.getByRole("button", { name: /^More options/ })
  ).toHaveAccessibleName(/drafts and publishing, review workflow: Review,/);

  const create = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeEnabled({ timeout: 15_000 });
  await create.click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/builder/collections/${slug}$`)
  );
  await expect(page.getByText("1 unsaved change")).toBeVisible({
    timeout: 30_000,
  });

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const review = page.getByRole("alertdialog");
  await expect(
    review.getByRole("heading", { name: `Create the collection ${slug}?` })
  ).toBeVisible();
  await review.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("No unsaved changes")).toBeVisible({
    timeout: 60_000,
  });
}

test("a collection created with Review asks for review on a new entry, and Settings lists it as set in the Schema Builder", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const slug = `review_builder_${stamp}`;
  const plural = `Reviewed specials ${stamp}`;
  const api = page.context().request;
  try {
    await createWithReview(page, slug, plural);

    // Attached as chosen: the collection's read names the workflow that holds its publishing.
    const stored = await api.get(`/admin/api/collections/${slug}`);
    expect(stored.ok(), await stored.text()).toBe(true);
    expect(
      ((await stored.json()) as { workflow?: unknown }).workflow
    ).toMatchObject({ slug: "review" });

    // A new entry can't be published past review: Save draft leads, Publish isn't offered.
    await gotoAdmin(page, `/collections/${slug}/create`);
    await page
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Winter menu");
    await expect(leading(page)).toHaveText("Save draft", { timeout: 30_000 });
    await expect(publishControl(page)).toHaveCount(0);
    await leading(page).click();
    // Saved, it is drafting, and the editor's review step leads.
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/${slug}/[^/]+$`),
      { timeout: 30_000 }
    );
    await expect(leading(page)).toHaveText("Submit for review", {
      timeout: 30_000,
    });

    // Settings › Workflows: the collection under Review by its name, where it comes from beside
    // the collection the playground's code attaches.
    await gotoAdmin(page, "/settings/workflows");
    const card = page
      .getByRole("list", { name: "Workflows" })
      .getByRole("link", { name: /^Review Defined in code/ });
    await expect(card).toContainText(`${plural}Set in the Schema Builder`);
    await expect(card).toContainText("Reviewed notesDefined in code");
  } finally {
    await removeRuntimeCollection(api, slug);
    await removeMigrationsOf(slug);
  }
});
