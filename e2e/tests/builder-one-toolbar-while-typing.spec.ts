/**
 * While words are edited on the canvas, the block's own toolbar holds the
 * text buttons and no second toolbar is drawn: words selected on a block's
 * first line find one toolbar, and it covers none of the text being edited,
 * neither the line the words are on nor the line below. Its ⋯ holds the
 * block's actions; once the edit ends, the toolbar holds them again.
 *
 * The block is the first on the page, at the top of the canvas, where its
 * toolbar has no room above it: the place where a bar drawn for the words
 * used to meet the block's own bar and fall over the text.
 *
 * Driven through the playground's homepage Single, whose `layout` field is a
 * page builder document. Black box like the rest of `e2e/`: no product code
 * is imported.
 *
 * @module tests/builder-one-toolbar-while-typing.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { CANVAS_FRAME, canvasFrame, canvasLayer } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

const HOMEPAGE = "/admin/api/singles/homepage";
const OPEN_BUILDER_ACTION = /^Open in builder$/;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const words = (text: string) => ({
  type: "text",
  text,
  format: 0,
  style: "",
  mode: "normal",
  detail: 0,
  version: 1,
});

/** A Rich text passage of one paragraph per line given. */
function passage(...lines: string[]) {
  return {
    root: {
      type: "root",
      format: "",
      indent: 0,
      version: 1,
      direction: null,
      children: lines.map(line => ({
        type: "paragraph",
        format: "",
        indent: 0,
        version: 1,
        direction: null,
        children: [words(line)],
      })),
    },
  };
}

/** A homepage whose first block is `first`, with a Text after it. */
function layoutWith(first: Record<string, unknown>) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "first", version: 1, ...first },
      {
        id: "after",
        type: "core/text",
        version: 1,
        props: { text: "The block after it" },
      },
    ],
  };
}

async function seed(page: Page, layout: unknown): Promise<void> {
  const stored = await page.request.patch(HOMEPAGE, {
    data: { layout, _overwrite: true },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );
}

/**
 * Open the builder, select the first block and enter its words with Enter,
 * the keyboard's way in.
 */
async function enter(page: Page, passageSelector: string): Promise<Locator> {
  await gotoAdmin(page, "/singles/homepage");
  await page.getByRole("link", { name: OPEN_BUILDER_ACTION }).click();
  const text = canvasFrame(page).locator(passageSelector).first();
  await expect(text).toBeVisible({ timeout: 30_000 });
  await text.click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    canvasFrame(page).locator(`${passageSelector}[contenteditable="true"]`)
  ).toBeVisible({ timeout: 60_000 });
  return text;
}

/** Select the first two words of the caret's line: its first line here. */
async function selectFirstWords(page: Page, characters: number) {
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < characters; i++) {
    await page.keyboard.press("Shift+ArrowRight");
  }
}

/**
 * The selected words' box, in main-page coordinates: measured in the canvas
 * frame's document, then mapped out through the frame's border, padding and
 * scale.
 */
