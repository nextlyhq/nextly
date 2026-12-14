/**
 * Editing a passage on the canvas, in a real browser.
 *
 * Two behaviours of inline rich text cannot be observed anywhere else. jsdom
 * does not reflect the editor's selection back into the DOM — `rangeCount`
 * stays 0 after a focus — so a unit test can assert that a caret offset was
 * HANDED to the editor and never where the caret went. And a list's Enter
 * gesture runs through command handlers that need a real key event to reach.
 *
 * Both were repaired on evidence read out of Lexical's source rather than
 * measured, which is exactly the kind of claim that deserves a browser.
 *
 * The route is the real admin builder rather than a playground harness: the
 * harnesses mount `<Canvas>` directly and never supply the editor loader, so
 * nothing there would load Lexical at all and both tests would pass against a
 * feature that does nothing.
 *
 * @module tests/inline-rich-text
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { headerSettled } from "./canvas/editor-driver";
import { LOCK } from "./support/locks";

/*
 * The control that opens the page builder, in EITHER state.
 *
 * The card names itself for the document it is showing — an empty page invites
 * you to build it, a populated one to open the builder — so a helper naming one
 * wording breaks whenever the fixture gains or loses blocks, and breaks with a
 * timeout that names the editor rather than the button. Kept as a literal
 * because this suite is deliberately black box and imports no product code;
 * the source of both strings is `PageBuilderCard`.
 */
const OPEN_BUILDER_ACTION = /^Open in builder$/;
/**
 * The Page Builder card on the form, whose way in is named as the document
 * bar's is, so a lookup by that name is scoped to the card.
 */
const PAGE_BUILDER_CARD = '[data-slot="page-builder-card"]';

const HOMEPAGE = "/admin/api/singles/homepage";

/** The passage block's id in the seeded document. */
const PASSAGE_ID = "passage";

/** The element the renderer marks as carrying the passage. */
const PASSAGE = '[data-nx-prop="content"]';

const SENTENCE = "Hello world";

function textNode(text: string) {
  return {
    type: "text",
    text,
    format: 0,
    style: "",
    mode: "normal",
    detail: 0,
    version: 1,
  };
}

/**
 * A heading node, for the caret case a paragraph cannot cover.
 *
 * A paragraph's box barely moves when the library's typographic baseline is
 * applied. A heading's moves the most of anything on the page: `h1` carries a
 * `2.25em` size and a `1.15` line height, so its glyph boxes sit somewhere a
 * paragraph's never do. The caret is derived from the POINTER against those boxes, so a fixture
 * whose layout cannot change is a fixture that cannot see this fail.
 */
function heading(text: string) {
  return {
    type: "heading",
    tag: "h1",
    format: "",
    indent: 0,
    version: 1,
    direction: null,
    children: [textNode(text)],
  };
}

function paragraph(text: string) {
  return {
    type: "paragraph",
    format: "",
    indent: 0,
    version: 1,
    direction: null,
    children: [textNode(text)],
  };
}

/** A document holding one `core/rich-text` block. */
function documentWith(children: unknown[]) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: PASSAGE_ID,
        type: "core/rich-text",
        version: 1,
        props: {
          content: {
            root: {
              type: "root",
              format: "",
              indent: 0,
              version: 1,
              direction: null,
              children,
            },
          },
        },
      },
    ],
  };
}

