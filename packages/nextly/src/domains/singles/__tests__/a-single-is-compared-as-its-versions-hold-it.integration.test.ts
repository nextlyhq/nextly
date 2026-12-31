/**
 * A Single that holds a field group inside a group or a repeater is compared with its versions as
 * they hold it.
 *
 * A version names the kind of every field group it records. One held in a group or a repeater is a
 * value on the Single's own row, stored without its kind. Read as it is stored, the live Single
 * equals none of its versions, so each change that begins over it records the live Single once more.
 * Every case is asked of an entry too, and the two come to the same.
 *
 * What separates a build that compares them alike from a plausible broken one:
 * - a published change leaves two versions, the change and its publish, and no third;
 * - a shared value somebody else changed since the change began is still refused;
 * - a group sent back as it was read, its field group without a kind, is no change of a shared value,
 *   whether the Single keeps drafts or not, and at any depth.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;

/** One value for every language, so the whole of it is the shared part's. */
const shared = { localized: false } as const;
const held = () => [
  fieldGroup({ name: "held", component: "branch", ...shared } as never),
];
const CONTAINERS = {
  "a group": {
    field: () => group({ name: "box", ...shared, fields: held() }),
    value: (word: string): unknown => ({ held: { word, nested: { word } } }),
  },
  "a repeater": {
    field: () => repeater({ name: "box", ...shared, fields: held() }),
    value: (word: string): unknown => [
      { id: "row", held: { word, nested: { word } } },
    ],
  },
};

interface Site {
  kind: "entry" | "Single";
  container: keyof typeof CONTAINERS;
  translated: boolean;
  drafts: boolean;
}
const SITES: Site[] = (["entry", "Single"] as const).flatMap(kind =>
  (Object.keys(CONTAINERS) as (keyof typeof CONTAINERS)[]).flatMap(container =>
    [true, false].flatMap(translated =>
      [true, false].map(drafts => ({ kind, container, translated, drafts }))
    )
  )
);
/** What a document is asked, each on a Single of its own: a refused change goes on waiting. */
const QUESTIONS = ["published", "refused", "taken-down"] as const;
type Question = (typeof QUESTIONS)[number];
const slugOf = (site: Site, question: Question) =>
  `site-${SITES.indexOf(site)}-${question}`;
const nameOf = ({ kind, container, translated, drafts }: Site) =>
  `${kind}, ${container}, ${translated ? "translated" : "not translated"}, ` +
  (drafts ? "with drafts" : "without drafts");
const named = (sites: readonly Site[]) =>
  sites.map(site => [nameOf(site), site] as const);

