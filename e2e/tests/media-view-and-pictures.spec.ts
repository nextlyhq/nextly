/**
 * Which view Media opens in, and how its pictures arrive, in a real browser.
 *
 * What a unit test cannot see:
 *
 * - **The view.** Someone who never chose opens Media in the grid. A choice
 *   is kept for the person on the server: leaving Media and coming back,
 *   reloading, or opening Media in another browser opens the chosen view, and
 *   the other view (its tiles or rows) is never put on the page first, which a
 *   person sees as a flash. A browser that kept no view draws neither view's
 *   loading outline either. Media draws the person's view in its first render
 *   after the session is confirmed: the frames in which it waits are counted.
 * - **A cached revisit.** Back on Media from the dashboard, every picture the
 *   browser already holds is at full opacity in every frame its tile is on
 *   the page: no fade, no blank tile.
 * - **A picture still downloading.** Its tile holds the plain backdrop at its
 *   final size, the picture fades in over about 100 ms when it arrives (at
 *   once under reduced motion), and nothing in the tiles moves when it does.
 *
 * Each test signs in with a context of its own, so its device starts with
 * nothing remembered, as a new sign-in does.
 *
 * @module tests/media-view-and-pictures.spec
 */
import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { dropFiles, pngBuffer } from "./support/media-files";
import type { StorageState } from "./support/accounts";
import { test } from "./support/test";

/**
 * What the grid itself puts on the page: its tiles, or its own loading state.
 * Anything inside a loading outline (`data-media-outline`) is the outline's.
 */
const GRID_DRAWN =
  'div[role="button"][data-row-id], [aria-label="Loading media"]';
/**
 * What the list itself puts on the page: its table rows, or its loading rows.
 */
const LIST_DRAWN = 'tr[data-row-id], [aria-label="Loading media files"]';
/** The loading outline in a view's shape, before Media knows the view. */
const GRID_OUTLINE = '[data-media-outline="grid"]';
const LIST_OUTLINE = '[data-media-outline="list"]';
/** Media's own wait for the person's view. */
const VIEW_PENDING = "[data-media-view-pending]";
/** A grid tile's picture. */
const TILE_PICTURE = 'div[role="button"][data-row-id] img';

const railLink = (page: Page, name: RegExp) =>
  page.getByRole("navigation").first().getByRole("link", { name });
const MEDIA_LINK = /^Media( Library)?$/;
const DASHBOARD_LINK = /^Dashboard$/;