async function selectionBox(page: Page): Promise<Box> {
  const local = await canvasFrame(page)
    .locator("body")
    .evaluate(body => {
      const selection = body.ownerDocument.getSelection();
      if (selection === null || selection.rangeCount === 0) return null;
      const box = selection.getRangeAt(0).getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
  if (local === null || local.width === 0) {
    throw new Error("[e2e] no words are selected on the canvas");
  }
  const content = await page.locator(CANVAS_FRAME).evaluate(element => {
    const iframe = element as HTMLIFrameElement;
    const box = iframe.getBoundingClientRect();
    const style = iframe.ownerDocument.defaultView?.getComputedStyle(iframe);
    const scale = iframe.offsetWidth > 0 ? box.width / iframe.offsetWidth : 1;
    const padLeft = parseFloat(style?.paddingLeft ?? "0") || 0;
    const padTop = parseFloat(style?.paddingTop ?? "0") || 0;
    return {
      x: box.left + (iframe.clientLeft + padLeft) * scale,
      y: box.top + (iframe.clientTop + padTop) * scale,
      scale,
    };
  });
  return {
    x: content.x + local.x * content.scale,
    y: content.y + local.y * content.scale,
    width: local.width * content.scale,
    height: local.height * content.scale,
  };
}

/** Whether two boxes share any area: touching edges do not count. */
function overlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** The accessible names of a toolbar's buttons, in order. */
async function buttonNames(toolbar: Locator): Promise<string[]> {
  return toolbar
    .getByRole("button")
    .evaluateAll(buttons =>
      buttons.map(
        button => button.getAttribute("aria-label") ?? button.textContent ?? ""
      )
    );
}

/**
 * One toolbar is drawn over the canvas, named for the text buttons, and it
 * covers neither the selected words nor any other line of the text being
 * edited.
 */
async function expectOneToolbarClearOf(
  page: Page,
  text: Locator
): Promise<Locator> {
  const bar = page.getByRole("toolbar", { name: "Text formatting" });
  await expect(bar).toBeVisible();
  await expect(canvasLayer(page).getByRole("toolbar")).toHaveCount(1);
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toHaveCount(0);

  const selected = await selectionBox(page);
  const drawn = await bar.boundingBox();
  const passageBox = await text.boundingBox();
  expect(drawn, "the toolbar is drawn").not.toBeNull();
  expect(passageBox, "the text is drawn").not.toBeNull();
  if (drawn === null || passageBox === null) return bar;
  const seen = JSON.stringify({ selected, drawn, passageBox });
  expect(overlap(drawn, selected), `toolbar over the words: ${seen}`).toBe(
    false
  );
  expect(overlap(drawn, passageBox), `toolbar over the text: ${seen}`).toBe(
    false
  );
  return bar;
}

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.homepage] });

test.describe("one toolbar while typing", () => {
  test("a Text: its toolbar holds B, I, Link and Turn into, never over the words, with the block's actions under ⋯", async ({
    page,
  }) => {
    test.slow();
    await seed(
      page,
      layoutWith({
        type: "core/text",
        props: { text: "Your editors get a real page builder" },
      })
    );
    const text = await enter(page, '[data-nx-prop="text"]');

    // "Your editors": the first two words of the block's first line.
    await selectFirstWords(page, "Your editors".length);
    const bar = await expectOneToolbarClearOf(page, text);
    const names = await buttonNames(bar);
    expect(names.slice(0, 4)).toEqual(["Bold", "Italic", "Link", "Turn into"]);
    expect(names.at(-1)).toBe("Block actions");

    // Its ⋯ holds the block's actions.
    await bar.getByRole("button", { name: "Block actions" }).click();
    const menu = page.getByRole("menu");
    for (const action of [/^Move down/, /^Duplicate/, /^Delete/]) {
      await expect(menu.getByRole("menuitem", { name: action })).toBeVisible();
    }
    // Closing it leaves the words open.
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(
      canvasFrame(page).locator('[data-nx-prop="text"][contenteditable="true"]')
    ).toBeVisible();

    // Back to the words, then out of them: the block's actions return.
    await page.keyboard.press("Escape");
    await expect(
      canvasFrame(page).locator('[data-nx-prop="text"][contenteditable="true"]')
    ).toBeFocused();
    await page.keyboard.press("Escape");
    const blockBar = page.getByRole("toolbar", { name: "Block actions" });
    await expect(blockBar).toBeVisible();
    await expect(
      blockBar.getByRole("button", { name: "Duplicate" })
    ).toBeVisible();
    await expect(
      page.getByRole("toolbar", { name: "Text formatting" })
    ).toHaveCount(0);
  });

  test("a Rich text: its toolbar holds the headings, lists and quote too, never over the words", async ({
    page,
  }) => {
    test.slow();
    await seed(
      page,
      layoutWith({
        type: "core/rich-text",
        props: {
          content: passage(
            "Your editors get a real page builder",
            "Your developers keep a typed schema"
          ),
        },
      })
    );
    const text = await enter(page, '[data-nx-prop="content"]');

    await selectFirstWords(page, "Your editors".length);
    const bar = await expectOneToolbarClearOf(page, text);
    const names = await buttonNames(bar);
    expect(names.slice(0, 8)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Heading 2",
      "Heading 3",
      "Bullets",
      "Numbers",
      "Quote",
    ]);
    expect(names.at(-1)).toBe("Block actions");
  });
});
