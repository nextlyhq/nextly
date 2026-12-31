/**
 * Formatting in a Rich text looks the same on the canvas as on the published
 * page: words bold and italic together, a bulleted list, a numbered list and
 * a quote, measured in a real browser on the page a visitor is served, on
 * the canvas, and on the canvas while the passage is edited, where the
 * shared editor draws it with markup of its own. And Clear formatting takes
 * every word format off the selected words, and only those.
 *
 * Driven through the playground's homepage Single, whose `layout` field is a
 * page builder document, and read back through its API and its published
 * page, so what is asserted is what an author and a visitor see.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-formatting-matches-page
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

const HOMEPAGE = "/admin/api/singles/homepage";
const OPEN_BUILDER_ACTION = /^Open in builder$/;

/** The element the renderer marks as carrying the passage. */
const PASSAGE = '[data-nx-prop="content"]';

const run = (text: string, format = 0) => ({
  type: "text",
  text,
  format,
  style: "",
  mode: "normal",
  detail: 0,
  version: 1,
});

const block = (type: string, children: unknown[], extra = {}) => ({
  type,
  format: "",
  indent: 0,
  version: 1,
  direction: null,
  children,
  ...extra,
});

const list = (listType: "bullet" | "number", items: string[]) =>
  block(
    "list",
    items.map((item, index) =>
      block("listitem", [run(item)], { value: index + 1 })
    ),
    { listType, start: 1, tag: listType === "bullet" ? "ul" : "ol" }
  );

/** A homepage layout holding one Rich text of the given blocks. */
function layoutWith(...blocks: unknown[]) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "passage",
        type: "core/rich-text",
        version: 1,
        props: {
          content: {
            root: block("root", blocks),
          },
        },
      },
    ],
  };
}

/**
 * A bulleted list with a list nested in it, held by an item of its own, as
 * the editor stores one.
 */
const NESTED = block(
  "list",
  [
    block("listitem", [run("Alpha")], { value: 1 }),
    block("listitem", [run("Beta")], { value: 2 }),
    block("listitem", [list("bullet", ["Gamma"])], { value: 3 }),
  ],
  { listType: "bullet", start: 1, tag: "ul" }
);

/** Words bold and italic together, two lists (one nested) and a quote. */
const FORMATTED = layoutWith(
  block("paragraph", [run("Plain "), run("both", 3), run(" end")]),
  NESTED,
  list("number", ["One", "Two"]),
  block("quote", [run("Said once")])
);

async function seed(page: Page, layout: unknown): Promise<void> {
  const stored = await page.request.patch(HOMEPAGE, {
    data: { layout, _overwrite: true },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );
}

async function openBuilder(page: Page): Promise<void> {
  await gotoAdmin(page, "/singles/homepage");
  await page.getByRole("link", { name: OPEN_BUILDER_ACTION }).click();
  await expect(canvasFrame(page).locator(PASSAGE).first()).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Enter the passage: select it, then Enter, the keyboard's way in. Aimed by
 * selection rather than a double-click, because the block bar drawn over
 * the first block on a page can take the second click.
 */
async function enterPassage(page: Page): Promise<void> {
  await canvasFrame(page).locator(PASSAGE).first().click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    canvasFrame(page).locator(`${PASSAGE}[contenteditable="true"]`)
  ).toBeVisible({ timeout: 60_000 });
}

/** Select the first `count` characters of the caret's line. */
async function selectFirst(page: Page, count: number): Promise<void> {
  await page.keyboard.press("Home");
  for (let i = 0; i < count; i++) await page.keyboard.press("Shift+ArrowRight");
}

/** How the formats are drawn inside `root`, as the browser computes them. */
type Drawn = Record<string, string>;

/**
 * Measure, inside `root`: the words "both" (from the element around their
 * text, whichever element the markup puts there), each list and its first
 * item, and the quote. Read from computed styles, so the markup may differ
 * (the editor draws words bold and italic as one `<strong>`, the page as a
 * `<strong>` around an `<em>`) and only what a reader sees is compared.
 */
async function measure(root: Locator): Promise<Drawn> {
  return root.evaluate(element => {
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    if (view === null) throw new Error("no window");
    const style = (node: Element) => view.getComputedStyle(node);
    const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let words: Element | null = null;
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      if (node.textContent === "both") words = node.parentElement;
    }
    const ul = element.querySelector("ul");
    const ol = element.querySelector("ol");
    const quote = element.querySelector("blockquote");
    if (words === null || ul === null || ol === null || quote === null)
      throw new Error("the passage is not drawn whole");
    const ulItem = ul.querySelector("li");
    const olItem = ol.querySelector("li");
    const holder = ul.querySelector("li:has(> ul)");
    if (ulItem === null || olItem === null || holder === null)
      throw new Error("no list items");
    return {
      wordsStyle: style(words).fontStyle,
      wordsWeight: style(words).fontWeight,
      bullet: style(ulItem).listStyleType,
      bulletShown: style(ulItem).display,
      bulletRoom: style(ul).paddingInlineStart,
      nestedHolder: style(holder).listStyleType,
      number: style(olItem).listStyleType,
      numberShown: style(olItem).display,
      numberRoom: style(ol).paddingInlineStart,
      lineWidth: style(quote).borderInlineStartWidth,
      lineStyle: style(quote).borderInlineStartStyle,
      lineColour: style(quote).borderInlineStartColor,
      quoteIndent: style(quote).paddingInlineStart,
      quoteStyle: style(quote).fontStyle,
    };
  });
}

