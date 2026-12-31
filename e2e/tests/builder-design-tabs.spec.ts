/**
 * The Design panel by kind: four tabs, Colors, Type, Spacing and Styles,
 * each with its own search words, whose groups fold, opening tidy.
 *
 * - Each tab holds its own kind of thing, and the panel names them in order.
 * - Each tab's search says what it lists.
 * - A fresh profile finds only each tab's first group open, each folded one
 *   showing what it holds; two groups opened stay open across a reload.
 * - The keyboard reaches every row's ⋯.
 * - Closing a colour's editor with Escape, five times over, leaves no
 *   tooltip on screen.
 * - Switching through all four tabs leaves the rows' columns where they were,
 *   at the panel's default width and at its narrowest.
 * - At the end of a long tab the title, the tabs and the search are where
 *   they were, the heading of the group being read held under them.
 * - No word for the code underneath ("class", "Classes", "DTCG") is shown.
 * - F2 on a row opens its editor with the name ready to type over; Escape
 *   closes it back to the row, and neither press moves the canvas selection.
 * - At the panel's narrowest, the last row's editor opens whole in the window.
 * - At the panel's narrowest, Text reads top to bottom: Fonts ("Manage
 *   fonts…" on its header), Text styles, Default text ("How text works" on its
 *   header), the screen sizes for fluid text, the type scale, then the font
 *   and weight values.
 */
import { expect, type Page } from "@playwright/test";

import { clickBlock, openEditorWith, selection } from "./canvas/editor-driver";
import {
  openDesignGroup,
  openDesignGroups,
  openTextTabGroup,
} from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const NODES = [
  {
    id: "tabs-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the Design panel" },
  },
];

const TABS = ["Colors", "Text", "Spacing", "Styles"] as const;

async function openDesign(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
}

function tab(page: Page, name: string) {
  return page
    .getByRole("region", { name: "Design panel" })
    .getByRole("tab", { name: new RegExp(`^${name}`) });
}

async function switchTo(page: Page, name: string): Promise<void> {
  await tab(page, name).click();
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
}

/** The first variable row's name and value columns, in the window. */
async function firstRowColumns(page: Page) {
  // A variable's row, beside its ⋯: the fonts and site text rows a tab may
  // list first are other lists, with no ⋯ of their own, and run the whole
  // width.
  const row = page
    .locator(".nx-vars__line:has(.nx-vars__more) > .nx-vars__row")
    .first();
  await expect(row).toBeVisible();
  const body = await page
    .locator(".nx-vars__body")
    .first()
    .evaluate(element => element.clientWidth);
  const columns = await row.evaluate(element => {
    const at = (box: Element | null) => {
      const rect = box?.getBoundingClientRect();
      return rect === undefined
        ? null
        : { left: Math.round(rect.left), right: Math.round(rect.right) };
    };
    return {
      row: at(element),
      name: at(element.querySelector(".nx-vars__name")),
      swatch: at(element.querySelector(".nx-vars__swatch")),
      // The ⋯ beside the row, on the same line.
      more: at(element.parentElement?.querySelector(".nx-vars__more") ?? null),
    };
  });
  return { ...columns, body };
}

/** The room inside every panel body the open tab draws. */
function bodyWidths(page: Page): Promise<number[]> {
  return page
    .locator(".nx-vars__body")
    .evaluateAll(bodies => bodies.map(body => body.clientWidth));
}

test("lists Text top to bottom at the panel's narrowest: fonts, text styles, default text, word styles, screen sizes, then the values", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("separator", { name: "Panel and canvas" }).focus();
  await page.keyboard.press("Home");
  await expect
    .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(240);
  await switchTo(page, "Text");
  // Every part drawn, the text styles' read included.
  await expect(
    panel.getByRole("button", { name: /^Text styles, \d+$/ })
  ).toBeVisible();
  const order = await panel
    .locator("section[data-group]")
    .evaluateAll(sections =>
      sections.map(section => section.getAttribute("data-group"))
    );
  expect(order.slice(0, 6)).toEqual([
    "font-roles",
    "text-styles",
    "site-text",
    "word-styles",
    "fluid-range",
    "type",
  ]);
  // The font and weight values, where the site has some, come last.
  expect(order.slice(6).every(group => group === "fonts")).toBe(true);
  // Each link on its section's header row.
  const headOf = (name: string) =>
    panel.locator(".nx-vars__group-head").filter({
      has: page.getByRole("button", { name: new RegExp(`^${name}, \\d+$`) }),
    });
  await expect(
    headOf("Fonts").getByRole("button", { name: "Manage fonts…" })
  ).toBeVisible();
  await expect(
    headOf("Default text").getByRole("link", { name: "How text works" })
  ).toBeVisible();
  // A first visit opens Fonts alone; the others say what they hold.
  for (const name of ["Text styles", "Default text", "Fluid text range"]) {
    await expect(
      panel.getByRole("button", { name: new RegExp(`^${name}, \\d+$`) })
    ).toHaveAttribute("aria-expanded", "false");
  }
  await expect(
    panel.getByRole("button", { name: /^Fonts, \d+$/ })
  ).toHaveAttribute("aria-expanded", "true");
});

