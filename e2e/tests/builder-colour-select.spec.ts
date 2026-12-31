/**
 * Choosing several colours on the Colours tab, in the browser.
 *
 * - Shift-click chooses 17 colours; "Move to group ▸" moves them in one
 *   action, in the same order, and one Undo puts them all back.
 * - "Remove…" with a used colour and a built-in one among the chosen removes
 *   only the rest: the used one is kept and named with where it is used, and
 *   the built-in one is never removed.
 * - From the keyboard alone, Shift+Down chooses four and the bar moves them.
 * - At the panel's narrowest the bar fits, and the Colours tab with a
 *   selection passes the accessibility scan, in light and dark.
 * - A role that may read Design but not change it gets nothing to choose, and
 *   the writes the bar uses (the site style and the clean-up) refuse it.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { openDesignGroups } from "./support/design-groups";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage, writeHeaders } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";
const CLEAN_UP =
  "/admin/api/plugins/@nextlyhq/plugin-page-builder/variables/clean-up";

const NODES = [
  {
    id: "select-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the colour selection" },
  },
];

/** A colour the site made, in a group. */
const colour = (name: string, label: string, group: string, light: string) => ({
  name: `color.${name}`,
  label,
  group,
  kind: "color",
  values: { light },
});

/** Seventeen colours in "Source", then one in "Target". */
const SEVENTEEN = Array.from({ length: 17 }, (_, at) =>
  colour(
    `source-${String(at + 1)}`,
    `Source ${String(at + 1)}`,
    "Source",
    `#${(0x204060 + at * 0x050403).toString(16).padStart(6, "0")}`
  )
);
const TARGET = colour("target-1", "Target 1", "Target", "#aa3300");

interface StoredSet {
  tokens?: { name: string; group?: string }[];
  order?: string[];
}

async function storedTokens(api: APIRequestContext): Promise<StoredSet | null> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as StoredSet | null;
}

/** The colours stored in a group, in the stored order. */
async function storedIn(
  api: APIRequestContext,
  group: string
): Promise<string[]> {
  const set = await storedTokens(api);
  const inGroup = new Set(
    (set?.tokens ?? [])
      .filter(token => token.group === group)
      .map(token => token.name)
  );
  const order = set?.order ?? (set?.tokens ?? []).map(token => token.name);
  return order.filter(name => inGroup.has(name));
}

async function storedNames(api: APIRequestContext): Promise<string[]> {
  return ((await storedTokens(api))?.tokens ?? []).map(token => token.name);
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

/** The Design panel's Colours tab, opened, every group open. */
async function openColours(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Colors/ }).click();
  await openDesignGroups(panel);
  return panel;
}

/** A colour's row, by the name it shows. */
const row = (panel: Locator, name: string): Locator =>
  panel.getByRole("button", { name: new RegExp(`^${name}(,|\\.| ·|$)`) });

const bar = (panel: Locator): Locator =>
  panel.getByRole("region", { name: "Selected colors" });

/** The bar's "N selected", as drawn. */
const count = (panel: Locator): Locator =>
  bar(panel).locator(".nx-colour-selection__count");

test("moves 17 colours to another group in one action, in their order, and one Undo puts them back", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page, { tokens: [...SEVENTEEN, TARGET] });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditorWith(page, NODES, "select-text");
    const panel = await openColours(page);
    const sourceNames = SEVENTEEN.map(each => each.name);

    await row(panel, "Source 1").click({ modifiers: ["ControlOrMeta"] });
    await row(panel, "Source 17").click({ modifiers: ["Shift"] });
    await expect(count(panel)).toHaveText("17 selected");
    // The bar takes the foot's place: its Add color is gone meanwhile.
    await expect(
      panel.getByRole("button", { name: "Add color", exact: true })
    ).toHaveCount(0);

    await bar(panel).getByRole("button", { name: "Move to group ▸" }).click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: /^Source/ })
    ).toHaveAttribute("aria-disabled", "true");
    await menu.getByRole("menuitem", { name: "Target", exact: true }).click();

    await expect(bar(panel)).toHaveCount(0);
    await expect(page.getByText("Moved 17 colors to Target.")).toBeVisible();
    await expect
      .poll(() => storedIn(page.request, "Target"))
      .toEqual(["color.target-1", ...sourceNames]);
    expect(await storedIn(page.request, "Source")).toEqual([]);

    // One Undo, the editor's own, puts all 17 back where they were.
    await page.getByTitle(/^Undo/).click();
    await expect
      .poll(() => storedIn(page.request, "Source"))
      .toEqual(sourceNames);
    expect(await storedIn(page.request, "Target")).toEqual(["color.target-1"]);
  } finally {
    await seed(page, before);
  }
});

