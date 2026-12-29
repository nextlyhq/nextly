/**
 * A change of one shared field, published, leaves every other live value as it was.
 *
 * A group, a repeater and a field group of a translated document keep their shared values (a
 * checkbox, a number) in one part and each language's text in another, and a pending change holds
 * the two apart. Whichever way the change goes live, the live values it did not touch stay: the
 * text in every language, and the shared values beside it.
 *
 * The plausible broken publish writes a container from the pending change's shared part alone, so
 * what only the live document holds of it goes: its text, or the whole container.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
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
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { ReleasesRepository } from "../../releases/releases-repository";
import { seedPlainAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";

type Doc = Record<string, unknown>;

const SLUG = "offers";
const TRUSTED = { overrideAccess: true } as const;

/** `required` text in the containers, so a change judged without its text would be refused. */
const fields = (required: boolean) => [
  text({ name: "title" }),
  text({ name: "author", localized: false }),
  group({
    name: "search",
    fields: [
      text({ name: "heading", required }),
      text({ name: "summary" }),
      checkbox({ name: "hidden" }),
    ],
  }),
  repeater({
    name: "points",
    fields: [text({ name: "note", required }), number({ name: "rank" })],
  }),
  fieldGroup({ name: "card", component: "card" }),
  group({
    name: "wrap",
    fields: [
      text({ name: "note" }),
      fieldGroup({ name: "inside", component: "card" }),
    ],
  }),
  repeater({
    name: "items",
    fields: [
      number({ name: "rank" }),
      fieldGroup({ name: "inside", component: "card" }),
    ],
  }),
];

/**
 * The document's values in one language; the shared ones are the same in each. `inside` names the
 * language of the text in its containers: its own on per-language storage, while the earlier
 * layout holds one container for every language.
 */
const values = (locale: string, inside = locale): Doc => ({
  title: `title ${locale}`,
  search: {
    heading: `heading ${inside}`,
    summary: `summary ${inside}`,
    hidden: true,
  },
  points: [
    { id: "p1", note: `first ${inside}`, rank: 1 },
    { id: "p2", note: `second ${inside}`, rank: 2 },
  ],
  card: {
    label: `label ${inside}`,
    featured: true,
    chart: { caption: `chart ${inside}` },
  },
  // A field group placed inside a group, and inside a repeater's row.
  wrap: {
    note: `note ${inside}`,
    inside: { label: `in a group ${inside}`, featured: true },
  },
  items: [
    {
      id: "i1",
      rank: 1,
      inside: { label: `in a row ${inside}`, featured: true },
    },
  ],
});

interface Door {
  save: (data: Doc, locale: string) => Promise<void>;
  /** The live document in `locale`, nothing filled from another language. */
  live: (locale: string) => Promise<Doc>;
  publish: (request: {
    locales: string[] | "all";
    shared?: boolean;
  }) => Promise<void>;
  id: string;
}

function dataOf(result: { success: boolean; data?: unknown }): Doc {
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.data as Doc;
}

async function entryDoor(t: TestNextly): Promise<Door> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const entries = handler.getEntryService();
  const at = { collectionName: SLUG, ...TRUSTED };
  const made = dataOf(
    await entries.createEntry({ ...at, locale: "en" } as never, {
      title: "new",
      status: "draft",
    })
  );
  const one = { ...at, entryId: String(made.id) };
  return {
    id: one.entryId,
    save: async (data, locale) =>
      void dataOf(
        await entries.updateEntry({ ...one, locale } as never, {
          ...data,
          _overwrite: true,
        })
      ),
    live: async locale =>
      dataOf(
        await entries.getEntry({
          ...one,
          locale,
          fallbackLocale: false,
        } as never)
      ),
    publish: async request =>
      void dataOf(
        await handler.publishParts(
          { ...one, data: { _overwrite: true } } as never,
          { direction: "publish", ...request } as never
        )
      ),
  };
}

