/**
 * Which status a document taken offline is told with while a change waits on it: its own, "draft",
 * wherever that change is shown, on every dialect, for an entry and a Single, on a site with
 * languages and on one without, translated or not.
 *
 * Asked at every step of its life: live with a change waiting, offline, saved again with a status
 * and without one, discarded, a version restored, and published, by the editor's read, a read that asks for no draft,
 * the list, the save's own answer, and the after-hooks of each way to save.
 *
 * A translated document's `status` is the one of its default language, whichever language is read;
 * each language's own is told in the overview beside it (`_translations`). A row that takes another
 * language down keeps the default one live, so the two differ there.
 *
 * The plausible broken implementation keeps a status in the waiting change: a change made while the
 * document was live then says "published" of a document that is offline, or the other way round. So
 * every row first sees the change waiting on a live document, which says "published".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineSingle, number, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { SingleEntryService } from "../../singles/services/single-entry-service";

// Changes kept by part, as every installation keeps them.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;
type Kind = "entry" | "Single";

/** How many Singles each type declares: a Single is one document, and every case takes its own. */
const SINGLES = 9;

/** A document by its kind, whether its type is translated, and the language it is written in. */
const DOCUMENTS: [string, Kind, boolean, string | undefined][] = (
  ["entry", "Single"] as const
).flatMap(kind => [
  [`an untranslated ${kind}`, kind, false, undefined],
  [`a translated ${kind} in the default language`, kind, true, "en"],
  [`a translated ${kind} in another language`, kind, true, "de"],
]);

describeEachDialect("the status of a document taken offline", dialect => {
  describe.each([
    ["with languages", true],
    ["without languages", false],
  ])("on a site %s", (_site, languages) => suite(dialect, languages));
});

