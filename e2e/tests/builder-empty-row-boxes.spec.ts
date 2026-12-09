/**
 * Empty Boxes side by side in a Row, and the empty page's folded starter
 * pages, in the real editor.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - A Box set to Row in Style, then given a Box through its "+" and a second
 *   one after it from the Add panel: both new Boxes share the row
 *   evenly, each wide enough to show its dashed outline and its "+", and
 *   each "+" opens the picker aimed inside it. A new Box that starts as Fit
 *   is as wide as nothing.
 * - Two empty Boxes that are Fit in a Row still get room in the editor, and
 *   each "+" can be pressed; the published page adds them no width. A width
 *   written on the block itself would reach visitors.
 * - An empty Fill Box beside text wider than the row keeps its room in the
 *   editor. A minimum that yields to the Box's own (Fill stores 0) leaves it
 *   none.
 * - An empty page's start area keeps "＋ Add a block", "Add a saved section"
 *   and "or drag a block here", with the starter pages folded behind one
 *   line that says how many there are: the picker opened from "＋ Add a
 *   block" covers no starter tile, the line opens them in place and "Hide
 *   ready-made pages" folds them again, and a reload opens folded.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-empty-row-boxes.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { boxOf, clickBlock, structure } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const BLOCK_PAGES = "/admin/api/collections/block-pages/entries";
const ROW = "00000000-0000-4000-8000-0000000eb001";
const LEFT = "00000000-0000-4000-8000-0000000eb002";
const RIGHT = "00000000-0000-4000-8000-0000000eb003";

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A Box named "Row box", padded so it can be clicked, holding `children`. */
function rowBox(styles: object, children: readonly object[] = []) {
  return {
    id: ROW,
    type: "core/box",
    version: 1,
    name: "Row box",
    props: { as: "div" },
    styles: {
      base: {
        base: {
          minHeight: "160px",
          padding: {
            blockStart: "16px",
            blockEnd: "16px",
            inlineStart: "16px",
            inlineEnd: "16px",
          },
          ...styles,
        },
      },
    },
    slots: { children },
  };
}

/** An empty Box, as an author leaves it: Fit, nothing written. */
function emptyBox(id: string) {
  return {
    id,
    type: "core/box",
    version: 1,
    props: { as: "div" },
    slots: { children: [] },
  };
}

