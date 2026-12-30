/**
 * A held save of a Single is built on the row as read under its lock.
 *
 * A save of a published Single that names no status is held: the change waits as a draft, laid over
 * the live document, and a publish puts it live. The live document is the row as the save's
 * transaction reads it once it holds the row lock, so what another writer published while the save
 * ran its hooks and checks is in it, and stays when the change is published.
 *
 * The other writer's save is made from inside this save's own hooks: after the save read the
 * Single, before it takes the lock, with no waiting on time. Both hooks between the two are used,
 * since the save's values are judged between them: a save made after that is judged again, one made
 * before it is not. The hooks open no transaction, so this runs on SQLite's one connection too.
 *
 * Two controls: a collection entry's held save, which reads its row the same way, and a Single's
 * save that names the version it was read at, which is refused.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineSingle,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { DOCUMENT_VERSION_KEY } from "../../../lib/system-columns";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

/** One language. */
const SITE = "hsrl_site";
/** Three languages: the fields saved here are shared by all of them. */
const PAGE = "hsrl_page";
const ENTRIES = "hsrl_entries";
const EDITOR = { id: "hsrl-editor", email: "hsrl-editor@example.test" };

type Doc = Record<string, unknown>;

/** The save's hooks between its read of the Single and its row lock, in their order. */
const HOOKS = ["beforeValidate", "beforeChange"] as const;
type Hook = (typeof HOOKS)[number];

/** Another writer's save, landed by the next save that reaches `at`, once. */
let meanwhile: { at: Hook; land: () => Promise<unknown> } | undefined;

let current: TestNextly | undefined;
afterEach(async () => {
  meanwhile = undefined;
  await current?.destroy();
  current = undefined;
});

const landing = Object.fromEntries(
  HOOKS.map(at => [
    at,
    [
      async ({ data }: { data?: unknown }) => {
        if (meanwhile?.at === at) {
          const { land } = meanwhile;
          meanwhile = undefined;
          await land();
        }
        return data;
      },
    ],
  ])
);

const anyone = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};

const fields = () => [
  text({ name: "title", localized: false }),
  text({ name: "intro", localized: false }),
  group({
    name: "details",
    fields: [
      text({ name: "label", localized: false }),
      number({ name: "rank", access: { update: () => false } }),
    ],
  }),
  repeater({
    name: "slides",
    fields: [text({ name: "caption" }), number({ name: "place" })],
  }),
];

const lifecycle = {
  status: true,
  versions: { drafts: true },
  hooks: landing,
};

async function boot(
  dialect: TestDialect,
  languages: boolean
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    ...(languages
      ? { localization: { locales: ["en", "fr", "de"], defaultLocale: "en" } }
      : {}),
    singles: [
      defineSingle({
        slug: SITE,
        ...lifecycle,
        access: anyone,
        fields: fields(),
      }),
      defineSingle({
        slug: PAGE,
        localized: true,
        ...lifecycle,
        access: anyone,
        fields: fields(),
      }),
    ],
    collections: [
      defineCollection({
        slug: ENTRIES,
        ...lifecycle,
        access: { ...anyone, create: () => true },
        fields: fields(),
      }),
    ],
  });
  return current;
}

/** What is saved and read here: a Single by its slug, or the collection's one entry. */
interface Document {
  save(data: Doc, more?: Doc): Promise<unknown>;
  live(): Promise<Doc>;
}

const single = (t: TestNextly, slug: string): Document => ({
  save: (data, more) =>
    t.nextly.updateSingle({
      slug,
      overrideAccess: true,
      ...more,
      data,
    } as never),
  live: async () =>
    (await t.nextly.findSingle({
      slug,
      overrideAccess: true,
    } as never)) as unknown as Doc,
});

const FIRST: Doc = {
  title: "title 1",
  intro: "intro 1",
  details: { label: "label 1", rank: 1 },
  slides: [{ caption: "one", place: 1 }],
};