async function singleDoor(t: TestNextly): Promise<Door> {
  const singles = t.getService("singleEntryService");
  return {
    id: SLUG,
    save: async (data, locale) =>
      void dataOf(
        await singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { ...TRUSTED, locale }
        )
      ),
    live: async locale =>
      dataOf(
        await singles.get(SLUG, { ...TRUSTED, locale, fallbackLocale: false })
      ),
    publish: async request =>
      void dataOf(
        await singles.publishParts(
          { slug: SLUG, ...TRUSTED, data: { _overwrite: true } },
          { direction: "publish", ...request } as never
        )
      ),
  };
}

const KINDS = [
  { kind: "entry", door: entryDoor },
  { kind: "Single", door: singleDoor },
] as const;

/** Each way the change goes live, from the language it was saved in. */
const WAYS: [string, (door: Door, locale: string) => Promise<void>][] = [
  ["the shared part alone", d => d.publish({ locales: [], shared: true })],
  [
    "its language with the shared part",
    (d, locale) => d.publish({ locales: [locale], shared: true }),
  ],
  ["every language", d => d.publish({ locales: "all" })],
  [
    "a save that publishes",
    (d, locale) => d.save({ status: "published" }, locale),
  ],
];

/** The collection or Single of these tests, booted with every language of `locales`. */
async function boot(
  dialect: TestDialect,
  kind: (typeof KINDS)[number]["kind"],
  locales: readonly string[],
  perLanguageStorage: boolean
): Promise<TestNextly> {
  const shared = {
    slug: SLUG,
    localized: true,
    status: true,
    versions: { drafts: true },
    fields: fields(kind === "entry"),
  };
  return createTestNextly({
    dialect,
    perLanguageStorage,
    fieldGroups: [
      defineFieldGroup({
        slug: "card",
        fields: [
          text({ name: "label" }),
          checkbox({ name: "featured" }),
          // A value of any shape kept whole per language, as a plugin's
          // field keeps one.
          json({ name: "chart", localized: true }),
        ],
      }),
    ],
    ...(kind === "Single"
      ? { singles: [defineSingle(shared)] }
      : { collections: [defineCollection(shared)] }),
    localization: { locales: [...locales], defaultLocale: "en" },
  });
}