test("keeps its title, tabs and search in reach at the end of a long tab, with one group's heading held under them", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  await switchTo(page, "Text");
  const panel = page.getByRole("region", { name: "Design panel" });
  // Every part drawn, the text styles' read included, and every group open:
  // the tab at its longest.
  await expect(
    panel.getByRole("button", { name: /^Text styles, \d+$/ })
  ).toBeVisible();
  await openDesignGroups(panel);
  const head = panel.locator(".nx-pb-design__head");
  const search = panel.getByRole("searchbox", { name: "Search Design" });
  const before = await head.boundingBox();

  // Part way down the type sizes: the heading drawn at the top of the list is
  // theirs, held there over their rows, and no other group's is.
  const list = panel.locator(".nx-pb-design__body:visible");
  const held = await list.evaluate(element => {
    const top = element.getBoundingClientRect().top;
    const sizes = element.querySelector('section[data-group="type"]');
    if (sizes === null) return null;
    element.scrollTop += sizes.getBoundingClientRect().top - top + 60;
    return [...element.querySelectorAll("[data-group]")]
      .filter(group => {
        const heading = group.querySelector(".nx-vars__group-head");
        const at = heading?.getBoundingClientRect().top ?? top - 100;
        return Math.abs(at - top) < 2;
      })
      .map(group => group.getAttribute("data-group"));
  });
  expect(held).toEqual(["type"]);

  // Then on as an author scrolls, with the wheel over the rows, to the end.
  await list.hover();
  const left = () =>
    list.evaluate(
      element => element.scrollHeight - element.clientHeight - element.scrollTop
    );
  expect(
    await list.evaluate(element => element.scrollHeight - element.clientHeight),
    "the tab is longer than its room"
  ).toBeGreaterThan(200);
  await expect(async () => {
    await page.mouse.wheel(0, 2_000);
    expect(await left()).toBeLessThanOrEqual(1);
  }).toPass();

  // The head is where it was, whole, and over nothing.
  expect(await head.boundingBox()).toEqual(before);
  await expect(panel.getByRole("heading", { name: "Design" })).toBeInViewport({
    ratio: 1,
  });
  await expect(search).toBeInViewport({ ratio: 1 });
  // A click on another tab still lands.
  await tab(page, "Colors").click();
  await expect(tab(page, "Colors")).toHaveAttribute("aria-selected", "true");
  await expect(
    panel.getByRole("button", { name: /^Text and surfaces, \d+$/ })
  ).toBeVisible();
});

test("names its four tabs in order, each holding its own kind", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  await expect(panel.getByRole("heading", { name: "Design" })).toBeVisible();
  await expect(panel.getByRole("tab")).toHaveText([...TABS]);
  // Colours: the colour variables.
  await expect(
    panel.getByRole("button", { name: /^Text and surfaces, \d+$/ })
  ).toBeVisible();
  // Type: the Fonts header, with the way to the site's fonts, over the Body
  // and Headings fonts, then the type sizes.
  await switchTo(page, "Text");
  await expect(
    panel.getByRole("region", { name: /^Fonts, \d+$/ })
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Manage fonts…" })
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: /^Type scale, \d+$/ })
  ).toBeVisible();
  // Spacing: spacing, radius, shadows and the widths, each its own
  // group.
  await switchTo(page, "Spacing");
  for (const heading of ["Spacing", "Radius", "Shadows", "Widths"]) {
    await expect(
      panel.getByRole("button", { name: new RegExp(`^${heading}, \\d+$`) })
    ).toBeVisible();
  }
  await expect(
    panel.getByRole("button", { name: /^Text and surfaces, \d+$/ })
  ).toHaveCount(0);
});

