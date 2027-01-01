/**
 * A translated field inside a group with no name keeps one value per language.
 *
 * A group with no name is layout only: its fields are stored on the row as if they were the
 * collection's own. Code-first config refuses one, and so does the Builder's create, but the
 * Builder takes one in a change to an existing collection's fields — the path tested here. A translated field among them needs its own translation column, as any
 * other translated field has; without one it is stored once on the main row, and a save in a
 * second language overwrites the first language's value.
 *
 * @module domains/i18n/__tests__/localized-in-unnamed-group.integration.test
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";

// As every installation stores translations: per language (`storage-layout`).
perLanguageStorageSuite();

interface Entries {
  createEntry(
    params: {
      collectionName: string;
      overrideAccess?: boolean;
      locale?: string;
    },
    data: Record<string, unknown>
  ): Promise<{ success: boolean; data: unknown }>;
  updateEntry(
    params: {
      collectionName: string;
      entryId: string;
      overrideAccess?: boolean;
      locale?: string;
    },
    data: Record<string, unknown>
  ): Promise<{ success: boolean; message?: string }>;
  getEntry(params: {
    collectionName: string;
    entryId: string;
    overrideAccess?: boolean;
    locale?: string;
  }): Promise<{ success: boolean; data: unknown }>;
}

interface CollectionsHandler {
  createCollection(data: Record<string, unknown>): Promise<{
    success: boolean;
    message?: string;
  }>;
  getEntryService(): Entries;
}

/** The collection's own translated field, and one inside a group with no name. */
const FIELDS = [
  { name: "heading", type: "text" },
  { type: "group", fields: [{ name: "subtitle", type: "text" }] },
];

