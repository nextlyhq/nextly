/**
 * A gap set on a container whose blocks sit one under another, in a real
 * browser: the blocks move apart by the gap entered, on the canvas and on the
 * published page, and the container stays a Stack.
 *
 * CSS `gap` lays out flex and grid only, so in block flow the page writes the
 * gap as the top margin of every block after the first. Measured here, where
 * the cascade, custom properties and inheritance are the browser's own:
 *
 * - the outer Box's blocks are the gap apart;
 * - a Box nested inside it, with no gap of its own, keeps the default space
 *   between its blocks rather than taking the outer gap;
 * - Arrange still reads Stack, and the page stores the gap alone.
 *
 * Its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-gap-in-flow.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OUTER = id(7101);
const INNER = id(7102);
const OUTER_TEXTS = [id(7111), id(7112)];
const INNER_TEXTS = [id(7121), id(7122)];
const GAP = 48;

/** A Text, its element named by `cssId` for the published page to find. */
const text = (node: string, words: string, cssId: string) => ({
  id: node,
  type: "core/text",
  version: 1,
  cssId,
  props: { text: words },
});

/** The published page's element ids, in the order the texts are measured. */
const PUBLISHED_IDS = [
  "outer-first",
  "outer-second",
  "inner-first",
  "inner-second",
];

const PADDED = {
  base: {
    base: {
      padding: {
        blockStart: "16px",
        blockEnd: "16px",
        inlineStart: "16px",
        inlineEnd: "16px",
      },
    },
  },
};

const NODES = [
  {
    id: OUTER,
    type: "core/box",
    version: 1,
    props: { as: "div" },
    styles: PADDED,
    slots: {
      children: [
        text(OUTER_TEXTS[0]!, "Outer first", "outer-first"),
        text(OUTER_TEXTS[1]!, "Outer second", "outer-second"),
        {
          id: INNER,
          type: "core/box",
          version: 1,
          cssId: "inner-box",
          props: { as: "div" },
          slots: {
            children: [
              text(INNER_TEXTS[0]!, "Inner first", "inner-first"),
              text(INNER_TEXTS[1]!, "Inner second", "inner-second"),
            ],
          },
        },
      ],
    },
  },
];

/** The write of one entry, and not the other requests under its path. */
function entryWrite(page: Page, entry: string) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith(`/entries/${entry}`) &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

/**
 * How far below `upper` `lower` starts, in the page's own CSS pixels: read in
 * the element's document and divided by its drawn scale, so the canvas's zoom
 * (Fit draws the page smaller) does not shrink the measure.
 */
async function spaceBetween(upper: Locator, lower: Locator): Promise<number> {
  const above = await upper.elementHandle();
  if (above === null) throw new Error("the upper block has no element");
  return lower.evaluate((below, a) => {
    const box = below.getBoundingClientRect();
    const scale = box.width / (below as HTMLElement).offsetWidth;
    return (box.top - a.getBoundingClientRect().bottom) / scale;
  }, above);
}

/** The site's default space between blocks, as the browser resolves it. */
function defaultGap(inside: Locator): Promise<number> {
  return inside.evaluate(element => {
    const probe = element.ownerDocument.createElement("div");
    probe.style.blockSize = "var(--site-space-stack)";
    element.ownerDocument.body.append(probe);
    // In the page's own pixels, as `spaceBetween` measures.
    const size = probe.offsetHeight;
    probe.remove();
    return size;
  });
}

/** The blocks' spacing, read from the outer and inner Box's texts. */
async function expectSpacing(
  texts: (index: number) => Locator,
  inner: Locator
): Promise<void> {
  // Outer: the gap between each block after the first, the inner Box too.
  expect(await spaceBetween(texts(0), texts(1))).toBeCloseTo(GAP, 0);
  expect(await spaceBetween(texts(1), inner)).toBeCloseTo(GAP, 0);
  // Inner: its own default, not the outer gap it sits inside.
  const fallback = await defaultGap(inner);
  expect(fallback).toBeGreaterThan(0);
  expect(fallback).not.toBeCloseTo(GAP, 0);
  expect(await spaceBetween(texts(2), texts(3))).toBeCloseTo(fallback, 0);
}

test.describe("a gap on a container in block flow", () => {
  test.describe.configure({ timeout: 180_000 });

  test("spaces its blocks on the canvas and the published page, and it stays a Stack", async ({
    page,
  }) => {
    const slug = `gap-in-flow-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const created = await page.request.post(ENTRIES, {
      data: {
        title: `Gap in flow ${slug}`,
        slug,
        status: "published",
        content: { formatVersion: 1, kind: "page", nodes: NODES },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const entry = ((await created.json()) as { item: { id: string } }).item.id;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoAdmin(page, `/collections/pages/${entry}/builder?field=content`);
    await expect(canvasBlock(page, OUTER).first()).toBeVisible({
      timeout: 60_000,
    });
    await canvasBlock(page, OUTER)
      .first()
      .click({ position: { x: 6, y: 6 } });
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Style", exact: true }).click();
    const layout = inspector.locator(
      '[data-section="layout"] [data-slot="accordion-trigger"]'
    );
    if ((await layout.getAttribute("aria-expanded")) !== "true") {
      await layout.click();
    }
    const arrange = inspector.locator('[data-control="arrange"]');
    const gap = arrange
      .locator(".nx-inspector__field")
      .filter({
        has: page.locator(".nx-style-inspector__field-label-text", {
          hasText: /^Gap$/,
        }),
      })
      .locator("input")
      .first();
    await gap.fill(String(GAP));
    await gap.press("Enter");

    // Still a Stack.
    await expect(
      arrange
        .getByRole("radiogroup", { name: "Arrange", exact: true })
        .getByRole("radio", { name: "Stack" })
    ).toHaveAttribute("aria-checked", "true");

    // On the canvas.
    const onCanvas = [...OUTER_TEXTS, ...INNER_TEXTS].map(node =>
      canvasBlock(page, node).first()
    );
    await expect
      .poll(() => spaceBetween(onCanvas[0]!, onCanvas[1]!))
      .toBeCloseTo(GAP, 0);
    await expectSpacing(
      index => onCanvas[index]!,
      canvasBlock(page, INNER).first()
    );

    // Saved and published, as an author does.
    const saved = entryWrite(page, entry);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await saved;
    const published = entryWrite(page, entry);
    await page
      .getByRole("button", { name: "Publish changes", exact: true })
      .click();
    await published;

    // The page stores the gap alone: no display, no direction.
    const stored = await page.request.get(`${ENTRIES}/${entry}?status=all`);
    expect(stored.ok(), `reading the page: ${stored.status()}`).toBe(true);
    const body = (await stored.json()) as { item?: { content: unknown } };
    const item = (body.item ?? body) as { content: unknown };
    const content = (
      typeof item.content === "string" ? JSON.parse(item.content) : item.content
    ) as { nodes: { styles?: unknown }[] };
    expect(content.nodes[0]?.styles).toEqual({
      base: { base: { ...PADDED.base.base, gap: `${String(GAP)}px` } },
    });

    // On the published page.
    const visitor = await page.context().newPage();
    await visitor.setViewportSize({ width: 1440, height: 900 });
    try {
      const response = await visitor.goto(`/${slug}`);
      expect(response?.status()).toBe(200);
      const onPage = PUBLISHED_IDS.map(each =>
        visitor.locator(`#${each}:visible`)
      );
      await expect(onPage[0]!).toBeVisible({ timeout: 60_000 });
      await expectSpacing(
        index => onPage[index]!,
        visitor.locator("#inner-box:visible")
      );
    } finally {
      await visitor.close();
    }
  });
});
