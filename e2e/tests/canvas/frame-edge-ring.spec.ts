/**
 * A selected block at the page's edge keeps its content uncovered.
 *
 * A selection ring stands 4px outside its block: a 2px line and a 2px halo.
 * At Fit the page sits in a 4px well, so the ring of a block that meets the
 * page's edge is drawn in the well rather than over the block. Kept on the
 * page instead, the ring covered the block's outer 4px: a Form placed straight
 * on the page had its label "Email" read ":mail" while selected.
 *
 * @module canvas/frame-edge-ring.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasBlock, canvasLayer } from "../support/canvas-frame";
import { LOCK } from "../support/locks";
import { test } from "../support/test";

import { glyphPoint, openEditorWith } from "./editor-driver";

// The homepage document is written here.
test.describe.configure({ lock: [LOCK.homepage] });

/** How far outside its block a selection ring stands: its line and halo. */
const RING_OUTSIDE = 4;

/** A Form straight on the page, in no Section, so it meets the page's edge. */
const NODES = [
  {
    id: "flush-form",
    type: "core/form",
    version: 3,
    props: {
      submitText: "Send",
      fields: [{ label: "Email", name: "email", type: "email" }],
    },
  },
];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("[e2e] nothing drawn to measure");
  return box;
}

/** The canvas region, whose edges are the panels' dividers. */
function region(page: Page): Locator {
  return page.getByRole("region", { name: "Canvas" });
}

for (const width of [1440, 1280]) {
  test(`a Form at the page's edge, selected at Fit, keeps its first label letter uncovered at a ${width}px window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openEditorWith(page, NODES, "flush-form");
    const form = canvasBlock(page, "flush-form");
    const label = form.locator("label").first();
    await expect(label).toHaveText("Email");

    // The Form meets the page's left edge: the case this is about.
    const pageBox = await boxOf(page.locator("[data-nx-canvas-frame-box]"));
    const drawn = await boxOf(form);
    expect(Math.abs(drawn.x - pageBox.x)).toBeLessThanOrEqual(1);

    // Selected in its own room right of its field, clear of the label.
    await form.click({
      position: { x: drawn.width - 8, y: drawn.height / 2 },
    });
    await expect(form).toHaveAttribute("data-nx-selected", "primary");
    const ring = canvasLayer(page).locator(
      '.nx-canvas-mark[data-mark="selected"]'
    );
    await expect(ring).toHaveCount(1);
    const marked = await boxOf(ring);

    // The ring stands outside the Form on its left, in the well: the band it
    // draws ends where the Form starts.
    expect(Math.abs(drawn.x - marked.x - RING_OUTSIDE)).toBeLessThanOrEqual(1);
    // So the first letter of the label starts at or past the ring's inner
    // edge, and nothing of it is under the ring.
    const firstLetter = await glyphPoint(page, label, 0);
    expect(firstLetter.x).toBeGreaterThanOrEqual(marked.x + RING_OUTSIDE - 0.5);
    // And the whole ring is on screen, inside the canvas region.
    const around = await boxOf(region(page));
    expect(marked.x).toBeGreaterThanOrEqual(around.x - 0.5);
    expect(marked.y).toBeGreaterThanOrEqual(around.y - 0.5);
    expect(marked.x + marked.width).toBeLessThanOrEqual(
      around.x + around.width + 0.5
    );
    expect(marked.y + marked.height).toBeLessThanOrEqual(
      around.y + around.height + 0.5
    );
  });
}
