/**
 * Every in-process content event hands its listeners an entry without its
 * password fields: the key gone, not empty, at the top level and in groups,
 * repeaters and field groups, beside every other value and the names of the
 * fields a write changed, as before.
 *
 * The document events are the list core declares, and each write path is run,
 * so an event or a path added without its case here fails.
 *
 * @module events/__tests__/content-events-leave-passwords-out.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  password,
  repeater,
  text,
} from "../../config";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { CollectionEntryService } from "../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../services/collections-handler";
import { DocumentEvents } from "../event-names";

interface Heard {
  name: string;
  payload: Record<string, unknown> & {
    data: Record<string, unknown>;
    changedFields?: string[];
  };
}

const ACTIONS = ["created", "updated", "deleted"] as const;
const SLUG = "members";
/** Names no other field has, so finding one anywhere is finding a password. */
const PASSWORD_KEYS = ["entryPass", "groupPass", "rowPass", "partPass"];

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Every key in a value, at any depth, reading JSON kept as text. */
function keysIn(value: unknown): string[] {
  if (typeof value === "string" && /^[[{]/.test(value))
    return keysIn(JSON.parse(value));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(Array.isArray(value) ? [] : [key]),
    ...keysIn(child),
  ]);
}

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(localized => ({ dialect, localized }))
  )
)(
  "a content event ($dialect, translated: $localized)",
  ({ dialect, localized }: { dialect: TestDialect; localized: boolean }) => {
    const heard: Heard[] = [];

    async function boot(): Promise<TestNextly> {
      heard.length = 0;
      const listener = definePlugin({
        name: "listener",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          for (const name of [
            ...ACTIONS.map(action => `collection.${SLUG}.${action}`),
            ...Object.values(DocumentEvents),
          ])
            ctx.events.on(name as never, (event: unknown) => {
              const { payload } = event as { payload: Heard["payload"] };
              heard.push({ name, payload });
            });
        },
      });
      const held = (name: string) => [
        password({ name }),
        text({ name: `${name}Note`, localized: false }),
      ];
      current = await createTestNextly({
        dialect,
        plugins: [listener],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: "access-part", fields: held("partPass") }),
        ],
        collections: [
          defineCollection({
            slug: SLUG,
            status: true,
            localized,
            fields: [
              text({ name: "title" }),
              ...held("entryPass"),
              group({
                name: "box",
                localized: false,
                fields: [
                  ...held("groupPass"),
                  fieldGroup({ name: "inBox", component: "access-part" }),
                ],
              }),
              repeater({
                name: "items",
                localized: false,
                fields: held("rowPass"),
              }),
              fieldGroup({ name: "part", component: "access-part" }),
            ],
          }),
        ],
      });
      return current;
    }

    const values = (title: string) => ({
      title,
      entryPass: `${title}-first-value`,
      entryPassNote: "kept",
      box: {
        groupPass: `${title}-second-value`,
        groupPassNote: "kept",
        inBox: { partPass: `${title}-third-value`, partPassNote: "kept" },
      },
      items: [{ rowPass: `${title}-fourth-value`, rowPassNote: "kept" }],
      part: { partPass: `${title}-fifth-value`, partPassNote: "kept" },
    });
    const at = { collectionName: SLUG, overrideAccess: true };
    const handlerOf = (t: TestNextly) =>
      t.getService("collectionsHandler") as unknown as CollectionsHandler;
    const entriesOf = (t: TestNextly) =>
      handlerOf(t).getEntryService() as CollectionEntryService;

    /** The events one step emitted, each with no password in what it handed over. */
    async function heardFrom(step: () => Promise<unknown>): Promise<Heard[]> {
      heard.length = 0;
      await step();
      expect(heard.length).toBeGreaterThan(0);
      for (const { name, payload } of heard) {
        const keys = keysIn(payload);
        expect(
          keys.filter(key => PASSWORD_KEYS.includes(key)),
          name
        ).toEqual([]);
        // The rest of the entry is there, as before. A translated value is not
        // always on the row an event carries, so these are the shared ones.
        expect(keys, name).toContain("entryPassNote");
        expect(keys, name).toContain("groupPassNote");
        expect(keys, name).toContain("rowPassNote");
      }
      return [...heard];
    }
    const namesOf = (events: readonly Heard[]) =>
      new Set(events.map(({ name }) => name));

    it("leaves passwords out of every one core declares, through every way of writing an entry", async () => {
      const t = await boot();
      const handler = handlerOf(t);
      const entries = entriesOf(t);
      const all = new Set<string>();
      const step = async (run: () => Promise<unknown>) => {
        const events = await heardFrom(run);
        for (const name of namesOf(events)) all.add(name);
        return events;
      };
      const ok = async (run: Promise<{ success: boolean; data?: unknown }>) => {
        const result = await run;
        expect(result).toMatchObject({ success: true });
        return (result.data as { id?: string } | null)?.id ?? "";
      };

      let id = "";
      await step(async () => {
        id = await ok(
          handler.createEntry(at, { ...values("one"), status: "draft" })
        );
      });
      await step(() =>
        ok(handler.createEntry(at, { ...values("live"), status: "published" }))
      );
      await step(() =>
        entries.createEntries(at, [values("two"), values("three")])
      );
      await step(() =>
        t.adapter.transaction(tx =>
          entries.createEntryInTransaction(tx as never, at, values("four"))
        )
      );
      const updated = await step(() =>
        ok(
          handler.updateEntry(
            { ...at, entryId: id },
            { ...values("five"), _overwrite: true }
          )
        )
      );
      await step(() =>
        ok(
          handler.updateEntry(
            { ...at, entryId: id },
            { status: "published", _overwrite: true }
          )
        )
      );
      await step(() =>
        entries.updateEntries(at, [
          { id, data: { title: "six", _overwrite: true } },
        ])
      );
      await step(() =>
        t.adapter.transaction(tx =>
          entries.updateEntryInTransaction(
            tx as never,
            { ...at, entryId: id },
            { title: "seven", _overwrite: true }
          )
        )
      );
      await step(() =>
        ok(
          handler.updateEntry(
            { ...at, entryId: id },
            { status: "draft", _overwrite: true }
          )
        )
      );
      await step(() =>
        entries.publishAllLocales({
          ...at,
          entryId: id,
          data: { _overwrite: true },
        })
      );
      await step(() => handler.duplicateEntry({ ...at, entryId: id }));
      await step(() => ok(handler.deleteEntry({ ...at, entryId: id })));
      const restored = await step(() => t.nextly.trash.restore({ id }));
      // The whole entry comes back in its event: its field groups beside the
      // rest, one directly on it and one inside a group.
      expect(restored.map(({ name }) => name)).toEqual([
        `collection.${SLUG}.created`,
      ]);
      expect(
        keysIn(restored[0]?.payload).filter(key => key === "partPassNote")
      ).toHaveLength(2);

      expect([...all].sort()).toEqual(
        [
          ...ACTIONS.map(action => `collection.${SLUG}.${action}`),
          ...Object.values(DocumentEvents),
        ].sort()
      );
      // The fields a write changed are named as before.
      expect(
        updated.find(({ name }) => name === `collection.${SLUG}.updated`)
          ?.payload.changedFields
      ).toEqual(expect.arrayContaining(["title"]));
    });
  }
);
