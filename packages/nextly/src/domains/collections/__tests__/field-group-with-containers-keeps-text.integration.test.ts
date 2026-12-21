/**
 * Text in a group or a repeater inside a field group, on an entry and on a Single.
 *
 * A publish of a shared field's change writes the field group's shared values and none of its
 * text, so each language keeps its own. The plausible broken save takes the text such a write
 * leaves out for text taken away.
 *
 * Every other write means what it sends: a text its author empties is emptied, whichever way the
 * save was sent, and a row taken out takes its text with it in every language.
 */
import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

// The layout every installation runs.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;
const SLUG = "offers";
const TRUSTED = { overrideAccess: true } as const;
const _overwrite = true;

const card = (locale: string) => ({
  label: `label ${locale}`,
  box: { line: `line ${locale}`, wide: true },
  steps: [
    { id: "s1", step: `first ${locale}`, done: true },
    { id: "s2", step: `second ${locale}`, done: false },
  ],
});
const values = (locale: string): Doc => ({
  title: `title ${locale}`,
  card: card(locale),
});

interface Parts {
  locales: string[] | "all";
  shared?: boolean;
}
interface Door {
  save: (data: Doc, locale: string) => Promise<void>;
  live: (locale: string) => Promise<Doc>;
  publish: (parts: Parts) => Promise<void>;
}

function dataOf(result: { success: boolean; data?: unknown }): Doc {
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.data as Doc;
}

async function entryDoor(t: TestNextly): Promise<Door> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const entries = handler.getEntryService();
  const made = dataOf(
    await entries.createEntry(
      { collectionName: SLUG, locale: "en", ...TRUSTED },
      { title: "new", status: "draft" }
    )
  );
  const one = { collectionName: SLUG, entryId: String(made.id), ...TRUSTED };
  return {
    save: async (data, locale) =>
      void dataOf(
        await entries.updateEntry({ ...one, locale }, { ...data, _overwrite })
      ),
    live: async locale =>
      dataOf(await entries.getEntry({ ...one, locale, fallbackLocale: false })),
    publish: async parts =>
      void dataOf(
        await handler.publishParts(
          { ...one, data: { _overwrite } },
          { direction: "publish", ...parts }
        )
      ),
  };
}

async function singleDoor(t: TestNextly): Promise<Door> {
  const singles = t.getService("singleEntryService");
  return {
    save: async (data, locale) =>
      void dataOf(
        await singles.update(
          SLUG,
          { ...data, _overwrite },
          { ...TRUSTED, locale }
        )
      ),
    live: async locale =>
      dataOf(
        await singles.get(SLUG, { ...TRUSTED, locale, fallbackLocale: false })
      ),
    publish: async parts =>
      void dataOf(
        await singles.publishParts(
          { slug: SLUG, ...TRUSTED, data: { _overwrite } },
          { direction: "publish", ...parts }
        )
      ),
  };
}

describeEachDialect("a field group holding a group and a repeater", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each([
    { kind: "entry", door: entryDoor },
    { kind: "Single", door: singleDoor },
  ])("on a $kind", ({ kind, door }) => {
    /** Live in every language of `locales`. */
    async function published(locales: readonly string[]): Promise<Door> {
      const shared = {
        slug: SLUG,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          text({ name: "author", localized: false }),
          fieldGroup({ name: "card", component: "card" }),
        ],
      };
      t = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            fields: [
              text({ name: "label" }),
              group({
                name: "box",
                fields: [text({ name: "line" }), checkbox({ name: "wide" })],
              }),
              repeater({
                name: "steps",
                fields: [text({ name: "step" }), checkbox({ name: "done" })],
              }),
            ],
          }),
        ],
        ...(kind === "Single"
          ? { singles: [defineSingle(shared)] }
          : { collections: [defineCollection(shared)] }),
        localization: { locales: [...locales], defaultLocale: "en" },
      });
      const d = await door(t);
      for (const locale of locales) {
        await d.save(
          { ...values(locale), author: "Bea", status: "published" },
          locale
        );
        expect(await d.live(locale)).toMatchObject(values(locale));
      }
      return d;
    }

    describe.each([
      { locales: ["en"], savedIn: "en" },
      { locales: ["en", "de"], savedIn: "en" },
      { locales: ["en", "de"], savedIn: "de" },
    ])("languages $locales, saved in $savedIn", ({ locales, savedIn }) => {
      it.each([
        ["one field", "the shared part alone"],
        ["one field", "its language with the shared part"],
        ["one field", "every language"],
        ["one field", "its status"],
        ["the whole form", "the shared part alone"],
        ["the whole form", "its status"],
      ])("keeps every text: %s saved, published by %s", async (sent, way) => {
        const d = await published(locales);
        await d.save(
          {
            ...(sent === "the whole form" ? values(savedIn) : {}),
            author: "Ada",
          },
          savedIn
        );
        // Held, or the publish proves nothing.
        expect((await d.live(savedIn)).author).toBe("Bea");
        if (way === "its status") {
          await d.save({ status: "published" }, savedIn);
        } else if (way === "every language") {
          await d.publish({ locales: "all" });
        } else {
          await d.publish({
            locales: way === "the shared part alone" ? [] : [savedIn],
            shared: true,
          });
        }
        for (const locale of locales) {
          expect(await d.live(locale), locale).toMatchObject({
            ...values(locale),
            author: "Ada",
          });
        }
      });
    });

    const emptied = {
      ...card("en"),
      box: { line: null, wide: true },
      steps: [
        { id: "s1", step: null, done: true },
        { id: "s2", step: "second en", done: false },
      ],
    };

    it.each([
      ["the whole form", { ...values("en"), card: emptied }],
      ["that field alone", { card: emptied }],
    ])("empties a text taken out on purpose, by %s", async (_sent, data) => {
      for (const steps of [["status"], ["save", "status"]]) {
        const d = await published(["en", "de"]);
        if (steps[0] === "save") await d.save(data, "en");
        await d.save({ ...data, status: "published" }, "en");
        expect((await d.live("en")).card).toMatchObject(emptied);
        // The other language keeps its own.
        expect(await d.live("de")).toMatchObject(values("de"));
        await t?.destroy();
        t = undefined;
      }
    });

    it.each(["its status", "the shared part alone"])(
      "takes a removed row's text in every language, published by %s",
      async way => {
        const d = await published(["en", "de"]);
        const [, kept] = card("en").steps;
        await d.save({ card: { ...card("en"), steps: [kept] } }, "en");
        if (way === "its status") await d.save({ status: "published" }, "en");
        else await d.publish({ locales: [], shared: true });

        for (const locale of ["en", "de"]) {
          const { box, steps } = (await d.live(locale)).card as Doc;
          expect(steps, locale).toEqual([card(locale).steps[1]]);
          expect(box, locale).toEqual(card(locale).box);
        }
      }
    );
  });
});
