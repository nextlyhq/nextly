/**
 * Word styles in the real editor and on the published page: a designer
 * makes one in Design › Text; an author marks a few words of a heading with
 * it from the text toolbar, which offers no typed size; the canvas and the
 * published page draw those words at the style's size relative to the text
 * around them, at a desktop and a phone width alike, in its color; a change
 * to the style reaches the published words; and None takes it off.
 *
 * The site's variables are changed and put back, so the site style is
 * locked. Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-word-styles.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { publishDesignChanges } from "./support/design-changes";
import { openTextTabGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ mode: "serial", lock: [LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const ENTRIES = "/admin/api/collections/pages/entries";
const HEADING = "00000000-0000-4000-8000-00000000d2a1";

const TEAL = "#0f8f86";
const TEAL_RGB = "rgb(15, 143, 134)";
const PLUM = "#7a2e8a";
const PLUM_RGB = "rgb(122, 46, 138)";
const CUSTOM_RED = "#c81e1e";
const CUSTOM_RED_RGB = "rgb(200, 30, 30)";

/** The site's variables as stored, to be put back afterwards. */
let before: Record<string, unknown> | null = null;
/**
 * Whether `before` was read: a site with nothing stored reads as null, and
 * still gets its word styles taken away again afterwards.
 */
let captured = false;

