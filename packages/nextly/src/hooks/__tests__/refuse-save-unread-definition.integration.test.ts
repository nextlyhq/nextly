/**
 * A save is refused, storing nothing, when input cleaning cannot read a definition it needs.
 *
 * Cleaning reaches a field group's nested text only through the group's definition, read from the
 * registry; and it learns the collection's fields from the collection's own registry row. Where
 * either read fails with an error, where the stored fields do not parse, or where a registry is
 * not there to ask, the save stops with an error that says to try again, and no row changes. A
 * definition that is simply not there is not a failure, and the save goes on. Where cleaning is turned off, for the site or for
 * the collection, the save goes ahead whatever the registry would answer.
 *
 * Only what the cleaning step asks the container for is changed (`onCleaningRead`), so a refusal
 * here is that step's and not some other reader's; and each case asserts the change was reached,
 * so none passes or fails without the mechanism it is about.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../config";
import { container } from "../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";
import type { SecurityConfig } from "../../shared/types/config";

const detail = defineFieldGroup({
  slug: "rsu_detail",
  fields: [text({ name: "note" })],
});
const card = defineFieldGroup({
  slug: "rsu_card",
  fields: [
    text({ name: "heading" }),
    fieldGroup({ name: "detail", component: "rsu_detail" }),
  ],
});
const postsWith = (extra: { sanitize?: boolean } = {}) =>
  defineCollection({
    slug: "rsu_posts",
    ...extra,
    fields: [
      text({ name: "title" }),
      fieldGroup({ name: "card", component: "rsu_card" }),
      fieldGroup({ name: "cards", component: "rsu_card", repeatable: true }),
    ],
  });

/**
 * Text cleaning strips, at the top level, in a nested group and in a repeated one. A fresh copy for
 * each save (`dirty()`): cleaning rewrites the data it is handed in place, nested objects included.
 */
const DIRTY = {
  title: "<b>Title</b>",
  card: { heading: "<b>Heading</b>", detail: { note: "<i>Note</i>" } },
  cards: [{ heading: "<b>Row</b>", detail: { note: "<i>Row note</i>" } }],
};

const dirty = (): typeof DIRTY => structuredClone(DIRTY);

type Post = {
  id: string;
  title?: string;
  card?: { heading?: string; detail?: { note?: string } };
  cards?: Array<{ heading?: string; detail?: { note?: string } }>;
};

/** Whether the current call comes from the input-cleaning step. */
const fromCleaning = (): boolean =>
  (new Error().stack ?? "").includes("sanitization-hooks");

type Method = (...args: unknown[]) => unknown;

/**
 * What the cleaning step gets for `token` from the container, with `method` answered by `answer`
 * (or, with no method, no service at all). Counts each time the cleaning step reaches it.
 */
function onCleaningRead(
  token: string,
  method: string | undefined,
  answer?: (real: Method, args: unknown[]) => unknown
): { reached: number } {
  const seen = { reached: 0 };
  const realGet = container.get.bind(container);
  vi.spyOn(container, "get").mockImplementation(((name: string) => {
    if (name !== token || !fromCleaning()) return realGet(name);
    seen.reached += 1;
    if (method === undefined) {
      throw new Error(`service ${name} is not registered`);
    }
    const service = realGet(name) as object;
    return new Proxy(service, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== "function") return value;
        const bound = (value as Method).bind(target);
        return prop === method && answer
          ? (...args: unknown[]) => answer(bound, args)
          : bound;
      },
    });
  }) as typeof container.get);
  return seen;
}

/** The cleaning step's read of a field group's definition fails with an error. */
const failGroupLookup = () =>
  onCleaningRead("fieldGroupRegistryService", "getComponentBySlug", () =>
    Promise.reject(new Error("connection reset"))
  );

