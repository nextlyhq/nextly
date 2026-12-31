/**
 * The Design panel's value controls in the browser: a size is a number with
 * the block panel's unit menu, and a line height a multiple of the text size
 * with an offer of pixels for a number too large to be one.
 *
 * - A bare number saves as pixels, read back from the stored site style.
 * - At the panel's narrowest, the last row's unit menu opens inside the
 *   window.
 * - "Use 20px" under a line height of 20 saves 20px.
 * - A font variable is chosen from the picker, never typed, and a weight by
 *   name, each saved as the value the site's stylesheet reads.
 * - A duration keeps its number when its unit changes, and a custom value
 *   that would load a file is refused where it is typed.
 */
import { expect, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroup, openTextTabGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const NODES = [
  {
    id: "values-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the Design panel's values" },
  },
];
const TOKENS = [
  { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
  { name: "line-height.body", kind: "number", values: { light: "1.5" } },
  { name: "space.2", kind: "dimension", values: { light: "0.5rem" } },
  { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  {
    name: "font.heading",
    kind: "fontFamily",
    values: { light: "Georgia, serif" },
  },
  { name: "weight.strong", kind: "fontWeight", values: { light: "700" } },
  { name: "duration.fast", kind: "duration", values: { light: "200ms" } },
  { name: "custom.grid", kind: "custom", values: { light: "repeat(3, 1fr)" } },
];

async function storedTokens(page: Page): Promise<unknown> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return item.tokens ?? null;
}

/** One variable's light value, as stored. */
async function storedValue(page: Page, name: string): Promise<unknown> {
  const tokens = (await storedTokens(page)) as {
    tokens?: { name: string; values: { light: string } }[];
  } | null;
  return tokens?.tokens?.find(token => token.name === name)?.values.light;
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  // Dropping a variable is refused until every page is counted.
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

async function openDesign(page: Page, tab: string): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
}

test("a size is a number with a unit menu, saves a bare number as pixels, and its menu opens inside the window at the narrowest", async ({
  page,
}) => {
  // The first test of the file also waits for the editor's first compile.
  test.setTimeout(300_000);
  const before = await storedTokens(page);
  try {
    await seed(page, { tokens: TOKENS });
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditorWith(page, NODES, "values-text");
    await openDesign(page, "Spacing");
    const panel = page.getByRole("region", { name: "Design panel" });

    // Space 2, not the built-in Space 4, which Design lists only while
    // something uses it.
    await panel.getByRole("button", { name: /^Space 2/ }).click();
    const editor = page.locator(".nx-vars-editor");
    await expect(editor.getByLabel("Light", { exact: true })).toHaveValue(
      "0.5"
    );
    await editor.getByLabel("Unit for Light").click();
    for (const unit of ["px", "rem", "em", "%", "vw", "vh"]) {
      await expect(
        page.getByRole("option", { name: unit, exact: true })
      ).toBeVisible();
    }
    await page.getByRole("option", { name: "px", exact: true }).click();
    const light = editor.getByLabel("Light", { exact: true });
    await light.fill("16");
    await light.press("Enter");
    await expect.poll(() => storedValue(page, "space.2")).toBe("16px");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();

    // The narrowest panel, and the last row's menu.
    const divider = page.getByRole("separator", { name: "Panel and canvas" });
    await divider.focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => Math.round((await panel.boundingBox())?.width ?? 0))
      .toBeLessThanOrEqual(240);
    // The last size row: the tab's last row is an Other value with no unit.
    const last = panel.locator('.nx-vars__row[data-kind="dimension"]').last();
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(editor).toBeVisible();
    await editor.getByLabel("Unit for Light").click();
    const menu = page.getByRole("listbox");
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    expect(box, "the unit menu is drawn").not.toBeNull();
    if (box !== null) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1280);
      expect(box.y + box.height).toBeLessThanOrEqual(720);
    }
    await page.keyboard.press("Escape");
  } finally {
    await seed(page, before);
  }
});

