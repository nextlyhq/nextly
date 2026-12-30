/**
 * Every kind of field in a field group goes live with the change that waited, and reads back as it
 * was saved. A list of plain values (chips, a number or a text with `hasMany`) is stored as JSON
 * like every other list: a row per field type says so for an entry and for a Single.
 *
 * What separates a save that does from a plausible wrong one:
 * - a row already stored is updated, not only a new one inserted: each road binds a value its own way;
 * - a list of one item stays a list, and an empty one stays empty;
 * - a read answers the list, not its stored text, and what was read can be sent back;
 * - a list kept per language is stored and read the same way as one on the group's own row;
 * - a change that waited since these lists were read as their text still goes live: the version it
 *   began from holds that text.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  chips,
  code,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  email,
  fieldGroup,
  group,
  json,
  number,
  radio,
  repeater,
  richText,
  select,
  text,
  textarea,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;

const paragraph = (words: string) => ({
  root: {
    type: "root",
    format: "",
    indent: 0,
    version: 1,
    direction: "ltr",
    children: [
      {
        type: "paragraph",
        format: "",
        indent: 0,
        version: 1,
        direction: "ltr",
        textFormat: 0,
        children: [
          {
            type: "text",
            detail: 0,
            format: 0,
            mode: "normal",
            style: "",
            text: words,
            version: 1,
          },
        ],
      },
    ],
  },
});
const options = [
  { label: "A", value: "a" },
  { label: "B", value: "b" },
];
const DAY = "2026-01-05T00:00:00.000Z";
const second = (value: unknown) => new Date(value as string).toISOString();

interface Kind {
  name: string;
  field: unknown;
  was: unknown;
  becomes: unknown;
  /** What the change reads as, where that isn't the value sent. */
  shown?: unknown;
  /** The value read, in the one form every database gives it. */
  as?: (value: unknown) => unknown;
}

/** A field of each built-in kind a field group can hold, with a value and a change of it. */
const KINDS: Kind[] = [
  { name: "text", field: text({ name: "v" }), was: "a", becomes: "b" },
  {
    name: "a text of several values",
    field: text({ name: "v", hasMany: true }),
    was: ["a"],
    becomes: ["b", "c"],
  },
  {
    name: "textarea",
    field: textarea({ name: "v" }),
    was: "a",
    becomes: "b, c",
  },
  {
    name: "email",
    field: email({ name: "v" }),
    was: "a@example.test",
    becomes: "b@example.test",
  },
  { name: "code", field: code({ name: "v" }), was: "a", becomes: "b();" },
  { name: "number", field: number({ name: "v" }), was: 1, becomes: 2 },
  {
    name: "a number of several values",
    field: number({ name: "v", hasMany: true }),
    was: [1],
    becomes: [2, 3],
  },
  {
    name: "decimal",
    field: number({ name: "v", dbType: "decimal", precision: 12, scale: 6 }),
    was: 1.25,
    becomes: 7.25,
    as: Number,
  },
  {
    name: "checkbox, ticked",
    field: checkbox({ name: "v" }),
    was: false,
    becomes: true,
  },
  {
    name: "checkbox, unticked",
    field: checkbox({ name: "v" }),
    was: true,
    becomes: false,
  },
  {
    name: "date",
    field: date({ name: "v" }),
    was: DAY,
    becomes: "2026-01-07T00:00:00.000Z",
    as: second,
  },
  {
    name: "date, a day alone",
    field: date({ name: "v" }),
    was: DAY,
    becomes: "2026-01-07",
    shown: "2026-01-07T00:00:00.000Z",
    as: second,
  },
  {
    name: "date, with an offset",
    field: date({ name: "v" }),
    was: DAY,
    becomes: "2026-01-07T05:00:00+05:00",
    shown: "2026-01-07T00:00:00.000Z",
    as: second,
  },
  {
    name: "date, with milliseconds",
    field: date({ name: "v" }),
    was: DAY,
    becomes: "2026-01-07T04:05:06.289Z",
    // Every database keeps the second, SQLite and MySQL no part of it.
    shown: "2026-01-07T04:05:06",
    as: value => second(value).slice(0, 19),
  },
  {
    name: "select",
    field: select({ name: "v", options }),
    was: "a",
    becomes: "b",
  },
  {
    name: "a select of several values",
    field: select({ name: "v", hasMany: true, options }),
    was: ["a"],
    becomes: ["b", "a"],
  },
  {
    name: "radio",
    field: radio({ name: "v", options }),
    was: "a",
    becomes: "b",
  },
  {
    name: "chips",
    field: chips({ name: "v" }),
    was: ["a"],
    becomes: ["b", "c"],
  },
  {
    name: "json",
    field: json({ name: "v" }),
    was: { a: 1 },
    becomes: { b: [1, null, { c: 2 }] },
  },
  {
    name: "richText",
    field: richText({ name: "v" }),
    was: paragraph("a"),
    becomes: paragraph("b"),
  },
  {
    name: "group",
    field: group({ name: "v", fields: [text({ name: "s" })] }),
    was: { s: "a" },
    becomes: { s: "b" },
  },
  {
    name: "repeater",
    field: repeater({ name: "v", fields: [text({ name: "s" })] }),
    was: [{ s: "a" }],
    becomes: [{ s: "b" }, { s: "c" }],
    as: value => (value as Doc[]).map(row => ({ s: row.s })),
  },
];
/** The lists of plain values, each of which stands on the group's own row and per language. */
const LISTS = [
  { name: "chips", field: chips, one: ["x"], several: ["b", "c"] },
  // Items that read as something else when they stand alone.
  { name: "chips of digits", field: chips, one: ["5"], several: ["1", "true"] },
  { name: "numbers", field: number, one: [7], several: [2, 3] },
  { name: "texts", field: text, one: ["x"], several: ["b", "c"] },
];
const LANGUAGES = ["en", "de", "fr"];