function suite(dialect: TestDialect, languages: boolean): void {
  const documents = DOCUMENTS.filter(
    ([, , translated]) => languages || !translated
  );
  let t: TestNextly;
  /** What the after-hooks were handed since a case last emptied it. */
  const hooked: Doc[] = [];
  const used = { plain: 0, translated: 0 };

  beforeAll(async () => {
    const types = (languages ? [false, true] : [false]).map(localized => ({
      slug: localized ? "translated" : "plain",
      localized,
      status: true,
      versions: { drafts: true },
      hooks: {
        afterChange: [
          ({ data }: { data?: unknown }) => {
            hooked.push({ ...(data as Doc) });
          },
        ],
      },
      fields: [
        text({ name: "title", ...(localized ? { localized } : {}) }),
        number({ name: "price" }),
      ],
    }));
    t = await createTestNextly({
      dialect,
      ...(languages
        ? {
            localization: { locales: ["en", "de", "fr"], defaultLocale: "en" },
          }
        : {}),
      collections: types.map(type => defineCollection(type)),
      singles: types.flatMap(type =>
        Array.from({ length: SINGLES }, (_, at) =>
          defineSingle({ ...type, slug: `${type.slug}-${at}` })
        )
      ),
    } as Parameters<typeof createTestNextly>[0]);
  }, 120_000);

  afterAll(() => t?.destroy());

  const entries = () =>
    t
      .getService("collectionsHandler")
      .getEntryService() as CollectionEntryService;

  /** A document live in English and in `locale`, each with its own title, and its readers. */
  async function live(
    kind: Kind,
    translated: boolean,
    locale: string | undefined
  ) {
    const type = translated ? "translated" : "plain";
    const slug = kind === "entry" ? type : `${type}-${used[type]++}`;
    let id = "";
    const at = (): Doc =>
      kind === "entry" ? { collection: slug, id } : { slug };
    const save = async (data: Doc, language = locale): Promise<Doc> => {
      const sent = {
        ...at(),
        ...(language ? { locale: language } : {}),
        data: { ...data, _overwrite: true },
      } as never;
      const { item } = (kind === "entry"
        ? await t.nextly.update(sent)
        : await t.nextly.updateSingle(sent)) as unknown as { item: Doc };
      return item;
    };
    // As the editor reads it, or with `draft: false` as a read that asks for no draft.
    const read = async (
      { draft = false, status = "all" },
      language = locale
    ): Promise<Doc> => {
      const asked = {
        ...(language ? { locale: language, fallbackLocale: false } : {}),
        status,
        includeWorkingDraft: draft,
        translationStatus: true,
        overrideAccess: true,
      };
      const { data } =
        kind === "entry"
          ? await entries().getEntry({
              collectionName: slug,
              entryId: id,
              ...asked,
            } as never)
          : await (
              t.getService("singleEntryService") as SingleEntryService
            ).get(slug, asked as never);
      return data as unknown as Doc;
    };
    const first = { title: "live", price: 5, status: "published" };
    if (kind === "entry") {
      const made = await t.nextly.create({
        collection: slug,
        ...(translated ? { locale: "en" } : {}),
        data: first,
      } as never);
      id = String((made.item as Doc).id);
    } else {
      await save(first, translated ? "en" : undefined);
    }
    if (locale === "de") await save({ title: "live", status: "published" });
    id = String((await read({ draft: false })).id);
    return { id, slug, locale, save, read };
  }
  type Made = Awaited<ReturnType<typeof live>>;

  /** The status, the title and whether a change waits, as `doc` tells them. */
  const told = ({ status, title, _isWorkingDraft }: Doc) => ({
    status,
    title,
    waits: _isWorkingDraft === true,
  });

  /** Holds a change on the live document, which goes on saying that it is published. */
  async function wait(made: Made): Promise<void> {
    const waiting = { status: "published", title: "waiting", waits: true };
    expect(told(await made.save({ title: "waiting", price: 7 }))).toEqual(
      waiting
    );
    expect(told(await made.read({ draft: true }))).toEqual(waiting);
  }

  /** The document's own status once its language is offline: its default language's. */
  const offlineStatus = (locale: string | undefined) =>
    locale === "de" ? "published" : "draft";

  /** Every read of the offline document in its language: `title` is what its editor is shown. */
  async function offline(made: Made, title: string) {
    const { locale } = made;
    for (const draft of [true, false]) {
      const read = await made.read({ draft });
      expect(told(read)).toEqual({
        status: offlineStatus(locale),
        title: draft ? title : "live",
        waits: draft,
      });
      if (locale === undefined) continue;
      const each = read._translations as Record<string, { status?: string }>;
      expect(each[locale].status).toBe("draft");
      if (locale === "de") expect(each.en.status).toBe("published");
    }
  }

  it.each(documents)(
    "is its own at every step: %s",
    async (_name, kind, translated, locale) => {
      const made = await live(kind, translated, locale);
      await wait(made);

      await made.save({ status: "draft" });
      await offline(made, "waiting");

      hooked.length = 0;
      const saves: [string, Doc][] = [
        ["without a status", { title: "without a status" }],
        ["a shared value alone", { price: 9 }],
        ["with a status", { title: "with a status", status: "draft" }],
      ];
      let title = "waiting";
      for (const [name, data] of saves) {
        title = String(data.title ?? title);
        const answer = await made.save(data);
        expect(told(answer), name).toEqual({
          status: offlineStatus(locale),
          title,
          waits: true,
        });
        await offline(made, title);
      }
      expect(hooked.map(({ status }) => status)).toEqual(
        saves.map(() => offlineStatus(locale))
      );
      if (kind === "entry") {
        const { items } = (await t.nextly.find({
          collection: made.slug,
          status: "all",
          ...(locale ? { locale } : {}),
          where: { id: { equals: made.id } },
        } as never)) as unknown as { items: Doc[] };
        expect(items.map(({ status }) => status)).toEqual([
          offlineStatus(locale),
        ]);
      }

      expect(told(await made.save({ status: "published" }))).toEqual({
        status: "published",
        title: "with a status",
        waits: false,
      });
      const visited = await made.read({ status: "published" });
      expect([visited.status, visited.title, visited.price]).toEqual([
        "published",
        "with a status",
        9,
      ]);
    }
  );

  // Saves in a transaction of their caller's, and many at once: roads of their own, which write the
  // default language whatever language the call names.
  it.each(
    documents
      .filter(([, kind, , locale]) => kind === "entry" && locale !== "de")
      .flatMap(([name, , translated, locale]) =>
        (["updateEntryInTransaction", "updateEntries"] as const).map(
          road => [name, road, translated, locale] as const
        )
      )
  )(
    "is what a save by server code tells its hooks: %s, %s",
    async (_name, road, translated, locale) => {
      const made = await live("entry", translated, locale);
      await wait(made);
      await made.save({ status: "draft" });
      const at = {
        collectionName: made.slug,
        overrideAccess: true,
        ...(locale ? { locale } : {}),
      };
      const data = { title: "by server code", _overwrite: true };
      hooked.length = 0;

      if (road === "updateEntries") {
        await entries().updateEntries(at, [{ id: made.id, data }]);
      } else {
        const answer = await t.adapter.transaction(tx =>
          entries().updateEntryInTransaction(
            tx as never,
            { ...at, entryId: made.id },
            data
          )
        );
        expect(told((answer as { data: Doc }).data)).toEqual({
          status: offlineStatus(locale),
          title: "by server code",
          waits: true,
        });
      }

      expect(hooked.map(told)).toEqual([
        { status: offlineStatus(locale), title: "by server code", waits: true },
      ]);
      await offline(made, "by server code");
    }
  );

  it.each(documents)(
    "stays its own when the change is discarded: %s",
    async (_name, kind, translated, locale) => {
      const made = await live(kind, translated, locale);
      await wait(made);
      await made.save({ status: "draft" });
      await offline(made, "waiting");

      const asked = {
        locale: locale ?? null,
        overrideAccess: true,
        version: { _overwrite: true },
      };
      if (kind === "entry") {
        await entries().discardWorkingDraft({
          collectionName: made.slug,
          entryId: made.id,
          ...asked,
        });
      } else {
        await (
          t.getService("singleEntryService") as SingleEntryService
        ).discardWorkingDraft({ slug: made.slug, ...asked });
      }

      const left = await made.read({ draft: true });
      expect([left.status, left.title]).toEqual([
        offlineStatus(locale),
        "live",
      ]);
    }
  );

  // Its first version, taken while it was live.
  it.each(documents.filter(([, , , locale]) => locale !== "de"))(
    "is not the one of a version restored on it: %s",
    async (_name, kind, translated, locale) => {
      const made = await live(kind, translated, locale);
      await wait(made);
      await made.save({ status: "draft" });
      const version = {
        ...(kind === "entry"
          ? { collection: made.slug, id: made.id }
          : { single: made.slug }),
        versionNo: 1,
        overrideAccess: true,
      };
      const first = await t.nextly.versions.get(version);
      expect(first.status).toBe("published");

      await t.nextly.versions.restore({ ...version, _overwrite: true });

      const shown = await made.read({ draft: true });
      expect([shown.status, shown.title]).toEqual(["draft", "live"]);
    }
  );

  // Whichever comes first, the change is whole and the document is offline.
  it.each(
    documents.flatMap(([name, ...document]) =>
      (["the take-down", "the save"] as const).map(
        first => [name, first, ...document] as const
      )
    )
  )(
    "is its own when it is taken down while somebody saves: %s, %s first",
    async (_name, first, kind, translated, locale) => {
      const made = await live(kind, translated, locale);
      await wait(made);
      const both = [
        () => made.save({ status: "draft" }),
        () => made.save({ title: "meanwhile" }),
      ];
      if (first === "the save") both.reverse();
      await Promise.all(both.map(write => write()));

      await offline(made, "meanwhile");
      expect((await made.read({ draft: true })).price).toBe(7);
    }
  );
}
