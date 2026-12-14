/**
 * Formatting in a Rich text draws the same on the canvas as on the published
 * page: words both bold and italic show both, bullets and numbers show their
 * markers, and a quote shows its line, while the passage is edited as well as
 * when it is not. In a real browser, because what is compared is what each
 * surface computes from its own styles: the canvas frame loads none of the
 * admin's, and the site's reset takes list markers away.
 *
 * Driven through the playground's homepage Single, whose `layout` field is a
 * page builder document, and its published page at `/`.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-formatting-matches-the-page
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

/** The class every Rich text's root wears on the published page. */
const RICH_TEXT = ".nx-bt-core--rich-text";

/** Bold and italic, as the stored format bits say them. */
const BOLD_ITALIC = 1 | 2;

const words = (text: string, format = 0) => ({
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
  ...extra,
  children,
});

const list = (listType: "bullet" | "number", text: string) =>
  block("list", [block("listitem", [words(text)], { value: 1 })], {
    listType,
    start: 1,
    tag: listType === "bullet" ? "ul" : "ol",
  });

/**
 * A homepage layout holding one Rich text: words both bold and italic, a
 * bulleted list, a numbered list and a quote, then a paragraph to type in.
 */
function layout() {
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
            root: block("root", [
              block("paragraph", [words("Plain "), words("Both", BOLD_ITALIC)]),
              list("bullet", "Bulleted"),
              list("number", "Numbered"),
              block("quote", [words("Quoted")]),
              block("paragraph", [words("Type here")]),
            ]),
          },
        },
      },
    ],
  };
}

async function seed(page: Page): Promise<void> {
  const stored = await page.request.patch(HOMEPAGE, {
    data: { layout: layout(), _overwrite: true },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );
}

/** What a surface draws for each format, read from its computed styles. */
interface Drawn {
  readonly bothWeight: number;
  readonly bothStyle: string;
  readonly bullets: string;
  readonly numbers: string;
  readonly quoteLineStyle: string;
  readonly quoteLineWidth: number;
}

/** Read what the passage under `root` draws, on whichever surface it is. */
async function drawnIn(root: Locator): Promise<Drawn> {
  return root.evaluate(element => {
    const textElement = (text: string): Element => {
      const walker = element.ownerDocument.createTreeWalker(element, 4);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent === text && node.parentElement)
          return node.parentElement;
      }
      throw new Error(`"${text}" is not drawn`);
    };
    const style = (found: Element | null): CSSStyleDeclaration => {
      if (found === null) throw new Error("an element is not drawn");
      return getComputedStyle(found);
    };
    const both = style(textElement("Both"));
    const quote = style(element.querySelector("blockquote"));
    return {
      bothWeight: Number(both.fontWeight),
      bothStyle: both.fontStyle,
      bullets: style(element.querySelector("ul")).listStyleType,
      numbers: style(element.querySelector("ol")).listStyleType,
      quoteLineStyle: quote.borderLeftStyle,
      quoteLineWidth: Number.parseFloat(quote.borderLeftWidth),
    };
  });
}

/** What every surface must draw: both marks, markers and a quote line. */
function expectDrawnAsFormatted(drawn: Drawn, where: string): void {
  expect(drawn.bothWeight, `bold, ${where}`).toBeGreaterThanOrEqual(600);
  expect(drawn.bothStyle, `italic, ${where}`).toBe("italic");
  expect(drawn.bullets, `bullets, ${where}`).toBe("disc");
  expect(drawn.numbers, `numbers, ${where}`).toBe("decimal");
  expect(drawn.quoteLineStyle, `quote line, ${where}`).toBe("solid");
  expect(drawn.quoteLineWidth, `quote line, ${where}`).toBeGreaterThan(0);
}

async function openBuilder(page: Page): Promise<void> {
  await gotoAdmin(page, "/singles/homepage");
  await page.getByRole("link", { name: OPEN_BUILDER_ACTION }).click();
  await expect(canvasFrame(page).locator(PASSAGE).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** Enter the passage: select it, then Enter, the keyboard's way in. */
async function enterPassage(page: Page): Promise<Locator> {
  await canvasFrame(page).locator(PASSAGE).first().click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const editing = canvasFrame(page).locator(
    `${PASSAGE}[contenteditable="true"]`
  );
  await expect(editing).toBeVisible({ timeout: 60_000 });
  return editing;
}

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.homepage] });

test.describe("formatting in a Rich text", () => {
  test("draws the same on the canvas, while edited and not, as on the published page", async ({
    page,
  }) => {
    test.slow();
    await seed(page);

    await page.goto("/");
    const published = page.locator(RICH_TEXT).first();
    await expect(published).toContainText("Both", { timeout: 30_000 });
    const onPage = await drawnIn(published);
    expectDrawnAsFormatted(onPage, "on the published page");

    await openBuilder(page);
    const onCanvas = await drawnIn(canvasFrame(page).locator(PASSAGE).first());
    expectDrawnAsFormatted(onCanvas, "on the canvas");
    expect(onCanvas).toEqual(onPage);

    const editing = await enterPassage(page);
    const whileEdited = await drawnIn(editing);
    expectDrawnAsFormatted(whileEdited, "while edited on the canvas");
    expect(whileEdited).toEqual(onPage);
  });

  test("keeps words both bold and italic, pressed I then B, and says both on", async ({
    page,
  }) => {
    test.slow();
    await seed(page);
    await openBuilder(page);
    const editing = await enterPassage(page);
    const bar = page.getByRole("toolbar", { name: "Text formatting" });

    // "Type here", the last line: select its first word.
    await editing.locator(":scope > *").last().click();
    await page.keyboard.press("Home");
    for (let i = 0; i < "Type".length; i++)
      await page.keyboard.press("Shift+ArrowRight");
    await bar.getByRole("button", { name: "Italic" }).click();
    await bar.getByRole("button", { name: "Bold" }).click();
    for (const name of ["Italic", "Bold"]) {
      await expect(bar.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    const drawn = await editing.evaluate(element => {
      const walker = element.ownerDocument.createTreeWalker(element, 4);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent === "Type" && node.parentElement) {
          const style = getComputedStyle(node.parentElement);
          return { weight: Number(style.fontWeight), style: style.fontStyle };
        }
      }
      return null;
    });
    expect(drawn?.weight).toBeGreaterThanOrEqual(600);
    expect(drawn?.style).toBe("italic");
  });

  test("draws a list and a quote at once as its button is pressed, and takes it off again", async ({
    page,
  }) => {
    test.slow();
    await seed(page);
    await openBuilder(page);
    const editing = await enterPassage(page);
    const bar = page.getByRole("toolbar", { name: "Text formatting" });
    const lastLine = editing.locator(":scope > *").last();

    for (const [name, selector] of [
      ["Bullets", "ul"],
      ["Numbers", "ol"],
      ["Quote", "blockquote"],
    ] as const) {
      await lastLine.click();
      await bar.getByRole("button", { name }).click();
      await expect(bar.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      const made = editing.locator(selector).last();
      await expect(made).toContainText("Type here");
      const drawn = await made.evaluate(element => {
        const style = getComputedStyle(element);
        return {
          marker: style.listStyleType,
          line: style.borderLeftStyle,
        };
      });
      if (selector === "blockquote") expect(drawn.line).toBe("solid");
      else expect(drawn.marker).toBe(selector === "ul" ? "disc" : "decimal");
      await bar.getByRole("button", { name }).click();
      await expect(bar.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      await expect(editing.locator(":scope > p").last()).toHaveText(
        "Type here"
      );
    }
  });
});
