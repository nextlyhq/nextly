/**
 * The canvas changes only when the page does, and never blinks while it does:
 *
 * 1. A Button stays drawn while its settings change. Its output arrives after
 *    a promise (its link and icon are resolved), and before, every change of
 *    its background, padding or corners hid it (`display: none`) for a few frames
 *    while the new output was on its way. Every frame of the canvas is read
 *    while the settings change, and none may find the button hidden or of no
 *    size.
 * 2. Opening a Text with a double-click and pressing Escape without typing
 *    records nothing: Undo stays unavailable and the page still reads
 *    "Saved".
 *
 * Each test makes its own page, named uniquely, so no page lock is needed.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-canvas-steady-edits.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// Reads the site's devices and button look, which specs storing them change.
test.describe.configure({ lock: [LOCK.siteStyle] });

const ENTRIES = "/admin/api/collections/pages/entries";
const BUTTON = "00000000-0000-4000-8000-00000000e301";
const TEXT = "00000000-0000-4000-8000-00000000e302";

/** A draft page holding `nodes`, opened in the builder once `first` shows. */
async function openNewPage(
  page: Page,
  nodes: readonly unknown[],
  first: string
): Promise<void> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Steady edits ${stamp}`,
      slug: `steady-edits-${stamp}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const body = (await created.json()) as { item?: { id?: string } };
  const id = body.item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(canvasBlock(page, first).first()).toBeVisible({
    timeout: 60_000,
  });
}

/** The editor's Undo button. */
function undoButton(page: Page): Locator {
  return page.getByRole("button", { name: "Undo", exact: true });
}

/** A computed style of a block as the canvas draws it. */
function drawn(page: Page, id: string, property: string): Promise<string> {
  return canvasBlock(page, id)
    .first()
    .evaluate(
      (element, name) => getComputedStyle(element).getPropertyValue(name),
      property
    );
}

/**
 * Start reading every frame of the canvas: each frame the block is missing,
 * hidden or of no size is counted, until {@link framesMissing} reads it.
 */
async function watchFrames(page: Page, id: string): Promise<void> {
  await canvasBlock(page, id)
    .first()
    .evaluate((element, node) => {
      const record = window as unknown as {
        __steady?: { frames: number; missing: string[] };
      };
      const seen = { frames: 0, missing: [] as string[] };
      record.__steady = seen;
      const view = element.ownerDocument.defaultView ?? window;
      const watch = (): void => {
        seen.frames += 1;
        const shown = element.ownerDocument.querySelector<HTMLElement>(
          `.nx-canvas [data-nx-node="${node}"]`
        );
        const box = shown?.getBoundingClientRect();
        if (shown === null || box === undefined) {
          seen.missing.push("absent");
        } else if (box.width === 0 || box.height === 0) {
          seen.missing.push(
            `${Math.round(box.width)}x${Math.round(box.height)} ${shown.getAttribute("style") ?? ""}`
          );
        }
        view.requestAnimationFrame(watch);
      };
      view.requestAnimationFrame(watch);
    }, id);
}

/** The frames read since {@link watchFrames}, and those missing the block. */
function framesMissing(
  page: Page,
  id: string
): Promise<{ frames: number; missing: string[] }> {
  return canvasBlock(page, id)
    .first()
    .evaluate(element => {
      const view = element.ownerDocument.defaultView ?? window;
      const record = view as unknown as {
        __steady?: { frames: number; missing: string[] };
      };
      return record.__steady ?? { frames: 0, missing: ["not watched"] };
    });
}

/** `element`'s box once it has kept its place for half a second. */
async function steadyBox(
  element: Locator
): Promise<{ x: number; y: number; width: number; height: number }> {
  let last = "";
  for (let tries = 0; tries < 40; tries += 1) {
    const box = await element.boundingBox();
    const now = JSON.stringify(box);
    if (box !== null && now === last) return box;
    last = now;
    await element.page().waitForTimeout(500);
  }
  throw new Error("the block never kept its place");
}

/** Type `value` into a Style tab row's field and write it with Enter. */
async function enterStyle(
  page: Page,
  property: string,
  value: string
): Promise<void> {
  const field = page
    .getByTestId("inspector")
    .locator(`[data-property="${property}"] input`)
    .first();
  await field.click();
  await field.fill(value);
  await field.press("Enter");
}

test("a Button stays on the canvas while its background, padding and corners change", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openNewPage(
    page,
    [
      {
        id: BUTTON,
        type: "core/button",
        version: 1,
        props: { label: "A steady button", href: "/steady" },
      },
    ],
    BUTTON
  );
  await canvasBlock(page, BUTTON).first().click();
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style", exact: true }).click();
  for (const name of [
    /^Spacing(\s?has changes)?$/,
    /^Background(\s?has changes)?$/,
    /^Border(\s?has changes)?$/,
  ]) {
    const header = inspector.getByRole("button", { name }).first();
    if ((await header.getAttribute("aria-expanded")) !== "true") {
      await header.click();
    }
    await expect(header).toHaveAttribute("aria-expanded", "true");
  }
  await watchFrames(page, BUTTON);

  await enterStyle(page, "backgroundColor", "#cc0000");
  await expect
    .poll(() => drawn(page, BUTTON, "background-color"))
    .toBe("rgb(204, 0, 0)");
  // Padding, through its top and bottom row's own number.
  const topAndBottom = inspector
    .getByRole("group", { name: "Padding" })
    .locator(".nx-spacing-row", { hasText: "Top & bottom" });
  await topAndBottom.getByRole("combobox").click();
  await page.getByRole("option", { name: /^Custom…/ }).click();
  const padding = topAndBottom.getByRole("textbox", { name: "Top & bottom" });
  await padding.fill("24");
  await padding.press("Enter");
  await expect.poll(() => drawn(page, BUTTON, "padding-top")).toBe("24px");
  // Enter ends the number, and the row's picker is back.
  await expect(padding).toBeHidden();
  for (const radius of ["12", "2", "20"]) {
    await enterStyle(page, "borderRadius", radius);
    await expect
      .poll(() => drawn(page, BUTTON, "border-top-left-radius"))
      .toBe(`${radius}px`);
  }

  const read = await framesMissing(page, BUTTON);
  // The canvas was read frame by frame throughout, and the button was in
  // every one of them.
  expect(read.frames).toBeGreaterThan(10);
  expect(read.missing).toEqual([]);
});

test("opening a Text and pressing Escape without typing records nothing", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openNewPage(
    page,
    [
      {
        id: TEXT,
        type: "core/text",
        version: 2,
        props: {
          text: {
            root: {
              type: "root",
              children: [
                {
                  type: "paragraph",
                  children: [
                    {
                      type: "text",
                      text: "Words left as they are ",
                      format: 0,
                    },
                    { type: "text", text: "with a bold part", format: 1 },
                  ],
                },
              ],
            },
          },
        },
      },
    ],
    TEXT
  );
  const bar = page.locator('[data-topbar="end"]');
  await expect(bar.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(undoButton(page)).toBeDisabled();

  const text = canvasBlock(page, TEXT).first();
  // The site's header arrives after the page and moves it down: the Text is
  // aimed at once it keeps its place.
  const box = await steadyBox(text);
  const editing = canvasFrame(page).locator("[data-nx-editing]");
  await page.mouse.dblclick(box.x + 24, box.y + box.height / 2);
  await expect(editing).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(editing).toHaveCount(0);

  // Nothing written: no step to undo, and the page is still saved.
  await expect(undoButton(page)).toBeDisabled();
  await expect(bar.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(text).toContainText("Words left as they are with a bold part");
});
