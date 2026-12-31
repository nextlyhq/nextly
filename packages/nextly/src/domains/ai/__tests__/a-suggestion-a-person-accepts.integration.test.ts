/**
 * A suggestion as a person accepts it: saved as their own draft where the entry keeps one, and as
 * their own live save where it keeps none, which they are told of beforehand.
 *
 * What separates a right answer from one that only looks right: a collection whose drafts are on and
 * can hold none, an entry nobody sees yet in a collection that keeps no drafts beside a live one, and
 * an answer told before that isn't what the save then does.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, password, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  aiSuggestionsShownTo,
  aiSuggestionToAccept,
} from "../ai-run-suggestions";

type Doc = Record<string, unknown>;

/** Keeps a draft beside a live entry. */
const KEEPS = "aia_keeps";
/** Has Draft/Published, and writes a change to a live entry in place. */
const IN_PLACE = "aia_in_place";
/** Has its drafts on, and a password, which no draft can hold. */
const LOCKED = "aia_locked";
/** Has no Draft/Published. */
const PLAIN = "aia_plain";
const ALL = [KEEPS, IN_PLACE, LOCKED, PLAIN];

const EDITOR = "aia-editor";
/** Is shown the entries, and may change none. */
const READER = "aia-reader";
/** May change the entries and publish them. */
const PUBLISHER = "aia-publisher";

/** Whether a hook of the site's publishes whatever is saved. */
let hookPublishes = false;
/** A plugin's own database, as its context has it. */
let pluginDb: PluginContext["db"] | undefined;
const plugin = definePlugin({
  name: "@test/keeps-rows",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    pluginDb = ctx.db;
  },
});

const trusted = { overrideAccess: true } as const;
const drafts = { status: true, versions: { drafts: true } } as const;

