/**
 * A size field's menus open downwards from the field, and upwards only where
 * there is no room below, in a 1280×720 window: its unit menu and its saved
 * values' list, opened with the field near the top of the panel and again
 * near its bottom.
 *
 * @module builder-saved-values-menus.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { clickBlock, openEditorWith } from "./canvas/editor-driver";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

/** A box as Playwright measures one. */
type Box = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

// The homepage is reseeded, as the other builder files do.
test.describe.configure({ lock: [LOCK.homepage] });

const BOX = "saved-values-menus-box";
const NODES = [
  {
    id: BOX,
    type: "core/box",
    version: 1,
    props: {},
    // Laid out in a row with a gap of its own, so the Gap field holds a
    // number its unit menu acts on (an inherited variable draws no menu).
    styles: { base: { base: { display: "flex", gap: "16px" } } },
  },
];

const WINDOW = { width: 1280, height: 720 };

/** The Gap field's row in the Style tab. */
function gapRow(page: Page): Locator {
  return page.getByTestId("inspector").locator('[data-property="gap"]');
}

/**
 * Scroll the panel holding `row` so the row sits near one of its edges, as
 * far as the panel can scroll.
 */
async function placeNear(row: Locator, edge: "top" | "bottom"): Promise<void> {
  await row.evaluate((element, at) => {
    let scroller = element.parentElement;
    while (
      scroller !== null &&
      !(
        scroller.scrollHeight > scroller.clientHeight &&
        /(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    if (scroller === null) return;
    const box = element.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    scroller.scrollTop +=
      at === "top" ? box.top - frame.top - 8 : box.bottom - frame.bottom + 8;
  }, edge);
}

/**
 * Which side of its trigger a popup opened on, and that it is whole inside
 * the window there: one opened below fits below, and one opened above would
 * not have fit below.
 */
async function sideOf(
  from: Box | null,
  popup: Locator
): Promise<"below" | "above"> {
  const opened = await popup.boundingBox();
  if (from === null || opened === null) throw new Error("nothing to measure");
  if (opened.y >= from.y + from.height - 1) {
    expect(opened.y + opened.height).toBeLessThanOrEqual(WINDOW.height);
    return "below";
  }
  // Wholly above the field, never over it, and with no room below it.
  expect(opened.y + opened.height).toBeLessThanOrEqual(from.y + 1);
  // A popup keeps a small gap from the window's edge, so "no room" is
  // judged against the window less that gap.
  expect(from.y + from.height + opened.height).toBeGreaterThan(
    WINDOW.height - 16
  );
  return "above";
}

/** Open every closed section of the Style tab, so the panel is long. */
async function openEverySection(page: Page): Promise<void> {
  const closed = page
    .getByTestId("inspector")
    .locator(
      '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
    );
  // Only those drawn: a section folded inside another is not reachable
  // until its own is open. Bounded, in case one never reports open.
  for (let tries = 0; tries < 30; tries += 1) {
    let opened = false;
    for (let at = 0; at < (await closed.count()); at += 1) {
      const trigger = closed.nth(at);
      if (await trigger.isVisible()) {
        await trigger.click();
        opened = true;
        break;
      }
    }
    if (!opened) return;
  }
}

/** Open a field's unit menu and its saved values in turn, judging each. */
async function openBoth(page: Page): Promise<Array<"below" | "above">> {
  const row = gapRow(page);
  const unit = row.getByRole("combobox", { name: /^Unit for Gap/ });
  // Measured before it opens: an open menu hides the rest of the page from
  // the accessibility tree, the trigger with it.
  const unitBox = await unit.boundingBox();
  await unit.click();
  const menu = page.locator('[data-slot="select-content"]');
  await expect(menu).toBeVisible();
  const unitSide = await sideOf(unitBox, menu);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  const saved = row.getByRole("button", { name: /^Saved spacing: \d+$/ });
  const savedBox = await saved.boundingBox();
  await saved.click();
  const list = page.locator(".nx-style-inspector__picker");
  await expect(list).toBeVisible();
  const listSide = await sideOf(savedBox, list);
  // The list ends with the way to where the values are kept.
  await expect(
    list.getByRole("button", { name: "Manage in Design › Spacing" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  return [unitSide, listSide];
}

test("a size field's menus open downwards unless there is no room below", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(WINDOW);
  await openEditorWith(page, NODES, BOX);
  await clickBlock(page, BOX);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();
  const row = gapRow(page);
  if (!(await row.isVisible())) {
    await inspector
      .getByRole("button", { name: /^Layout(\s?has changes)?$/ })
      .click();
  }
  await expect(row).toBeVisible();

  // Near the top of the panel, both open below the field.
  await placeNear(row, "top");
  expect(await openBoth(page)).toEqual(["below", "below"]);

  // Near the bottom of the window, with no room below for either, both
  // open above the field. The row is checked to be as low as the panel
  // lets it go before anything opens: within 100px of the window's bottom,
  // or, where the panel's short top leaves it higher than that with the
  // panel scrolled back to its start, there. Gap is in Layout, the first
  // section, so lowering it is scrolling up, which stops at the start.
  // Whether there is room below is then judged by each menu's own size.
  await openEverySection(page);
  await placeNear(row, "bottom");
  const placed = await row.boundingBox();
  const atStart = await row.evaluate(element => {
    const panel = element.closest(".nx-inspector");
    return panel !== null && panel.scrollTop === 0;
  });
  if (!atStart) {
    expect(placed?.y ?? 0).toBeGreaterThan(WINDOW.height - 100);
  }
  expect(placed?.y ?? 0).toBeGreaterThan(WINDOW.height / 2);
  expect(await openBoth(page)).toEqual(["above", "above"]);
});