/** A name no other run or test shares. */
const unique = (stem: string) =>
  `${stem}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** Upload pictures into the library from the Media page, and close the tray. */
async function upload(page: Page, names: string[]): Promise<void> {
  await dropFiles(
    page,
    names.map((name, i) => ({
      name,
      buffer: pngBuffer(40 + i * 20, 0, { width: 64, height: 48 }),
    }))
  );
  await expect(
    page.getByRole("status").filter({ hasText: /uploaded/ })
  ).toContainText(`${names.length} uploaded`, { timeout: 30_000 });
  await page.getByRole("button", { name: "Close uploads" }).click();
}

/**
 * What the watcher saw: each view, each view's outline, and the frames Media
 * waited in.
 */
interface ViewsDrawn {
  grid: boolean;
  list: boolean;
  gridOutline: boolean;
  listOutline: boolean;
  /** Animation frames painted while Media itself waited for the view. */
  pendingFrames: number;
  /** Animation frames painted with each view's loading outline on the page. */
  gridOutlineFrames: number;
  listOutlineFrames: number;
}

/**
 * Records, from before the page's first script, whether the grid or the list
 * was ever put on the page by Media itself, apart from the loading outline in
 * either's shape, by watching every element added; and counts the animation
 * frames in which Media's own wait for the person's view was on the page.
 */
async function watchViewsDrawn(page: Page): Promise<void> {
  await page.addInitScript(
    ([grid, list, gridOutline, listOutline, pending]) => {
      const seen = {
        grid: false,
        list: false,
        gridOutline: false,
        listOutline: false,
        pendingFrames: 0,
        gridOutlineFrames: 0,
        listOutlineFrames: 0,
      };
      (window as unknown as { __viewsDrawn: typeof seen }).__viewsDrawn = seen;
      /**
       * Whether `node` is, or holds, an element of `selector` outside any
       * outline.
       */
      const drawsView = (node: Element, selector: string) =>
        [
          ...(node.matches(selector) ? [node] : []),
          ...node.querySelectorAll(selector),
        ].some(each => each.closest("[data-media-outline]") === null);
      const holds = (node: Element, selector: string) =>
        node.matches(selector) || node.querySelector(selector) !== null;
      const look = (node: Node) => {
        if (!(node instanceof Element)) return;
        if (drawsView(node, grid)) seen.grid = true;
        if (drawsView(node, list)) seen.list = true;
        if (holds(node, gridOutline)) seen.gridOutline = true;
        if (holds(node, listOutline)) seen.listOutline = true;
      };
      new MutationObserver(records => {
        for (const record of records) record.addedNodes.forEach(look);
      }).observe(document, { childList: true, subtree: true });
      const frame = () => {
        if (document.querySelector(pending) !== null) seen.pendingFrames += 1;
        if (document.querySelector(gridOutline) !== null) {
          seen.gridOutlineFrames += 1;
        }
        if (document.querySelector(listOutline) !== null) {
          seen.listOutlineFrames += 1;
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    },
    [GRID_DRAWN, LIST_DRAWN, GRID_OUTLINE, LIST_OUTLINE, VIEW_PENDING] as const
  );
}

const viewsDrawn = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __viewsDrawn: ViewsDrawn }).__viewsDrawn
  );

const forgetViewsDrawn = (page: Page) =>
  page.evaluate(() => {
    const seen = (window as unknown as { __viewsDrawn: ViewsDrawn })
      .__viewsDrawn;
    seen.grid = false;
    seen.list = false;
    seen.gridOutline = false;
    seen.listOutline = false;
    seen.pendingFrames = 0;
    seen.gridOutlineFrames = 0;
    seen.listOutlineFrames = 0;
  });

/**
 * Choose a view with the toolbar's button and wait for the server to keep it:
 * the view is drawn at once and saved behind, so a reload or another browser
 * straight after the click could otherwise find the earlier view.
 */
async function chooseView(page: Page, view: "grid" | "list"): Promise<void> {
  const saved = page.waitForResponse(
    response =>
      response.url().endsWith("/me/preferences") &&
      response.request().method() === "PATCH"
  );
  await page
    .getByRole("button", {
      name: view === "list" ? "List view" : "Grid view",
      exact: true,
    })
    .click();
  expect((await saved).ok(), "the view kept on the server").toBe(true);
}

/** Keep `view` as the person's Media view on the server, as a click would. */
async function keepViewOnServer(
  page: Page,
  view: "grid" | "list"
): Promise<void> {
  const origin = new URL(page.url()).origin;
  const answer = await page.request.patch("/admin/api/me/preferences", {
    data: { mediaView: view },
    headers: { origin },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a new sign-in opens Media in the grid", async ({ page }) => {
  await watchViewsDrawn(page);
  await gotoAdmin(page, "/media", "light");

  // Nothing is remembered on this device yet.
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("nextly:admin:media:view-mode")
    )
  ).toBeNull();
  await expect(
    page.getByRole("button", { name: "Grid view", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await upload(page, [`${unique("first-grid")}.png`]);
  await expect(page.locator(GRID_DRAWN).first()).toBeVisible();
  const seen = await viewsDrawn(page);
  expect(seen.list).toBe(false);
  // This browser kept no view, so the outline drew neither view's shape.
  expect(seen.gridOutline).toBe(false);
  expect(seen.listOutline).toBe(false);
  // The view came with the startup request, so Media never waited for it.
  test.info().annotations.push({
    type: "pending frames",
    description: String(seen.pendingFrames),
  });
  console.log(`first sign-in: frames Media waited: ${seen.pendingFrames}`);
  expect(seen.pendingFrames).toBe(0);
});

test("the chosen view opens on coming back and on reload, never the other view first", async ({
  page,
}) => {
  await watchViewsDrawn(page);
  await gotoAdmin(page, "/media", "light");
  await upload(page, [`${unique("kept-view")}.png`]);

  for (const [choice, other] of [
    ["list", "grid"],
    ["grid", "list"],
  ] as const) {
    const drawn = choice === "list" ? LIST_DRAWN : GRID_DRAWN;
    await chooseView(page, choice);
    await expect(page.locator(drawn).first()).toBeVisible();

    // Away and back, within the admin.
    await railLink(page, DASHBOARD_LINK).click();
    await expect(page.locator(drawn)).toHaveCount(0);
    await forgetViewsDrawn(page);
    await railLink(page, MEDIA_LINK).click();
    await expect(page.locator(drawn).first()).toBeVisible();
    expect(
      (await viewsDrawn(page))[other],
      `${other} drawn on coming back`
    ).toBe(false);

    // A reload: the watcher starts afresh with the new page.
    await page.reload();
    await expect(page.locator(drawn).first()).toBeVisible({ timeout: 30_000 });
    const afterReload = await viewsDrawn(page);
    expect(afterReload[other], `${other} drawn on reload`).toBe(false);
    expect(
      afterReload[`${other}Outline`],
      `${other}'s outline drawn on reload`
    ).toBe(false);
    expect(afterReload.pendingFrames, "frames Media waited on reload").toBe(0);
  }
});