async function storedTokens(
  api: APIRequestContext
): Promise<Record<string, unknown> | null> {
  const read = await api.get(SITE_STYLE);
  expect(read.ok(), `reading the site style: ${read.status()}`).toBe(true);
  const body = (await read.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<
    string,
    unknown
  > | null;
}

/** Store the site's variables with these word styles, and publish them. */
async function storeWordStyles(
  api: APIRequestContext,
  wordStyles: unknown[] | undefined
): Promise<void> {
  const base = before ?? { tokens: [] };
  const { wordStyles: _was, ...rest } = base;
  const tokens = wordStyles === undefined ? rest : { ...rest, wordStyles };
  const written = await api.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(
    written.ok(),
    `storing the word styles: ${written.status()} ${await written.text()}`
  ).toBe(true);
  await publishDesignChanges(api);
}

const accent = (color: string) => ({
  id: "accent",
  name: "Accent",
  size: 112,
  color,
});
const SMALL_PRINT = { id: "small-print", name: "Small print", size: 78 };
const BIG_NUMBER = {
  id: "big-number",
  name: "Big number",
  size: 190,
  weight: 800,
};

/** A page holding one h2 Heading with `text`: its id and slug. */
async function savePage(
  page: Page,
  text: unknown,
  status: "draft" | "published",
  pageCss?: string
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `word-styles-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Word styles ${stamp}`,
      slug,
      status,
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        ...(pageCss === undefined ? {} : { settings: { customCss: pageCss } }),
        nodes: [
          {
            id: HEADING,
            type: "core/heading",
            version: 1,
            props: { text, level: "h2" },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

/** The heading's text as the saved draft stores it. */
async function storedText(page: Page, id: string): Promise<unknown> {
  const read = await page.request.get(`${ENTRIES}/${id}?status=all`);
  expect(read.ok(), `reading the page: ${read.status()}`).toBe(true);
  const body = (await read.json()) as { item?: { content: unknown } };
  const item = (body.item ?? body) as { content: unknown };
  const content =
    typeof item.content === "string" ? JSON.parse(item.content) : item.content;
  return (content as { nodes: { props: { text?: unknown } }[] }).nodes[0]?.props
    .text;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Select the last `count` characters of the line. */
async function selectLast(page: Page, count: number): Promise<void> {
  await page.keyboard.press("End");
  for (let i = 0; i < count; i++) await page.keyboard.press("Shift+ArrowLeft");
}

/**
 * The marked words' size over the size of the text around them, and their
 * color, as the browser computes them.
 */
async function drawn(
  words: Locator
): Promise<{ ratio: number; color: string; around: number }> {
  return words.evaluate(element => {
    const own = Number.parseFloat(getComputedStyle(element).fontSize);
    const parent = element.parentElement ?? element;
    const around = Number.parseFloat(getComputedStyle(parent).fontSize);
    return {
      ratio: Math.round((own / around) * 100) / 100,
      color: getComputedStyle(element).color,
      around,
    };
  });
}

test.beforeAll(async ({ request }) => {
  before = await storedTokens(request);
  captured = true;
});

test.afterAll(async ({ request }) => {
  if (!captured) return;
  // An empty set where nothing was stored: the base the tests write over.
  const written = await request.patch(SITE_STYLE, {
    data: { tokens: before ?? { tokens: [] }, _overwrite: true },
  });
  expect(written.ok()).toBe(true);
  await publishDesignChanges(request);
});

test("a designer makes a word style in Design › Text, asked first", async ({
  page,
}) => {
  test.slow();
  await storeWordStyles(page.request, undefined);
  const { id } = await savePage(page, "Ready for Business Growth", "draft");
  await openBuilder(page, id);
  const panel = page.getByRole("region", { name: "Design panel" });
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Text/ }).click();
  await openTextTabGroup(panel, "Word styles");
  const section = panel.getByRole("region", { name: "Word styles" });
  await section.getByRole("button", { name: "Add word style" }).click();
  const form = page.getByRole("dialog", { name: "New word style" });
  await form.getByLabel("Name").fill("Accent");
  await form.getByLabel("Size").fill("112");
  await form.getByLabel("Size").press("Tab");
  await form.getByRole("button", { name: "Add word style" }).click();
  await expect(form).toBeHidden();
  await expect(section.locator('[data-word-style="accent"]')).toContainText(
    "112% of the text"
  );
  await expect
    .poll(async () => (await storedTokens(page.request))?.wordStyles, {
      timeout: 30_000,
    })
    .toEqual([{ id: "accent", name: "Accent", size: 112 }]);
});

test("an author marks a few words of a heading, drawn relative to the text around them on the canvas and the page", async ({
  page,
}) => {
  test.slow();
  await storeWordStyles(page.request, [accent(TEAL), SMALL_PRINT]);
  const { id } = await savePage(page, "Ready for Business Growth", "draft");
  await openBuilder(page, id);
  const heading = canvasBlock(page, HEADING);
  await heading.click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("contenteditable", "true");

  await selectLast(page, "Business Growth".length);
  const bar = page.getByRole("toolbar", { name: "Text formatting" });
  // Nowhere in the toolbar to type a size for a few words.
  await expect(bar.locator("input, select, textarea")).toHaveCount(0);
  await bar.getByRole("button", { name: "Word style" }).click();
  const choices = page.getByRole("menu", { name: "Word style" });
  await expect(choices.getByRole("menuitemradio")).toHaveText([
    /^None/,
    /^Accent/,
    /^Small print/,
  ]);
  await choices.getByRole("menuitemradio", { name: /^Accent/ }).click();

  // The canvas draws the words a bit bigger than the heading, in teal.
  const marked = heading.locator(".nx-w-accent");
  await expect(marked).toHaveText("Business Growth");
  const onCanvas = await drawn(marked);
  expect(onCanvas.ratio).toBe(1.12);
  expect(onCanvas.color).toBe(TEAL_RGB);

  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(heading).not.toHaveAttribute("contenteditable");
  await pressSave(page);
  await expect
    .poll(async () => JSON.stringify(await storedText(page, id)), {
      timeout: 30_000,
    })
    .toContain('"wordStyle":"accent"');

  // Published, at a desktop and a phone width: the same proportion.
  const { slug } = await savePage(
    page,
    await storedText(page, id),
    "published"
  );
  const published = page
    .getByRole("heading", { level: 2 })
    .locator(".nx-w-accent");
  await page.setViewportSize({ width: 1280, height: 800 });
  // Pages read the site's design through a cache, and Next serves the
  // previous render once after a write expires its tags, so the page is
  // read again within a bound.
  await expect
    .poll(
      async () => {
        await page.goto(`/${slug}`);
        return drawn(published);
      },
      { timeout: 30_000 }
    )
    .toMatchObject({ ratio: 1.12, color: TEAL_RGB });
  const desktop = await drawn(published);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const phone = await drawn(published);
  expect(phone).toMatchObject({ ratio: 1.12, color: TEAL_RGB });
  expect(phone.around).toBeLessThanOrEqual(desktop.around);

  // A change to the style reaches the words already published.
  await storeWordStyles(page.request, [accent(PLUM), SMALL_PRINT]);
  await expect
    .poll(
      async () => {
        await page.goto(`/${slug}`);
        return (await drawn(published)).color;
      },
      { timeout: 30_000 }
    )
    .toBe(PLUM_RGB);
});

test("a page's own CSS at the builder's weight overrides a word style; a bare class does not", async ({
  page,
}) => {
  test.slow();
  await storeWordStyles(page.request, [accent(TEAL), SMALL_PRINT]);
  const text = {
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Ready ", format: 0 },
            {
              type: "text",
              text: "for",
              format: 0,
              $: { wordStyle: "small-print" },
            },
            { type: "text", text: " ", format: 0 },
            {
              type: "text",
              text: "Growth",
              format: 0,
              $: { wordStyle: "accent" },
            },
          ],
        },
      ],
    },
  };
  // Custom CSS is drawn after the builder's rules and wins a tie with them:
  // a word style weighs as a block's own value does (the page root twice and
  // one class), so CSS of that weight overrides it, and a lone class, which
  // weighs less, does not.
  const { slug } = await savePage(
    page,
    text,
    "published",
    [
      `.nx-pb-page.nx-pb-page .nx-w-accent { color: ${CUSTOM_RED}; }`,
      `.nx-w-small-print { color: ${CUSTOM_RED}; font-size: 2em; }`,
    ].join("\n")
  );
  const heading = page.getByRole("heading", { level: 2 });
  // Polled on the size as well as the color: the page's CSS draws the red
  // whatever the design read returns, and the style's own size, which the
  // CSS leaves alone, shows the published design has arrived.
  await expect
    .poll(
      async () => {
        await page.goto(`/${slug}`);
        return drawn(heading.locator(".nx-w-accent"));
      },
      { timeout: 30_000 }
    )
    .toMatchObject({ ratio: 1.12, color: CUSTOM_RED_RGB });
  // The lone class loses where the style says something (its size), and
  // still draws what the style leaves alone (Small print has no color).
  const small = await drawn(heading.locator(".nx-w-small-print"));
  expect(small.ratio).toBe(0.78);
  expect(small.color).toBe(CUSTOM_RED_RGB);
});

