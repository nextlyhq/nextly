/**
 * Words written in a draft into a group inside a group, a repeater's row or a field group are in
 * the draft, and live once it is published, also where the inner group held nothing before: one
 * added to a content type that has documents, or one nobody ever filled.
 *
 * What every language shares of the container then holds the inner group, for the words to be laid
 * on. Fields sent blank are no words: a form sends them for an inner group nobody touched, and a
 * translator who may write one language alone saves and publishes that language with it.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  userWhoMay,
  grantTo,
} from "../../../__tests__/fixtures/permission-holders";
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
import { clearServices } from "../../../di/register";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;
type Kind = "entry" | "Single";

const KINDS: readonly Kind[] = ["entry", "Single"];
const PAGES = "innerwords_pages";
const HOME = "innerwords_home";
/** Keeps no drafts: a save is live at once. */
const PLAIN = "innerwords_plain";
/** May save and publish German, and no other language. */
const TRANSLATOR = "innerwords-translator";
const TRUSTED = { overrideAccess: true } as const;
const ROW = "11111111-1111-4111-8111-111111111111";

const shared = (name: string) => text({ name, localized: false } as never);

const inner = () =>
  group({
    name: "deep",
    fields: [text({ name: "words" }), shared("code")],
  });

/** The fields, with the inner groups or as they were before those were added. */
const fields = (withInner: boolean) => {
  const added = withInner ? [inner()] : [];
  return [
    text({ name: "title" }),
    group({ name: "box", fields: [text({ name: "note" }), ...added] }),
    repeater({ name: "lines", fields: [text({ name: "note" }), ...added] }),
    fieldGroup({ name: "card", component: "innerwordscard" }),
  ] as never[];
};

/** What a document held before anybody wrote in an inner group. */
const BEFORE: Record<string, Doc> = {
  "holding none": {
    box: { note: "a note" },
    lines: [{ id: ROW, note: "a line" }],
    card: { note: "a card" },
  },
  "holding it empty": {
    box: { note: "a note", deep: null },
    lines: [{ id: ROW, note: "a line", deep: null }],
    card: { note: "a card", deep: null },
  },
};

/** The document's containers with `deep` in each inner group. */
const holding = (deep: Doc): Doc => ({
  box: { note: "a note", deep },
  lines: [{ id: ROW, note: "a line", deep }],
  card: { note: "a card", deep },
});

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const germanAlone = {
  update: ({ user, locale }: { user?: { id?: string }; locale?: string }) =>
    user?.id !== TRANSLATOR || locale === "de",
};

async function boot(
  dialect: TestDialect,
  perLanguageStorage: boolean,
  locales: readonly string[],
  { withInner = true, on }: { withInner?: boolean; on?: TestNextly } = {}
): Promise<TestNextly> {
  const common = {
    status: true,
    versions: { drafts: true },
    localized: locales.length > 0,
    access: { ...germanAlone, publish: germanAlone.update },
    fields: fields(withInner),
  };
  current = await createTestNextly({
    ...(on ? { adapter: on.adapter } : { dialect }),
    perLanguageStorage,
    ...(locales.length === 0
      ? {}
      : { localization: { locales: [...locales], defaultLocale: "en" } }),
    fieldGroups: [
      defineFieldGroup({
        slug: "innerwordscard",
        fields: [text({ name: "note" }), checkbox({ name: "ticked" }), inner()],
      }),
    ],
    collections: [
      defineCollection({ slug: PAGES, ...common } as never),
      defineCollection({
        slug: PLAIN,
        localized: locales.length > 0,
        access: germanAlone,
        fields: fields(withInner),
      } as never),
    ],
    singles: [defineSingle({ slug: HOME, ...common } as never)],
  } as never);
  return current;
}

/** One document, as a client saves and reads it in a language. */
interface Document {
  id: string;
  save: (data: Doc, locale?: string, who?: string) => Promise<void>;
  read: (draft: boolean, locale?: string) => Promise<Doc>;
}

