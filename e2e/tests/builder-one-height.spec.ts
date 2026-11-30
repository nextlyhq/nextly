/**
 * A block's height is set in one place, Height in Size, in the real editor
 * and as the browser lays it out.
 *
 * - A Box in a Row: Size's Height offers Fill / Fit / Fixed, and "Inside its
 *   parent" offers no Height. Fixed shows its number in Size, and a height
 *   typed there resizes the Box.
 * - A Box in a Stack: Size's Height is a plain value field.
 * - A Section's Min height has Full screen: on, the Section is at least the
 *   frame's height and stores 100svh; off again, it is as it was.
 * - A Hero Section's Min height shows the Hero's 60 vh, which comes back
 *   after Full screen is turned on and off.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-one-height.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { clearSelection, clickBlock, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SECTION = "00000000-0000-4000-8000-00000000f291";
const BOX = "00000000-0000-4000-8000-00000000f29a";
const HERO = "look:core/section:hero";
const BOX_PADDING = {
  blockStart: "1rem",
  blockEnd: "1rem",
  inlineStart: "1rem",
  inlineEnd: "2rem",
};

/** A page holding one Section, as given, with a Box holding some words. */
async function createPage(
  request: APIRequestContext,
  sectionStyles: Record<string, string>,
  classes?: readonly string[]
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `One height ${stamp}`,
      slug: `one-height-${stamp}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section", contained: true },
            styles: { base: { base: sectionStyles } },
            ...(classes === undefined ? {} : { classes: [...classes] }),
            slots: {
              children: [
                {
                  id: BOX,
                  type: "core/box",
                  version: 1,
                  props: { as: "div" },
                  // Room at its side, where a click selects the Box rather
                  // than the words inside it.
                  styles: { base: { base: { padding: BOX_PADDING } } },
                  slots: {
                    children: [
                      {
                        id: "00000000-0000-4000-8000-00000000f29b",
                        type: "core/text",
                        version: 1,
                        props: { text: "Inside the box" },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
  });
  if (!created.ok()) {
    throw new Error(
      `creating a page failed: ${created.status()} ${await created.text()}`
    );
  }
  const id = ((await created.json()) as { item?: { id?: string } }).item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  return id;
}

async function openEditor(page: Page, id: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Opens a Style section by its key, if it is closed. */
async function openSection(page: Page, key: string): Promise<void> {
  const header = page
    .getByTestId("inspector")
    .locator(`[data-section="${key}"] [data-slot="accordion-trigger"]`);
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
}

/** Select a block, with its Style tab's Size (and Inside its parent) open. */
async function selectBlock(page: Page, id: string): Promise<void> {
  await clearSelection(page);
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: /^Style/ })
    .click();
  if (
    (await page
      .getByTestId("inspector")
      .locator('[data-section="inside-parent"]')
      .count()) > 0
  ) {
    await openSection(page, "inside-parent");
  }
  await openSection(page, "size");
}

function size(page: Page) {
  return page.getByTestId("inspector").locator('[data-section="size"]');
}

/** Every Height choice group in the panel. */
function heightChoices(page: Page) {
  return page
    .getByTestId("inspector")
    .getByRole("radiogroup", { name: "Height", exact: true });
}

/** A block's own layout height, unscaled by the canvas's zoom. */
function layoutHeight(page: Page, id: string): Promise<number> {
  return canvasBlock(page, id)
    .first()
    .evaluate(node => (node as HTMLElement).offsetHeight);
}

test.describe("one Height, in Size", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a Box in a Row offers Fill, Fit and Fixed in Size, and Fixed's number resizes it", async ({
    page,
  }) => {
    const id = await createPage(page.request, {
      display: "flex",
      flexDirection: "row",
    });
    await openEditor(page, id);
    await selectBlock(page, BOX);

    // One Height, in Size.
    await expect(heightChoices(page)).toHaveCount(1);
    const height = size(page).getByRole("radiogroup", {
      name: "Height",
      exact: true,
    });
    await expect(height.getByRole("radio")).toHaveText([
      "Fill",
      "Fit",
      "Fixed",
    ]);

    await height.getByRole("radio", { name: "Fixed", exact: true }).click();
    const field = size(page).locator('[data-property="height"] input');
    await expect(field).toHaveValue("200");
    await field.fill("120px");
    await field.press("Enter");
    await expect
      .poll(() =>
        canvasBlock(page, BOX)
          .first()
          .evaluate(node => getComputedStyle(node).height)
      )
      .toBe("120px");
  });

  test("a Box in a Stack has a plain Height field", async ({ page }) => {
    const id = await createPage(page.request, {});
    await openEditor(page, id);
    await selectBlock(page, BOX);
    await expect(heightChoices(page)).toHaveCount(0);
    await expect(
      size(page).locator('[data-property="height"] input')
    ).toBeVisible();
  });

  test("a Section's Full screen fills the frame, and off again leaves it as it was", async ({
    page,
  }) => {
    const id = await createPage(page.request, {});
    await openEditor(page, id);
    await selectBlock(page, SECTION);
    const before = await layoutHeight(page, SECTION);
    const fullScreen = size(page).getByRole("button", { name: "Full screen" });
    await expect(fullScreen).toHaveAttribute("aria-pressed", "false");

    await fullScreen.click();
    await expect(fullScreen).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        canvasBlock(page, SECTION)
          .first()
          .evaluate(element => {
            const frame = element.ownerDocument.defaultView;
            return (
              (frame?.innerHeight ?? 0) - (element as HTMLElement).offsetHeight
            );
          })
      )
      .toBeLessThanOrEqual(2);

    await fullScreen.click();
    await expect(fullScreen).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => layoutHeight(page, SECTION)).toBe(before);
  });

  test("a Hero's Min height shows its 60 vh, which comes back after Full screen", async ({
    page,
  }) => {
    const id = await createPage(page.request, {}, [HERO]);
    await openEditor(page, id);
    await selectBlock(page, SECTION);
    const minHeight = size(page).locator('[data-property="minHeight"] input');
    await expect(minHeight).toHaveAttribute("placeholder", "60");
    const fullScreen = size(page).getByRole("button", { name: "Full screen" });

    await fullScreen.click();
    await expect(minHeight).toHaveValue("100");
    await fullScreen.click();
    await expect(minHeight).toHaveValue("");
    await expect(minHeight).toHaveAttribute("placeholder", "60");
  });
});
