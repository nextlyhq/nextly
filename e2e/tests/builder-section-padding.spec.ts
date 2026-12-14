/**
 * A Section's Padding steps, None, Compact, Normal and Roomy, in a real
 * browser:
 *
 * 1. Style › Spacing shows Padding as "Top & bottom" and "Sides", each
 *    reading "Normal · site default"; Roomy is chosen from the keyboard and
 *    the canvas follows at once, the row reading Roomy with a dot and Reset
 *    and saying how it grows with the screen; the rows fit the panel at its
 *    narrowest, pass the accessibility scan in light and dark, and are held
 *    on a Section locked in Layers.
 * 2. A stored preset reads as the block's own; a custom value reads
 *    "Custom · 10 px"; a step chosen again replaces it, and one undo brings
 *    it back.
 * 3. Compact is tighter and Roomy airier above and below, the sides
 *    unchanged, on the canvas and the published page alike; a Normal Section
 *    keeps today's padding; at 320px nothing scrolls sideways.
 * 4. Changing Roomy's variable moves every Roomy Section.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  block,
  clickBlock,
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
  selection,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.homepage, LOCK.siteStyle],
});

const SITE_STYLE = "/admin/api/singles/site-style";
const ENTRIES = "/admin/api/collections/block-pages/entries";
const PAGES = "/admin/api/collections/pages/entries";
const PAGE_SLUG = "section-padding";
/** The editor's undo and redo: `mod` is Control in the suite's browser. */
const UNDO = "Control+z";
const REDO = "Control+Shift+z";
const GROWS = "72 px on phones to 120 px on desktop";

function text(id: string, words: string) {
  return { id, type: "core/text", version: 1, props: { text: words } };
}

function section(
  id: string,
  words: string,
  extra: Record<string, unknown> = {},
  props: Record<string, unknown> = {}
) {
  return {
    id,
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true, ...props },
    slots: { children: [text(`${id}-text`, words)] },
    ...extra,
  };
}

/** One Section of each kind, for the measures on both surfaces. */
const BANDS = [
  section("sp-normal", "A normal band"),
  section("sp-compact", "A compact band", {}, { paddingPreset: "compact" }),
  section("sp-roomy", "A roomy band", {}, { paddingPreset: "roomy" }),
];

/** An element's padding, in px, side by side. */
interface Padding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function paddingOf(locator: Locator): Promise<Padding> {
  return locator.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      top: parseFloat(style.paddingTop),
      bottom: parseFloat(style.paddingBottom),
      left: parseFloat(style.paddingLeft),
      right: parseFloat(style.paddingRight),
    };
  });
}

/** The Section a visitor sees holding these words. */
function liveBand(page: Page, words: string): Locator {
  return page.locator("section", { hasText: words });
}

/** Select a Section by its text and open its Style tab's Spacing section. */
async function openSpacing(page: Page, id: string): Promise<Locator> {
  await clickBlock(page, `${id}-text`);
  await page.keyboard.press("Escape");
  await expect.poll(() => selection(page)).toEqual([id]);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();
  const spacing = inspector.getByRole("button", { name: /^Spacing/ });
  if ((await spacing.getAttribute("aria-expanded")) !== "true") {
    await spacing.click();
  }
  await expect(spacing).toHaveAttribute("aria-expanded", "true");
  return inspector.locator('[data-spacing-rows="padding"]');
}

/** A padding row's picker, by its whole name ("Padding top & bottom"). */
function picker(rows: Locator, name: string): Locator {
  return rows.getByRole("combobox", { name });
}

/** The row holding a picker. */
function rowOf(rows: Locator, name: string): Locator {
  return rows.locator("[data-spacing-row]", { has: picker(rows, name) });
}

/** The steps a row's list offers, by name, in order. */
async function offered(page: Page, rows: Locator, name: string) {
  await picker(rows, name).click();
  const names = await page
    .getByRole("option")
    .locator("[data-step-name]")
    .allTextContents();
  await page.keyboard.press("Escape");
  return names;
}

async function storeTokens(page: Page, tokens: unknown): Promise<void> {
  const response = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(response.ok(), `writing the site style: ${response.status()}`).toBe(
    true
  );
}

