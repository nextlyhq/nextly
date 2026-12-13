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
 * - a scrolled list picks the row under the pointer, and a
 *   unit suffix is a 24 by 24 target;
 * - "Add CSS property"'s results stay above the panel's bottom edge;
 * - at the panel's narrowest, the Effects ranges, the Background group's
 *   "Color" and a Button's "Same as the text around it · 16 px" are never
 *   cut.
 *
 * @module builder-panel-on-screen.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { clickBlock, openEditorWith, selection } from "./canvas/editor-driver";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The homepage is reseeded, and one test writes the site's spacing.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const SECTION = "on-screen-section";
const BOX = "on-screen-box";
const BUTTON = "on-screen-button";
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
        {
          id: BUTTON,
          type: "core/button",
          version: 1,
          props: { label: "Go now" },
        },
      ],
    },
  },
];

const WINDOW = { width: 1280, height: 720 };

/** The right panel's narrowest width, which End on its divider takes it to. */
const NARROWEST = 308;

/** The Style tab of a block, every section open, so the panel is long. */
async function styleOf(page: Page, id: string): Promise<Locator> {
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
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
  // Every section done opening: one still growing clips what is below it.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              each =>
                each.playState === "running" &&
                each.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY
            ).length
      )
    )
    .toBe(0);
  // Playwright scrolls the clipped boxes around a control it clicks to reach
  // it, which no author can; they are put back as the editor draws them.
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("*")) {
      if (
        element.scrollTop > 0 &&
        getComputedStyle(element).overflowY === "hidden"
      ) {
        element.scrollTop = 0;
      }
    }
  });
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
      .toBeLessThanOrEqual(NARROWEST + 2);
    await styleOf(page, SECTION);
    await placeNear(inspector.locator(".nx-spacing-box"), "top");
    await side(inspector, "Padding top").click();
    await judgePopover(page, "Padding top");

    const presets = page
      .getByRole("dialog", { name: "Padding top" })
      .getByRole("radiogroup", { name: "Presets" });
    // "None", the ten, and any spacing the site has built in.
    expect(await presets.getByRole("radio").count()).toBeGreaterThanOrEqual(11);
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
  const row = inspector
    .locator('[data-section="background"] .nx-inspector__field')
    .first();
  await placeNear(row, "bottom");
  const placed = await row.boundingBox();
  expect(placed?.y ?? 0).toBeGreaterThan(WINDOW.height - 120);
  await row
    .getByRole("button", { name: /^Color for / })
    .first()
    .click();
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
  // A property added from here: letter spacing is up front in Text now.
  await page.keyboard.type("word");
  const results = inspector.getByRole("listbox", { name: "CSS properties" });
  await expect(results.getByRole("option").first()).toBeVisible();
  const bottom = await inspector.evaluate(element => {
    let scroller: HTMLElement | null = element.querySelector(".nx-css-picker");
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
  // Scrolled there, which may be animated.
  await expect
    .poll(async () => {
      const last = await results.getByRole("option").last().boundingBox();
      return (last?.y ?? Number.POSITIVE_INFINITY) + (last?.height ?? 0);
    })
    .toBeLessThanOrEqual(bottom + 1);
  // Only the panel scrolled: the editor's top bar is still at the window's
  // top.
  const bar = await page.locator(".nx-builder-topbar").boundingBox();
  expect(bar?.y ?? -1).toBe(0);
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
    .toBeLessThanOrEqual(NARROWEST + 2);
  // A Button's text size, taken from the text around it, said whole under
  // its empty box with the size it comes to.
  await styleOf(page, BUTTON);
  const note = inspector
    .locator('[data-section="typography"] .nx-style-inspector__inherited-note')
    .first();
  await expect(note).toHaveText(/^Same as the text around it · \d+(\.\d)? px$/);
  expect(
    await note.evaluate(
      element => element.scrollWidth <= element.clientWidth + 1
    )
  ).toBe(true);

  await styleOf(page, BOX);
  for (const [name, range] of [
    ["Opacity", "0 to 100"],
    ["Duration", "0 to 10,000"],
  ] as const) {
    const field = inspector.getByRole("textbox", {
      name: new RegExp(`^${name}`),
    });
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
  // The slider beside Opacity keeps room to be dragged: two thumbs' width.
  const track = await inspector
    .locator(".nx-style-inspector__opacity")
    .first()
    .evaluate(row => row.firstElementChild?.getBoundingClientRect().width ?? 0);
  expect(track).toBeGreaterThanOrEqual(32);
  const label = inspector
    .locator(
      '[data-section="background"] .nx-style-inspector__field-label-text'
    )
    .first();
  await expect(label).toHaveText("Color");
  expect(
    await label.evaluate(
      element => element.scrollWidth <= element.clientWidth + 1
    )
  ).toBe(true);
});

// Last: it narrows the window, which the editor keeps until it reloads.
test("a scrolled list picks the row under the pointer", async ({ page }) => {
  test.setTimeout(180_000);
  // Short enough that the unit menu's list has to scroll.
  await page.setViewportSize({ width: 1280, height: 420 });
  await openEditorWith(page, NODES, BOX);
  const inspector = await styleOf(page, BOX);
  const unit = inspector.getByRole("combobox", { name: /^Unit for Min width/ });
  await placeNear(unit, "bottom");
  // The unit suffix is a whole target: at least 24 by 24.
  const target = await unit.boundingBox();
  expect(target?.height ?? 0).toBeGreaterThanOrEqual(24);
  expect(target?.width ?? 0).toBeGreaterThanOrEqual(24);
  await unit.click();
  const list = page.locator('[data-slot="select-content"]');
  await expect(list).toBeVisible();
  const viewport = list.locator("[data-radix-select-viewport]");
  expect(
    await viewport.evaluate(
      element => element.scrollHeight > element.clientHeight
    )
  ).toBe(true);
  // A row in the list's view, and where it is drawn before any scrolling.
  const row = list
    .getByRole("option")
    .filter({ hasNotText: /^(px|%)$/ })
    .nth(3);
  const readRow = async (): Promise<{ y: number; scrolled: number }> => ({
    y: (await row.boundingBox())?.y ?? Number.NaN,
    scrolled: await viewport.evaluate(element => element.scrollTop),
  });
  const before = await readRow();
  // Scrolled as an author does, by resting the pointer on the arrow at the
  // list's foot: the arrow above the list appears as it leaves the top.
  const down = list.locator('[data-slot="select-scroll-down-button"]');
  await down.hover();
  await expect(
    list.locator('[data-slot="select-scroll-up-button"]')
  ).toBeVisible();
  // Off the arrow, onto the list, so it stops.
  const listBox = await list.boundingBox();
  if (listBox === null) throw new Error("no list");
  await page.mouse.move(
    listBox.x + listBox.width / 2,
    listBox.y + listBox.height / 2
  );
  await page.waitForTimeout(300);
  const after = await readRow();
  expect(after.scrolled).toBeGreaterThan(0);
  // Moved by the scroll and by nothing else, within a pixel's rounding: an
  // arrow that took room pushed every row down by its 24px as it appeared.
  const moved = before.y - (after.scrolled - before.scrolled);
  expect(Math.abs(after.y - moved)).toBeLessThanOrEqual(2);
  const at = await row.boundingBox();
  if (at === null) throw new Error("no row");
  const chosen = (await row.textContent())?.trim() ?? "";
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect(list).toHaveCount(0);
  await expect(unit).toHaveText(chosen);
});