describeEachDialect("a suggestion a person accepts", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    const open = {
      access: { read: () => true },
      fields: [text({ name: "title" }), text({ name: "summary" })],
    };
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      plugins: [plugin],
      collections: [
        defineCollection({ slug: KEEPS, ...drafts, ...open }),
        defineCollection({
          slug: IN_PLACE,
          status: true,
          ...open,
          hooks: {
            beforeChange: [
              ({ data }: { data?: Doc }) =>
                hookPublishes ? { ...data, status: "published" } : data,
            ],
          },
        }),
        defineCollection({
          slug: LOCKED,
          ...drafts,
          ...open,
          fields: [...open.fields, password({ name: "pin" })],
        }),
        defineCollection({ slug: PLAIN, ...open }),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
    await userWhoMay(t, EDITOR, "read", ALL);
    await grantTo(t, EDITOR, "update", ALL);
    await userWhoMay(t, READER, "read", ALL);
    await userWhoMay(t, PUBLISHER, "read", ALL);
    await grantTo(t, PUBLISHER, "update", ALL);
    await grantTo(t, PUBLISHER, "publish", ALL);
  }, 300_000);
  afterEach(() => {
    hookPublishes = false;
  });
  afterAll(async () => {
    await t?.destroy();
  });

  const make = async (collection: string, status?: string): Promise<string> => {
    const { item } = await t.nextly.create({
      collection,
      data: {
        title: "A heron",
        summary: "Before",
        ...(status === undefined ? {} : { status }),
      },
      ...trusted,
    });
    return String((item as Doc).id);
  };
  const asked = {
    field: "summary",
    proposed: "From AI",
    reads: [],
    madeFor: EDITOR,
  };
  const person = (id: string) => ({ user: { id } }) as never;
  const toAccept = (collection: string, id: string, who = EDITOR) =>
    aiSuggestionToAccept(person(who), { collection, id }, asked);
  /** The summary a visitor reads, or null where they are shown no such entry. */
  const visible = async (collection: string, id: string): Promise<unknown> => {
    const { items } = await t.nextly.find({
      collection,
      where: { id: { equals: id } },
      overrideAccess: false,
    } as never);
    return (items[0] as Doc | undefined)?.summary ?? null;
  };
  /** The entry as its editor finds it, any waiting draft in place. */
  const edited = async (collection: string, id: string): Promise<Doc> =>
    (await t.nextly.findByID({
      collection,
      id,
      status: "all",
      draft: true,
      ...trusted,
    } as never)) as Doc;

  it.each([
    ["beside a live entry that keeps drafts", KEEPS, "published", "Before"],
    ["on an entry nobody sees yet", KEEPS, "draft", null],
    ["on one whose collection keeps no drafts", IN_PLACE, "draft", null],
  ])(
    "is their draft %s, and says beforehand that nothing goes live",
    async (_what, collection, status, seen) => {
      const id = await make(collection, status);
      const [told] = await aiSuggestionsShownTo(
        person(EDITOR),
        { collection, id },
        [asked]
      );
      expect(told).toEqual({ current: "Before", goesLive: false });
      const found = await toAccept(collection, id);
      expect(found).toMatchObject({ current: "Before", goesLive: false });
      expect(await found?.save()).toMatchObject({ keptBack: [] });
      expect(await visible(collection, id)).toBe(seen);
      expect(await edited(collection, id)).toMatchObject({
        summary: "From AI",
      });
    }
  );

  it.each([
    ["a live entry whose collection keeps no drafts", IN_PLACE, "published"],
    ["a live entry whose fields allow no draft", LOCKED, "published"],
    ["an entry without Draft/Published", PLAIN, undefined],
  ])(
    "is their own live save on %s, and says so beforehand",
    async (_what, collection, status) => {
      const id = await make(collection, status);
      const [told] = await aiSuggestionsShownTo(
        person(EDITOR),
        { collection, id },
        [asked]
      );
      expect(told).toEqual({ current: "Before", goesLive: true });
      const found = await toAccept(collection, id);
      expect(found).toMatchObject({ current: "Before", goesLive: true });
      expect(await visible(collection, id)).toBe("Before");
      await found?.save();
      expect(await visible(collection, id)).toBe("From AI");
    }
  );

  it("is one version of the entry, theirs, which putting back the one before it undoes", async () => {
    const id = await make(KEEPS, "published");
    const history = async () =>
      (
        await t.nextly.versions.list({ collection: KEEPS, id, ...trusted })
      ).items.map(({ versionNo, createdBy }) => ({ versionNo, createdBy }));
    const [before] = await history();
    await (await toAccept(KEEPS, id))?.save();
    const [accepted, ...earlier] = await history();
    expect(accepted?.createdBy).toBe(EDITOR);
    expect(earlier).toEqual([before]);
    await t.nextly.versions.restore({
      collection: KEEPS,
      id,
      versionNo: Number(before?.versionNo),
      _overwrite: true,
      ...trusted,
    });
    expect(await edited(KEEPS, id)).toMatchObject({ summary: "Before" });
  });

  it("stays the draft they were told of though a hook publishes it and they may publish", async () => {
    const id = await make(IN_PLACE, "draft");
    const found = await toAccept(IN_PLACE, id, PUBLISHER);
    expect(found?.goesLive).toBe(false);
    hookPublishes = true;
    await expect(found?.save()).rejects.toMatchObject({
      publicMessage:
        "This would change what visitors see, and only a draft can be saved here. Nothing was saved.",
    });
    expect(await visible(IN_PLACE, id)).toBeNull();
    // Their own save of it goes live there, so it is the accept's hold that refuses.
    await t.nextly.update({
      collection: IN_PLACE,
      id,
      data: { summary: "By hand", _overwrite: true },
      user: { id: PUBLISHER },
      overrideAccess: false,
    } as never);
    expect(await visible(IN_PLACE, id)).toBe("By hand");
  });

  describe("with what the plugin writes beside it", () => {
    const db = () => {
      if (pluginDb === undefined) throw new Error("the plugin never started");
      return pluginDb;
    };

    it.each([
      ["a draft", KEEPS],
      ["a live save", IN_PLACE],
    ])(
      "stands or falls as one, for %s, and is written once",
      async (_what, collection) => {
        const id = await make(collection, "published");
        const failing = await toAccept(collection, id);
        await expect(
          failing?.save({
            db: db(),
            write: () => Promise.reject(new Error("no such row")),
          })
        ).rejects.toThrow();
        expect(await edited(collection, id)).toMatchObject({
          summary: "Before",
        });
        let writes = 0;
        const found = await toAccept(collection, id);
        await found?.save({
          db: db(),
          write: () => {
            writes += 1;
            return Promise.resolve();
          },
        });
        expect(writes).toBe(1);
        expect(await edited(collection, id)).toMatchObject({
          summary: "From AI",
        });
      }
    );

    it("is refused, with nothing saved, for a database that is no plugin's", async () => {
      const id = await make(KEEPS, "published");
      const found = await toAccept(KEEPS, id);
      await expect(
        found?.save({ db: {}, write: () => Promise.resolve() })
      ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
      expect(await edited(KEEPS, id)).toMatchObject({ summary: "Before" });
    });
  });

  it("changes nothing where the entry went live after they were told it would stay a draft", async () => {
    const id = await make(IN_PLACE, "draft");
    const found = await toAccept(IN_PLACE, id);
    expect(found?.goesLive).toBe(false);
    await t.nextly.update({
      collection: IN_PLACE,
      id,
      data: { status: "published", _overwrite: true },
      ...trusted,
    } as never);
    await expect(found?.save()).rejects.toMatchObject({ statusCode: 409 });
    expect(await visible(IN_PLACE, id)).toBe("Before");
  });

  describe("on a live entry that keeps no drafts", () => {
    it("is nobody's who may not save it themselves", async () => {
      const id = await make(IN_PLACE, "published");
      expect(await toAccept(IN_PLACE, id, READER)).toBeNull();
      expect(await toAccept(IN_PLACE, id)).not.toBeNull();
    });

    it("is refused to an API key that may change the entry, before anything is looked up", async () => {
      const id = await make(IN_PLACE, "published");
      const byKey = (entry: string) =>
        aiSuggestionToAccept(
          {
            user: { id: EDITOR },
            authenticatedScope: {
              actorType: "apiKey",
              permissions: [`read-${IN_PLACE}`, `update-${IN_PLACE}`],
            },
          } as never,
          { collection: IN_PLACE, id: entry },
          asked
        );
      for (const entry of [id, "no-such-entry"]) {
        await expect(byKey(entry)).rejects.toMatchObject({
          statusCode: 403,
          publicMessage: "Only a signed-in person can accept an AI suggestion.",
        });
      }
      expect(await visible(IN_PLACE, id)).toBe("Before");
    });
  });
});
