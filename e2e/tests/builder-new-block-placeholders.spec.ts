/**
 * New text blocks show gray placeholder words and save none, and a new Button
 * has a label and no made-up link, in the real editor:
 *
 * 1. A Text, Heading, List and Quote added from the Add panel each show their
 *    placeholder ("Type text…", "Type a heading…", "List item", "Type a
 *    quote…" with "Who said it" under it), at least one line of body text
 *    tall, in words that keep 4.5:1 against the page; saved, none holds a
 *    word, the List holds one empty item, and the Button reads "Get started"
 *    with no link.
 * 2. Typing into a new Text replaces its placeholder: "Browse by category" is
 *    stored as exactly that. While it is edited, the placeholder is given to
 *    a screen reader as the element's `aria-placeholder`.
 * 3. On a dark section the placeholder is drawn in the section's own light
 *    text, and still keeps 4.5:1.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-new-block-placeholders.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { pressSave, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

test.describe.configure({ timeout: 240_000 });

const ENTRIES = "/admin/api/collections/pages/entries";

interface StoredNode {
  id: string;
  type: string;
  props: Record<string, unknown>;
  slots?: Record<string, StoredNode[]>;
}

/** A draft page holding `nodes`, and its id. */
async function createPage(page: Page, nodes: unknown[] = []): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `New block placeholders ${stamp}`,
      slug: `new-block-placeholders-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** The page's top-level blocks as stored. */
async function storedNodes(page: Page, id: string): Promise<StoredNode[]> {
  // `status=all`: the page is a draft, which a plain read does not serve.
  const read = await page.request.get(`${ENTRIES}/${id}?status=all`);
  expect(read.ok(), `reading the page: ${read.status()}`).toBe(true);
  const body = (await read.json()) as { item?: { content: unknown } };
  const item = (body.item ?? body) as { content: unknown };
  const content =
    typeof item.content === "string" ? JSON.parse(item.content) : item.content;
  return (content as { nodes: StoredNode[] }).nodes;
}

/** Save the draft and wait until the store holds `count` blocks. */
async function saveAndRead(
  page: Page,
  id: string,
  count: number
): Promise<StoredNode[]> {
  await pressSave(page);
  await expect
    .poll(async () => (await storedNodes(page, id)).length, { timeout: 30_000 })
    .toBe(count);
  return storedNodes(page, id);
}

/** Add a block from the Add panel at the end of the page, and its id. */
async function add(page: Page, tile: string): Promise<string> {
  for (
    let press = 0;
    press < 4 && (await selection(page)).length > 0;
    press++
  ) {
    await page.keyboard.press("Escape");
  }
  const rail = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await rail.getAttribute("aria-pressed")) !== "true") await rail.click();
  await page.getByRole("option", { name: tile, exact: true }).first().click();
  await expect.poll(async () => (await selection(page))[0]).not.toBeUndefined();
  return (await selection(page))[0] ?? "";
}

/**
 * What an element's generated content draws, the contrast it keeps against
 * the ground behind it, and the element's height beside one body line.
 */
function drawnPlaceholder(
  element: Locator,
  pseudo: "::before" | "::after"
): Promise<{ words: string; contrast: number; height: number; line: number }> {
  return element.evaluate((node, which) => {
    const view = node.ownerDocument.defaultView;
    if (view === null) throw new Error("no window");
    /** sRGB channels and alpha from a computed color. */
    const channels = (color: string): number[] => {
      const probe = node.ownerDocument.createElement("canvas").getContext("2d");
      if (probe === null) throw new Error("no 2d context");
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    /** The first opaque ground behind an element, white at the end. */
    const ground = (from: Element | null): number[] => {
      for (let at = from; at !== null; at = at.parentElement) {
        const [r = 0, g = 0, b = 0, a = 0] = channels(
          view.getComputedStyle(at).backgroundColor
        );
        if (a > 0.99) return [r, g, b];
      }
      return [255, 255, 255];
    };
    const luminance = ([r = 0, g = 0, b = 0]: number[]) => {
      const lin = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const style = view.getComputedStyle(node, which);
    const back = ground(node);
    const [r = 0, g = 0, b = 0, a = 1] = channels(style.color);
    const ink = [r, g, b].map(
      (c, index) => c * a + (back[index] ?? 0) * (1 - a)
    );
    const [light, dark] = [luminance(ink), luminance(back)].sort(
      (x, y) => y - x
    );
    const words = style.content.replace(/^"|"$/g, "");
    // One line of the page's body text: the canvas root's own line.
    const root = node.closest(".nx-canvas") ?? node.ownerDocument.body;
    const bodyLine = Number.parseFloat(view.getComputedStyle(root).lineHeight);
    const fontSize = Number.parseFloat(view.getComputedStyle(root).fontSize);
    return {
      words: words === "none" || words === "normal" ? "" : words,
      contrast: ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05),
      height: node.getBoundingClientRect().height,
      // "normal" reads as NaN: a body line is then about 1.2 times its size.
      line: Number.isNaN(bodyLine) ? fontSize * 1.2 : bodyLine,
    };
  }, pseudo);
}

/** Whether a stored rich Text holds any words. */
function words(value: unknown): string {
  return (
    JSON.stringify(value)
      .match(/"text":"([^"]*)"/g)
      ?.join("") ?? ""
  );
}

test("new Text, Heading, List and Quote blocks show placeholders and save no words; a new Button has no link", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createPage(page);
  await openBuilder(page, id);

  const text = await add(page, "Text");
  const heading = await add(page, "Heading");
  const list = await add(page, "List");
  const quote = await add(page, "Quote");
  const button = await add(page, "Button");
  await page.keyboard.press("Escape");

  const drawn = {
    text: await drawnPlaceholder(canvasBlock(page, text), "::before"),
    heading: await drawnPlaceholder(canvasBlock(page, heading), "::before"),
    list: await drawnPlaceholder(
      canvasBlock(page, list).locator("li").first(),
      "::before"
    ),
    quote: await drawnPlaceholder(
      canvasBlock(page, quote).locator("p").first(),
      "::before"
    ),
    citation: await drawnPlaceholder(canvasBlock(page, quote), "::after"),
  };
  expect(drawn.text.words).toBe("Type text…");
  expect(drawn.heading.words).toBe("Type a heading…");
  expect(drawn.list.words).toBe("List item");
  expect(drawn.quote.words).toBe("Type a quote…");
  expect(drawn.citation.words).toBe("Who said it");
  for (const [name, each] of Object.entries(drawn)) {
    // Visible: at least one line of body text tall.
    expect(each.height, `${name} is a line tall`).toBeGreaterThanOrEqual(
      each.line - 0.5
    );
    expect(each.contrast, `${name} keeps 4.5:1`).toBeGreaterThanOrEqual(4.5);
  }
  test.info().annotations.push({
    type: "contrast on the light page",
    description: Object.entries(drawn)
      .map(([name, each]) => `${name} ${each.contrast.toFixed(2)}:1`)
      .join(", "),
  });
  // The Button shows its label.
  await expect(canvasBlock(page, button)).toHaveText("Get started");

  const stored = await saveAndRead(page, id, 5);
  const of = (nodeId: string) => stored.find(node => node.id === nodeId)?.props;
  expect(words(of(text)?.text)).toBe("");
  expect(of(heading)).toMatchObject({ text: "" });
  expect(of(list)?.items).toEqual([""]);
  expect(of(quote)?.text).toBe("");
  expect(of(quote)?.attribution).toBeUndefined();
  expect(of(button)?.label).toBe("Get started");
  expect(of(button)?.href).toBeUndefined();
});

test("typing into a new Text replaces its placeholder, which a screen reader is given while it is edited", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createPage(page);
  await openBuilder(page, id);
  const text = await add(page, "Text");
  const element = canvasBlock(page, text);

  // Selected, with the canvas holding the keys, Enter starts typing in it.
  await element.click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(element).toHaveAttribute("contenteditable", "true", {
    timeout: 60_000,
  });
  await expect(element).toHaveAttribute("aria-placeholder", "Type text…");
  // The gray words stay while the caret is in it and nothing is typed.
  expect((await drawnPlaceholder(element, "::before")).words).toBe(
    "Type text…"
  );
  await page.keyboard.type("Browse by category");
  await page.keyboard.press("Escape");
  await expect(element).toHaveText("Browse by category");
  await expect(element).not.toHaveAttribute("aria-placeholder");
  expect((await drawnPlaceholder(element, "::before")).words).toBe("");

  const stored = await saveAndRead(page, id, 1);
  expect(words(stored[0]?.props.text)).toBe('"text":"Browse by category"');
});

test("a new Text's placeholder on a dark section keeps 4.5:1 in the section's own light text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await createPage(page, [
    {
      id: "dark-band",
      type: "core/section",
      version: 1,
      props: { as: "section", contained: true },
      styles: {
        base: {
          base: {
            backgroundColor: "rgb(17, 24, 39)",
            color: "rgb(255, 255, 255)",
          },
        },
      },
      slots: {
        children: [
          {
            id: "dark-text",
            type: "core/text",
            version: 2,
            props: {
              text: {
                root: {
                  type: "root",
                  children: [{ type: "paragraph", children: [] }],
                },
              },
            },
          },
        ],
      },
    },
  ]);
  await openBuilder(page, id);

  const drawn = await drawnPlaceholder(
    canvasBlock(page, "dark-text"),
    "::before"
  );
  expect(drawn.words).toBe("Type text…");
  expect(drawn.contrast).toBeGreaterThanOrEqual(4.5);
  test.info().annotations.push({
    type: "contrast on the dark section",
    description: `${drawn.contrast.toFixed(2)}:1`,
  });
});