let t: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a save whose cleaning cannot read a definition (%s)",
  dialect => {
    async function boot(
      options: { sanitize?: boolean; security?: SecurityConfig } = {}
    ): Promise<TestNextly> {
      t = await createTestNextly({
        dialect,
        collections: [postsWith({ sanitize: options.sanitize })],
        fieldGroups: [detail, card],
        ...(options.security ? { security: options.security } : {}),
      });
      return t;
    }

    // Each case reads its own entry back by id, and a refusal is judged by the count before and
    // after it, so an entry another case left in the database decides nothing here.
    const count = async (app: TestNextly): Promise<number> =>
      (
        (await app.nextly.find({ collection: "rsu_posts" as never }))
          .items as Post[]
      ).length;
    const entry = async (app: TestNextly, id: string): Promise<Post> =>
      (await app.nextly.findByID({
        collection: "rsu_posts" as never,
        id: id as never,
      })) as Post;
    const create = (app: TestNextly, data: unknown) =>
      app.nextly.create({
        collection: "rsu_posts" as never,
        data: data as never,
      });

    const expectRefused = async (save: Promise<unknown>): Promise<void> => {
      const error = await save.then(
        () => undefined,
        (caught: unknown) => caught
      );
      expect(error, "the save is refused").toBeDefined();
      expect((error as { code?: string }).code).toBe("SERVICE_UNAVAILABLE");
    };

    it("stores a save cleaned while the definitions read", async () => {
      const app = await boot();

      const created = await create(app, dirty());

      const stored = await entry(app, (created.item as Post).id);
      expect(stored.title).toBe("Title");
      expect(stored.card).toMatchObject({
        heading: "Heading",
        detail: { note: "Note" },
      });
      expect(stored.cards?.[0]).toMatchObject({
        heading: "Row",
        detail: { note: "Row note" },
      });
    });

    // Each way the cleaning step can fail to read what it needs, for a create.
    const failures: Array<[string, () => { reached: number }]> = [
      ["a field group's definition cannot be read", failGroupLookup],
      [
        "the collection's definition cannot be read",
        () =>
          onCleaningRead(
            "collectionRegistryService",
            "getCollectionBySlug",
            () => Promise.reject(new Error("connection reset"))
          ),
      ],
      [
        "the collection's stored fields do not parse",
        () =>
          onCleaningRead(
            "collectionRegistryService",
            "getCollectionBySlug",
            async (real, args) => {
              const row = (await real(...args)) as object | null;
              return row ? { ...row, fields: "{not json" } : row;
            }
          ),
      ],
      [
        "the field-group registry is not there to ask",
        () => onCleaningRead("fieldGroupRegistryService", undefined),
      ],
      [
        "the collection registry is not there to ask",
        () => onCleaningRead("collectionRegistryService", undefined),
      ],
    ];
    for (const [how, fail] of failures) {
      it(`refuses a create where ${how}, storing nothing`, async () => {
        const app = await boot();
        const before = await count(app);
        const seen = fail();

        await expectRefused(create(app, dirty()));

        expect(
          seen.reached,
          "the cleaning step reached the change"
        ).toBeGreaterThan(0);
        vi.restoreAllMocks();
        expect(await count(app), "no entry was stored").toBe(before);
      });
    }

    it("refuses an update whose field group's definition cannot be read, changing nothing", async () => {
      const app = await boot();
      const created = await create(app, {
        title: "Kept",
        card: { heading: "Kept heading" },
      });
      const id = (created.item as Post).id;
      const seen = failGroupLookup();

      await expectRefused(
        app.nextly.update({
          collection: "rsu_posts" as never,
          id: id as never,
          data: { ...dirty(), _overwrite: true } as never,
        })
      );

      expect(seen.reached).toBeGreaterThan(0);
      vi.restoreAllMocks();
      const stored = await entry(app, id);
      expect(stored.title).toBe("Kept");
      expect(stored.card?.heading).toBe("Kept heading");
    });

    /** The cleaning step's read of the collection fails for the `nth` save it cleans, and no other. */
    const failNthSave = (nth: number) => {
      let saves = 0;
      return onCleaningRead(
        "collectionRegistryService",
        "getCollectionBySlug",
        (real, args) => {
          saves += 1;
          return saves === nth
            ? Promise.reject(new Error("connection reset"))
            : real(...args);
        }
      );
    };

    // A batch is one transaction: a refusal of one of its saves stops it, and none of it stays.
    it("rolls a batch create back whole where one save's cleaning cannot read a definition", async () => {
      const app = await boot();
      const before = await count(app);
      const seen = failNthSave(2);

      const answer = await (
        app.getService("collectionsHandler") as CollectionsHandler
      )
        .getEntryService()
        .createEntries({ collectionName: "rsu_posts", overrideAccess: true }, [
          dirty(),
          dirty(),
          dirty(),
        ])
        .catch((error: unknown) => error);

      expect(
        seen.reached,
        "the cleaning step reached the change"
      ).toBeGreaterThan(1);
      vi.restoreAllMocks();
      expect(
        (answer as { successful?: number }).successful ?? 0,
        "no save is reported stored"
      ).toBe(0);
      expect(await count(app), "no entry was stored").toBe(before);
    });

    it("rolls a batch update back whole where one save's cleaning cannot read a definition", async () => {
      const app = await boot();
      const ids: string[] = [];
      for (const title of ["one", "two", "three"]) {
        ids.push(((await create(app, { title })).item as Post).id);
      }
      const seen = failNthSave(2);

      await (app.getService("collectionsHandler") as CollectionsHandler)
        .getEntryService()
        .updateEntries(
          { collectionName: "rsu_posts", overrideAccess: true },
          ids.map(id => ({ id, data: { title: "changed", _overwrite: true } }))
        )
        .catch((error: unknown) => error);

      expect(seen.reached).toBeGreaterThan(1);
      vi.restoreAllMocks();
      for (const [index, id] of ids.entries()) {
        expect((await entry(app, id)).title, `entry ${index}`).toBe(
          ["one", "two", "three"][index]
        );
      }
    });

    it("saves where a field names a group the registry does not hold, as before", async () => {
      const app = await boot();
      const seen = onCleaningRead(
        "fieldGroupRegistryService",
        "getComponentBySlug",
        () => Promise.resolve(null)
      );

      const created = await create(app, dirty());

      expect(seen.reached).toBeGreaterThan(0);
      vi.restoreAllMocks();
      const stored = await entry(app, (created.item as Post).id);
      expect(stored.title).toBe("Title");
      expect(stored.card?.heading).toBe("<b>Heading</b>");
    });

    for (const [how, options] of [
      [
        "for the whole site",
        { security: { sanitization: { enabled: false } } },
      ],
      ["for the collection", { sanitize: false }],
    ] as const) {
      it(`saves as written where cleaning is off ${how}, whatever the registry would answer`, async () => {
        const app = await boot(options);
        const seen = failGroupLookup();

        const created = await create(app, dirty());

        // Cleaning that is off asks for no definition.
        expect(seen.reached).toBe(0);
        vi.restoreAllMocks();
        const stored = await entry(app, (created.item as Post).id);
        expect(stored.title).toBe("<b>Title</b>");
        expect(stored.card?.heading).toBe("<b>Heading</b>");
      });
    }
  }
);
