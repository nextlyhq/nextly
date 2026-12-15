/**
 * Every style state shows what it inherits, in the builder, as an author
 * reads it.
 *
 * - Design › Styles › Button › Primary: in Normal, Hover and Disabled, the
 *   Background color left empty shows the colour it inherits, named by its
 *   variable, grayed, its swatch painted, and tagged "from site", since the
 *   block's default is one of the site's colours.
 * - A worn style (Secondary), edited at Hover, shows its own Normal value
 *   tagged "from Normal".
 * - A placed Button wearing Secondary, at Hover and Disabled: its empty
 *   Background color says "from Secondary style", named by its variable.
 * - The variable's code name shows only while "Show CSS names" is on.
 *
 * Reads the site's styles and writes none, so it takes the site style's
 * lock against a spec changing them meanwhile. Each test makes its own page.
 *
 * @module tests/builder-inherited-values.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { openDesignGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.siteStyle] });

const ENTRIES = "/admin/api/collections/pages/entries";
const BUTTON = "00000000-0000-4000-8000-00000000e351";
const SECONDARY = "look:core/button:secondary";

async function savePage(page: Page): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Inherited values ${stamp}`,
      slug: `inherited-values-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: BUTTON,
            type: "core/button",
            version: 1,
            props: { label: "Book a trip" },
            classes: [SECONDARY],
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page): Promise<void> {
  const id = await savePage(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Open a Button style in the style editor, from Design › Styles. */
async function openButtonStyle(page: Page, name: string): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  const shown = await panel
    .waitFor({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Styles/ }).click();
  const blockStyles = page.getByRole("region", { name: "Block styles" });
  await openDesignGroup(blockStyles, "Button");
  await blockStyles
    .getByRole("list", { name: "Button styles" })
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  const bar = page.getByRole("group", { name: `Editing ${name}` });
  await expect(bar).toBeVisible();
  return bar;
}

/** Choose a state from a State switch. */
async function chooseState(
  page: Page,
  bar: Locator,
  state: string
): Promise<void> {
  await bar.getByRole("button", { name: /^State: / }).click();
  await page
    .getByRole("menuitemradio", { name: new RegExp(`^${state}`) })
    .click();
  await expect(
    bar.getByRole("button", { name: new RegExp(`^State: ${state}`) })
  ).toBeVisible();
}

/**
 * The Background section's colour field. Its row is named "Color", since
 * the section says what it colours, and the name goes on with where the
 * value comes from.
 */
const BACKGROUND_COLOR = /^Color(\s|$)/;

/** The Background section's colour row in the right panel. */
function backgroundRow(page: Page): Locator {
  return page
    .getByTestId("inspector")
    .getByRole("region", { name: /^Background(\s?has changes)?$/ })
    .locator(".nx-inspector__field")
    .filter({
      has: page.getByRole("textbox", { name: BACKGROUND_COLOR }),
    });
}

/** Open the Background group in the right panel when it is folded. */
async function openBackground(page: Page): Promise<void> {
  const header = page
    .getByTestId("inspector")
    .getByRole("button", { name: /^Background/ })
    .first();
  if ((await header.getAttribute("aria-expanded")) === "false") {
    await header.click();
  }
}

/**
 * What the Background color row shows while nothing is set there: its
 * hint, the swatch's paint, whether the swatch is marked inherited, and the
 * tag.
 */
async function inheritedBackground(page: Page) {
  await openBackground(page);
  const row = backgroundRow(page);
  await expect(row).toBeVisible();
  const box = row.getByRole("textbox", { name: BACKGROUND_COLOR });
  const swatch = row.locator(".nx-style-inspector__swatch");
  return {
    value: await box.inputValue(),
    hint: await box.getAttribute("placeholder"),
    painted: await swatch.evaluate(element =>
      (element as HTMLElement).style.getPropertyValue("--nx-swatch")
    ),
    inherited: (await swatch.getAttribute("data-inherited")) !== null,
    // Drawn in the field's box, after the value it marks.
    tag: await row
      .locator(".nx-style-inspector__in-field-tag [data-source-tag]")
      .textContent(),
  };
}

/** A hint that names a colour by its variable: words, never code or hex. */
function expectNamed(hint: string | null): void {
  expect(hint ?? "").toMatch(/^[A-Z][\w ()]*$/);
  expect(hint ?? "").not.toMatch(/^#|var\(|--/);
}

test.describe("every state shows what it inherits", () => {
  test.describe.configure({ timeout: 180_000 });

  test("Design › Styles › Button › Primary shows the block's defaults in Normal, Hover and Disabled", async ({
    page,
  }) => {
    await openBuilder(page);
    const bar = await openButtonStyle(page, "Primary");
    for (const state of ["Normal", "Hover", "Disabled"]) {
      if (state !== "Normal") await chooseState(page, bar, state);
      const shown = await inheritedBackground(page);
      expect(shown.value, state).toBe("");
      expectNamed(shown.hint);
      expect(shown.painted, state).not.toBe("");
      expect(shown.inherited, state).toBe(true);
      expect(shown.tag, state).toBe("from site");
    }
  });

  test("a worn style shows its own Normal value in Hover, tagged Normal", async ({
    page,
  }) => {
    await openBuilder(page);
    const bar = await openButtonStyle(page, "Secondary");
    await chooseState(page, bar, "Hover");
    const shown = await inheritedBackground(page);
    expect(shown.value).toBe("");
    expectNamed(shown.hint);
    expect(shown.painted).not.toBe("");
    expect(shown.tag).toBe("from Normal");
  });

  test("a placed Button wearing Secondary names the style, in Hover and Disabled, with the code name only under Show CSS names", async ({
    page,
  }) => {
    await openBuilder(page);
    const layers = page.getByRole("button", { name: "Layers", exact: true });
    if ((await layers.getAttribute("aria-pressed")) !== "true") {
      await layers.click();
    }
    await page
      .getByRole("tree", { name: "Layers" })
      .locator(`[data-nx-layer="${BUTTON}"]`)
      .click();
    await page
      .getByTestId("inspector")
      .getByRole("tab", { name: "Style", exact: true })
      .click();
    const bar = page.getByRole("region", { name: "What you're editing" });
    for (const state of ["Hover", "Disabled"]) {
      await chooseState(page, bar, state);
      const shown = await inheritedBackground(page);
      expect(shown.value, state).toBe("");
      expectNamed(shown.hint);
      expect(shown.painted, state).not.toBe("");
      expect(shown.tag, state).toBe("from Secondary style");
    }

    // The variable's code name, only while CSS names are shown.
    const names = backgroundRow(page).locator(".nx-css-names");
    await expect(names).toHaveCount(0);
    const options = page.getByRole("button", { name: "Panel options" });
    const toggle = page.getByRole("menuitemcheckbox", {
      name: "Show CSS names",
    });
    await options.click();
    await toggle.click();
    try {
      await expect(names).toHaveText(
        /^background-color, --[\w-]*color-surface$/
      );
    } finally {
      // Put back as it was found, whatever happened above.
      await options.click();
      await toggle.click();
    }
    await expect(names).toHaveCount(0);
  });
});
