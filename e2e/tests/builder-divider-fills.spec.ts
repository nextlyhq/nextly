/**
 * A Divider with no width of its own is drawn across its parent's content
 * width, on the live page and on the canvas, in every parent: a Stack in
 * flow, a flex Stack, centered or not, a Row, and a Grid, centered or not.
 *
 * - In a Row it takes what its neighbours leave: they keep the width they
 *   have in the same Row without it.
 * - A Divider with a width of its own keeps it, and its place: centered in a
 *   centered Stack, and in its cell of a centered Grid.
 *
 * Measured in the browser against each parent's own content box. Each test
 * makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-divider-fills.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

const stamp = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const at = (values: Record<string, unknown>) => ({ base: { base: values } });

const STACK = at({ display: "flex", flexDirection: "column" });
const CENTERED_STACK = at({
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
});
const ROW = at({ display: "flex", flexDirection: "row" });
const GRID = at({ display: "grid", gridTemplateColumns: "1fr 1fr" });
const CENTERED_GRID = at({
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  justifyItems: "center",
});

/** The parents, each a Box holding a Divider (and, in a Row, two Texts). */
const PARENTS = [
  { name: "a Stack in flow", styles: undefined },
  { name: "a Stack", styles: STACK },
  { name: "a centered Stack", styles: CENTERED_STACK },
  { name: "a Row", styles: ROW, between: true },
  { name: "a Grid", styles: GRID },
  { name: "a centered Grid", styles: CENTERED_GRID },
  // A width of its own, in the parents that place a narrower block.
  { name: "a centered Stack, 200px", styles: CENTERED_STACK, own: "200px" },
  { name: "a centered Grid, 120px", styles: CENTERED_GRID, own: "120px" },
] as const;

type Case = (typeof PARENTS)[number];

function text(n: number, words: string) {
  return {
    id: id(n),
    type: "core/text",
    version: 2,
    props: {
      text: {
        root: {
          type: "root",
          children: [
            {
              type: "paragraph",
              children: [{ type: "text", text: words, format: 0 }],
            },
          ],
        },
      },
    },
  };
}

/** The Divider of the nth parent. */
const lineId = (n: number) => id(200 + n);

/** A Row's neighbours, each side of the Divider. */
const LEFT = "Neighbour on the left";
const RIGHT = "Right";

/** The nth parent, as stored. */
function parent(n: number, c: Case) {
  const line = {
    id: lineId(n),
    type: "core/divider",
    version: 1,
    props: {},
    ...("own" in c ? { styles: at({ width: c.own }) } : {}),
  };
  const children =
    "between" in c
      ? [text(300 + n, LEFT), line, text(400 + n, RIGHT)]
      : c.name.includes("Grid")
        ? [line, text(300 + n, "Second cell")]
        : [line];
  return {
    id: id(100 + n),
    type: "core/box",
    version: 1,
    props: { as: "div" },
    ...(c.styles === undefined ? {} : { styles: c.styles }),
    slots: { children },
  };
}

/** The Row with the same neighbours and no Divider, to measure them by. */
const BARE_ROW = {
  id: id(199),
  type: "core/box",
  version: 1,
  props: { as: "div" },
  styles: ROW,
  slots: { children: [text(500, LEFT), text(501, RIGHT)] },
};