let before: unknown;

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  const api = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    const read = await api.get(SITE_STYLE);
    const body = (await read.json()) as Record<string, unknown>;
    const item = (body.item ?? body) as Record<string, unknown>;
    const raw = item.tokens ?? null;
    before = typeof raw === "string" ? JSON.parse(raw) : raw;
    const created = await api.post(ENTRIES, {
      data: {
        title: "Section padding",
        slug: PAGE_SLUG,
        content: { formatVersion: 1, kind: "page", nodes: BANDS },
        status: "published",
      },
    });
    if (created.status() !== 409) {
      expect(
        created.ok(),
        `seeding ${PAGE_SLUG}: ${await created.text()}`
      ).toBe(true);
    }
  } finally {
    await api.dispose();
  }
});

test.afterAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) return;
  const api = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    await api.patch("/admin/api/singles/homepage", {
      data: {
        layout: { formatVersion: 1, kind: "page", nodes: [] },
        _overwrite: true,
      },
    });
    await api.patch(SITE_STYLE, {
      data: { tokens: before ?? { tokens: [] }, _overwrite: true },
    });
  } finally {
    await api.dispose();
  }
});

test("Padding reads Normal · site default, Roomy is chosen from the keyboard, the rows fit the panel and pass the scan in light and dark", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await storeTokens(page, { tokens: [] });
  await openEditorWith(page, [section("sp-new", "A new band")], "sp-new-text");
  const rows = await openSpacing(page, "sp-new");

  await expect(rows.locator(".nx-spacing-row__label")).toHaveText([
    "Top & bottom",
    "Sides",
  ]);
  for (const name of ["Padding top & bottom", "Padding sides"]) {
    await expect(picker(rows, name)).toContainText("Normal · site default");
  }
  expect(
    (await offered(page, rows, "Padding top & bottom")).slice(0, 4)
  ).toEqual(["None", "Compact", "Normal", "Roomy"]);

  // From the keyboard: the list opens on Enter, and Roomy is chosen in it.
  const band = await block(page, "sp-new");
  const normal = await paddingOf(band);
  await picker(rows, "Padding top & bottom").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: /^Roomy/ }).focus();
  await page.keyboard.press("Enter");
  await expect(picker(rows, "Padding top & bottom")).toContainText("Roomy");
  await expect
    .poll(async () => (await paddingOf(band)).top)
    .toBeGreaterThan(normal.top);
  // The sides are the site's still.
  expect((await paddingOf(band)).left).toBe(normal.left);
  const own = rowOf(rows, "Padding top & bottom");
  await expect(
    own.getByRole("img", { name: "Set on this block" })
  ).toBeVisible();
  await expect(
    own.getByRole("button", { name: "Reset Padding top & bottom" })
  ).toBeVisible();
  await expect(rows.getByText(GROWS, { exact: false })).toBeVisible();
  // Ending with its size at the canvas's width now.
  await expect(rows.getByText(/ Now \d+ px\.$/)).toBeVisible();
  // Focus is drawn where it is.
  const focused = picker(rows, "Padding top & bottom");
  await expect(focused).toBeFocused();
  expect(
    await focused.evaluate(element => getComputedStyle(element).outlineStyle)
  ).not.toBe("none");

  // At the panel's narrowest, and narrower still, the rows fit their panel.
  const divider = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  await divider.focus();
  await page.keyboard.press("End");
  const fits = () =>
    rows.evaluate(
      element =>
        element.scrollWidth <= element.clientWidth + 1 &&
        [...element.querySelectorAll('[role="combobox"]')].every(
          each =>
            each.getBoundingClientRect().right <=
            element.getBoundingClientRect().right + 1
        )
    );
  expect(await fits()).toBe(true);
  await page
    .locator(".nx-inspector")
    .evaluate(element => element.style.setProperty("width", "240px"));
  expect(await fits()).toBe(true);

  await expectNoAxeViolations(page, { include: '[data-section="spacing"]' });

  // In the builder's dark theme.
  await gotoAdmin(page, "/singles/homepage", "dark");
  await page
    .locator(PAGE_BUILDER_CARD)
    .getByRole("link", { name: OPEN_BUILDER_ACTION })
    .click();
  await expect(await block(page, "sp-new")).toBeVisible({ timeout: 30_000 });
  await openSpacing(page, "sp-new");
  await expectNoAxeViolations(page, { include: '[data-section="spacing"]' });
});

