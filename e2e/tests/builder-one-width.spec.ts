/**
 * A block's width is set in one place, Width under "Inside its parent", in
 * the real editor and as the browser lays it out.
 *
 * - An Image in a Section: Width shows Fill / Fit / Fixed under Inside its
 *   parent, and Size shows Min width and Max width but no Width. Fixed shows
 *   its number there, starting at the width the Image is drawn at, and a
 *   width typed there resizes it. Size still shows no Width.
 * - In a Row, Grow, Shrink, Starting size and Order stay in view.
 * - A Button's Full width is Width's Fill: on, Width reads Fill and the
 *   Button fills its line; Fit turns Full width off again. An untouched
 *   Button reads Fit, as wide as its label, with Full width off.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-one-width.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { clearSelection, clickBlock, selection } from "./canvas/editor-driver";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SECTION = "00000000-0000-4000-8000-00000000f281";
const IMAGE = "00000000-0000-4000-8000-00000000f28a";
const BUTTON = "00000000-0000-4000-8000-00000000f28b";

/** A page holding one Section laid out as given, with an Image and a Button. */
async function createPage(
  request: APIRequestContext,
  sectionStyles: Record<string, string>
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `One width ${stamp}`,
      slug: `one-width-${stamp}`,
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
            slots: {
              children: [
                {
                  id: IMAGE,
                  type: "core/image",
                  version: 1,
                  // A picture with a size of its own (82 × 97).
                  props: { src: "/Nextly_Icon_Light.svg", alt: "Nextly" },
                },
                {
                  id: BUTTON,
                  type: "core/button",
                  version: 1,
                  props: { label: "Go", type: "button" },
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

/** Select a block, with Inside its parent and Size open in its Style tab. */
async function selectBlock(page: Page, id: string): Promise<void> {
  await clearSelection(page);
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: /^Style/ })
    .click();
  await openSection(page, "inside-parent");
  await openSection(page, "size");
}

function width(page: Page) {
  return page
    .getByTestId("inspector")
    .locator('[data-control="inside-parent"]')
    .getByRole("radiogroup", { name: "Width", exact: true });
}

async function choose(page: Page, name: string): Promise<void> {
  const choice = width(page).getByRole("radio", { name, exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
}

/** The raw rows a Style section draws, by property. */
function rows(page: Page, key: string): Promise<string[]> {
  return page
    .getByTestId("inspector")
    .locator(`[data-section="${key}"] [data-property]`)
    .evaluateAll(found =>
      found.map(row => row.getAttribute("data-property") ?? "")
    );
}

/** A block's own layout width, unscaled by the canvas's zoom. */
function layoutWidth(page: Page, id: string): Promise<number> {
  return canvasBlock(page, id)
    .first()
    .evaluate(node => (node as HTMLElement).offsetWidth);
}

test.describe("one Width, under Inside its parent", () => {
  test.describe.configure({ timeout: 180_000 });

  test("an Image's Fixed starts at its drawn width, and Size has no Width", async ({
    page,
  }) => {
    const id = await createPage(page.request, {});
    await openEditor(page, id);
    await selectBlock(page, IMAGE);

    // The choices are icons, each named for what it does.
    const choices = width(page).getByRole("radio");
    await expect(choices).toHaveCount(3);
    for (const [index, name] of ["Fill", "Fit", "Fixed"].entries()) {
      await expect(choices.nth(index)).toHaveAccessibleName(name);
    }
    await expect.poll(() => rows(page, "size")).not.toContain("width");
    expect(await rows(page, "size")).toEqual(
      expect.arrayContaining(["minWidth", "maxWidth"])
    );

    await choose(page, "Fit");
    const drawn = await layoutWidth(page, IMAGE);
    await choose(page, "Fixed");
    const size = page
      .getByTestId("inspector")
      .locator('[data-control="inside-parent"] [data-property="width"] input');
    // Its number, the unit beside it.
    await expect(size).toHaveValue(`${drawn}`);
    // Fixed at the width it was drawn at: nothing moves.
    expect(await layoutWidth(page, IMAGE)).toBe(drawn);
    await expect.poll(() => rows(page, "size")).not.toContain("width");

    await size.fill("300px");
    await size.press("Enter");
    await expect.poll(() => layoutWidth(page, IMAGE)).toBe(300);
    await expect.poll(() => rows(page, "size")).not.toContain("width");
  });

  test("a Row keeps Grow, Shrink, Starting size and Order in view", async ({
    page,
  }) => {
    const id = await createPage(page.request, {
      display: "flex",
      flexDirection: "row",
    });
    await openEditor(page, id);
    await selectBlock(page, IMAGE);
    for (const choice of ["Fill", "Fit", "Fixed"]) {
      await choose(page, choice);
      await expect
        .poll(() => rows(page, "inside-parent"))
        .toEqual(
          expect.arrayContaining([
            "flexGrow",
            "flexShrink",
            "flexBasis",
            "order",
          ])
        );
    }
  });

  test("a Button's Full width is Width's Fill", async ({ page }) => {
    const id = await createPage(page.request, {});
    await openEditor(page, id);
    await selectBlock(page, BUTTON);

    const fullWidth = page
      .getByTestId("inspector")
      .locator('[data-section="size"]')
      .getByRole("switch", { name: "Full width" });
    // Untouched: as wide as its label.
    await expect(fullWidth).toHaveAttribute("aria-checked", "false");
    await expect(
      width(page).getByRole("radio", { name: "Fit", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    const label = await layoutWidth(page, BUTTON);

    await fullWidth.click();
    await expect(fullWidth).toHaveAttribute("aria-checked", "true");
    await expect(
      width(page).getByRole("radio", { name: "Fill", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() => layoutWidth(page, BUTTON))
      .toBeGreaterThan(label + 100);

    await choose(page, "Fit");
    await expect(fullWidth).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => layoutWidth(page, BUTTON)).toBe(label);
  });
});
