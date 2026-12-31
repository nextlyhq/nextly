/**
 * A component copy wearing another block style: a "Category chip" whose
 * Button's block style each page may change, an "Active" variant wearing
 * Yellow, and eight copies on a page, seven Dark and one Active, on the
 * canvas and on the published page. A style deleted in Design draws the
 * component's own, and the copy's panel says so. The chip's own style is the
 * built-in Secondary, repainted as "Dark", and Active wears a style the site
 * made, Yellow.
 *
 * Serial, under the site-style lock: the site's block styles are the
 * fixture, and they are put back at the end.
 *
 * @module tests/builder-component-style-property
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  block,
  canvasRoot,
  layerRow,
  openLayers,
  pressSave,
} from "./canvas/editor-driver";
import { publishDesignChanges } from "./support/design-changes";
import { blockStyleCards, blockStyleTiles } from "./support/inspector-top";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const COMPONENTS = "/admin/api/collections/components/entries";
/** Pages the builder edits, drawn on its canvas. */
const PAGES = "/admin/api/collections/pages/entries";
/** Pages the playground serves at `/blocks/<slug>`. */
const BLOCK_PAGES = "/admin/api/collections/block-pages/entries";

/** A Button style, painted a colour nothing else paints a button. */
function buttonStyle(
  id: string,
  slug: string,
  label: string,
  background: string
) {
  return {
    id,
    slug,
    label,
    orderIndex: 10,
    blockType: "core/button",
    styles: { base: { base: { backgroundColor: background } } },
  };
}
/**
 * The component's own style: the built-in Secondary, repainted, so the
 * component keeps wearing it after the fixture is put back.
 */
const DARK = buttonStyle(
  "look:core/button:secondary",
  "button-secondary",
  "Secondary",
  "#1f2933"
);
/** A style the site made, which Design can delete. */
const YELLOW = buttonStyle("chip-yellow", "chip-yellow", "Yellow", "#f5c518");
const DARK_RGB = "rgb(31, 41, 51)";
const YELLOW_RGB = "rgb(245, 197, 24)";

const CHIP_BUTTON = {
  id: "chip-button",
  type: "core/button",
  version: 1,
  props: { label: "News", href: "/news" },
  classes: [DARK.id],
};

