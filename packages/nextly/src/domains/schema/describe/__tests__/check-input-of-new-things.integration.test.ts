/**
 * `nextly.fields.check` of what a save makes, a new entry or a new item of a field group: judged
 * as the save judges it, each answer beside the save itself.
 *
 * - a rule on a new entry's field reads the defaults of the fields left out, as does one on a new
 *   item's, whose rules the save asks before it fills them in as well;
 * - a default the rules take away leaves its field empty, a required one among them;
 * - an item of a field that needs none, with nothing in it, is left out, whatever it requires;
 * - a draft's required fields wait for publishing, but not those of an item saved by itself, or of
 *   what that holds;
 * - a decimal of an item is read as its own row holds it;
 * - a title and an address nobody gave are those the create makes, for the rules and the fields too;
 * - an address the collection can't store is told of, given to a new entry or to one that is stored;
 * - an item of a field that offers field groups by a list says which it is, where the list has one;
 * - a field's own `validate` is run by the save alone, at every depth;
 * - what a draft still needs is what publishing it is refused for, at every depth, without the
 *   fields the writer isn't told of.
 *
 * What separates a correct check from a plausible broken one: each of these is a create that goes
 * through where a check by the given values alone refuses it, or the other way round.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../../config";
import { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  giveRole,
  role,
} from "../../../workflows/__tests__/helpers/step-harness";

perLanguageStorageSuite();

type Item = Record<string, unknown>;
type Asker = { user: { id?: unknown } | null; data?: Item };

const RULED = "cnt-ruled";
const BLOCKS = "cnt-blocks";
const DRAFTS = "cnt-drafts";
const NEEDY = "cnt-needy";
const RULED_ITEM = "cnt-ruled-item";
const CARD = "cnt-card";
const WRAP = "cnt-wrap";
const VOUCHED = "cnt-vouched";
const NAMED = "cnt-named";
const LOCKED = "cnt-locked";
const PATHS = "cnt-paths";
const NOT_YOURS = "FIELD_NOT_YOURS_TO_CHANGE";

/** How often a field's own `validate` was run. */
let vouches = 0;

/** A field with a default, one its rule gives where that is left, and one it doesn't. */
const ruled = () => [
  text({ name: "sort", defaultValue: "public" }),
  text({
    name: "ifPublic",
    access: { create: ({ data }: Asker) => data?.sort === "public" },
  } as never),
  text({
    name: "unlessPublic",
    access: { create: ({ data }: Asker) => data?.sort !== "public" },
  } as never),
];

