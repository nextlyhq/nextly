/**
 * An Accordion question set to Row, in the real editor.
 *
 * - Style › Layout's Arrange is offered on a question, and Row lays its two
 *   blocks side by side under its title on the canvas.
 * - A block in that row is offered the Row's "Inside its parent" choices,
 *   and Fill takes the rest of the row.
 * - The line where an added block would land runs down between the two,
 *   across the row, as it does in any row.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-accordion-item-row.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { clearSelection, clickBlock, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasLayer } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const ACCORDION = "00000000-0000-4000-8000-00000000d210";
const QUESTION = "00000000-0000-4000-8000-00000000d211";
const FIRST = "00000000-0000-4000-8000-00000000d21a";
const SECOND = "00000000-0000-4000-8000-00000000d21b";

const PAD = {
  blockStart: "24px",
  blockEnd: "24px",
  inlineStart: "24px",
  inlineEnd: "24px",
};

/** One Text's stored words. */
function words(text: string) {
  return {
    root: {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
      ],
    },
  };
}

/**
 * A page of one open question, padded to be clickable, holding two Buttons,
 * or two Texts, which stack until the question is a row.
 */
async function createPage(
  request: APIRequestContext,
  row: boolean,
  kind: "button" | "text" = "button"
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const button = (id: string, label: string) =>
    kind === "button"
      ? { id, type: "core/button", version: 1, props: { label, href: "/" } }
      : { id, type: "core/text", version: 2, props: { text: words(label) } };
  const created = await request.post(ENTRIES, {
    data: {
      title: `Question row ${stamp}`,
      slug: `question-row-${stamp}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: ACCORDION,
            type: "core/accordion",
            version: 1,
            props: { as: "div", openMode: "many" },
            slots: {
              children: [
                {
                  id: QUESTION,
                  type: "core/accordion-item",
                  version: 1,
                  props: { title: "A question", open: true },
                  styles: {
                    base: {
                      base: {
                        padding: PAD,
                        ...(row
                          ? { display: "flex", flexDirection: "row" }
                          : {}),
                      },
                    },
                  },
                  slots: {
                    children: [
                      button(FIRST, "First"),
                      button(SECOND, "Second"),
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
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  const id = ((await created.json()) as { item?: { id?: string } }).item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  return id;
}

async function openEditor(page: Page, id: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(canvasBlock(page, FIRST)).toBeVisible({ timeout: 60_000 });
}

/** Open a Style section of the selected block. */
async function openStyle(page: Page, section: string): Promise<void> {
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: /^Style/ })
    .click();
  const header = page
    .getByTestId("inspector")
    .locator(`[data-section="${section}"] [data-slot="accordion-trigger"]`);
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
}

/** Select the question by pressing its own padding, clear of its blocks. */
async function selectQuestion(page: Page): Promise<void> {
  await clearSelection(page);
  const question = canvasBlock(page, QUESTION).first();
  const box = await question.boundingBox();
  if (box === null) throw new Error("[e2e] the question drew nothing");
  await question.click({ position: { x: box.width - 8, y: box.height - 8 } });
  await expect.poll(() => selection(page)).toEqual([QUESTION]);
}

async function selectButton(page: Page, id: string): Promise<void> {
  await clearSelection(page);
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
}

async function boxOf(page: Page, id: string) {
  const box = await canvasBlock(page, id).first().boundingBox();
  if (box === null) throw new Error(`[e2e] ${id} drew nothing`);
  return box;
}

test.describe("an Accordion question set to Row", () => {
  test.describe.configure({ timeout: 180_000 });

  test("is offered Arrange, and Row sets its blocks side by side under its title", async ({
    page,
  }) => {
    const id = await createPage(page.request, false, "text");
    await openEditor(page, id);
    const stacked = [await boxOf(page, FIRST), await boxOf(page, SECOND)];
    expect(stacked[1]!.y).toBeGreaterThan(
      stacked[0]!.y + stacked[0]!.height - 1
    );
    await selectQuestion(page);
    await openStyle(page, "layout");
    const arrange = page
      .getByTestId("inspector")
      .locator('[data-control="arrange"]')
      .getByRole("radiogroup", { name: "Arrange", exact: true });
    await arrange.getByRole("radio", { name: "Row" }).click();
    await expect(arrange.getByRole("radio", { name: "Row" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect
      .poll(async () => {
        const [first, second] = [
          await boxOf(page, FIRST),
          await boxOf(page, SECOND),
        ];
        return (
          Math.abs(first.y - second.y) < 1 && second.x > first.x + first.width
        );
      })
      .toBe(true);
    // The title keeps its own line above the row.
    const title = await canvasBlock(page, QUESTION)
      .first()
      .locator(":scope > summary")
      .boundingBox();
    if (title === null) throw new Error("[e2e] no title");
    expect((await boxOf(page, FIRST)).y).toBeGreaterThan(
      title.y + title.height - 1
    );
  });

  test("offers a block in the row the Row's Width, and Fill takes the rest of it", async ({
    page,
  }) => {
    const id = await createPage(page.request, true);
    await openEditor(page, id);
    const before = await boxOf(page, FIRST);
    await selectButton(page, FIRST);
    await openStyle(page, "inside-parent");
    const width = page
      .getByTestId("inspector")
      .locator('[data-control="inside-parent"]')
      .getByRole("radiogroup", { name: "Width", exact: true });
    await width.getByRole("radio", { name: "Fill" }).click();
    await expect(width.getByRole("radio", { name: "Fill" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect
      .poll(async () => (await boxOf(page, FIRST)).width)
      .toBeGreaterThan(before.width + 40);
    const [first, second] = [
      await boxOf(page, FIRST),
      await boxOf(page, SECOND),
    ];
    // Still one row: the second Button beside the first.
    expect(Math.abs(first.y - second.y)).toBeLessThan(1);
    expect(second.x).toBeGreaterThan(first.x + first.width - 1);
  });

  test("draws where an added block would land as a line down between the two", async ({
    page,
  }) => {
    const id = await createPage(page.request, true);
    await openEditor(page, id);
    await selectButton(page, FIRST);
    const add = page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Add", exact: true });
    if ((await add.getAttribute("aria-pressed")) !== "true") await add.click();
    await page.getByRole("option", { name: "Text", exact: true }).hover();
    const line = canvasLayer(page).locator(
      ".nx-insertion-line .nx-drop-indicator"
    );
    await expect(line).toBeVisible();
    const drawn = await line.boundingBox();
    if (drawn === null) throw new Error("[e2e] no line");
    const [first, second] = [
      await boxOf(page, FIRST),
      await boxOf(page, SECOND),
    ];
    // Down the row, not across it, between the two Buttons.
    expect(drawn.height).toBeGreaterThan(drawn.width);
    const middle = drawn.x + drawn.width / 2;
    expect(middle).toBeGreaterThan(first.x + first.width - 4);
    expect(middle).toBeLessThan(second.x + 4);
  });
});