function tag(): string {
  return `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
}

async function expectOk(
  response: Awaited<ReturnType<APIRequestContext["get"]>>,
  what: string
): Promise<void> {
  if (!response.ok()) {
    throw new Error(
      `${what} failed: ${response.status()} ${await response.text()}`
    );
  }
}

async function storeClasses(
  api: APIRequestContext,
  classes: readonly unknown[]
): Promise<void> {
  await expectOk(
    await api.patch(SITE_STYLE, { data: { classes, _overwrite: true } }),
    "storing the site's block styles"
  ); // A write of the site's design waits for Publish, as a Design edit does.
  await publishDesignChanges(api);
}

/** A published chip component; answers its id. */
async function createChip(
  api: APIRequestContext,
  envelope: Record<string, unknown> = {}
): Promise<string> {
  const created = await api.post(COMPONENTS, {
    data: {
      title: "Category chip",
      slug: `category-chip-${tag()}`,
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [CHIP_BUTTON],
        ...envelope,
      },
      status: "published",
    },
  });
  await expectOk(created, "creating the chip");
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The chip with its Style a property and an Active variant wearing Yellow. */
const STYLED = {
  exposed: [
    {
      id: "style",
      label: "Style",
      nodeId: "chip-button",
      propPath: "blockStyle",
      type: "style",
    },
  ],
  variants: {
    active: { label: "Active", overrides: { style: YELLOW.id } },
  },
};

/**
 * A published page of eight chips, the fourth Active, in the collection
 * given: the builder's pages, or the served block pages. Answers its id and
 * slug.
 */
async function createChipsPage(
  api: APIRequestContext,
  componentId: string,
  collection: string = PAGES
): Promise<{ id: string; slug: string }> {
  const slug = `chips-${tag()}`;
  const nodes = Array.from({ length: 8 }, (_, at) => ({
    id: `chip-${String(at)}`,
    type: "nextly/component-instance",
    version: 1,
    props: { componentId, ...(at === 3 ? { variant: "active" } : {}) },
  }));
  const created = await api.post(collection, {
    data: {
      title: "Chips",
      slug,
      content: { formatVersion: 1, kind: "page", nodes },
      status: "published",
    },
  });
  await expectOk(created, "creating the page of chips");
  return {
    id: ((await created.json()) as { item: { id: string } }).item.id,
    slug,
  };
}

/** Every chip's computed background, in page order. */
async function backgrounds(chips: Locator): Promise<string[]> {
  return chips.evaluateAll(elements =>
    elements.map(element => getComputedStyle(element).backgroundColor)
  );
}

async function canvasChips(page: Page): Promise<Locator> {
  return (await canvasRoot(page)).getByRole("link", { name: "News" });
}

/** Save the component open in the builder, waiting for the write to land. */
async function saveComponent(page: Page, id: string): Promise<void> {
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith(`/entries/${id}`) &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
  await pressSave(page);
  await saved;
}

test.afterAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) return;
  const api = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  try {
    await storeClasses(api, []);
  } finally {
    await api.dispose();
  }
});

test("a designer lets each page change a chip's Style, and gives Active the Yellow style", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  await storeClasses(request, [DARK, YELLOW]);
  const id = await createChip(request);
  await gotoAdmin(page, `/collections/components/${id}/builder`);
  await expect(await block(page, "chip-button")).toBeVisible({
    timeout: 30_000,
  });
  await openLayers(page);
  await layerRow(page, "chip-button").click();
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();

  // Under the tiles, in the block style cards the "Applied style" row's
  // Change opens: read inside them, opened again where they have closed.
  const toggle = async (): Promise<Locator> => {
    await blockStyleTiles(page);
    return blockStyleCards(page).getByRole("button", {
      name: "Let each page change Style",
    });
  };
  await expect(await toggle()).toHaveAttribute("aria-pressed", "false");
  await (await toggle()).click();
  await expect(await toggle()).toHaveAttribute("aria-pressed", "true");
  await blockStyleTiles(page);
  await expect(
    blockStyleCards(page).locator("[data-expose-style]")
  ).toContainText("Each use chooses");

  // Saved, and opened again with nothing selected: the inspector describes
  // the component itself, its Properties and its Variants.
  await saveComponent(page, id);
  await page.reload();
  await expect(await block(page, "chip-button")).toBeVisible({
    timeout: 30_000,
  });
  const variants = page.getByRole("region", { name: "Variants" });
  await variants.getByRole("button", { name: "Add variant" }).click();
  await page.keyboard.type("Active");
  await page.keyboard.press("Enter");
  const style = variants.getByRole("combobox", { name: "Style" });
  await expect(style).toHaveText("Secondary");
  await style.click();
  await page.getByRole("option", { name: "Yellow" }).click();
  // The canvas previews Active, wearing Yellow.
  await expect
    .poll(async () => backgrounds(await canvasChips(page)))
    .toEqual([YELLOW_RGB]);

  await saveComponent(page, id);
  const read = await request.get(`${COMPONENTS}/${id}?draft=true`);
  await expectOk(read, "reading the chip");
  const body = (await read.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as { content?: unknown };
  const raw = item.content;
  const content = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    exposed: { id: string; type: string; nodeId: string }[];
    variants: Record<string, { label: string; overrides: unknown }>;
  };
  const property = content.exposed.find(entry => entry.type === "style");
  expect(property).toMatchObject({ nodeId: "chip-button", type: "style" });
  const active = Object.values(content.variants).find(
    variant => variant.label === "Active"
  );
  expect(active?.overrides).toEqual({ [property?.id ?? ""]: YELLOW.id });
});

test("seven chips stay Dark and one is Active, on the canvas and the published page", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  await storeClasses(request, [DARK, YELLOW]);
  const componentId = await createChip(request, STYLED);
  const chips = await createChipsPage(request, componentId);
  const served = await createChipsPage(request, componentId, BLOCK_PAGES);

  await gotoAdmin(page, `/collections/pages/${chips.id}/builder?field=content`);
  await expect
    .poll(async () => backgrounds(await canvasChips(page)), {
      timeout: 30_000,
    })
    .toEqual([
      DARK_RGB,
      DARK_RGB,
      DARK_RGB,
      YELLOW_RGB,
      DARK_RGB,
      DARK_RGB,
      DARK_RGB,
      DARK_RGB,
    ]);

  await page.goto(`/blocks/${served.slug}`);
  const published = page.getByRole("link", { name: "News" });
  await expect(published).toHaveCount(8);
  expect(await backgrounds(published)).toEqual([
    DARK_RGB,
    DARK_RGB,
    DARK_RGB,
    YELLOW_RGB,
    DARK_RGB,
    DARK_RGB,
    DARK_RGB,
    DARK_RGB,
  ]);
});

test("a deleted style draws the component's own, and the copy's panel says so", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  await storeClasses(request, [DARK, YELLOW]);
  const componentId = await createChip(request, STYLED);
  const chips = await createChipsPage(request, componentId);
  const served = await createChipsPage(request, componentId, BLOCK_PAGES);
  // Yellow is deleted in Design.
  await storeClasses(request, [DARK]);

  await expect
    .poll(
      async () => {
        await page.goto(`/blocks/${served.slug}`);
        return backgrounds(page.getByRole("link", { name: "News" }));
      },
      { timeout: 30_000 }
    )
    .toEqual(Array.from({ length: 8 }, () => DARK_RGB));

  await gotoAdmin(page, `/collections/pages/${chips.id}/builder?field=content`);
  const fourth = (await canvasChips(page)).nth(3);
  await expect(fourth).toBeVisible({ timeout: 30_000 });
  await fourth.click();
  const inspector = page.getByTestId("inspector");
  await expect(inspector.getByRole("combobox", { name: "Style" })).toHaveText(
    "Secondary"
  );
  await expect(inspector).toContainText(
    "This style no longer exists for this block, so it shows the component’s style, Secondary."
  );
  // One line under the row, across its whole width: below the menu, and
  // starting where the row's label starts rather than beside it.
  const style = inspector.getByRole("combobox", { name: "Style" });
  // Exact: the reason read after it for a screen reader holds these words too.
  const note = inspector.getByText("Shows the component’s style, Secondary.", {
    exact: true,
  });
  await expect(note).toBeVisible();
  // `has` is read inside the row, so its locator starts from the page.
  const row = inspector.locator(".nx-inspector__field--exposed", {
    has: page.getByRole("combobox", { name: "Style" }),
  });
  const [rowBox, menuBox, noteBox] = await Promise.all([
    row.boundingBox(),
    style.boundingBox(),
    note.boundingBox(),
  ]);
  expect(noteBox?.y ?? 0).toBeGreaterThanOrEqual(
    (menuBox?.y ?? 0) + (menuBox?.height ?? 0)
  );
  expect(Math.abs((noteBox?.x ?? 0) - (rowBox?.x ?? 0))).toBeLessThan(2);
  expect(noteBox?.height ?? 0).toBeLessThan(24);
});
