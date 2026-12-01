/**
 * The site's screen sizes for fluid text in the browser: "Change range" in a
 * spacing's editor opens them beside it, and changing them makes every size
 * made fluid again across the new range, on the canvas too, and leaves a
 * fluid value written by hand, the built-in spacing's, as it is.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { openEditorWith } from "./canvas/editor-driver";
import { openDesignGroups } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const NODES = [
  {
    id: "fluid-text",
    type: "core/text",
    version: 1,
    props: { text: "A page beside the site's fluid range" },
  },
];
// 16px at 360px growing to 20px at 1280px, as "Fluid…" writes it.
const LEAD = "clamp(1rem, 0.9022rem + 0.4348vw, 1.25rem)";
// The same two sizes across 360px to 1440px.
const LEAD_WIDER = "clamp(1rem, 0.9167rem + 0.3704vw, 1.25rem)";
const STACK = "clamp(1rem, 0.875rem + 0.5vw, 1.25rem)";
// 8px at 360px growing to 16px at 1280px, and across 360px to 1440px.
const TIGHT = "clamp(0.5rem, 0.3043rem + 0.8696vw, 1rem)";
const TIGHT_WIDER = "clamp(0.5rem, 0.3333rem + 0.7407vw, 1rem)";

interface StoredSet {
  tokens?: { name: string; values: { light: string } }[];
  fluidRange?: { min: number; max: number };
}

async function stored(page: Page): Promise<StoredSet | null> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return (item.tokens ?? null) as StoredSet | null;
}

async function seed(page: Page, tokens: unknown): Promise<void> {
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the variables: ${written.status()}`).toBe(true);
}

/** Opens the editor on a fresh load, and the Design panel in it. */
async function openDesign(page: Page): Promise<Locator> {
  await openEditorWith(page, NODES, "fluid-text");
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

/** A Design tab, with every group in it open. */
async function openTab(panel: Locator, tab: RegExp): Promise<void> {
  const button = panel.getByRole("tab", { name: tab });
  await button.click();
  await expect(button).toHaveAttribute("aria-selected", "true");
  await openDesignGroups(panel);
}

/** The Type tab's "Screen sizes for fluid text". */
async function textTabRange(page: Page): Promise<Locator> {
  const panel = await openDesign(page);
  await openTab(panel, /^Text/);
  return panel
    .getByRole("region", { name: "Screen sizes for fluid text" })
    .getByRole("group", { name: "Screen sizes for fluid text" });
}

/** What a variable comes to on the canvas, read from the page's own sheet. */
async function onCanvas(page: Page, property: string): Promise<string> {
  const frame = page.frameLocator("iframe").first();
  return frame
    .locator("html")
    .evaluate(
      (root, name) => getComputedStyle(root).getPropertyValue(name).trim(),
      property
    );
}

const valueOf = (set: StoredSet | null, name: string) =>
  set?.tokens?.find(token => token.name === name)?.values.light;

test("Change range in a spacing's editor opens the screen sizes beside it, and remakes the sizes made fluid", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const before = await stored(page);
  try {
    await seed(page, {
      tokens: [
        {
          name: "font-size.lead",
          kind: "dimension",
          values: { light: LEAD },
          fluid: { small: 16, large: 20 },
        },
        { name: "line-height.lead", kind: "number", values: { light: "1.4" } },
        {
          name: "space.tight",
          kind: "dimension",
          values: { light: TIGHT },
          fluid: { small: 8, large: 16 },
        },
        // A hand-written fluid value, as the built-in spacing is.
        { name: "space.stack", kind: "dimension", values: { light: STACK } },
      ],
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    const panel = await openDesign(page);
    await openTab(panel, /^Spacing/);
    await panel.getByRole("button", { name: /^Tight, / }).click();
    const editor = page.locator('[data-slot="popover-content"][role="dialog"]');
    await expect(editor.first()).toBeVisible();
    await expect(
      editor.first().getByRole("radio", { name: "Fluid" })
    ).toHaveAttribute("aria-checked", "true");
    await editor.first().getByRole("button", { name: "Change range" }).click();

    const range = page.getByRole("dialog", {
      name: "Screen sizes for fluid text",
    });
    await expect(range).toBeVisible();
    // Beside the editor, not over it.
    const editorBox = await editor.first().boundingBox();
    const rangeBox = await range.boundingBox();
    expect(editorBox).not.toBeNull();
    expect(rangeBox).not.toBeNull();
    expect(rangeBox!.x).toBeGreaterThanOrEqual(
      editorBox!.x + editorBox!.width - 1
    );
    await expect(range.getByLabel("Starts growing at")).toHaveValue("360");
    const stops = range.getByLabel("Stops growing at");
    await stops.fill("1440");
    await stops.press("Enter");

    await expect
      .poll(async () => (await stored(page))?.fluidRange)
      .toEqual({ min: 360, max: 1440 });
    const after = await stored(page);
    expect(valueOf(after, "font-size.lead")).toBe(LEAD_WIDER);
    expect(valueOf(after, "space.tight")).toBe(TIGHT_WIDER);
    expect(valueOf(after, "space.stack")).toBe(STACK);
    // The canvas draws the size made again across the new range.
    await expect
      .poll(() => onCanvas(page, "--site-font-size-lead"))
      .toBe(LEAD_WIDER);

    // Opened again, the Type tab's box reads the stored range.
    const reopened = await textTabRange(page);
    await expect(reopened.getByLabel("Stops growing at")).toHaveValue("1440");
  } finally {
    await seed(page, before);
  }
});
