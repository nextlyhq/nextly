/**
 * The Design panel at its narrowest, 240px, in the admin's light and dark:
 * each of its four tabs and each of its newer surfaces passes the WCAG 2.2
 * AA scan, and nothing in the panel scrolls sideways or ends past its edge.
 *
 * Scanned: Colors, Text, Spacing and Styles with every group open; the
 * Paste colors box; the bar over several chosen colors; "Start from:" in a
 * new button style; a button style's editor with its sample; and the Style
 * guide, which takes the canvas's place, at a 1280px window, the narrowest
 * the editor opens in. The style
 * editor is in the Right panel beside it, which must fit too, its sample's
 * tiles included. The import's preview is scanned at 240px by
 * `builder-variables-import.spec.ts`.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  emptyHomepage,
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { openDesignGroup, openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PANEL = '[aria-label="Design panel"]';

const NODES = [
  {
    id: "da-button",
    type: "core/button",
    version: 1,
    props: { label: "Get started" },
  },
];

/** A color the site made, in a group. */
const colour = (slug: string, label: string, group: string, light: string) => ({
  name: `color.${slug}`,
  label,
  group,
  kind: "color",
  values: { light },
});

/** Long names, so a name that should wrap is there to wrap. */
const SEEDED = {
  tokens: [
    colour("da-sun", "Sun on the long afternoon water", "Warm", "#f59e0b"),
    colour("da-sand", "Sand", "Warm", "#e7c99a"),
    colour("da-sea", "Sea", "Cool", "#0ea5e9"),
  ],
};

type Stored = Record<string, unknown>;

async function stored(page: Page): Promise<Stored> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Stored;
  return (body.item ?? body) as Stored;
}

async function write(page: Page, data: Stored): Promise<void> {
  const written = await page.request.patch(SITE_STYLE, {
    data: { ...data, _overwrite: true },
  });
  expect(written.ok(), `writing the site style: ${written.status()}`).toBe(
    true
  );
}

const panelOf = (page: Page): Locator =>
  page.getByRole("region", { name: "Design panel" });

/** The editor, in the theme asked for, with Design open at its narrowest. */
async function openNarrow(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openEditorWith(page, NODES, "da-button");
  if (theme === "dark") {
    await gotoAdmin(page, "/singles/homepage", "dark");
    await page
      .locator(PAGE_BUILDER_CARD)
      .getByRole("link", { name: OPEN_BUILDER_ACTION })
      .click();
  }
  const adminRoot = page.locator(".nextly-admin").first();
  if (theme === "dark") await expect(adminRoot).toHaveClass(/\bdark\b/);
  else await expect(adminRoot).not.toHaveClass(/\bdark\b/);
  const panel = panelOf(page);
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
  await page.getByRole("separator", { name: "Panel and canvas" }).focus();
  await page.keyboard.press("Home");
  await expect
    .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(240);
}

/**
 * What in the panel scrolls sideways, and what is drawn past its right
 * edge: each by its first class. Empty is what fits.
 *
 * A clipped box counts as past, since what a clip hides is cut off, with
 * one exception: a style sample's frame laid out at a device's width
 * (`data-device-width`), wider than the panel on purpose so the site's
 * screen-size rules answer for that device. For such a frame, what counts
 * is the strip of tiles an author sees in it, which must end inside the
 * panel.
 */