function documentOf(t: TestNextly, slug: string, id: string): Document {
  const api = t.nextly as unknown as Record<
    string,
    (args: unknown) => Promise<unknown>
  >;
  const single = slug === HOME;
  const at = { ...(single ? { slug } : { collection: slug, id }) };
  const said = (who?: string) =>
    who === undefined ? TRUSTED : { overrideAccess: false, user: { id: who } };
  const language = (locale?: string) =>
    locale === undefined ? {} : { locale };
  return {
    id,
    save: async (data, locale, who) =>
      void (await api[single ? "updateSingle" : "update"]!({
        ...at,
        ...language(locale),
        data: { ...data, _overwrite: true },
        ...said(who),
      })),
    read: async (draft, locale) =>
      JSON.parse(
        JSON.stringify(
          await api[single ? "findSingle" : "findByID"]!({
            ...at,
            ...language(locale),
            ...(locale === undefined ? {} : { fallbackLocale: false }),
            draft,
            depth: 0,
            ...TRUSTED,
          })
        )
      ) as Doc,
  };
}

/** A new document of `slug` holding `data` in each language, live. */
async function live(
  t: TestNextly,
  slug: string,
  locales: readonly string[],
  data: Doc
): Promise<Document> {
  const made =
    slug === HOME
      ? undefined
      : ((await t.nextly.create({
          collection: slug,
          data: { title: "New" },
          ...TRUSTED,
        } as never)) as unknown as { item: { id: string } });
  const doc = documentOf(t, slug, made?.item.id ?? "");
  const status = slug === PLAIN ? {} : { status: "published" };
  for (const locale of locales.length === 0 ? [undefined] : locales) {
    await doc.save({ title: "A title", ...data, ...status }, locale);
  }
  return doc;
}

/** What each inner group of a document holds. */
const innerOf = (doc: Doc): Doc => {
  const deep = (level: unknown) => {
    const held = (Array.isArray(level) ? level[0] : level) as Doc | null;
    return (held?.deep as Doc | null | undefined) ?? null;
  };
  return { box: deep(doc.box), lines: deep(doc.lines), card: deep(doc.card) };
};

/** `held` in every inner group. */
const everywhere = (held: Doc | null) => ({
  box: held,
  lines: held,
  card: held,
});

/** Whether a change of what every language shares waits on the document. */
async function sharedChangeWaits(t: TestNextly): Promise<boolean> {
  const drafts = await t.adapter.select<{
    versionNo: number | null;
    locale: string | null;
  }>("nextly_versions", {});
  return drafts.some(
    ({ versionNo, locale }) => versionNo === null && locale === null
  );
}

const LANGUAGES: [string, readonly string[], string | undefined][] = [
  ["in no language", [], undefined],
  ["in the one language there is", ["en"], "en"],
  ["in the first of two languages", ["en", "de"], "en"],
  ["in the second of two languages", ["en", "de"], "de"],
];

/** What the person writes in the inner group, and what of it is then held. */
const WRITTEN: [string, Doc][] = [
  ["a text", { words: "written", code: null }],
  [
    "a text and a value every language shares",
    { words: "written", code: "c1" },
  ],
];

