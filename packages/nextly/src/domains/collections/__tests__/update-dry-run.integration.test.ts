/**
 * An update's dry run answers what the same update stores, and stores nothing.
 *
 * It is the real update, rolled back at its end: a publish of an entry holding
 * a working draft answers the draft's values, as the publish then stores them,
 * and a translated save answers in its language. Nothing it writes outlives
 * it, no hook or effect that follows a commit runs, and its hooks are told it
 * is one. It is refused inside a caller's transaction, before any hook, and
 * it holds the entry's row lock while it runs, then lets it go.
 *
 * @module domains/collections/__tests__/update-dry-run.integration.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import { getEventBus, type EventEnvelope } from "../../../events";
import { DOCUMENT_VERSION_KEY } from "../../../lib/system-columns";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { VersionsRepository } from "../../versions/versions-repository";
import { DRY_RUN_CONTEXT } from "../services/update-dry-run";

const POSTS = "drposts";
const NOTES = "drnotes";
const AUTHOR = { id: "author-1" };

/** What the hooks were handed, and how often the after-commit ones ran. */
interface Heard {
  beforeChange: Record<string, unknown>[];
  inTransaction: Record<string, unknown>[];
  afterChange: number;
  fieldAfterChange: number;
  events: string[];
}

let current: TestNextly | undefined;
let heard: Heard;
const listening: [string, (event: EventEnvelope) => void][] = [];

afterEach(async () => {
  for (const [name, handler] of listening) getEventBus().off(name, handler);
  listening.length = 0;
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<CollectionEntryService> {
  heard = {
    beforeChange: [],
    inTransaction: [],
    afterChange: 0,
    fieldAfterChange: 0,
    events: [],
  };
  current = await createTestNextly({
    dialect,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        versions: { drafts: true },
        hooks: {
          beforeChange: [
            ctx => {
              heard.beforeChange.push({ ...(ctx.context ?? {}) });
              return ctx.data;
            },
          ],
          afterChange: [
            () => {
              heard.afterChange += 1;
            },
          ],
        },
        fields: [
          text({
            name: "body",
            hooks: {
              afterChange: [
                ({ value }: { value: unknown }) => {
                  heard.fieldAfterChange += 1;
                  return value;
                },
              ],
            },
          }),
          text({ name: "code", maxLength: 3 }),
        ],
      }),
      // Translated, so a save in a language writes that language's row.
      defineCollection({
        slug: NOTES,
        localized: true,
        status: true,
        fields: [text({ name: "title", localized: true })],
      }),
    ],
    plugins: [
      definePlugin({
        name: "@test/dry-run-listener",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          ctx.hooks.onInTransaction(POSTS, async write => {
            heard.inTransaction.push({ ...write.context });
          });
        },
      }),
    ],
  });
  for (const action of ["created", "updated", "deleted"]) {
    const name = `collection.${POSTS}.${action}`;
    const handler = () => {
      heard.events.push(action);
    };
    getEventBus().on(name, handler);
    listening.push([name, handler]);
  }
  return (
    current.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService() as CollectionEntryService;
}

/** A published post whose editor's change, `draft`, waits as its working draft. */
async function heldDraft(
  entries: CollectionEntryService,
  draft = "drafted"
): Promise<string> {
  const created = await entries.createEntry(
    { collectionName: POSTS, overrideAccess: true },
    // A title too: publishing is refused by the title's required rule since
    // an untitled draft stays untitled (#6010).
    { title: "live", body: "live", status: "published" }
  );
  expect(created.success, JSON.stringify(created)).toBe(true);
  const id = (created.data as { id: string }).id;
  const saved = await entries.updateEntry(
    { collectionName: POSTS, entryId: id, overrideAccess: true },
    { body: draft, _overwrite: true }
  );
  expect((saved.data as { _isWorkingDraft?: unknown })._isWorkingDraft).toBe(
    true
  );
  return id;
}

/**
 * Every row of every table an update writes to or a hook-free read could see
 * it in: the posts and notes, their translations, history, the outbox, the
 * activity log and what a save records beside it. A table this dialect lacks
 * reads as absent.
 */
async function everything(): Promise<Record<string, unknown>> {
  const tables = [
    `dc_${POSTS}`,
    `dc_${NOTES}`,
    `dc_${NOTES}_locales`,
    "nextly_versions",
    "nextly_events",
    "nextly_content_events",
    "nextly_content_event_parts",
    "nextly_translation_provenance",
    "nextly_media_usage",
    "activity_log",
  ];
  const read: Record<string, unknown> = {};
  for (const table of tables) {
    try {
      read[table] =
        await current!.adapter.select<Record<string, unknown>>(table);
    } catch {
      read[table] = "absent";
    }
  }
  return read;
}

