/**
 * The Add panel's hover card in the real editor: it says where its tile
 * lands, and why a tile can't, in the warning amber; and once a tile is
 * chosen it gets out of the way until the pointer reaches another tile.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - The card names the place for a tile whose place is the line's own ("Goes
 *   after Heading, inside Hero"). A card that named a place only where it
 *   differed from the line says nothing here.
 * - A refused tile's reason is drawn in the editor's warning text colour, and
 *   passes the contrast check, in light and dark. A reason left in the
 *   panel's plain text colour fails the colour comparison.
 * - After a click on Section the card is gone, and stays gone while the
 *   pointer rests on that tile; pointing at Heading brings it back. A card
 *   that stayed open until the pointer left the panel sits over the new
 *   section and fails the first count.
 * - Enter on a highlighted tile hides the card too, and an arrow key to the
 *   next tile shows that tile's card.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-add-card
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

const HERO = "00000000-0000-4000-8000-00000000d001";
const HEADING = "00000000-0000-4000-8000-00000000d002";
const BOX = "00000000-0000-4000-8000-00000000d003";

/** Hero, a Section an author named, holding a Heading and a Box with text. */
function heroPage(): unknown {
  const pad = "24px";
  const padding = {
    blockStart: pad,
    blockEnd: pad,
    inlineStart: pad,
    inlineEnd: pad,
  };
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: HERO,
        type: "core/section",
        version: 1,
        name: "Hero",
        props: { as: "section", contained: true },
        styles: { base: { base: { padding } } },
        slots: {
          children: [
            {
              id: HEADING,
              type: "core/heading",
              version: 1,
              props: { text: "Add card heading", level: "h2" },
            },
            {
              id: BOX,
              type: "core/box",
              version: 1,
              props: {},
              // Padding, so a press near its corner lands on the Box itself.
              styles: { base: { base: { padding } } },
              slots: {
                children: [
                  {
                    id: "00000000-0000-4000-8000-00000000d004",
                    type: "core/text",
                    version: 1,
                    props: { text: "Add card text" },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  };
}

/** A draft page of its own, holding the document above, and its id. */
async function createPage(request: APIRequestContext): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Add card ${stamp}`,
      slug: `add-card-${stamp}`,
      status: "draft",
      content: heroPage(),
    },
  });
  if (!created.ok()) {
    throw new Error(
      `creating a page failed: ${created.status()} ${await created.text()}`
    );
  }
  const body = (await created.json()) as { item?: { id?: string } };
  const id = body.item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  return id;
}

async function openBuilder(page: Page, id: string, theme?: Theme) {
  await gotoAdmin(
    page,
    `/collections/pages/${id}/builder?field=content`,
    theme
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Select a block on the canvas by a press near its top-left corner. */
async function select(page: Page, id: string): Promise<void> {
  await canvasFrame(page)
    .locator(`.nx-canvas [data-nx-node="${id}"]`)
    .click({ position: { x: 4, y: 4 } });
}

/** Open the Add panel from the rail, unless it is open already. */
async function openAdd(page: Page): Promise<void> {
  const add = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await add.getAttribute("aria-pressed")) !== "true") await add.click();
  await expect(
    page.getByRole("combobox", { name: "Insert a block" })
  ).toBeVisible();
}

function tile(page: Page, label: string) {
  return page.getByRole("option", { name: label, exact: true });
}

function card(page: Page) {
  return page.locator(".nx-insert-popover");
}

function cardName(page: Page) {
  return card(page).locator(".nx-insert-popover__name");
}

test.describe("the Add panel's hover card", () => {
  test.describe.configure({ timeout: 180_000 });

  for (const theme of ["light", "dark"] as const) {
    test(`says where a tile lands, and why one can't, in amber, in ${theme}`, async ({
      page,
    }) => {
      const id = await createPage(page.request);
      await openBuilder(page, id, theme);
      await select(page, HEADING);
      await openAdd(page);

      await tile(page, "Text").hover();
      await expect(cardName(page)).toHaveText("Text");
      await expect(card(page).locator(".nx-insert-popover__place")).toHaveText(
        "Goes after Heading, inside Hero"
      );

      await select(page, BOX);
      await openAdd(page);
      const column = tile(page, "Column");
      await expect(column).toHaveAttribute("data-refused", "true");
      await column.hover();
      await expect(cardName(page)).toHaveText("Column");
      const hint = card(page).locator(".nx-insert-popover__hint");
      await expect(hint).toHaveAttribute("data-refused", "true");
      await expect(hint).toContainText("Goes inside");
      await expect(hint).not.toContainText("Click to add");
      await expect(card(page).locator(".nx-insert-popover__place")).toHaveCount(
        0
      );

      // The reason's colour is the editor's warning text, resolved where the
      // card is drawn, and not the card's own text colour.
      const colours = await hint.evaluate(element => {
        const probe = element.ownerDocument.createElement("span");
        probe.style.color = "var(--nx-builder-warning-text)";
        element.parentElement?.append(probe);
        const warning = getComputedStyle(probe).color;
        probe.remove();
        return {
          hint: getComputedStyle(element).color,
          warning,
          card: getComputedStyle(element.parentElement ?? element).color,
        };
      });
      expect(colours.hint).toBe(colours.warning);
      expect(colours.hint).not.toBe(colours.card);

      const results = await new AxeBuilder({ page })
        .include(".nx-insert-popover__hint")
        .withRules(["color-contrast"])
        .analyze();
      expect(results.violations).toEqual([]);
      // The control: the check reached the reason at all.
      expect(results.passes.length + results.incomplete.length).toBeGreaterThan(
        0
      );
    });
  }

  test("hides after a click on Section, and comes back on Heading", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);
    await openAdd(page);

    const section = tile(page, "Section");
    await section.hover();
    await expect(cardName(page)).toHaveText("Section");

    await section.click();
    await expect(
      page.locator("[data-insert-announcement]", { hasText: "Section added" })
    ).toHaveCount(1);
    // Nothing is left over the new section beside the panel.
    await expect(card(page)).toHaveCount(0);
    // Still on the same tile: still hidden.
    const box = await section.boundingBox();
    if (box === null) throw new Error("[e2e] the Section tile drew no box");
    await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2);
    await expect(card(page)).toHaveCount(0);

    await tile(page, "Heading").hover();
    await expect(cardName(page)).toHaveText("Heading");
  });

  test("hides when a tile is chosen with Enter, and shows the next tile's", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await select(page, HEADING);
    await openAdd(page);

    const search = page.getByRole("combobox", { name: "Insert a block" });
    await search.focus();
    await page.keyboard.press("Home");
    for (let step = 0; step < 12; step++) {
      if ((await cardName(page).textContent()) === "Divider") break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(cardName(page)).toHaveText("Divider");

    await page.keyboard.press("Enter");
    await expect(
      page.locator("[data-insert-announcement]", { hasText: "Divider added" })
    ).toHaveCount(1);
    await expect(card(page)).toHaveCount(0);

    await page.keyboard.press("ArrowDown");
    await expect(cardName(page)).toHaveCount(1);
    await expect(cardName(page)).not.toHaveText("Divider");
  });
});
