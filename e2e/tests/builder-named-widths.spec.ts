/**
 * The site's named widths, in the real editor and as a visitor's browser
 * lays them out.
 *
 * - With the two widths a new site starts with, Design › Spacing lists
 *   Content width, marked as the site default, then Reading width. A width
 *   added there by name joins them. That a new site stores both is held by
 *   the plugin's own integration test: here each test writes them, since the
 *   specs before it share the site and may leave it without.
 * - Reading width picked in a Text's Max width leaves it 720px wide and
 *   centered on a desktop, and narrower than the screen on a phone. The page
 *   measured is made of what the editor stored, so it is the pick itself
 *   that is judged.
 * - Picked in Width, it is kept in Max width, which the line under Width
 *   says.
 * - Picked in Width on a phone, for a Text a desktop holds at a Fixed width
 *   in a Row, it lets go of that hold too, so the Text fits the phone.
 *
 * @module tests/builder-named-widths.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  boxOf,
  clearSelection,
  clickBlock,
  pressSave,
  selection,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { publishDesignChanges } from "./support/design-changes";
import { openDesignGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { countEveryPage } from "./support/usage-count";

// The site's variables are changed and restored.
test.describe.configure({ lock: [LOCK.siteStyle], timeout: 240_000 });

const ENTRIES = "/admin/api/collections/pages/entries";
const PUBLISHED = "/admin/api/collections/block-pages/entries";
const SITE_STYLE = "/admin/api/singles/site-style";
const HOLDER = "00000000-0000-4000-8000-00000000f291";
const TEXT = "00000000-0000-4000-8000-00000000f292";
const READING = 720;

/** The two widths a new site starts with, as its record stores them. */
const WIDTHS: readonly StoredToken[] = [
  {
    name: "content.width",
    kind: "dimension",
    values: { light: "72rem" },
    purpose: "width",
  },
  {
    name: "content.reading-width",
    label: "Reading width",
    kind: "dimension",
    values: { light: `${READING}px` },
    purpose: "width",
  },
];

/** Long enough to fill any width here, so only its width holds it. */
const WORDS = "Words that fill a whole line and then go on to the next. "
  .repeat(12)
  .trim();