test("a stored preset reads as the block's own; a custom value reads Custom · 10 px, a step replaces it, and one undo brings it back", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(
    page,
    [section("sp-own", "An own band", {}, { paddingPreset: "compact" })],
    "sp-own-text"
  );
  const rows = await openSpacing(page, "sp-own");
  const top = picker(rows, "Padding top & bottom");
  await expect(top).toContainText("Compact");
  await expect(
    rowOf(rows, "Padding top & bottom").getByRole("img", {
      name: "Set on this block",
    })
  ).toBeVisible();

  // The author's own top and bottom padding, typed.
  await top.click();
  await page.getByRole("option", { name: /^Custom…/ }).click();
  const number = rows.getByRole("textbox", { name: "Padding top & bottom" });
  await number.fill("10");
  await number.press("Enter");
  await expect(top).toContainText("Custom · 10 px");
  const band = await block(page, "sp-own");
  await expect.poll(async () => (await paddingOf(band)).top).toBe(10);

  // Roomy replaces it, in one step.
  await top.click();
  await page.getByRole("option", { name: /^Roomy/ }).click();
  await expect(top).toContainText("Roomy");
  await expect
    .poll(async () => (await paddingOf(band)).top)
    .toBeGreaterThan(40);

  // One undo: the own value is back; redo takes it to Roomy again.
  await page.keyboard.press(UNDO);
  await expect(top).toContainText("Custom · 10 px");
  await expect.poll(async () => (await paddingOf(band)).top).toBe(10);
  await page.keyboard.press(REDO);
  await expect(top).toContainText("Roomy");
});

test("a Section locked in Layers shows its Padding held", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // On a page of its own: a locked block is kept by every later write, so on
  // the homepage it would refuse the next spec's seeding.
  const created = await page.request.post(PAGES, {
    data: {
      title: "Section padding locked",
      slug: `section-padding-locked-${Date.now()}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [section("sp-locked", "A locked band", { locked: true })],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const pageId = ((await created.json()) as { item: { id: string } }).item.id;
  await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
  await expect(await block(page, "sp-locked-text")).toBeVisible({
    timeout: 60_000,
  });
  const rows = await openSpacing(page, "sp-locked");
  for (const each of await rows.getByRole("combobox").all()) {
    await expect(each).toBeDisabled();
  }
});

test("Compact is tighter and Roomy airier above and below, sides unchanged, on the canvas and the published page alike", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await storeTokens(page, { tokens: [] });
  await page.setViewportSize({ width: 1280, height: 900 });
  // The published page, read until its render follows the stored page.
  let live: Padding[] = [];
  await expect
    .poll(
      async () => {
        await page.goto(`/blocks/${PAGE_SLUG}`);
        live = await Promise.all(
          ["A normal band", "A compact band", "A roomy band"].map(words =>
            paddingOf(liveBand(page, words))
          )
        );
        return live.map(each => each.top);
      },
      { timeout: 60_000 }
    )
    // At 1280px: today's 80px, Compact 40px, Roomy 120px.
    .toEqual([80, 40, 120]);
  const [normal, compact, roomy] = live as [Padding, Padding, Padding];
  expect([normal.bottom, compact.bottom, roomy.bottom]).toEqual([80, 40, 120]);
  for (const each of [compact, roomy]) {
    expect([each.left, each.right]).toEqual([normal.left, normal.right]);
  }

  // At a phone's 320px, nothing scrolls sideways, and Roomy is 72px.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/blocks/${PAGE_SLUG}`);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  expect((await paddingOf(liveBand(page, "A roomy band"))).top).toBe(72);

  // The canvas, from the same stored nodes.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(page, BANDS, "sp-normal-text");
  const canvas = await Promise.all(
    ["sp-normal", "sp-compact", "sp-roomy"].map(async id =>
      paddingOf(await block(page, id))
    )
  );
  const [cNormal, cCompact, cRoomy] = canvas as [Padding, Padding, Padding];
  expect(cCompact.top).toBeLessThan(cNormal.top);
  expect(cRoomy.top).toBeGreaterThan(cNormal.top);
  expect(cCompact.bottom).toBe(cCompact.top);
  expect(cRoomy.bottom).toBe(cRoomy.top);
  for (const each of [cCompact, cRoomy]) {
    expect([each.left, each.right]).toEqual([cNormal.left, cNormal.right]);
  }
});

test("changing Roomy's variable moves every Roomy Section", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await storeTokens(page, {
    tokens: [
      {
        name: "space.section-y-roomy",
        kind: "dimension",
        values: { light: "200px" },
      },
    ],
  });
  await expect
    .poll(
      async () => {
        await page.goto(`/blocks/${PAGE_SLUG}`);
        return Promise.all(
          ["A normal band", "A compact band", "A roomy band"].map(
            async words => (await paddingOf(liveBand(page, words))).top
          )
        );
      },
      { timeout: 60_000 }
    )
    .toEqual([80, 40, 200]);
  await storeTokens(page, { tokens: [] });
});