async function entry(t: TestNextly): Promise<Document> {
  const made = (await t.nextly.create({
    collection: ENTRIES,
    overrideAccess: true,
    data: { ...FIRST, status: "published" },
  } as never)) as unknown as { item: { id: string | number } };
  const id = String(made.item.id);
  return {
    save: (data, more) =>
      t.nextly.update({
        collection: ENTRIES,
        id,
        overrideAccess: true,
        ...more,
        data,
      } as never),
    live: async () =>
      (await t.nextly.findByID({
        collection: ENTRIES,
        id,
        overrideAccess: true,
      } as never)) as unknown as Doc,
  };
}

const PUBLISHED = { status: "published", _overwrite: true };

describe.each(getConfiguredTestDialects())(
  "a held save is built on its document as read under the lock (integration, %s)",
  dialect => {
    describe.each(HOOKS)("published by another writer at %s", at => {
      it.each([
        ["a Single", SITE, false],
        ["a Single with languages", PAGE, true],
        ["a collection entry", undefined, false],
      ] as const)(
        "keeps what another writer published, %s",
        async (_name, slug, languages) => {
          const t = await boot(dialect, languages);
          const document = slug ? single(t, slug) : await entry(t);
          if (slug) await document.save({ ...FIRST, ...PUBLISHED });

          meanwhile = {
            at,
            land: async () =>
              document.save({
                intro: "intro 2",
                slides: [
                  ...((await document.live()).slides as Doc[]),
                  { caption: "two", place: 2 },
                ],
                ...PUBLISHED,
              }),
          };
          await document.save({ title: "title 2", _overwrite: true });
          // The other writer's save landed, and this one is held.
          expect(meanwhile).toBeUndefined();
          expect(await document.live()).toMatchObject({
            title: "title 1",
            intro: "intro 2",
          });

          await document.save({ ...PUBLISHED });
          const live = await document.live();
          expect(live).toMatchObject({ title: "title 2", intro: "intro 2" });
          expect((live.slides as Doc[]).map(slide => slide.caption)).toEqual([
            "one",
            "two",
          ]);
        },
        60_000
      );
    });

    // The label is the editor's to change and the rank is not: a group is stored whole, so the
    // rank the change holds is the one published when the save took its lock.
    it("holds a value its writer may not change as it is published", async () => {
      const t = await boot(dialect, false);
      const site = single(t, SITE);
      await userWhoMay(t, EDITOR.id, "read", [SITE]);
      await grantTo(t, EDITOR.id, "update", [SITE]);
      await site.save({ ...FIRST, ...PUBLISHED });

      meanwhile = {
        at: "beforeChange",
        land: () =>
          site.save({ details: { label: "label 1", rank: 2 }, ...PUBLISHED }),
      };
      await site.save(
        { details: { label: "label 2", rank: 1 }, _overwrite: true },
        { overrideAccess: false, user: EDITOR }
      );
      expect(meanwhile).toBeUndefined();

      await site.save({ ...PUBLISHED });
      expect((await site.live()).details).toMatchObject({
        label: "label 2",
        rank: 2,
      });
    }, 60_000);

    it("refuses a held save at a version another writer's publish left behind", async () => {
      const t = await boot(dialect, false);
      const site = single(t, SITE);
      await site.save({ ...FIRST, ...PUBLISHED });
      const version = (await site.live())[DOCUMENT_VERSION_KEY];

      meanwhile = {
        at: "beforeChange",
        land: () => site.save({ intro: "intro 2", ...PUBLISHED }),
      };
      await expect(
        site.save({ title: "title 2", [DOCUMENT_VERSION_KEY]: version })
      ).rejects.toMatchObject({ code: "STALE_VERSION", statusCode: 409 });

      expect(await site.live()).toMatchObject({
        title: "title 1",
        intro: "intro 2",
      });
    }, 60_000);
  }
);
