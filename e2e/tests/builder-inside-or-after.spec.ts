/**
 * Where the Add panel puts a block with a block that holds blocks selected:
 * an empty one takes the new block inside, and the author can choose
 * "Inside" or "After" before adding, or hold Alt for the other place.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - An empty Box selected, Box clicked: the new Box is stored inside it. A
 *   panel on the old rule stores two sibling Boxes.
 * - A filled Box selected, the switch flipped to "After it", Image clicked:
 *   the Image is stored after the Box, and the switch is back on "Inside"
 *   for the next add. A switch that did not reach the add stores the Image
 *   inside; one that stuck after its add shows "After it" again.
 * - Alt held with a click, and Alt+Enter on a tile: each block goes to the
 *   place the switch did not show. A panel that ignored Alt stores it at the
 *   switch's place.
 * - A Section added with an empty Box in a band selected goes after the
 *   band, never inside the Box.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { canvasRoot, clickBlock, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

const HERO = "00000000-0000-4000-8000-00000000c001";
const BUTTONS = "00000000-0000-4000-8000-00000000c002";
const BUTTONS_HEADING = "00000000-0000-4000-8000-00000000c003";
const EMPTY = "00000000-0000-4000-8000-00000000c004";

/** Padding all round, so each container has a surface of its own to click. */
const PADDED = {
  base: {
    base: {
      padding: {
        blockStart: "24px",
        blockEnd: "24px",
        inlineStart: "24px",
        inlineEnd: "24px",
      },
    },
  },
};