const uniqueSlug = (): string =>
  `named-width-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** The pages the running test made, deleted after it. */
const made: string[] = [];

/** Creates an entry, deleted after the test, and returns its id. */
async function create(
  request: APIRequestContext,
  entries: string,
  data: Record<string, unknown>
): Promise<string> {
  const created = await request.post(entries, { data });
  if (!created.ok()) {
    throw new Error(
      `creating a page failed: ${created.status()} ${await created.text()}`
    );
  }
  const id = ((await created.json()) as { item?: { id?: string } }).item?.id;
  if (typeof id !== "string") throw new Error("the new page has no id");
  made.push(`${entries}/${id}`);
  return id;
}

/** What holds the Text: a Section, or a Box laid out as a Row. */
const HOLDERS = {
  section: {
    type: "core/section",
    props: { as: "section", contained: true },
  },
  row: {
    type: "core/box",
    props: { as: "div" },
    styles: { base: { base: { display: "flex", flexDirection: "row" } } },
  },
} as const;

/** A draft page holding one Section, or one Row, with a long Text in it. */
function createPage(
  request: APIRequestContext,
  holder: keyof typeof HOLDERS = "section"
): Promise<string> {
  const slug = uniqueSlug();
  return create(request, ENTRIES, {
    title: slug,
    slug,
    status: "draft",
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: HOLDER,
          version: 1,
          ...HOLDERS[holder],
          slots: {
            children: [
              {
                id: TEXT,
                type: "core/text",
                version: 1,
                props: { text: WORDS },
              },
            ],
          },
        },
      ],
    },
  });
}

/** One of the site's stored variables. */
interface StoredToken {
  name: string;
  label?: string;
  kind: string;
  values: { light: string };
  purpose?: string;
}

/** The site's variables section, as its record holds it. */
type StoredTokens = { tokens?: StoredToken[] } | null;

async function storedTokens(page: Page): Promise<StoredTokens> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return (item.tokens ?? null) as StoredTokens;
}

async function writeTokens(page: Page, tokens: StoredTokens): Promise<void> {
  // Dropping a variable is refused until every page is counted.
  await countEveryPage(page.request);
  const written = await page.request.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(
    written.ok(),
    `writing the variables: ${written.status()} ${await written.text()}`
  ).toBe(true);
}

/**
 * The site's variables as the running test found them, put back after it.
 *
 * In an after hook rather than a `finally`: Playwright gives its hooks a
 * budget of their own, so a test that spends its whole timeout still puts
 * them back for the specs after it.
 */
let found: { tokens: StoredTokens } | null = null;

test.beforeEach(async ({ page }) => {
  const tokens = await storedTokens(page);
  found = { tokens };
  await writeTokens(page, {
    ...tokens,
    tokens: [
      ...WIDTHS,
      ...(tokens?.tokens ?? []).filter(
        token => token.purpose !== "width" && !token.name.startsWith("content.")
      ),
    ],
  });
  // A design edit reaches published pages, which two tests measure, only
  // once it is published.
  await publishDesignChanges(page.request);
});

test.afterEach(async ({ page }) => {
  // The pages first: a variable a page still uses cannot be removed.
  for (const entry of made.splice(0)) await page.request.delete(entry);
  if (found === null) return;
  const { tokens } = found;
  found = null;
  await writeTokens(page, tokens);
});

/** What the editor stored for the Text. */
async function storedText(
  page: Page,
  id: string
): Promise<{
  content: unknown;
  styles: Record<string, unknown>;
  phone: Record<string, unknown>;
}> {
  // A page never published, so read as a draft.
  const response = await page.request.get(
    `${ENTRIES}/${id}?draft=true&status=all`
  );
  expect(response.ok(), `reading the page: ${response.status()}`).toBe(true);
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as {
    content: {
      nodes: {
        slots: {
          children: {
            styles?: {
              base?: Partial<
                Record<"base" | "mobile", Record<string, unknown>>
              >;
            };
          }[];
        };
      }[];
    };
  };
  const text = item.content.nodes[0]?.slots.children[0];
  return {
    content: item.content,
    styles: text?.styles?.base?.base ?? {},
    phone: text?.styles?.base?.mobile ?? {},
  };
}

/** Opens the page in the builder with its Text's Style tab shown. */
async function openText(page: Page, id: string): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  return selectText(page);
}

/**
 * Selects the Text on the canvas and shows its width's sections. Pressed at
 * its start where it is wider than the canvas, since its end is out of view.
 */
async function selectText(
  page: Page,
  press: "start" | "end" = "end"
): Promise<Locator> {
  if (press === "end") {
    await clickBlock(page, TEXT);
  } else {
    const { x, y, height } = await boxOf(page, TEXT);
    await page.mouse.click(x + 40, y + height / 2);
  }
  await expect.poll(() => selection(page)).toEqual([TEXT]);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: /^Style/ }).click();
  for (const key of ["inside-parent", "size"]) {
    const header = inspector.locator(
      `[data-section="${key}"] [data-slot="accordion-trigger"]`
    );
    if ((await header.getAttribute("aria-expanded")) !== "true") {
      await header.click();
    }
  }
  return inspector;
}

/** Picks Reading width from a field's list of the site's widths. */
async function pickReadingWidth(page: Page, field: Locator): Promise<void> {
  await field.getByRole("button", { name: /^Saved widths: \d+$/ }).click();
  await page.getByRole("option", { name: /^Reading width/ }).click();
}

/** Where the Text is on a published page, beside its window's width. */
async function measured(
  page: Page,
  slug: string,
  viewport: { width: number; height: number }
): Promise<{ left: number; right: number; width: number; page: number }> {
  await page.setViewportSize(viewport);
  const response = await page.goto(`/blocks/${slug}`);
  expect(response?.status()).toBe(200);
  return page.getByText(WORDS, { exact: true }).evaluate(node => {
    const { left, right, width } = node.getBoundingClientRect();
    return { left, right, width, page: document.documentElement.clientWidth };
  });
}

test("Design › Spacing lists Content width as the site default, then Reading width, and adds a width by name", async ({
  page,
}) => {
  const id = await createPage(page.request);
  await openText(page, id);

  const panel = page.getByRole("region", { name: "Design panel" });
  if (!(await panel.isVisible())) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  await panel.getByRole("tab", { name: /^Spacing/ }).click();
  await openDesignGroup(panel, "Widths");
  const widths = panel.getByRole("region", { name: "Widths" });
  const names = widths.locator(".nx-vars__row .nx-vars__name");
  await expect(names).toHaveText(["Content width", "Reading width"]);
  await expect(
    widths.getByRole("button", { name: /^Content width, site default,/ })
  ).toBeVisible();

  await widths.getByRole("button", { name: "Add width" }).click();
  const form = page.getByRole("dialog", { name: "New width" });
  await form.getByLabel("Name", { exact: true }).fill("Wide");
  // The field, beside the Fixed or Fluid choice of the same name.
  await form.getByRole("textbox", { name: "Value", exact: true }).fill("1400");
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === SITE_STYLE &&
      response.request().method() !== "GET"
  );
  await form.getByRole("button", { name: "Add width", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(names).toHaveText(["Content width", "Reading width", "Wide"]);
  expect(
    (await storedTokens(page))?.tokens?.find(token => token.label === "Wide")
  ).toMatchObject({ values: { light: "1400px" }, purpose: "width" });
});

test("a Text given Reading width is 720px and centered on a desktop, and fits a phone", async ({
  page,
}) => {
  const id = await createPage(page.request);
  const inspector = await openText(page, id);
  await pickReadingWidth(
    page,
    inspector.locator('[data-section="size"] [data-property="maxWidth"]')
  );
  await expect(inspector.locator("[data-named-width]")).toHaveText(
    "No wider than Reading width, set in Max width."
  );
  await pressSave(page);
  await expect
    .poll(async () => (await storedText(page, id)).styles.maxWidth)
    .toEqual({ $token: "content.reading-width" });

  // The page the editor stored, as a visitor gets it.
  const slug = uniqueSlug();
  await create(page.request, PUBLISHED, {
    title: slug,
    slug,
    status: "published",
    content: (await storedText(page, id)).content,
  });
  const desktop = await measured(page, slug, { width: 1440, height: 900 });
  expect(desktop.width).toBeCloseTo(READING, 0);
  // The same room at each side.
  expect(desktop.left).toBeCloseTo(desktop.page - desktop.right, 0);
  expect(desktop.left).toBeGreaterThan(100);

  const phone = await measured(page, slug, { width: 390, height: 844 });
  expect(phone.width).toBeLessThan(phone.page);
  expect(phone.left).toBeGreaterThanOrEqual(0);
  expect(phone.right).toBeLessThanOrEqual(phone.page);
  // It fills the room it has there, rather than shrinking to a word.
  expect(phone.width).toBeGreaterThan(phone.page * 0.8);
});

test("Reading width picked in Width is kept in Max width, and one Undo takes it back", async ({
  page,
}) => {
  const id = await createPage(page.request);
  const inspector = await openText(page, id);
  const place = inspector.locator('[data-control="inside-parent"]');
  await place
    .getByRole("radiogroup", { name: "Width", exact: true })
    .getByRole("radio", { name: "Fixed", exact: true })
    .click();
  await pickReadingWidth(page, place.locator('[data-property="width"]'));

  const line = inspector.locator("[data-named-width]");
  await expect(line).toHaveText(
    "No wider than Reading width, set in Max width."
  );
  await expect(
    inspector.locator('[data-section="size"] [data-property="maxWidth"]')
  ).toContainText("Reading width");
  // The field picked in is gone, and the keyboard is still in the editor.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName))
    .not.toBe("BODY");

  await page.getByRole("button", { name: /^Undo/ }).first().click();
  await expect(line).toHaveCount(0);
});

test("Reading width picked in Width on a phone fits it, though a desktop holds the Text at a Fixed width in a Row", async ({
  page,
}) => {
  const id = await createPage(page.request, "row");
  const inspector = await openText(page, id);
  const place = inspector.locator('[data-control="inside-parent"]');
  await place
    .getByRole("radiogroup", { name: "Width", exact: true })
    .getByRole("radio", { name: "Fixed", exact: true })
    .click();
  const size = place.locator('[data-property="width"] input');
  await size.fill("900px");
  await size.press("Enter");

  await page
    .getByRole("radiogroup", { name: "Device" })
    .getByRole("radio", { name: /^Mobile/ })
    .click();
  await clearSelection(page);
  await selectText(page, "start");
  await pickReadingWidth(page, place.locator('[data-property="width"]'));
  await pressSave(page);
  await expect
    .poll(async () => (await storedText(page, id)).phone)
    .toMatchObject({
      maxWidth: { $token: "content.reading-width" },
      width: "auto",
      flexShrink: 1,
    });
  const stored = await storedText(page, id);
  expect(stored.styles).toMatchObject({ width: "900px", flexShrink: 0 });

  const slug = uniqueSlug();
  await create(page.request, PUBLISHED, {
    title: slug,
    slug,
    status: "published",
    content: stored.content,
  });
  const desktop = await measured(page, slug, { width: 1440, height: 900 });
  expect(desktop.width).toBeCloseTo(900, 0);

  const phone = await measured(page, slug, { width: 390, height: 844 });
  expect(phone.width).toBeLessThanOrEqual(phone.page);
  expect(phone.left).toBeGreaterThanOrEqual(0);
  expect(phone.right).toBeLessThanOrEqual(phone.page);
  expect(phone.width).toBeGreaterThan(phone.page * 0.8);
  // Only the hold let go makes it fit: with the desktop's still in force the
  // same Text is the whole Reading width, past the edge of the phone.
  const held = await page.getByText(WORDS, { exact: true }).evaluate(node => {
    (node as HTMLElement).style.setProperty("flex-shrink", "0", "important");
    return node.getBoundingClientRect().width;
  });
  expect(held).toBeCloseTo(READING, 0);
});
