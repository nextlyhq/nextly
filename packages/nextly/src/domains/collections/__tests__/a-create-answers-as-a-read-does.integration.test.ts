/**
 * What a create hands on, against a read made straight after it, for every
 * field type on every configured database: its answer, its afterChange hook,
 * its event, its first version, and the same from a bulk create, a create in
 * a caller's transaction and a Single's first read.
 *
 * An insert's own row comes back in the driver's form, a checkbox as 1 and a
 * decimal as text, and a read's does not, so the two are only equal where that
 * row was decoded. The read itself is held to fixed values by each field's
 * type: two answers that agree can both be wrong, as two versions once were.
 *
 * @module domains/collections/__tests__/a-create-answers-as-a-read-does.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldType } from "../../../collections/fields/types";
import {
  checkbox,
  chips,
  code,
  date,
  defineCollection,
  defineSingle,
  email,
  group,
  icon,
  json,
  number,
  password,
  radio,
  relationship,
  repeater,
  richText,
  select,
  text,
  textarea,
  upload,
  type FieldConfig,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;
interface Sample {
  fields: FieldConfig[];
  values: Doc;
}

const options = [
  { label: "S", value: "s" },
  { label: "One", value: "1" },
];
const RICH = {
  root: { type: "root", version: 1, children: [], direction: null },
};

/**
 * One sample per field type, by name, so a type added without one fails to
 * compile. The ones left out say why.
 */
const SAMPLES: Record<FieldType, Sample | { leftOut: string }> = {
  text: {
    fields: [text({ name: "txt" }), text({ name: "txtMany", hasMany: true })],
    values: { txt: "1", txtMany: ["1", "b"] },
  },
  textarea: { fields: [textarea({ name: "area" })], values: { area: "0" } },
  richText: { fields: [richText({ name: "rich" })], values: { rich: RICH } },
  email: { fields: [email({ name: "mail" })], values: { mail: "a@b.co" } },
  password: {
    fields: [password({ name: "secret" })],
    values: { secret: "a long passphrase" },
  },
  code: { fields: [code({ name: "snippet" })], values: { snippet: "1" } },
  icon: { fields: [icon({ name: "glyph" })], values: { glyph: "lucide:star" } },
  number: {
    fields: [
      number({ name: "zero" }),
      number({ name: "one" }),
      number({ name: "price", dbType: "decimal" }),
      number({ name: "priceZero", dbType: "decimal" }),
      number({ name: "numMany", hasMany: true }),
    ],
    values: { zero: 0, one: 1, price: 12.5, priceZero: 0, numMany: [0, 3] },
  },
  checkbox: {
    fields: [checkbox({ name: "ticked" }), checkbox({ name: "cleared" })],
    values: { ticked: true, cleared: false },
  },
  date: {
    fields: [date({ name: "day" })],
    values: { day: "2026-03-04T05:06:07.000Z" },
  },
  select: {
    fields: [
      select({ name: "size", options }),
      select({ name: "sizes", options, hasMany: true }),
    ],
    values: { size: "1", sizes: ["s", "1"] },
  },
  radio: { fields: [radio({ name: "pick", options })], values: { pick: "1" } },
  chips: { fields: [chips({ name: "tags" })], values: { tags: ["1", "b"] } },
  json: {
    fields: [json({ name: "data" })],
    values: { data: { flag: false, n: 0, d: "12.50" } },
  },
  group: {
    fields: [
      group({
        name: "box",
        fields: [
          checkbox({ name: "inBox" }),
          number({ name: "boxPrice", dbType: "decimal" }),
        ],
      }),
    ],
    values: { box: { inBox: false, boxPrice: 12.5 } },
  },
  repeater: {
    fields: [
      repeater({
        name: "lines",
        fields: [
          checkbox({ name: "done" }),
          number({ name: "linePrice", dbType: "decimal" }),
        ],
      }),
    ],
    values: { lines: [{ done: true, linePrice: 0 }, { done: false }] },
  },
  relationship: {
    fields: [relationship({ name: "other", relationTo: "others" })],
    values: {},
  },
  upload: {
    fields: [upload({ name: "picture", relationTo: "media" })],
    values: {},
  },
  component: {
    leftOut: "stored in its own table and read back, never from the insert",
  },
  fieldGroup: {
    leftOut: "stored in its own table and read back, never from the insert",
  },
};

const covered = Object.values(SAMPLES).filter(
  (sample): sample is Sample => "fields" in sample
);
const fields = () => [
  text({ name: "title" }),
  ...covered.flatMap(sample => sample.fields),
];
const names = covered.flatMap(({ fields: own }) =>
  own.map(field => String(field.name))
);
const filled: Doc = Object.assign({}, ...covered.map(({ values }) => values));
/** Every field, given nothing: `null` must stay `null`, never `false` or `0`. */
const emptied: Doc = {
  ...Object.fromEntries(names.map(name => [name, null])),
};

/**
 * What each field holds, in its type: what was given, a password never, and
 * nothing as `null`.
 */
const EXPECTED = {
  filled: {
    ...Object.fromEntries(names.map(name => [name, null])),
    ...filled,
    secret: null,
  },
  empty: emptied,
};

