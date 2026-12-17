/**
 * A border's width is one value with "Same on all sides", a radius keeps its
 * value across All and Corners, and a Button's Size reads "Custom" once its padding is
 * changed by hand, in the real editor and as the browser draws it.
 *
 * - A Box's Border: one Width with the toggle pressed; 2 makes every side
 *   2px. Off: Top, Right, Bottom, Left; Top 4 changes only the top, and
 *   after selecting another block and coming back the toggle is off.
 * - Corner radius: All | Corners keeps the value; Corners shows it on the
 *   four corners.
 * - A Button: Large, then its padding changed by hand: Size reads Custom,
 *   and hovering it shows the padding it holds.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-one-border-width.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { clearSelection, clickBlock, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SECTION = "00000000-0000-4000-8000-00000000e291";
const BOX = "00000000-0000-4000-8000-00000000e29a";
const BUTTON = "00000000-0000-4000-8000-00000000e29c";

/** A page holding a Section with a solid-bordered Box and a Button. */
async function createPage(request: APIRequestContext): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `One border ${stamp}`,
      slug: `one-border-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section", contained: true },
            slots: {
              children: [
                {
                  id: BOX,
                  type: "core/box",
                  version: 1,
                  props: { as: "div" },
                  // A line style, so a width draws; room to click the Box.
                  styles: {
                    base: {
                      base: {
                        border: { style: "solid" },
                        padding: {
                          blockStart: "1rem",
                          blockEnd: "1rem",
                          inlineStart: "1rem",
                          inlineEnd: "2rem",
                        },
                      },
                    },
                  },
                  slots: {
                    children: [
                      {
                        id: "00000000-0000-4000-8000-00000000e29b",
                        type: "core/text",
                        version: 1,
                        props: { text: "Inside the box" },
                      },
                    ],
                  },
                },
                {
                  id: BUTTON,
                  type: "core/button",
                  version: 1,
                  props: { label: "Press", type: "button" },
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

/** Select a block, with its Style tab's section open. */
async function selectWith(page: Page, id: string, key: string): Promise<void> {
  await clearSelection(page);
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: /^Style/ }).click();
  const header = inspector.locator(
    `[data-section="${key}"] [data-slot="accordion-trigger"]`
  );
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
}

function section(page: Page, key: string) {
  return page.getByTestId("inspector").locator(`[data-section="${key}"]`);
}

/** The Box's four border widths, as the browser draws them. */
function drawnWidths(page: Page): Promise<string[]> {
  return canvasBlock(page, BOX)
    .first()
    .evaluate(node => {
      const style = getComputedStyle(node);
      return [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ];
    });
}

test.describe("one border width, and Custom on a shortcut", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a Box's border: one Width for every side, and Top alone once split", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openEditor(page, id);
    await selectWith(page, BOX, "border");
    const border = section(page, "border").locator('[data-property="border"]');
    const same = border.getByRole("button", { name: "Same on all sides" });
    await expect(same).toHaveAttribute("aria-pressed", "true");

    // A field's name is its label, then where its value comes from.
    const width = border.getByRole("textbox", { name: /^Width\b/ });
    await width.fill("2");
    await width.press("Enter");
    await expect
      .poll(() => drawnWidths(page))
      .toEqual(["2px", "2px", "2px", "2px"]);

    await same.click();
    await expect(same).toHaveAttribute("aria-pressed", "false");
    await expect(
      border.locator(".nx-style-inspector__field-label-text")
    ).toHaveText(["Top", "Right", "Bottom", "Left", "Style", "Color"]);
    const top = border.getByRole("textbox", { name: /^Top\b/ });
    await top.fill("4");
    await top.press("Enter");
    await expect
      .poll(() => drawnWidths(page))
      .toEqual(["4px", "2px", "2px", "2px"]);

    // Away and back: the sides differ, so the toggle opens off.
    await selectWith(page, SECTION, "border");
    await selectWith(page, BOX, "border");
    await expect(
      section(page, "border").getByRole("button", { name: "Same on all sides" })
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("a radius keeps its value across All and Corners", async ({ page }) => {
    const id = await createPage(page.request);
    await openEditor(page, id);
    await selectWith(page, BOX, "border");
    const radius = section(page, "border").locator(
      '[data-property="borderRadius"]'
    );
    const forms = radius.getByRole("radiogroup");
    await expect(forms.getByRole("radio")).toHaveText(["All", "Corners"]);
    const one = radius.locator(
      ".nx-inspector__field:not([data-form-choice]) input"
    );
    await one.fill("12");
    await one.press("Enter");
    await forms.getByRole("radio", { name: "Corners" }).click();
    await expect(
      radius.locator(".nx-style-inspector__field-label-text")
    ).toHaveText(["Top left", "Top right", "Bottom left", "Bottom right"]);
    await expect
      .poll(() =>
        radius
          .locator(".nx-inspector__field:not([data-form-choice]) input")
          .evaluateAll(inputs =>
            inputs.map(input => (input as HTMLInputElement).value)
          )
      )
      .toEqual(["12", "12", "12", "12"]);
    await expect
      .poll(() =>
        canvasBlock(page, BOX)
          .first()
          .evaluate(node => getComputedStyle(node).borderTopLeftRadius)
      )
      .toBe("12px");
  });

  test("a Button's Size reads Custom after its padding is changed by hand", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openEditor(page, id);
    await selectWith(page, BUTTON, "size");
    const sizeChoices = section(page, "size").getByRole("radiogroup", {
      name: "Size",
      exact: true,
    });
    await sizeChoices.getByRole("radio", { name: "Large" }).click();
    await expect(
      sizeChoices.getByRole("radio", { name: "Large" })
    ).toHaveAttribute("aria-checked", "true");

    await selectWith(page, BUTTON, "spacing");
    const spacing = section(page, "spacing");
    await spacing
      .getByRole("button", { name: /padding top/i })
      .first()
      .click();
    const typed = page.getByRole("dialog").getByRole("textbox").first();
    await typed.fill("40");
    await typed.press("Enter");
    await page.keyboard.press("Escape");

    await selectWith(page, BUTTON, "size");
    const custom = section(page, "size")
      .getByRole("radiogroup", { name: "Size", exact: true })
      .getByRole("radio", { name: "Custom" });
    await expect(custom).toHaveAttribute("aria-checked", "true");
    await custom.hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "padding-block-start: 40px"
    );
  });
});
