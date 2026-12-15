/**
 * Long text is comfortable to write on the page, in a real browser: a paste
 * from Google Docs keeps its headings, lists, links, bold and italic and
 * leaves its looks behind (into a Rich text, and into a Text, which becomes
 * a Rich text holding them); Urdu typed into a Text runs right to left, and
 * a word of it can be selected and changed; and the arrow keys alone move
 * the caret from one text block into the next and back.
 *
 * Driven on a page made through the API and opened in the builder, and read
 * back from the saved page. Black box like the rest of `e2e/`: no product
 * code is imported.
 *
 * @module tests/builder-long-text
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasFrame } from "./support/canvas-frame";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** "About us", in Urdu. */
const URDU = "ہمارے بارے میں";

/** A run of words as Google Docs copies it: every look inline. */
const DOCS_RUN =
  "font-size:11pt;font-family:Georgia,serif;color:#e06666;background-color:transparent;white-space:pre-wrap;";

/** What Google Docs puts on the clipboard for a heading, words and a list. */
const GOOGLE_DOCS_HTML = [
  '<meta charset="utf-8">',
  '<b style="font-weight:normal;" id="docs-internal-guid-1f2e3d4c-7fff-0a1b-2c3d-4e5f60718293">',
  '<h2 dir="ltr" style="line-height:1.38;margin-top:18pt;text-align:center;">',
  `<span style="${DOCS_RUN}font-weight:400;">Our process</span></h2>`,
  '<p dir="ltr" style="line-height:1.38;margin-top:0pt;text-align:justify;">',
  `<span style="${DOCS_RUN}font-weight:700;">Bold words</span>`,
  `<span style="${DOCS_RUN}font-weight:400;">, </span>`,
  `<span style="${DOCS_RUN}font-style:italic;">italic words</span>`,
  `<span style="${DOCS_RUN}font-weight:400;"> and </span>`,
  '<a href="https://example.com/terms" style="text-decoration:none;">',
  '<span style="color:#1155cc;text-decoration:underline;">a link</span></a></p>',
  '<ul style="margin-top:0;padding-inline-start:48px;">',
  '<li dir="ltr" style="list-style-type:disc;color:#000000;" aria-level="1">',
  `<p dir="ltr" role="presentation"><span style="${DOCS_RUN}">Survey</span></p></li>`,
  '<li dir="ltr" style="list-style-type:disc;color:#000000;" aria-level="1">',
  `<p dir="ltr" role="presentation"><span style="${DOCS_RUN}">Report</span></p></li>`,
  "</ul></b>",
].join("");

const GOOGLE_DOCS_TEXT =
  "Our process\nBold words, italic words and a link\nSurvey\nReport";

type Json = Record<string, unknown>;

/** A paragraph of words, as a passage stores it. */
function passage(text: string): Json {
  return {
    root: {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
      ],
    },
  };
}

/** Make a draft page holding `nodes`; its id. */
async function pageWith(page: Page, nodes: readonly Json[]): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Long text ${stamp}`,
      slug: `long-text-${stamp}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** Open the page in the builder, once its first block is drawn. */
async function openBuilder(page: Page, id: string, first: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(canvasBlock(page, first)).toBeVisible({ timeout: 60_000 });
}

/** The editable words of a block while it is typed in. */
function typing(page: Page, id: string): Locator {
  // The block's own element when it carries its words (a Rich text's), or
  // the element inside it that does (a Text's).
  return canvasFrame(page).locator(
    [
      `.nx-canvas [data-nx-node="${id}"][data-nx-prop][contenteditable="true"]`,
      `.nx-canvas [data-nx-node="${id}"] [data-nx-prop][contenteditable="true"]`,
    ].join(", ")
  );
}

/**
 * Select a block and press Enter, the keyboard's way into its words. The
 * press that selects is the only pointer use: everything after is keys.
 */
async function enter(page: Page, id: string): Promise<void> {
  await canvasBlock(page, id).click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(typing(page, id)).toBeFocused({ timeout: 60_000 });
}

/** Paste `html` (and its plain words) where the caret is in a block. */
async function paste(
  page: Page,
  id: string,
  html: string,
  plain: string
): Promise<void> {
  await typing(page, id).evaluate(
    (element, data) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/html", data.html);
      clipboard.setData("text/plain", data.plain);
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clipboard,
          bubbles: true,
          cancelable: true,
        })
      );
    },
    { html, plain }
  );
}

