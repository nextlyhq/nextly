/**
 * The Builders panel in a real admin: switching from one collection's editor
 * to another's from the panel, without going back to a list, with the panel
 * marking the one open; and the user fields pages under Builders, each old
 * address under Users arriving at its new one.
 *
 * The collections are made at runtime, under names of their own for each
 * test, because the playground's own collections are code-first.
 */
import { expect } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createRuntimeCollection,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

// Creating collections changes the schema and the dashboard's cards, as for
// the other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

test.use({ viewport: { width: 1440, height: 900 } });

const text = (name: string, label: string) => ({
  name,
  type: "text",
  label,
  required: false,
  unique: false,
  index: false,
});

test.describe("the Builders panel", () => {
  let first = "";
  let second = "";

  test.beforeEach(async ({ page }, testInfo) => {
    const stamp = `${Date.now()}_${testInfo.workerIndex}`;
    first = `panel_first_${stamp}`;
    second = `panel_second_${stamp}`;
    await createRuntimeCollection(page.request, first, [
      text("headline", "Headline"),
    ]);
    await createRuntimeCollection(page.request, second, [
      text("summary", "Summary"),
    ]);
  });

  test.afterEach(async ({ page }) => {
    await removeRuntimeCollection(page.request, first);
    await removeRuntimeCollection(page.request, second);
  });

  test("switches from one collection to another without a list between", async ({
    page,
  }) => {
    await gotoAdmin(page, `/builder/collections/${first}`);
    const panel = page.getByRole("navigation", { name: "Builders" });
    const tree = page.getByRole("tree", { name: "Fields" });
    // Both collections carry the same label, so each is found by its editor's
    // address.
    const linkTo = (slug: string) =>
      panel.locator(`a[href$="/admin/builder/collections/${slug}"]`);
    await expect(tree.getByText("Headline")).toBeVisible();
    await expect(linkTo(first)).toHaveAttribute("aria-current", "page");

    // The find box narrows the panel to the other one, by its name.
    await panel.getByRole("textbox").fill(second);
    await expect(linkTo(first)).toHaveCount(0);
    await linkTo(second).click();

    await expect(page).toHaveURL(
      new RegExp(`/admin/builder/collections/${second}$`)
    );
    await expect(tree.getByText("Summary")).toBeVisible();
    await panel.getByRole("textbox").fill("");
    await expect(linkTo(second)).toHaveAttribute("aria-current", "page");
    await expect(linkTo(first)).not.toHaveAttribute("aria-current", "page");
  });
});

test.describe("the user fields pages under Builders", () => {
  test("serve the list at its new address, with the trail Builders › User fields", async ({
    page,
  }) => {
    await gotoAdmin(page, "/builder/user-fields");
    const trail = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(trail.getByRole("link", { name: "Builders" })).toBeVisible();
    await expect(trail.getByText("User fields")).toBeVisible();
  });

  for (const [old, now] of [
    ["/users/fields", /\/admin\/builder\/user-fields$/],
    ["/users/fields/create", /\/admin\/builder\/user-fields\/create$/],
  ] as const) {
    test(`send ${old} to its address under Builders`, async ({ page }) => {
      await gotoAdmin(page, old);
      await expect(page).toHaveURL(now);
    });
  }

  test("send a field's old edit address to its edit page under Builders", async ({
    page,
  }) => {
    const id = "00000000-0000-4000-8000-000000000000";
    await gotoAdmin(page, `/users/fields/edit/${id}`);
    await expect(page).toHaveURL(
      new RegExp(`/admin/builder/user-fields/edit/${id}$`)
    );
  });
});
