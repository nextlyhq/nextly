/**
 * The text format bar, drawn for words selected in a Text while the site
 * header is edited in place, covers neither the block bar nor the selected
 * words: the three boxes are apart on screen.
 *
 * A header's Text sits at the top of the canvas, where the format bar has no
 * room above the words and the block bar is drawn close to them, so it is
 * where the two bars and the words meet.
 *
 * Seeded through the admin API: a header component holding a Text and a
 * Button, a published set made the site's default, and a page of its own.
 * The site's previous default is put back afterwards.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-format-bar-clear.spec
 */
import { expect, type Page } from "@playwright/test";

import { canvasRoot, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { CANVAS_FRAME, canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({
  mode: "serial",
  lock: [LOCK.siteDefaultLayout],
  timeout: 150_000,
});

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;
const WORDS = `Harbour paragraph ${STAMP}`;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

let previousDefault: string | null | undefined;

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

async function makeDefault(page: Page, id: string): Promise<void> {
  const csrf = (await (await page.request.get(`${API}/auth/csrf`)).json()) as {
    token: string;
  };
  const made = await page.request.post(`${PLUGIN}/layouts/${id}/make-default`, {
    headers: { "x-csrf-token": csrf.token, origin: new URL(page.url()).origin },
    data: {},
  });
  expect(made.ok(), `make-default: ${made.status()} ${await made.text()}`).toBe(
    true
  );
}

/** A header holding a Text and a Button, the site's default; a page to open. */
async function seed(page: Page): Promise<string> {
  await gotoAdmin(page, "/");
  const api = page.request;
  const choices = (await (
    await api.get(`${PLUGIN}/layouts/choices`)
  ).json()) as { meta: { defaultLayout: string | null } };
  previousDefault = choices.meta.defaultLayout;
  const header = await idOf(
    await api.post(`${API}/collections/components/entries`, {
      data: {
        title: "format-bar-header",
        slug: `format-bar-header-${STAMP}`,
        area: "header",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "tagline",
              type: "core/text",
              version: 1,
              props: { text: WORDS },
            },
            {
              id: "shop",
              type: "core/button",
              version: 1,
              props: { label: "Shop", href: "/shop" },
            },
          ],
        },
        status: "published",
      },
    }),
    "creating the header"
  );
  const set = await idOf(
    await api.post(`${API}/collections/layouts/entries`, {
      data: {
        title: `Format bar ${STAMP}`,
        slug: `format-bar-${STAMP}`,
        areas: [{ area: "header", component: header }],
        status: "published",
      },
    }),
    "creating the set"
  );
  await makeDefault(page, set);
  return idOf(
    await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Format bar ${STAMP}`,
        slug: `format-bar-page-${STAMP}`,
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

test.afterAll(async ({ browser }) => {
  if (previousDefault == null) return;
  const page = await browser.newPage();
  try {
    await gotoAdmin(page, "/");
    await makeDefault(page, previousDefault);
  } finally {
    await page.close();
  }
});

/**
 * The selected words' box, in main-page coordinates: measured in the canvas
 * frame's document, then mapped out through the frame's border, padding and
 * scale, as the driver's `glyphPoint` maps a point.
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

test("the format bar covers neither the block bar nor the words selected in a header's Text", async ({
  page,
}) => {
  const id = await seed(page);
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
  const header = (await canvasRoot(page)).locator('[data-nx-region="header"]');
  await expect(header).toContainText(WORDS, { timeout: 30_000 });

  // In header editing, the Text selected, then entered with Enter.
  await header.dblclick();
  await expect(page.locator(".nx-region-bar")).toContainText(
    "Editing the site header"
  );
  await clickBlock(page, "tagline");
  const blockBar = page.getByRole("toolbar", { name: "Block actions" });
  await expect(blockBar).toBeVisible();
  await page.keyboard.press("Enter");
  // A Text's own element is the one made editable.
  await expect(
    (await canvasRoot(page)).locator(
      '[data-nx-node="tagline"][contenteditable="true"]'
    )
  ).toBeVisible({ timeout: 60_000 });

  // One word: "paragraph", the second.
  await page.keyboard.press("Home");
  for (let i = 0; i < "Harbour ".length; i++) {
    await page.keyboard.press("ArrowRight");
  }
  for (let i = 0; i < "paragraph".length; i++) {
    await page.keyboard.press("Shift+ArrowRight");
  }
  const formatBar = page.getByRole("toolbar", { name: "Text formatting" });
  await expect(formatBar).toBeVisible();

  const words = await selectionBox(page);
  const format = await formatBar.boundingBox();
  const blocks = await blockBar.boundingBox();
  expect(format, "the format bar is drawn").not.toBeNull();
  expect(blocks, "the block bar is placed").not.toBeNull();
  if (format === null || blocks === null) return;
  const seen = JSON.stringify({ words, format, blocks });
  expect(overlap(format, blocks), `format bar over block bar: ${seen}`).toBe(
    false
  );
  expect(overlap(format, words), `format bar over the words: ${seen}`).toBe(
    false
  );
  // The block bar here is drawn inside the Text, over its first line, which
  // is where the words are: it steps aside while they are selected, drawn
  // transparent with presses passing through, so it covers nothing.
  expect(overlap(blocks, words), `the block bar's place: ${seen}`).toBe(true);
  await expect(blockBar).toHaveAttribute("data-typing", "");
  await expect(blockBar).toHaveCSS("opacity", "0");
  await expect(blockBar).toHaveCSS("pointer-events", "none");

  // A pointer move brings it back, as after typing; the format bar stays
  // clear of it.
  await page.mouse.move(0, 0);
  await expect(blockBar).not.toHaveAttribute("data-typing", "");
  await expect(blockBar).toHaveCSS("opacity", "1");
  const after = await formatBar.boundingBox();
  expect(after).not.toBeNull();
  if (after === null) return;
  expect(overlap(after, blocks), `format bar over block bar: ${seen}`).toBe(
    false
  );
});