/** Save, and wait for the page to be stored. */
async function save(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  const saved = page.waitForResponse(
    response =>
      response.url().includes("/collections/pages/entries") &&
      ["PATCH", "PUT", "POST"].includes(response.request().method()) &&
      response.ok()
  );
  await pressSave(page);
  await saved;
}

/** Every value under `node` named `key`, at any depth. */
function valuesOf(node: unknown, key: string): unknown[] {
  if (typeof node !== "object" || node === null) return [];
  const own = (node as Json)[key];
  const found: unknown[] = own === undefined ? [] : [own];
  for (const value of Object.values(node as Json)) {
    if (typeof value === "object" && value !== null)
      found.push(...valuesOf(value, key));
  }
  return found;
}

/** A stored node's words: every text run's, in order. */
function wordsOf(node: unknown): string {
  return valuesOf(node, "text")
    .filter((text): text is string => typeof text === "string")
    .join("");
}

/** The stored node with this id. */
async function storedNode(page: Page, id: string, node: string): Promise<Json> {
  const nodes = await storedPageNodes(page.request, ENTRIES, id);
  const found = nodes.find(stored => stored.id === node);
  expect(found, `the page holds ${node}`).toBeDefined();
  return found as Json;
}

/** The checks on a passage a Google Docs paste left: kept and dropped. */
async function expectDocsPasteKept(words: Locator): Promise<void> {
  await expect(words.locator("h2")).toHaveText("Our process");
  await expect(words.locator("strong", { hasText: "Bold words" })).toHaveCount(
    1
  );
  await expect(words.locator("em, i", { hasText: "italic words" })).toHaveCount(
    1
  );
  await expect(words.locator('a[href="https://example.com/terms"]')).toHaveText(
    "a link"
  );
  await expect(words.locator("ul > li")).toHaveText(["Survey", "Report"]);
  // Its looks are left behind: no inline style, no underline, no alignment.
  await expect(words.locator("[style*='color'], [style*='font']")).toHaveCount(
    0
  );
  await expect(words.locator("u, [style*='text-align']")).toHaveCount(0);
}

