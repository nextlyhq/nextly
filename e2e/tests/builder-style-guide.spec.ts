/**
 * The style guide: the site's whole kit on the canvas, from Design's header.
 *
 * - "Style guide" in Design's header replaces the canvas with the kit:
 *   colors by group with light and dark values, Default text, type sizes,
 *   text styles at each device, block styles in every state, shared
 *   styles, spacing steps, spacing, radius and shadows. Captions are drawn
 *   in their own look, with a note that they show under pictures. Close
 *   brings the page back with the same block selected.
 * - A color changed in Design with the guide open shows in the guide.
 * - The guide follows the page preview into Dark.
 * - A type size, a Default text row, a text style, a shared style, a
 *   block style and a color clicked in the guide open their editors.
 * - It is reached, used and closed by keyboard alone, and opens from
 *   Design's ⋯ menu too.
 * - A role that may only read the site's style opens it, and an item opens
 *   a read-only editor.
 * - It passes the accessibility check in light and dark.
 */
import {
  expect,
  type APIRequestContext,
  type FrameLocator,
  type Page,
} from "@playwright/test";

import { block, canvasRoot, openEditorWith } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { THEME_STORAGE_KEY } from "./support/theme.mjs";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";

type Stored = Record<string, unknown>;

/** The kit this spec draws: one of each thing the guide lists. */
const TOKENS = {
  tokens: [
    {
      name: "color.e2e-sky",
      label: "Sky",
      kind: "color",
      group: "Guide colors",
      values: { light: "#38BDF8", dark: "#0EA5E9" },
    },
    {
      name: "font-size.e2e-display",
      label: "Guide display",
      kind: "dimension",
      values: { light: "48px" },
    },
    {
      name: "space.e2e-step",
      label: "Guide step",
      kind: "dimension",
      group: "Spacing steps",
      values: { light: "24px" },
    },
    {
      name: "radius.e2e-card",
      label: "Guide card",
      kind: "dimension",
      values: { light: "12px" },
    },
    {
      name: "shadow.e2e-lifted",
      label: "Guide lifted",
      kind: "shadow",
      values: { light: "0 8px 24px rgba(0, 0, 0, 0.18)" },
    },
  ],
  siteText: { caption: { fontSize: "13px" } },
};

const CLASSES = [
  {
    id: "e2e-guide-display",
    slug: "guide-display",
    label: "Guide headline",
    role: "text",
    orderIndex: 210,
    styles: {
      base: {
        base: { fontSize: "40px" },
        tablet: { fontSize: "32px" },
        mobile: { fontSize: "24px" },
      },
    },
  },
  {
    id: "e2e-guide-eyebrow",
    slug: "guide-eyebrow",
    label: "Guide eyebrow",
    orderIndex: 211,
    styles: { base: { base: { textTransform: "uppercase" } } },
  },
];

async function stored(api: APIRequestContext): Promise<Stored> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Stored;
  return (body.item ?? body) as Stored;
}

async function store(api: APIRequestContext, data: Stored): Promise<void> {
  const written = await api.patch(SITE_STYLE, {
    data: { ...data, _overwrite: true },
  });
  expect(written.ok(), `writing the site style: ${written.status()}`).toBe(
    true
  );
}

const NODES = [
  {
    id: "sg-heading",
    type: "core/heading",
    version: 1,
    props: { text: "Paddle the rivers", level: "h2" },
  },
];

const guide = (page: Page) => page.getByRole("region", { name: "Style guide" });

const kit = (page: Page): FrameLocator =>
  page.frameLocator('iframe[title="Style guide"]');

/** An item in the guide, by the start of its name. */
const item = (page: Page, name: string) =>
  kit(page).getByRole("button", { name: new RegExp(`^${name}`) });

async function openDesign(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
}

async function openGuide(page: Page): Promise<void> {
  await openDesign(page);
  await page
    .getByRole("region", { name: "Design panel" })
    .getByRole("button", { name: "Style guide" })
    .click();
  await expect(guide(page)).toBeVisible();
  await expect(item(page, "Sky ")).toBeVisible({ timeout: 20_000 });
}