describeEachDialect("a shared field's change goes live", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    /** A document's values as this layout holds them. */
    const held = (locale: string) =>
      values(locale, perLanguageStorage ? locale : "en");

    /** A live document in every language, by Bea. */
    async function published(
      door: (t: TestNextly) => Promise<Door>,
      kind: (typeof KINDS)[number]["kind"],
      locales: readonly string[]
    ): Promise<Door> {
      t = await boot(dialect, kind, locales, perLanguageStorage);
      const d = await door(t);
      for (const locale of locales) {
        await d.save(
          { ...held(locale), author: "Bea", status: "published" },
          locale
        );
      }
      for (const locale of locales) {
        expect(await d.live(locale), locale).toMatchObject({
          ...held(locale),
          author: "Bea",
        });
      }
      return d;
    }

    /** Every language as it was, the shared change live. */
    async function expectKept(
      d: Door,
      locales: readonly string[],
      author = "Ada"
    ): Promise<void> {
      for (const locale of locales) {
        expect(await d.live(locale), locale).toMatchObject({
          ...held(locale),
          author,
        });
      }
    }

    describe.each([
      { locales: ["en"], savedIn: "en" },
      { locales: ["en", "de"], savedIn: "en" },
      { locales: ["en", "de"], savedIn: "de" },
    ])("languages $locales, saved in $savedIn", ({ locales, savedIn }) => {
      describe.each(KINDS)("on a $kind", ({ kind, door }) => {
        describe.each([
          ["that field alone", () => ({ author: "Ada" })],
          ["the whole form", () => ({ ...held(savedIn), author: "Ada" })],
        ] as [string, () => Doc][])("sending %s", (_sent, sends) => {
          it.each(WAYS)("by %s", async (way, publish) => {
            const d = await published(door, kind, locales);
            await d.save(sends(), savedIn);
            // Held, or the publish proves nothing.
            expect((await d.live(savedIn)).author).toBe("Bea");
            await publish(d, savedIn);
            // The earlier layout holds the change in the language's own
            // draft, which a publish of the shared part alone leaves.
            const moved = perLanguageStorage || way !== WAYS[0][0];
            await expectKept(d, locales, moved ? "Ada" : "Bea");
          });
        });
      });
    });

    it("keeps the default language's text where the change was saved in the second", async () => {
      const locales = ["en", "de"];
      const d = await published(entryDoor, "entry", locales);
      await d.save({ ...held("de"), author: "Ada" }, "de");
      await d.publish({ locales: ["de"], shared: true });
      expect(await d.live("en")).toMatchObject(held("en"));
      await expectKept(d, locales);
    });

    if (perLanguageStorage) {
      it.each(WAYS)(
        "takes a removed row's text in every language and keeps the other rows', by %s",
        async (_way, publish) => {
          const locales = ["en", "de"];
          const d = await published(entryDoor, "entry", locales);
          const [, kept] = held("en").points as Doc[];
          await d.save({ points: [kept] }, "en");
          await publish(d, "en");

          for (const locale of locales) {
            const [, own] = held(locale).points as Doc[];
            const live = await d.live(locale);
            expect(live.points, locale).toEqual([own]);
            expect(live.search, locale).toMatchObject(
              held(locale).search as Doc
            );
          }
          // Nothing of the removed row is left behind in a language's own row.
          const rows = await t!.adapter.select<Doc>(`dc_${SLUG}_locales`);
          expect(rows).toHaveLength(2);
          for (const { points } of rows) {
            expect(
              Object.keys(
                (typeof points === "string"
                  ? JSON.parse(points)
                  : points) as Doc
              )
            ).toEqual(["p2"]);
          }
        }
      );
    }

    describe.each([{ locales: ["en"] }, { locales: ["en", "de"] }])(
      "an entry with $locales",
      ({ locales }) => {
        it.each([
          ["one field", () => ({ author: "Ada" })],
          ["the whole form", () => ({ ...held("en"), author: "Ada" })],
        ])(
          "published from the list after %s was saved",
          async (_sent, sends) => {
            const d = await published(entryDoor, "entry", locales);
            await d.save(sends(), "en");
            const done = await (
              t!.getService("collectionsHandler") as CollectionsHandler
            )
              .getEntryService()
              .bulkUpdateEntries({
                collectionName: SLUG,
                ids: [d.id],
                data: { status: "published", _overwrite: true },
                ...TRUSTED,
              });
            expect(done, JSON.stringify(done)).toMatchObject({
              successCount: 1,
              failedCount: 0,
            });
            await expectKept(d, locales);
          }
        );

        it.each([
          ["one field", () => ({ author: "Ada" })],
          ["the whole form", () => ({ ...held("en"), author: "Ada" })],
        ])(
          "published by somebody who may only publish, after %s was saved",
          async (_sent, sends) => {
            const d = await published(entryDoor, "entry", locales);
            await d.save(sends(), "en");
            const publisher = await userWhoMay(t!, "publisher", "publish", [
              SLUG,
            ]);
            await grantTo(t!, publisher, "read", [SLUG]);
            dataOf(
              await (t!.getService("collectionsHandler") as CollectionsHandler)
                .getEntryService()
                .updateEntry(
                  {
                    collectionName: SLUG,
                    entryId: d.id,
                    locale: "en",
                    user: { id: publisher },
                  },
                  { status: "published", _overwrite: true }
                )
            );
            await expectKept(d, locales);
          }
        );

        it("published by a scheduled release", async () => {
          const d = await published(entryDoor, "entry", locales);
          await d.save({ author: "Ada" }, "en");
          const author = await seedPlainAuthor(t!);
          for (const action of ["read", "update", "publish"]) {
            await grantTo(t!, author, action, [SLUG]);
          }
          const repository = new ReleasesRepository(t!.adapter);
          const release = await repository.createRelease({ title: "Launch" });
          await repository.addMember(
            {
              releaseId: release.id,
              scopeKind: "collection",
              scopeSlug: SLUG,
              entryId: d.id,
              locale: null,
              action: "publish",
              createdBy: author,
            },
            ANY_EDITABLE_STATE
          );
          await scheduleAsItStands(
            repository,
            release.id,
            new Date("2020-01-01T00:00:00Z"),
            "UTC"
          );
          const ran = await applyDueReleases({
            repository,
            mutations: createReleaseMutations({
              contentApi: t!.nextly,
              lockServer: lockServerOf(t!),
            }),
            runAs: {
              findUser: async id => ({ id, isActive: true }),
              listRoleSlugs: async () => [],
            },
          });
          expect(ran).toMatchObject({ applied: 1, failed: 0 });
          await expectKept(d, locales);
        });

        it("published by a release", async () => {
          const d = await published(entryDoor, "entry", locales);
          await d.save({ author: "Ada" }, "en");
          const author = await seedPlainAuthor(t!);
          for (const action of ["read", "update", "publish"]) {
            await grantTo(t!, author, action, [SLUG]);
          }
          const { releases } = t!.nextly;
          const { id: releaseId } = await releases.create({ title: "Launch" });
          await releases.addMember({
            releaseId,
            scopeKind: "collection",
            scopeSlug: SLUG,
            entryId: d.id,
            locale: null,
            action: "publish",
            userId: author,
          });
          expect((await releases.readiness({ releaseId })).hard).toEqual([]);
          await releases.publishNow({ id: releaseId });
          await expectKept(d, locales);
        });
      }
    );
  });
});