test("None takes a word style off the selected words", async ({ page }) => {
  test.slow();
  await storeWordStyles(page.request, [accent(TEAL), SMALL_PRINT]);
  const text = {
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Ready for ", format: 0 },
            {
              type: "text",
              text: "Business Growth",
              format: 0,
              $: { wordStyle: "accent" },
            },
          ],
        },
      ],
    },
  };
  const { id } = await savePage(page, text, "draft");
  await openBuilder(page, id);
  const heading = canvasBlock(page, HEADING);
  await expect(heading.locator(".nx-w-accent")).toHaveText("Business Growth");
  await heading.click();
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("contenteditable", "true");
  // While edited, the marked words keep their look.
  await expect(heading.locator(".nx-w-accent")).toHaveText("Business Growth");
  await selectLast(page, "Business Growth".length);
  const bar = page.getByRole("toolbar", { name: "Text formatting" });
  await bar.getByRole("button", { name: "Word style" }).click();
  const choices = page.getByRole("menu", { name: "Word style" });
  await expect(
    choices.getByRole("menuitemradio", { name: /^Accent/ })
  ).toHaveAttribute("aria-checked", "true");
  await choices.getByRole("menuitemradio", { name: /^None/ }).click();
  await expect(heading.locator(".nx-w-accent")).toHaveCount(0);
  await expect(heading).toHaveText("Ready for Business Growth");
});

test("a mouse click on Word style, coming from the Design panel, opens it over the block beneath", async ({
  page,
}) => {
  test.slow();
  await storeWordStyles(page.request, [accent(TEAL), BIG_NUMBER, SMALL_PRINT]);
  // A heading over a one-line Text whose "$9" wears Big number (190%): that
  // makes the Text tall enough that the bar holding the heading's text
  // buttons, drawn below the heading, lies over it. The geometry is the
  // case: over a shorter Text the pointer never reaches a block beneath, and
  // the click lands on the button with or without the fix.
  const words = (...runs: [string, string?][]) => ({
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: runs.map(([text, style]) => ({
            type: "text",
            text,
            format: 0,
            ...(style === undefined ? {} : { $: { wordStyle: style } }),
          })),
        },
      ],
    },
  });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Word styles pointer ${stamp}`,
      slug: `word-styles-pointer-${stamp}`,
      status: "draft",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: HEADING,
            type: "core/heading",
            version: 1,
            props: {
              level: "h2",
              text: words(
                ["Ready to take your "],
                ["Business Growth", "accent"],
                [" to the next level?"]
              ),
            },
          },
          {
            id: "00000000-0000-4000-8000-00000000d2a2",
            type: "core/text",
            version: 1,
            props: {
              text: words(
                ["Plans start at "],
                ["$9", "big-number"],
                [" a month. "],
                ["Prices exclude VAT.", "small-print"]
              ),
            },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  await openBuilder(page, id);
  const heading = canvasBlock(page, HEADING);
  await expect(heading).toBeVisible({ timeout: 60_000 });

  // An author in Design › Text who looks at a style, then opens the add
  // form and cancels it.
  const panel = page.getByRole("region", { name: "Design panel" });
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Text/ }).click();
  await openTextTabGroup(panel, "Word styles");
  const section = panel.getByRole("region", { name: "Word styles" });
  await section.getByRole("button", { name: /^Accent/ }).click();
  await page.getByRole("dialog", { name: "Edit Accent" }).waitFor();
  await page.keyboard.press("Escape");
  await section.getByRole("button", { name: "Add word style" }).click();
  const form = page.getByRole("dialog", { name: "New word style" });
  await form.getByLabel("Name").fill("Lead in");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  // Then selects a few words of the heading, and clicks Word style.
  await heading.getByText("Ready to take your").click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading).toHaveAttribute("contenteditable", "true");
  await page.keyboard.press("End");
  for (let i = 0; i < " to the next level?".length; i++) {
    await page.keyboard.press("ArrowLeft");
  }
  for (let i = 0; i < "Business Growth".length; i++) {
    await page.keyboard.press("Shift+ArrowLeft");
  }
  const bar = page.getByRole("toolbar", { name: "Text formatting" });
  await bar.getByRole("button", { name: "Word style" }).click();
  await expect(page.getByRole("menu", { name: "Word style" })).toBeVisible();
  // Still editing the heading's words: nothing beneath was selected.
  await expect(heading).toHaveAttribute("contenteditable", "true");
});
