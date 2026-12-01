/**
 * A Button that can't be pressed, end to end. In the builder: the State
 * menu offers Disabled on a Button and not on a Text or a Box; the Content
 * tab offers the Disabled switch, with its hint, only while the Button has
 * no link; and while the Disabled state is edited, the selected Button on
 * the canvas shows its Disabled look. On the published page: the disabled
 * Button is gray and can't be pressed, and a link Button wearing the same
 * style is neither.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-disabled-button.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

const OFF = "00000000-0000-4000-8000-00000000d350";
const LINKED = "00000000-0000-4000-8000-00000000d351";
const PRESSABLE = "00000000-0000-4000-8000-00000000d352";
const WORDS = "00000000-0000-4000-8000-00000000d353";
const BOX = "00000000-0000-4000-8000-00000000d354";

/** The gray a Button's Disabled state sets, as a browser computes it. */
const GRAY = "rgb(119, 119, 119)";
const DISABLED_LOOK = { disabled: { base: { backgroundColor: "#777777" } } };

function block(id: string, type: string, props: Record<string, unknown>) {
  return { id, type, version: 1, props };
}

/** The page: a disabled Button, a link Button and a pressable Button, all wearing the gray Disabled look, then a Text and a Box. */
const NODES = [
  {
    ...block(OFF, "core/button", { label: "Closed", disabled: true }),
    styles: DISABLED_LOOK,
  },
  {
    ...block(LINKED, "core/button", {
      label: "Pricing",
      href: "/pricing",
      // Left behind from before the link was added: a link is never disabled.
      disabled: true,
    }),
    styles: DISABLED_LOOK,
  },
  {
    ...block(PRESSABLE, "core/button", { label: "Open" }),
    styles: DISABLED_LOOK,
  },
  block(WORDS, "core/text", { text: "Some words" }),
  block(BOX, "core/box", { as: "div" }),
];

async function savePage(
  page: Page,
  status: "draft" | "published"
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `disabled-button-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Disabled button ${stamp}`,
      slug,
      status,
      noHeaderFooter: true,
      content: { formatVersion: 1, kind: "page", nodes: NODES },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Select a block through Layers, and show one of its tabs. */
async function select(
  page: Page,
  nodeId: string,
  tab: "Content" | "Style"
): Promise<void> {
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  if ((await layers.getAttribute("aria-pressed")) !== "true") {
    await layers.click();
  }
  const tree = page.getByRole("tree", { name: "Layers" });
  await expect(tree).toBeVisible();
  await tree.locator(`[data-nx-layer="${nodeId}"]`).click();
  await expect(page.locator("[data-block-card]")).toBeVisible();
  await page.getByRole("tab", { name: tab }).click();
}

/** The State menu's items for the selected block, the menu closed after. */
async function stateItems(page: Page): Promise<string[]> {
  const bar = page.getByRole("region", { name: "What you're editing" });
  await bar.getByRole("button", { name: /^State: / }).click();
  const items = page.getByRole("menuitemradio");
  await expect(items.first()).toBeVisible();
  const names = await items.allTextContents();
  await page.keyboard.press("Escape");
  return names.map(name => name.trim());
}

const backgroundOf = (element: Element): string =>
  getComputedStyle(element).backgroundColor;

test.describe("a Button that can't be pressed", () => {
  test.describe.configure({ timeout: 180_000 });

  test("the State menu offers Disabled on a Button, and not on a Text or a Box", async ({
    page,
  }) => {
    const { id } = await savePage(page, "draft");
    await openBuilder(page, id);
    await select(page, PRESSABLE, "Style");
    expect(await stateItems(page)).toEqual([
      "Normal",
      "Hover",
      "Focus",
      "Pressed",
      "Disabled",
    ]);
    for (const other of [WORDS, BOX]) {
      await select(page, other, "Style");
      expect(await stateItems(page), other).toEqual([
        "Normal",
        "Hover",
        "Focus",
        "Pressed",
      ]);
    }
  });

  test("Disabled, chosen on a Button, shows as Normal on a Box and comes back on the Button", async ({
    page,
  }) => {
    const { id } = await savePage(page, "draft");
    await openBuilder(page, id);
    await select(page, PRESSABLE, "Style");
    const bar = page.getByRole("region", { name: "What you're editing" });
    await bar.getByRole("button", { name: /^State: / }).click();
    await page.getByRole("menuitemradio", { name: /^Disabled/ }).click();
    await expect(
      bar.getByRole("button", { name: /^State: Disabled/ })
    ).toBeVisible();

    await select(page, BOX, "Style");
    await expect(
      bar.getByRole("button", { name: /^State: Normal/ })
    ).toBeVisible();

    await select(page, PRESSABLE, "Style");
    await expect(
      bar.getByRole("button", { name: /^State: Disabled/ })
    ).toBeVisible();
  });

  test("the Disabled switch is offered only without a link, with its hint", async ({
    page,
  }) => {
    const { id } = await savePage(page, "draft");
    await openBuilder(page, id);
    await select(page, PRESSABLE, "Content");
    const panel = page.getByTestId("inspector");
    const toggle = panel.getByRole("switch", { name: "Disabled" });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(panel.getByText("Visitors can't press it.")).toBeVisible();

    await select(page, LINKED, "Content");
    await expect(
      panel.getByRole("textbox", { name: "Label", exact: true })
    ).toBeVisible();
    await expect(panel.getByRole("switch", { name: "Disabled" })).toHaveCount(
      0
    );
  });

  test("editing Disabled shows the selected Button in its Disabled look", async ({
    page,
  }) => {
    const { id } = await savePage(page, "draft");
    await openBuilder(page, id);
    await select(page, PRESSABLE, "Style");
    const pressable = canvasBlock(page, PRESSABLE);
    // Normal: the Button can be pressed, so it isn't gray.
    await expect.poll(() => pressable.evaluate(backgroundOf)).not.toBe(GRAY);

    const bar = page.getByRole("region", { name: "What you're editing" });
    await bar.getByRole("button", { name: /^State: / }).click();
    await page.getByRole("menuitemradio", { name: /^Disabled/ }).click();
    await expect.poll(() => pressable.evaluate(backgroundOf)).toBe(GRAY);

    // Back to Normal, the look goes with it.
    await bar.getByRole("button", { name: /^State: / }).click();
    await page.getByRole("menuitemradio", { name: /^Normal/ }).click();
    await expect.poll(() => pressable.evaluate(backgroundOf)).not.toBe(GRAY);
  });

  test("on the published page, only the disabled Button is gray and can't be pressed", async ({
    page,
  }) => {
    const { slug } = await savePage(page, "published");
    await page.goto(`/${slug}`);
    const closed = page.getByRole("button", { name: "Closed" });
    await expect(closed).toBeDisabled();
    expect(await closed.evaluate(backgroundOf)).toBe(GRAY);

    const pricing = page.getByRole("link", { name: "Pricing" });
    await expect(pricing).toBeVisible();
    expect(await pricing.getAttribute("aria-disabled")).toBeNull();
    expect(await pricing.evaluate(backgroundOf)).not.toBe(GRAY);

    const open = page.getByRole("button", { name: "Open" });
    await expect(open).toBeEnabled();
    expect(await open.evaluate(backgroundOf)).not.toBe(GRAY);
  });
});
