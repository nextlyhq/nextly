/**
 * `nextly.fields.check` beside the save it speaks for: what it refuses the save doesn't take, and
 * what it lets pass the save stores, all of it and nothing else.
 *
 * - a rule is told the ID an item of a field group and a Single are stored under, and what is
 *   stored beside a field, as the save tells it;
 * - what a rule asks about the entry around a group is there when the group is cleared;
 * - a value the site fills in for a new entry is held to its field too;
 * - a link is looked up in the language that is changed;
 * - no read hook's words are completed into what is to be saved;
 * - who may save is asked in the language that is saved, the site's own where none is named;
 * - a protected date given as it is read is no change of it.
 *
 * A few hundred made-up changes are held to the save in `check-input-made-up`.
 *
 * What separates a correct check from a plausible broken one: a rule asked with less than the save
 * asks it with answers otherwise, for one shape of field and not for another.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  relationship,
  repeater,
  text,
} from "../../../../config";
import { Nextly } from "../../../../direct-api/nextly";
import type { CheckFieldsArgs } from "../../../../direct-api/namespaces/fields";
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
type Asker = {
  user: { id?: unknown } | null;
  id?: string;
  data?: Item;
  locale?: string;
  locales?: readonly string[];
};
const adas = ({ user }: Asker) => user?.id === "ada";

const PAGES = "cas-pages";
const HOME = "cas-home";
const WORDED = "cas-worded";
const CARD = "cas-card";
const OTHER = "cas-other";
/** Changed by the editor in the site's own language alone. */
const ENGLISH = "cas-english";
/** A change of a live one waits beside it. */
const WAITING = "cas-waiting";
const ENGLISH_HOME = "cas-english-home";
const inEnglish = ({ locale, locales }: Asker) =>
  locale === "en" && locales?.length === 1;

/** The ID a rule lets through, set by the row that asks. */
let allowed = "";
const byId = ({ user, id }: Asker) => adas({ user }) || id === allowed;
const card = () => [
  text({ name: "note" }),
  text({ name: "own", access: { update: byId } }),
  text({ name: "hush", access: { read: adas } }),
  text({
    name: "said",
    access: {
      update: ({ user, data }: Asker) =>
        adas({ user }) || data?.hush === "open",
    },
  }),
  date({ name: "day", access: { update: adas } }),
];