describeEachDialect(
  "a translated field inside a group with no name",
  dialect => {
    let current: TestNextly;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    beforeEach(async () => {
      // The Builder's create runs its migrations in development only.
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        collections: [],
        localization: { locales: ["en", "es"], defaultLocale: "en" },
      });
    });

    afterEach(async () => {
      await current.destroy();
      vi.unstubAllEnvs();
    });

    function handler(): CollectionsHandler {
      return current.getService(
        "collectionsHandler"
      ) as unknown as CollectionsHandler;
    }

    async function read(
      id: string,
      locale: string
    ): Promise<Record<string, unknown>> {
      const got = await handler().getEntryService().getEntry({
        collectionName: "posts",
        entryId: id,
        overrideAccess: true,
        locale,
      });
      expect(got.success, JSON.stringify(got)).toBe(true);
      const data = got.data as Record<string, unknown>;
      return { heading: data.heading, subtitle: data.subtitle };
    }

    it("keeps one value per language in a collection", async () => {
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [FIELDS[0]],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);
      // The Builder's own change, which lays out the group with no name.
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "posts" },
        { fields: FIELDS, confirmed: true, schemaVersion: 1 }
      );

      const entries = handler().getEntryService();
      const english = await entries.createEntry(
        { collectionName: "posts", overrideAccess: true, locale: "en" },
        { heading: "Hello", subtitle: "In English" }
      );
      expect(english.success, JSON.stringify(english)).toBe(true);
      const id = String((english.data as { id: unknown }).id);
      const spanish = await entries.updateEntry(
        {
          collectionName: "posts",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        { heading: "Hola", subtitle: "En español", _overwrite: true }
      );
      expect(spanish.success, JSON.stringify(spanish)).toBe(true);

      // The second language's save must not overwrite the first's. The collection's own field
      // (`heading`) is the control: it already keeps both.
      expect(await read(id, "en")).toEqual({
        heading: "Hello",
        subtitle: "In English",
      });
      expect(await read(id, "es")).toEqual({
        heading: "Hola",
        subtitle: "En español",
      });
    });

    it("keeps a value stored before translation as the default language's", async () => {
      // Untranslated first: the field inside the group with no name is stored on the row, as a
      // site upgraded from before this fix holds it.
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: false,
        fields: [FIELDS[0]],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "posts" },
        { fields: FIELDS, confirmed: true, schemaVersion: 1 }
      );
      const entries = handler().getEntryService();
      const stored = await entries.createEntry(
        { collectionName: "posts", overrideAccess: true },
        { heading: "Hello", subtitle: "Kept" }
      );
      expect(stored.success, JSON.stringify(stored)).toBe(true);
      const id = String((stored.data as { id: unknown }).id);

      // Translation turned on: the value on the row must become the default language's.
      await dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "posts" },
        { fields: FIELDS, confirmed: true, schemaVersion: 2, localized: true }
      );
      expect((await read(id, "en")).subtitle).toBe("Kept");

      const spanish = await entries.updateEntry(
        {
          collectionName: "posts",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        { heading: "Hola", subtitle: "En español", _overwrite: true }
      );
      expect(spanish.success, JSON.stringify(spanish)).toBe(true);
      expect((await read(id, "en")).subtitle).toBe("Kept");
      expect((await read(id, "es")).subtitle).toBe("En español");
    });

    it("keeps one value per language in a field group", async () => {
      await dispatchComponents(
        "createComponent",
        {},
        {
          slug: "lug_parts",
          label: "Parts",
          localized: true,
          fields: [FIELDS[0]],
        }
      );
      // The Builder's own change, which lays out the group with no name, at the version its
      // editor loaded the field group at.
      const loaded = await (
        current.getService("fieldGroupRegistryService") as unknown as {
          getComponentBySlug(
            slug: string
          ): Promise<{ schemaVersion?: number } | null>;
        }
      ).getComponentBySlug("lug_parts");
      await dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "lug_parts" },
        {
          fields: FIELDS,
          confirmed: true,
          schemaVersion: loaded?.schemaVersion,
        }
      );
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [
          FIELDS[0],
          { name: "part", type: "component", component: "lug_parts" },
        ],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);

      const entries = handler().getEntryService();
      const english = await entries.createEntry(
        { collectionName: "posts", overrideAccess: true, locale: "en" },
        { heading: "Hello", part: { heading: "Part", subtitle: "In English" } }
      );
      expect(english.success, JSON.stringify(english)).toBe(true);
      const id = String((english.data as { id: unknown }).id);
      const spanish = await entries.updateEntry(
        {
          collectionName: "posts",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        {
          heading: "Hola",
          part: { heading: "Parte", subtitle: "En español" },
          _overwrite: true,
        }
      );
      expect(spanish.success, JSON.stringify(spanish)).toBe(true);

      const partIn = async (locale: string) => {
        const got = await entries.getEntry({
          collectionName: "posts",
          entryId: id,
          overrideAccess: true,
          locale,
        });
        expect(got.success, JSON.stringify(got)).toBe(true);
        const part = (got.data as Record<string, unknown>).part as
          | Record<string, unknown>
          | undefined;
        return { heading: part?.heading, subtitle: part?.subtitle };
      };

      expect(await partIn("en")).toEqual({
        heading: "Part",
        subtitle: "In English",
      });
      expect(await partIn("es")).toEqual({
        heading: "Parte",
        subtitle: "En español",
      });
    });

    // A JSON-backed child's value reaches the companion through the serializer the main row's
    // write uses, and the serializer must find the child among the fields a row holds: matched
    // against the top-level list alone, a child of a group with no name is written raw, and
    // SQLite binds a bare `true` as 1.
    it("writes a field group's json child inside the group as JSON", async () => {
      await dispatchComponents(
        "createComponent",
        {},
        {
          slug: "lug_parts",
          label: "Parts",
          localized: true,
          fields: [{ name: "flag", type: "json", localized: true }],
        }
      );
      const loaded = await (
        current.getService("fieldGroupRegistryService") as unknown as {
          getComponentBySlug(
            slug: string
          ): Promise<{ schemaVersion?: number; tableName: string } | null>;
        }
      ).getComponentBySlug("lug_parts");
      await dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "lug_parts" },
        {
          fields: [{ type: "group", fields: [{ name: "flag", type: "json" }] }],
          confirmed: true,
          schemaVersion: loaded?.schemaVersion,
        }
      );
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [{ name: "part", type: "component", component: "lug_parts" }],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);

      const entries = handler().getEntryService();
      const english = await entries.createEntry(
        { collectionName: "posts", overrideAccess: true, locale: "en" },
        { part: { flag: true } }
      );
      expect(english.success, JSON.stringify(english)).toBe(true);

      const rows = await (
        current.adapter as unknown as {
          executeQuery<R>(statement: string): Promise<R[]>;
        }
      ).executeQuery<{ flag: unknown }>(
        `SELECT ${q("flag")} AS flag FROM ${q(loaded!.tableName)}_locales`
      );
      // JSON `true`, read back as each database keeps a JSON column (text on SQLite, parsed on
      // MySQL and PostgreSQL); the bind a raw value takes wrote `1`.
      expect(rows.map(row => parsedValue(row.flag))).toEqual([true]);
    });

    // A Single's write of only a field group's translated child inside the group with no name is
    // one language's write: the child is kept per language, so the event names that language and
    // its documents carry the language's value, as a write of a child beside the group does.
    // A named group's text inside the group with no name is kept per language as its overlay, so
    // an edit to it alone is one language's write too.
    it.each([
      {
        what: "a translated child",
        inside: { name: "subtitle", type: "text" },
        value: (words: string): unknown => words,
        read: (part: Record<string, unknown> | undefined) => part?.subtitle,
      },
      {
        what: "a named group's translated text",
        inside: {
          name: "card",
          type: "group",
          fields: [{ name: "caption", type: "text" }],
        },
        value: (words: string): unknown => ({ caption: words }),
        read: (part: Record<string, unknown> | undefined) =>
          (part?.card as Record<string, unknown> | undefined)?.caption,
      },
    ])(
      "names the language of a Single's edit to a field group's $what inside the group",
      async ({ inside, value, read }) => {
        const partFields = [
          { name: "heading", type: "text", localized: false },
          { type: "group", fields: [inside] },
        ];
        await dispatchComponents(
          "createComponent",
          {},
          {
            slug: "lug_parts",
            label: "Parts",
            localized: true,
            fields: [partFields[0]],
          }
        );
        const loaded = await (
          current.getService("fieldGroupRegistryService") as unknown as {
            getComponentBySlug(
              slug: string
            ): Promise<{ schemaVersion?: number } | null>;
          }
        ).getComponentBySlug("lug_parts");
        await dispatchComponents(
          "applyComponentSchemaChanges",
          { slug: "lug_parts" },
          {
            fields: partFields,
            confirmed: true,
            schemaVersion: loaded?.schemaVersion,
          }
        );
        const created = (await dispatchSingles(
          "createSingle",
          {},
          {
            slug: "hero",
            label: "Hero",
            localized: true,
            fields: [
              { name: "part", type: "component", component: "lug_parts" },
            ],
          }
        )) as Response;
        expect(created.status, await created.clone().text()).toBeLessThan(300);

        const singles = current.getService("singleEntryService") as unknown as {
          update(
            slug: string,
            data: Record<string, unknown>,
            options: { locale: string; overrideAccess: boolean }
          ): Promise<{ success: boolean }>;
        };
        const english = await singles.update(
          "hero",
          {
            part: { heading: "Part", [inside.name]: value("In English") },
            _overwrite: true,
          },
          { locale: "en", overrideAccess: true }
        );
        expect(english.success, JSON.stringify(english)).toBe(true);
        const before = new Set(
          (await current.adapter.select<{ id: string }>("nextly_events")).map(
            row => row.id
          )
        );

        const spanish = await singles.update(
          "hero",
          {
            part: { heading: "Part", [inside.name]: value("En español") },
            _overwrite: true,
          },
          { locale: "es", overrideAccess: true }
        );
        expect(spanish.success, JSON.stringify(spanish)).toBe(true);

        const events = (
          await current.adapter.select<{ id: string; payload: unknown }>(
            "nextly_events"
          )
        )
          .filter(row => !before.has(row.id))
          .map(
            row =>
              (typeof row.payload === "string"
                ? JSON.parse(row.payload)
                : row.payload) as {
                resource: { kind: string; slug: string; locale?: string };
                data: Record<string, unknown>;
              }
          )
          .filter(
            e => e.resource.kind === "single" && e.resource.slug === "hero"
          );
        expect(events.length, JSON.stringify(events)).toBeGreaterThan(0);
        for (const event of events) {
          expect(event.resource.locale, JSON.stringify(event.resource)).toBe(
            "es"
          );
          expect(
            read(event.data.part as Record<string, unknown> | undefined),
            JSON.stringify(event.data)
          ).toBe("En español");
        }
      }
    );

    // A rich text inside the group with no name is stored per language as serialized JSON, as a
    // top-level one is, and read back as the document it is, in one language and in every one:
    // the read finds its definition through the group, as the translations table holds it.
    it("reads a field group's rich text inside the group with no name back as a document", async () => {
      const lexical = (words: string) => ({
        root: {
          type: "root",
          version: 1,
          format: "",
          indent: 0,
          direction: null,
          children: [
            {
              type: "paragraph",
              version: 1,
              format: "",
              indent: 0,
              direction: null,
              children: [
                {
                  type: "text",
                  version: 1,
                  text: words,
                  format: 0,
                  detail: 0,
                  mode: "normal",
                  style: "",
                },
              ],
            },
          ],
        },
      });
      const fields = [
        { name: "heading", type: "text" },
        {
          type: "group",
          fields: [{ name: "body", type: "richText", localized: true }],
        },
      ];
      await dispatchComponents(
        "createComponent",
        {},
        {
          slug: "lug_notes",
          label: "Notes",
          localized: true,
          fields: [fields[0]],
        }
      );
      const loaded = await (
        current.getService("fieldGroupRegistryService") as unknown as {
          getComponentBySlug(
            slug: string
          ): Promise<{ schemaVersion?: number } | null>;
        }
      ).getComponentBySlug("lug_notes");
      await dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "lug_notes" },
        { fields, confirmed: true, schemaVersion: loaded?.schemaVersion }
      );
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [
          FIELDS[0],
          { name: "note", type: "component", component: "lug_notes" },
        ],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);

      const entries = handler().getEntryService();
      const english = await entries.createEntry(
        { collectionName: "posts", overrideAccess: true, locale: "en" },
        { heading: "Hello", note: { heading: "Note", body: lexical("Said") } }
      );
      expect(english.success, JSON.stringify(english)).toBe(true);
      const id = String((english.data as { id: unknown }).id);

      /** Every value held under `body`, at any depth of `value`. */
      const bodies = (value: unknown): unknown[] => {
        if (Array.isArray(value)) return value.flatMap(bodies);
        if (value === null || typeof value !== "object") return [];
        return Object.entries(value).flatMap(([key, inner]) =>
          key === "body"
            ? inner !== null &&
              typeof inner === "object" &&
              !("root" in inner) &&
              !Array.isArray(inner)
              ? Object.values(inner) // a language-keyed map
              : [inner]
            : bodies(inner)
        );
      };
      for (const locale of ["en", "all"]) {
        const got = await entries.getEntry({
          collectionName: "posts",
          entryId: id,
          overrideAccess: true,
          locale,
        });
        expect(got.success, JSON.stringify(got)).toBe(true);
        const found = bodies(got.data);
        expect(
          found.length,
          `${locale}: ${JSON.stringify(got.data)}`
        ).toBeGreaterThan(0);
        // Each one a document, not its serialized text.
        for (const body of found.filter(b => b !== null && b !== undefined)) {
          expect(typeof body, `${locale}: ${JSON.stringify(body)}`).toBe(
            "object"
          );
        }
        expect(
          found.some(
            b =>
              b !== null &&
              typeof b === "object" &&
              JSON.stringify(b).includes("Said")
          ),
          `${locale}: ${JSON.stringify(got.data)}`
        ).toBe(true);
      }
    });
  }
);
