/**
 * The translation queue: the Translations rail item opens it, its filters say
 * what is missing and what is out of date, and a run works through several
 * fields with "Save and next" — by keyboard, at any width, in both themes.
 *
 * Takes the place of the old worklist spec, of which there was none: the
 * worklist page had no e2e of its own, so nothing is removed here — the page
 * itself is what went.
 *
 * Runs on the playground's authors, whose Biography is kept per language, on a
 * site of English (the default), Spanish and Arabic (written right to left);
 * and, for the one-language case, on the same site answered as one language.
 *
 * @module tests/translation-queue
 */
import { expect, type Page, type Route } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { ADMIN, gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { createEntry, expectOk } from "./support/runtime-collection";
import { ownSeat, test } from "./support/test";

const AUTHORS = "/admin/api/collections/authors/entries";
/** The queue's path under the admin, as `gotoAdmin` takes it. */
const QUEUE = "/translations";
const MAIN = "#nextly-main-content:visible";

/** The filters the queue offers, and the worklist's tabs, which are gone. */
const FILTERS = ["Missing", "Out of date", "All"] as const;
const GONE_TABS = ["Needs review", "Published", "Draft", "Translated"] as const;

/** An author of its own, in English, published. */
async function createAuthor(
  page: Page,
  data: Record<string, unknown> = {}
): Promise<{
  id: string;
  title: string;
}> {
  const title = `Queued author ${uniqueTag()}`;
  const id = await createEntry(page.request, "authors", {
    title,
    status: "published",
    ...data,
  });
  return { id, title };
}

/** Publishes an author's values in one language other than the default. */
async function publishIn(
  page: Page,
  id: string,
  language: string,
  data: Record<string, unknown>
): Promise<void> {
  await expectOk(
    await page.request.patch(`${AUTHORS}/${id}?locale=${language}`, {
      data: { ...data, status: "published", _overwrite: true },
    }),
    `publishing the author in ${language}`
  );
}

/** One language of an author as stored, with no other shown in its place. */
async function storedIn(
  page: Page,
  id: string,
  language: string
): Promise<Record<string, unknown>> {
  const read = await page.request.get(
    `${AUTHORS}/${id}?locale=${language}&fallback-locale=none&status=all`
  );
  await expectOk(read, `reading the author in ${language}`);
  return (await read.json()) as Record<string, unknown>;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The field button of `title`'s document, by the name the list reads it by:
 * the field and its state, as the button shows them, then the document.
 */
function fieldButton(page: Page, title: string, field: string) {
  return page.getByRole("button", {
    name: new RegExp(`^${escaped(field)}, [^,]+, ${escaped(title)}, in `),
  });
}

/**
 * Waits until the queue's list has answered: its fields are listed, or it
 * says there is nothing. Counting before then would find nothing at all.
 */
async function queueLoaded(page: Page): Promise<void> {
  await expect(
    page.getByRole("status", { name: "Loading the queue" })
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("list", { name: "Translation work" })
      .or(page.getByText(/^Nothing (is )?left|^Nothing was found/))
      .first()
  ).toBeVisible();
}

/** The target control of the open item, where words are written. */
function targetBox(page: Page, fieldLabel: string) {
  return page.getByRole("textbox", { name: fieldLabel });
}

/** Opens the queue, and waits until its filters are on screen. */
async function openQueue(
  page: Page,
  query = "?locale=es",
  theme: Theme = "light"
): Promise<void> {
  await gotoAdmin(page, `${QUEUE}${query}`, theme);
  await expect(page.getByText("Language", { exact: true })).toBeVisible();
}

/**
 * Selects a field of `title`, loading more pages while the answer has not
 * reached it: the playground's authors grow across a whole run, and a list
 * that stops at its first page must not fail a field that sits behind it.
 */
async function selectField(
  page: Page,
  title: string,
  field: string
): Promise<void> {
  for (let guard = 0; guard < 10; guard += 1) {
    await queueLoaded(page);
    const button = fieldButton(page, title, field);
    if ((await button.count()) > 0) {
      await button.click();
      return;
    }
    const more = page.getByRole("button", { name: "Load more" });
    if ((await more.count()) === 0) break;
    await more.click();
    // The button reads "Loading…" while the next page is on its way; looking
    // again before it is back would find neither the field nor Load more.
    await expect(page.getByRole("button", { name: "Loading…" })).toHaveCount(0);
  }
  throw new Error(`the queue never listed ${field} of ${title}`);
}

/** A queue item as the list names it: its field and its document's title. */
interface Listed {
  field: string;
  title: string;
}

/**
 * The fields the queue lists, in its order, as each button names them
 * ("Biography, missing, Queued author …, in Authors").
 */
async function listedFields(page: Page): Promise<Listed[]> {
  const names = await page
    .getByRole("list", { name: "Translation work" })
    .getByRole("button", { name: /, in / })
    .evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? "")
    );
  return names.flatMap(name => {
    const parts = /^(.+?), [^,]+, (.+), in [^,]+$/.exec(name);
    return parts === null
      ? []
      : [{ field: parts[1] ?? "", title: parts[2] ?? "" }];
  });
}

