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
 * - and a few hundred made-up changes, their rules made up too, are each checked and then saved:
 *   the two agree on every value that was given.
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
type Asker = {
  user: { id?: unknown } | null;
  id?: string;
  data?: Item;
};
const adas = ({ user }: Asker) => user?.id === "ada";

const PAGES = "cas-pages";
const HOME = "cas-home";
const WORDED = "cas-worded";
const CARD = "cas-card";
const OTHER = "cas-other";
const MIXED = "cas-mixed";
/** The same, whose published entries keep a change as a draft that waits. */
const HELD = "cas-held";
const PART = "cas-part";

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
];

/** How a field's rule answers in the case at hand. */
type Answer = "yes" | "no" | "byId" | "bySibling" | "byStored";
/** The rules of the made-up fields, drawn anew for each case. */
const drawn = new Map<string, Answer>();
const drawnRule =
  (field: string, operation: string) =>
  ({ user, id, data }: Asker): boolean => {
    if (user?.id === "ada") return true;
    switch (drawn.get(`${field}.${operation}`)) {
      case "no":
        return false;
      case "byId":
        return id !== undefined && id.charCodeAt(0) % 2 === 0;
      case "bySibling":
        return data?.a === "yes";
      case "byStored":
        return data?.c === "stored c";
      default:
        return true;
    }
  };
/** Of the person alone: a field whose read rule asks about the entry is told of to nobody. */
const drawnRead =
  (field: string) =>
  ({ user }: Asker): boolean =>
    user?.id === "ada" || drawn.get(`${field}.read`) !== "no";
const NAMES = ["a", "b", "c", "d"] as const;
const OPERATIONS = ["read", "create", "update"] as const;
const PLACES = ["top", "box", "lines", "part"] as const;
/**
 * Four fields whose rules are drawn: a plain one, one with a bound, which an item of a field group
 * requires, and two with a default, the first of which rules ask about.
 */
