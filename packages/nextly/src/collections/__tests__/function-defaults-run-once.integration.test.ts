/**
 * A function default runs once per write, and reads only what the caller may
 * write plus the constant defaults, never another function default's result.
 *
 * Each function default here records every call and the data it was handed.
 * A collection create is asserted to call each one once for its field, once
 * per row in a repeater, and once for a field group's child, and to store the
 * value that one call returned, the same value the collection's `beforeChange`
 * hook sees. Each container holds a sibling function default that reads the
 * counted one's field, which it must read as absent. A field one caller may
 * not write, sent and filled by its constant default, is absent from a
 * function default's data for that caller, and present for a caller who may.
 *
 * Booted on every configured dialect: the write path is the same above the
 * adapter, and the stored values are read back through each one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";

/** How many times each function default ran, and the data each run was handed. */
const calls = new Map<string, number>();
const handed = new Map<string, Record<string, unknown>[]>();
/** The data the collection's `beforeChange` hook saw, once per write. */
const hookSaw: Record<string, unknown>[] = [];

/**
 * A function default that records its call and its data, and answers
 * `name` with its call number, so a second call stores a different value.
 */
const counted =
  (name: string) =>
  (data: Record<string, unknown>): string => {
    const count = (calls.get(name) ?? 0) + 1;
    calls.set(name, count);
    handed.set(name, [...(handed.get(name) ?? []), { ...data }]);
    return `${name}-${count}`;
  };

/** A function default that answers what it read of `field`. */
const reading =
  (name: string, field: string) =>
  (data: Record<string, unknown>): string => {
    calls.set(name, (calls.get(name) ?? 0) + 1);
    handed.set(name, [...(handed.get(name) ?? []), { ...data }]);
    return `saw:${String(data[field])}`;
  };

/** A caller the locked field's rule refuses, and one it lets write it. */
const CALLER = { id: "u1", email: "u@x.test", roles: [] };
const WRITER = { id: "writer", email: "w@x.test", roles: [] };

let current: TestNextly | undefined;
beforeEach(() => {
  calls.clear();
  handed.clear();
  hookSaw.length = 0;
});
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<CollectionsHandler> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({
        slug: "card",
        fields: [
          text({ name: "cardStamp", defaultValue: counted("cardStamp") }),
          text({
            name: "cardPeer",
            defaultValue: reading("cardPeer", "cardStamp"),
          }),
        ],
      }),
      // Placed as a repeatable field group: each instance is a write of the
      // group's values, filled on their own path.
      defineFieldGroup({
        slug: "tile",
        fields: [
          text({ name: "tileStamp", defaultValue: counted("tileStamp") }),
          text({
            name: "tilePeer",
            defaultValue: reading("tilePeer", "tileStamp"),
          }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: "once",
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) => {
              hookSaw.push({ ...(data ?? {}) });
              return data;
            },
          ],
        },
        fields: [
          text({ name: "title" }),
          text({ name: "stamp", defaultValue: counted("stamp") }),
          text({ name: "peer", defaultValue: reading("peer", "stamp") }),
          text({
            name: "locked",
            defaultValue: "locked-default",
            access: { create: ({ user }) => user?.id === "writer" },
          }),
          text({ name: "probe", defaultValue: reading("probe", "locked") }),
          group({
            name: "meta",
            fields: [
              text({ name: "metaStamp", defaultValue: counted("metaStamp") }),
              text({
                name: "metaPeer",
                defaultValue: reading("metaPeer", "metaStamp"),
              }),
            ],
          }),
          repeater({
            name: "items",
            fields: [
              text({ name: "label" }),
              text({ name: "rowStamp", defaultValue: counted("rowStamp") }),
              text({
                name: "rowPeer",
                defaultValue: reading("rowPeer", "rowStamp"),
              }),
            ],
          }),
          fieldGroup({ name: "card", component: "card" }),
          fieldGroup({ name: "tiles", component: "tile", repeatable: true }),
        ],
      }),
    ],
  });
  return current.getService<"collectionsHandler">(
    "collectionsHandler"
  ) as unknown as CollectionsHandler;
}