test("another browser of the same person, with nothing kept, opens Media in their list, never the grid first", async ({
  page,
  browser,
  storageState,
}) => {
  await gotoAdmin(page, "/media", "light");
  await upload(page, [`${unique("other-browser")}.png`]);
  await chooseView(page, "list");
  await expect(page.locator(LIST_DRAWN).first()).toBeVisible();

  // The same person's session, with nothing on the device.
  const cookies =
    typeof storageState === "string"
      ? (JSON.parse(readFileSync(storageState, "utf8")) as StorageState).cookies
      : (storageState?.cookies ?? []);
  const other = await browser.newContext({
    storageState: { cookies, origins: [] },
  });
  try {
    const second = await other.newPage();
    await second.setViewportSize({ width: 1440, height: 900 });
    await watchViewsDrawn(second);
    await gotoAdmin(second, "/media", "light");

    await expect(second.locator(LIST_DRAWN).first()).toBeVisible({
      timeout: 30_000,
    });
    const seen = await viewsDrawn(second);
    expect(seen.grid, "the grid drawn first").toBe(false);
    expect(seen.gridOutline, "the grid's outline drawn first").toBe(false);
    test.info().annotations.push({
      type: "pending frames, second browser",
      description: String(seen.pendingFrames),
    });
    expect(seen.pendingFrames).toBe(0);
  } finally {
    await other.close();
    await keepViewOnServer(page, "grid");
  }
});

test("a view changed in another browser opens on the next load, Media itself never drawing the old one", async ({
  page,
  browser,
  storageState,
}) => {
  // This browser chose the list, and keeps it as the server's last answer.
  await gotoAdmin(page, "/media", "light");
  await upload(page, [`${unique("changed-elsewhere")}.png`]);
  await chooseView(page, "list");
  await expect(page.locator(LIST_DRAWN).first()).toBeVisible();

  // The same person, in another browser, switches to the grid.
  const cookies =
    typeof storageState === "string"
      ? (JSON.parse(readFileSync(storageState, "utf8")) as StorageState).cookies
      : (storageState?.cookies ?? []);
  const other = await browser.newContext({
    storageState: { cookies, origins: [] },
  });
  try {
    const second = await other.newPage();
    await gotoAdmin(second, "/media", "light");
    await expect(second.locator(LIST_DRAWN).first()).toBeVisible({
      timeout: 30_000,
    });
    await chooseView(second, "grid");
    await expect(second.locator(GRID_DRAWN).first()).toBeVisible();
  } finally {
    await other.close();
  }

  // Back in the first browser, a reload opens the grid. Its outline may still
  // have the list's shape, from what this browser kept, until the session is
  // confirmed; Media itself draws no list row and no list loading row.
  await watchViewsDrawn(page);
  await page.reload();
  await expect(page.locator(GRID_DRAWN).first()).toBeVisible({
    timeout: 30_000,
  });
  const seen = await viewsDrawn(page);
  expect(seen.list, "the list drawn by Media").toBe(false);
  test.info().annotations.push({
    type: "frames with the old list outline before confirmation",
    description: String(seen.listOutlineFrames),
  });
  console.log(
    `step 4: frames with the old list outline: ${seen.listOutlineFrames}; Media waiting: ${seen.pendingFrames}`
  );
  expect(seen.pendingFrames).toBe(0);
  await keepViewOnServer(page, "grid");
});