async function selectHeading(page: Page): Promise<void> {
  await (await block(page, "sg-heading")).click();
  await expect(await canvasRoot(page)).toHaveAttribute(
    "data-nx-selected-id",
    "sg-heading"
  );
}

test.describe("the style guide", () => {
  let before: Stored = {};

  test.beforeEach(async ({ page }) => {
    before = await stored(page.request);
    const classes = (before.classes as unknown[] | undefined) ?? [];
    await store(page.request, {
      tokens: TOKENS,
      classes: [...classes, ...CLASSES],
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditorWith(page, NODES, "sg-heading");
  });

  test.afterEach(async ({ page }) => {
    await store(page.request, {
      tokens: before.tokens ?? null,
      classes: before.classes ?? [],
    });
  });

  test("replaces the canvas with the whole kit, and Close brings back the page with its selection", async ({
    page,
  }) => {
    await selectHeading(page);
    await openGuide(page);
    // The page underneath, kept drawn but hidden.
    await expect(page.locator("[data-style-guide-behind] iframe")).toBeHidden();
    // One entry for each thing in the kit.
    await expect(item(page, "Sky light #38BDF8 dark #0EA5E9")).toHaveCount(1);
    await expect(item(page, "Heading 2:")).toHaveCount(1);
    // Captions' words, drawn in the Captions row's look with no picture,
    // and a note apart from them says where captions show.
    const captions = item(page, "Captions:");
    await expect(captions).toHaveCount(1);
    await expect(captions).toHaveAccessibleDescription(
      "Captions show under pictures"
    );
    await expect(
      kit(page)
        .locator(".nx-guide__stretch", { has: captions })
        .locator(".nx-guide__sample p")
    ).toHaveCSS("font-size", "13px");
    await expect(item(page, "Guide display:")).toHaveCount(1);
    const headline = item(page, "Guide headline:");
    await expect(headline).toHaveCount(1);
    // At each device: Desktop, Tablet and Mobile, each at its own size.
    const row = kit(page).locator(".nx-guide__stretch", { has: headline });
    await expect(row.locator("iframe")).toHaveCount(3);
    for (const [device, size] of [
      ["Desktop", "40px"],
      ["Tablet", "32px"],
      ["Mobile", "24px"],
    ] as const) {
      await expect(
        row
          .frameLocator(`iframe[title="Guide headline on ${device}"]`)
          .locator("p")
      ).toHaveCSS("font-size", size);
    }
    const outline = item(page, "Button style Outline");
    await expect(outline).toHaveCount(1);
    // Its tiles beside its name, one per state, in a frame of its own.
    const outlineTiles = kit(page)
      .locator(".nx-guide__stretch", { has: outline })
      .frameLocator("iframe");
    for (const state of ["Normal", "Hover", "Focus", "Pressed"]) {
      await expect(
        outlineTiles.getByRole("img", { name: `Outline, ${state}` })
      ).toHaveCount(1);
    }
    // A block type's own look, drawn in a frame of its own so the ★ look
    // another style carries doesn't reach it.
    const plain = item(page, "Section style Plain");
    await expect(
      kit(page)
        .locator(".nx-guide__stretch", { has: plain })
        .frameLocator("iframe")
        .getByRole("img", { name: /^Plain, Normal/ })
    ).toHaveCount(1);
    await expect(item(page, "Shared styles: Guide eyebrow")).toHaveCount(1);
    await expect(item(page, "Guide step 24px")).toHaveCount(1);
    await expect(item(page, "Guide card 12px")).toHaveCount(1);
    await expect(item(page, "Guide lifted")).toHaveCount(1);

    await guide(page).getByRole("button", { name: "Close" }).click();
    await expect(guide(page)).toBeHidden();
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible();
    // The same block selected, as before the guide opened.
    await expect(await canvasRoot(page)).toHaveAttribute(
      "data-nx-selected-id",
      "sg-heading"
    );
  });

  test("draws a white color's swatch with an edge that shows on a white page", async ({
    page,
  }) => {
    // A white color on the site's white ground: only the swatch's edge
    // tells where it is, and the color filling it must not paint that over.
    await store(page.request, {
      tokens: {
        ...TOKENS,
        tokens: [
          ...TOKENS.tokens,
          {
            name: "color.e2e-paper",
            label: "Paper",
            kind: "color",
            group: "Guide colors",
            values: { light: "#FFFFFF" },
          },
        ],
      },
    });
    await page.reload();
    await openGuide(page);
    const swatch = item(page, "Paper ").locator(".nx-guide__swatch");
    await expect(swatch).toBeVisible();
    // The browser's own drawing, read back pixel by pixel: the swatch's
    // left edge at half its height, beside the white in its middle.
    const shot = (await swatch.screenshot()).toString("base64");
    const { edge, middle } = await page.evaluate(async png => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const at = (x: number, y: number): number[] =>
        Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3));
      const y = Math.floor(image.naturalHeight / 2);
      return {
        edge: [at(0, y), at(1, y)],
        middle: at(Math.floor(image.naturalWidth / 2), y),
      };
    }, shot);
    expect(middle).toEqual([255, 255, 255]);
    // At least one of the two outer columns is the edge's line, not white.
    const apart = (pixel: number[]): number =>
      pixel.reduce(
        (sum, value, index) => sum + Math.abs(value - (middle[index] ?? 0)),
        0
      );
    expect(Math.max(...edge.map(apart))).toBeGreaterThan(24);
  });

  test("shows a color changed in Design while it is open, and follows the preview into Dark", async ({
    page,
  }) => {
    await openGuide(page);
    await item(page, "Sky ").click();
    const editor = page.getByRole("dialog", { name: /^(Edit )?Sky$/ });
    await expect(editor).toBeVisible();
    const lightValue = editor.getByRole("textbox").nth(1);
    await lightValue.fill("#FF8800");
    await lightValue.press("Tab");
    await expect(item(page, "Sky light #FF8800")).toHaveCount(1);
    await page.keyboard.press("Escape");

    const ground = () =>
      kit(page)
        .locator(".nx-guide")
        .evaluate(element => getComputedStyle(element).backgroundColor);
    const light = await ground();
    await page.getByRole("button", { name: "Preview in dark mode" }).click();
    await expect.poll(ground).not.toBe(light);
    // The site's own dark ground, as the canvas paints it.
    await expect.poll(ground).toBe("rgb(11, 15, 25)");
  });

  test("opens the editor of what is clicked, in Design", async ({ page }) => {
    await openGuide(page);
    const panel = page.getByRole("region", { name: "Design panel" });
    await item(page, "Guide display:").click();
    await expect(
      page.getByRole("dialog", { name: "Edit Guide display" })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // On the Text tab, where the type size's row is.
    await expect(panel.getByRole("tab", { name: /^Text/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );

    await item(page, "Heading 2:").click();
    await expect(page.getByRole("dialog", { name: /Heading 2/ })).toBeVisible();
    await page.keyboard.press("Escape");

    await item(page, "Guide headline:").click();
    await expect(
      page.getByRole("dialog", { name: "Edit Guide headline" })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await item(page, "Shared styles: Guide eyebrow").click();
    await expect(
      page.getByRole("group", { name: "Editing Guide eyebrow" })
    ).toBeVisible();

    await item(page, "Button style Outline").click();
    await expect(panel.getByRole("tab", { name: /^Styles/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(
      page.getByRole("group", { name: "Editing Outline" })
    ).toBeVisible();
    // The guide stays open beside the editor.
    await expect(guide(page)).toBeVisible();
  });

  test("is opened, used and closed by keyboard alone, and from Design's ⋯ menu", async ({
    page,
  }) => {
    await openDesign(page);
    const button = page
      .getByRole("region", { name: "Design panel" })
      .getByRole("button", { name: "Style guide" });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(guide(page)).toBeVisible();
    // Escape from its header closes it, and focus is back on the button.
    await page.keyboard.press("Escape");
    await expect(guide(page)).toBeHidden();
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(item(page, "Sky ")).toBeVisible({ timeout: 20_000 });
    // Through the header's sections and Close, into the kit's first item.
    const focusedItem = () =>
      kit(page)
        .locator("body")
        .evaluate(body => {
          const active = body.ownerDocument.activeElement;
          return active?.classList.contains("nx-guide__item") === true
            ? (active.textContent ?? "")
            : null;
        });
    let reached: string | null = null;
    for (let step = 0; step < 12 && reached === null; step++) {
      await page.keyboard.press("Tab");
      reached = await focusedItem();
    }
    expect(reached).not.toBeNull();
    // Enter opens that item's editor in Design; Escape closes the editor,
    // then the guide.
    await page.keyboard.press("Enter");
    const editor = page.locator('[role="dialog"][data-state="open"]');
    await expect(editor).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(guide(page)).toBeHidden();

    await page
      .getByRole("region", { name: "Design panel" })
      .getByRole("button", { name: "More design actions" })
      .click();
    await page.getByRole("menuitem", { name: "Style guide" }).click();
    await expect(guide(page)).toBeVisible();
  });

  test("keeps Design's header and its own on one line at the editor's narrowest", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openGuide(page);
    const designHead = page
      .getByRole("region", { name: "Design panel" })
      .getByRole("heading", { name: "Design" })
      .locator("..");
    const guideHead = guide(page).locator("header");
    for (const head of [designHead, guideHead]) {
      const middles: number[] = [];
      for (const part of await head.locator(":scope > *").all()) {
        const box = await part.boundingBox();
        if (box !== null) middles.push(box.y + box.height / 2);
      }
      // Every part on one line: their middles within a few pixels.
      expect(middles.length).toBeGreaterThan(1);
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(6);
    }
    // The guide's sentence gives way, its whole text kept on hover.
    await expect(
      guideHead.getByText(/^Your whole kit, read-only/)
    ).toHaveAttribute(
      "title",
      "Your whole kit, read-only. Click anything to edit it in Design."
    );
  });

  for (const theme of ["light", "dark"] as const) {
    test(`passes the accessibility check, ${theme}`, async ({ page }) => {
      if (theme === "dark") {
        // The editor opened as the spec's set-up opens it, then in dark:
        // stored for every later load, which replaces the light one.
        await page.addInitScript(
          ([key, value]) => window.localStorage.setItem(key, value),
          [THEME_STORAGE_KEY, "dark"] as const
        );
        await page.reload();
        await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
          timeout: 30_000,
        });
      }
      // The theme the scan reads, asserted rather than assumed.
      const adminRoot = page.locator(".nextly-admin").first();
      if (theme === "dark") await expect(adminRoot).toHaveClass(/\bdark\b/);
      else await expect(adminRoot).not.toHaveClass(/\bdark\b/);
      await openGuide(page);
      await expectNoAxeViolations(page, { include: "[data-style-guide]" });
    });
  }

  test("a role that may only read the site's style opens it, and an item's editor is read-only", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const baseURL = test.info().project.use.baseURL ?? "";
    const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
      "read-pages",
      "update-pages",
      ...PAGE_EDITOR_PERMISSIONS,
      "read-components",
      "read-site-style",
    ]);
    try {
      const created = await page.request.post(
        "/admin/api/collections/pages/entries",
        {
          data: {
            title: "Style guide read-only",
            slug: `style-guide-read-only-${Date.now()}`,
            content: { formatVersion: 1, kind: "page", nodes: NODES },
          },
        }
      );
      expect(created.ok(), await created.text()).toBe(true);
      const pageId = ((await created.json()) as { item: { id: string } }).item
        .id;
      const view = await reader.context.newPage();
      await view.setViewportSize({ width: 1440, height: 900 });
      await gotoAdmin(
        view,
        `/collections/pages/${pageId}/builder?field=content`
      );
      await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 30_000,
      });
      await openGuide(view);
      await item(view, "Sky ").click();
      const editor = view.getByRole("dialog", { name: /^(Edit )?Sky$/ });
      await expect(editor).toBeVisible();
      // Its name and its light value at least, each read-only.
      const fields = editor.getByRole("textbox");
      await expect(fields.nth(1)).toBeVisible();
      for (const field of await fields.all()) {
        await expect(field).not.toBeEditable();
      }
    } finally {
      await reader.context.close();
    }
  });
});
