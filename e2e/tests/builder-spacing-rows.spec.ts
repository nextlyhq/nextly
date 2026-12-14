/**
 * Padding and Margin in the Style tab as linked rows, in a real browser:
 *
 * - each shows as "Top & bottom" and "Sides", with no spacing box, every row
 *   reading the value in force with where it comes from, never a blank or a
 *   dash, and no CSS names while "Show CSS names" is off;
 * - "Custom…" takes a number with its unit, the row reads "Custom · 24 px"
 *   with a dot and Reset beside it, and the canvas follows at once;
 * - "Set each side" shows Top, Right, Bottom and Left on their own rows, and
 *   "Link sides" links them again, keeping the top and left values;
 * - Reset puts the value in force back, and one undo brings the value back;
 * - at the inspector's narrowest, no row's words are cut short.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  block,
  clickBlock,
  openEditorWith,
  selection,
} from "./canvas/editor-driver";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage] });

const BOX = "spacing-rows-box";
const TEXT = "spacing-rows-text";
const NODES = [
  {
    id: BOX,
    type: "core/box",
    version: 1,
    props: { as: "div" },
    slots: {
      children: [
        {
          id: TEXT,
          type: "core/heading",
          version: 1,
          props: { text: "Inside the box", level: "h2" },
        },
      ],
    },
  },
];
/** The editor's undo: `mod` is Control in the suite's browser. */
const UNDO = "Control+z";

/** Open the builder on the Box and show its Style tab's Spacing section. */
async function openBoxSpacing(page: Page): Promise<Locator> {
  await openEditorWith(page, NODES, TEXT);
  await clickBlock(page, TEXT);
  await expect.poll(() => selection(page)).toEqual([TEXT]);
  // From the canvas, Escape goes up to the Box holding the heading.
  await page.keyboard.press("Escape");
  await expect.poll(() => selection(page)).toEqual([BOX]);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();
  const spacing = inspector.getByRole("button", { name: /^Spacing/ });
  if ((await spacing.getAttribute("aria-expanded")) !== "true") {
    await spacing.click();
  }
  await expect(spacing).toHaveAttribute("aria-expanded", "true");
  return inspector;
}

/** A property's rows: "padding" or "margin". */
function rows(inspector: Locator, property: string): Locator {
  return inspector.locator(`[data-spacing-rows="${property}"]`);
}

/** The names of a property's rows, in order. */
function rowNames(inspector: Locator, property: string): Promise<string[]> {
  return rows(inspector, property)
    .locator(".nx-spacing-row__label")
    .allTextContents();
}

/** Choose "Custom…" on a row and type a number into it. */
async function custom(
  page: Page,
  inspector: Locator,
  name: string,
  value: string
): Promise<void> {
  await inspector.getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: /^Custom…/ }).click();
  const number = inspector.getByRole("textbox", { name });
  await number.fill(value);
  await number.press("Enter");
  await expect(inspector.getByRole("combobox", { name })).toBeVisible();
}

function paddingOf(locator: Locator): Promise<number[]> {
  return locator.evaluate(element => {
    const style = getComputedStyle(element);
    return [
      style.paddingTop,
      style.paddingRight,
      style.paddingBottom,
      style.paddingLeft,
    ].map(each => Number.parseFloat(each));
  });
}

test("Padding and Margin each show two rows with the value in force, and no box", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const inspector = await openBoxSpacing(page);
  expect(await rowNames(inspector, "padding")).toEqual([
    "Top & bottom",
    "Sides",
  ]);
  expect(await rowNames(inspector, "margin")).toEqual([
    "Top & bottom",
    "Sides",
  ]);
  await expect(page.locator(".nx-spacing-box")).toHaveCount(0);
  await expect(page.locator(".nx-spacing-side")).toHaveCount(0);
  for (const name of [
    "Padding top & bottom",
    "Padding sides",
    "Margin top & bottom",
    "Margin sides",
  ]) {
    const picker = inspector.getByRole("combobox", { name });
    await expect(picker).toHaveAttribute("data-inherited", "");
    const text = ((await picker.textContent()) ?? "").trim();
    expect(text, name).not.toBe("");
    expect(text, name).not.toBe("–");
    expect(text, name).toContain(" · ");
  }
  // No CSS names while "Show CSS names" is off.
  expect(await rows(inspector, "padding").textContent()).not.toContain(
    "padding-"
  );
});

test("Custom… sets a row, Set each side and Link sides keep the top and left values, Reset and undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const inspector = await openBoxSpacing(page);
  const box = await block(page, BOX);

  await custom(page, inspector, "Padding sides", "24");
  const sides = inspector.getByRole("combobox", { name: "Padding sides" });
  await expect(sides).toContainText("Custom · 24 px");
  await expect(sides).not.toHaveAttribute("data-inherited", "");
  const row = rows(inspector, "padding").locator("[data-spacing-row]", {
    has: sides,
  });
  await expect(
    row.getByRole("img", { name: "Set on this block" })
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Reset Padding sides" })
  ).toBeVisible();
  // The canvas follows at once, both sides.
  await expect.poll(async () => (await paddingOf(box))[3]).toBe(24);
  expect((await paddingOf(box))[1]).toBe(24);

  // Each side on its own row; Right changed; linked again from Top and Left.
  await rows(inspector, "padding")
    .getByRole("button", { name: "Set each side" })
    .click();
  expect(await rowNames(inspector, "padding")).toEqual([
    "Top",
    "Right",
    "Bottom",
    "Left",
  ]);
  await custom(page, inspector, "Padding right", "40");
  await expect.poll(async () => (await paddingOf(box))[1]).toBe(40);
  await rows(inspector, "padding")
    .getByRole("button", { name: "Link sides" })
    .click();
  expect(await rowNames(inspector, "padding")).toEqual([
    "Top & bottom",
    "Sides",
  ]);
  await expect.poll(async () => (await paddingOf(box))[1]).toBe(24);

  // Reset: the value in force again, greyed; one undo brings 24 px back.
  await row.getByRole("button", { name: "Reset Padding sides" }).click();
  await expect(sides).toHaveAttribute("data-inherited", "");
  await expect.poll(async () => (await paddingOf(box))[3]).toBe(0);
  await page.keyboard.press(UNDO);
  await expect(sides).toContainText("Custom · 24 px");
  await expect.poll(async () => (await paddingOf(box))[3]).toBe(24);
});

test("at the inspector's narrowest, no row's words are cut short", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const inspector = await openBoxSpacing(page);
  const divider = page.getByRole("separator", {
    name: "Canvas and right panel",
  });
  await divider.focus();
  await page.keyboard.press("End");
  await expect
    .poll(async () => Math.round((await inspector.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(310);
  const cut = await inspector
    .locator(".nx-spacing-row__value, .nx-spacing-row__label")
    .evaluateAll(
      parts =>
        parts.filter(part => part.scrollWidth > part.clientWidth + 1).length
    );
  expect(cut).toBe(0);
});