describeEachDialect("a field group held in a container", dialect => {
  let t: TestNextly;
  const api = () =>
    t.nextly as unknown as Record<string, (args: Doc) => Promise<Doc>>;

  beforeAll(async () => {
    const word = () => text({ name: "word", ...shared });
    const typeOf = (site: Site, question: Question) => ({
      slug: slugOf(site, question),
      localized: site.translated,
      status: true,
      versions: { drafts: site.drafts },
      fields: [
        text({ name: "title", ...shared }),
        text({ name: "words" }),
        fieldGroup({ name: "hero", component: "hero" }),
        CONTAINERS[site.container].field(),
      ],
    });
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({ slug: "leaf", fields: [word()] }),
        defineFieldGroup({
          slug: "branch",
          fields: [
            word(),
            fieldGroup({
              name: "nested",
              component: "leaf",
              ...shared,
            } as never),
          ],
        }),
        defineFieldGroup({
          slug: "hero",
          fields: [text({ name: "words" }), number({ name: "amount" })],
        }),
      ],
      collections: SITES.filter(({ kind }) => kind === "entry").flatMap(site =>
        QUESTIONS.map(asked => defineCollection(typeOf(site, asked) as never))
      ),
      singles: SITES.filter(({ kind }) => kind === "Single").flatMap(site =>
        QUESTIONS.map(asked => defineSingle(typeOf(site, asked) as never))
      ),
    } as never);
  }, 120_000);
  afterAll(() => t?.destroy());

  /** A live document of `site`, and what a person does with it. */
  async function documentOf(site: Site, question: Question) {
    const slug = slugOf(site, question);
    const first = {
      title: "live",
      words: "live",
      hero: { words: "live", amount: 1 },
      box: CONTAINERS[site.container].value("live"),
      status: "published",
    };
    let id = "";
    const save = (data: Doc, locale = "en") =>
      site.kind === "entry"
        ? api().update!({
            collection: slug,
            id,
            locale,
            data: { ...data, _overwrite: true },
          })
        : api().updateSingle!({
            slug,
            locale,
            data: { ...data, _overwrite: true },
          });
    const read = (locale = "en", status = "all") => {
      const asked = { locale, fallbackLocale: "none", depth: 0, status };
      return site.kind === "entry"
        ? api().findByID!({ collection: slug, id, ...asked })
        : api().findSingle!({ slug, ...asked });
    };
    /** Whether a reader finds the document in `locale`. */
    const isLive = (locale: string) =>
      read(locale, "published").then(
        () => true,
        (error: { statusCode?: number }) => {
          expect(error.statusCode).toBe(404);
          return false;
        }
      );
    if (site.kind === "entry") {
      const made = await api().create!({
        collection: slug,
        locale: "en",
        data: { ...first, slug: `page-${Math.random()}` },
      });
      id = String((made.item as Doc).id);
    } else {
      await save(first);
      id = String((await read()).id);
    }
    /** How many versions the document's history holds. */
    const versions = async () =>
      (
        await t.adapter.select<Doc>("nextly_versions", {
          where: { and: [{ column: "entryId", op: "=", value: id }] },
        })
      ).filter(({ versionNo }) => versionNo != null).length;
    return { id, save, read, isLive, versions };
  }
  const heroOf = (doc: Doc) =>
    (Array.isArray(doc.hero) ? doc.hero[0] : doc.hero) as Doc;

  const withDrafts = SITES.filter(({ drafts }) => drafts);
  it.each(named(withDrafts))(
    "keeps two versions of each change it publishes: %s",
    async (_name, site) => {
      const page = await documentOf(site, "published");

      for (const amount of [2, 3]) {
        const before = await page.versions();
        await page.save({
          title: `change ${amount}`,
          hero: { ...heroOf(await page.read()), amount },
        });
        await page.save({ status: "published" });

        const live = await page.read();
        expect([live.title, heroOf(live).amount]).toEqual([
          `change ${amount}`,
          amount,
        ]);
        expect((await page.versions()) - before).toBe(2);
      }
    }
  );

  it.each(named(withDrafts.filter(({ translated }) => translated)))(
    "refuses a shared value somebody else changed since: %s",
    async (_name, site) => {
      const page = await documentOf(site, "refused");
      await page.save({ hero: { ...heroOf(await page.read()), amount: 2 } });
      // Changed beside the waiting change, as another person's publish leaves it.
      await t.adapter.executeQuery(
        `UPDATE fg_hero SET amount = 9 WHERE _parent_id = '${page.id}'`
      );

      await expect(page.save({ status: "published" })).rejects.toMatchObject({
        statusCode: 409,
        publicData: { reason: "shared-fields-out-of-date", fields: ["hero"] },
      });
    }
  );

  // A save that takes one language down may change no value the other live language shows.
  describe.each(named(SITES.filter(({ translated }) => translated)))(
    "a language taken down with the container in the save: %s",
    (_name, site) => {
      it.each([
        ["as it was read, is no change", "live", true],
        ["changed, is refused", "new", false],
      ])("%s", async (_what, word, goesThrough) => {
        const page = await documentOf(site, "taken-down");
        await page.save(
          { words: "live auf Deutsch", status: "published" },
          "de"
        );
        const { box } = await page.read("de");
        const sent =
          word === "live" ? box : CONTAINERS[site.container].value(word);

        const save = page.save({ box: sent, status: "draft" }, "de");

        await (goesThrough
          ? expect(save).resolves.toBeDefined()
          : expect(save).rejects.toMatchObject({ statusCode: 409 }));
        // A reader no longer finds German where the save went through, and English either way.
        expect([await page.isLive("de"), await page.isLive("en")]).toEqual([
          !goesThrough,
          true,
        ]);
      });
    }
  );
});