/** The Colors tab's named groups' headings, in order. */
function colourHeadings(page: Page) {
  return page
    .getByRole("region", { name: "Design panel" })
    .locator("[data-colour-group] .nx-vars__group-toggle");
}

test("says in each tab's search what that tab lists", async ({ page }) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const search = page
    .getByRole("region", { name: "Design panel" })
    .getByRole("searchbox", { name: "Search Design" });
  for (const [name, words] of [
    ["Colors", "Search colors"],
    ["Text", "Search text"],
    ["Spacing", "Search spacing"],
    ["Styles", "Search styles"],
  ] as const) {
    await switchTo(page, name);
    await expect(search, name).toHaveAttribute("placeholder", words);
  }
});

test("opens only the first group on a fresh profile, sums up the folded ones, and keeps two groups open across a reload", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  const headings = colourHeadings(page);
  await expect(headings.first()).toHaveAttribute("aria-expanded", "true");
  const count = await headings.count();
  expect(count, "the site has more than one group of colors").toBeGreaterThan(
    1
  );
  for (let at = 1; at < count; at += 1) {
    await expect(headings.nth(at)).toHaveAttribute("aria-expanded", "false");
  }
  // A folded group shows its count in its name and a strip of its swatches.
  const second = panel.locator("[data-colour-group]").nth(1);
  await expect(second.locator(".nx-vars__group-strip")).toBeVisible();
  await expect(second.locator(".nx-vars__row")).toHaveCount(0);
  // The other tabs open on their first group too.
  await switchTo(page, "Spacing");
  const spacing = panel.locator(".nx-vars__group-toggle");
  await expect(spacing.first()).toHaveAttribute("aria-expanded", "true");
  await expect(spacing.nth(1)).toHaveAttribute("aria-expanded", "false");
  // A folded group holding sizes sums them up beside its name.
  await expect(
    panel.locator("[data-folded] .nx-vars__group-summary").first()
  ).toBeVisible();

  // Two groups open, kept across a reload.
  await switchTo(page, "Colors");
  const name = (await headings.nth(1).getAttribute("aria-label")) ?? "";
  await openDesignGroup(panel, name.replace(/, \d+$/, ""));
  await page.reload();
  await openDesign(page);
  await switchTo(page, "Colors");
  await expect(colourHeadings(page).first()).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(colourHeadings(page).nth(1)).toHaveAttribute(
    "aria-expanded",
    "true"
  );
});

test("reaches every row's ⋯ from the keyboard", async ({ page }) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  const first = panel.locator("[data-colour-group]").first();
  const mores = await first
    .locator(".nx-vars__line .nx-vars__more")
    .evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? "")
    );
  expect(mores.length).toBeGreaterThan(0);
  await first.locator(".nx-vars__row").first().focus();
  const reached = new Set<string>();
  for (let press = 0; press < mores.length * 2 + 2; press += 1) {
    const label = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? ""
    );
    // A row's ⋯; the next group's heading has a ⋯ of its own.
    if (
      label.startsWith("More actions for ") &&
      !label.startsWith("More actions for group ")
    ) {
      reached.add(label);
      // Shown while it has the keyboard's focus.
      await expect(page.locator(":focus")).toHaveCSS("opacity", "1");
    }
    await page.keyboard.press("Tab");
  }
  expect([...reached].sort()).toEqual([...mores].sort());
});

test("leaves no tooltip on screen after a colour's editor is closed with Escape, five times over", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  const row = panel.locator("[data-colour-group] .nx-vars__row").first();
  // The control: the row's tooltip does show, on the pointer, and goes.
  await row.hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  // Away to the window's edge, in steps as a hand moves it: a pointer that
  // jumps leaves the tooltip open for it to be reached.
  await page.mouse.move(5, 500, { steps: 10 });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  for (let round = 1; round <= 5; round += 1) {
    await row.click();
    await expect(
      page.locator(".nx-vars-editor"),
      `round ${round}`
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".nx-vars-editor")).toHaveCount(0);
    await expect(row).toBeFocused();
    // Past the tooltip's delay, with the pointer still where it was.
    await page.waitForTimeout(600);
    await expect(page.getByRole("tooltip"), `round ${round}`).toHaveCount(0);
  }
});