/** The fields under test as JSON carries them, which is how every one of these leaves the site. */
const shown = (doc: unknown): Doc => {
  const plain = JSON.parse(JSON.stringify(doc ?? {})) as Doc;
  return Object.fromEntries(names.map(name => [name, plain[name] ?? null]));
};
const parsed = (value: unknown): Doc =>
  (typeof value === "string" ? JSON.parse(value) : value) as Doc;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  [false, true].flatMap(localized =>
    (["filled", "empty"] as const).map(content => ({
      dialect,
      localized,
      content,
    }))
  )
);

describe.each(CASES)(
  "a create ($dialect, translated: $localized, $content)",
  ({
    dialect,
    localized,
    content,
  }: {
    dialect: TestDialect;
    localized: boolean;
    content: "filled" | "empty";
  }) => {
    const values = content === "filled" ? filled : emptied;
    const hooked: Doc[] = [];

    async function boot(): Promise<TestNextly> {
      hooked.length = 0;
      const kind = { status: true, versions: true, localized };
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: "others",
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: "notes",
            ...kind,
            fields: fields(),
            hooks: {
              afterChange: [
                ({ data }: { data?: unknown }) => {
                  hooked.push(structuredClone(data) as Doc);
                },
              ],
            },
          } as Parameters<typeof defineCollection>[0]),
        ],
        singles: [
          defineSingle({
            slug: "home",
            ...kind,
            fields: fields(),
          } as Parameters<typeof defineSingle>[0]),
        ],
      });
      return current;
    }

    const handlerOf = (t: TestNextly) =>
      t.getService("collectionsHandler") as unknown as CollectionsHandler;
    const entriesOf = (t: TestNextly) =>
      handlerOf(t).getEntryService() as CollectionEntryService;

    /** The entry as a read answers it. */
    async function read(t: TestNextly, entryId: string): Promise<Doc> {
      const asRead = await readNow(t, entryId);
      // A repeater's rows are given an id each as they are saved.
      const lines = (asRead.lines as Doc[] | null)?.map(
        ({ id: _id, ...line }) => line
      );
      expect({ ...asRead, lines: lines ?? null }).toEqual(EXPECTED[content]);
      return asRead;
    }

    async function readNow(t: TestNextly, entryId: string): Promise<Doc> {
      const { data } = await handlerOf(t).getEntry({
        collectionName: "notes",
        entryId,
        overrideAccess: true,
        status: "all",
        depth: 0,
      });
      return shown(data);
    }

    /** The document as each thing a create records holds it. */
    async function recorded(t: TestNextly, entryId: string) {
      const versions = await t.adapter.select<Doc>("nextly_versions");
      const events = await t.adapter.select<Doc>("nextly_events");
      return {
        version: shown(
          parsed(
            versions.find(row => row.entryId === entryId && row.versionNo === 1)
              ?.snapshot
          )
        ),
        event: shown(
          parsed(
            events.find(
              row =>
                row.type === "entry.created" &&
                JSON.stringify(row).includes(entryId)
            )?.payload ?? {}
          ).data
        ),
      };
    }

    it("answers, tells its hook and event, and records what a read gives", async () => {
      const t = await boot();
      const created = await handlerOf(t).createEntry(
        { collectionName: "notes", overrideAccess: true },
        { title: "One", ...values }
      );
      expect(created).toMatchObject({ success: true });
      const entryId = (created.data as { id: string }).id;

      const asRead = await read(t, entryId);
      expect(shown(created.data)).toEqual(asRead);
      expect(hooked.map(shown)).toEqual([asRead]);
      expect(await recorded(t, entryId)).toEqual({
        version: asRead,
        event: asRead,
      });
    });

    it("does from a bulk create", async () => {
      const t = await boot();
      const { ids } = await entriesOf(t).createEntries(
        { collectionName: "notes", overrideAccess: true },
        [
          { title: "One", ...values },
          { title: "Two", ...values },
        ]
      );
      expect(ids).toHaveLength(2);
      for (const id of ids) {
        const asRead = await read(t, id);
        expect(await recorded(t, id)).toEqual({
          version: asRead,
          event: asRead,
        });
      }
    });

    it("does from a create in a caller's transaction", async () => {
      const t = await boot();
      const created = await t.adapter.transaction(tx =>
        entriesOf(t).createEntryInTransaction(
          tx as never,
          { collectionName: "notes", overrideAccess: true },
          { title: "One", ...values }
        )
      );
      expect(created).toMatchObject({ success: true });
      const entryId = (created.data as { id: string }).id;

      const asRead = await read(t, entryId);
      expect(shown(created.data)).toEqual(asRead);
      expect(await recorded(t, entryId)).toEqual({
        version: asRead,
        event: asRead,
      });
    });

    it("does from a Single's first read", async () => {
      const t = await boot();
      const read = () =>
        t.nextly.findSingle({
          slug: "home",
          overrideAccess: true,
          status: "all",
        } as Parameters<typeof t.nextly.findSingle>[0]);
      const first = (await read()) as Doc;

      const asRead = shown(await read());
      expect(shown(first)).toEqual(asRead);
      expect((await recorded(t, String(first.id))).version).toEqual(asRead);
    });
  }
);