/**
 * The field the queue lists after `title`'s `field`: where Save and next
 * moves the run. Read from the list rather than assumed, as the queue lists
 * every document missing the language, the most recently updated first, and
 * another spec's document updated between this file's own lands between them.
 */
async function listedAfter(
  page: Page,
  title: string,
  field: string
): Promise<Listed> {
  const listed = await listedFields(page);
  const at = listed.findIndex(
    item => item.title === title && item.field === field
  );
  const next = listed[at + 1];
  if (at === -1 || next === undefined) {
    throw new Error(`[e2e] nothing is listed after ${field} of ${title}`);
  }
  return next;
}

test.describe("the translation queue", () => {
  ownSeat(1);

  test("the Translations rail item opens the queue, and the worklist is gone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/dashboard");
    await page.getByRole("link", { name: "Translations" }).click();
    await expect(page).toHaveURL(url => url.pathname === `${ADMIN}${QUEUE}`);

    // The queue's own filters, and not the worklist's five tabs: the page
    // answers per field now, and its questions are the queue's.
    for (const filter of FILTERS) {
      await expect(
        page.getByRole("button", { name: filter, exact: true })
      ).toBeVisible();
    }
    for (const gone of GONE_TABS) {
      await expect(
        page.getByRole("button", { name: gone, exact: true })
      ).toHaveCount(0);
    }
  });

  test("the filters say what is missing and what is out of date", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fresh = await createAuthor(page, { bio: "Never translated." });
    const moved = await createAuthor(page, { bio: "Translated once." });
    await publishIn(page, moved.id, "es", { bio: "Traducido una vez." });
    // A second later, so the Spanish is known to be behind.
    await page.waitForTimeout(1100);
    // Published, as its Spanish was: over a live language a save with no
    // status is held as a draft, and the live source would not have moved.
    await expectOk(
      await page.request.patch(`${AUTHORS}/${moved.id}`, {
        data: {
          bio: "Translated, then changed.",
          status: "published",
          _overwrite: true,
        },
      }),
      "moving the source"
    );

    await openQueue(page);
    const list = page.getByRole("list", { name: "Translation work" });

    // Missing: the fresh author, and not the one whose work is its age.
    await expect(fieldButton(page, fresh.title, "Biography")).toBeVisible();
    await expect(fieldButton(page, moved.title, "Biography")).toHaveCount(0);

    await page
      .getByRole("button", { name: "Out of date", exact: true })
      .click();
    await expect(fieldButton(page, moved.title, "Biography")).toBeVisible();
    await expect(fieldButton(page, fresh.title, "Biography")).toHaveCount(0);

    // All: both, each named for why it is here.
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(list).toContainText("Missing");
    await expect(fieldButton(page, moved.title, "Biography")).toBeVisible();
  });

  test("a run through three fields in Spanish saves each and moves on", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const authors: { id: string; title: string }[] = [];
    for (const bio of [
      "First author of the run.",
      "Second author of the run.",
      "Third author of the run.",
    ]) {
      // A second apart: the queue lists the most recently updated first, and
      // an update time kept to the second cannot order two made within one.
      if (authors.length > 0) await page.waitForTimeout(1100);
      authors.push(await createAuthor(page, { bio }));
    }
    // The run in the queue's order: the newest author first.
    const run = [...authors].reverse();

    await openQueue(page);
    // The three fresh biographies are the run; select its first by hand.
    await selectField(page, run[0].title, "Biography");

    const words = ["Primera", "Segunda", "Tercera"];
    // Whether the save before moved the run here by itself, which leaves the
    // keyboard in the field; at the first step it was selected by hand.
    let movedHere = false;
    for (const [index, author] of run.entries()) {
      // The item on screen is this author's Biography in Spanish, and the
      // list marks it as the selected one.
      const item = page.getByRole("form", {
        name: `${author.title}, Spanish translation`,
      });
      await expect(item, `the run is at ${author.title}`).toBeVisible();
      await expect(
        fieldButton(page, author.title, "Biography")
      ).toHaveAttribute("aria-pressed", "true");
      const box = item.getByRole("textbox", { name: "Biography" });
      if (movedHere) await expect(box).toBeFocused();
      const next =
        index < run.length - 1
          ? await listedAfter(page, author.title, "Biography")
          : undefined;
      await box.fill(`${words[index]} biografía`);
      await page.getByRole("button", { name: "Save and next" }).click();
      // The save took once its field has left the list.
      await expect(fieldButton(page, author.title, "Biography")).toHaveCount(0);
      // The save lands in the language alone, live at once (no drafts here).
      const stored = await storedIn(page, author.id, "es");
      expect(stored.bio).toBe(`${words[index]} biografía`);
      if (next === undefined) continue;
      // The run moved on to the field listed next. Another spec's document
      // updated between two of this run's authors is listed between them:
      // the run is shown to land there, and this run's next author is then
      // chosen by hand, so nothing of another spec's is written.
      await expect(
        page.getByRole("form", { name: `${next.title}, Spanish translation` })
      ).toBeVisible();
      const ours = run[index + 1];
      movedHere = next.title === ours?.title && next.field === "Biography";
      if (!movedHere && ours !== undefined) {
        await selectField(page, ours.title, "Biography");
      }
    }

    // The run is done with what it loaded: the saved fields are off the list.
    for (const author of authors) {
      await expect(fieldButton(page, author.title, "Biography")).toHaveCount(0);
    }
  });

  test("an Arabic field is written right to left", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const author = await createAuthor(page, { bio: "Right to left." });

    await openQueue(page, "?locale=ar");
    await selectField(page, author.title, "Biography");
    const box = targetBox(page, "Biography");
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute("lang", "ar");
    await expect(box).toHaveAttribute("dir", "rtl");
  });

  test("the run is walked by keyboard alone", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // A second apart, so the newer one is listed first on every database,
    // and Save and next moves on from it to the older one.
    const older = await createAuthor(page, { bio: "Keyboard second." });
    await page.waitForTimeout(1100);
    const newer = await createAuthor(page, { bio: "Keyboard first." });
    const formOf = (title: string) =>
      page.getByRole("form", { name: `${title}, Spanish translation` });

    await openQueue(page);
    await queueLoaded(page);
    const next = await listedAfter(page, newer.title, "Biography");
    // Into the newer author's field, then into its text.
    await fieldButton(page, newer.title, "Biography").focus();
    await page.keyboard.press("Enter");
    const box = formOf(newer.title).getByRole("textbox", { name: "Biography" });
    await expect(box).toBeFocused();
    await box.fill("Escrito a teclas");
    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Save and next" }).focus();
    await page.keyboard.press("Enter");
    // The saved field leaves the list, and the keyboard lands in the field
    // listed after it, which the run moved on to: the older author's, unless
    // another spec's document was updated between the two.
    await expect(fieldButton(page, newer.title, "Biography")).toHaveCount(0);
    await expect(
      formOf(next.title).getByRole("textbox", { name: next.field })
    ).toBeFocused();
    // The control: the older author is still listed, the run's to reach.
    await expect(fieldButton(page, older.title, "Biography")).toHaveCount(1);
    const stored = await storedIn(page, newer.id, "es");
    expect(stored.bio).toBe("Escrito a teclas");
  });

  for (const theme of ["light", "dark"] as const) {
    test(`the queue and its item read cleanly in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const author = await createAuthor(page, { bio: "Read cleanly." });
      await openQueue(page, "?locale=es", theme);
      await expectNoAxeViolations(page);
      await selectField(page, author.title, "Biography");
      await expect(targetBox(page, "Biography")).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }

  test("nothing falls off the screen at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const author = await createAuthor(page, { bio: "Phone width." });

    await openQueue(page);
    await selectField(page, author.title, "Biography");
    await expect(targetBox(page, "Biography")).toBeVisible();
    // The item stacks under the list, and nothing scrolls sideways.
    const main = page.locator(MAIN);
    const overflow = await main.evaluate(
      node => node.scrollWidth - node.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const save = page.getByRole("button", { name: "Save and next" });
    const box = await save.boundingBox();
    expect(box).not.toBeNull();
    await expect(save).toBeVisible();
  });
});

test.describe("the queue on a site with one language", () => {
  ownSeat(3);

  /** Cut every `locales` list in a JSON answer down to its first language. */
  function oneLanguage(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(oneLanguage);
    if (value && typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>).map(
        ([key, inner]) =>
          key === "locales" && Array.isArray(inner)
            ? [key, inner.slice(0, 1)]
            : [key, oneLanguage(inner)]
      );
      return Object.fromEntries(entries);
    }
    return value;
  }

  async function serveOneLanguage(route: Route): Promise<void> {
    try {
      const response = await route.fetch();
      const body = (await response.json()) as unknown;
      await route.fulfill({ response, json: oneLanguage(body) });
    } catch {
      // The page went away mid-request; nothing is left to answer.
    }
  }

  test("the rail item is gone, and the queue says there is no second language", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/dashboard");
    // With the site's three languages the rail offers the queue.
    await expect(
      page.getByRole("link", { name: "Translations" })
    ).toBeVisible();

    // The languages arrive with the startup request and with admin-meta; both
    // are answered from here as a one-language site would answer them.
    await page.route("**/admin/api/startup?**", serveOneLanguage);
    await page.route("**/admin/api/admin-meta**", serveOneLanguage);

    await gotoAdmin(page, "/dashboard");
    await expect(page.getByRole("link", { name: "Translations" })).toHaveCount(
      0
    );

    await gotoAdmin(page, QUEUE);
    await expect(page.getByText("No languages configured")).toBeVisible();
  });
});