test("on a cached revisit every picture is at full opacity in every frame its tile is drawn", async ({
  page,
}) => {
  await gotoAdmin(page, "/media", "light");
  // This test's own pictures, measured alone: another test's uploads on the
  // same library may come and go meanwhile.
  const names = Array.from(
    { length: 4 },
    (_, i) => `${unique(`revisit-${i}`)}.png`
  );
  await upload(page, names);
  await chooseView(page, "grid");

  /** The addresses of this test's pictures the browser holds now. */
  const heldOwn = () =>
    page.$$eval(
      TILE_PICTURE,
      (images, own) =>
        images
          .filter(image => {
            const label =
              image.closest("[data-row-id]")?.getAttribute("aria-label") ?? "";
            const picture = image as HTMLImageElement;
            return (
              own.some(name => label.startsWith(name)) &&
              picture.complete &&
              picture.naturalWidth > 0
            );
          })
          .map(image => (image as HTMLImageElement).currentSrc),
      names
    );
  // Every one of them has arrived, so the browser holds them all.
  await expect.poll(async () => (await heldOwn()).length).toBe(names.length);
  const held = await heldOwn();

  await railLink(page, DASHBOARD_LINK).click();
  await expect(page.locator(TILE_PICTURE)).toHaveCount(0);

  // Sample every frame from before the click until every held picture has
  // been on the page for 60 frames together (or 600 frames have passed): the
  // lowest opacity of a held picture whose tile is on the page, and which
  // held pictures were ever seen, so one that never mounts is not passed by
  // being left out.
  interface Sampling {
    frames: number[];
    seen: string[];
    done: boolean;
  }
  await page.evaluate(
    ([selector, srcs]) => {
      const heldSrcs = new Set(srcs);
      const seen = new Set<string>();
      const record: Sampling = { frames: [], seen: [], done: false };
      (window as unknown as { __sampling: Sampling }).__sampling = record;
      let ticks = 0;
      let allShownFor = 0;
      const sample = () => {
        ticks += 1;
        const shown = [...document.querySelectorAll(selector)].filter(image =>
          heldSrcs.has((image as HTMLImageElement).src)
        );
        for (const image of shown) seen.add((image as HTMLImageElement).src);
        if (shown.length > 0) {
          record.frames.push(
            Math.min(
              ...shown.map(image => Number(getComputedStyle(image).opacity))
            )
          );
        }
        if (seen.size === heldSrcs.size) allShownFor += 1;
        if (allShownFor >= 60 || ticks >= 600) {
          record.seen = [...seen];
          record.done = true;
          return;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    [TILE_PICTURE, held] as const
  );
  await railLink(page, MEDIA_LINK).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __sampling: Sampling }).__sampling.done
      )
    )
    .toBe(true);

  const sampling = await page.evaluate(
    () => (window as unknown as { __sampling: Sampling }).__sampling
  );
  test.info().annotations.push({
    type: "lowest opacity per frame",
    description: sampling.frames.join(","),
  });
  // Every held picture was measured, and none was ever below full opacity.
  expect(new Set(sampling.seen)).toEqual(new Set(held));
  expect(sampling.frames.length).toBeGreaterThanOrEqual(60);
  expect(sampling.frames.every(opacity => opacity === 1)).toBe(true);
});