/** Create an entry as `user`, and read it back as stored. */
async function createAndRead(
  handler: CollectionsHandler,
  user: typeof CALLER,
  input: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const created = await handler.createEntry(
    { collectionName: "once", routeAuthorized: true, user },
    input
  );
  const id = (created as { data?: { id?: unknown } }).data?.id;
  expect(typeof id, JSON.stringify(created)).toBe("string");
  const read = await handler.getEntry({
    collectionName: "once",
    entryId: String(id),
    overrideAccess: true,
  });
  return ((read as { data?: unknown }).data ?? {}) as Record<string, unknown>;
}

describe.each(getConfiguredTestDialects())(
  "a function default on a create (%s)",
  dialect => {
    it("runs once per field and once per repeater row, and its one value is stored and seen by beforeChange", async () => {
      const handler = await boot(dialect);
      const stored = await createAndRead(handler, CALLER, {
        title: "t",
        meta: {},
        items: [{ label: "a" }, { label: "b" }],
        card: {},
        tiles: [{}, {}],
      });

      expect(Object.fromEntries(calls)).toMatchObject({
        stamp: 1,
        metaStamp: 1,
        rowStamp: 2,
        cardStamp: 1,
        tileStamp: 2,
      });
      // The value the one call returned is the one stored, and the one the
      // collection's hook saw before the write.
      expect(stored.stamp).toBe("stamp-1");
      expect((stored.meta as Record<string, unknown>).metaStamp).toBe(
        "metaStamp-1"
      );
      expect(
        (stored.items as Record<string, unknown>[]).map(row => row.rowStamp)
      ).toEqual(["rowStamp-1", "rowStamp-2"]);
      expect((stored.card as Record<string, unknown>).cardStamp).toBe(
        "cardStamp-1"
      );
      expect(
        (stored.tiles as Record<string, unknown>[]).map(tile => tile.tileStamp)
      ).toEqual(["tileStamp-1", "tileStamp-2"]);
      expect(hookSaw.map(data => data.stamp)).toEqual(["stamp-1"]);
    });

    it("never hands a function default another function default's result, in any container", async () => {
      const handler = await boot(dialect);
      const stored = await createAndRead(handler, CALLER, {
        title: "t",
        meta: {},
        items: [{ label: "a" }],
        card: {},
        tiles: [{}],
      });

      // Each sibling reads the counted field as absent, though it is declared
      // before it and was filled in the same write.
      expect(stored.peer).toBe("saw:undefined");
      expect((stored.meta as Record<string, unknown>).metaPeer).toBe(
        "saw:undefined"
      );
      expect(
        (stored.items as Record<string, unknown>[]).map(row => row.rowPeer)
      ).toEqual(["saw:undefined"]);
      expect((stored.card as Record<string, unknown>).cardPeer).toBe(
        "saw:undefined"
      );
      expect(
        (stored.tiles as Record<string, unknown>[]).map(tile => tile.tilePeer)
      ).toEqual(["saw:undefined"]);
    });

    it("hides a field the caller may not write, sent or filled by its constant default", async () => {
      const handler = await boot(dialect);
      const sent = await createAndRead(handler, CALLER, {
        title: "sent",
        locked: "sent-value",
      });
      const defaulted = await createAndRead(handler, CALLER, {
        title: "defaulted",
      });

      expect(sent.probe).toBe("saw:undefined");
      expect(defaulted.probe).toBe("saw:undefined");
      expect(
        (handed.get("probe") ?? []).every(data => !("locked" in data))
      ).toBe(true);
    });

    it("shows that field to a caller who may write it, sent or filled by its constant default", async () => {
      const handler = await boot(dialect);
      const sent = await createAndRead(handler, WRITER, {
        title: "sent",
        locked: "sent-value",
      });
      const defaulted = await createAndRead(handler, WRITER, {
        title: "defaulted",
      });

      expect(sent.probe).toBe("saw:sent-value");
      expect(defaulted.probe).toBe("saw:locked-default");
    });
  }
);
