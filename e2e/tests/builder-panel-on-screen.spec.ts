/**
 * The Style tab's popovers and lists stay on screen, and what they show
 * reads the way people say it, in a 1280×720 window:
 *
 * - the padding popover opened from a Section's top and bottom sides near
 *   the window's edges stays inside the window, its title, number and
 *   "Apply to" in view, and its number shows the value in force by its
 *   value, never the CSS reading it;
 * - at the panel's narrowest, ten long presets wrap inside the popover and
 *   scroll inside it while the rest stays in view;
 * - a color popover opened from the panel's last row stays inside it;
 * - a list scrolled with the wheel picks the row under the pointer;
 * - "Add CSS property"'s results stay above the panel's bottom edge;
 * - at the panel's narrowest, the Effects ranges and the Background group's
 *   "Color" are never cut.
 *
 * @module builder-panel-on-screen.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { clickBlock, openEditorWith } from "./canvas/editor-driver";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The homepage is reseeded, and one test writes the site's spacing.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const SECTION = "on-screen-section";
const BOX = "on-screen-box";
const NODES = [
  {
    id: SECTION,
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true },
    slots: {
      children: [
        {
          id: BOX,
          type: "core/box",
          version: 1,
          props: {},
          styles: { base: { base: { minHeight: "80px" } } },
        },
      ],
    },
  },
];

const WINDOW = { width: 1280, height: 720 };

/** The Style tab of a block, every section open, so the panel is long. */
async function styleOf(page: Page, id: string): Promise<Locator> {
  await clickBlock(page, id);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();
  const closed = inspector.locator(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  );
  // Bounded, in case one never reports open.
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
    if (!opened) break;
  }
  return inspector;
}

/** Scroll the panel holding `row` so the row sits near one of its edges. */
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

/** Whether `inner` is drawn whole inside `outer` and inside the window. */
async function wholeInside(inner: Locator, outer: Locator): Promise<boolean> {
  const [a, b] = [await inner.boundingBox(), await outer.boundingBox()];
  if (a === null || b === null) return false;
  const view = inner.page().viewportSize() ?? WINDOW;
  return (
    a.y >= Math.max(b.y, 0) - 1 &&
    a.y + a.height <= Math.min(b.y + b.height, view.height) + 1 &&
    a.x >= b.x - 1 &&
    a.x + a.width <= b.x + b.width + 1
  );
}

/** A spacing box's side, by its name ("Padding top"). */
function side(inspector: Locator, name: string): Locator {
  return inspector
    .locator(".nx-spacing-box")
    .getByRole("button", { name: new RegExp(`^${name} `) });
}

/** The side's popover: whole in the window, its fixed parts in view. */
async function judgePopover(page: Page, name: string): Promise<void> {
  const popover = page.getByRole("dialog", { name });
  await expect(popover).toBeVisible();
  const view = page.viewportSize() ?? WINDOW;
  const box = await popover.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1);
  const title = popover.getByRole("heading", { name });
  const number = popover.getByLabel(`Value for ${name}`);
  const applyTo = popover.getByRole("radiogroup", { name: "Apply to" });
  for (const part of [title, number, applyTo]) {
    expect(await wholeInside(part, popover), `${name}: in view`).toBe(true);
  }
  // The value in force by its value, never the CSS that reads it.
  expect(await number.getAttribute("placeholder")).not.toContain("var(");
}

test("the padding popover stays in the window from a Section's top and bottom sides", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WINDOW);
  await openEditorWith(page, NODES, SECTION);
  const inspector = await styleOf(page, SECTION);
  const box = inspector.locator(".nx-spacing-box");

  // Near the bottom of the window: the bottom side.
  await placeNear(box, "bottom");
  await side(inspector, "Padding bottom").click();
  await judgePopover(page, "Padding bottom");
  await page.keyboard.press("Escape");

  // Near the top of the panel: the top side.
  await placeNear(box, "top");
  await side(inspector, "Padding top").click();
  await judgePopover(page, "Padding top");
  await page.keyboard.press("Escape");
});

test("at the panel's narrowest, ten long presets wrap and scroll inside the popover", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const before = await page.request.get(SITE_STYLE);
  expect(before.ok()).toBe(true);
  const body = (await before.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const kept = item.tokens ?? null;
  const tokens = Array.from({ length: 10 }, (_, at) => ({
    name: `space.long-${String(at)}`,
    label: `Generous section padding for wide hero areas ${String(at + 1)}`,
    kind: "dimension",
    values: { light: `${String(8 * (at + 1))}px` },
  }));
  try {
    const written = await page.request.patch(SITE_STYLE, {
      data: { tokens: { tokens }, _overwrite: true },
    });
    expect(written.ok(), `writing the spacing: ${written.status()}`).toBe(true);
    await page.setViewportSize(WINDOW);
    await openEditorWith(page, NODES, SECTION);
    // The panel at its narrowest.
    const divider = page.getByRole("separator", {
      name: "Canvas and right panel",
    });
    await divider.focus();
    await page.keyboard.press("End");
    const inspector = page.getByTestId("inspector");
    await expect
      .poll(async () => Math.round((await inspector.boundingBox())?.width ?? 0))
      .toBeLessThanOrEqual(290);
    await styleOf(page, SECTION);
    await placeNear(inspector.locator(".nx-spacing-box"), "top");
    await side(inspector, "Padding top").click();
    await judgePopover(page, "Padding top");

    const presets = page
      .getByRole("dialog", { name: "Padding top" })
      .getByRole("radiogroup", { name: "Presets" });
    await expect(presets.getByRole("radio")).toHaveCount(11);
    const fit = await presets.evaluate(group => {
      const edge = group.getBoundingClientRect();
      const chips = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
      return {
        // Nothing runs past the popover's width; the chips wrap instead.
        sideways: group.scrollWidth > group.clientWidth + 1,
        outside: chips.filter(chip => {
          const box = chip.getBoundingClientRect();
          return box.right > edge.right + 1 || box.left < edge.left - 1;
        }).length,
        // A long name wraps inside its chip, never cut.
        cut: chips.filter(chip => chip.scrollWidth > chip.clientWidth + 1)
          .length,
        scrolls: group.scrollHeight > group.clientHeight,
        overflow: getComputedStyle(group).overflowY,
      };
    });
    expect(fit).toEqual({
      sideways: false,
      outside: 0,
      cut: 0,
      scrolls: true,
      overflow: "auto",
    });
  } finally {
    await page.request.patch(SITE_STYLE, {
      data: { tokens: kept, _overwrite: true },
    });
  }
});

