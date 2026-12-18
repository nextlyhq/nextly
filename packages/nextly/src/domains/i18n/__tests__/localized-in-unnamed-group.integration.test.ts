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
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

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
  }
);
