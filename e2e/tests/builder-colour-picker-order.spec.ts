/**
 * A block's colour picker in the browser, in a laptop-sized window:
 *
 * - "Custom color…" opened, the site's colours keep at least five rows in
 *   view, and the picker scrolls as a whole rather than squeezing them;
 * - "None (transparent)" on a Section's background draws no background on
 *   the canvas;
 * - three site colours applied are in "Recent" after a reload, and one
 *   applied from there is still the site colour;
 * - "Save as color" adds the colour searched for to the site and connects
 *   the field: the first Undo puts the field back and keeps the colour, the
 *   second removes the colour, and Redo brings both back in that order.
 *
 * The site's colours and the homepage are seeded, and the colours put back
 * afterwards.
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { clickBlock, openEditorWith, selection } from "./canvas/editor-driver";
import { canvasBlock } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";

/** Eight colours of the site's own, in two groups. */
const COLOURS = [
  ["color.sea", "Sea", "Brand", "#0e7490"],
  ["color.sand", "Sand", undefined, "#e9d8a6"],
  ["color.coral", "Coral", undefined, "#ee6c4d"],
  ["color.ink", "Ink", "Text and surfaces", "#1f2933"],
  ["color.paper", "Paper", undefined, "#fafaf7"],
  ["color.mist", "Mist", undefined, "#d9e2ec"],
  ["color.slate", "Slate", undefined, "#52606d"],
  ["color.night", "Night", undefined, "#102a43"],
].map(([name, label, group, light]) => ({
  name,
  label,
  kind: "color",
  ...(group === undefined ? {} : { group }),
  values: { light },
}));

const SECTION = "picker-section";
const HEADING = "picker-heading";
const TEXT = "picker-text";
const NODES = [
  {
    id: SECTION,
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true },
    styles: { base: { base: { backgroundColor: "#ffd166" } } },
    slots: {
      children: [
        {
          id: HEADING,
          type: "core/heading",
          version: 1,
          props: { text: "Colours", level: 2 },
        },
        {
          id: TEXT,
          type: "core/text",
          version: 1,
          props: { text: "Beside the colour picker" },
        },
      ],
    },
  },
];

interface StoredSet {
  tokens?: { name: string; label?: string; values: { light: string } }[];
}

async function storedTokens(api: APIRequestContext): Promise<StoredSet | null> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as StoredSet | null;
}

