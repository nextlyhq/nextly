/**
 * A Section's Padding as rows of named steps, in a real browser:
 *
 * 1. Style › Spacing shows Padding as two rows, "Top & bottom" and "Sides",
 *    each reading "Normal · site default" greyed until set; Roomy picked
 *    from the list grows the canvas and reads "Roomy" with a dot and Reset,
 *    and says how it grows; the rows fit the panel at its narrowest and
 *    pass the accessibility scan in light and dark.
 * 2. "Set each side" shows Top, Right, Bottom and Left; "Link sides" links
 *    them again with the top and left values; "Custom…" reads
 *    "Custom · 24 px"; Reset brings the site's value back, and one undo
 *    takes each step back.
 * 3. A Section's stored step reads as set on it, and a locked Section's
 *    rows are held.
 * 4. A stored Compact is tighter and Roomy airier above and below, the sides
 *    unchanged, on the canvas and the published page alike; a Normal
 *    Section keeps today's padding; at 320px nothing scrolls sideways.
 * 5. Changing Roomy's variable moves every Roomy Section.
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
import { publishDesignChanges } from "./support/design-changes";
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
  return inspector.getByRole("group", { name: "Padding" });
}

/** A row of a property's group, by its name: "Top & bottom". */
function rowOf(group: Locator, name: string): Locator {
  return group.locator(".nx-spacing-row", {
    has: group.page().locator(".nx-spacing-row__label", {
      hasText: new RegExp(`^${name}$`),
    }),
  });
}

/** What a row's picker shows. */
function shown(group: Locator, name: string): Locator {
  return rowOf(group, name).locator(".nx-spacing-row__value");
}

/** Choose an option from a row's list. */
async function choose(
  group: Locator,
  name: string,
  option: RegExp
): Promise<void> {
  await rowOf(group, name).getByRole("combobox").click();
  await group.page().getByRole("option", { name: option }).click();
}

/** The names of a group's rows, in order. */
function rowNames(group: Locator): Promise<string[]> {
  return group.locator(".nx-spacing-row__label").allTextContents();
}

async function storeTokens(page: Page, tokens: unknown): Promise<void> {
  const response = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(response.ok(), `writing the site style: ${response.status()}`).toBe(
    true
  );
  // A write of the site's design waits for Publish, as a Design edit does.
  await publishDesignChanges(page.request);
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
    await publishDesignChanges(api);
  } finally {
    await api.dispose();
  }
});

test("Padding is two rows from the site default; Roomy grows the canvas, fits the panel and passes the scan in light and dark", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await storeTokens(page, { tokens: [] });
  await openEditorWith(page, [section("sp-new", "A new band")], "sp-new-text");
  const group = await openSpacing(page, "sp-new");

  expect(await rowNames(group)).toEqual(["Top & bottom", "Sides"]);
  await expect(shown(group, "Top & bottom")).toHaveText(
    "Normal · site default"
  );
  await expect(shown(group, "Sides")).toHaveText("Normal · site default");
  // No box diagram, and no popup over the rows.
  await expect(page.locator(".nx-spacing-box")).toHaveCount(0);

  const band = await block(page, "sp-new");
  const normal = await paddingOf(band);
  await choose(group, "Top & bottom", /^Roomy/);
  await expect(shown(group, "Top & bottom")).toHaveText("Roomy");
  await expect(
    rowOf(group, "Top & bottom").getByRole("img", { name: "Set on this block" })
  ).toBeVisible();
  await expect(
    rowOf(group, "Top & bottom").getByRole("button", {
      name: "Reset Top & bottom padding",
    })
  ).toBeVisible();
  await expect(group).toContainText(
    /Roomy grows with the screen: 72 px on phones to 120 px on desktop\. Now \d+ px\./
  );
  await expect
    .poll(async () => (await paddingOf(band)).top)
    .toBeGreaterThan(normal.top);
  expect((await paddingOf(band)).left).toBe(normal.left);

  // At the panel's narrowest, and narrower still, the rows fit the panel.
  const divider = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  await divider.focus();
  await page.keyboard.press("End");
  const fits = () =>
    group.evaluate(
      element =>
        element.scrollWidth <= element.clientWidth + 1 &&
        [...element.querySelectorAll('[role="combobox"]')].every(
          picker =>
            picker.getBoundingClientRect().right <=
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

test("Set each side, Link sides, Custom… and Reset, each one step that one undo takes back", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  // Full width, not contained: a contained Section's sides are at least the
  // containment's inset, which a 24 px padding does not narrow.
  await openEditorWith(
    page,
    [section("sp-own", "An own band", {}, { contained: false })],
    "sp-own-text"
  );
  const group = await openSpacing(page, "sp-own");
  const band = await block(page, "sp-own");

  // Custom… on the sides: a number with its unit, written to both.
  await choose(group, "Sides", /^Custom…/);
  const number = rowOf(group, "Sides").getByRole("textbox", { name: "Sides" });
  await number.fill("24");
  await number.press("Enter");
  await expect(shown(group, "Sides")).toHaveText("Custom · 24 px");
  await expect.poll(async () => (await paddingOf(band)).left).toBe(24);
  expect((await paddingOf(band)).right).toBe(24);

  // Each side on its own row, with its value.
  await group.getByRole("button", { name: /Set each side/ }).click();
  expect(await rowNames(group)).toEqual(["Top", "Right", "Bottom", "Left"]);
  await expect(shown(group, "Right")).toHaveText("Custom · 24 px");
  await choose(group, "Right", /^None/);
  await expect.poll(async () => (await paddingOf(band)).right).toBe(0);

  // Linked again: the left's value goes to the right.
  await group.getByRole("button", { name: /Link sides/ }).click();
  expect(await rowNames(group)).toEqual(["Top & bottom", "Sides"]);
  await expect(shown(group, "Sides")).toHaveText("Custom · 24 px");
  await expect.poll(async () => (await paddingOf(band)).right).toBe(24);

  // Reset: the site's value, greyed, with its source.
  await rowOf(group, "Sides")
    .getByRole("button", { name: "Reset Sides padding" })
    .click();
  await expect(shown(group, "Sides")).toHaveText("Normal · site default");

  // One undo takes the reset back.
  await page.keyboard.press(UNDO);
  await expect(shown(group, "Sides")).toHaveText("Custom · 24 px");
  await page.keyboard.press(REDO);
  await expect(shown(group, "Sides")).toHaveText("Normal · site default");
});

test("a Section's stored step reads as set on it, and a locked Section's rows are held", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(
    page,
    [section("sp-step", "A stepped band", {}, { paddingPreset: "compact" })],
    "sp-step-text"
  );
  const group = await openSpacing(page, "sp-step");
  await expect(shown(group, "Top & bottom")).toHaveText("Compact");
  await expect(shown(group, "Sides")).toHaveText("Compact");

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
  const locked = await openSpacing(page, "sp-locked");
  for (const picker of await locked.getByRole("combobox").all()) {
    await expect(picker).toBeDisabled();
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
