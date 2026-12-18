/**
 * Two words in a Text given a colour from the text toolbar, in the real
 * editor: one of the site's colours, which the published words follow when
 * the site changes it; and a colour of their own, which is offered only while
 * the site's Settings allow it, and which no later change takes from them.
 *
 * Each test makes its own page. The site's colours are added to and put back,
 * which the lock is for. The setting for custom colours is this spec's alone.
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-word-colours.spec
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { editorSelectionText } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { publishDesignChanges } from "./support/design-changes";
import { LOCK } from "./support/locks";
import { openSiteSettings } from "./support/settings-doors";
import { test } from "./support/test";
import { countEveryPage, writeHeaders } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.siteStyle], timeout: 240_000 });

const ENTRIES = "/admin/api/collections/pages/entries";
const SITE_STYLE = "/admin/api/singles/site-style";
const SETTINGS =
  "/admin/api/plugins/@nextlyhq/plugin-page-builder/site/settings/word-colours";

const TEXT = "00000000-0000-4000-8000-00000000c898";
const WORDS = "Business Growth";
const AFTER = " to the next level";
const SENTENCE = `Take your ${WORDS}${AFTER}`;

/** The site's colour the words are given, as it is and as it is changed to. */
const CAMPAIGN = { label: "Campaign", name: "color.word-campaign" };
/** The CSS variable the site's styles define it as, which the words name. */
const CAMPAIGN_VARIABLE = "--site-color-word-campaign";
const RED = { value: "#b00020", drawn: "rgb(176, 0, 32)" };
const GREEN = { value: "#0a5c36", drawn: "rgb(10, 92, 54)" };
/** A colour that is none of the site's. */
const OWN = { value: "#00aaff", drawn: "rgb(0, 170, 255)" };

/** A stored variable: its name, and whatever else the site keeps with it. */
interface Token {
  name: string;
  [key: string]: unknown;
}

interface TokenSet {
  tokens?: Token[];
  [key: string]: unknown;
}

