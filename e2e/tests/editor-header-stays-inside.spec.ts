/**
 * The document's own verbs stay in reach when the preview pane narrows the
 * editor. Narrowed past the editor's phone width, the editor draws its main
 * action and that action's menu in the bar at its foot, as a phone does, and
 * More stays in the admin's top bar: each control stays inside its bar, on
 * its one row, and inside the window.
 */
import { expect, type Locator } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { chooseFromMainMenu, phoneActionBar } from "./support/document-bar";

/** Whether every one of `controls` lies within `bar`, on its row, and within the window. */
async function allInside(bar: Locator, controls: Locator): Promise<boolean> {
  const box = await bar.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
  const edges = await controls.evaluateAll(elements =>
    elements.map(el => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    })
  );
  return edges.every(
    edge =>
      edge.left >= box.left - 1 &&
      edge.right <= Math.min(box.right, 1024) + 1 &&
      edge.top >= box.top - 1 &&
      edge.bottom <= box.bottom + 1
  );
}

test("keeps the main button and More inside the bar while the preview narrows the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  // A collection with a preview, so the editor can be narrowed beside one.
  const created = await page.request.post(
    "/admin/api/collections/block-pages/entries",
    { data: { title: "Narrow editor", slug: `narrow-editor-${Date.now()}` } }
  );
  expect(created.ok()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  await gotoAdmin(page, `/collections/block-pages/${item.id}`);
  await expect(
    page.getByRole("textbox", { name: "Title", exact: true })
  ).toHaveValue("Narrow editor", { timeout: 30_000 });

  // The preview's controls are rows of the main button's menu.
  await chooseFromMainMenu(page, "Show preview pane");
  const divider = page.getByRole("separator", { name: /^Resize the editor/ });
  await divider.focus();
  // The editor at the narrowest the divider allows.
  await page.keyboard.press("Home");

  const bar = page
    .getByRole("banner")
    .filter({ has: page.getByTestId("document-bar") });
  // The main action and its menu, in the bar at the editor's foot.
  const foot = phoneActionBar(page);
  const main = foot.getByRole("button", {
    name: /^(Publish|More ways to publish)$/,
  });
  await expect(main).toHaveCount(2);
  const more = bar.getByRole("button", { name: "More actions", exact: true });
  await expect(more).toHaveCount(1);
  // Each control lies within its bar, on its row, and within the window.
  await expect.poll(() => allInside(foot, main)).toBe(true);
  await expect.poll(() => allInside(bar, more)).toBe(true);
});