/** Hero, holding "Buttons box" (which holds a Heading), then an empty Box. */
function document(): unknown {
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
        styles: PADDED,
        slots: {
          children: [
            {
              id: BUTTONS,
              type: "core/box",
              version: 1,
              name: "Buttons box",
              props: {},
              styles: PADDED,
              slots: {
                children: [
                  {
                    id: BUTTONS_HEADING,
                    type: "core/heading",
                    version: 1,
                    props: { text: "Buttons heading", level: "h2" },
                  },
                ],
              },
            },
            {
              id: EMPTY,
              type: "core/box",
              version: 1,
              props: {},
              styles: PADDED,
              slots: { children: [] },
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
      title: `Inside or after ${stamp}`,
      slug: `inside-or-after-${stamp}`,
      status: "draft",
      content: document(),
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

/** Open the builder, and wait for the canvas itself, not only its region. */
async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  // The canvas mounts into its frame a moment after the region draws, and a
  // press before then selects nothing.
  await expect(await canvasRoot(page)).toBeAttached({ timeout: 60_000 });
}

async function saveDraft(page: Page): Promise<void> {
  const saved = page.waitForResponse(
    response =>
      response.url().includes("/collections/pages/entries") &&
      ["PATCH", "PUT", "POST"].includes(response.request().method()) &&
      response.ok()
  );
  await pressSave(page);
  await saved;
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

/** The Inside / After switch. */
function placeSwitch(page: Page) {
  return page.getByRole("group", { name: "Where the next block goes" });
}

/** The switch's half with these words. */
function half(page: Page, name: string) {
  return placeSwitch(page).getByRole("button", { name, exact: true });
}

/** Select a container on the canvas, and see the switch name it. */
async function selectBox(page: Page, id: string, name: string): Promise<void> {
  await clickBlock(page, id);
  await openAdd(page);
  await expect(half(page, `Inside ${name}`)).toBeVisible();
}

/** A stored node's type, and its children's ids and types, by id. */
type Stored = Record<string, unknown>;

function find(nodes: readonly Stored[], id: string): Stored | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const slots = (node.slots ?? {}) as Record<string, Stored[]>;
    for (const held of Object.values(slots)) {
      const found = find(held, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The types of the blocks a stored container holds, in order. */
async function childTypes(
  request: APIRequestContext,
  pageId: string,
  containerId: string
): Promise<string[]> {
  const nodes = await storedPageNodes(request, ENTRIES, pageId);
  const container = find(nodes, containerId);
  const held = ((container?.slots ?? {}) as Record<string, Stored[]>).children;
  return (held ?? []).map(node => String(node.type));
}

/** The ids of the blocks a stored container holds, in order. */
async function childIds(
  request: APIRequestContext,
  pageId: string,
  containerId: string
): Promise<string[]> {
  const nodes = await storedPageNodes(request, ENTRIES, pageId);
  const container = find(nodes, containerId);
  const held = ((container?.slots ?? {}) as Record<string, Stored[]>).children;
  return (held ?? []).map(node => String(node.id));
}

test.describe("Inside or After, before adding a block", () => {
  test.describe.configure({ timeout: 180_000 });

  test("an empty Box selected takes a clicked Box inside it", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectBox(page, EMPTY, "Box");

    await tile(page, "Box").hover();
    await expect(half(page, "Inside Box")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await tile(page, "Box").click();
    await saveDraft(page);

    expect(await childTypes(page.request, id, EMPTY)).toEqual(["core/box"]);
    // Hero still holds its two Boxes, and nothing beside them.
    expect(await childIds(page.request, id, HERO)).toEqual([BUTTONS, EMPTY]);
  });

  test("flipped to After it, an Image goes after the Buttons box, and the switch goes back", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectBox(page, BUTTONS, "Buttons box");

    // At rest the switch shows where a content block goes: inside.
    await expect(half(page, "Inside Buttons box")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await half(page, "After it").click();
    await expect(half(page, "After it")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await tile(page, "Image").click();
    await saveDraft(page);

    const hero = await childTypes(page.request, id, HERO);
    expect(hero).toEqual(["core/box", "core/image", "core/box"]);
    expect(await childTypes(page.request, id, BUTTONS)).toEqual([
      "core/heading",
    ]);

    // The flip lasted one add: with the Box selected again, Inside it is.
    await page.mouse.move(0, 0);
    await selectBox(page, BUTTONS, "Buttons box");
    await expect(half(page, "Inside Buttons box")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  test("Alt-click adds a Heading to the other place: after the Box, not inside", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectBox(page, BUTTONS, "Buttons box");

    await tile(page, "Heading").hover();
    await expect(half(page, "Inside Buttons box")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.keyboard.down("Alt");
    await tile(page, "Heading").click();
    await page.keyboard.up("Alt");
    await saveDraft(page);

    expect(await childTypes(page.request, id, HERO)).toEqual([
      "core/box",
      "core/heading",
      "core/box",
    ]);
    expect(await childTypes(page.request, id, BUTTONS)).toEqual([
      "core/heading",
    ]);
  });

  test("Alt+Enter on a highlighted Box adds it inside the Buttons box, not after", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectBox(page, BUTTONS, "Buttons box");

    const search = page.getByRole("combobox", { name: "Insert a block" });
    await search.focus();
    // Arrow to the Box tile: the popover names the highlighted tile.
    const named = page.locator(".nx-insert-popover__name");
    await page.keyboard.press("Home");
    for (let press = 0; press < 12; press += 1) {
      if ((await named.textContent().catch(() => null)) === "Box") break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(named).toHaveText("Box");
    // A Box goes after a filled Box; Alt+Enter takes the other place.
    await expect(half(page, "After it")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.keyboard.press("Alt+Enter");
    await saveDraft(page);

    expect(await childTypes(page.request, id, BUTTONS)).toEqual([
      "core/heading",
      "core/box",
    ]);
    expect(await childIds(page.request, id, HERO)).toEqual([BUTTONS, EMPTY]);
  });

  test("a Section added with an empty Box in a band selected goes after the band", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await selectBox(page, EMPTY, "Box");

    await tile(page, "Section").hover();
    await expect(half(page, "After it")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await tile(page, "Section").click();
    await saveDraft(page);

    const nodes = await storedPageNodes(page.request, ENTRIES, id);
    expect(nodes.map(node => node.type)).toEqual([
      "core/section",
      "core/section",
    ]);
    expect(await childTypes(page.request, id, EMPTY)).toEqual([]);
  });
});
