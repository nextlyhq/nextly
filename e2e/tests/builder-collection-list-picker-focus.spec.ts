/**
 * A new Collection list's picker never takes focus from a field the person
 * has gone on to type in.
 *
 * The picker focuses its first collection as the collections arrive, so the
 * keyboard carries on from the Add panel to the picker. When they arrive
 * after the person has clicked into a setting's field and started typing, the
 * field keeps focus: a Backspace takes a letter, not the new list; a letter
 * switches no panel; a space picks no collection.
 *
 * The collections are held back: the builder's start-up answer is passed on
 * without them, so the picker asks their own route, and that ask waits until
 * the test lets it through. Each test fails if the picker never asked.
 *
 * Written to run on the production server (`E2E_SERVER=production`) as well
 * as on dev.
 *
 * @module tests/builder-collection-list-picker-focus.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasRoot, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

/**
 * Hold the collections the picker lists until `release`: the start-up answer
 * goes on without them, and the picker's own ask of them waits.
 */
async function holdCollections(
  page: Page
): Promise<{ asked: () => boolean; release: () => void }> {
  let asked = false;
  let release = (): void => {};
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/builder/startup**", async route => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      reads?: Record<string, unknown>;
    };
    for (const path of Object.keys(body.reads ?? {})) {
      if (path.includes("/loop-collections")) delete body.reads?.[path];
    }
    await route.fulfill({ response, json: body });
  });
  await page.route("**/plugin-page-builder/loop-collections**", async route => {
    asked = true;
    await released;
    await route.continue();
  });
  return { asked: () => asked, release };
}

/** An empty draft page of its own, and its id. */
async function emptyPage(page: Page): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(PAGES, {
    data: {
      title: `Picker focus ${stamp}`,
      slug: `picker-focus-${stamp}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes: [] },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** Add a Collection list from the Add panel, and answer its id. */
async function addList(page: Page): Promise<string> {
  const add = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await add.getAttribute("aria-pressed")) !== "true") await add.click();
  await page
    .getByRole("option", { name: "Collection list", exact: true })
    .click();
  await expect.poll(async () => (await selection(page)).length).toBe(1);
  const [id] = await selection(page);
  if (id === undefined) throw new Error("no new list");
  return id;
}

/** Which of the editor's panel buttons are pressed, by name. */
function pressedPanels(page: Page): Promise<string[]> {
  return page
    .locator('button[aria-pressed="true"]')
    .evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? "")
    );
}

/**
 * A new list whose collections are on their way, and the person in "Find a
 * setting" with "pad" typed as they arrive.
 */
async function typingAsTheCollectionsArrive(page: Page): Promise<{
  find: Locator;
  list: string;
  block: Locator;
  sources: Locator;
  panels: string[];
}> {
  const held = await holdCollections(page);
  const id = await emptyPage(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const list = await addList(page);
  await expect.poll(held.asked, { timeout: 15_000 }).toBe(true);
  const find = page.getByRole("searchbox", { name: "Find a setting" });
  await find.click();
  await page.keyboard.type("pad", { delay: 120 });
  const panels = await pressedPanels(page);
  held.release();
  // The collections are drawn: the picker has had its answer. A collection's
  // own button, since the step shows Skip while it waits as well.
  const sources = page
    .locator(".nx-first-add__plate")
    .getByRole("group", { name: "Show entries from" });
  await expect(
    sources.getByRole("button", { name: "Posts", exact: true })
  ).toBeVisible();
  const block = (await canvasRoot(page)).locator(`[data-nx-node="${list}"]`);
  return { find, list, block, sources, panels };
}

test.describe("a new Collection list's picker and a field being typed in", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a Backspace takes a letter from the field and deletes no list", async ({
    page,
  }) => {
    const { find, list, block } = await typingAsTheCollectionsArrive(page);
    await page.keyboard.type("ding", { delay: 120 });
    await page.keyboard.press("Backspace");
    await expect(find).toBeFocused();
    await expect(find).toHaveValue("paddin");
    await expect(block).toHaveCount(1);
    expect(await selection(page)).toEqual([list]);
  });

  test("letters stay in the field and switch no panel", async ({ page }) => {
    const { find, block, panels } = await typingAsTheCollectionsArrive(page);
    // A, C, D, L and P each open a panel where they reach the editor.
    await page.keyboard.type("ding colour and layout", { delay: 120 });
    await expect(find).toBeFocused();
    await expect(find).toHaveValue("padding colour and layout");
    expect(await pressedPanels(page)).toEqual(panels);
    await expect(block).toHaveCount(1);
  });

  test("a space stays in the field and picks no collection", async ({
    page,
  }) => {
    const { find, sources } = await typingAsTheCollectionsArrive(page);
    await page.keyboard.press("Space");
    await page.keyboard.type("x", { delay: 120 });
    await expect(find).toBeFocused();
    await expect(find).toHaveValue("pad x");
    // Still on its first step: no collection was picked.
    await expect(sources).toBeVisible();
  });
});
