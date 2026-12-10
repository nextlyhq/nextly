/**
 * The page builder's top bar draws the document's Languages button, the one
 * the entry editor's header draws, on a translated page, and nowhere else.
 *
 * - On a translated page of the playground as it ships (English the default,
 *   Spanish and Arabic): one Languages button, in the bar's start column after
 *   Undo and Redo. Its menu has a row for each language, in the site's order,
 *   with its state and what choosing it does: English is the row on screen,
 *   Spanish and Arabic say Translate to an administrator. "Publish other
 *   languages…" and "Manage languages…" sit below them.
 * - None on a page that is not translated, and none on a header & footer
 *   set's own bar.
 * - At 1280 px, the narrowest window the editor opens in, the button keeps
 *   its word and the bar's start column still fits. Narrower, the editor
 *   shows its "needs more width" notice in place of its bar, so no button is
 *   reached (at a phone's 390 px, for one).
 *
 * The translated page is a `builder-first-pages` entry: a localized e2e
 * fixture that opens in the builder and has drafts. Drafts matter here, since
 * "Publish other languages…" is offered only where the document has a
 * lifecycle to publish (`translated-pages`, the builder's other translated
 * fixture, has none). Its Spanish title is written and its Arabic is left
 * untouched, so the rows read two different states. The untranslated page is
 * one of the plugin's own `pages`, whose collection is not localized.
 *
 * Not covered here: the "Filter languages…" field shown past eight languages,
 * and a site with one language. The playground's configuration declares its
 * three languages, which locks them (the server refuses any change), and the
 * one-language site runs only its own `*-languages-unlocked` specs, on a
 * playground whose collections are all made untranslated. Both are held by the
 * component tests of `LanguagesButton`.
 *
 * Each test makes its own documents, named uniquely, so no lock is needed.
 *
 * @module tests/builder-languages-button.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasRoot } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { createPage, stamp, topBar } from "./support/builder-chrome";
import { test } from "./support/test";

test.describe.configure({ timeout: 180_000 });

const API = "/admin/api";
const TRANSLATED = `${API}/collections/builder-first-pages/entries`;

/**
 * The button's name: its word, then how many translations need work where
 * any do. The count is left open, since it is the model's to work out from
 * what the server says of each language.
 */
const LANGUAGES_NAME = /^Languages(, \d+ needs? attention)?$/;

async function ok(
  response: { ok(): boolean; status(): number; text(): Promise<string> },
  what: string
): Promise<void> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
}

/**
 * A draft translated page with its English and Spanish written and its Arabic
 * never started, and its id.
 */
async function translatedPage(page: Page): Promise<string> {
  const title = `Translated page ${stamp()}`;
  const created = await page.request.post(`${TRANSLATED}?locale=en`, {
    data: {
      title,
      sections: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "languages-heading",
            type: "core/heading",
            version: 1,
            props: { text: "The page in English", level: "h2" },
          },
        ],
      },
      status: "draft",
    },
  });
  await ok(
    created,
    "creating a translated page (is the builder-first-pages fixture registered for this run?)"
  );
  const id = String(
    ((await created.json()) as { item: { id: string } }).item.id
  );
  await ok(
    await page.request.patch(`${TRANSLATED}/${id}?locale=es`, {
      data: { title: `${title} (es)`, _overwrite: true },
    }),
    "writing the Spanish title"
  );
  return id;
}

/** Opens the builder on a translated page at a window size. */
async function openTranslated(
  page: Page,
  id: string,
  size: { width: number; height: number }
): Promise<void> {
  await page.setViewportSize(size);
  await gotoAdmin(
    page,
    `/collections/builder-first-pages/${id}/builder?field=sections`
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 90_000,
  });
}

/** The Languages button in the builder's bar. */
const languagesButton = (page: Page) =>
  topBar(page).getByRole("button", { name: LANGUAGES_NAME });

/** The bar's Undo, drawn in every editor's bar: what an absence is read beside. */
const undoButton = (page: Page) =>
  topBar(page).getByRole("button", { name: "Undo", exact: true });

/** Opens the menu, and the group of its language rows. */
async function openMenu(page: Page): Promise<Locator> {
  await languagesButton(page).click();
  const rows = page.getByRole("menu").getByRole("group", { name: "Languages" });
  await expect(rows).toBeVisible();
  return rows;
}