function sideways(
  panel: Locator
): Promise<{ scrolls: string[]; past: string[] }> {
  return panel.evaluate(root => {
    const name = (element: Element) =>
      `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}`;
    const edge = root.getBoundingClientRect().right;
    const all = [root, ...root.querySelectorAll("*")];
    const scrolls = all.filter(
      element =>
        element.scrollWidth > element.clientWidth + 1 &&
        ["auto", "scroll"].includes(getComputedStyle(element).overflowX)
    );
    const past = all
      .filter(element => {
        if (element.matches("iframe[data-device-width]")) return false;
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.right > edge + 1;
      })
      .map(name);
    for (const frame of root.querySelectorAll<HTMLIFrameElement>(
      "iframe[data-device-width]"
    )) {
      const strip = frame.contentDocument?.querySelector(".nx-sample-content");
      if (strip === null || strip === undefined) {
        past.push("iframe.nx-style-sample__frame (no strip of tiles)");
        continue;
      }
      // The strip and every tile in it, whose boxes are in the frame's own
      // page: moved by the frame's place in the panel.
      const right =
        frame.getBoundingClientRect().left +
        Math.max(
          ...[strip, ...strip.querySelectorAll("*")].map(
            each => each.getBoundingClientRect().right
          )
        );
      if (right > edge + 1) past.push("div.nx-sample-content");
    }
    return {
      scrolls: [...new Set(scrolls.map(name))],
      past: [...new Set(past)].slice(0, 10),
    };
  });
}

/**
 * The style editor's sample shown whole: its frame of tiles not squeezed
 * out of sight by the panel around it.
 */
async function expectSampleShown(page: Page, what: string): Promise<void> {
  const sample = page.getByRole("region", {
    name: "Sample of Outline in each state",
  });
  const [shown, tiles] = await sample.evaluate(region => [
    region.getBoundingClientRect().height,
    region.querySelector(".nx-style-sample__view")?.getBoundingClientRect()
      .height ?? 0,
  ]);
  expect(tiles, `${what}: the sample has tiles to show`).toBeGreaterThan(20);
  expect(
    shown,
    `${what}: the sample is as tall as its tiles`
  ).toBeGreaterThanOrEqual(tiles);
}