/**
 * A site that names no languages keeps its text under one all the same. Its search group is all
 * translated, the checkbox too, so the checkbox is held, and was lost, with the text.
 */
describeEachDialect("a layout changed on a site without languages", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  const form = {
    title: "Home",
    layout: { blocks: ["one"] },
    search: { heading: "Found as", hidden: true },
  };
  const changed = { blocks: ["one", "two"] };

  it.each([
    ["the whole form", "with its status", { ...form, layout: changed }],
    ["the whole form", "by the shared part", { ...form, layout: changed }],
    ["the layout alone", "with its status", { layout: changed }],
    // As a header or footer edited in place sends it: the changed field both times.
    ["the layout alone", "with the layout and its status", { layout: changed }],
    ["the layout alone", "by the shared part", { layout: changed }],
  ])(
    "keeps its search group: %s saved, published %s",
    async (_sent, way, sent) => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        collections: [
          defineCollection({
            slug: SLUG,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              json({ name: "layout" }),
              group({
                name: "search",
                fields: [
                  text({ name: "heading", localized: true }),
                  checkbox({ name: "hidden", localized: true }),
                ],
              }),
            ],
          }),
        ],
      });
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      const entries = handler.getEntryService();
      const made = dataOf(
        await entries.createEntry(
          { collectionName: SLUG, ...TRUSTED },
          {
            ...form,
            status: "published",
          }
        )
      );
      const one = {
        collectionName: SLUG,
        entryId: String(made.id),
        ...TRUSTED,
      };
      const save = async (data: Doc) =>
        dataOf(await entries.updateEntry(one, { ...data, _overwrite: true }));
      const live = async () => dataOf(await entries.getEntry(one));

      await save(sent);
      // Held, or the publish proves nothing.
      expect((await live()).layout).toEqual(form.layout);
      if (way === "with its status") await save({ status: "published" });
      else if (way === "with the layout and its status") {
        await save({ layout: changed, status: "published" });
      } else {
        dataOf(
          await handler.publishParts(
            { ...one, data: { _overwrite: true } },
            { direction: "publish", locales: [], shared: true }
          )
        );
      }

      expect(await live()).toMatchObject({ ...form, layout: changed });
    }
  );
});