describe.each(getConfiguredTestDialects())(
  "a check of what a save makes (%s)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({ slug: RULED_ITEM, fields: ruled() }),
          defineFieldGroup({
            slug: VOUCHED,
            fields: [
              text({
                name: "word",
                maxLength: 9,
                validate: () => {
                  vouches += 1;
                  return "Nobody vouches for this";
                },
              }),
            ],
          }),
          defineFieldGroup({
            slug: CARD,
            fields: [
              text({ name: "word", required: true }),
              text({ name: "short", maxLength: 4 }),
              text({ name: "tone", defaultValue: "calm" }),
              checkbox({ name: "wide" }),
              number({
                name: "rate",
                dbType: "decimal",
                precision: 20,
                scale: 19,
                min: 0.000986,
              } as never),
            ],
          }),
          defineFieldGroup({
            slug: WRAP,
            fields: [
              text({ name: "note" }),
              group({
                name: "part",
                fields: [
                  fieldGroup({ name: "held", component: CARD } as never),
                ],
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: NAMED,
            dbName: "cnt_named",
            fields: [
              text({ name: "title", required: true, maxLength: 12 }),
              text({ name: "name" }),
              text({
                name: "ifExample",
                access: {
                  create: ({ data }: Asker) => data?.title === "example",
                },
              } as never),
            ],
          }),
          defineCollection({
            slug: LOCKED,
            dbName: "cnt_locked",
            fields: [
              text({ name: "title" }),
              text({
                name: "slug",
                required: true,
                unique: true,
                access: { create: ({ user }: Asker) => user?.id === "ada" },
              } as never),
            ],
          }),
          defineCollection({
            slug: PATHS,
            dbName: "cnt_paths",
            db: { slugPaths: true },
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: RULED,
            dbName: "cnt_ruled",
            fields: [
              text({ name: "title" }),
              ...ruled(),
              text({
                name: "needed",
                required: true,
                defaultValue: "n",
                access: { create: ({ data }: Asker) => data?.title !== "none" },
              } as never),
              fieldGroup({ name: "one", component: RULED_ITEM } as never),
              fieldGroup({
                name: "many",
                component: RULED_ITEM,
                repeatable: true,
              } as never),
              group({
                name: "box",
                fields: [
                  fieldGroup({ name: "held", component: RULED_ITEM } as never),
                ],
              }),
            ],
          }),
          defineCollection({
            slug: DRAFTS,
            dbName: "cnt_drafts",
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "wrap", component: WRAP } as never),
              group({
                name: "box",
                fields: [
                  fieldGroup({ name: "held", component: CARD } as never),
                ],
              }),
            ],
          }),
          defineCollection({
            slug: NEEDY,
            dbName: "cnt_needy",
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title", required: true }),
              text({ name: "name" }),
              group({
                name: "seo",
                fields: [
                  text({ name: "line", required: true }),
                  text({
                    name: "quiet",
                    required: true,
                    admin: { hidden: true },
                  }),
                ],
              }),
              repeater({
                name: "parts",
                fields: [
                  text({ name: "words", required: true }),
                  text({ name: "note" }),
                ],
              }),
              fieldGroup({ name: "hero", component: CARD } as never),
              fieldGroup({
                name: "zone",
                components: [CARD, WRAP],
                repeatable: true,
              } as never),
            ],
          }),
          defineCollection({
            slug: BLOCKS,
            dbName: "cnt_blocks",
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "hero", component: CARD } as never),
              fieldGroup({ name: "only", components: [CARD] } as never),
              group({
                name: "vouched",
                fields: [
                  fieldGroup({ name: "held", component: VOUCHED } as never),
                ],
              }),
              repeater({
                name: "vouchers",
                fields: [
                  fieldGroup({ name: "held", component: VOUCHED } as never),
                ],
              }),
              fieldGroup({
                name: "cards",
                component: CARD,
                repeatable: true,
              } as never),
              group({
                name: "box",
                fields: [
                  fieldGroup({ name: "held", component: CARD } as never),
                ],
              }),
            ],
          }),
        ],
      });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      const may = [RULED, BLOCKS, DRAFTS, NEEDY, NAMED, LOCKED, PATHS].flatMap(
        (slug): [string, string][] => [
          ["read", slug],
          ["create", slug],
          ["update", slug],
        ]
      );
      await giveRole(t, "ed", await role(t, "cnt-editor", may));
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const ed = () => new Nextly({ user: { id: "ed" } });
    const stored = async (collection: string, id: string): Promise<Item> =>
      JSON.parse(
        JSON.stringify(
          await t.nextly.findByID({
            collection,
            id,
            depth: 0,
            status: "all",
            overrideAccess: true,
          })
        )
      ) as Item;

    /** What the check tells of, and what the save then stores or refuses. */
    async function both(collection: string, data: Item, id?: string) {
      const answer = await ed().fields.check({
        collection,
        data,
        ...(id === undefined ? {} : { id }),
      });
      if (answer.kind !== "checked") throw new Error(answer.kind);
      const told = answer.problems.map(({ path, code }) => [path, code]);
      try {
        const { item } =
          id === undefined
            ? await ed().create({ collection, data: answer.data })
            : await ed().update({
                collection,
                id,
                data: { ...answer.data, _overwrite: true },
              });
        const { id: savedId } = item as { id: unknown };
        return { told, saved: await stored(collection, String(savedId)) };
      } catch (error) {
        if (!NextlyError.is(error)) throw error;
        const { errors } = error.publicData as {
          errors: { path: string; code: string }[];
        };
        return { told, refused: errors.map(({ path, code }) => [path, code]) };
      }
    }

    it("asks a new entry's rules with the defaults of what is left out", async () => {
      const both1 = await both(RULED, { title: "T", ifPublic: "x" });
      expect(both1).toMatchObject({
        told: [],
        saved: { sort: "public", ifPublic: "x" },
      });
      const both2 = await both(RULED, { title: "T", unlessPublic: "x" });
      expect(both2).toMatchObject({
        told: [["unlessPublic", NOT_YOURS]],
        saved: { sort: "public", unlessPublic: null },
      });
      // Given, the value itself is what they read.
      const given = { title: "T", sort: "own", unlessPublic: "x" };
      expect(await both(RULED, given)).toMatchObject({
        told: [],
        saved: { unlessPublic: "x" },
      });
      expect(
        await both(RULED, { title: "T", sort: "own", ifPublic: "x" })
      ).toMatchObject({
        told: [["ifPublic", NOT_YOURS]],
        saved: { ifPublic: null },
      });
    });

    it("tells of a required field whose default the rules take away", async () => {
      expect(await both(RULED, { title: "none" })).toEqual({
        told: [["needed", "REQUIRED"]],
        refused: [["needed", "REQUIRED"]],
      });
    });

    it("asks a new item's rules before its defaults are filled in, and after", async () => {
      const values = { ifPublic: "x", unlessPublic: "x" };
      const { told, saved } = await both(RULED, {
        title: "T",
        one: values,
        many: [
          values,
          { sort: "public", ...values },
          { sort: "own", ...values },
        ],
      });
      expect(told).toEqual([
        ["one.ifPublic", NOT_YOURS],
        ["one.unlessPublic", NOT_YOURS],
        ["many[0].ifPublic", NOT_YOURS],
        ["many[0].unlessPublic", NOT_YOURS],
        ["many[1].unlessPublic", NOT_YOURS],
        ["many[2].ifPublic", NOT_YOURS],
      ]);
      expect(saved).toMatchObject({
        one: { sort: "public", ifPublic: null, unlessPublic: null },
        many: [
          { ifPublic: null, unlessPublic: null },
          { ifPublic: "x", unlessPublic: null },
          { ifPublic: null, unlessPublic: "x" },
        ],
      });
      // The same of an entry that is there, which the save gives an item.
      const { item } = await t.nextly.create({
        collection: RULED,
        data: { title: "T" },
      });
      const { id } = item as { id: unknown };
      expect(await both(RULED, { one: values }, String(id))).toMatchObject({
        told: [
          ["one.ifPublic", NOT_YOURS],
          ["one.unlessPublic", NOT_YOURS],
        ],
        saved: { one: { ifPublic: null, unlessPublic: null } },
      });
    });

    it("asks the rules of an item held in a group by what is given alone", async () => {
      const held = { ifPublic: "x", unlessPublic: "x" };
      const { told, saved } = await both(RULED, { title: "T", box: { held } });
      expect(told).toEqual([["box.held.ifPublic", NOT_YOURS]]);
      const now = (saved?.box as Item).held as Item;
      expect(now.ifPublic ?? null).toBeNull();
      expect(now.unlessPublic).toBe("x");
    });

    it("asks nothing of an item with nothing in it, where the field needs none", async () => {
      for (const blank of [
        {},
        { word: "" },
        { word: null, short: "", tone: "calm", wide: false },
      ]) {
        const { told, saved } = await both(BLOCKS, {
          title: "T",
          hero: blank,
          box: { held: blank },
        });
        expect(told).toEqual([]);
        expect(saved?.hero ?? null).toBeNull();
      }
      const { item } = await t.nextly.create({
        collection: BLOCKS,
        data: { title: "T" },
      });
      const id = String((item as { id: unknown }).id);
      expect((await both(BLOCKS, { hero: { word: "" } }, id)).told).toEqual([]);
    });

    it("asks what is required of an item with a value in it, and of every row", async () => {
      const missing = ["REQUIRED"];
      const value = { short: "s" };
      for (const [data, paths] of [
        [{ hero: value }, ["hero.word"]],
        [{ hero: { tone: "loud" } }, ["hero.word"]],
        [{ box: { held: value } }, ["box.held.word"]],
        [{ cards: [{}, { word: "w" }] }, ["cards[0].word"]],
      ] as const) {
        const { told, refused } = await both(BLOCKS, { title: "T", ...data });
        expect(told).toEqual(paths.map(path => [path, ...missing]));
        expect(refused).toHaveLength(paths.length);
      }
    });

    it("lets a draft's required fields wait, but none of what an item's own row holds", async () => {
      const held = { short: "s" };
      const waits = await both(DRAFTS, { title: "T", box: { held } });
      expect(waits.told).toEqual([]);
      expect(waits.saved).toBeDefined();
      const asked = await both(DRAFTS, {
        title: "T",
        wrap: { note: "n", part: { held } },
      });
      expect(asked.told).toEqual([["wrap.part.held.word", "REQUIRED"]]);
      expect(asked.refused).toHaveLength(1);
    });

    it("says what a draft still needs, at every depth, as publishing it is refused for", async () => {
      const asked = async (data: Item, id?: string) => {
        const answer = await ed().fields.check({
          collection: NEEDY,
          data,
          ...(id === undefined ? {} : { id }),
        });
        if (answer.kind !== "checked") throw new Error(answer.kind);
        expect(answer.problems).toEqual([]);
        return answer;
      };
      const given = {
        name: "Ann",
        seo: { line: " " },
        parts: [{ words: "w" }, { note: "n" }],
        // Nothing in it, so the save makes no row of it, and nothing in it is needed.
        hero: { word: "" },
        zone: [{ _componentType: WRAP, note: "n" }],
      };
      const { data, needed } = await asked(given);
      expect(needed).toEqual(["seo.line", "parts[1].words"]);
      const { item } = await ed().create({ collection: NEEDY, data });
      const id = String((item as { id: unknown }).id);
      // The same is said of it once it is stored.
      expect((await asked({}, id)).needed).toEqual(needed);

      const refusal = await t.nextly
        .update({
          collection: NEEDY,
          id,
          data: { status: "published", _overwrite: true },
          overrideAccess: true,
        })
        .then(
          () => [],
          (error: unknown) => {
            if (!NextlyError.is(error)) throw error;
            const { errors } = error.publicData as {
              errors: { path: string }[];
            };
            return errors.map(({ path }) => path);
          }
        );
      // She isn't told of the hidden one, by name or otherwise.
      expect(refusal.filter(path => path !== "seo.quiet")).toEqual(needed);
      expect(refusal).toContain("seo.quiet");

      const rows = (await stored(NEEDY, id)).parts as Item[];
      const parts = [{ id: rows[0]?.id }, { id: rows[1]?.id, words: "x" }];
      const whole = { seo: { line: "l" }, parts };
      expect((await asked(whole, id)).needed).toEqual([]);
    });

    it("judges a new entry with the title and the address the create makes", async () => {
      expect(
        await both(NAMED, { slug: "example", ifExample: "x" })
      ).toMatchObject({
        told: [],
        saved: { title: "example", slug: "example", ifExample: "x" },
      });
      expect(await both(NAMED, { name: "Ann", ifExample: "x" })).toMatchObject({
        told: [["ifExample", NOT_YOURS]],
        saved: { title: "Ann", slug: "ann", ifExample: null },
      });
      // What it makes is held to the field too.
      expect(await both(NAMED, { name: "Much too long" })).toEqual({
        told: [["title", "TOO_LONG"]],
        refused: [["title", "TOO_LONG"]],
      });
    });

    it("tells of an address the collection can't store, given to a new entry or to one that is stored", async () => {
      const { item } = await ed().create({
        collection: PATHS,
        data: { title: "T", slug: "docs/install" },
      });
      const id = String((item as { id: unknown }).id);
      for (const slug of ["docs//install", "admin/pages"]) {
        for (const on of [undefined, id]) {
          expect(await both(PATHS, { title: "T", slug }, on)).toEqual({
            told: [["slug", "INVALID_FORMAT"]],
            refused: [["slug", "INVALID_FORMAT"]],
          });
        }
      }
      // The control: one it can store, and the entry's own sent back.
      expect(
        await both(PATHS, { title: "T", slug: "docs/start" })
      ).toMatchObject({ told: [], saved: { slug: "docs/start" } });
      expect(
        await both(PATHS, { title: "T2", slug: "docs/install" }, id)
      ).toMatchObject({ told: [], saved: { slug: "docs/install" } });
    });

    it("tells of an address the rules take from a new entry", async () => {
      expect(await both(LOCKED, { title: "T" })).toEqual({
        told: [["slug", "REQUIRED"]],
        refused: [["slug", "REQUIRED"]],
      });
    });

    it("asks which field group an item is where its field's list has one", async () => {
      const create = (only: Item) =>
        ed().create({ collection: BLOCKS, data: { title: "T", only } });
      const named = { _componentType: CARD, word: "w" };
      expect(await both(BLOCKS, { title: "T", only: named })).toMatchObject({
        told: [],
        saved: { only: [{ word: "w" }] },
      });
      for (const only of [
        { word: "w" },
        { _componentType: RULED_ITEM, word: "w" },
      ]) {
        const answer = await ed().fields.check({
          collection: BLOCKS,
          data: { title: "T", only },
        });
        if (answer.kind !== "checked") throw new Error(answer.kind);
        expect(answer.problems).toMatchObject([
          {
            path: "only._componentType",
            code: "INVALID_OPTION",
            needs: `an object with _componentType, one of: ${CARD}`,
          },
        ]);
        await expect(create(only)).rejects.toMatchObject({
          code: "VALIDATION_ERROR",
        });
      }
      // One that is there need not say it again.
      const { item } = await t.nextly.create({
        collection: BLOCKS,
        data: { title: "T", only: named },
      });
      const id = String((item as { id: unknown }).id);
      expect(await both(BLOCKS, { only: { word: "x" } }, id)).toMatchObject({
        told: [],
        saved: { only: [{ word: "x" }] },
      });
    });

    it("leaves a field's own validate to the save, in a group and a row too", async () => {
      const held = { word: "w" };
      vouches = 0;
      const data = { title: "T", vouched: { held }, vouchers: [{ held }] };
      const answer = await ed().fields.check({ collection: BLOCKS, data });
      expect(answer).toMatchObject({ kind: "checked", problems: [] });
      expect(vouches).toBe(0);
      // The control: the save runs it, and the check asks everything else.
      expect((await both(BLOCKS, data)).refused).toEqual([
        ["vouched.held.word", "CUSTOM"],
        ["vouchers[0].held.word", "CUSTOM"],
      ]);
      expect(vouches).toBeGreaterThan(0);
      const long = { vouched: { held: { word: "much too long" } } };
      expect((await both(BLOCKS, { title: "T", ...long })).told).toEqual([
        ["vouched.held.word", "TOO_LONG"],
      ]);
    });

    it("reads an item's decimal as its own row holds it", async () => {
      // The bound as a database that keeps a floating-point number reads it back.
      const rate = "0.0009859999999999999";
      const answer = await both(BLOCKS, {
        title: "T",
        hero: { word: "w", rate },
      });
      // Exact elsewhere, where this is below the bound.
      if (dialect === "sqlite") {
        expect(answer.told).toEqual([]);
        expect(answer.saved).toBeDefined();
      } else {
        expect(answer.told).toEqual([["hero.rate", "TOO_LOW"]]);
        expect(answer.refused).toHaveLength(1);
      }
      // In a group it is one JSON value, exact on every database.
      const held = { word: "w", rate };
      const inGroup = await both(BLOCKS, { title: "T", box: { held } });
      expect(inGroup.told).toEqual([["box.held.rate", "TOO_LOW"]]);
      expect(inGroup.refused).toHaveLength(1);
    });
  }
);
