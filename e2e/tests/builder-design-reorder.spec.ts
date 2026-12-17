/**
 * Putting Design's values in order, in the browser.
 *
 * - A spacing step, a radius, a shadow, a type size and a text style each
 *   move by dragging, by "Move up" and "Move down" in the row's ⋯ menu, and
 *   by Alt+Up and Alt+Down, and Undo and Redo take a move back and forward.
 * - The order survives a reload, a second author's session lists the same
 *   order, and a block's padding lists the spacing steps in it.
 * - Moving is display only: no code name, value or variable on the canvas
 *   changes, and the class list is not written.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { block, clickBlock, openEditorWith } from "./canvas/editor-driver";
import {
  createSignedInUser,
  superAdminRoleId,
  uniqueTag,
} from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

// The homepage Single is reseeded here, and the site style is changed and
// restored.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const BOX = "reorder-box";
const NODES = [
  {
    id: BOX,
    type: "core/box",
    version: 1,
    props: { as: "div" },
    slots: {
      children: [
        {
          id: "reorder-text",
          type: "core/text",
          version: 1,
          props: { text: "A page beside the reordered values" },
        },
      ],
    },
  },
];

const dim = (name: string, label: string, light: string, group?: string) => ({
  name,
  label,
  kind: "dimension",
  values: { light },
  ...(group === undefined ? {} : { group }),
});

const TOKENS = {
  tokens: [
    dim("space.step-s", "Step S", "8px", "Spacing steps"),
    dim("space.step-m", "Step M", "16px", "Spacing steps"),
    dim("space.step-l", "Step L", "32px", "Spacing steps"),
    dim("radius.small", "Small", "4px"),
    dim("radius.medium", "Medium", "8px"),
    dim("radius.large", "Large", "16px"),
    {
      name: "shadow.soft",
      label: "Soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgba(0, 0, 0, 0.1)" },
    },
    {
      name: "shadow.deep",
      label: "Deep",
      kind: "shadow",
      values: { light: "0 8px 24px rgba(0, 0, 0, 0.2)" },
    },
    dim("font-size.mine-a", "Mine A", "18px"),
    dim("font-size.mine-b", "Mine B", "30px"),
  ],
};

const textStyle = (id: string, label: string, orderIndex: number) => ({
  id,
  slug: id,
  label,
  orderIndex,
  role: "text",
  styles: { base: { base: { fontSize: `${14 + orderIndex * 4}px` } } },
});
const CLASSES = [
  textStyle("ts-lead", "Lead", 0),
  textStyle("ts-quote", "Quote", 1),
];

interface Stored {
  tokens?: { tokens?: { name: string; values: unknown }[]; order?: string[] };
  classes?: unknown[];
}

async function stored(page: Page): Promise<Stored> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  return (body.item ?? body) as Stored;
}

async function seed(page: Page, data: Stored): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { ...data, _overwrite: true },
  });
  expect(written.ok(), `writing the site style: ${written.status()}`).toBe(
    true
  );
}

async function openTab(page: Page, tab: RegExp): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: tab }).click();
  await openDesignGroups(panel);
  return panel;
}

/** The names one group lists, in order, by what its fold is kept under. */
function names(panel: Locator, fold: string): Promise<string[]> {
  return panel
    .locator(`[data-fold="${fold}"] .nx-vars__row .nx-vars__name`)
    .allTextContents();
}

/** The site's own two type sizes, in the order the type scale lists them. */
async function mine(panel: Locator): Promise<string[]> {
  return (await names(panel, "type")).filter(name => name.startsWith("Mine "));
}

const row = (panel: Locator, name: string): Locator =>
  panel.getByRole("button", { name: new RegExp(`^${name},`) });