test("keeps the rows' columns where they were across all four tabs, at the default width and the narrowest", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  for (const width of ["default", "narrowest"] as const) {
    if (width === "narrowest") {
      const divider = page.getByRole("separator", { name: "Panel and canvas" });
      await divider.focus();
      await page.keyboard.press("Home");
      await expect
        .poll(async () =>
          Math.round(
            (
              await page
                .getByRole("region", { name: "Design panel" })
                .boundingBox()
            )?.width ?? 0
          )
        )
        .toBeLessThanOrEqual(240);
    }
    await switchTo(page, "Colors");
    const before = await firstRowColumns(page);
    // Measured while each tab is open: every variable row spans the same
    // room, and every tab's body is as wide as Colours'.
    for (const name of ["Text", "Spacing", "Styles"]) {
      await switchTo(page, name);
      // A first visit opens only Text's Fonts: open its type scale, whose
      // rows are the variable rows measured.
      if (name === "Text") {
        await openTextTabGroup(
          page.getByRole("region", { name: "Design panel" }),
          "Type scale"
        );
      }
      const widths = await bodyWidths(page);
      expect(widths, `${name} at the ${width} width`).toEqual(
        widths.map(() => before.body)
      );
      if (name !== "Styles") {
        const here = await firstRowColumns(page);
        expect(here.row, `${name}'s rows at the ${width} width`).toEqual(
          before.row
        );
      }
    }
    // And back on Colours, the same columns as before.
    await switchTo(page, "Colors");
    expect(await firstRowColumns(page), `at the ${width} width`).toEqual(
      before
    );
    // Every tab name shows in full.
    for (const name of TABS) {
      const full = await tab(page, name).evaluate(
        element => element.scrollWidth <= element.clientWidth
      );
      expect(full, `${name} at the ${width} width`).toBe(true);
    }
  }
});

test("shows no word for the code underneath in any tab", async ({ page }) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const panel = page.getByRole("region", { name: "Design panel" });
  for (const name of TABS) {
    await switchTo(page, name);
    const text = await panel.innerText();
    expect(text, `${name}: no "class"`).not.toMatch(/\bclass(es)?\b/i);
    expect(text, `${name}: "DTCG" only as a hint`).not.toMatch(/DTCG/);
  }
});

test("F2 renames a row in place, and Escape closes the field back to the row without moving the selection", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openEditorWith(page, NODES, "tabs-text");
  await clickBlock(page, "tabs-text");
  await expect.poll(() => selection(page)).toEqual(["tabs-text"]);
  await openDesign(page);
  // The first variable's line: its row gives way to the name field while
  // it is renamed, so the row is found inside it.
  const line = page.locator(".nx-vars__item").first();
  const row = line.locator(".nx-vars__row");
  await row.focus();
  await page.keyboard.press("F2");
  const name = line.getByRole("textbox", { name: /^Name of / });
  await expect(name).toBeFocused();
  await expect(page.locator(".nx-vars-editor")).toHaveCount(0);
  // The whole name is selected, so typing replaces it.
  expect(
    await name.evaluate(
      (input: HTMLInputElement) =>
        input.selectionStart === 0 && input.selectionEnd === input.value.length
    )
  ).toBe(true);

  await page.keyboard.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(await selection(page)).toEqual(["tabs-text"]);
  // Back on the row, its tooltip may show again once the counts are read,
  // and an Escape closes that first. The next leaves the panel for the
  // canvas, and the block is still selected after every press.
  const tooltip = page.getByRole("tooltip");
  if (await tooltip.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await expect(row).toBeFocused();
    expect(await selection(page)).toEqual(["tabs-text"]);
  }
  await page.keyboard.press("Escape");
  await expect(row).not.toBeFocused();
  expect(await selection(page)).toEqual(["tabs-text"]);
});

test("at the panel's narrowest, the last row's editor opens whole inside the window", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, "tabs-text");
  await openDesign(page);
  const divider = page.getByRole("separator", { name: "Panel and canvas" });
  await divider.focus();
  await page.keyboard.press("Home");
  const panel = page.getByRole("region", { name: "Design panel" });
  await expect
    .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(240);
  const last = panel.locator(".nx-vars__row").last();
  await last.scrollIntoViewIfNeeded();
  await last.click();
  const editor = page.locator(".nx-vars-editor");
  await expect(editor).toBeVisible();
  const box = await editor.boundingBox();
  expect(box, "the editor is drawn").not.toBeNull();
  if (box === null) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(box.y + box.height).toBeLessThanOrEqual(720);
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
});