/** A write's answer without what only the commit settles: when, and the version. */
function settled(data: unknown): Record<string, unknown> {
  const {
    updatedAt: _at,
    updated_at: _at2,
    [DOCUMENT_VERSION_KEY]: _version,
    ...rest
  } = data as Record<string, unknown>;
  return rest;
}

describe.each(getConfiguredTestDialects())(
  "an update's dry run (%s)",
  (dialect: TestDialect) => {
    it("answers a publish with the held draft's values, as the publish stores them", async () => {
      const entries = await boot(dialect);
      const id = await heldDraft(entries);

      const asked = await entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          overrideAccess: true,
          dryRun: true,
        },
        { status: "published", _overwrite: true }
      );
      expect(asked.success, JSON.stringify(asked)).toBe(true);
      expect(asked.dryRun).toBe(true);
      expect((asked.data as { body?: unknown }).body).toBe("drafted");

      const published = await entries.updateEntry(
        { collectionName: POSTS, entryId: id, overrideAccess: true },
        { status: "published", _overwrite: true }
      );
      expect(published.success, JSON.stringify(published)).toBe(true);
      // The control: the publish stored the draft's values.
      expect((published.data as { body?: unknown }).body).toBe("drafted");
      expect(settled(asked.data)).toEqual(settled(published.data));
    });

    it("answers a save in a language with that language's values, as the save stores them", async () => {
      const entries = await boot(dialect);
      const created = await entries.createEntry(
        { collectionName: NOTES, overrideAccess: true },
        { title: "Hello", status: "published" }
      );
      const id = (created.data as { id: string }).id;
      const write = { title: "Hallo", status: "published", _overwrite: true };
      const before = await everything();

      const asked = await entries.updateEntry(
        {
          collectionName: NOTES,
          entryId: id,
          overrideAccess: true,
          locale: "de",
          dryRun: true,
        },
        write
      );
      expect(asked.success, JSON.stringify(asked)).toBe(true);
      expect((asked.data as { title?: unknown }).title).toBe("Hallo");
      expect(await everything()).toEqual(before);

      const saved = await entries.updateEntry(
        {
          collectionName: NOTES,
          entryId: id,
          overrideAccess: true,
          locale: "de",
        },
        write
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      expect(settled(asked.data)).toEqual(settled(saved.data));
      // The control: the save did write what the dry run left alone.
      expect(await everything()).not.toEqual(before);
    });

    it("stores nothing, runs nothing a commit sets going, and tells its hooks", async () => {
      const entries = await boot(dialect);
      const id = await heldDraft(entries);
      // The author's recovery point, which their real save replaces.
      await new VersionsRepository(
        current!.adapter as ConstructorParameters<typeof VersionsRepository>[0]
      ).upsertAutosave({
        ref: { scopeKind: "collection", scopeSlug: POSTS, entryId: id },
        status: "draft",
        snapshot: { body: "unsaved" },
        createdBy: AUTHOR.id,
      });
      const mutations = (
        entries as unknown as { mutationService: Record<string, unknown> }
      ).mutationService;
      const rechecked = vi.spyOn(
        mutations as { recheckReleasesHolding: () => Promise<void> },
        "recheckReleasesHolding"
      );
      heard.beforeChange.length = 0;
      heard.inTransaction.length = 0;
      const afterBefore = heard.afterChange;
      const fieldBefore = heard.fieldAfterChange;
      const eventsBefore = heard.events.length;
      const before = await everything();

      const asked = await entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          user: AUTHOR,
          overrideAccess: true,
          dryRun: true,
        },
        { status: "published", _overwrite: true }
      );
      expect(asked.success, JSON.stringify(asked)).toBe(true);
      expect(asked).toMatchObject({ committed: false, eventRecorded: false });
      expect(asked.revalidationIntent).toBeUndefined();
      expect(await everything()).toEqual(before);
      expect(heard.afterChange).toBe(afterBefore);
      expect(heard.fieldAfterChange).toBe(fieldBefore);
      expect(heard.events.length).toBe(eventsBefore);
      expect(rechecked).not.toHaveBeenCalled();
      // Its hooks were told, before the commit and inside the transaction.
      expect(heard.beforeChange).toEqual([
        expect.objectContaining({ [DRY_RUN_CONTEXT]: true }),
      ]);
      expect(heard.inTransaction).toEqual([
        expect.objectContaining({ [DRY_RUN_CONTEXT]: true }),
      ]);

      // The control: the same publish, made, changes each of these.
      heard.beforeChange.length = 0;
      const published = await entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          user: AUTHOR,
          overrideAccess: true,
        },
        { status: "published", _overwrite: true }
      );
      expect(published.success).toBe(true);
      expect(published.revalidationIntent).toBeDefined();
      expect(await everything()).not.toEqual(before);
      expect(heard.afterChange).toBe(afterBefore + 1);
      expect(heard.fieldAfterChange).toBe(fieldBefore + 1);
      expect(heard.events.length).toBe(eventsBefore + 1);
      expect(rechecked).toHaveBeenCalled();
      expect(heard.beforeChange[0]?.[DRY_RUN_CONTEXT]).toBeUndefined();
    });

    it("hands its work the entry as written, inside its transaction", async () => {
      const entries = await boot(dialect);
      const id = await heldDraft(entries);
      let seenOpen: boolean | undefined;
      const asked = await entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          overrideAccess: true,
          dryRun: {
            within: async (tx, written) => {
              seenOpen = current!.adapter.transactionOpenInFlow();
              // Read on the update's transaction: what it wrote, uncommitted.
              const rows = await tx.select<{ body: unknown }>(`dc_${POSTS}`, {
                where: { and: [{ column: "id", op: "=", value: id }] },
              });
              return { written: written.body, onTx: rows[0]?.body };
            },
          },
        },
        { status: "published", _overwrite: true }
      );
      expect(asked.success, JSON.stringify(asked)).toBe(true);
      expect(seenOpen).toBe(true);
      expect(asked.judged).toEqual({ written: "drafted", onTx: "drafted" });
      // And on the pool afterwards, the live row is as it was.
      const live = await current!.adapter.select<{ body: unknown }>(
        `dc_${POSTS}`
      );
      expect(live.map(row => row.body)).toEqual(["live"]);
    });

    it("is refused as the update is refused", async () => {
      const entries = await boot(dialect);
      const id = await heldDraft(entries);
      const write = { code: "too long", _overwrite: true };
      const asked = await entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          overrideAccess: true,
          dryRun: true,
        },
        write
      );
      const made = await entries.updateEntry(
        { collectionName: POSTS, entryId: id, overrideAccess: true },
        write
      );
      expect(made.success).toBe(false);
      expect(asked).toMatchObject({
        success: false,
        statusCode: made.statusCode,
        message: made.message,
        errors: made.errors,
      });
    });

    it("is refused inside a caller's transaction, before any hook runs", async () => {
      const entries = await boot(dialect);
      const id = await heldDraft(entries);
      heard.beforeChange.length = 0;
      const asked = await current!.adapter.transaction(() =>
        entries.updateEntry(
          {
            collectionName: POSTS,
            entryId: id,
            overrideAccess: true,
            dryRun: true,
          },
          { status: "published", _overwrite: true }
        )
      );
      expect(asked).toMatchObject({ success: false, statusCode: 400 });
      expect(asked.message).toMatch(/inside a transaction/);
      expect(heard.beforeChange).toEqual([]);
    });

    it.skipIf(dialect === "sqlite")(
      "holds the entry's row while it runs, and lets it go when it ends",
      async () => {
        const entries = await boot(dialect);
        const id = await heldDraft(entries);
        let reached!: () => void;
        const inside = new Promise<void>(resolve => {
          reached = resolve;
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        const asked = entries.updateEntry(
          {
            collectionName: POSTS,
            entryId: id,
            overrideAccess: true,
            dryRun: {
              within: async () => {
                reached();
                await gate;
              },
            },
          },
          { status: "published", _overwrite: true }
        );
        await inside;
        // A real write of the same entry, made while the dry run holds it.
        let madeAt: number | undefined;
        const made = entries
          .updateEntry(
            { collectionName: POSTS, entryId: id, overrideAccess: true },
            { code: "abc", _overwrite: true }
          )
          .then(result => {
            madeAt = Date.now();
            return result;
          });
        await new Promise(resolve => setTimeout(resolve, 500));
        // Waiting on the row the dry run locked.
        expect(madeAt).toBeUndefined();
        const releasedAt = Date.now();
        release();
        expect((await asked).success).toBe(true);
        const result = await made;
        // And made once the dry run let it go.
        expect(result.success, JSON.stringify(result)).toBe(true);
        expect(madeAt).toBeGreaterThanOrEqual(releasedAt);
      },
      60_000
    );
  }
);
