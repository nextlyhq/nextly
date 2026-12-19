/**
 * A document's first version against the one its next save records, on a real
 * database of each dialect: the same content is the same stored value.
 *
 * @module domains/versions/__tests__/first-version-stored-like-later.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  checkbox,
  chips,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  number,
  repeater,
  select,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { SingleEntryService } from "../../singles/services/single-entry-service";
import { restoreVersion } from "../restore-version";
import type { VersionsService } from "../versions-service";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** One field of each kind a database may hand back in another shape than it was given. */
const scalars = () => [
  checkbox({ name: "ticked" }),
  checkbox({ name: "cleared" }),
  checkbox({ name: "unset" }),
  number({ name: "zero" }),
  number({ name: "one" }),
  number({ name: "price", dbType: "decimal" }),
  number({ name: "noNumber" }),
  date({ name: "day" }),
  date({ name: "noDay" }),
  select({
    name: "size",
    options: [
      { label: "S", value: "s" },
      { label: "One", value: "1" },
    ],
  }),
  text({ name: "digits" }),
  text({ name: "empty" }),
  text({ name: "missing" }),
  json({ name: "data" }),
  chips({ name: "tags" }),
];

const values = {
  ticked: true,
  cleared: false,
  zero: 0,
  one: 1,
  price: 12.5,
  day: "2026-03-04T05:06:07.000Z",
  size: "1",
  digits: "1",
  empty: "",
  data: { flag: false, n: 0 },
  tags: ["a", "b"],
};

const fields = () => [
  text({ name: "title" }),
  ...scalars(),
  group({ name: "box", fields: scalars() }),
  repeater({ name: "lines", fields: scalars() }),
  fieldGroup({ name: "part", fieldGroup: "part" }),
];

const content = {
  title: "First",
  ...values,
  box: values,
  lines: [values, { cleared: false }],
  part: values,
};

/** The paths at which two stored documents differ, each with both values and their types. */
function differences(a: unknown, b: unknown, at = ""): string[] {
  const shown = (v: unknown) =>
    v instanceof Date
      ? `Date(${v.toISOString()})`
      : `${typeof v} ${JSON.stringify(v)}`;
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    !(a instanceof Date)
  ) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap(key =>
      /^(title|updatedAt|updatedBy|_rev)$/.test(key)
        ? []
        : differences(
            (a as Record<string, unknown>)[key],
            (b as Record<string, unknown>)[key],
            at ? `${at}.${key}` : key
          )
    );
  }
  return shown(a) === shown(b) ? [] : [`${at}: ${shown(a)} -> ${shown(b)}`];
}

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(localized => ({ dialect, localized }))
  )
)(
  "a first version ($dialect, localized: $localized)",
  ({ dialect, localized }: { dialect: TestDialect; localized: boolean }) => {
    async function boot() {
      const kind = {
        status: true as const,
        versions: true as const,
        ...(localized ? { localized: true } : {}),
      };
      current = await createTestNextly({
        dialect,
        ...(localized
          ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
          : {}),
        fieldGroups: [defineFieldGroup({ slug: "part", fields: scalars() })],
        collections: [
          defineCollection({ slug: "notes", ...kind, fields: fields() }),
        ],
        singles: [defineSingle({ slug: "home", ...kind, fields: fields() })],
      } as Parameters<typeof createTestNextly>[0]);
      return current;
    }

    const snapshots = async (
      t: TestNextly,
      ref: {
        scopeKind: "collection" | "single";
        scopeSlug: string;
        entryId: string;
      }
    ) => {
      const versions = t.getService<VersionsService>("versionsService");
      const read = async (n: number) => (await versions.get(ref, n)).snapshot;
      return [await read(1), await read(2)] as const;
    };

    it("of an entry holds what the next save's holds", async () => {
      const t = await boot();
      const handler = t.getService<CollectionsHandler>("collectionsHandler");
      const created = await handler.createEntry(
        { collectionName: "notes", overrideAccess: true },
        content
      );
      expect(created).toMatchObject({ success: true });
      const entryId = (created.data as { id: string }).id;
      const updated = await handler.updateEntry(
        { collectionName: "notes", entryId, overrideAccess: true },
        { title: "Second", _overwrite: true }
      );
      expect(updated).toMatchObject({ success: true });

      const [first, second] = await snapshots(t, {
        scopeKind: "collection",
        scopeSlug: "notes",
        entryId,
      });
      expect(differences(first, second)).toEqual([]);
    });

    it("of an entry is restored with every value it was created with", async () => {
      const t = await boot();
      const handler = t.getService<CollectionsHandler>("collectionsHandler");
      const created = await handler.createEntry(
        { collectionName: "notes", overrideAccess: true },
        content
      );
      const entryId = (created.data as { id: string }).id;
      const read = async () =>
        (
          await handler.getEntry({
            collectionName: "notes",
            entryId,
            overrideAccess: true,
            status: "all",
          })
        ).data as Record<string, unknown>;
      const before = await read();
      const changed = await handler.updateEntry(
        { collectionName: "notes", entryId, overrideAccess: true },
        {
          title: "Second",
          ticked: false,
          cleared: true,
          zero: 5,
          one: 0,
          price: 1,
          day: null,
          _overwrite: true,
        }
      );
      expect(changed).toMatchObject({ success: true });
      let why: unknown;
      try {
        await restoreVersion({
          scopeKind: "collection",
          slug: "notes",
          entryId,
          versionNo: 1,
          version: { _overwrite: true },
        } as never);
      } catch (error) {
        why = (error as { publicData?: unknown }).publicData ?? String(error);
      }
      expect(why).toBeUndefined();
      expect(differences(before, await read())).toEqual([]);
    });

    it("of a Single holds what the next save's holds", async () => {
      const t = await boot();
      const singles = t.getService<SingleEntryService>("singleEntryService");
      const one = await singles.update(
        "home",
        { ...content, _overwrite: true },
        { overrideAccess: true } as never
      );
      if (!one.success) throw new Error("WHY " + JSON.stringify(one));
      const two = await singles.update(
        "home",
        { title: "Second", _overwrite: true },
        { overrideAccess: true } as never
      );
      expect(two).toMatchObject({ success: true });

      const [first, second] = await snapshots(t, {
        scopeKind: "single",
        scopeSlug: "home",
        entryId: String((one.data as { id?: unknown }).id),
      });
      expect(differences(first, second)).toEqual([]);
    });
  }
);
