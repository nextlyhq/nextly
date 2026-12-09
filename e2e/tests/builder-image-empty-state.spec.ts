/**
 * A new Image is an empty state, never a broken file, in the real editor.
 *
 * - Added from the Add panel, an Image draws a box taller than 100px reading
 *   "Add an image" with Upload, Media library, Link and "or drop a file
 *   here", asks for no image file, and stores no address.
 * - A PDF dropped on it says "That file isn't an image" and sends nothing; a
 *   PNG dropped on it shows its progress on the block, then the picture.
 * - Link stores an address that loads as a picture, and says "This link
 *   didn't load an image" with "Try another link" for one that does not,
 *   leaving that Image empty.
 * - In the media library picker a click on a tile chooses it, and a
 *   double-click picks it and closes.
 * - An Image whose library file is gone says so, with Replace.
 *
 * Each test makes its own page, named uniquely. The starter header's tests
 * read the site default's header, which specs editing headers swap for a
 * while, so the file holds the site default's lock.
 *
 * @module tests/builder-image-empty-state.spec
 */
import {
  expect,
  type APIRequestContext,
  type Frame,
  type Locator,
  type Page,
} from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame, CANVAS_FRAME } from "./support/canvas-frame";
import { pngBuffer } from "./support/media-files";
import { uploadImage } from "./support/media-upload";
import { storedPageNodes } from "./support/stored-page";
import { LOCK } from "./support/locks";
import { includingHidden, test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const HEADING = "00000000-0000-4000-8000-00000000e001";
const IMAGE = "00000000-0000-4000-8000-00000000e002";
const SECOND = "00000000-0000-4000-8000-00000000e003";

/** A draft page of its own holding these nodes, and its id. */
async function createPage(
  request: APIRequestContext,
  nodes: unknown[]
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(ENTRIES, {
    data: {
      title: `Image empty state ${stamp}`,
      slug: `image-empty-state-${stamp}`,
      status: "draft",
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

function imageNode(id: string, props: Record<string, unknown> = {}) {
  return { id, type: "core/image", version: 1, props };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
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

async function storedImage(
  page: Page,
  id: string,
  nodeId: string
): Promise<Record<string, unknown> | undefined> {
  const nodes = await storedPageNodes(page.request, ENTRIES, id);
  return nodes.find(node => node.id === nodeId)?.props as
    | Record<string, unknown>
    | undefined;
}

/** The box an Image with no picture draws on the canvas. */
function emptyBox(page: Page, nodeId: string): Locator {
  return canvasFrame(page).locator(
    `.nx-canvas [data-nx-node="${nodeId}"][data-nx-image-empty]`
  );
}

/** The editor's plate drawn over an Image's box, by what it says. */
function plate(page: Page, says: string | RegExp): Locator {
  return page.locator(".nx-image-state").filter({ hasText: says }).first();
}

/** The frame the canvas is drawn in. */
async function canvasFrameOf(page: Page): Promise<Frame> {
  const frame = await page.locator(CANVAS_FRAME).elementHandle();
  const content = await frame?.contentFrame();
  if (content === null || content === undefined) {
    throw new Error("[e2e] the canvas frame has no document");
  }
  return content;
}

/**
 * Drop one file on an element, as a browser hands a dropped file over: a
 * drag over it, then the drop, with the file in the drag's data. Built in
 * the element's own document, which is the one its events read.
 */
async function dropFile(
  target: Locator,
  where: Page | Frame,
  file: { name: string; type: string; bytes: Buffer }
): Promise<void> {
  const transfer = await where.evaluateHandle(
    ({ name, type, bytes }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type }));
      return data;
    },
    { name: file.name, type: file.type, bytes: [...file.bytes] }
  );
  await target.dispatchEvent("dragenter", { dataTransfer: transfer });
  await target.dispatchEvent("dragover", { dataTransfer: transfer });
  await target.dispatchEvent("drop", { dataTransfer: transfer });
}

const PNG = {
  name: "dropped.png",
  type: "image/png",
  bytes: pngBuffer(90, 0, { width: 320, height: 180 }),
};
const PDF = {
  name: "brief.pdf",
  type: "application/pdf",
  bytes: Buffer.from("%PDF-1.4\n%e2e\n"),
};

test.describe("a new Image", () => {
  test.describe.configure({ timeout: 180_000 });

  test("is an empty box taller than 100px with its three choices, and asks for no image file", async ({
    page,
  }) => {
    const id = await createPage(page.request, [
      {
        id: HEADING,
        type: "core/heading",
        version: 1,
        props: { text: "Image empty state", level: "h2" },
      },
    ]);
    await openBuilder(page, id);
    await canvasFrame(page)
      .locator(`.nx-canvas [data-nx-node="${HEADING}"]`)
      .click();

    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Add", exact: true })
      .click();
    const tile = page.getByRole("option", { name: "Image", exact: true });
    await expect(tile).toBeVisible();

    // Every image file asked for from here on, by the page or its canvas.
    const images: string[] = [];
    page.on("request", request => {
      if (request.resourceType() === "image") images.push(request.url());
    });
    await tile.click();

    const box = canvasFrame(page).locator(
      ".nx-canvas [data-nx-image-empty='empty']"
    );
    await expect(box).toHaveCount(1);
    const height = await box.evaluate(
      element => element.getBoundingClientRect().height
    );
    expect(height).toBeGreaterThan(100);

    const added = plate(page, "Add an image");
    await expect(added).toBeVisible();
    for (const name of ["Upload", "Media library", "Link"]) {
      await expect(
        added.getByRole("button", { name, exact: true })
      ).toBeVisible();
    }
    await expect(added.getByText("or drop a file here")).toBeVisible();
    expect(images).toEqual([]);

    await saveDraft(page);
    const nodes = await storedPageNodes(page.request, ENTRIES, id);
    const image = nodes.find(node => node.type === "core/image");
    expect(image?.props).not.toHaveProperty("src");
    expect(image?.props).not.toHaveProperty("mediaId");
  });
});

test.describe("a file dropped on an Image", () => {
  test.describe.configure({ timeout: 180_000 });

  test("refuses a PDF, then uploads a PNG with its progress on the block", async ({
    page,
  }) => {
    const id = await createPage(page.request, [imageNode(IMAGE)]);
    await openBuilder(page, id);
    await expect(emptyBox(page, IMAGE)).toHaveCount(1);
    const added = plate(page, "Add an image");
    await expect(added).toBeVisible();

    // Every upload the editor sends, held until the progress has been seen.
    const uploads: string[] = [];
    let release: () => void = () => undefined;
    const released = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route("**/admin/api/media", async route => {
      try {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        uploads.push(route.request().url());
        await released;
        await route.continue();
      } catch {
        // The page closed with the upload held; nothing to answer.
      }
    });

    await dropFile(added, page, PDF);
    await expect(added.getByRole("alert")).toHaveText(
      "That file isn't an image"
    );
    expect(uploads).toEqual([]);
    await expect(emptyBox(page, IMAGE)).toHaveCount(1);

    await dropFile(added, page, PNG);
    const progress = page.getByRole("progressbar", { name: "Uploading" });
    await expect(progress).toBeVisible();
    await expect(page.getByText("Uploading dropped.png")).toBeVisible();
    release();

    const picture = canvasFrame(page).locator(
      `.nx-canvas [data-nx-node="${IMAGE}"] img, .nx-canvas img[data-nx-node="${IMAGE}"]`
    );
    await expect(picture).toHaveCount(1, { timeout: 30_000 });
    await expect(emptyBox(page, IMAGE)).toHaveCount(0);
    expect(uploads).toHaveLength(1);

    // A PDF dropped on the picture it now has changes nothing.
    const frame = await canvasFrameOf(page);
    const before = await picture.getAttribute("src");
    await dropFile(
      frame.locator(`.nx-canvas [data-nx-node="${IMAGE}"]`).first(),
      frame,
      PDF
    );
    await expect(page.locator(".nx-image-state").getByRole("alert")).toHaveText(
      "That file isn't an image"
    );
    expect(await picture.getAttribute("src")).toBe(before);
    expect(uploads).toHaveLength(1);

    await saveDraft(page);
    expect(await storedImage(page, id, IMAGE)).toHaveProperty("mediaId");
  });
});

test.describe("an Image's Link", () => {
  test.describe.configure({ timeout: 180_000 });

  test("shows a picture that loads, and says one that does not didn't load an image", async ({
    page,
  }) => {
    const good = "/e2e-image-empty-state-team.png";
    await page.route(`**${good}`, async route => {
      try {
        await route.fulfill({
          contentType: "image/png",
          body: pngBuffer(140, 0, { width: 320, height: 180 }),
        });
      } catch {
        // The page closed first.
      }
    });
    await page.route("https://example.com/nothing.png", async route => {
      try {
        await route.fulfill({ status: 404, body: "" });
      } catch {
        // The page closed first.
      }
    });
    const id = await createPage(page.request, [
      imageNode(IMAGE),
      imageNode(SECOND),
    ]);
    await openBuilder(page, id);
    await expect(page.locator(".nx-image-state")).toHaveCount(2);

    const first = page.locator(".nx-image-state").nth(0);
    await first.getByRole("button", { name: "Link", exact: true }).click();
    await first.getByLabel("Image address").fill(good);
    await first.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      canvasFrame(page).locator(`.nx-canvas img[src="${good}"]`)
    ).toHaveCount(1);

    // The first Image has its picture, so the second's plate is the one left.
    await expect(page.locator(".nx-image-state")).toHaveCount(1);
    const second = page.locator(".nx-image-state").first();
    await second.getByRole("button", { name: "Link", exact: true }).click();
    await second
      .getByLabel("Image address")
      .fill("https://example.com/nothing.png");
    await second.getByRole("button", { name: "Add", exact: true }).click();
    await expect(second.getByRole("alert")).toHaveText(
      "This link didn't load an image"
    );
    await expect(emptyBox(page, SECOND)).toHaveCount(1);
    await second.getByRole("button", { name: "Try another link" }).click();
    await expect(second.getByLabel("Image address")).toHaveValue(
      "https://example.com/nothing.png"
    );
    await expect(second.getByLabel("Image address")).toBeFocused();

    await saveDraft(page);
    expect(await storedImage(page, id, IMAGE)).toMatchObject({ src: good });
    expect(await storedImage(page, id, SECOND)).not.toHaveProperty("src");
  });
});

test.describe("the media library picker, from an Image", () => {
  test.describe.configure({ timeout: 180_000 });

  test("chooses a tile by a click on it, and picks and closes on a double-click", async ({
    page,
  }) => {
    const run = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const uploaded = await uploadImage(page.request, run);
    const id = await createPage(page.request, [imageNode(IMAGE)]);
    await openBuilder(page, id);

    await plate(page, "Add an image")
      .getByRole("button", { name: "Media library", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Choose an image" });
    await expect(dialog).toBeVisible();
    const tile = dialog.getByRole("button", {
      name: new RegExp(`^canvas-${run}\\.png - `),
    });
    await expect(tile).toBeVisible();
    const select = dialog.getByRole("button", { name: /^Select/ });
    await expect(select).toBeDisabled();
    // On the picture, away from its corner checkbox.
    await tile.locator("img").click({ position: { x: 40, y: 40 } });
    await expect(select).toHaveText("Select (1)");
    await expect(select).toBeEnabled();

    await tile.locator("img").dblclick({ position: { x: 40, y: 40 } });
    await expect(dialog).toBeHidden();
    await expect(
      canvasFrame(page).locator(`.nx-canvas [data-nx-node="${IMAGE}"]`)
    ).not.toHaveAttribute("data-nx-image-empty");

    await saveDraft(page);
    expect(await storedImage(page, id, IMAGE)).toMatchObject({
      mediaId: uploaded.id,
    });
  });
});

test.describe("an Image whose library file is gone", () => {
  test.describe.configure({ timeout: 180_000 });

  test("says the file is missing, with Replace", async ({ page }) => {
    const id = await createPage(page.request, [
      imageNode(IMAGE, { mediaId: "00000000-0000-4000-8000-0000000dead0" }),
    ]);
    await openBuilder(page, id);
    await expect(
      canvasFrame(page).locator(
        `.nx-canvas [data-nx-node="${IMAGE}"][data-nx-image-empty="missing"]`
      )
    ).toHaveCount(1);
    const missing = plate(page, "This image's file is missing");
    await expect(missing).toBeVisible();
    await expect(
      missing.getByRole("button", { name: "Replace", exact: true })
    ).toBeVisible();
    // Absent anywhere, a hidden copy included, not only from what is shown.
    await expect(includingHidden(page).getByText("Add an image")).toHaveCount(
      0
    );
  });
});

const COMPONENTS = "/admin/api/collections/components/entries";
const LAYOUT_CHOICES =
  "/admin/api/plugins/@nextlyhq/plugin-page-builder/layouts/choices";

/** A stored block, read without trusting its shape. */
interface TreeNode {
  id?: string;
  slots?: Record<string, TreeNode[]>;
  [key: string]: unknown;
}

/** The node with `id` in a tree, or `undefined`. */
function nodeIn(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    for (const children of Object.values(node.slots ?? {})) {
      const found = nodeIn(children, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * A component of its own holding the site's starter header with an Image put
 * in its row, right after the site's name, and its id. Read from the header
 * the fresh site was seeded with, so the row is the starter's own, and copied
 * rather than changed, so the site's header stays as every other spec finds it.
 */
async function headerWithImage(
  request: APIRequestContext,
  image: Record<string, unknown>
): Promise<string> {
  const choices = await request.get(LAYOUT_CHOICES);
  expect(choices.ok(), `layout choices: ${choices.status()}`).toBe(true);
  const { items, meta } = (await choices.json()) as {
    items: { id: string; regions: { area: string; componentId: string }[] }[];
    meta: { defaultLayout: string | null };
  };
  const header = items
    .find(item => item.id === meta.defaultLayout)
    ?.regions.find(region => region.area === "header")?.componentId;
  expect(header, "the site default has a header").toBeDefined();
  const starter = await request.get(`${COMPONENTS}/${header}`);
  expect(starter.ok(), `the starter header: ${starter.status()}`).toBe(true);
  // A single entry is answered as the entry itself.
  const content = (
    (await starter.json()) as {
      content: { nodes: TreeNode[] } & Record<string, unknown>;
    }
  ).content;
  // The row the site's name sits in, as the starter lays it out.
  const row = nodeIn(content.nodes, "starter-header-start");
  const children = row?.slots?.children;
  expect(children?.[0]?.id, "the starter's row leads with the name").toBe(
    "starter-header-name"
  );
  children?.splice(1, 0, imageNode(IMAGE, image));
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await request.post(COMPONENTS, {
    data: {
      title: `Header with an image ${stamp}`,
      slug: `header-with-an-image-${stamp}`,
      status: "published",
      content,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** A box's place, in the canvas frame's own pixels. */
function rectOf(
  locator: Locator
): Promise<{ x: number; y: number; width: number; height: number }> {
  return locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

test.describe("an Image in the starter header's row", () => {
  test.describe.configure({
    timeout: 180_000,
    lock: [LOCK.siteDefaultLayout],
  });

  test("is logo-sized while empty, beside the name, with its three choices", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await headerWithImage(page.request, {});
    await gotoAdmin(
      page,
      `/collections/components/${id}/builder?field=content`
    );
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const frame = canvasFrame(page);
    const box = emptyBox(page, IMAGE);
    await expect(box).toHaveCount(1, { timeout: 30_000 });
    const name = frame.locator(
      '.nx-canvas [data-nx-node="starter-header-name"]'
    );
    const menu = frame.locator(
      '.nx-canvas [data-nx-node="starter-header-menu"]'
    );
    const drawn = await rectOf(box);
    const beside = await rectOf(name);
    const links = await rectOf(menu);
    // About a logo's size: no wider than 200px, and no taller than the
    // tallest of the other blocks on its row, the name and the starter's Menu
    // of page links, whose heights do not depend on the image; a 16:9 box
    // 200px wide would be over 100px tall.
    expect(drawn.width).toBeGreaterThan(0);
    expect(drawn.width).toBeLessThanOrEqual(200);
    expect(drawn.height).toBeGreaterThan(0);
    expect(drawn.height).toBeLessThanOrEqual(
      Math.max(beside.height, links.height) + 1
    );
    // On the name's line, after it: the row stays one row.
    expect(drawn.x).toBeGreaterThan(beside.x + beside.width - 1);
    expect(Math.abs(drawn.y - beside.y)).toBeLessThan(beside.height);

    // Its three choices, as buttons named by their words.
    const small = page.locator(
      '.nx-image-state[data-plate-size="small"][data-image-state="empty"]'
    );
    await expect(small).toHaveCount(1);
    for (const choice of ["Upload", "Media library", "Link"]) {
      const button = small.getByRole("button", { name: choice, exact: true });
      await expect(button).toBeVisible();
      // Each a target of its own, inside the box.
      const target = await button.boundingBox();
      const plateBox = await small.boundingBox();
      expect(target !== null && plateBox !== null).toBe(true);
      if (target !== null && plateBox !== null) {
        expect(target.x).toBeGreaterThanOrEqual(plateBox.x - 1);
        expect(target.x + target.width).toBeLessThanOrEqual(
          plateBox.x + plateBox.width + 1
        );
        // Clear of the box's dashed edge above and below, not drawn on it.
        expect(target.y).toBeGreaterThanOrEqual(plateBox.y + 2);
        expect(target.y + target.height).toBeLessThanOrEqual(
          plateBox.y + plateBox.height - 2
        );
      }
    }
    // Link opens its address field below the box, whole and usable.
    await small.getByRole("button", { name: "Link", exact: true }).click();
    const address = page.getByRole("textbox", { name: "Image address" });
    await expect(address).toBeVisible();
    await expect(address).toBeFocused();
  });

  test("draws a 160×40 logo at its own size on the canvas, on a desktop and a phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const uploaded = await page.request.post("/admin/api/media", {
      multipart: {
        file: {
          name: `logo-${run}.png`,
          mimeType: "image/png",
          buffer: pngBuffer(90, 0, { width: 160, height: 40 }),
        },
      },
    });
    expect(uploaded.ok(), `uploading: ${uploaded.status()}`).toBe(true);
    const body = (await uploaded.json()) as {
      item?: { id: string };
      id?: string;
    };
    const id = await headerWithImage(page.request, {
      mediaId: String(body.item?.id ?? body.id),
      alt: "Logo",
    });
    await gotoAdmin(
      page,
      `/collections/components/${id}/builder?field=content`
    );
    const logo = canvasFrame(page).locator(
      `.nx-canvas [data-nx-node="${IMAGE}"]`
    );
    await expect(logo).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(async () => (await rectOf(logo)).width, { timeout: 15_000 })
      .toBe(160);
    expect((await rectOf(logo)).height).toBe(40);
    await page
      .getByRole("radiogroup", { name: "Device" })
      .getByRole("radio", { name: /^Mobile/ })
      .click();
    // A phone's header row: never wider than its own 160px, as tall as its
    // width allows.
    await expect
      .poll(async () => (await rectOf(logo)).width, { timeout: 15_000 })
      .toBeLessThanOrEqual(160);
    const phone = await rectOf(logo);
    expect(phone.width).toBeGreaterThan(0);
    expect(Math.abs(phone.height - phone.width / 4)).toBeLessThanOrEqual(1);
  });
});