/** The homepage layout as stored. */
async function storedPassage(page: Page): Promise<string> {
  const read = await page.request.get(`${HOMEPAGE}?draft=true`);
  expect(read.ok(), `reading the homepage: ${read.status()}`).toBe(true);
  const body = (await read.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const layout = (
    typeof item.layout === "string" ? JSON.parse(item.layout) : item.layout
  ) as { nodes: { props: { content: unknown } }[] };
  return JSON.stringify(layout.nodes[0]?.props.content);
}

/** Each stored run of words with its format bits, in order. */
function storedRuns(passage: string): [string, number][] {
  const runs: [string, number][] = [];
  const walk = (node: Record<string, unknown>): void => {
    if (typeof node.text === "string") {
      runs.push([node.text, typeof node.format === "number" ? node.format : 0]);
      return;
    }
    if (Array.isArray(node.children))
      for (const kid of node.children as Record<string, unknown>[]) walk(kid);
  };
  const parsed = JSON.parse(passage) as { root?: Record<string, unknown> };
  if (parsed.root !== undefined) walk(parsed.root);
  return runs;
}

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.homepage] });

test.describe("formatting in a Rich text", () => {
  test("is drawn the same on the canvas, and while edited there, as on the published page", async ({
    page,
  }) => {
    test.slow();
    await seed(page, FORMATTED);

    // The published page, as a visitor is served it.
    await page.goto("/");
    const published = page.locator(":has(> ul):has(> blockquote)").first();
    await expect(published).toBeVisible({ timeout: 30_000 });
    const onPage = await measure(published);
    // What the page is expected to show, so equal readings below are equal
    // to something: italic kept under bold, bullets, numbers and a line.
    expect(onPage).toMatchObject({
      wordsStyle: "italic",
      bullet: "disc",
      bulletShown: "list-item",
      // The item holding the nested list draws no marker beside its own.
      nestedHolder: "none",
      number: "decimal",
      numberShown: "list-item",
      lineWidth: "4px",
      lineStyle: "solid",
    });
    expect(Number(onPage.wordsWeight)).toBeGreaterThanOrEqual(600);
    expect(Number.parseFloat(onPage.bulletRoom ?? "0")).toBeGreaterThan(0);
    expect(Number.parseFloat(onPage.quoteIndent ?? "0")).toBeGreaterThan(0);

    // The canvas, drawn by the page's own renderer.
    await openBuilder(page);
    const passage = canvasFrame(page).locator(PASSAGE).first();
    expect(await measure(passage)).toEqual(onPage);

    // The canvas while the passage is edited, drawn by the shared editor.
    await enterPassage(page);
    expect(await measure(passage)).toEqual(onPage);
  });

  test("keeps words bold and italic whichever is pressed first, and draws both while edited", async ({
    page,
  }) => {
    test.slow();
    await seed(page, layoutWith(block("paragraph", [run("Hello world")])));
    await openBuilder(page);
    await enterPassage(page);
    const passage = canvasFrame(page).locator(PASSAGE).first();
    const bar = page.getByRole("toolbar", { name: "Text formatting" });

    await selectFirst(page, 5);
    await bar.getByRole("button", { name: "Italic" }).click();
    await bar.getByRole("button", { name: "Bold" }).click();
    for (const name of ["Bold", "Italic"]) {
      await expect(bar.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    const hello = passage.getByText("Hello", { exact: true });
    await expect(hello).toHaveCSS("font-style", "italic");
    expect(
      Number(await hello.evaluate(node => getComputedStyle(node).fontWeight))
    ).toBeGreaterThanOrEqual(600);
  });

  test("Clear formatting takes every format off the selected words and leaves the rest", async ({
    page,
  }) => {
    test.slow();
    await seed(
      page,
      layoutWith(block("paragraph", [run("Hello", 3), run(" world", 1)]))
    );
    await openBuilder(page);
    await enterPassage(page);
    const passage = canvasFrame(page).locator(PASSAGE).first();
    const bar = page.getByRole("toolbar", { name: "Text formatting" });

    await passage.locator("p").first().click();
    await selectFirst(page, 5);
    await expect(bar.getByRole("button", { name: "Bold" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await bar.getByRole("button", { name: "Clear formatting" }).click();
    for (const name of ["Bold", "Italic"]) {
      await expect(bar.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    // The words cleared are plain; the words after them keep their bold.
    await expect(passage.locator("strong")).toHaveText(/^\s*world$/);
    await expect(passage.locator("em")).toHaveCount(0);
    // Still editing: the press kept the caret in the words.
    await expect(
      canvasFrame(page).locator(`${PASSAGE}[contenteditable="true"]`)
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: /^(Save|Save draft|Publish)$/ })
      .first()
      .click();
    await expect
      .poll(async () => storedRuns(await storedPassage(page)), {
        timeout: 30_000,
      })
      .toEqual([
        ["Hello", 0],
        [" world", 1],
      ]);
  });
});
