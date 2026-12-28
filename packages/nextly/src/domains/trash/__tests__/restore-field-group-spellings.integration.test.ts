/**
 * An entry deleted and restored keeps every field group it held, however the
 * field names its group: `component` or `fieldGroup`, or `components` or
 * `fieldGroups` where an editor chooses. At every place a group can sit, in
 * two languages, on every configured database.
 *
 * Held to the rows themselves, as they were before the delete: what the trash
 * kept, and what the restore put back.
 *
 * @module domains/trash/__tests__/restore-field-group-spellings.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  group,
  repeater,
  text,
  type FieldConfig,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { TRASH_TABLE, type TrashedEntry } from "../../../schemas/trash";

perLanguageStorageSuite();

const PAGES = "spelled_pages";
const OUTER = "spelled_outer";
const INNER = "spelled_inner";
const CARD = "spelled_card";
const QUOTE = "spelled_quote";
const GROUPS = [OUTER, INNER, CARD, QUOTE];

/**
 * Every way a field may name its groups: the keys of one group and of a
 * choice of groups, and the field's type.
 */
const SPELLINGS = [
  { type: "component", single: "component", many: "components" },
  { type: "component", single: "fieldGroup", many: "fieldGroups" },
  { type: "fieldGroup", single: "fieldGroup", many: "fieldGroups" },
] as const;
type Spelling = (typeof SPELLINGS)[number];
type Row = Record<string, unknown>;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    SPELLINGS.map(spelling => ({ dialect, spelling }))
  )
)(
  "an entry whose fields name their groups by `$spelling.single`, of type $spelling.type ($dialect)",
  ({ dialect, spelling }: { dialect: TestDialect; spelling: Spelling }) => {
    const { type, single, many } = spelling;
    /** A field holding one named group. */
    const one = (name: string, slug: string, more: object = {}) =>
      ({ name, type, [single]: slug, ...more }) as unknown as FieldConfig;
    /** A field an editor chooses among groups in. */
    const zone = (name: string, slugs: string[]) =>
      ({
        name,
        type,
        [many]: slugs,
        repeatable: true,
      }) as unknown as FieldConfig;

    async function boot(): Promise<TestNextly> {
      const words = () => [
        text({ name: "words", localized: true }),
        text({ name: "code", localized: false }),
      ];
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: INNER, localized: true, fields: words() }),
          defineFieldGroup({
            slug: OUTER,
            localized: true,
            fields: [
              ...words(),
              one("core", INNER),
              one("cores", INNER, { repeatable: true }),
            ],
          }),
          defineFieldGroup({ slug: CARD, localized: true, fields: words() }),
          defineFieldGroup({ slug: QUOTE, localized: true, fields: words() }),
        ],
        collections: [
          defineCollection({
            slug: PAGES,
            localized: true,
            fields: [
              text({ name: "title", localized: true }),
              one("shell", OUTER),
              one("cards", CARD, { repeatable: true }),
              zone("body", [CARD, QUOTE]),
              group({
                name: "box",
                fields: [one("boxed", CARD)],
              }),
              repeater({
                name: "items",
                fields: [text({ name: "code" }), one("held", CARD)],
              }),
            ],
          }),
        ],
      } as Parameters<typeof createTestNextly>[0]);
      return current;
    }

    const content = (language: string) => {
      const words = (code: string) => ({ words: `${code} ${language}`, code });
      return {
        title: `Page ${language}`,
        shell: {
          ...words("shell"),
          core: words("core"),
          cores: [words("core one"), words("core two")],
        },
        cards: [words("card one"), words("card two")],
        body: [
          { _componentType: CARD, ...words("body card") },
          { _componentType: QUOTE, ...words("body quote") },
        ],
        box: { boxed: words("boxed") },
        items: [{ code: "row", held: words("held") }],
      };
    };

    /** Every row of every group's tables, its languages included, in a fixed order. */
    async function groupRows(t: TestNextly): Promise<Record<string, Row[]>> {
      const tables: Record<string, Row[]> = {};
      for (const { slug, tableName } of (await t
        .getService("fieldGroupRegistryService")
        .getAllComponents()) as { slug: string; tableName: string }[]) {
        if (!GROUPS.includes(slug)) continue;
        for (const table of [tableName, `${tableName}_locales`]) {
          const rows = await t.adapter.select<Row>(table);
          tables[table] = rows.sort((a, b) =>
            JSON.stringify([a.id, a._parent, a._locale]) <
            JSON.stringify([b.id, b._parent, b._locale])
              ? -1
              : 1
          );
        }
      }
      return tables;
    }

    /** The page in each language, as a read answers it. */
    async function readings(t: TestNextly, id: string) {
      const read = async (locale: string) => {
        const {
          updatedAt: _u,
          _rev,
          ...page
        } = (await t.nextly.findByID({
          collection: PAGES,
          id,
          locale,
          depth: 0,
        } as never)) as unknown as Row;
        return page;
      };
      return { en: await read("en"), de: await read("de") };
    }

    /** A page written in both languages. */
    async function page(t: TestNextly): Promise<string> {
      const made = await t.nextly.create({
        collection: PAGES,
        locale: "en",
        data: content("en"),
      } as never);
      const id = String(made.item.id);
      const { en } = await readings(t, id);
      const german = content("de");
      // The same instances, by their ids, in German.
      const withIds = (of: unknown, like: unknown): unknown =>
        Array.isArray(of)
          ? of.map((item, i) => withIds(item, (like as unknown[])?.[i]))
          : of !== null && typeof of === "object"
            ? {
                ...((like as Row | undefined)?.id === undefined
                  ? {}
                  : { id: (like as Row).id }),
                ...Object.fromEntries(
                  Object.entries(of).map(([key, value]) => [
                    key,
                    withIds(value, (like as Row | undefined)?.[key]),
                  ])
                ),
              }
            : of;
      await t.nextly.update({
        collection: PAGES,
        id,
        locale: "de",
        data: {
          ...(withIds(german, en) as Row),
          id: undefined,
          _overwrite: true,
        },
      } as never);
      return id;
    }

    it("is kept whole when deleted, and comes back as it was", async () => {
      const t = await boot();
      const id = await page(t);
      const before = { rows: await groupRows(t), read: await readings(t, id) };
      // The fixture reaches every table, in both languages.
      for (const [table, rows] of Object.entries(before.rows))
        expect(rows.length, table).toBeGreaterThan(0);
      expect(JSON.stringify(before.read.de)).toContain("core two de");

      await t.nextly.delete({ collection: PAGES, id });

      const [record] = await t.adapter.select<{ stored: unknown }>(TRASH_TABLE);
      const stored = (
        typeof record.stored === "string"
          ? JSON.parse(record.stored)
          : record.stored
      ) as TrashedEntry;
      const kept = new Map(
        stored.tables.map(({ table, rows }) => [table, rows])
      );
      for (const [table, rows] of Object.entries(before.rows))
        expect(
          stored.tables
            .filter(each => each.table === table)
            .flatMap(each => each.rows),
          `kept of ${table}`
        ).toHaveLength(rows.length);
      for (const words of [
        "shell de",
        "core two de",
        "body quote en",
        "card one de",
        "boxed",
        "held",
      ])
        expect(JSON.stringify([...kept.values()]), words).toContain(words);
      for (const rows of Object.values(await groupRows(t)))
        expect(rows).toEqual([]);

      const { item } = await t.nextly.trash.restore({ id });

      expect(item).toMatchObject({ restored: true });
      expect(await groupRows(t)).toEqual(before.rows);
      expect(await readings(t, id)).toEqual(before.read);
    });
  }
);