async function createPage(
  request: APIRequestContext,
  nodes: readonly object[],
  collection = PAGES
): Promise<{ id: string; slug: string }> {
  const t = stamp();
  const slug = `empty-row-boxes-${t}`;
  const created = await request.post(collection, {
    data: {
      title: `Empty row boxes ${t}`,
      slug,
      status: collection === PAGES ? "draft" : "published",
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), `creating the page: ${await created.text()}`).toBe(true);
  return {
    id: ((await created.json()) as { item: { id: string } }).item.id,
    slug,
  };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

function picker(page: Page): Locator {
  return page.getByRole("dialog", { name: "Add a block" });
}

/** Every empty Box's "+" in the row, in page order. */
function boxAdds(page: Page): Locator {
  return page.getByRole("button", {
    name: "Add a block, or drop one here, in Box",
    exact: true,
  });
}

async function childrenOf(page: Page, parent: string): Promise<string[]> {
  return (await structure(page))
    .filter(entry => entry.startsWith(`${parent}>`))
    .map(entry => entry.slice(parent.length + 1));
}

/** Presses each empty Box's "+" in turn: each opens the picker inside it. */
async function pressEachAdd(page: Page, count: number): Promise<void> {
  await expect(boxAdds(page)).toHaveCount(count);
  for (let index = 0; index < count; index += 1) {
    await boxAdds(page).nth(index).click();
    await expect(picker(page)).toHaveAccessibleDescription(
      "Adding inside Box, at the end"
    );
    await page.keyboard.press("Escape");
    await expect(picker(page)).toBeHidden();
  }
}

test.describe("empty Boxes in a Row", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a Box set to Row takes two new Boxes that share it evenly, each with its +", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, [rowBox({})]);
    await openBuilder(page, id);
    await expect.poll(async () => (await structure(page)).length).toBe(1);

    // Style › Layout › Arrange: Row.
    await clickBlock(page, ROW);
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Style", exact: true }).click();
    const layout = inspector.locator(
      '[data-section="layout"] [data-slot="accordion-trigger"]'
    );
    if ((await layout.getAttribute("aria-expanded")) !== "true") {
      await layout.click();
    }
    await inspector
      .locator('[data-control="arrange"]')
      .getByRole("radiogroup", { name: "Arrange", exact: true })
      .getByRole("radio", { name: "Row" })
      .click();

    // A Box through the Row box's own "+": a click.
    await page
      .getByRole("button", {
        name: "Add a block, or drop one here, in Row box",
        exact: true,
      })
      .click();
    await picker(page)
      .getByRole("gridcell", { name: "Box", exact: true })
      .click();
    await expect.poll(() => childrenOf(page, ROW)).toHaveLength(1);
    const [first] = await childrenOf(page, ROW);

    // A second through the Add panel, with the first selected and the
    // switch on "After it": after it, in the row. (The drag path starts a
    // Box as Fill the same way: `insert-drag.test.tsx`.)
    const rail = page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Add", exact: true });
    if ((await rail.getAttribute("aria-pressed")) !== "true") {
      await rail.click();
    }
    await clickBlock(page, first as string);
    const after = page
      .getByRole("group", { name: "Where the next block goes" })
      .getByRole("button", { name: "After it", exact: true });
    await after.click();
    await expect(after).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("option", { name: "Box", exact: true }).click();
    await expect.poll(() => childrenOf(page, ROW)).toHaveLength(2);
    const added = await childrenOf(page, ROW);
    expect(added[0]).toBe(first);

    // Side by side, the same width, each wide enough for its "+".
    const [left, right] = await Promise.all(
      added.map(each => boxOf(page, each))
    );
    expect(Math.abs((left?.y ?? 0) - (right?.y ?? -100))).toBeLessThan(2);
    expect(left!.x).toBeLessThan(right!.x);
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(2);
    expect(left!.width).toBeGreaterThan(100);
    // Add closed again, so each "+" is pressed with nothing over the row.
    await rail.click();
    await expect(rail).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Escape");
    await pressEachAdd(page, 2);
  });

  test("two empty Fit Boxes in a Row have room in the editor and none on the published page", async ({
    page,
  }) => {
    const nodes = [
      rowBox({ display: "flex" }, [emptyBox(LEFT), emptyBox(RIGHT)]),
    ];
    const { id } = await createPage(page.request, nodes);
    await openBuilder(page, id);
    await expect.poll(async () => (await structure(page)).length).toBe(3);
    for (const box of [LEFT, RIGHT]) {
      // In the page's own pixels, whatever the canvas's zoom.
      const width = await canvasBlock(page, box)
        .first()
        .evaluate(element => (element as HTMLElement).offsetWidth);
      expect(width, box).toBeGreaterThanOrEqual(100);
      await expect(canvasBlock(page, box).first()).toHaveCSS(
        "outline-style",
        "dashed"
      );
    }
    await pressEachAdd(page, 2);

    const { slug } = await createPage(page.request, nodes, BLOCK_PAGES);
    const response = await page.goto(`/blocks/${slug}`);
    expect(response?.status()).toBe(200);
    const inner = page.locator(
      '[class~="nx-bt-core--box"] > [class~="nx-bt-core--box"]'
    );
    await expect(inner).toHaveCount(2);
    for (const each of await inner.all()) {
      await expect(each).toHaveCSS("min-width", /^(auto|0px)$/);
      expect(
        await each.evaluate(element => element.getBoundingClientRect().width)
      ).toBe(0);
    }
  });

  test("an empty Fill Box beside text wider than the row keeps its room in the editor", async ({
    page,
  }) => {
    const words =
      "A heading long enough to be wider than the row it sits in ".repeat(4);
    const { id } = await createPage(page.request, [
      rowBox({ display: "flex" }, [
        {
          id: LEFT,
          type: "core/heading",
          version: 1,
          props: { text: words, level: "h2" },
        },
        {
          ...emptyBox(RIGHT),
          styles: {
            base: {
              base: {
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: "0",
                minWidth: "0",
              },
            },
          },
        },
      ]),
    ]);
    await openBuilder(page, id);
    await expect.poll(async () => (await structure(page)).length).toBe(3);
    const width = await canvasBlock(page, RIGHT)
      .first()
      .evaluate(element => (element as HTMLElement).offsetWidth);
    expect(width).toBeGreaterThanOrEqual(100);
    await pressEachAdd(page, 1);
  });
});

test.describe("an empty page's starter pages", () => {
  test.describe.configure({ timeout: 240_000 });

  test("fold behind one line, open in place, fold again, and open folded after a reload", async ({
    page,
  }) => {
    const { id } = await createPage(page.request, []);
    await openBuilder(page, id);
    const area = page.locator(".nx-page-start");
    await expect(area).toBeVisible({ timeout: 60_000 });
    await expect(
      area.getByRole("button", { name: "Add a block" })
    ).toBeVisible();
    await expect(
      area.getByRole("button", { name: "Add a saved section" })
    ).toHaveText("Add a saved section");
    await expect(area).toContainText("or drag a block here");
    const line = area.getByRole("button", {
      name: /^Or start from a ready-made page \(\d+\)$/,
    });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    const count = Number(
      /\((\d+)\)/.exec((await line.textContent()) ?? "")?.[1]
    );
    expect(count).toBeGreaterThan(0);
    const tiles = area.locator(".nx-page-start__tile");
    await expect(tiles).toHaveCount(0);

    // The picker from "＋ Add a block" covers no starter tile: none is drawn.
    await area.getByRole("button", { name: "Add a block" }).click();
    await expect(picker(page)).toBeVisible();
    await expect(tiles).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(picker(page)).toBeHidden();

    await line.click();
    const hide = area.getByRole("button", { name: "Hide ready-made pages" });
    await expect(hide).toHaveAttribute("aria-expanded", "true");
    await expect(tiles).toHaveCount(count);
    await hide.click();
    await expect(tiles).toHaveCount(0);

    await line.click();
    await expect(tiles).toHaveCount(count);
    await page.reload();
    await expect(page.locator(".nx-page-start")).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      page.locator(".nx-page-start").getByRole("button", {
        name: /^Or start from a ready-made page \(\d+\)$/,
      })
    ).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".nx-page-start__tile")).toHaveCount(0);
  });
});