async function storedTokens(api: APIRequestContext): Promise<TokenSet | null> {
  const read = await api.get(SITE_STYLE);
  expect(read.ok(), `reading the site style: ${read.status()}`).toBe(true);
  const body = (await read.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  const raw = item.tokens ?? null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as TokenSet | null;
}

async function writeTokens(
  api: APIRequestContext,
  tokens: TokenSet | null
): Promise<void> {
  const written = await api.patch(SITE_STYLE, {
    data: { tokens, _overwrite: true },
  });
  expect(written.ok(), `writing the colors: ${await written.text()}`).toBe(
    true
  );
  // A change of the site's design waits for Publish, as a Design edit does.
  await publishDesignChanges(api);
}

/** The site's own variables with Campaign beside them, in `value`. */
const withCampaign = (found: TokenSet | null, value: string): TokenSet => ({
  ...found,
  tokens: [
    ...(found?.tokens ?? []),
    { ...CAMPAIGN, kind: "color", values: { light: value } },
  ],
});

/** Say whether words may take a colour that is not the site's. */
async function allowCustomColours(
  api: APIRequestContext,
  customWordColours: boolean
): Promise<void> {
  const saved = await api.put(SETTINGS, {
    headers: await writeHeaders(api),
    data: { customWordColours },
  });
  expect(saved.ok(), `saving the setting: ${await saved.text()}`).toBe(true);
}

/** What the site's variables were, put back after each test. */
let found: { tokens: TokenSet | null } | null = null;
/** The page the test made, removed first: it uses the colour put back. */
let made: string | null = null;

test.beforeEach(async ({ page }) => {
  found = { tokens: await storedTokens(page.request) };
  await writeTokens(page.request, withCampaign(found.tokens, RED.value));
  await allowCustomColours(page.request, false);
});

test.afterEach(async ({ page }) => {
  await allowCustomColours(page.request, false);
  if (made !== null) {
    const removed = await page.request.delete(`${ENTRIES}/${made}`);
    expect(removed.ok(), `removing the page: ${removed.status()}`).toBe(true);
    made = null;
  }
  if (found === null) return;
  const { tokens } = found;
  found = null;
  // A colour goes only once the site has counted that no page uses it.
  await countEveryPage(page.request);
  await writeTokens(page.request, tokens);
});

/** A published page of one Text, with no header or footer. */
async function createPage(
  page: Page
): Promise<{ id: string; address: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `word-colors-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Word colors ${stamp}`,
      slug,
      status: "published",
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: TEXT,
            type: "core/text",
            version: 1,
            props: { text: SENTENCE },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = ((await created.json()) as { item: { id: string } }).item;
  made = id;
  return { id, address: `/${slug}` };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(canvasBlock(page, TEXT)).toBeVisible({ timeout: 60_000 });
}

/** The two words, as whatever draws the Text draws them. */
const wordsIn = (text: Page | Locator): Locator =>
  text.getByText(WORDS, { exact: true });

/** Enter the Text on the canvas and select the two words in it. */
async function selectWords(page: Page): Promise<Locator> {
  const text = canvasBlock(page, TEXT);
  await text.click();
  await expect(
    page.getByRole("toolbar", { name: "Block actions" })
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(text).toHaveAttribute("contenteditable", "true", {
    timeout: 60_000,
  });
  await page.keyboard.press("End");
  for (let i = 0; i < AFTER.length; i++) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < WORDS.length; i++)
    await page.keyboard.press("Shift+ArrowLeft");
  // The editor's own selection: what the toolbar's buttons act on.
  await expect.poll(() => editorSelectionText(text)).toBe(WORDS);
  return text;
}

/** Open the text toolbar's colours for the selected words, or their highlights. */
async function openColours(
  page: Page,
  name: "Text color" | "Highlight" = "Text color"
): Promise<Locator> {
  const bar = page.getByRole("toolbar", { name: "Text formatting" });
  await bar.getByRole("button", { name }).click();
  // In the toolbar, in its buttons' place.
  const choices = bar.getByRole("group", { name });
  // The list itself, so what is not offered is missing from a drawn list.
  await expect(
    choices.getByRole("option", { name: CAMPAIGN.label })
  ).toBeVisible();
  return choices;
}

const customColour = (choices: Locator): Locator =>
  choices.getByRole("button", { name: "Custom color…" });

/** The page's own write, answered. */
function pageWrite(page: Page, id: string) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith(`/entries/${id}`) &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

/** Finish the words' edit, then save the page and publish it. */
async function publish(page: Page, id: string): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(canvasBlock(page, TEXT)).not.toHaveAttribute("contenteditable");
  for (const name of ["Save", "Publish changes"]) {
    const written = pageWrite(page, id);
    await page.getByRole("button", { name, exact: true }).click();
    await written;
  }
}

/** The page as it is open: the two words in `colour`, the rest in the Text's own. */
async function expectDrawn(page: Page, colour: string): Promise<void> {
  await expect(wordsIn(page)).toHaveCSS("color", colour);
  const sentence = page.locator("p", { hasText: SENTENCE });
  await expect(sentence).toHaveText(SENTENCE);
  await expect(sentence).not.toHaveCSS("color", colour);
}

/** The published page, on its first visit: the two words in their own `colour`. */
async function expectPublished(
  page: Page,
  address: string,
  colour: string
): Promise<void> {
  await page.goto(address);
  await expectDrawn(page, colour);
}

/**
 * The published page: the two words name the site's colour, for themselves and
 * for their highlight, on the first visit, and are drawn in it as `colour`.
 *
 * A page built ahead of time can hold the site's styles from build time, so a
 * colour added later may be missing from them until the next load. Only when it
 * is missing is the page loaded once more; a wrong colour fails at once. Remove
 * the reload once such a page takes the site's new styles on the first visit.
 */