async function seedTokens(page: Page, tokens: unknown): Promise<void> {
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the colours: ${written.status()}`).toBe(true);
}

/** The labels of the site's own stored colours. */
async function storedLabels(api: APIRequestContext): Promise<string[]> {
  return ((await storedTokens(api))?.tokens ?? []).map(
    token => token.label ?? token.name
  );
}

/** Select a block and open one of its Style tab's sections. */
async function styleSection(
  page: Page,
  id: string,
  section: RegExp
): Promise<Locator> {
  await clickBlock(page, id);
  await expect.poll(() => selection(page)).toEqual([id]);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: "Style" }).click();
  const header = inspector.getByRole("button", { name: section });
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
  await expect(header).toHaveAttribute("aria-expanded", "true");
  return inspector;
}

const BACKGROUND = /^Background(\s?has changes)?$/;
const TEXT_SECTION = /^Text(\s?has changes)?$/;

/**
 * The Background section's colour field. Its row is named "Color", since
 * the section says what it colours, and the name goes on with where the
 * value comes from ("Color Set here").
 */
const backgroundField = (inspector: Locator): Locator =>
  inspector
    .getByRole("region", { name: BACKGROUND })
    .getByRole("textbox", { name: /^Color(\s|$)/ });

const picker = (page: Page): Locator =>
  page.locator('[data-slot="popover-content"].nx-style-inspector__picker');
const list = (page: Page): Locator =>
  page.getByRole("listbox", { name: "Site colors" });

/** The canvas's drawn background of a block. */
async function background(page: Page, id: string): Promise<string> {
  return canvasBlock(page, id)
    .first()
    .evaluate(element => getComputedStyle(element).backgroundColor);
}

async function seed(page: Page): Promise<void> {
  await seedTokens(page, { tokens: COLOURS });
  await countEveryPage(page.request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditorWith(page, NODES, SECTION);
}

test("with Custom color open, the site's colours keep five rows in view, and None draws no background", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page);
    const inspector = await styleSection(page, SECTION, BACKGROUND);
    await inspector
      .getByRole("button", { name: /^Color for Background color/ })
      .click();
    await page.getByRole("button", { name: "Custom color…" }).click();
    await expect(page.getByLabel("Hex colour")).toBeAttached();

    // The site's own colours (not "Not set" or "None") whose whole row is
    // inside both the window and the picker's own scrolling view.
    const visible = await picker(page).evaluate(popup => {
      const view = popup.getBoundingClientRect();
      const top = Math.max(view.top, 0);
      const bottom = Math.min(view.bottom, window.innerHeight);
      return [
        ...popup.querySelectorAll<HTMLElement>(
          '[role="group"] [role="option"]'
        ),
      ].filter(row => {
        const box = row.getBoundingClientRect();
        // Inside the list's own scroll too.
        const scroller = row.closest<HTMLElement>('[role="listbox"]');
        const within = scroller?.getBoundingClientRect() ?? view;
        return (
          box.height > 0 &&
          box.top >= Math.max(top, within.top) - 1 &&
          box.bottom <= Math.min(bottom, within.bottom) + 1
        );
      }).length;
    });
    expect(visible).toBeGreaterThanOrEqual(5);
    // Within the window, scrolling as a whole where it is too tall.
    const fits = await picker(page).evaluate(popup => {
      const box = popup.getBoundingClientRect();
      return {
        inside: box.top >= 0 && box.bottom <= window.innerHeight + 1,
        overflow: getComputedStyle(popup).overflowY,
      };
    });
    expect(fits.inside).toBe(true);
    expect(fits.overflow).toBe("auto");

    // None: the Section draws no background.
    await page.getByRole("button", { name: "Custom color…" }).click();
    await list(page)
      .getByRole("option", { name: "None (transparent)" })
      .click();
    await expect.poll(() => background(page, SECTION)).toBe("rgba(0, 0, 0, 0)");
    await expect(backgroundField(inspector)).toHaveValue("transparent");
  } finally {
    await seedTokens(page, before);
  }
});

test("site colours applied are in Recent after a reload, still connected", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page);
    // A fresh author's list, whatever an earlier run left on this browser.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.includes("recent-colours")) localStorage.removeItem(key);
      }
    });
    for (const [id, name] of [
      [HEADING, "Sea"],
      [TEXT, "Coral"],
      [HEADING, "Night"],
    ] as const) {
      const inspector = await styleSection(page, id, TEXT_SECTION);
      await inspector.getByRole("button", { name: /^Color for Color/ }).click();
      await list(page).getByRole("option", { name }).click();
      await expect(
        inspector.getByRole("button", { name: `Color for Color: ${name}` })
      ).toBeVisible();
    }

    await page.reload();
    await expect(canvasBlock(page, TEXT).first()).toBeVisible({
      timeout: 60_000,
    });
    const inspector = await styleSection(page, TEXT, TEXT_SECTION);
    await inspector.getByRole("button", { name: /^Color for Color/ }).click();
    const recent = page.getByRole("group", { name: "Recent" });
    await expect
      .poll(() =>
        recent
          .getByRole("button")
          .evaluateAll(swatches =>
            swatches.map(swatch => swatch.getAttribute("aria-label"))
          )
      )
      .toEqual(["Night", "Coral", "Sea"]);
    await recent.getByRole("button", { name: "Sea" }).click();
    // The site colour itself: the trigger names it.
    await expect(
      inspector.getByRole("button", { name: "Color for Color: Sea" })
    ).toBeVisible();
  } finally {
    await seedTokens(page, before);
  }
});

test("Save as color adds the colour and connects the field, and Undo takes them back one at a time", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const before = await storedTokens(page.request);
  try {
    await seed(page);
    const inspector = await styleSection(page, SECTION, BACKGROUND);
    await inspector
      .getByRole("button", { name: /^Color for Background color/ })
      .click();
    const search = page.getByRole("combobox", { name: "Search colors" });
    await search.fill("rgb(30 64 175)");
    await expect(list(page).getByRole("option").first()).toHaveText(
      "Use #1E40AF"
    );
    // Typing makes no colour.
    expect(await storedLabels(page.request)).not.toContain("#1E40AF");
    await list(page).getByRole("option", { name: "Save as color" }).click();

    const connected = inspector.getByRole("button", {
      name: "Color for Background color: #1E40AF",
    });
    await expect(connected).toBeVisible();
    await expect.poll(() => storedLabels(page.request)).toContain("#1E40AF");
    await expect.poll(() => background(page, SECTION)).toBe("rgb(30, 64, 175)");

    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const redo = page.getByRole("button", { name: "Redo", exact: true });
    // First Undo: the field is back as it was; the colour stays.
    await undo.click();
    await expect(backgroundField(inspector)).toHaveValue("#ffd166");
    expect(await storedLabels(page.request)).toContain("#1E40AF");
    // Second Undo: the colour is gone.
    await undo.click();
    await expect
      .poll(() => storedLabels(page.request))
      .not.toContain("#1E40AF");
    // Redo: the colour, then the field connected to it again.
    await redo.click();
    await expect.poll(() => storedLabels(page.request)).toContain("#1E40AF");
    await redo.click();
    await expect(connected).toBeVisible();
    await expect.poll(() => background(page, SECTION)).toBe("rgb(30, 64, 175)");
  } finally {
    await seedTokens(page, before);
  }
});
