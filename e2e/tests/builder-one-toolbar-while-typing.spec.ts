/**
 * While words are edited on the canvas, the block's own toolbar holds the
 * text buttons and no second toolbar is drawn: words selected on a block's
 * first line find one toolbar, and it covers none of the text being edited,
 * neither the line the words are on nor the line below. Its ⋯ holds the
 * block's actions; once the edit ends, the toolbar holds them again.
 *
 * The block is the first on the page, at the top of the canvas, where its
 * toolbar has no room above it: the place where a bar drawn for the words
 * used to meet the block's own bar and fall over the text. A Text in the site
 * header, edited in place, is met there too.
 *
 * Driven through the playground's homepage Single, whose `layout` field is a
 * page builder document, and, for the header, through a header component
 * made the site's default header and a page of its own, seeded through the
 * admin API; the site's previous default header and footer are put back
 * afterwards. Black box like the
 * rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-one-toolbar-while-typing.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { CANVAS_FRAME, canvasFrame, canvasLayer } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import {
  component,
  NONE,
  partComponent,
  readSiteParts,
  setSiteParts,
  type SiteParts,
} from "./support/site-parts";
import { test } from "./support/test";

const HOMEPAGE = "/admin/api/singles/homepage";
const OPEN_BUILDER_ACTION = /^Open in builder$/;

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
/** The header Text's words, unique to this run. */
const HEADER_WORDS = `Harbor paragraph ${STAMP}`;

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

/** The id of the entry a create call answers with, once it succeeded. */
async function idOf(
  response: {
    ok(): boolean;
    status(): number;
    text(): Promise<string>;
    json(): Promise<unknown>;
  },
  what: string
): Promise<string> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

/**
 * A header holding a Text and a Button, made the site's default header with
 * no footer, and a page to open under it. Answers the page's id.
 */
async function seedHeader(page: Page): Promise<string> {
  await gotoAdmin(page, "/");
  const api = page.request;
  previousDefault = await readSiteParts(api);
  const header = await partComponent(api, {
    title: "one-toolbar-header",
    slug: `one-toolbar-header-${STAMP}`,
    area: "header",
    nodes: [
      {
        id: "tagline",
        type: "core/text",
        version: 1,
        props: { text: HEADER_WORDS },
      },
      {
        id: "shop",
        type: "core/button",
        version: 1,
        props: { label: "Shop", href: "/shop" },
      },
    ],
  });
  await setSiteParts(page, { header: component(header), footer: NONE });
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `One toolbar ${STAMP}`,
        slug: `one-toolbar-page-${STAMP}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "intro",
              type: "core/heading",
              version: 1,
              props: { text: "Welcome aboard", level: "h2" },
            },
          ],
        },
        status: "published",
      },
    }),
    "creating the page"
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

/**
 * The key that takes the caret to the start of the words. Chromium on macOS
 * does nothing with Meta+Home, so `ControlOrMeta+Home` left the caret where
 * it was there: macOS's own spelling is Meta+ArrowUp, and Control+Home is
 * the spelling everywhere else. The browser runs on the test's machine, so
 * its platform is this process's.
 */
const TO_START =
  process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home";

/** Select the first two words of the caret's line: its first line here. */
async function selectFirstWords(page: Page, characters: number) {
  await page.keyboard.press(TO_START);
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
// The header test makes its own header the site's default for a while.
test.describe.configure({
  mode: "serial",
  lock: [LOCK.homepage, LOCK.siteDefaultLayout],
});

/** The site's default header and footer before the header test, put back after it. */
let previousDefault: SiteParts | undefined;

test.afterAll(async ({ browser }) => {
  if (previousDefault === undefined) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await setSiteParts(page, previousDefault);
  } finally {
    await page.close();
  }
});

test.describe("one toolbar while typing", () => {
  test("a mouse coming onto the text buttons from the side presses the one it clicks, not the block beneath", async ({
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
    await selectFirstWords(page, "Your editors".length);
    const bar = page.getByRole("toolbar", { name: "Text formatting" });
    const turnInto = bar.getByRole("button", { name: "Turn into" });
    const button = await turnInto.boundingBox();
    if (button === null) throw new Error("Turn into is not drawn");
    // From the side panel, beside the bar, onto the button: a pointer coming
    // onto the bar from outside the selection, over the block after it.
    const y = button.y + button.height / 2;
    await page.mouse.move(5, y);
    await page.mouse.move(button.x + button.width / 2, y, { steps: 12 });
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByRole("menu", { name: "Turn into" })).toBeVisible();
    // Still editing the first block's words: nothing beneath was selected.
    await expect(text).toHaveAttribute("contenteditable", "true");
  });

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
    expect(names.slice(0, 6)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Clear formatting",
      "Turn into",
    ]);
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
    expect(names.slice(0, 10)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Clear formatting",
      "Heading 2",
      "Heading 3",
      "Bullets",
      "Numbers",
      "Quote",
    ]);
    expect(names.at(-1)).toBe("Block actions");
  });

  test("a Text in the site header, at the top of the canvas: one toolbar, never over the words", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const id = await seedHeader(page);
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 30_000,
    });
    const header = (await canvasRoot(page)).locator(
      '[data-nx-region="header"]'
    );
    await expect(header).toContainText(HEADER_WORDS, { timeout: 30_000 });

    // In header editing, the Text selected, then entered with Enter.
    await header.dblclick();
    await expect(page.locator(".nx-region-bar")).toContainText(
      "Editing the site header"
    );
    await clickBlock(page, "tagline");
    await expect(
      page.getByRole("toolbar", { name: "Block actions" })
    ).toBeVisible();
    await page.keyboard.press("Enter");
    // A Text's own element is the one made editable.
    const text = (await canvasRoot(page)).locator('[data-nx-node="tagline"]');
    await expect(
      (await canvasRoot(page)).locator(
        '[data-nx-node="tagline"][contenteditable="true"]'
      )
    ).toBeVisible({ timeout: 60_000 });

    // One word: "paragraph", the second.
    await page.keyboard.press("Home");
    for (let i = 0; i < "Harbor ".length; i++) {
      await page.keyboard.press("ArrowRight");
    }
    for (let i = 0; i < "paragraph".length; i++) {
      await page.keyboard.press("Shift+ArrowRight");
    }
    const bar = await expectOneToolbarClearOf(page, text);
    expect((await buttonNames(bar)).at(-1)).toBe("Block actions");
  });
});