describeEachDialect("words written in an inner group", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each(LANGUAGES)("%s", (_languages, locales, locale) => {
      describe.each(KINDS)("on a %s", kind => {
        const slug = kind === "entry" ? PAGES : HOME;

        describe.each(Object.keys(BEFORE))("%s", before => {
          it.each(WRITTEN)("are kept: %s", async (_what, written) => {
            const t = await boot(dialect, perLanguageStorage, locales);
            const doc = await live(t, slug, locales, BEFORE[before]!);
            const was = innerOf(await doc.read(false, locale));

            await doc.save(holding(written), locale);

            expect(innerOf(await doc.read(true, locale))).toEqual(
              everywhere(written)
            );
            expect(innerOf(await doc.read(false, locale))).toEqual(was);
            await doc.save({ status: "published" }, locale);
            expect(innerOf(await doc.read(false, locale))).toEqual(
              everywhere(written)
            );
          });
        });

        it("takes blank fields for no words, and leaves what every language shares", async () => {
          const t = await boot(dialect, perLanguageStorage, locales);
          const doc = await live(t, slug, locales, BEFORE["holding none"]!);

          await doc.save(
            { title: "Another title", ...holding({ words: "", code: "" }) },
            locale
          );

          if (perLanguageStorage) {
            expect(await sharedChangeWaits(t)).toBe(false);
          }
          await doc.save({ status: "published" }, locale);
          const now = await doc.read(false, locale);
          expect(now.title).toBe("Another title");
        });
      });
    });

    // The second start is on the first one's database, which only SQLite keeps across the two.
    it.runIf(dialect === "sqlite").each(KINDS)(
      "are kept in one added to a content type that has documents, on a %s",
      async kind => {
        const first = await boot(dialect, perLanguageStorage, ["en"], {
          withInner: false,
        });
        const slug = kind === "entry" ? PAGES : HOME;
        const { id } = await live(first, slug, ["en"], {
          box: { note: "a note" },
          lines: [{ id: ROW, note: "a line" }],
          card: { note: "a card" },
        });
        clearServices();
        const t = await boot(dialect, perLanguageStorage, ["en"], {
          on: first,
        });
        const doc = documentOf(t, slug, id);

        const written = { words: "written", code: null };
        await doc.save(holding(written), "en");
        expect(innerOf(await doc.read(true, "en"))).toEqual(
          everywhere(written)
        );
        await doc.save({ status: "published" }, "en");
        expect(innerOf(await doc.read(false, "en"))).toEqual(
          everywhere(written)
        );
      }
    );
  });

  describe("from a translator who may write German alone", () => {
    /** A live document in English and German, its inner groups never filled. */
    async function translated(slug: string) {
      const t = await boot(dialect, true, ["en", "de"]);
      await userWhoMay(t, TRANSLATOR, "read", [PAGES, HOME, PLAIN]);
      await grantTo(t, TRANSLATOR, "update", [PAGES, HOME, PLAIN]);
      await grantTo(t, TRANSLATOR, "publish", [PAGES, HOME]);
      const doc = await live(t, slug, ["en", "de"], BEFORE["holding none"]!);
      const as = (data: Doc) => doc.save(data, "de", TRANSLATOR);
      return { t, doc, as };
    }

    /** The group and the repeater alone: a field group's rows are every language's. */
    const besideCard = (deep: Doc): Doc => {
      const { box, lines } = holding(deep);
      return { box, lines };
    };

    describe.each([
      ["an entry", PAGES],
      ["a Single", HOME],
      ["an entry kept without drafts", PLAIN],
    ])("on %s", (_name, slug) => {
      const drafts = slug !== PLAIN;

      it("saves and publishes a German title, the form's blank fields beside it", async () => {
        const { t, doc, as } = await translated(slug);
        const blank = { words: "", code: "" };
        await as({
          title: "Ein Titel",
          ...(drafts ? holding(blank) : besideCard(blank)),
        });
        if (drafts) {
          expect(await sharedChangeWaits(t)).toBe(false);
          await as({ status: "published" });
        }
        expect((await doc.read(false, "de")).title).toBe("Ein Titel");
        expect((await doc.read(false, "en")).title).toBe("A title");
      });

      it("is refused a value every language shares", async () => {
        const { doc, as } = await translated(slug);
        const before = innerOf(await doc.read(false, "en"));
        await expect(
          as({
            ...besideCard({ words: "", code: "theirs" }),
            ...(drafts ? { status: "published" } : {}),
          })
        ).rejects.toMatchObject({ statusCode: 403 });
        expect(innerOf(await doc.read(false, "en"))).toEqual(before);
      });

      it("has German words kept", async () => {
        const { doc, as } = await translated(slug);
        const words = { words: "Wörter", code: "" };
        await as(besideCard(words));
        if (drafts) await as({ status: "published" });
        const { box, lines } = innerOf(await doc.read(false, "de"));
        expect(box).toMatchObject({ words: "Wörter" });
        expect(lines).toMatchObject({ words: "Wörter" });
        const english = innerOf(await doc.read(false, "en"));
        expect((english.box as Doc | null)?.words ?? null).toBeNull();
      });
    });

    it.each([
      ["an entry", PAGES],
      ["a Single", HOME],
    ])(
      "has words in a field group on %s wait for someone who may publish every language",
      async (_name, slug) => {
        const { doc, as } = await translated(slug);
        await as({ card: holding({ words: "Wörter" }).card });

        await expect(as({ status: "published" })).rejects.toMatchObject({
          statusCode: 403,
        });

        expect(innerOf(await doc.read(true, "de")).card).toMatchObject({
          words: "Wörter",
        });
        await doc.save({ status: "published" }, "de");
        expect(innerOf(await doc.read(false, "de")).card).toMatchObject({
          words: "Wörter",
        });
      }
    );
  });
});