test.describe("long text on the page", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a paste from Google Docs into a Rich text keeps its structure and drops its looks", async ({
    page,
  }) => {
    const id = await pageWith(page, [
      {
        id: "body",
        type: "core/rich-text",
        version: 1,
        props: { content: passage("Start") },
      },
    ]);
    await openBuilder(page, id, "body");
    // Entered from the keyboard, the caret is at the end of the words.
    await enter(page, "body");

    await paste(page, "body", GOOGLE_DOCS_HTML, GOOGLE_DOCS_TEXT);

    await expectDocsPasteKept(typing(page, "body"));
    await save(page);
    const stored = await storedNode(page, id, "body");
    expect(valuesOf(stored, "type")).toEqual(
      expect.arrayContaining(["heading", "list", "link"])
    );
    expect(valuesOf(stored, "style").filter(style => style !== "")).toEqual([]);
    expect(
      valuesOf(stored, "format").filter(
        format => typeof format === "string" && format !== ""
      )
    ).toEqual([]);
  });

  test("a paste of headings and lists into a Text makes it a Rich text holding them", async ({
    page,
  }) => {
    const id = await pageWith(page, [
      {
        id: "words",
        type: "core/text",
        version: 2,
        props: { text: passage("Start") },
      },
    ]);
    await openBuilder(page, id, "words");
    await enter(page, "words");

    await paste(page, "words", GOOGLE_DOCS_HTML, GOOGLE_DOCS_TEXT);

    // Opened again as a Rich text, with the caret after the paste.
    const words = typing(page, "words");
    await expect(words).toHaveAttribute("data-nx-prop", "content", {
      timeout: 30_000,
    });
    await expect(words).toBeFocused();
    await expectDocsPasteKept(words);
    await expect(words).toContainText("Start");
    await page.keyboard.type(" and more");
    await expect(words.locator("ul > li").last()).toHaveText("Report and more");

    await save(page);
    const stored = await storedNode(page, id, "words");
    expect(stored.type).toBe("core/rich-text");
    expect(valuesOf(stored, "type")).toEqual(
      expect.arrayContaining(["heading", "list"])
    );

    // The words typed after the paste are one undo step, and the paste's
    // turn is ONE more: two undos give back the Text it was.
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await undo.click();
    await expect(canvasBlock(page, "words").locator("li").last()).toHaveText(
      "Report"
    );
    await undo.click();
    await expect(canvasBlock(page, "words").locator("h2")).toHaveCount(0);
    await expect(
      canvasFrame(page).locator(
        '.nx-canvas [data-nx-node="words"][data-nx-prop="text"], .nx-canvas [data-nx-node="words"] [data-nx-prop="text"]'
      )
    ).toHaveText("Start");
  });

  test("Urdu typed into a Text runs right to left, and a word of it is changed", async ({
    page,
  }) => {
    const id = await pageWith(page, [
      { id: "words", type: "core/text", version: 2, props: { text: "" } },
    ]);
    await openBuilder(page, id, "words");
    await enter(page, "words");

    await page.keyboard.insertText(URDU);

    const words = typing(page, "words");
    await expect(words).toHaveText(URDU);
    // Its line runs right to left while it is typed, on this English page.
    const line = words.locator("p, span").filter({ hasText: URDU }).first();
    expect(await line.evaluate(el => getComputedStyle(el).direction)).toBe(
      "rtl"
    );

    // Select its last word, "میں", from the keyboard, and change it: the
    // caret is at the end of the words, their left edge, so Shift with the
    // right arrow selects back over the word.
    for (let i = 0; i < "میں".length; i++) {
      await page.keyboard.press("Shift+ArrowRight");
    }
    expect(
      await words.evaluate(el => el.ownerDocument.getSelection()?.toString())
    ).toBe("میں");
    await page.keyboard.insertText("ہیں");
    await expect(words).toHaveText("ہمارے بارے ہیں");

    await save(page);
    const stored = await storedNode(page, id, "words");
    expect(wordsOf(stored)).toBe("ہمارے بارے ہیں");
  });

  test("the arrow keys alone move between text blocks and through them", async ({
    page,
  }) => {
    const id = await pageWith(page, [
      {
        id: "one",
        type: "core/text",
        version: 2,
        props: { text: passage("One") },
      },
      {
        id: "two",
        type: "core/text",
        version: 2,
        props: { text: passage("Two") },
      },
      {
        id: "three",
        type: "core/rich-text",
        version: 1,
        props: { content: passage("Three") },
      },
    ]);
    await openBuilder(page, id, "one");
    await enter(page, "one");

    // Entered from the keyboard, the caret is at the end of the words; on
    // into the next block, at its start. (Home and End are not used: they
    // do not move the caret on every platform.)
    await page.keyboard.press("ArrowDown");
    await expect(typing(page, "two")).toBeFocused({ timeout: 30_000 });
    await page.keyboard.type("A ");
    await expect(typing(page, "two")).toHaveText("A Two");

    // Through its words with Right, and on into the Rich text after it.
    for (let i = 0; i < "Two".length; i++)
      await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(typing(page, "three")).toBeFocused({ timeout: 30_000 });
    await page.keyboard.type("B ");
    await expect(typing(page, "three")).toHaveText("B Three");

    // And back: Left to the start and on into the block before, at its end;
    // then Up from the start of that one.
    for (let i = 0; i < "B ".length; i++)
      await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(typing(page, "two")).toBeFocused({ timeout: 30_000 });
    await page.keyboard.type("!");
    await expect(typing(page, "two")).toHaveText("A Two!");
    for (let i = 0; i < "A Two!".length; i++) {
      await page.keyboard.press("ArrowLeft");
    }
    await page.keyboard.press("ArrowUp");
    await expect(typing(page, "one")).toBeFocused({ timeout: 30_000 });
    await page.keyboard.type("?");
    await expect(typing(page, "one")).toHaveText("One?");

    // Each block keeps what was typed in it.
    await save(page);
    const words = async (node: string) =>
      wordsOf(await storedNode(page, id, node));
    expect(await words("one")).toBe("One?");
    expect(await words("two")).toBe("A Two!");
    expect(await words("three")).toBe("B Three");
  });
});