async function createPage(page: Page, status: "published" | "draft") {
  const slug = `divider-fills-${stamp()}`;
  const created = await page.request.post(PAGES, {
    data: {
      title: `Divider fills ${slug}`,
      slug,
      status,
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [...PARENTS.map((c, n) => parent(n, c)), BARE_ROW],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const item = ((await created.json()) as { item: { id: string } }).item;
  return { slug, id: item.id };
}

interface Drawn {
  /** The line's box, and its parent's content box, in pixels. */
  readonly line: { left: number; width: number };
  readonly content: { left: number; width: number };
  /** The first column track of a Grid parent, in pixels. */
  readonly track?: number;
  /** A Row's neighbours' widths, as drawn. */
  readonly neighbours: number[];
}

/** How a Divider is drawn inside its parent. */
async function drawn(line: Locator): Promise<Drawn> {
  return line.evaluate(element => {
    const parent = element.parentElement!;
    const box = element.getBoundingClientRect();
    const outer = parent.getBoundingClientRect();
    const style = getComputedStyle(parent);
    const left =
      outer.left +
      parseFloat(style.borderLeftWidth) +
      parseFloat(style.paddingLeft);
    const width =
      outer.width -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth) -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    const tracks = style.gridTemplateColumns.split(" ").map(parseFloat);
    return {
      line: { left: box.left, width: box.width },
      content: { left, width },
      ...(style.display === "grid" ? { track: tracks[0] } : {}),
      neighbours: [...parent.children]
        .filter(child => child !== element)
        .map(child => child.getBoundingClientRect().width),
    };
  });
}

/** Every case's expectations, on a page's Dividers found by `lineAt`. */
async function expectFilled(
  where: string,
  lineAt: (n: number) => Locator,
  bareRow: () => Promise<number[]>
): Promise<void> {
  for (const [n, c] of PARENTS.entries()) {
    const m = await drawn(lineAt(n));
    const label = `${where}: ${c.name}`;
    if ("own" in c) {
      // Its own width, and its place: centered in its parent's content, or
      // in its cell of the Grid.
      const own = parseFloat(c.own);
      const room = m.track ?? m.content.width;
      expect(m.line.width, label).toBeCloseTo(own, 0);
      expect(m.line.left - m.content.left, label).toBeCloseTo(
        (room - own) / 2,
        0
      );
    } else if ("between" in c) {
      // The Row's neighbours keep the width they have without the line,
      // and the line takes the rest.
      const without = await bareRow();
      expect(m.neighbours, label).toEqual(without);
      const left = m.neighbours.reduce((sum, each) => sum + each, 0);
      expect(m.line.width, label).toBeGreaterThan(0);
      expect(m.line.width, label).toBeLessThanOrEqual(m.content.width - left);
      expect(m.line.width, label).toBeGreaterThan(
        (m.content.width - left) * 0.5
      );
    } else if (m.track !== undefined) {
      expect(m.line.width, label).toBeCloseTo(m.track, 0);
      expect(m.line.left - m.content.left, label).toBeCloseTo(0, 0);
    } else {
      expect(m.line.width, label).toBeCloseTo(m.content.width, 0);
      expect(m.line.left - m.content.left, label).toBeCloseTo(0, 0);
    }
  }
}

test.describe("a Divider with no width of its own", () => {
  test.describe.configure({ timeout: 180_000 });

  for (const width of [390, 1440]) {
    test(`fills its parent's content width on the live page, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const { slug } = await createPage(page, "published");
      await page.goto(`/${slug}`);
      const lines = page.locator(".nx-pb-page hr");
      await expect(lines).toHaveCount(PARENTS.length);
      await expectFilled(
        `live, ${width}px`,
        n => lines.nth(n),
        async () =>
          page
            .locator(".nx-pb-page p", { hasText: LEFT })
            .last()
            .evaluate(left =>
              // The bare Row's Texts, which the Row holds directly.
              [...left.parentElement!.children].map(
                child => child.getBoundingClientRect().width
              )
            )
      );
    });
  }

  test("fills its parent's content width on the canvas", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { id: entry } = await createPage(page, "draft");
    await gotoAdmin(page, `/collections/pages/${entry}/builder?field=content`);
    await expect(canvasBlock(page, lineId(0)).first()).toBeAttached({
      timeout: 60_000,
    });
    await expectFilled(
      "canvas",
      n => canvasBlock(page, lineId(n)).first(),
      async () =>
        canvasBlock(page, id(199))
          .first()
          .evaluate(row =>
            [...row.children]
              .filter(child => child.getBoundingClientRect().width > 0)
              .map(child => child.getBoundingClientRect().width)
          )
    );
  });
});