async function expectFits(panel: Locator, what: string): Promise<void> {
  expect(await sideways(panel), `${what} fits its panel`).toEqual({
    scrolls: [],
    past: [],
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`the Design panel at 240px, ${theme}`, () => {
    test.describe.configure({ timeout: 300_000 });
    let before: Stored = {};

    test.beforeEach(async ({ page }) => {
      before = await stored(page);
      await countEveryPage(page.request);
      await write(page, { tokens: SEEDED, classes: [] });
    });

    test.afterEach(async ({ page }) => {
      await emptyHomepage(page);
      await write(page, {
        tokens: before.tokens ?? null,
        classes: before.classes ?? [],
      });
    });

    test("each tab, every group open, passes the scan and fits", async ({
      page,
    }) => {
      await openNarrow(page, theme);
      const panel = panelOf(page);
      for (const tab of ["Colors", "Text", "Spacing", "Styles"]) {
        const chosen = panel.getByRole("tab", { name: new RegExp(`^${tab}`) });
        await chosen.click();
        await expect(chosen).toHaveAttribute("aria-selected", "true");
        await openDesignGroups(panel);
        await expectFits(panel, tab);
        await expectNoAxeViolations(page, { include: PANEL });
        await page.screenshot({
          path: test.info().outputPath(`design-240-${tab}-${theme}.png`),
        });
      }
    });

    test("Paste colors and the bar over chosen colors pass the scan and fit", async ({
      page,
    }) => {
      await openNarrow(page, theme);
      const panel = panelOf(page);
      await panel.getByRole("tab", { name: /^Colors/ }).click();
      await openDesignGroups(panel);

      await panel.getByRole("button", { name: "Paste colors…" }).click();
      const box = page.getByRole("dialog", { name: "Paste colors" });
      await box
        .getByLabel("One color per line", { exact: true })
        .fill("Fresh #123456\nSand #ffcc00\nnot a color");
      await expect(box.getByText("Updates Sand")).toBeVisible();
      await expectNoAxeViolations(page, { include: ".nx-paste" });
      await page.screenshot({
        path: test.info().outputPath(`design-240-paste-${theme}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(box).toBeHidden();

      const row = (name: string) =>
        panel.getByRole("button", { name: new RegExp(`^${name}(,|\\.| ·|$)`) });
      await row("Sand").click({ modifiers: ["ControlOrMeta"] });
      await row("Sea").click({ modifiers: ["ControlOrMeta"] });
      const bar = panel.getByRole("region", { name: "Selected colors" });
      await expect(bar.locator(".nx-colour-selection__count")).toHaveText(
        "2 selected"
      );
      await bar.scrollIntoViewIfNeeded();
      await expectFits(panel, "the bar");
      await expectNoAxeViolations(page, { include: PANEL });
      await page.keyboard.press("Escape");
    });

    test('"Start from:" and a button style\'s editor with its sample pass the scan', async ({
      page,
    }) => {
      await openNarrow(page, theme);
      const panel = panelOf(page);
      await panel.getByRole("tab", { name: /^Styles/ }).click();
      const blockStyles = page.getByRole("region", { name: "Block styles" });
      await openDesignGroup(blockStyles, "Button");

      await blockStyles
        .getByRole("button", { name: "New button style" })
        .click();
      const editor = page.getByRole("dialog", { name: "New button style" });
      await expect(editor.getByRole("textbox", { name: "Name" })).toBeFocused();
      await expectNoAxeViolations(page, {
        include: ".nx-block-styles__start",
      });
      await page.screenshot({
        path: test.info().outputPath(`design-240-start-from-${theme}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);

      await blockStyles
        .getByRole("list", { name: "Button styles" })
        .getByRole("button", { name: /^Outline(,|$)/ })
        .click();
      await expect(
        page.getByRole("group", { name: "Editing Outline" })
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Sample of Outline in each state" })
      ).toBeVisible();
      // The style editor and its sample are in the Right panel, beside the
      // Design panel at its narrowest; its tiles drawn before it is measured.
      await expect(
        page
          .frameLocator('iframe[title="Sample of Outline in each state"]')
          .locator(".nx-sample-content")
      ).toBeAttached();
      await expectFits(
        page.getByRole("complementary", { name: "Right panel" }),
        "the style editor"
      );
      await expectSampleShown(page, "the style editor");
      await expectFits(panel, "the Design panel beside it");
      await expectNoAxeViolations(page, { include: ".nx-look-inspector" });
      await page.screenshot({
        path: test.info().outputPath(`design-240-style-editor-${theme}.png`),
      });

      // The Right panel at its narrowest too: the sample's tiles still end
      // inside it, and the capture shows them whole.
      const right = page.getByRole("complementary", { name: "Right panel" });
      const wide = Math.round((await right.boundingBox())?.width ?? 0);
      await page
        .getByRole("separator", { name: "Canvas and right panel" })
        .focus();
      await page.keyboard.press("End");
      await expect
        .poll(async () => Math.round((await right.boundingBox())?.width ?? 0))
        .toBeLessThan(wide);
      await expectFits(right, "the style editor at its narrowest");
      await expectSampleShown(page, "the style editor at its narrowest");
      const sample = page.getByRole("region", {
        name: "Sample of Outline in each state",
      });
      await sample.scrollIntoViewIfNeeded();
      await sample.screenshot({
        path: test.info().outputPath(`sample-narrowest-${theme}.png`),
      });
    });

    test("the Style guide passes the scan at the editor's narrowest window", async ({
      page,
    }) => {
      await openNarrow(page, theme);
      // 1280px: the narrowest window the editor opens in.
      await page.setViewportSize({ width: 1280, height: 800 });
      await panelOf(page).getByRole("button", { name: "Style guide" }).click();
      const guide = page.getByRole("region", { name: "Style guide" });
      await expect(guide).toBeVisible();
      await expect(
        page
          .frameLocator('iframe[title="Style guide"]')
          .getByRole("button", { name: /^Sand / })
      ).toBeVisible({ timeout: 20_000 });
      await expectNoAxeViolations(page, { include: "[data-style-guide]" });
      await page.screenshot({
        path: test.info().outputPath(`design-1280-style-guide-${theme}.png`),
      });
      await page.keyboard.press("Escape");
    });
  });
}