test("a color popover opened from the panel's last row stays in the window", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WINDOW);
  await openEditorWith(page, NODES, SECTION);
  const inspector = await styleOf(page, SECTION);
  const row = inspector.locator('[data-section="background"] .nx-inspector__field').first();
  await placeNear(row, "bottom");
  const placed = await row.boundingBox();
  expect(placed?.y ?? 0).toBeGreaterThan(WINDOW.height - 120);
  await row.getByRole("button", { name: /^Color for / }).first().click();
  const picker = page.locator(
    '[data-slot="popover-content"].nx-style-inspector__picker'
  );
  await expect(picker).toBeVisible();
  const box = await picker.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
    WINDOW.height + 1
  );
  await page.keyboard.press("Escape");
});

test("a list scrolled with the wheel picks the row under the pointer", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Short enough that the unit menu's list has to scroll.
  await page.setViewportSize({ width: 1280, height: 420 });
  await openEditorWith(page, NODES, BOX);
  const inspector = await styleOf(page, BOX);
  const unit = inspector.getByRole("combobox", { name: /^Unit for Min width/ });
  await placeNear(unit, "bottom");
  await unit.click();
  const list = page.locator('[data-slot="select-content"]');
  await expect(list).toBeVisible();
  const viewport = list.locator("[data-radix-select-viewport]");
  expect(
    await viewport.evaluate(element => element.scrollHeight > element.clientHeight)
  ).toBe(true);
  // Scrolled by the wheel, over the list, as an author does.
  const listBox = await list.boundingBox();
  if (listBox === null) throw new Error("no list");
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
  await page.mouse.wheel(0, 48);
  await page.waitForTimeout(300);
  // A row inside the list's view, read where it is drawn now.
  const row = list
    .getByRole("option")
    .filter({ hasNotText: /^(px|%)$/ })
    .nth(2);
  const at = await row.boundingBox();
  if (at === null) throw new Error("no row");
  const chosen = (await row.textContent())?.trim() ?? "";
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.waitForTimeout(300);
  // Still where it was: nothing appeared above it and pushed it down.
  expect((await row.boundingBox())?.y).toBeCloseTo(at.y, 0);
  await page.mouse.down();
  await page.mouse.up();
  await expect(list).toHaveCount(0);
  await expect(unit).toHaveText(chosen);
});

test("Add CSS property's results stay above the panel's bottom edge", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WINDOW);
  await openEditorWith(page, NODES, BOX);
  const inspector = await styleOf(page, BOX);
  const add = inspector.getByRole("button", { name: "+ Add CSS property" });
  await placeNear(add, "bottom");
  await add.click();
  await page.keyboard.type("letter");
  const results = inspector.getByRole("listbox", { name: "CSS properties" });
  await expect(results.getByRole("option").first()).toBeVisible();
  const bottom = await inspector.evaluate(element => {
    let scroller: HTMLElement | null = element.querySelector(
      ".nx-css-picker"
    );
    while (
      scroller !== null &&
      !(
        scroller.scrollHeight > scroller.clientHeight &&
        /(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      )
    ) {
      scroller = scroller.parentElement;
    }
    return (scroller ?? element).getBoundingClientRect().bottom;
  });
  const last = await results.getByRole("option").last().boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(bottom + 1);
});

test("at the panel's narrowest, the Effects ranges and Background's Color are whole", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(WINDOW);
  await openEditorWith(page, NODES, BOX);
  const divider = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  await divider.focus();
  await page.keyboard.press("End");
  const inspector = page.getByTestId("inspector");
  await expect
    .poll(async () => Math.round((await inspector.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(290);
  await styleOf(page, BOX);
  for (const [name, range] of [
    ["Opacity", "0 to 100"],
    ["Duration", "0 to 10,000"],
  ] as const) {
    const field = inspector.getByRole("textbox", { name: new RegExp(`^${name}`) });
    await expect(field).toHaveAttribute("placeholder", range);
    // The placeholder's drawn width fits the room inside the field.
    const room = await field.evaluate(input => {
      const style = getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d");
      if (context === null) return -1;
      context.font = style.font;
      const text = (input as HTMLInputElement).placeholder;
      const inside =
        input.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return inside - context.measureText(text).width;
    });
    expect(room, `${name}'s range fits`).toBeGreaterThanOrEqual(0);
  }
  const label = inspector
    .locator('[data-section="background"] .nx-style-inspector__field-label-text')
    .first();
  await expect(label).toHaveText("Color");
  expect(
    await label.evaluate(element => element.scrollWidth <= element.clientWidth + 1)
  ).toBe(true);
});
