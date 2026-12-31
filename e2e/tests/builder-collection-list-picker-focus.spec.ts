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
import { findSettingField } from "./support/inspector-top";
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
  // The search row opened from its ⌕, then the field clicked as a person
  // would before typing.
  const find = await findSettingField(page);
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

/**
 * Add a Collection list from the Add panel's search, by typing its name and
 * pressing Enter, as a person on the keyboard does; the search, and its id.
 */
async function addListFromSearch(
  page: Page
): Promise<{ search: Locator; list: string }> {
  const add = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await add.getAttribute("aria-pressed")) !== "true") await add.click();
  const search = page.getByRole("combobox", { name: "Insert a block" });
  await search.click();
  await page.keyboard.type("Collection list", { delay: 60 });
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await selection(page)).length).toBe(1);
  const [list] = await selection(page);
  if (list === undefined) throw new Error("no new list");
  return { search, list };
}

/** What has focus in the editor's document, by tag and name. */
function focusedNow(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const name =
      active?.getAttribute("aria-label") ?? active?.textContent?.trim() ?? "";
    return `${active?.tagName.toLowerCase() ?? "none"}[${name.slice(0, 40)}]`;
  });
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

test.describe("a new Collection list added from the Add panel's search", () => {
  test.describe.configure({ timeout: 180_000 });

  /** An empty page, the collections held, the builder open. */
  async function openHeld(page: Page) {
    const held = await holdCollections(page);
    const id = await emptyPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    return held;
  }

  const posts = (page: Page): Locator =>
    page
      .locator(".nx-first-add__plate")
      .getByRole("group", { name: "Show entries from" })
      .getByRole("button", { name: "Posts", exact: true });

  test("Enter in the search, and the first collection takes focus as they arrive", async ({
    page,
  }) => {
    const held = await openHeld(page);
    await addListFromSearch(page);
    await expect.poll(held.asked, { timeout: 15_000 }).toBe(true);
    console.log(
      `[picker] focus after Enter in the search: ${await focusedNow(page)}`
    );
    held.release();
    await expect(posts(page)).toBeVisible();
    await expect(
      page
        .locator(".nx-first-add__plate")
        .getByRole("group", { name: "Show entries from" })
        .getByRole("button")
        .first()
    ).toBeFocused();
  });

  test("typing in the search after Enter keeps focus there as they arrive", async ({
    page,
  }) => {
    const held = await openHeld(page);
    const { search, list } = await addListFromSearch(page);
    await expect.poll(held.asked, { timeout: 15_000 }).toBe(true);
    await search.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("hea", { delay: 120 });
    held.release();
    await expect(posts(page)).toBeVisible();
    await page.keyboard.type("ding", { delay: 120 });
    await page.keyboard.press("Backspace");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("headin");
    await expect(
      (await canvasRoot(page)).locator(`[data-nx-node="${list}"]`)
    ).toHaveCount(1);
  });
});
