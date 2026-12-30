/**
 * The translation queue: the Translations rail item and the old worklist
 * address open it, its filters say what is missing and what is out of date
 * with each one's count, and a run works through several texts with "Save and
 * next" and "Skip" — a text inside a repeater among them — by keyboard, at any
 * width, in both themes, with no error on the page.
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
 * The row of `title`'s text in `field`, by the name the list reads it by: the
 * document and the text's state, as the row shows them, then where the text is
 * ("Authors · Biography").
 */
function fieldButton(page: Page, title: string, field: string) {
  return page.getByRole("button", {
    name: new RegExp(`^${escaped(title)}, [^,]+, [^·]+ · ${escaped(field)}$`),
  });
}

/** A filter of the bar, by its name, with or without its count. */
function filterButton(page: Page, filter: string) {
  return page
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: new RegExp(`^${escaped(filter)}( |$)`) });
}

/**
 * A filter's count as the bar shows it ("9", or "500+" for a floor), or
 * undefined where it shows none.
 */
async function filterCount(
  page: Page,
  filter: string
): Promise<{ count: number; exact: boolean } | undefined> {
  const shown = await filterButton(page, filter)
    .locator('[class*="tabular-nums"]')
    .allInnerTexts();
  const parts = /^(\d+)(\+)?$/.exec(shown[0]?.trim() ?? "");
  return parts === null
    ? undefined
    : { count: Number(parts[1]), exact: parts[2] === undefined };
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
  await expect(page.getByRole("combobox", { name: "Language" })).toBeVisible();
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
 * The texts the queue lists, in its order, as each row names them
 * ("Queued author …, Missing, Authors · Biography").
 */
async function listedFields(page: Page): Promise<Listed[]> {
  const names = await page
    .getByRole("list", { name: "Translation work" })
    .getByRole("button", { name: / · / })
    .evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? "")
    );
  return names.flatMap(name => {
    const parts =
      /^(.+), (?:Missing|Out of date|May be out of date), [^·]+ · (.+)$/.exec(
        name
      );
    return parts === null
      ? []
      : [{ field: parts[2] ?? "", title: parts[1] ?? "" }];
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
    // answers per text now, and its questions are the queue's. It opens on
    // All.
    for (const filter of FILTERS) {
      await expect(filterButton(page, filter)).toBeVisible();
    }
    await expect(filterButton(page, "All")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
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

    // All, which the queue opens on: both, each named for why it is here.
    await expect(fieldButton(page, fresh.title, "Biography")).toBeVisible();
    await expect(fieldButton(page, moved.title, "Biography")).toBeVisible();
    await expect(list).toContainText("Missing");
    await expect(list).toContainText("Out of date");

    // Each filter's count, said with it. The site's texts are shared with
    // every other spec, so the numbers are read rather than assumed: all of
    // them counted, All is Missing and Out of date together, and each holds
    // at least this spec's own.
    const counts = {
      all: await filterCount(page, "All"),
      missing: await filterCount(page, "Missing"),
      outOfDate: await filterCount(page, "Out of date"),
    };
    expect(counts.all, "All shows its count").toBeDefined();
    expect(counts.missing, "Missing shows its count").toBeDefined();
    expect(counts.outOfDate, "Out of date shows its count").toBeDefined();
    expect(counts.missing?.count).toBeGreaterThanOrEqual(1);
    expect(counts.outOfDate?.count).toBeGreaterThanOrEqual(1);
    if (counts.all?.exact === true) {
      expect(counts.all.count).toBe(
        (counts.missing?.count ?? 0) + (counts.outOfDate?.count ?? 0)
      );
    }

    // Missing: the fresh author, and not the one whose work is its age.
    await filterButton(page, "Missing").click();
    await expect(filterButton(page, "Missing")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(fieldButton(page, fresh.title, "Biography")).toBeVisible();
    await expect(fieldButton(page, moved.title, "Biography")).toHaveCount(0);

    await filterButton(page, "Out of date").click();
    await expect(fieldButton(page, moved.title, "Biography")).toBeVisible();
    await expect(fieldButton(page, fresh.title, "Biography")).toHaveCount(0);
  });

  test("a run through three texts in Spanish saves two, skips one, and moves on", async ({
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
    // The run in the queue's order: the newest author first. The middle one
    // is skipped; the other two are saved.
    const [first, skipped, last] = [...authors].reverse();
    const formOf = (title: string) =>
      page.getByRole("form", { name: `${title}, Spanish translation` });

    await openQueue(page);

    // The first: saved, and the run moves on to what is listed after it.
    await selectField(page, first.title, "Biography");
    // The row being worked on is said as the current one.
    await expect(fieldButton(page, first.title, "Biography")).toHaveAttribute(
      "aria-current",
      "true"
    );
    const afterFirst = await listedAfter(page, first.title, "Biography");
    await formOf(first.title)
      .getByRole("textbox", { name: "Biography" })
      .fill("Primera biografía");
    await page.getByRole("button", { name: "Save and next" }).click();
    await expect(fieldButton(page, first.title, "Biography")).toHaveCount(0);
    await expect(formOf(afterFirst.title)).toBeVisible();
    expect((await storedIn(page, first.id, "es")).bio).toBe(
      "Primera biografía"
    );

    // The second: written in, then skipped. The run asks before it leaves
    // words unsaved; discarded, it moves on, nothing is saved, and the text
    // stays on the list, the run's to come back to.
    await selectField(page, skipped.title, "Biography");
    const afterSkipped = await listedAfter(page, skipped.title, "Biography");
    await formOf(skipped.title)
      .getByRole("textbox", { name: "Biography" })
      .fill("Borrador sin guardar");
    await page.getByRole("button", { name: "Skip" }).click();
    const ask = page.getByRole("alertdialog", {
      name: "Leave with unsaved changes?",
    });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Discard" }).click();
    await expect(formOf(afterSkipped.title)).toBeVisible();
    await expect(fieldButton(page, skipped.title, "Biography")).toHaveCount(1);
    expect((await storedIn(page, skipped.id, "es")).bio ?? null).toBeNull();

    // The third: saved, and off the list.
    await selectField(page, last.title, "Biography");
    await formOf(last.title)
      .getByRole("textbox", { name: "Biography" })
      .fill("Tercera biografía");
    await page.getByRole("button", { name: "Save and next" }).click();
    await expect(fieldButton(page, last.title, "Biography")).toHaveCount(0);
    expect((await storedIn(page, last.id, "es")).bio).toBe("Tercera biografía");

    // The skipped text is still listed once the saves are in.
    await expect(fieldButton(page, skipped.title, "Biography")).toHaveCount(1);
  });

  test("an item says where its text is, its field, its source and its current value, and opens the editor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const author = await createAuthor(page, {
      bio: "Written in English.",
      jobTitle: "Computer scientist",
    });
    await publishIn(page, author.id, "es", { bio: "Escrito antes." });
    await page.waitForTimeout(1100);
    await expectOk(
      await page.request.patch(`${AUTHORS}/${author.id}`, {
        data: {
          bio: "Written in English, then changed.",
          status: "published",
          _overwrite: true,
        },
      }),
      "moving the source"
    );

    await openQueue(page);
    await selectField(page, author.title, "Biography");
    const item = page.getByRole("form", {
      name: `${author.title}, Spanish translation`,
    });
    // Where it is and the field it is in, over the text.
    await expect(page.getByText(`Authors › ${author.title}`)).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Biography" })
    ).toBeVisible();
    // Its source beside the value it holds now, which is what is out of date.
    await expect(
      item.getByText("Written in English, then changed.")
    ).toBeVisible();
    await expect(item.getByRole("textbox", { name: "Biography" })).toHaveValue(
      "Escrito antes."
    );
    // The playground's fields give no note, so the column beside draws
    // nothing and takes no space.
    await expect(
      page.getByRole("complementary", { name: "About this field" })
    ).toHaveCount(0);

    // The document's translation page, in the language being written.
    await page.getByRole("link", { name: "Open in the editor" }).click();
    await expect(page).toHaveURL(
      url =>
        url.pathname ===
          `${ADMIN}/translations/collections/authors/${author.id}` &&
        url.searchParams.get("locale") === "es"
    );
  });

  test("a text inside a repeater is listed and written on its own", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const title = `Queued note ${uniqueTag()}`;
    const id = await createEntry(page.request, "translator-notes", {
      title,
      slides: [{ caption: "First slide", position: 1 }],
    });

    // Arabic: the notes' Spanish is read-only for everyone.
    await openQueue(page, "?locale=ar&state=missing");
    const caption = page.getByRole("button", {
      name: new RegExp(`^${escaped(title)}, Missing, [^·]+ · .*Caption$`),
    });
    for (let guard = 0; guard < 10; guard += 1) {
      await queueLoaded(page);
      if ((await caption.count()) > 0) break;
      const more = page.getByRole("button", { name: "Load more" });
      if ((await more.count()) === 0) break;
      await more.click();
      await expect(page.getByRole("button", { name: "Loading…" })).toHaveCount(
        0
      );
    }
    await caption.click();
    const item = page.getByRole("form", {
      name: `${title}, Arabic translation`,
    });
    await expect(item.getByText("First slide")).toBeVisible();
    await item.getByRole("textbox").fill("الشريحة الأولى");
    await page.getByRole("button", { name: "Save and next" }).click();
    await expect(caption).toHaveCount(0);
    const stored = await page.request.get(
      `/admin/api/collections/translator-notes/entries/${id}?locale=ar&fallback-locale=none`
    );
    await expectOk(stored, "reading the note in Arabic");
    const note = (await stored.json()) as {
      slides?: { caption?: string | null }[];
    };
    expect(note.slides?.[0]?.caption).toBe("الشريحة الأولى");
  });

  test("the old worklist address opens the queue", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The worklist's own filters, as a saved link would carry them.
    await gotoAdmin(page, `${QUEUE}?locale=es&state=not-translated`);
    await expect(page.getByRole("combobox", { name: "Language" })).toHaveText(
      /Spanish/
    );
    await expect(filterButton(page, "All")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await queueLoaded(page);
  });

  test("the queue and its item draw with no error on the page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors: string[] = [];
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", error => errors.push(error.message));
    const author = await createAuthor(page, { bio: "No errors here." });

    await openQueue(page);
    await queueLoaded(page);
    await selectField(page, author.title, "Biography");
    await expect(targetBox(page, "Biography")).toBeVisible();
    expect(errors, "errors on the queue").toEqual([]);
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