describe.each(getConfiguredTestDialects())(
  "a check and the save it speaks for (%s)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: CARD, fields: card() }),
          defineFieldGroup({ slug: OTHER, fields: [text({ name: "note" })] }),
        ],
        collections: [
          defineCollection({
            slug: WAITING,
            dbName: "cas_waiting",
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "alone", component: CARD } as never),
              fieldGroup({
                name: "list",
                component: CARD,
                repeatable: true,
              } as never),
            ],
          }),
          defineCollection({
            slug: ENGLISH,
            dbName: "cas_english",
            localized: true,
            access: { update: inEnglish },
            fields: [text({ name: "title", localized: true })],
          }),
          defineCollection({
            slug: WORDED,
            dbName: "cas_worded",
            localized: true,
            access: { read: () => ({ title: { equals: "offen" } }) },
            fields: [text({ name: "title", localized: true })],
          }),
          defineCollection({
            slug: PAGES,
            dbName: "cas_pages",
            localized: true,
            hooks: {
              afterRead: [
                ({ data }: { data?: Item }) => {
                  const box = data?.box as Item | undefined;
                  if (box?.note)
                    box.note = `${String(box.note)}, as it is read`;
                  return data;
                },
              ],
            } as never,
            fields: [
              text({ name: "title" }),
              text({ name: "flag" }),
              text({
                name: "brief",
                maxLength: 6,
                defaultValue: (data: Item) => `of ${String(data.title)}`,
              } as never),
              text({
                name: "unseen",
                maxLength: 6,
                access: { read: adas },
                defaultValue: (data: Item) => `of ${String(data.title)}`,
              } as never),
              group({
                name: "guarded",
                access: {
                  update: ({ user, data }: Asker) =>
                    adas({ user }) || data?.flag === "yes",
                },
                fields: [text({ name: "old" })],
              } as never),
              group({
                name: "box",
                fields: [text({ name: "note" }), text({ name: "more" })],
              }),
              repeater({
                name: "lines",
                fields: [
                  text({ name: "a" }),
                  text({ name: "b", maxLength: 5 }),
                  text({ name: "c", access: { update: adas } }),
                ],
              }),
              relationship({ name: "worded", relationTo: WORDED }),
              fieldGroup({ name: "alone", component: CARD } as never),
              fieldGroup({
                name: "list",
                component: CARD,
                repeatable: true,
              } as never),
              fieldGroup({
                name: "either",
                components: [CARD, OTHER],
              } as never),
              group({
                name: "holder",
                fields: [
                  fieldGroup({ name: "held", component: CARD } as never),
                ],
              }),
            ],
          }),
        ],
        singles: [
          defineSingle({
            slug: ENGLISH_HOME,
            localized: true,
            access: { update: inEnglish },
            fields: [text({ name: "note", localized: true })],
          }),
          defineSingle({
            slug: HOME,
            fields: [
              text({ name: "note" }),
              text({ name: "own", access: { update: byId } }),
            ],
          }),
        ],
      });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      const may: [string, string][] = [PAGES, ENGLISH, WAITING].flatMap(
        (slug): [string, string][] => [
          ["read", slug],
          ["create", slug],
          ["update", slug],
        ]
      );
      await giveRole(
        t,
        "ed",
        await role(t, "cas-editor", [
          ...may,
          ["read", WORDED],
          ["read", HOME],
          ["update", HOME],
          ["read", ENGLISH_HOME],
          ["update", ENGLISH_HOME],
        ])
      );
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const ed = () => new Nextly({ user: { id: "ed" } });
    const made = async (
      collection: string,
      data: Item,
      locale?: string
    ): Promise<string> =>
      String(
        (
          (
            await t.nextly.create({
              collection,
              data,
              ...(locale === undefined ? {} : { locale }),
            })
          ).item as { id: unknown }
        ).id
      );
    const stored = async (
      collection: string,
      id: string,
      locale = "en"
    ): Promise<Item> =>
      JSON.parse(
        JSON.stringify(
          await t.nextly.findByID({
            collection,
            id,
            locale,
            fallbackLocale: false,
            depth: 0,
            draft: true,
            status: "all",
            showHiddenFields: true,
            overrideAccess: true,
          })
        )
      ) as Item;
    async function checked(args: CheckFieldsArgs) {
      const answer = await ed().fields.check(args);
      if (answer.kind !== "checked") throw new Error(answer.kind);
      return answer;
    }
    const told = async (args: CheckFieldsArgs) =>
      (await checked(args)).problems.map(({ path, code }) => [path, code]);
    const NOT_YOURS = "FIELD_NOT_YOURS_TO_CHANGE";

    it("tells a rule the ID an item is stored under, and none for one held in a group", async () => {
      const values = { note: "n", own: "o" };
      const id = await made(PAGES, {
        title: "T",
        alone: values,
        list: [values, values],
        either: { _componentType: CARD, ...values },
        holder: { held: values },
      });
      const now = await stored(PAGES, id);
      const [first, second] = now.list as Item[];
      const [either] = now.either as Item[];
      const change = {
        alone: { own: "x" },
        list: [
          { id: first.id, own: "x" },
          { id: second.id, own: "x" },
        ],
        either: { own: "x" },
        holder: { held: { own: "x" } },
      };
      const all = [
        "alone.own",
        "list[0].own",
        "list[1].own",
        "either.own",
        "holder.held.own",
      ];
      for (const [mine, path] of [
        [(now.alone as Item).id, "alone.own"],
        [first.id, "list[0].own"],
        [second.id, "list[1].own"],
        [either.id, "either.own"],
      ] as const) {
        allowed = String(mine);
        const answer = await told({ collection: PAGES, id, data: change });
        expect(answer).toEqual(
          all.filter(each => each !== path).map(each => [each, NOT_YOURS])
        );
      }
    });

    it("tells a rule the ID a Single is stored under", async () => {
      await t.nextly.updateSingle({
        slug: HOME,
        data: { note: "n", own: "o", _overwrite: true },
      });
      const { id } = (await t.nextly.findSingle({ slug: HOME })) as Item;
      const ask = () => told({ single: HOME, data: { own: "x" } });
      allowed = String(id);
      expect(await ask()).toEqual([]);
      allowed = "another";
      expect(await ask()).toEqual([["own", NOT_YOURS]]);
    });

    it("lets a rule read what is stored beside a field where the save does", async () => {
      const open = { note: "n", hush: "open", said: "s" };
      const id = await made(PAGES, {
        title: "T",
        alone: open,
        list: [open, { ...open, hush: "shut" }],
      });
      const [first, second] = (await stored(PAGES, id)).list as Item[];
      const data = {
        alone: { said: "x" },
        list: [
          { id: first.id, said: "x" },
          { id: second.id, said: "x" },
        ],
      };
      const answer = await checked({ collection: PAGES, id, data });
      expect(answer.problems.map(({ path }) => path)).toEqual(["list[1].said"]);
      await ed().update({
        collection: PAGES,
        id,
        data: { ...answer.data, _overwrite: true },
      });
      expect(await stored(PAGES, id)).toMatchObject({
        alone: { said: "x" },
        list: [{ said: "x" }, { said: "s" }],
      });
    });

    it("clears a group by a rule that asks about the entry around it", async () => {
      const guarded = { old: "o" };
      const yes = await made(PAGES, { title: "T", flag: "yes", guarded });
      const no = await made(PAGES, { title: "T", flag: "no", guarded });
      const clear = { guarded: null };
      expect(await told({ collection: PAGES, id: yes, data: clear })).toEqual(
        []
      );
      expect(await told({ collection: PAGES, id: no, data: clear })).toEqual([
        ["guarded", NOT_YOURS],
      ]);
      // By what the same change makes of it, too.
      expect(
        await told({
          collection: PAGES,
          id: no,
          data: { ...clear, flag: "yes" },
        })
      ).toEqual([]);
    });

    it("changes the one item of a field that takes several field groups", async () => {
      const id = await made(PAGES, {
        title: "T",
        either: { _componentType: CARD, note: "n", hush: "h" },
      });
      const { data, problems } = await checked({
        collection: PAGES,
        id,
        data: { either: { note: "x" } },
      });
      expect(problems).toEqual([]);
      const before = (await stored(PAGES, id)).either as Item[];
      await ed().update({
        collection: PAGES,
        id,
        data: { ...data, _overwrite: true },
      });
      const now = (await stored(PAGES, id)).either as Item[];
      expect(now).toMatchObject([
        { id: before[0].id, _componentType: CARD, note: "x", hush: "h" },
      ]);
    });

    it("holds what the site fills in for a new entry to its field", async () => {
      expect(await told({ collection: PAGES, data: { title: "abc" } })).toEqual(
        []
      );
      const data = { title: "much too long" };
      const { problems } = await checked({ collection: PAGES, data });
      expect(problems).toMatchObject([
        { path: "brief", code: "TOO_LONG" },
        // One she can't see: no word of which.
        { path: "", code: "TOO_LONG" },
      ]);
      expect(JSON.stringify(problems)).not.toContain("unseen");
      await expect(
        ed().create({ collection: PAGES, data })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      // Given, it is hers to answer for; the other is the site's still.
      expect(
        await told({ collection: PAGES, data: { ...data, brief: "b" } })
      ).toEqual([["", "TOO_LONG"]]);
      // An entry that is there takes none.
      const id = await made(PAGES, { title: "T" });
      expect(await told({ collection: PAGES, id, data })).toEqual([]);
    });

    it("asks who may save in the language that is saved", async () => {
      const id = await made(ENGLISH, { title: "T" });
      const targets = [
        {
          check: { collection: ENGLISH, id, data: { title: "x" } },
          save: (locale: Item) =>
            ed().update({
              collection: ENGLISH,
              id,
              data: { title: "x", _overwrite: true },
              ...locale,
            }),
        },
        {
          check: { single: ENGLISH_HOME, data: { note: "x" } },
          save: (locale: Item) =>
            ed().updateSingle({
              slug: ENGLISH_HOME,
              data: { note: "x", _overwrite: true },
              ...locale,
            }),
        },
      ];
      for (const { check, save } of targets) {
        for (const locale of [{}, { locale: "en" }]) {
          const answer = await ed().fields.check({ ...check, ...locale });
          expect(answer).toMatchObject({ kind: "checked", problems: [] });
          await save(locale);
        }
        const german = { locale: "de" };
        const answer = await ed().fields.check({ ...check, ...german });
        expect(answer.kind).toBe("not-allowed");
        await expect(save(german)).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    });

    it.each([
      ["an entry that is changed at once", PAGES, {}],
      ["a live entry whose change waits", WAITING, { status: "published" }],
    ])(
      "takes a protected date given as it is read for no change of %s",
      async (_of, collection, status) => {
        const values = { note: "n", day: "2026-12-31T09:00:00.000Z" };
        const id = await made(collection, {
          title: "T",
          alone: values,
          list: [values],
          ...status,
        });
        const before = await stored(collection, id);
        const [row] = before.list as Item[];
        const { day } = before.alone as Item;
        const change = (given: unknown) => ({
          alone: { note: "x", day: given },
          list: [{ id: row.id, note: "x", day: given }],
        });
        const { data, problems } = await checked({
          collection,
          id,
          data: change(day),
        });
        expect(problems).toEqual([]);
        await ed().update({
          collection,
          id,
          data: { ...data, _overwrite: true },
        });
        const kept = { note: "x", day };
        expect(await stored(collection, id)).toMatchObject({
          alone: kept,
          list: [kept],
        });
        // The control: another date is a change, which the rule refuses.
        const moved = change("2027-01-01T09:00:00.000Z");
        expect(await told({ collection, id, data: moved })).toEqual([
          ["alone.day", NOT_YOURS],
          ["list[0].day", NOT_YOURS],
        ]);
      }
    );

    it("looks a link up in the language that is changed", async () => {
      const target = await made(WORDED, { title: "closed" });
      await t.nextly.update({
        collection: WORDED,
        id: target,
        locale: "de",
        data: { title: "offen", _overwrite: true },
      });
      const id = await made(PAGES, { title: "T" });
      const ask = (locale: string) =>
        told({ collection: PAGES, id, locale, data: { worded: target } });
      expect(await ask("de")).toEqual([]);
      expect(await ask("en")).toEqual([["worded", "LINK_NOT_FOUND"]]);
    });

    it("completes a change with what is stored, and not with what a read hook makes of it", async () => {
      const id = await made(PAGES, {
        title: "T",
        box: { note: "stored", more: "m" },
      });
      // The control: her read runs the hook.
      const read = (await ed().findByID({ collection: PAGES, id })) as Item;
      expect(read.box).toMatchObject({ note: "stored, as it is read" });
      const { data } = await checked({
        collection: PAGES,
        id,
        data: { box: { more: "x" } },
      });
      expect(data).toEqual({ box: { note: "stored", more: "x" } });
    });

    it("answers for thousands of rows, taken away, refused and new", async () => {
      const count = 3000;
      const lines = Array.from({ length: count }, () => ({
        a: "a",
        c: "stored c",
      }));
      const id = await made(PAGES, { title: "T", lines });
      const rows = (await stored(PAGES, id)).lines as Item[];
      const { problems } = await checked({
        collection: PAGES,
        id,
        data: {
          lines: [
            ...rows.slice(0, 1000).map(row => ({ id: row.id, c: "x" })),
            ...rows.slice(2000).map(row => ({ id: row.id })),
            ...rows.slice(0, 1000).map(() => ({ b: "too long" })),
          ],
        },
        removeRows: rows.slice(1000, 2000).map(row => String(row.id)),
      });
      const counts = new Map<string, number>();
      for (const { code } of problems) {
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
      expect(Object.fromEntries(counts)).toEqual({
        [NOT_YOURS]: 1000,
        ROW_NOT_YOURS_TO_REMOVE: 1000,
        TOO_LONG: 1000,
      });
    }, 30_000);
  }
);