async function expectPublishedInSiteColour(
  page: Page,
  address: string,
  colour: string
): Promise<void> {
  await page.goto(address);
  const words = wordsIn(page);
  const named = `:\\s*var\\(${CAMPAIGN_VARIABLE}\\)`;
  await expect(words).toHaveAttribute(
    "style",
    new RegExp(`(^|;)\\s*color${named}`)
  );
  await expect(words).toHaveAttribute(
    "style",
    new RegExp(`(^|;)\\s*background-color${named}`)
  );
  const defined = await words.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name).trim(),
    CAMPAIGN_VARIABLE
  );
  if (defined === "") await page.reload();
  await expectDrawn(page, colour);
  await expect(words).toHaveCSS("background-color", colour);
}

test("two words in a Text take one of the site's colors, and follow it when the site changes it", async ({
  page,
}) => {
  const { id, address } = await createPage(page);
  // Visited once, so a kept copy of the page exists that neither the publish
  // nor the colour's change may leave standing.
  await page.goto(address);
  await expect(page.getByText(SENTENCE)).toBeVisible();

  await openBuilder(page, id);
  const text = await selectWords(page);
  const choices = await openColours(page);
  await choices.getByRole("option", { name: CAMPAIGN.label }).click();
  await expect(choices).toBeHidden();
  // Drawn in the colour while the words are still being edited.
  await expect(wordsIn(text)).toHaveCSS("color", RED.drawn);

  // Still selected after the first pick, so a second one is on the same words.
  await expect.poll(() => editorSelectionText(text)).toBe(WORDS);
  const highlights = await openColours(page, "Highlight");
  await highlights.getByRole("option", { name: CAMPAIGN.label }).click();
  await expect(highlights).toBeHidden();
  await expect(wordsIn(text)).toHaveCSS("background-color", RED.drawn);
  await expect(wordsIn(text)).toHaveCSS("color", RED.drawn);
  await publish(page, id);
  await expect(wordsIn(text)).toHaveCSS("color", RED.drawn);
  await expectPublishedInSiteColour(page, address, RED.drawn);

  await writeTokens(
    page.request,
    withCampaign(found?.tokens ?? null, GREEN.value)
  );
  await expectPublishedInSiteColour(page, address, GREEN.drawn);
});

test("a custom color is offered only while Settings allow it, and the words given one keep it", async ({
  page,
}) => {
  const { id, address } = await createPage(page);
  await openBuilder(page, id);
  await selectWords(page);

  // Off: the site's colours are listed, and no other way to a colour.
  const choices = await openColours(page);
  await expect(customColour(choices)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(choices).toBeHidden();
  await page.keyboard.press("Escape");

  // Turned on in Settings, from the editor already open.
  const settings = await openSiteSettings(page, "General");
  const allow = settings.getByRole("switch", {
    name: "Custom colors for words",
  });
  await expect(allow).not.toBeChecked();
  await allow.click();
  const saved = page.waitForResponse(
    response =>
      new URL(response.url()).pathname.endsWith(
        "/site/settings/word-colours"
      ) &&
      response.request().method() === "PUT" &&
      response.ok()
  );
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await saved;
  // Escape closes nothing while the save is still being taken in.
  await expect(allow).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // On: offered in the same editor, with no reload.
  const text = await selectWords(page);
  await openColours(page);
  await customColour(choices).click();
  const hex = choices.getByLabel("Hex colour");
  await hex.fill(OWN.value);
  await hex.press("Enter");
  await choices.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(choices).toBeHidden();
  await expect(wordsIn(text)).toHaveCSS("color", OWN.drawn);
  await publish(page, id);
  await expectPublished(page, address, OWN.drawn);

  // Off again, with the site's colour changed too: no longer offered, and the
  // words are as they were, in the editor and on the page.
  await allowCustomColours(page.request, false);
  await writeTokens(
    page.request,
    withCampaign(found?.tokens ?? null, GREEN.value)
  );
  await expectPublished(page, address, OWN.drawn);
  await openBuilder(page, id);
  await expect(wordsIn(canvasBlock(page, TEXT))).toHaveCSS("color", OWN.drawn);
  await selectWords(page);
  await openColours(page);
  await expect(customColour(choices)).toHaveCount(0);
});