test("a line height of 20 offers 20px, and uses it when asked", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const before = await storedTokens(page);
  try {
    await seed(page, { tokens: TOKENS });
    await openEditorWith(page, NODES, "values-text");
    await openDesign(page, "Text");
    const panel = page.getByRole("region", { name: "Design panel" });
    // A first visit opens only the tab's first section: open the type scale.
    await openTextTabGroup(panel, "Type scale");
    // The type size's row; the Type tab also lists the Body font.
    await panel.getByRole("button", { name: /^Body, size/ }).click();
    const editor = page.locator(".nx-vars-editor");
    const line = editor.getByLabel("Line height, light");
    await expect(line).toHaveValue("1.5");
    await line.fill("20");
    await line.press("Enter");
    await expect(
      editor.getByText("20× the text size. Did you mean 20px?")
    ).toBeVisible();
    await editor.getByRole("button", { name: "Use 20px" }).click();
    await expect.poll(() => storedValue(page, "line-height.body")).toBe("20px");
  } finally {
    await seed(page, before);
  }
});

test("a font variable is picked from the site's and the system's fonts, and a weight by name", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const before = await storedTokens(page);
  try {
    await seed(page, { tokens: TOKENS });
    await openEditorWith(page, NODES, "values-text");
    await openDesign(page, "Text");
    const panel = page.getByRole("region", { name: "Design panel" });
    const editor = page.locator(".nx-vars-editor");

    // The Headings font variable's row ("Headings font, …"), not the
    // Headings font picker above it ("Headings font (…)"), in a group a first
    // visit leaves folded.
    await openDesignGroup(panel, "Fonts and weights");
    await panel.getByRole("button", { name: /^Headings font, / }).click();
    // A picker, with no box to type a family into.
    await expect(editor.getByRole("textbox", { name: "Light" })).toHaveCount(0);
    await editor.getByRole("button", { name: /^Font, / }).click();
    const list = page.getByRole("listbox");
    await expect(list.getByRole("group", { name: "System" })).toBeVisible();
    // The picker's own way to the site's fonts, at the foot of its list.
    await expect(
      page
        .locator(".nx-font-pick__footer")
        .getByRole("button", { name: "Manage fonts…" })
    ).toBeVisible();
    // Picked by name, and stored as that family exactly.
    await list
      .getByRole("group", { name: "System" })
      .getByRole("option", { name: /^Monospace/ })
      .click();
    await expect
      .poll(() => storedValue(page, "font.heading"))
      .toBe("monospace");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();

    await panel.getByRole("button", { name: /^Strong/ }).click();
    await editor.getByLabel("Light", { exact: true }).click();
    await page.getByRole("option", { name: /^Regular 400/ }).click();
    await expect.poll(() => storedValue(page, "weight.strong")).toBe("400");
  } finally {
    await seed(page, before);
  }
});

test("a duration changes unit keeping its number, and a custom value that would load a file is refused in its field", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const before = await storedTokens(page);
  try {
    await seed(page, { tokens: TOKENS });
    await openEditorWith(page, NODES, "values-text");
    await openDesign(page, "Spacing");
    const panel = page.getByRole("region", { name: "Design panel" });
    const editor = page.locator(".nx-vars-editor");
    // A duration and a custom value sit in a group a first visit leaves
    // folded.
    await openDesignGroup(panel, "Other values");

    await panel.getByRole("button", { name: /^Fast/ }).click();
    await expect(editor.getByLabel("Light", { exact: true })).toHaveValue(
      "200"
    );
    await editor.getByLabel("Unit for Light").click();
    await page.getByRole("option", { name: "s", exact: true }).click();
    await expect.poll(() => storedValue(page, "duration.fast")).toBe("200s");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();

    await panel.getByRole("button", { name: /^Custom grid/ }).click();
    const light = editor.getByLabel("Light", { exact: true });
    await light.fill("url(https://elsewhere.example/a.png)");
    await light.press("Enter");
    await expect(light).toHaveAttribute("aria-invalid", "true");
    await expect(editor.getByText(/would load a file/)).toBeVisible();
    // Nothing reached the site style.
    expect(await storedValue(page, "custom.grid")).toBe("repeat(3, 1fr)");
  } finally {
    await seed(page, before);
  }
});