/** Seed the single the builder opens, then open it. */
async function openBuilderWith(page: Page, children: unknown[]): Promise<void> {
  const api = await page.request;
  const stored = await api.patch(HOMEPAGE, {
    data: { layout: documentWith(children), _overwrite: true },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );

  await gotoAdmin(page, "/singles/homepage");
  await page
    .locator(PAGE_BUILDER_CARD)
    .getByRole("link", { name: OPEN_BUILDER_ACTION })
    .click();
  // The passage must be ON SCREEN before anything is aimed at it: a gesture
  // sent at an element that has not rendered lands on the page behind it.
  await expect(canvasFrame(page).locator(PASSAGE).first()).toBeVisible({
    timeout: 30_000,
  });
  // And where it stays: the site header arrives after the page's blocks and
  // pushes them down, so a point measured before then lands on the header.
  await headerSettled(page, PASSAGE_ID);
}

/**
 * A point a given fraction of the way across the rendered GLYPHS.
 *
 * Aimed at the text node's own box rather than the block's. The passage's
 * element is full canvas width and a short sentence occupies the left of it, so
 * the element's centre is PAST the end of the words — a double-click there
 * resolves to the end of the text and every assertion about caret position
 * passes or fails for the wrong reason. Measured: aiming at the wrapper gave a
 * caret offset of 11 on an eleven-character sentence.
 *
 * The same trap `text-selection.spec.ts` records from the other direction: a
 * gesture aimed at a block corner is only sometimes over text.
 */
async function glyphPoint(
  page: Page,
  across: number
): Promise<{ x: number; y: number }> {
  const passage = canvasFrame(page).locator(PASSAGE).first();
  const point = await passage.evaluate((element, fraction) => {
    const text = element.ownerDocument.evaluate(
      ".//text()[normalize-space()]",
      element,
      null,
      9 /* FIRST_ORDERED_NODE_TYPE */,
      null
    ).singleNodeValue;
    if (text === null) return null;
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(text);
    const box = range.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    // Relative to the passage, so it can be placed on the page below.
    return {
      x: (box.x + box.width * fraction - own.x) / own.width,
      y: (box.y + box.height / 2 - own.y) / own.height,
    };
  }, across);
  if (point === null) throw new Error("[e2e] the passage rendered no text");
  // The canvas is a frame, drawn at the editor's zoom: the passage's box on
  // the page places the point where the mouse has to go.
  const onPage = await passage.boundingBox();
  if (onPage === null) throw new Error("[e2e] the passage has no box");
  return {
    x: onPage.x + point.x * onPage.width,
    y: onPage.y + point.y * onPage.height,
  };
}

/**
 * Enter the passage by double-clicking its text, and wait until it is editable.
 *
 * The wait is the whole point of doing this in a browser: the editor arrives on
 * a lazily loaded chunk, and `contenteditable` appearing is the first moment
 * anything can be typed. Typing before it would go to the document and assert
 * nothing about this feature.
 */
async function enterPassage(page: Page, across: number): Promise<void> {
  const point = await glyphPoint(page, across);
  await page.mouse.dblclick(point.x, point.y);
  await expect(
    canvasFrame(page).locator(`${PASSAGE}[contenteditable="true"]`)
  ).toBeVisible({
    timeout: 30_000,
  });
}

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.homepage] });