describeEachDialect("a field of each kind in a field group", dialect => {
  let t: TestNextly;
  const api = () =>
    t.nextly as unknown as Record<string, (args: Doc) => Promise<Doc>>;

  beforeAll(async () => {
    const drafts = { status: true, versions: { drafts: true } };
    const listOf = (list: (typeof LISTS)[number], localized: boolean) =>
      list.field({ name: "v", hasMany: true, localized } as never);
    const several = (name: string, component: string) =>
      fieldGroup({ name, component, repeatable: true });
    t = await createTestNextly({
      dialect,
      localization: { locales: LANGUAGES, defaultLocale: "en" },
      fieldGroups: [
        ...KINDS.map(({ field }, i) =>
          defineFieldGroup({ slug: `kind-${i}`, fields: [field as never] })
        ),
        ...LISTS.flatMap((list, i) => [
          defineFieldGroup({
            slug: `shared-${i}`,
            fields: [listOf(list, false)],
          }),
          defineFieldGroup({
            slug: `translated-${i}`,
            fields: [listOf(list, true)],
          }),
        ]),
      ],
      collections: [
        defineCollection({
          slug: "things",
          ...drafts,
          fields: [
            text({ name: "title" }),
            ...KINDS.map((_, i) => several(`kind${i}`, `kind-${i}`)),
          ],
        }),
        ...LISTS.map((_, i) =>
          defineCollection({
            slug: `waiting-entry-${i}`,
            localized: true,
            ...drafts,
            fields: [text({ name: "title" }), several("list", `shared-${i}`)],
          })
        ),
        defineCollection({
          slug: "lists",
          localized: true,
          fields: [
            text({ name: "title" }),
            ...LISTS.flatMap((_, i) => [
              fieldGroup({ name: `shared${i}`, component: `shared-${i}` }),
              fieldGroup({
                name: `translated${i}`,
                component: `translated-${i}`,
              }),
            ]),
          ],
        }),
      ],
      // One Single for each kind, so that a change that can't go live holds back no other row's.
      singles: [
        ...KINDS.map((_, i) =>
          defineSingle({
            slug: `thing-${i}`,
            ...drafts,
            fields: [text({ name: "title" }), several(`kind${i}`, `kind-${i}`)],
          })
        ),
        ...LISTS.map((_, i) =>
          defineSingle({
            slug: `waiting-single-${i}`,
            ...drafts,
            fields: [text({ name: "title" }), several("list", `shared-${i}`)],
          })
        ),
      ],
    } as never);
  }, 120_000);
  afterAll(() => t?.destroy());

  it.each(
    KINDS.flatMap((kind, i) =>
      (["entry", "single"] as const).map(place => ({ ...kind, i, place }))
    )
  )(
    "goes live with the waiting change: $name, $place",
    async ({ i, place, was, becomes, shown, as = value => value }) => {
      const field = `kind${i}`;
      const slug = place === "entry" ? "things" : `thing-${i}`;
      const first = {
        title: "old",
        [field]: [{ v: was }],
        status: "published",
      };
      const id =
        place === "entry"
          ? (
              (await api().create!({ collection: slug, data: first }))
                .item as Doc
            ).id
          : undefined;
      if (place === "single") {
        await api().updateSingle!({
          slug,
          data: { ...first, _overwrite: true },
        });
      }
      const read = async (draft: boolean): Promise<Doc> =>
        place === "entry"
          ? api().findByID!({ collection: slug, id, draft, depth: 0 })
          : api().findSingle!({ slug, draft, depth: 0 });
      const save = (data: Doc) =>
        place === "entry"
          ? api().update!({
              collection: slug,
              id,
              data: { ...data, _overwrite: true },
            })
          : api().updateSingle!({ slug, data: { ...data, _overwrite: true } });
      const values = (doc: Doc) => (doc[field] as Doc[]).map(row => as(row.v));

      const live = await read(false);
      expect(values(live)).toEqual([as(was)]);
      const [stored] = live[field] as Doc[];
      // The stored row changes and a new one stands beside it.
      await save({
        title: "new",
        [field]: [{ ...stored, v: becomes }, { v: becomes }],
      });
      expect(await read(false)).toMatchObject({ title: "old" });
      expect(values(await read(true))).toHaveLength(2);

      await save({ status: "published" });

      const wanted = shown ?? becomes;
      const after = await read(false);
      expect(after).toMatchObject({ title: "new" });
      expect(values(after)).toEqual([wanted, wanted]);
      expect((after[field] as Doc[])[0]!.id).toBe(stored!.id);
    }
  );

  it.each(
    LISTS.flatMap((list, i) =>
      (["shared", "translated"] as const).map(kept => ({ ...list, i, kept }))
    )
  )(
    "keeps a list of one, of several and of none a list: $name, $kept",
    async ({ i, kept, one, several }) => {
      const field = `${kept}${i}`;
      const id = (
        (
          await api().create!({
            collection: "lists",
            data: { title: "a list", [field]: { v: several } },
          })
        ).item as Doc
      ).id;
      /** The list's column as its text, on the group's own row or in the language's. */
      const column = async (locale: string): Promise<unknown> => {
        const q = (name: string) =>
          dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
        const table = `fg_${kept}_${i}`;
        const instances = `SELECT id FROM ${q(table)} WHERE _parent_id = '${id}'`;
        const [row] = await t.adapter.executeQuery<{ as_text: string }>(
          `SELECT CAST(v AS ${dialect === "mysql" ? "CHAR" : "TEXT"}) AS as_text FROM ` +
            (kept === "shared"
              ? `${q(table)} WHERE _parent_id = '${id}'`
              : `${q(`${table}_locales`)} WHERE _locale = '${locale}' AND _parent IN (${instances})`)
        );
        return JSON.parse(row!.as_text);
      };
      const read = async (locale: string): Promise<Doc> => {
        const doc = await api().findByID!({
          collection: "lists",
          id,
          locale,
          fallbackLocale: "none",
          depth: 0,
        });
        const value = doc[field];
        return (Array.isArray(value) ? value[0] : value) as Doc;
      };
      const save = (locale: string, value: Doc) =>
        api().update!({
          collection: "lists",
          id,
          locale,
          data: { [field]: value, _overwrite: true },
        });
      expect((await read("en")).v).toEqual(several);
      // One JSON list, not a text that holds one.
      expect(await column("en")).toEqual(several);

      for (const locale of kept === "shared" ? ["en"] : LANGUAGES) {
        for (const value of [one, [], several, one]) {
          await save(locale, { ...(await read(locale)), v: value });
          expect((await read(locale)).v).toEqual(value);
          expect(await column(locale)).toEqual(value);
        }
        // As a form sends it: what was read goes back as it is.
        await save(locale, await read(locale));
        expect((await read(locale)).v).toEqual(one);
      }
    }
  );

  it.each(
    LISTS.flatMap((list, i) =>
      (["entry", "single"] as const).map(place => ({ ...list, i, place }))
    )
  )(
    "goes live over a version that holds the list as its text: $name, $place",
    async ({ i, place, one, several }) => {
      const slug = `waiting-${place}-${i}`;
      const first = { title: "old", list: [{ v: several }] };
      const published = { ...first, status: "published" };
      let id: unknown;
      if (place === "entry") {
        const made = await api().create!({ collection: slug, data: published });
        id = (made.item as Doc).id;
      } else {
        await api().updateSingle!({
          slug,
          data: { ...published, _overwrite: true },
        });
      }
      const read = async (): Promise<Doc> =>
        place === "entry"
          ? api().findByID!({ collection: slug, id, depth: 0 })
          : api().findSingle!({ slug, depth: 0 });
      const save = (data: Doc) =>
        place === "entry"
          ? api().update!({
              collection: slug,
              id,
              data: { ...data, _overwrite: true },
            })
          : api().updateSingle!({ slug, data: { ...data, _overwrite: true } });
      const live = await read();
      const [stored] = live.list as Doc[];
      await save({ title: "new", list: [{ ...stored, v: one }] });

      // The published version as it was recorded while a read answered the text.
      const versions = await t.adapter.select<Doc>("nextly_versions", {
        where: {
          and: [{ column: "entryId", op: "=", value: String(live.id) }],
        },
      });
      let recorded = 0;
      for (const version of versions) {
        if (version.versionNo == null) continue;
        const held = version.snapshot;
        const snapshot = (
          typeof held === "string" ? JSON.parse(held) : held
        ) as { list: Doc[] };
        for (const row of snapshot.list) row.v = JSON.stringify(row.v);
        await t.adapter.update(
          "nextly_versions",
          { snapshot },
          {
            and: [{ column: "id", op: "=", value: String(version.id) }],
          }
        );
        recorded += 1;
      }
      expect(recorded).toBeGreaterThan(0);

      await save({ status: "published" });

      const after = await read();
      expect(after).toMatchObject({ title: "new" });
      expect((after.list as Doc[]).map(row => row.v)).toEqual([one]);
    }
  );
});
