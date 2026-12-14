/**
 * The command search's "Go to" rows, in a browser: an industry word finds the
 * place by its plain name, Enter opens it, focus lands in it, and Escape
 * leads back out. "navigator" finds Layers, "token" Variables, "class"
 * Shared styles, "template" Collection templates and "breakpoint" Screen
 * sizes, in Site settings, whose closing hands focus to the rail's Settings.
 * And a Section's padding side, hovered, says what padding does before
 * where its value comes from, in one tooltip.
 *
 * @module tests/builder-command-search-go-to.spec
 */
import { expect, type Page } from "@playwright/test";

import { clickBlock, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const SECTION = "00000000-0000-4000-8000-00000000d002";
const SECTION_TEXT = "00000000-0000-4000-8000-00000000d003";

async function createPage(page: Page): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Places ${stamp}`,
      slug: `places-${stamp}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "00000000-0000-4000-8000-00000000d001",
            type: "core/heading",
            version: 1,
            props: { text: "Places heading", level: "h2" },
          },
          {
            id: SECTION,
            type: "core/section",
            version: 1,
            props: { as: "section", contained: true },
            slots: {
              children: [
                {
                  id: SECTION_TEXT,
                  type: "core/text",
                  version: 1,
                  props: { text: "A band" },
                },
              ],
            },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

function palette(page: Page) {
  return page.getByRole("dialog", { name: "Command palette" });
}

/**
 * Searches for `word`, moves to the "Go to" row named `label` with the
 * arrow keys (other groups, such as the site's pages, can list matches
 * above it) and runs it with Enter.
 */
async function goTo(page: Page, word: string, label: string): Promise<void> {
  await page.getByRole("button", { name: "Search and commands" }).click();
  await expect(palette(page)).toBeVisible();
  await palette(page).getByRole("combobox").fill(word);
  const row = palette(page)
    .getByRole("group", { name: "Go to" })
    .getByRole("option", { name: new RegExp(`^${label}`) });
  await expect(row).toBeVisible();
  // The pages found on the server land a moment later, above the places.
  await expect(palette(page)).not.toContainText("Searching pages");
  for (let step = 0; step < 30; step += 1) {
    if ((await row.getAttribute("aria-selected")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  // Gone, not only closing: while its exit runs it is still a modal, and the
  // editor leaves Escape to it.
  await expect(palette(page)).toHaveCount(0);
}

/** The left panel region the shell draws an open panel in. */
function panel(page: Page, name: string) {
  return page.locator(`section[tabindex="-1"][aria-label="${name}"]`);
}

/** Whether focus sits inside `selector`'s element. */
function focusWithin(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    target => document.activeElement?.closest(target) !== null,
    selector
  );
}

/** Escape from a panel control goes back to the canvas. */
async function escapeToCanvas(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName))
    .toBe("IFRAME");
}

test.describe("the command search's places", () => {
  test.describe.configure({ timeout: 180_000 });

  test("opens Layers, Variables, Shared styles and Collection templates by their industry words", async ({
    page,
  }) => {
    await openBuilder(page, await createPage(page));

    await goTo(page, "navigator", "Layers");
    await expect(panel(page, "Layers")).toBeVisible();
    await expect
      .poll(() => focusWithin(page, 'section[aria-label="Layers"]'))
      .toBe(true);
    await escapeToCanvas(page);

    // A fresh profile has no variables tab of its own yet: Colors.
    await goTo(page, "token", "Variables");
    const tabs = page.getByRole("tablist", { name: "Design" });
    await expect(tabs.getByRole("tab", { name: "Colors" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(tabs.getByRole("tab", { name: "Colors" })).toBeFocused();

    await goTo(page, "class", "Shared styles");
    await expect(tabs.getByRole("tab", { name: "Styles" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(tabs.getByRole("tab", { name: "Styles" })).toBeFocused();
    await expect(
      page.locator('[aria-labelledby="nx-shared-styles-all"]')
    ).toBeInViewport();
    await escapeToCanvas(page);

    // Last on Styles, which lists no variables: Colors again.
    await goTo(page, "tokens", "Variables");
    await expect(tabs.getByRole("tab", { name: "Colors" })).toBeFocused();
    // The author's own variables tab stands.
    await tabs.getByRole("tab", { name: "Spacing" }).click();
    await goTo(page, "structure", "Layers");
    await goTo(page, "token", "Variables");
    await expect(tabs.getByRole("tab", { name: "Spacing" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(tabs.getByRole("tab", { name: "Spacing" })).toBeFocused();

    await goTo(page, "template", "Collection templates");
    const templates = page.getByRole("region", {
      name: "Collection templates",
    });
    await expect(templates).toBeInViewport();
    await expect(
      templates.getByRole("button", { name: /^Collection templates, \d+$/ })
    ).toBeFocused();
    await escapeToCanvas(page);
  });

  test("opens Screen sizes in Site settings, on Edit screen sizes, and Escape walks back out", async ({
    page,
  }) => {
    await openBuilder(page, await createPage(page));

    await goTo(page, "breakpoint", "Screen sizes");
    const site = page.getByRole("dialog", { name: "Site settings" });
    await expect(site).toBeVisible();
    await expect(
      site.getByRole("button", { name: "Edit screen sizes" })
    ).toBeFocused();

    // Back to Page settings, then out of it.
    await page.keyboard.press("Escape");
    await expect(site).toBeHidden();
    const pageSettings = page.locator("[data-page-settings]");
    await expect(pageSettings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pageSettings).toBeHidden();
    // Nothing on the rail opened it, so focus goes where Settings lives.
    await expect(
      page
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Settings" })
    ).toBeFocused();
  });
});

test.describe("a padding row's hover text", () => {
  test.describe.configure({ timeout: 180_000 });

  test("leads with what padding does, then where a Section's padding comes from, in one tooltip", async ({
    page,
  }) => {
    await openBuilder(page, await createPage(page));
    await clickBlock(page, SECTION_TEXT);
    await page.keyboard.press("Escape");
    await expect.poll(() => selection(page)).toEqual([SECTION]);
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Style" }).click();
    const spacing = inspector.getByRole("button", { name: /^Spacing/ });
    if ((await spacing.getAttribute("aria-expanded")) !== "true") {
      await spacing.click();
    }
    await inspector
      .getByRole("group", { name: "Padding" })
      .locator(".nx-spacing-row", { hasText: "Top & bottom" })
      .hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toHaveCount(1);
    const lines = await tip.locator(".nx-css-hint > *").allTextContents();
    expect(lines[0]).toBe("Space inside the block's edges.");
    expect(lines.some(line => line.startsWith("Comes from"))).toBe(true);
    // No CSS while "Show CSS names" is off.
    expect(lines.join(" ")).not.toMatch(/padding-/);
  });
});