test.describe("a passage edited on the canvas", () => {
  test("types where the author clicked, not at the end", async ({ page }) => {
    /*
     * `focus()` puts the caret at the END of a passage when the loaded state
     * carries no selection, and a freshly parsed state never carries one. So
     * before the fix every edit began at the end regardless of the pointer, and
     * a double-click in the middle followed by typing appended.
     *
     * The caret comes from the POINTER's position, not from the document's
     * selection: a press on a block is a grab rather than a highlight, so the
     * canvas suppresses the browser's own selection and there is none to read.
     * Measured here before this was understood — `rangeCount` was 0 at the
     * moment of the double-click, so the offset was always absent and every
     * edit began at the end.
     */
    await openBuilderWith(page, [paragraph(SENTENCE)]);
    // Just past the middle of "Hello world", which is inside "world".
    await enterPassage(page, 0.55);

    await page.keyboard.type("X");

    const passage = canvasFrame(page).locator(PASSAGE).first();
    // The whole string, at the OFFSET the click implies, rather than "contains
    // X" and "does not end with X" — that pair rules out an append and an
    // editor that typed nothing, and is satisfied by every other insertion
    // point, which is the thing this case is actually about. `0.55` across
    // "Hello world" is the boundary before `world`, so the caret belongs at
    // index 6.
    await expect(passage).toHaveText("Hello Xworld");
  });

  test("types where the author clicked inside a HEADING", async ({ page }) => {
    /*
     * The same property as the paragraph case above, on the block whose layout
     * this library actually moves. A heading is styled by the typographic
     * baseline — size, line height and weight — so its text sits
     * at coordinates a paragraph's never occupies, and the inline editor
     * applies its own theme at edit-start. If those two typographies diverge,
     * the caret is measured against a layout the author never saw and lands on
     * an unrelated character.
     *
     * A paragraph cannot stand in for this: its box barely moves, so it agrees
     * with the defect it would be meant to catch.
     */
    await openBuilderWith(page, [heading(SENTENCE)]);

    // The fixture REACHED the mechanism, asserted before the property. A
    // `heading` node the block does not render as a heading would leave this
    // case a second paragraph test wearing a heading's name — passing, and
    // covering nothing the case above does not already cover.
    const rendered = canvasFrame(page).locator(`${PASSAGE} h1`).first();
    await expect(rendered).toBeVisible();
    const size = await rendered.evaluate(
      element => getComputedStyle(element).fontSize
    );
    // The baseline's own `2.25em` against an unstyled 16px ancestor, so 36px.
    // Not merely "larger than a paragraph": that is satisfied by any styling at
    // all, including a host's, and this has to be THIS library's value or the
    // test is not exercising the change. The unit matters to the number — `em`
    // multiplies whatever this heading inherits, which is what lets an author's
    // page or block typography reach it, so a size set anywhere above the
    // canvas would move this figure rather than break the mechanism.
    expect(size).toBe("36px");

    await enterPassage(page, 0.55);

    await page.keyboard.type("X");

    const passage = canvasFrame(page).locator(PASSAGE).first();
    // The whole string, at the OFFSET the click implies. `contains "X"` plus
    // `does not contain "worldX"` is satisfied by every insertion except the
    // final one — `XHello world` and `Hello Xworld` both pass it — so it rules
    // out an append and says nothing about the failure this case is named for,
    // where a caret measured against the wrong layout lands on an unrelated
    // character.
    //
    // `0.55` across "Hello world" is the boundary before `world`, so the caret
    // belongs at index 6 and the passage reads `Hello Xworld`. Measured, not
    // assumed: a double-click SELECTS the word, and the editor collapses that
    // selection to the pointer rather than replacing it.
    await expect(passage).toHaveText("Hello Xworld");
  });

  test("leaves a list when Enter is pressed on an empty item", async ({
    page,
  }) => {
    /*
     * The generic rich-text handler makes Enter on an empty list item insert
     * ANOTHER empty item, so an author cannot leave a list by the gesture every
     * editor uses. Exiting lives in the list behaviour, which the field editor
     * mounts as a plugin and this editor registers imperatively.
     *
     * Two Enters from the end of the only item: the first opens a new empty
     * item, the second should end the list. Counting items is what separates
     * the two outcomes — with the behaviour registered the empty item is
     * consumed, without it there are three.
     *
     * Three items is NOT proof of the behaviour being absent on its own, which
     * is worth saying because it reads that way. A caret that is not where this
     * case believes it is reaches the same count by splitting the word instead,
     * so the intermediate assertion below is what tells the two apart.
     */
    await openBuilderWith(page, [
      {
        type: "list",
        listType: "bullet",
        tag: "ul",
        start: 1,
        format: "",
        indent: 0,
        version: 1,
        direction: null,
        children: [
          {
            type: "listitem",
            value: 1,
            format: "",
            indent: 0,
            version: 1,
            direction: null,
            children: [textNode("Item")],
          },
        ],
      },
    ]);
    /*
     * Entered AT THE END rather than in the middle and navigated there with
     * `End`, and the difference is the whole reliability of this case.
     *
     * A caret placed here is written straight into the editor's own state, so
     * the editor and the DOM agree before anything is typed. A navigation KEY
     * does not work that way: it moves the browser's caret immediately, and the
     * editor is told through `selectionchange`, which the browser dispatches on
     * a later turn. Two synthetic keys land back to back faster than that, so
     * the second one was applied at the caret the first had already moved away
     * from — `Item` split into `Ite` and `m` — and the case failed roughly one
     * run in three. Measured: a 50ms gap between the keys passed 30 of 30, so
     * the window is far inside one human keystroke and no author can reach it.
     * It was a race between this test and the browser, not in the product.
     */
    await enterPassage(page, 1);

    await page.keyboard.press("Enter");

    const items = canvasFrame(page).locator(`${PASSAGE} li`);
    /*
     * The precondition, asserted rather than assumed, and it carries the
     * fixture control too. Two items reading `Item` and nothing prove the list
     * rendered AS a list and that the caret really was at the end — a caret
     * anywhere inside the word splits it here, and the final count would then
     * be reached for a reason this case is not about.
     */
    await expect(items).toHaveText(["Item", ""]);

    await page.keyboard.press("Enter");

    await expect(items).toHaveCount(1);
  });
});