/**
 * Hold every request for a picture whose address contains `stem` until
 * `release` is called. Routing also turns the browser's cache off, as
 * "Disable cache" in the developer tools does.
 */
async function holdPictures(
  page: Page,
  stem: string
): Promise<{ release: () => void }> {
  let release = () => {};
  const gate = new Promise<void>(resolve => (release = resolve));
  await page.route(
    url => url.pathname.includes(stem),
    async route => {
      await gate;
      await route.continue();
    }
  );
  return { release };
}

/**
 * Records layout shifts that moved anything inside a tile, from page start;
 * the test sets it back to 0 at the moment it wants to count from.
 */
async function watchTileShifts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const record = { value: 0 };
    (window as unknown as { __tileShift: typeof record }).__tileShift = record;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources: { node: Node | null }[];
      })[]) {
        if (entry.hadRecentInput) continue;
        const inTiles = entry.sources.some(
          source =>
            source.node instanceof Element &&
            source.node.closest("[data-row-id]") !== null
        );
        if (inTiles) record.value += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

test("a picture still downloading holds its tile's place, fades in briefly, and moves nothing", async ({
  page,
}) => {
  const stem = unique("arriving");
  await gotoAdmin(page, "/media", "light");
  await upload(page, [`${stem}.png`]);
  await chooseView(page, "grid");

  for (const [scheme, reducedMotion] of [
    ["light", "no-preference"],
    ["light", "reduce"],
    ["dark", "no-preference"],
    ["dark", "reduce"],
  ] as const) {
    // The scheme the admin draws in, kept across the reload below.
    await gotoAdmin(page, "/media", scheme);
    await page.emulateMedia({ reducedMotion });
    await watchTileShifts(page);
    const pictures = await holdPictures(page, stem);
    // Not to "load": the list is read as the route opens, so the held picture
    // is on the page before its load event, which then waits for it.
    await page.reload({ waitUntil: "commit" });

    const tile = page.getByRole("button", { name: new RegExp(`^${stem}`) });
    const picture = tile.locator("img");
    await expect(picture).toBeAttached({ timeout: 30_000 });
    const square = tile.locator("div").first();
    const before = await square.boundingBox();

    // The backdrop is a colour of its own in this scheme, unlike the card
    // behind the tiles, so the waiting tile reads as a tile.
    const colours = await square.evaluate(element => {
      const paint = (node: Element) => getComputedStyle(node).backgroundColor;
      let behind: Element | null = element.parentElement;
      while (
        behind &&
        ["rgba(0, 0, 0, 0)", "transparent"].includes(paint(behind))
      ) {
        behind = behind.parentElement;
      }
      return { backdrop: paint(element), behind: behind ? paint(behind) : "" };
    });
    expect(colours.backdrop, `${scheme} backdrop`).not.toMatch(
      /^(transparent|rgba\(0, 0, 0, 0\))$/
    );
    expect(colours.backdrop, `${scheme} backdrop against the card`).not.toBe(
      colours.behind
    );

    // Waiting: hidden over the square's plain backdrop, which nothing pulses.
    await expect(picture).toHaveCSS("opacity", "0");
    await expect(tile.locator(".animate-pulse")).toHaveCount(0);
    // About 100 ms of opacity; under reduced motion, no transition at all
    // (the duration stays declared, but nothing is transitioned).
    if (reducedMotion === "reduce") {
      await expect(picture).toHaveCSS("transition-property", "none");
    } else {
      await expect(picture).toHaveCSS("transition-property", "opacity");
      await expect(picture).toHaveCSS("transition-duration", "0.1s");
    }

    // Only what the picture's arrival moves is counted, not the page's own
    // settling before it (the folder row or the counts arriving above).
    await page.evaluate(() => {
      (
        window as unknown as { __tileShift: { value: number } }
      ).__tileShift.value = 0;
    });
    pictures.release();
    await expect(picture).toHaveCSS("opacity", "1");
    // Let any shift the arrival caused be reported.
    await page.waitForTimeout(300);
    expect(await square.boundingBox()).toEqual(before);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __tileShift: { value: number } }).__tileShift
            .value
      )
    ).toBe(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});