test("a translated page's bar draws one Languages button after undo and redo, its menu naming each language", async ({
  page,
}) => {
  const id = await translatedPage(page);
  await openTranslated(page, id, { width: 1440, height: 900 });

  // One button in the bar, and none elsewhere on screen: the entry editor's
  // header, which draws its own, is not drawn under the builder.
  const button = languagesButton(page);
  await expect(button).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: LANGUAGES_NAME })).toHaveCount(
    1
  );
  await expect(button).toHaveAccessibleName(LANGUAGES_NAME);
  // In the start column, after Redo, as the editor's header has it beside
  // its history.
  const start = topBar(page).locator('[data-topbar="start"]');
  await expect(start.getByRole("button", { name: LANGUAGES_NAME })).toHaveCount(
    1
  );
  expect(
    await start.evaluate(column => {
      const redo = column.querySelector('button[aria-label="Redo"]');
      const languages = column.querySelector('button[title="Languages"]');
      return (
        redo !== null &&
        languages !== null &&
        (redo.compareDocumentPosition(languages) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
      );
    }),
    "the Languages button follows Redo in the start column"
  ).toBe(true);
  // With room, the globe and the arrow both: the button is not reduced to
  // its icon.
  await expect(button.locator("svg")).toHaveCount(2);

  const rows = await openMenu(page);
  const languages = rows.getByRole("menuitem");
  await expect(languages).toHaveCount(3);
  // The language on screen is the default one, which the builder edits: it
  // says so and leads nowhere.
  await expect(languages.nth(0)).toHaveAccessibleName(
    /^English ?, default ?, Editing\b/,
    // A row waits, as the menu says, until it is known who holds the page.
    { timeout: 30_000 }
  );
  await expect(languages.nth(0)).toHaveAttribute("aria-current", "true");
  // Spanish was written in a page still in draft; Arabic was never started.
  // Each says Translate once the server has answered that an administrator
  // may change it.
  await expect(languages.nth(1)).toHaveAccessibleName(
    /^Spanish ?, Draft\b.* ?, Translate$/,
    { timeout: 30_000 }
  );
  await expect(languages.nth(1)).not.toHaveAttribute("aria-current", "true");
  await expect(languages.nth(2)).toHaveAccessibleName(
    /^Arabic ?, Not started ?, Translate$/,
    { timeout: 30_000 }
  );
  await expect(languages.nth(2)).not.toHaveAttribute("aria-current", "true");

  // Below the languages: publishing the others, which an administrator may
  // do on a page with drafts, and the site's languages, whose settings an
  // administrator may read.
  const menu = page.getByRole("menu");
  await expect(
    menu.getByRole("menuitem", { name: "Publish other languages…" })
  ).toBeVisible();
  await expect(
    menu.getByRole("menuitem", { name: "Manage languages…" })
  ).toBeVisible();
  // Three languages are shown at once: no filter.
  await expect(
    menu.getByRole("searchbox", { name: "Filter languages" })
  ).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("a page that is not translated draws no Languages button", async ({
  page,
}) => {
  // One of the plugin's own pages, whose collection is not localized.
  const { id } = await createPage(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 90_000,
  });

  // The start column is drawn, its history in it, where the button would sit.
  await expect(undoButton(page)).toBeVisible({ timeout: 30_000 });
  await expect(languagesButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: LANGUAGES_NAME })).toHaveCount(
    0
  );
});

test("a header & footer set's own bar draws no Languages button", async ({
  page,
}) => {
  // An empty set of this test's own, published and never the site default,
  // so no page reads it.
  const s = stamp();
  const created = await page.request.post(
    `${API}/collections/layouts/entries`,
    {
      data: {
        title: `Languages set ${s}`,
        slug: `languages-set-${s}`,
        areas: [],
        status: "published",
      },
    }
  );
  await ok(created, "creating the set");
  const set = ((await created.json()) as { item: { id: string } }).item.id;

  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/layouts/${set}/in-builder`);
  await expect(page).toHaveURL(/\/in-builder(\?|$)/);
  await expect(
    (await canvasRoot(page)).getByText("Page content goes here")
  ).toBeVisible({ timeout: 60_000 });

  // The set's own bar, with its name and history, where a page's would hold
  // the button.
  await expect(topBar(page).getByTestId("builder-set-title")).toHaveText(
    `Languages set ${s}`
  );
  await expect(undoButton(page)).toBeVisible();
  await expect(languagesButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: LANGUAGES_NAME })).toHaveCount(
    0
  );
});

test("at 1280 px, the narrowest window the editor opens in, the button keeps its word in a bar that fits; narrower, the editor and its button give way", async ({
  page,
}) => {
  const id = await translatedPage(page);
  await openTranslated(page, id, { width: 1280, height: 800 });

  const button = languagesButton(page);
  await expect(button).toBeVisible({ timeout: 30_000 });
  await expect(button).toHaveAttribute("title", "Languages");
  // Its word is drawn, and its arrow with it.
  const word = button.locator("span", { hasText: /^Languages$/ });
  await expect(word).toBeVisible();
  await expect(word).not.toHaveClass(/(^|\s)sr-only(\s|$)/);
  await expect(button.locator("svg")).toHaveCount(2);
  // The bar's start column, with the button in it, overflows neither itself
  // nor the window.
  expect(
    await topBar(page)
      .locator('[data-topbar="start"]')
      .evaluate(column => ({
        overflows: column.scrollWidth > column.clientWidth + 1,
        offWindow: column.getBoundingClientRect().right > window.innerWidth + 1,
      })),
    "the start column fits"
  ).toEqual({ overflows: false, offWindow: false });

  // It opens the menu, every language in it, inside the window.
  const rows = await openMenu(page);
  await expect(rows.getByRole("menuitem")).toHaveCount(3);
  const box = await page.getByRole("menu").boundingBox();
  if (box === null) throw new Error("[e2e] the menu is not laid out");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // At a phone's width the editor says it needs more width in place of its
  // bar, so no Languages button can be reached there.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("The page editor needs more width")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: LANGUAGES_NAME })).toHaveCount(
    0
  );
});
