/**
 * "Use light text", end to end: a Text added to a near-black Section shows the
 * hint and the block card's contrast warning, with no color changed before
 * the press; the press makes the Section's text light, so this Text and a
 * Heading added later both read, and says so in a toast whose Undo puts the
 * dark text back. And Section's "Dark" block style draws a band whose blocks
 * read in light text.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { layerRow, openLayers, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasFrame } from "./support/canvas-frame";
import {
  appliedStyleRow,
  blockStyleCards,
  blockStyleTiles,
} from "./support/inspector-top";
import { includingHidden, test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

const HINT = "The background here is dark, and the new text is dark too.";

/**
 * A draft page holding one Section, as the author left it: near-black, or
 * with no background of its own (for a look to give it one).
 */
async function createPage(
  request: APIRequestContext,
  background: string | null = "#111827"
): Promise<string> {
  const run = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const created = await request.post(PAGES, {
    data: {
      title: `Light text ${run}`,
      slug: `light-text-${run}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "hero",
            type: "core/section",
            version: 1,
            props: { as: "section" },
            styles: {
              base: {
                base: {
                  ...(background === null
                    ? {}
                    : { backgroundColor: background }),
                  minHeight: "200px",
                },
              },
            },
            slots: { children: [] },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating the page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Select a block from its Layers row. */
async function select(page: Page, id: string): Promise<void> {
  await openLayers(page);
  await layerRow(page, id).locator(`[data-nx-layer="${id}"]`).first().click();
  await expect.poll(() => selection(page)).toEqual([id]);
}

/** Add a block from the Add panel into what is selected. */
async function add(page: Page, label: string): Promise<void> {
  const rail = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await rail.getAttribute("aria-pressed")) !== "true") await rail.click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

/** The color the canvas draws a block's text in. */
async function textColor(page: Page, id: string): Promise<string> {
  return canvasBlock(page, id).evaluate(
    element => getComputedStyle(element).color
  );
}

/** The Section's children as the canvas draws them, by id. */
async function childIds(page: Page): Promise<string[]> {
  return canvasFrame(page)
    .locator('.nx-canvas [data-nx-node="hero"] [data-nx-node]')
    .evaluateAll(elements =>
      elements.map(element => element.getAttribute("data-nx-node") ?? "")
    );
}

/** The WCAG contrast between two computed colors, `rgb(…)` each. */
async function contrastOf(
  page: Page,
  color: string,
  ground: string
): Promise<number> {
  return page.evaluate(
    ([a, b]) => {
      const lum = (value: string) => {
        const [r = 0, g = 0, bl = 0] = (value.match(/\d+(\.\d+)?/g) ?? []).map(
          Number
        );
        const lin = (c: number) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
      };
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    },
    [color, ground] as const
  );
}

/** A color's contrast on the near-black Section, rgb(17, 24, 39). */
async function contrastOnHero(page: Page, color: string): Promise<number> {
  return contrastOf(page, color, "rgb(17, 24, 39)");
}

test.describe("Use light text", () => {
  test.describe.configure({ timeout: 180_000 });

  test("helps new text on a dark section in one click, and Undo puts it back", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, "hero");
    await add(page, "Text");

    // The hint and the warning, and no color changed yet.
    await expect(page.getByText(HINT)).toBeVisible();
    await expect(
      page.getByText(
        "Text contrast is too low: dark text on a dark background."
      )
    ).toBeVisible();
    const [textId] = await childIds(page);
    expect(textId).toBeDefined();
    const before = await textColor(page, String(textId));
    expect(await contrastOnHero(page, before)).toBeLessThan(4.5);

    await page.getByRole("button", { name: "Use light text" }).click();
    const toast = page.locator("[data-sonner-toast]", {
      hasText: "Text in Section is now light",
    });
    await expect(toast).toBeVisible();
    // Absent from a hidden copy of the page too, which a visible-only
    // locator would leave out.
    await expect(includingHidden(page).getByText(HINT)).toHaveCount(0);
    await expect
      .poll(async () =>
        contrastOnHero(page, await textColor(page, String(textId)))
      )
      .toBeGreaterThanOrEqual(4.5);

    // A Heading added later reads too, with no hint.
    await select(page, "hero");
    await add(page, "Heading");
    await expect.poll(async () => (await childIds(page)).length).toBe(2);
    const heading = (await childIds(page))[1];
    await expect
      .poll(async () =>
        contrastOnHero(page, await textColor(page, String(heading)))
      )
      .toBeGreaterThanOrEqual(4.5);
    await expect(includingHidden(page).getByText(HINT)).toHaveCount(0);

    // Undo in the toast: both dark again, and the hint is back.
    // The toast's own Undo, not the top bar's.
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(async () =>
        contrastOnHero(page, await textColor(page, String(textId)))
      )
      .toBeLessThan(4.5);
    await expect(page.getByText(HINT)).toBeVisible();
  });

  test("a Section wearing Dark keeps its blocks readable", async ({ page }) => {
    // No background of its own, so the look's band is what shows.
    const id = await createPage(page.request, null);
    await openBuilder(page, id);
    await select(page, "hero");
    await page.getByRole("tab", { name: "Style" }).click();
    // Dark, from the block style cards the "Applied style" row's Change
    // opens; the click closes them, and the row names it.
    await (await blockStyleTiles(page))
      .getByRole("radio", { name: "Dark", exact: true })
      .click();
    await expect(blockStyleCards(page)).toHaveCount(0);
    await expect(appliedStyleRow(page)).toContainText("Dark");
    await add(page, "Text");
    const [textId] = await childIds(page);
    // The look's band and the new Text's color, read from the canvas: the
    // words read on the band.
    await expect
      .poll(async () => {
        const [color, ground] = await canvasBlock(page, "hero").evaluate(
          (element, child) => [
            getComputedStyle(
              element.querySelector(`[data-nx-node="${child}"]`) ?? element
            ).color,
            getComputedStyle(element).backgroundColor,
          ],
          String(textId)
        );
        return contrastOf(page, String(color), String(ground));
      })
      .toBeGreaterThanOrEqual(4.5);
    await expect(includingHidden(page).getByText(HINT)).toHaveCount(0);
  });
});
