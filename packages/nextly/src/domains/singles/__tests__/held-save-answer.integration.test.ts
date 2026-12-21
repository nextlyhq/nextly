/**
 * What a save held as a pending change answers with, for a Single and for an entry.
 *
 * An editor takes the answer of its save as what it holds from then on, so the answer has to be
 * the document as just saved: the pending values, the text inside a repeater's rows included. The
 * plausible broken implementation answers with the live row, which holds a repeater's rows with
 * their numbers and checkboxes and, on per-language storage, none of their text.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  checkbox,
  defineCollection,
  defineSingle,
  number,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

const SLUG = "offers";
const TRUSTED = { overrideAccess: true } as const;

const fields = () => [
  text({ name: "title" }),
  text({ name: "intro" }),
  text({ name: "metaTitle" }),
  text({ name: "author", localized: false }),
  number({ name: "seats" }),
  repeater({
    name: "items",
    fields: [
      text({ name: "heading" }),
      number({ name: "price" }),
      checkbox({ name: "featured" }),
    ],
  }),
];

const row = (id: string, heading: string, price: number) => ({
  id,
  heading,
  price,
  featured: true,
});

const LIVE = {
  title: "Live",
  intro: "Live intro",
  metaTitle: "Live title",
  author: "Bea",
  seats: 1,
  items: [row("r1", "Live one", 10), row("r2", "Live two", 20)],
};
const HELD = {
  title: "Held",
  intro: "Held intro",
  metaTitle: "Held title",
  author: "Ada",
  seats: 2,
  items: [row("r1", "Held one", 11), row("r2", "Held two", 21)],
};

/**
 * Which text an answer's rows hold: the one just saved, the published one, as a whole live
 * document would, or none, as the main row alone would.
 */
function rowTexts(answered: Doc, saved: Doc): string[] {
  const of = (doc: Doc) => doc.items as { id: string; heading?: unknown }[];
  return of(answered).map(({ id, heading }) => {
    const inRow = (doc: Doc) => of(doc).find(each => each.id === id)?.heading;
    if (heading === undefined || heading === null || heading === "") {
      return "none";
    }
    if (heading === inRow(saved)) return "as saved";
    return heading === inRow(LIVE) ? "published" : String(heading);
  });
}

/** One kind of document, driven by the calls its editor makes. */
interface Door {
  save: (data: Doc) => Promise<Doc>;
  /** The editor's own read: the pending change, with nothing filled from another language. */
  edited: () => Promise<Doc>;
  live: () => Promise<Doc>;
}

async function singleDoor(t: TestNextly): Promise<Door> {
  const singles = t.getService("singleEntryService");
  const answer = (result: { success: boolean; data?: unknown }): Doc => {
    expect(result.success).toBe(true);
    return result.data as Doc;
  };
  return {
    save: async data =>
      answer(
        await singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { ...TRUSTED, locale: "en" }
        )
      ),
    edited: async () =>
      answer(
        await singles.get(SLUG, {
          ...TRUSTED,
          locale: "en",
          fallbackLocale: false,
          status: "all",
          includeWorkingDraft: true,
        })
      ),
    live: async () =>
      answer(
        await singles.get(SLUG, {
          ...TRUSTED,
          locale: "en",
          fallbackLocale: false,
        })
      ),
  };
}

async function entryDoor(t: TestNextly): Promise<Door> {
  const entries = (
    t.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService();
  const answer = (result: { success: boolean; data?: unknown }): Doc => {
    expect(result.success).toBe(true);
    return result.data as Doc;
  };
  const at = { collectionName: SLUG, locale: "en", ...TRUSTED };
  const made = answer(
    await entries.createEntry(at as never, { title: "New", status: "draft" })
  );
  const one = { ...at, entryId: made.id, fallbackLocale: false };
  return {
    save: async data =>
      answer(
        await entries.updateEntry(one as never, { ...data, _overwrite: true })
      ),
    edited: async () =>
      answer(
        await entries.getEntry({
          ...one,
          status: "all",
          includeWorkingDraft: true,
        } as never)
      ),
    live: async () => answer(await entries.getEntry(one as never)),
  };
}

const KINDS = [
  { kind: "Single", door: singleDoor },
  { kind: "entry", door: entryDoor },
] as const;

describeEachDialect("what a held save answers with", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each([{ locales: ["en"] }, { locales: ["en", "de"] }])(
      "languages $locales",
      ({ locales }) => {
        it.each(KINDS)(
          "the $kind as saved, its rows' text included",
          async ({ kind, door }) => {
            const shared = {
              slug: SLUG,
              localized: true,
              status: true,
              versions: { drafts: true },
              fields: fields(),
            };
            t = await createTestNextly({
              dialect,
              perLanguageStorage,
              ...(kind === "Single"
                ? { singles: [defineSingle(shared)] }
                : { collections: [defineCollection(shared)] }),
              localization: { locales, defaultLocale: "en" },
            } as never);
            const { save, edited, live } = await door(t);
            await save({ ...LIVE, status: "published" });

            // The first held save, then one more over the change it left.
            for (const held of [
              HELD,
              { ...HELD, items: [HELD.items[1], row("r3", "Third", 31)] },
            ]) {
              const answered = await save(held);
              expect(rowTexts(answered, held)).toEqual([
                "as saved",
                "as saved",
              ]);
              expect(answered).toMatchObject(held);
              expect(answered._isWorkingDraft).toBe(true);
              // What the next read of the editor finds is what it was told.
              expect(await edited()).toMatchObject(held);
              // Held, or the answer proves nothing.
              expect(await live()).toMatchObject(LIVE);
            }
          }
        );
      }
    );
  });
});
