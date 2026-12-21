/**
 * Saving a live document and then publishing what the save answered, as an editor does: the form
 * starts from the answer of its save, fills a text it lacks with an empty one, and sends every
 * value again with "Publish changes". The live document must hold what was saved, every text.
 *
 * Nothing is read between the two writes: a read would hide an answer that lacks something.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineSingle,
  group,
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
type Result = { success: boolean; data?: unknown };

const SLUG = "offers";
const TRUSTED = { overrideAccess: true } as const;

const valuesOf = (tag: string): Doc => ({
  title: `title ${tag}`,
  heading: `heading ${tag}`,
  metaTitle: `meta ${tag}`,
  author: `author ${tag}`,
  items: [{ id: "r1", note: `note ${tag}` }],
  priceRows: [{ id: "p1", rowLabel: `label ${tag}` }],
  seoBlock: { metaText: `seo ${tag}` },
});

/** What the form holds after a save: its fields from the answer, a missing text as an empty one. */
function asTheFormHolds(answer: Doc): Doc {
  const textOf = (value: unknown) => value ?? "";
  return {
    title: textOf(answer.title),
    heading: textOf(answer.heading),
    metaTitle: textOf(answer.metaTitle),
    author: textOf(answer.author),
    items: ((answer.items ?? []) as Doc[]).map(({ id, note }) => ({
      id,
      note: textOf(note),
    })),
    priceRows: ((answer.priceRows ?? []) as Doc[]).map(({ id, rowLabel }) => ({
      id,
      rowLabel: textOf(rowLabel),
    })),
    seoBlock: {
      metaText: textOf((answer.seoBlock as Doc | undefined)?.metaText),
    },
  };
}

const stored = (result: Result): Doc => {
  expect(result.success).toBe(true);
  return result.data as Doc;
};

interface Door {
  save: (data: Doc) => Promise<Doc>;
  live: () => Promise<Doc>;
}

async function doorOf(
  t: TestNextly,
  kind: string,
  locale: string | undefined
): Promise<Door> {
  const at = { ...TRUSTED, ...(locale ? { locale } : {}) };
  if (kind === "Single") {
    const singles = t.getService("singleEntryService");
    return {
      save: async data =>
        stored(await singles.update(SLUG, { ...data, _overwrite: true }, at)),
      live: async () =>
        stored(await singles.get(SLUG, { ...at, fallbackLocale: false })),
    };
  }
  const entries = (
    t.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService();
  const all = { collectionName: SLUG, ...at };
  const made = stored(
    await entries.createEntry(all as never, { title: "n", status: "draft" })
  );
  const one = { ...all, entryId: made.id, fallbackLocale: false } as never;
  return {
    save: async data =>
      stored(await entries.updateEntry(one, { ...data, _overwrite: true })),
    live: async () => stored(await entries.getEntry(one)),
  };
}

describeEachDialect("publishing what a save answered", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each([
      { site: "no languages", locales: undefined },
      { site: "one language", locales: ["en"] },
      { site: "two languages", locales: ["en", "de"] },
    ])("$site", ({ locales }) => {
      async function boot(kind: string): Promise<Door> {
        const shared = {
          slug: SLUG,
          ...(locales ? { localized: true } : {}),
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            text({ name: "heading" }),
            text({ name: "metaTitle" }),
            text({ name: "author", localized: false }),
            repeater({ name: "items", fields: [text({ name: "note" })] }),
            repeater({
              name: "priceRows",
              fields: [text({ name: "rowLabel" })],
            }),
            group({ name: "seoBlock", fields: [text({ name: "metaText" })] }),
          ],
        };
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          ...(kind === "Single"
            ? { singles: [defineSingle(shared)] }
            : { collections: [defineCollection(shared)] }),
          ...(locales
            ? { localization: { locales, defaultLocale: "en" } }
            : {}),
        } as never);
        return doorOf(t, kind, locales?.[0]);
      }

      it.each(["Single", "entry"])(
        "keeps every text of a live %s whose shared author was changed and saved",
        async kind => {
          const { save, live } = await boot(kind);
          await save({ ...valuesOf("live"), status: "published" });
          const changed = { ...valuesOf("live"), author: "author new" };

          const answered = await save(changed);

          expect(await live()).toMatchObject(valuesOf("live"));
          expect(asTheFormHolds(answered)).toEqual(changed);
          await save({ ...asTheFormHolds(answered), status: "published" });
          expect(await live()).toMatchObject(changed);
        }
      );

      it.each(["Single", "entry"])(
        "answers a publish of a %s without a Save before it with every text",
        async kind => {
          const { save, live } = await boot(kind);
          for (const tag of ["first", "second"]) {
            const answered = await save({
              ...valuesOf(tag),
              status: "published",
            });
            const { title, heading, author, items } = valuesOf(tag);
            expect(answered).toMatchObject({ title, heading, author, items });
            expect(await live()).toMatchObject(valuesOf(tag));
          }
        }
      );
    });
  });
});