async function menuMove(
  page: Page,
  panel: Locator,
  name: string,
  item: "Move up" | "Move down"
): Promise<void> {
  await panel.getByRole("button", { name: `More actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

async function altMove(
  page: Page,
  target: Locator,
  key: "ArrowUp" | "ArrowDown"
): Promise<void> {
  // A row drawn anew (as after Undo and Redo) has its button replaced once
  // as it mounts: focus it again until it holds the focus.
  await expect(async () => {
    await target.focus();
    await expect(target).toBeFocused({ timeout: 500 });
  }).toPass();
  await page.keyboard.press(`Alt+${key}`);
}

/** The orders this test leaves, as each list draws them. */
const SPACING = ["Step L", "Step M", "Step S"];
const RADIUS = ["Large", "Small", "Medium"];
const SHADOWS = ["Deep", "Soft"];
const TYPE = ["Mine B", "Mine A"];
const TEXT_STYLES = ["Quote", "Lead"];

async function expectOrders(page: Page): Promise<void> {
  let panel = await openTab(page, /^Spacing/);
  await expect.poll(() => names(panel, "spacing-steps")).toEqual(SPACING);
  await expect.poll(() => names(panel, "radius")).toEqual(RADIUS);
  await expect.poll(() => names(panel, "shadows")).toEqual(SHADOWS);
  panel = await openTab(page, /^(Type|Text)/);
  await expect.poll(() => mine(panel)).toEqual(TYPE);
  await expect
    .poll(() =>
      panel.locator("[data-text-style] .nx-vars__name").allTextContents()
    )
    .toEqual(TEXT_STYLES);
}

/** Each variable's value as the canvas resolves it. */
function canvasValues(page: Page): Promise<string[]> {
  return canvasFrame(page)
    .locator("html")
    .evaluate(
      (element, props) =>
        props.map(name =>
          getComputedStyle(element).getPropertyValue(name).trim()
        ),
      [
        "--site-space-step-s",
        "--site-space-step-m",
        "--site-space-step-l",
        "--site-radius-small",
        "--site-radius-large",
        "--site-shadow-deep",
        "--site-font-size-mine-b",
      ]
    );
}

test("values and text styles move by drag, menu and keys, kept for every author and every picker", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const before = await stored(page);
  try {
    await seed(page, { tokens: TOKENS, classes: CLASSES });
    // Stored as seeded, the steps' display group included.
    expect((await stored(page)).tokens?.tokens).toEqual(TOKENS.tokens);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditorWith(page, NODES, BOX);
    const values = await canvasValues(page);
    expect(values.every(value => value !== "")).toBe(true);
    expect((await stored(page)).tokens?.tokens).toEqual(TOKENS.tokens);

    // Spacing steps: a drag, the menu, then the keys.
    let panel = await openTab(page, /^Spacing/);
    // Opening Design writes nothing.
    expect((await stored(page)).tokens?.tokens).toEqual(TOKENS.tokens);
    await expect
      .poll(() => names(panel, "spacing-steps"))
      .toEqual(["Step S", "Step M", "Step L"]);
    await row(panel, "Step L").dragTo(row(panel, "Step S"));
    await expect
      .poll(() => names(panel, "spacing-steps"))
      .toEqual(["Step L", "Step S", "Step M"]);
    await menuMove(page, panel, "Step L", "Move down");
    await expect
      .poll(() => names(panel, "spacing-steps"))
      .toEqual(["Step S", "Step L", "Step M"]);
    await altMove(page, row(panel, "Step S"), "ArrowDown");
    await altMove(page, row(panel, "Step S"), "ArrowDown");
    await expect.poll(() => names(panel, "spacing-steps")).toEqual(SPACING);
    await expect(row(panel, "Step S")).toBeFocused();

    // Once the moves are stored, Undo takes the last one back and Redo puts
    // it again.
    await expect
      .poll(async () =>
        ((await stored(page)).tokens?.order ?? []).filter(id =>
          id.startsWith("space.step-")
        )
      )
      .toEqual(["space.step-l", "space.step-m", "space.step-s"]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      // Undo writes the order back, which can take a while on a busy server.
      .poll(() => names(panel, "spacing-steps"), { timeout: 30_000 })
      .toEqual(["Step L", "Step S", "Step M"]);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await expect
      .poll(() => names(panel, "spacing-steps"), { timeout: 30_000 })
      .toEqual(SPACING);

    // A radius by its keys and its menu; a shadow by a drag.
    await altMove(page, row(panel, "Large"), "ArrowUp");
    await expect
      .poll(() => names(panel, "radius"))
      .toEqual(["Small", "Large", "Medium"]);
    await menuMove(page, panel, "Large", "Move up");
    await expect.poll(() => names(panel, "radius")).toEqual(RADIUS);
    await row(panel, "Deep").dragTo(row(panel, "Soft"));
    await expect.poll(() => names(panel, "shadows")).toEqual(SHADOWS);

    // A type size by its menu; a text style by its keys.
    panel = await openTab(page, /^(Type|Text)/);
    await menuMove(page, panel, "Mine B", "Move up");
    await expect.poll(() => mine(panel)).toEqual(TYPE);
    const lead = panel.getByRole("button", { name: /^Text styles: Lead/ });
    await altMove(page, lead, "ArrowDown");
    // Moved down, the row keeps the focus, so the next press moves it again.
    await expect(lead).toBeFocused();
    await expectOrders(page);

    // Stored as display only: the same variables under the same names and
    // values, the class list as seeded, and the canvas resolving the same.
    await expect
      .poll(async () => (await stored(page)).tokens?.order?.length ?? 0)
      .toBeGreaterThan(0);
    const after = await stored(page);
    expect(after.tokens?.tokens).toEqual(TOKENS.tokens);
    expect(after.classes).toEqual(CLASSES);
    expect(await canvasValues(page)).toEqual(values);

    // Kept across a reload.
    await openEditorWith(page, NODES, BOX);
    await expectOrders(page);

    // A block's padding lists the spacing steps in the same order.
    await clickBlock(page, "reorder-text");
    await page.keyboard.press("Escape");
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: "Style" }).click();
    const spacing = inspector.getByRole("button", { name: /^Spacing/ });
    if ((await spacing.getAttribute("aria-expanded")) !== "true") {
      await spacing.click();
    }
    await inspector
      .getByRole("group", { name: "Padding" })
      .locator(".nx-spacing-row", { hasText: "Top & bottom" })
      .getByRole("combobox")
      .click();
    const offered = await page
      .getByRole("option", { name: /^Step [SML]/ })
      .allTextContents();
    expect(offered.map(text => text.match(/Step [SML]/)?.[0])).toEqual(SPACING);
    await page.keyboard.press("Escape");
    // A second author's own session lists the same order.
    if (!baseURL) throw new Error("The suite configures no baseURL.");
    const tag = uniqueTag();
    const { storageState } = await createSignedInUser(page.request, baseURL, {
      email: `reorder-${tag}@nextly.local`,
      name: `Second author ${tag}`,
      roleIds: [await superAdminRoleId(page.request)],
    });
    const second = await page.context().browser()?.newContext({
      baseURL,
      storageState,
    });
    if (second === undefined)
      throw new Error("No browser for a second author.");
    try {
      const other = await second.newPage();
      await other.setViewportSize({ width: 1440, height: 900 });
      // The first author still holds the page: the second takes it over to
      // open the builder, as a colleague arriving would.
      await gotoAdmin(other, "/singles/homepage/builder?field=layout");
      await other.getByRole("button", { name: "Take over" }).click();
      await expect(await block(other, BOX)).toBeVisible({ timeout: 30_000 });
      await expectOrders(other);
    } finally {
      await second.close();
    }
  } finally {
    await seed(page, {
      tokens: before.tokens ?? { tokens: [] },
      classes: before.classes ?? [],
    });
  }
});