const drawnFields = (place: (typeof PLACES)[number], isTranslated = false) =>
  NAMES.map(name => {
    const field = `${place}.${name}`;
    return text({
      name,
      ...(name === "b" ? { maxLength: 5, required: place === "part" } : {}),
      ...(name === "c" ? { defaultValue: "stored c" } : {}),
      ...(name === "d"
        ? {
            maxLength: 8,
            defaultValue: (data: Item) => `d${String(data.a ?? "")}`,
          }
        : {}),
      ...(isTranslated && name === "a" ? { localized: true } : {}),
      access: {
        read: drawnRead(field),
        create: drawnRule(field, "create"),
        update: drawnRule(field, "update"),
      },
    } as never);
  });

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
          defineFieldGroup({ slug: PART, fields: drawnFields("part", true) }),
        ],
        collections: [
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
          ...[MIXED, HELD].map(slug =>
            defineCollection({
              slug,
              dbName: slug.replace("-", "_"),
              ...(slug === HELD
                ? { status: true, versions: { drafts: true } }
                : {}),
              localized: true,
              fields: [
                text({ name: "title" }),
                ...drawnFields("top", true),
                group({ name: "box", fields: drawnFields("box") }),
                repeater({ name: "lines", fields: drawnFields("lines") }),
                fieldGroup({ name: "alone", component: PART } as never),
                fieldGroup({
                  name: "list",
                  component: PART,
                  repeatable: true,
                } as never),
                group({
                  name: "holder",
                  fields: [
                    fieldGroup({ name: "held", component: PART } as never),
                  ],
                }),
              ],
            })
          ),
        ],
        singles: [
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
      const may: [string, string][] = [PAGES, MIXED, HELD].flatMap(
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
      drawn.clear();
      drawn.set("lines.c.update", "no");
      const count = 3000;
      const lines = Array.from({ length: count }, () => ({
        a: "a",
        c: "stored c",
      }));
      const id = await made(MIXED, { title: "T", lines });
      const rows = (await stored(MIXED, id)).lines as Item[];
      const { problems } = await checked({
        collection: MIXED,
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

    it("agrees with the save on made-up changes, by made-up rules", async () => {
      const dice = random(5);
      const { below, one } = dice;
      const found: unknown[] = [];
      const counts = { passed: 0, refused: 0, failed: 0, made: 0, removed: 0 };
      const all = (name: string): Item =>
        Object.fromEntries(NAMES.map(each => [each, `${name} ${each}`]));
      const start = (): Item => ({
        title: "T",
        ...all("stored"),
        b: "b",
        d: "d",
        box: { ...all("stored"), b: "b", d: "d" },
        lines: [0, 1, 2].map(() => ({ ...all("stored"), b: "b", d: "d" })),
        alone: { ...all("stored"), b: "b", d: "d" },
        list: [0, 1, 2].map(() => ({ ...all("stored"), b: "b", d: "d" })),
        holder: { held: { ...all("stored"), b: "b", d: "d" } },
      });
      for (let i = 0; i < CASES; i += 1) {
        drawn.clear();
        for (const place of PLACES) {
          for (const name of NAMES) {
            for (const operation of OPERATIONS) {
              // Most reads are allowed: what she isn't shown she can't name.
              const answer: Answer =
                operation === "read"
                  ? one<Answer>([...Array<Answer>(9).fill("yes"), "no"])
                  : one<Answer>([
                      ...Array<Answer>(12).fill("yes"),
                      "no",
                      "byId",
                      "bySibling",
                      "byStored",
                    ]);
              drawn.set(`${place}.${name}.${operation}`, answer);
            }
          }
        }
        const locale = one(["en", "de"]);
        const isNew = below(4) === 0;
        const collection = one([MIXED, HELD]);
        const isLive = collection === HELD && below(3) > 0;
        const id = isNew
          ? undefined
          : await made(
              collection,
              { ...start(), ...(isLive ? { status: "published" } : {}) },
              locale
            );
        if (id !== undefined && isLive && below(2) === 0) {
          // A change of somebody who may do all of it waits already.
          await t.nextly.update({
            collection,
            id,
            locale,
            data: { title: "waits", _overwrite: true },
          });
        }
        const before =
          id === undefined ? {} : await stored(collection, id, locale);
        const asked = {
          collection,
          locale,
          ...(id === undefined ? {} : { id }),
          ...madeUp(before, dice),
        };
        const { data, problems } = await checked(asked);
        const errorOf = async (): Promise<
          { id: string } | { error: unknown }
        > => {
          try {
            // A copy: the save fills in what it is handed.
            const sent = structuredClone(data);
            const { item } =
              id === undefined
                ? await ed().create({ collection, locale, data: sent })
                : await ed().update({
                    collection,
                    id,
                    locale,
                    data: { ...sent, _overwrite: true },
                  });
            return { id: String((item as { id: unknown }).id) };
          } catch (error) {
            if (!NextlyError.is(error)) throw error;
            return { error: error.publicData ?? error.code };
          }
        };
        const saved = await errorOf();
        const after =
          "id" in saved
            ? await stored(collection, saved.id, locale)
            : undefined;
        const differs = disagreement({
          asked,
          data,
          problems,
          before,
          after,
          refusal: "error" in saved ? saved.error : undefined,
        });
        if (differs.length > 0) {
          found.push({
            differs,
            asked,
            problems,
            saved,
            rules: Object.fromEntries(
              [...drawn].filter(([, answer]) => answer !== "yes")
            ),
            before,
            after,
          });
        }
        if (isNew) counts.made += 1;
        if (asked.removeRows.length > 0) counts.removed += 1;
        if (after === undefined) counts.failed += 1;
        else if (problems.length > 0) counts.refused += 1;
        else counts.passed += 1;
      }
      expect(found.slice(0, 2)).toEqual([]);
      // Every kind of answer is among them.
      for (const count of Object.values(counts)) {
        expect(count).toBeGreaterThan(CASES / 20);
      }
    }, 120_000);
  }
);

const CASES = 300;

/** Numbers that look random and are the same on every run. */
function random(seed: number) {
  let state = seed;
  const below = (end: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * end);
  };
  const one = <T>(choices: readonly T[]): T =>
    choices[below(choices.length)] as T;
  return { below, one };
}

/** A change of what `before` holds, or a new entry where that is nothing. */
function madeUp(
  before: Item,
  { below, one }: ReturnType<typeof random>
): { data: Item; removeRows: string[] } {
  const removeRows: string[] = [];
  const values = (): Item =>
    Object.fromEntries(
      NAMES.filter(() => below(2) === 0).map(name => [
        name,
        one(["yes", "yes", "new", "new", "new", null, "too long"]),
      ])
    );
  /** An item, or one as a form nobody filled in gives it. */
  const itemOrBlank = (): Item =>
    below(3) === 0 ? { a: one(["", null]), b: "" } : values();
  const rows = (held: unknown): Item[] => {
    const kept = ((held ?? []) as Item[]).flatMap((row): Item[] => {
      if (below(6) > 0) return [{ id: row.id, ...values() }];
      removeRows.push(String(row.id));
      return [];
    });
    if (below(3) === 0) kept.splice(below(kept.length + 1), 0, values());
    return kept;
  };
  const parts: Record<string, () => unknown> = {
    a: () => one(["yes", "new"]),
    b: () => one(["new", "new", "new", "too long"]),
    c: () => "new",
    d: () => one(["new", null]),
    box: values,
    lines: () => rows(before.lines),
    alone: itemOrBlank,
    list: () => rows(before.list),
    holder: () => ({ held: itemOrBlank() }),
  };
  const names = Object.keys(parts).filter(() => below(3) === 0);
  const data = Object.fromEntries(
    (names.length > 0 ? names : ["box"]).map(name => [name, parts[name]?.()])
  );
  return { data, removeRows };
}

/** Each value in `given` with no value in it, by its path. */
function leavesOf(given: unknown, path = ""): [string, unknown][] {
  if (typeof given !== "object" || given === null) return [[path, given]];
  return Object.entries(given).flatMap(([name, value]) =>
    leavesOf(
      value,
      Array.isArray(given)
        ? `${path}[${name}]`
        : path === ""
          ? name
          : `${path}.${name}`
    )
  );
}

const SITES = /(^|\.)(id|_componentType|_order|created_at|updated_at)$/;

/** Where a check and what the save then did don't agree. */
function disagreement({
  asked,
  data,
  problems,
  before,
  after,
  refusal,
}: {
  asked: { data: Item; removeRows: string[] };
  data: Item;
  problems: readonly { path: string; code: string }[];
  before: Item;
  after: Item | undefined;
  /** What the save said, where it was refused. */
  refusal: unknown;
}): string[] {
  const codeAt = new Map(problems.map(({ path, code }) => [path, code]));
  const ofValues = problems.filter(({ code }) =>
    ["TOO_LONG", "REQUIRED"].includes(code)
  );
  if (after === undefined) {
    if (problems.length === 0) return ["refused by the save alone"];
    // Each thing the save names is told, or is in a field she can't see, which has no name.
    const { errors = [] } = (refusal ?? {}) as {
      errors?: { path: string; code: string }[];
    };
    const unseen = problems.some(({ path }) => !/[a-d]$/.test(path));
    return errors.flatMap(({ path, code }) =>
      problems.some(
        each => each.code === code && (each.path === path || unseen)
      ) || problems.some(each => each.path.endsWith(path))
        ? []
        : [`not told of ${path} ${code}`]
    );
  }
  if (ofValues.length > 0) return ["a value the save took is told of"];
  const now = new Map(leavesOf(after));
  const kept = new Map(leavesOf(data));
  const differs: string[] = [];
  const isRowKept = problems.some(
    ({ code }) => code === "ROW_NOT_YOURS_TO_REMOVE"
  );
  const ids = JSON.stringify(after);
  for (const row of asked.removeRows) {
    const isTold = problems.some(({ code, path }) => {
      const list = (before[path] ?? []) as Item[];
      return (
        code === "ROW_NOT_YOURS_TO_REMOVE" &&
        Array.isArray(list) &&
        list.some(({ id }) => id === row)
      );
    });
    if (ids.includes(row) && !isTold) differs.push(`kept row ${row}`);
  }
  // A row that is put back moves the ones after it.
  if (isRowKept) return differs;
  for (const [path] of leavesOf(asked.data)) {
    if (SITES.test(path) || codeAt.get(path) === "UNKNOWN_FIELD") continue;
    // An empty text is no value, however it is kept.
    const valueIn = (all: ReadonlyMap<string, unknown>) =>
      all.get(path) === "" ? null : (all.get(path) ?? null);
    const isStored = valueIn(now) === valueIn(kept);
    const isRefused = codeAt.has(path);
    if (!isStored && !isRefused) differs.push(`dropped ${path}`);
    // Refused, though the save wrote it: unless it is what was there.
    const was = valueIn(new Map(leavesOf(before)));
    if (isStored && isRefused && was !== valueIn(kept)) {
      differs.push(`stored ${path}`);
    }
  }
  return differs;
}