test("removes only what may go: a used colour is kept and named with where, and a built-in colour never goes", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page.request);
  let created: string | undefined;
  const SPARE = colour("spare", "Spare", "Mine", "#3a7d44");
  const USED = colour("used", "Used", "Mine", "#9b2c6f");
  try {
    await seed(page, { tokens: [SPARE, USED] });
    const title = `Uses the used colour ${Date.now()}`;
    const saved = await page.request.post(PAGES, {
      data: {
        title,
        slug: `uses-used-colour-${Date.now()}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "uses",
              type: "core/text",
              version: 1,
              props: { text: "Coloured" },
              styles: { base: { base: { color: { $token: "color.used" } } } },
            },
          ],
        },
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    created = ((await saved.json()) as { item: { id: string } }).item.id;
    await countEveryPage(page.request);

    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditorWith(page, NODES, "select-text");
    const panel = await openColours(page);
    await row(panel, "Spare").click({ modifiers: ["ControlOrMeta"] });
    await row(panel, "Used").click({ modifiers: ["ControlOrMeta"] });
    await row(panel, "Primary").click({ modifiers: ["ControlOrMeta"] });
    await expect(count(panel)).toHaveText("3 selected");

    await bar(panel).getByRole("button", { name: "Remove…" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Remove 3 colors?" });
    await expect(confirm).toContainText("Primary is built in, so it stays.");
    await confirm.getByRole("button", { name: /^Remove \d colors?$/ }).click();

    // The site judges it again and names where it is used.
    await expect(confirm.getByText(`Used is used on ${title}.`)).toBeVisible({
      timeout: 30_000,
    });
    const names = await storedNames(page.request);
    expect(names).not.toContain("color.spare");
    expect(names).toContain("color.used");
    await confirm.getByRole("button", { name: "Close" }).click();
    await expect(row(panel, "Primary")).toBeVisible();
  } finally {
    if (created !== undefined) await page.request.delete(`${PAGES}/${created}`);
    await seed(page, before);
  }
});

test("from the keyboard alone, Shift+Down chooses four and the bar moves them", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page, { tokens: [...SEVENTEEN.slice(0, 5), TARGET] });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditorWith(page, NODES, "select-text");
    const panel = await openColours(page);
    await row(panel, "Source 1").focus();
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press("Shift+ArrowDown");
    }
    await expect(count(panel)).toHaveText("4 selected");
    await expect(row(panel, "Source 4")).toBeFocused();

    const move = bar(panel).getByRole("button", { name: "Move to group ▸" });
    for (let step = 0; step < 20; step += 1) {
      if (await move.evaluate(button => button === document.activeElement)) {
        break;
      }
      await page.keyboard.press("Tab");
    }
    await expect(move).toBeFocused();
    await page.keyboard.press("Enter");
    const target = page
      .getByRole("menu")
      .getByRole("menuitem", { name: "Target", exact: true });
    for (let step = 0; step < 6; step += 1) {
      if (await target.evaluate(item => item === document.activeElement)) break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(target).toBeFocused();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => storedIn(page.request, "Target"))
      .toEqual([
        "color.target-1",
        ...SEVENTEEN.slice(0, 4).map(each => each.name),
      ]);

    // Escape lets a selection go.
    await row(panel, "Source 5").focus();
    await page.keyboard.press("Shift+ArrowUp");
    await expect(bar(panel)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar(panel)).toHaveCount(0);
  } finally {
    await seed(page, before);
  }
});

test("at the panel's narrowest the bar fits, and the tab with a selection passes the accessibility scan, in light and dark", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page, { tokens: [...SEVENTEEN.slice(0, 4), TARGET] });
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openEditorWith(page, NODES, "select-text");
      if (theme === "dark") {
        await gotoAdmin(page, "/singles/homepage", "dark");
        await page
          .locator(PAGE_BUILDER_CARD)
          .getByRole("link", { name: OPEN_BUILDER_ACTION })
          .click();
      }
      const panel = await openColours(page);
      await row(panel, "Source 1").click({ modifiers: ["ControlOrMeta"] });
      await row(panel, "Source 3").click({ modifiers: ["Shift"] });
      await expect(count(panel)).toHaveText("3 selected");
      await expectNoAxeViolations(page, {
        include: '[aria-label="Design panel"]',
      });
      // The bar sits pinned at the panel's foot: the capture is the window,
      // with the bar scrolled into it.
      await bar(panel).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`colour-select-1440-${theme}.png`),
      });

      const divider = page.getByRole("separator", { name: "Panel and canvas" });
      await divider.focus();
      await page.keyboard.press("Home");
      await expect
        .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
        .toBeLessThanOrEqual(240);
      const sideways = await bar(panel).evaluate(element => {
        const scrolled = [element, ...element.querySelectorAll("*")].find(
          each =>
            each.scrollWidth > each.clientWidth + 1 &&
            getComputedStyle(each).overflowX !== "visible" &&
            !(each.clientWidth <= 1 && each.clientHeight <= 1)
        );
        return scrolled === undefined ? null : scrolled.className;
      });
      expect(sideways, "nothing in the bar scrolls sideways").toBeNull();
      const panelBox = await panel.boundingBox();
      const barBox = await bar(panel).boundingBox();
      expect(panelBox).not.toBeNull();
      expect(barBox).not.toBeNull();
      if (panelBox !== null && barBox !== null) {
        expect(barBox.x + barBox.width).toBeLessThanOrEqual(
          panelBox.x + panelBox.width + 1
        );
      }
      // The bar sits pinned at the panel's foot: the capture is the window,
      // with the bar scrolled into it.
      await bar(panel).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`colour-select-240-${theme}.png`),
      });
      await page.keyboard.press("Escape");
    }
  } finally {
    await seed(page, before);
  }
});

test("a role that may read Design but not change it chooses nothing, and the bar's writes refuse it", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const baseURL = test.info().project.use.baseURL ?? "";
  const before = await storedTokens(page.request);
  const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    ...PAGE_EDITOR_PERMISSIONS,
    "read-components",
    "read-site-style",
  ]);
  try {
    await seed(page, { tokens: [...SEVENTEEN.slice(0, 3), TARGET] });
    const created = await page.request.post(PAGES, {
      data: {
        title: "Select read-only",
        slug: `select-read-only-${Date.now()}`,
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const pageId = ((await created.json()) as { item: { id: string } }).item.id;
    const view = await reader.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(view, `/collections/pages/${pageId}/builder?field=content`);
    await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 30_000,
    });
    const panel = await openColours(view);
    // The control: the rows are drawn, so nothing chosen is the role's doing.
    await expect(row(panel, "Source 1")).toBeVisible();
    // Read-only, a click with Cmd, Ctrl or Shift opens the color as any
    // click does, and nothing is chosen.
    for (const [name, modifier] of [
      ["Source 1", "ControlOrMeta"],
      ["Source 3", "Shift"],
    ] as const) {
      await row(panel, name).click({ modifiers: [modifier] });
      await expect(bar(panel)).toHaveCount(0);
      await view.keyboard.press("Escape");
    }

    const set = await storedTokens(page.request);
    const moved = await reader.context.request.patch(SITE_STYLE, {
      headers: await writeHeaders(reader.context.request),
      data: {
        tokens: {
          ...set,
          tokens: (set?.tokens ?? []).map(token => ({
            ...token,
            group: "Target",
          })),
        },
      },
    });
    expect(moved.status(), await moved.text()).toBe(403);
    const removed = await reader.context.request.post(CLEAN_UP, {
      headers: await writeHeaders(reader.context.request),
      data: { ids: ["color.source-1"] },
    });
    expect(removed.status(), await removed.text()).toBe(403);
    expect(await storedIn(page.request, "Source")).toEqual(
      SEVENTEEN.slice(0, 3).map(each => each.name)
    );
    await page.request.delete(`${PAGES}/${pageId}`);
  } finally {
    await reader.context.close();
    await seed(page, before);
  }
});
