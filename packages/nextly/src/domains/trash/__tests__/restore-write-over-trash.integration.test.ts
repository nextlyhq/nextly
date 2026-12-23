/**
 * The restore write and the trash, meeting on one entry id: an entry is never
 * both live and in the trash, whoever writes it.
 *
 * The restore write keeps an entry's id, and the trash moves a deleted entry's
 * rows out of its table into a record keyed by that id. A restore write of a
 * trashed id therefore finds no row under it and writes the entry as one new
 * to the collection. It takes the entry out of the trash as it does, in its
 * own transaction, recorded as the trash's own restore records it: the
 * deletion's life goes on, with a `restored-from-trash` event in it.
 *
 * What would separate a sound write from a broken one:
 * - the record left behind, the entry live and listed in the trash at once;
 * - the history started afresh with a second `created`, the earlier life left
 *   ended, as though the entry were another;
 * - a record whose deletion took other entries with it removed, losing their
 *   kept copies without the emptying being judged;
 * - a record removed for a write that was refused, or for a target already
 *   live, or one kept for another collection made under the same slug;
 * - an entry that came back while a scheduled release still held it, never
 *   judged by the early stop.
 *
 * @module domains/trash/__tests__/restore-write-over-trash.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import { TRASH_TABLE } from "../../../schemas/trash";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import type { ServiceContainer } from "../../../services";
import type { ContentEventRecord } from "../../content-events/repository";
import {
  prepareRestore,
  restoreEntry,
} from "../../data/restore-write/restore-entry";
import type {
  RestoredEntry,
  RestoreRun,
  RestoreWriteAnswer,
} from "../../data/restore-write/types";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";

perLanguageStorageSuite();

/** What each early stop of scheduled releases was handed, in order. */
const { releaseStops } = vi.hoisted(() => ({
  releaseStops: [] as unknown[],
}));
// Passed through to the real stop; recorded, so a case can read which
// documents a restore write handed it once it committed.
vi.mock("../../releases/early-stop", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../releases/early-stop")>();
  return {
    ...original,
    stopReleasesHolding: async (
      target: Parameters<typeof original.stopReleasesHolding>[0]
    ) => {
      releaseStops.push(target);
      await original.stopReleasesHolding(target);
    },
  };
});

/** The site's created events each write asked for, with the mark each carried. */
const { createdAsked } = vi.hoisted(() => ({
  createdAsked: [] as { id: unknown; restoredFrom: unknown }[],
}));
// Passed through to the real recorder. A restore write is held for its run,
// which records no event of its own per entry (the run's end sends one for
// every document it wrote), so what the write asked to record is read where
// it asks.
vi.mock("../../webhooks/record-mutation-event", async importOriginal => {
  const original =
    await importOriginal<
      typeof import("../../webhooks/record-mutation-event")
    >();
  return {
    ...original,
    recordMutationEvent: (
      ...args: Parameters<typeof original.recordMutationEvent>
    ) => {
      const [, asked] = args;
      if (asked.type === "entry.created") {
        createdAsked.push({
          id: "id" in asked.resource ? asked.resource.id : undefined,
          restoredFrom: asked.restoredFrom,
        });
      }
      return original.recordMutationEvent(...args);
    },
  };
});

// Integration files share fixed system-table names, so this file keeps its
// own slugs.
const NOTES = "rwtrash_notes";
// Schema Builder collections: a book is deleted with its author.
const AUTHORS = "rwtrash_authors";
const BOOKS = "rwtrash_books";

const PERSON_NAME = "Sara Malik";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  releaseStops.length = 0;
  createdAsked.length = 0;
  vi.unstubAllEnvs();
});

/** The run every restore write here belongs to, for a person of the site. */
async function runFor(t: TestNextly): Promise<RestoreRun> {
  await seedPermissionsAndRolePresets();
  const person = await seedLiveAuthor(t);
  return {
    runId: "rwtrash-run",
    person: { id: person, name: PERSON_NAME },
  };
}

/**
 * Notes with Draft/Published, so each save records a version, made under an
 * id of the caller's choosing where one is given.
 */
async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; run: RestoreRun }> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: NOTES,
        status: true,
        db: { allowIdOnCreate: true },
        fields: [text({ name: "title" }), text({ name: "slug" })],
      }),
    ],
  });
  expect(current.adapter.dialect).toBe(dialect);
  return { t: current, run: await runFor(current) };
}

/**
 * A collection made in the Schema Builder, through the Builder's own route:
 * in development the save applies its table, with its relations' foreign
 * keys, at once.
 */
async function builderCollection(
  name: string,
  fields: Record<string, unknown>[]
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields }
  );
}

/** Authors, and books each deleted with its author (`cascade`). */
async function bootLinked(
  dialect: TestDialect
): Promise<{ t: TestNextly; run: RestoreRun }> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  expect(current.adapter.dialect).toBe(dialect);
  await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
  await builderCollection(BOOKS, [
    { name: "name", type: "text" },
    {
      name: "writtenBy",
      type: "relationship",
      options: {
        target: AUTHORS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    },
  ]);
  return { t: current, run: await runFor(current) };
}

/**
 * An entry as a backup held it, under `id`, with no history of its own: a
 * note by default. Text is kept per language, so its values are the site's
 * one language's; `shared` holds what every language shares.
 */
function backedUp(
  id: string,
  translated: Record<string, unknown> = {
    title: "From the backup",
    slug: "from-the-backup",
  },
  options: { slug?: string; shared?: Record<string, unknown> } = {}
): RestoredEntry {
  const at = new Date("2024-02-03T09:30:00.000Z");
  const slug = options.slug ?? NOTES;
  // Only notes have Draft/Published, kept on the entry's own row.
  const status = slug === NOTES ? { status: "draft" } : {};
  return {
    kind: "collection",
    slug,
    id,
    createdAt: at,
    updatedAt: at,
    createdBy: null,
    ...status,
    firstPublishedAt: null,
    revision: 1,
    changedAt: at,
    changedBy: null,
    values: options.shared ?? {},
    languages: {
      en: {
        values: translated,
        revision: 1,
        updatedAt: at,
        changedAt: at,
        changedBy: null,
      },
    },
  };
}

/** The restore write of `entry`, for `run`, in a transaction of its own. */
async function restoreWrite(
  t: TestNextly,
  entry: RestoredEntry,
  run: RestoreRun
): Promise<RestoreWriteAnswer> {
  await prepareRestore([entry]);
  return t.adapter.transaction(tx => restoreEntry(tx, entry, run));
}

/** A note made through the ordinary write, under `id` where one is given. */
async function note(
  t: TestNextly,
  title: string,
  id?: string
): Promise<string> {
  const made = await t.nextly.create({
    collection: NOTES,
    data: {
      ...(id === undefined ? {} : { id }),
      title,
      slug: title.toLowerCase().replace(/\s+/g, "-"),
    },
  });
  return String(made.item.id);
}

/** The trash records holding `id`, with what each names. */
async function trashRecordsOf(
  t: TestNextly,
  id: string
): Promise<{ id: string; deletedEventId: string | null }[]> {
  return t.adapter.select<{ id: string; deletedEventId: string | null }>(
    TRASH_TABLE,
    {
      columns: ["id", "deletedEventId"],
      where: { and: [{ column: "itemId", op: "=", value: id }] },
    }
  );
}

/** The entry `id` as a read shows it, or undefined where none is live. */
async function live(
  t: TestNextly,
  collection: string,
  id: string
): Promise<Record<string, unknown> | undefined> {
  return t.nextly
    .findByID({ collection, id, depth: 0 } as never)
    .then(found => found as unknown as Record<string, unknown>)
    .catch(() => undefined);
}

/** The entry's history as history reads it, its current life, oldest first. */
async function historyOf(
  t: TestNextly,
  collection: string,
  id: string
): Promise<ContentEventRecord[]> {
  const page = await t.nextly.contentEvents.list({
    subject: { kind: "collection", slug: collection, id },
    limit: 100,
  });
  return [...(page.items as ContentEventRecord[])].reverse();
}

interface StoredEvent {
  id: string;
  endedBy: string | null;
  endsSubject: boolean | number;
}

/** Every history event stored for `id`, ended lives included. */
async function storedEvents(t: TestNextly, id: string): Promise<StoredEvent[]> {
  return t.adapter.select<StoredEvent>(CONTENT_EVENTS_TABLE, {
    columns: ["id", "endedBy", "endsSubject"],
    where: { and: [{ column: "subjectId", op: "=", value: id }] },
  });
}

/** The versions recorded for `id`, by number, with the run each names. */
async function versionsOf(
  t: TestNextly,
  id: string
): Promise<{ versionNo: number; importRunId: string | null }[]> {
  const rows = await t.adapter.select<{
    versionNo: number | string | null;
    importRunId: string | null;
  }>(VERSIONS_TABLE, {
    columns: ["versionNo", "importRunId"],
    where: {
      and: [
        { column: "entryId", op: "=", value: id },
        { column: "versionNo", op: "IS NOT NULL" },
      ],
    },
  });
  return rows
    .map(row => ({
      versionNo: Number(row.versionNo),
      importRunId: row.importRunId ?? null,
    }))
    .sort((a, b) => a.versionNo - b.versionNo);
}

/** A trash restore's refusal, as its status and reason; "restored" where it restored. */
async function trashRestoreOf(t: TestNextly, id: string): Promise<unknown> {
  return t.nextly.trash.restore({ id }).then(
    () => "restored",
    (error: unknown) =>
      NextlyError.is(error)
        ? { status: error.statusCode, reason: error.logContext?.reason }
        : error
  );
}

describe.each(getConfiguredTestDialects())(
  "the restore write over a trashed id on %s",
  dialect => {
    it("takes the entry out of the trash, its history going on from the deletion with a restore by the run's person", async () => {
      const { t, run } = await boot(dialect);
      const id = await note(t, "Trashed");
      await t.nextly.update({
        collection: NOTES,
        id,
        data: { title: "Trashed twice over", _overwrite: true },
      } as never);
      const before = await versionsOf(t, id);
      expect(before.length).toBeGreaterThan(0);
      await t.nextly.delete({ collection: NOTES, id });
      const [record] = await trashRecordsOf(t, id);
      expect(record?.deletedEventId).toEqual(expect.any(String));
      const askedBefore = createdAsked.length;

      expect(await restoreWrite(t, backedUp(id), run)).toEqual({
        restored: true,
        id,
      });

      expect((await live(t, NOTES, id))?.title).toBe("From the backup");
      // The site's created event is marked as a restore from the trash, as
      // the trash's own restore marks it.
      expect(createdAsked.slice(askedBefore)).toEqual([
        { id, restoredFrom: "trash" },
      ]);
      // Out of the trash: no record holds the id, and the trash lists none.
      expect(await trashRecordsOf(t, id)).toEqual([]);
      const listed = await t.nextly.trash.list({ collection: NOTES });
      expect(listed.items.map(item => item.itemId)).toEqual([]);
      // One life: the events before the delete, the delete, and the restore,
      // with no second `created`.
      const history = await historyOf(t, NOTES, id);
      const kinds = history.map(event => event.kind);
      expect(kinds[0]).toBe("created");
      expect(kinds.filter(kind => kind === "created")).toHaveLength(1);
      expect(kinds.slice(-2)).toEqual(["deleted", "restored-from-trash"]);
      // The deletion no longer ends the entry, and nothing is stamped ended.
      const stored = await storedEvents(t, id);
      expect(stored.filter(event => event.endedBy !== null)).toEqual([]);
      expect(
        Boolean(
          stored.find(event => event.id === record.deletedEventId)?.endsSubject
        )
      ).toBe(false);
      // The restore is the run's person's.
      const restored = history[history.length - 1];
      expect({
        actorId: restored.actorId,
        actorName: restored.actorName,
      }).toEqual({ actorId: run.person.id, actorName: PERSON_NAME });
      // Its durable versions stayed in the history, and the run's own comes
      // after them, marked as the run's.
      const after = await versionsOf(t, id);
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.slice(before.length)).toEqual([
        {
          versionNo: Math.max(...before.map(v => v.versionNo)) + 1,
          importRunId: run.runId,
        },
      ]);
    });

    it("writes an id that is not in the trash as a new entry, as before", async () => {
      const { t, run } = await boot(dialect);
      const other = await note(t, "Stays trashed");
      await t.nextly.delete({ collection: NOTES, id: other });
      const id = randomUUID();

      expect(await restoreWrite(t, backedUp(id), run)).toEqual({
        restored: true,
        id,
      });

      expect((await live(t, NOTES, id))?.title).toBe("From the backup");
      expect((await historyOf(t, NOTES, id)).map(e => e.kind)).toEqual([
        "created",
      ]);
      // A plain create's event carries no restore mark.
      expect(createdAsked.filter(asked => asked.id === id)).toEqual([
        { id, restoredFrom: undefined },
      ]);
      // Another entry's record is not touched.
      expect(await trashRecordsOf(t, other)).toHaveLength(1);
    });

    it("leaves the record where the write is refused, writing nothing", async () => {
      const { t, run } = await boot(dialect);
      const id = await note(t, "Trashed");
      await t.nextly.delete({ collection: NOTES, id });

      const answer = await restoreWrite(
        t,
        backedUp(id, { title: "From the backup", slug: "Not A Slug" }),
        run
      );

      expect(answer).toMatchObject({
        restored: false,
        issues: [expect.objectContaining({ path: "slug" })],
      });
      expect(await live(t, NOTES, id)).toBeUndefined();
      expect(await trashRecordsOf(t, id)).toHaveLength(1);
      // The deletion still ends its life.
      expect(
        (await storedEvents(t, id)).some(event => Boolean(event.endsSubject))
      ).toBe(true);
    });

    it("takes every record of an id trashed twice, going on with the newer life; the older stays ended", async () => {
      const { t, run } = await boot(dialect);
      const id = randomUUID();
      await note(t, "First life", id);
      await t.nextly.delete({ collection: NOTES, id });
      const [older] = await trashRecordsOf(t, id);
      await note(t, "Second life", id);
      await t.nextly.delete({ collection: NOTES, id });
      const records = await trashRecordsOf(t, id);
      expect(records).toHaveLength(2);
      const newer = records.find(r => r.id !== older.id);

      expect(await restoreWrite(t, backedUp(id), run)).toEqual({
        restored: true,
        id,
      });

      expect(await trashRecordsOf(t, id)).toEqual([]);
      const stored = await storedEvents(t, id);
      // The newer deletion no longer ends anything; the older still does,
      // and only its own life is stamped.
      const endedBy = new Set(
        stored.flatMap(event => (event.endedBy === null ? [] : [event.endedBy]))
      );
      expect([...endedBy]).toEqual([older.deletedEventId]);
      expect(
        Boolean(stored.find(e => e.id === older.deletedEventId)?.endsSubject)
      ).toBe(true);
      expect(
        Boolean(stored.find(e => e.id === newer?.deletedEventId)?.endsSubject)
      ).toBe(false);
      expect((await historyOf(t, NOTES, id)).map(event => event.kind)).toEqual([
        "created",
        "deleted",
        "restored-from-trash",
      ]);
    });

    it("leaves a record kept for another collection made under the same slug", async () => {
      const { t, run } = await boot(dialect);
      const id = await note(t, "Trashed");
      await t.nextly.delete({ collection: NOTES, id });
      // As a collection deleted and made again under the slug leaves it: the
      // record names the registry id of a collection that is gone.
      await t.adapter.update(
        TRASH_TABLE,
        { collectionId: randomUUID() },
        { and: [{ column: "itemId", op: "=", value: id }] }
      );

      expect(await restoreWrite(t, backedUp(id), run)).toEqual({
        restored: true,
        id,
      });

      expect(await trashRecordsOf(t, id)).toHaveLength(1);
    });

    it("finds a record by the id as the database compares ids", async () => {
      const { t, run } = await boot(dialect);
      const id = await note(t, "Trashed");
      await t.nextly.delete({ collection: NOTES, id });

      // The same id in capitals: one id where the database compares ids
      // without case (MySQL's collation), another id everywhere else.
      const spelled = id.toUpperCase();
      expect(await restoreWrite(t, backedUp(spelled), run)).toEqual({
        restored: true,
        id: spelled,
      });

      expect(await trashRecordsOf(t, id)).toHaveLength(
        dialect === "mysql" ? 0 : 1
      );
    });

    it("leaves the record of a target already live, writing over the entry", async () => {
      const { t, run } = await boot(dialect);
      const id = randomUUID();
      await note(t, "First life", id);
      await t.nextly.delete({ collection: NOTES, id });
      // Made again under the id, as a create choosing its id may.
      await note(t, "Live again", id);

      expect(await restoreWrite(t, backedUp(id), run)).toEqual({
        restored: true,
        id,
      });

      expect((await live(t, NOTES, id))?.title).toBe("From the backup");
      expect(await trashRecordsOf(t, id)).toHaveLength(1);
      expect(
        (await historyOf(t, NOTES, id)).map(event => event.kind)
      ).not.toContain("restored-from-trash");
    });

    it("hands the entry it takes out of the trash to the early stop of scheduled releases", async () => {
      const { t, run } = await boot(dialect);
      const id = await note(t, "Scheduled");
      await t.nextly.delete({ collection: NOTES, id });
      // The delete hands it over too; only the restore write's is read.
      await vi.waitFor(() => expect(releaseStops.length).toBeGreaterThan(0));
      releaseStops.length = 0;

      await restoreWrite(t, backedUp(id), run);

      await vi.waitFor(() =>
        expect(releaseStops).toContainEqual({
          documents: [
            { scopeKind: "collection", scopeSlug: NOTES, entryId: id },
          ],
        })
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "the restore write over an entry a deletion took others with on %s",
  dialect => {
    it("refuses the id of a record whose deletion took other entries with it, writing nothing", async () => {
      const { t, run } = await bootLinked(dialect);
      const author = String(
        (await t.nextly.create({ collection: AUTHORS, data: { name: "Ada" } }))
          .item.id
      );
      const book = String(
        (
          await t.nextly.create({
            collection: BOOKS,
            data: { name: "Notes", writtenBy: author },
          })
        ).item.id
      );
      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await live(t, BOOKS, book)).toBeUndefined();

      const answer = await restoreWrite(
        t,
        backedUp(
          author,
          { name: "Ada" },
          { slug: AUTHORS, shared: { title: "Ada", slug: "ada" } }
        ),
        run
      );

      expect(answer).toEqual({
        restored: false,
        entry: { kind: "collection", slug: AUTHORS, id: author },
        issues: [
          {
            path: "id",
            code: "IN_TRASH_WITH_OTHERS",
            message: expect.any(String),
            locale: null,
          },
        ],
      });
      // The refusal names no other collection.
      const [issue] = (answer as { issues: { message: string }[] }).issues;
      expect(issue.message).not.toContain(BOOKS);
      expect(await live(t, AUTHORS, author)).toBeUndefined();
      expect(await trashRecordsOf(t, author)).toHaveLength(1);
      // The record is whole: its restore brings the author and the book back.
      expect(await trashRestoreOf(t, author)).toBe("restored");
      expect(await live(t, AUTHORS, author)).toBeDefined();
      expect(await live(t, BOOKS, book)).toBeDefined();
    });

    it("writes an entry a deletion took as new, and the record's own restore then refuses its id", async () => {
      const { t, run } = await bootLinked(dialect);
      const author = String(
        (await t.nextly.create({ collection: AUTHORS, data: { name: "Ada" } }))
          .item.id
      );
      const book = String(
        (
          await t.nextly.create({
            collection: BOOKS,
            data: { name: "Notes", writtenBy: author },
          })
        ).item.id
      );
      await t.nextly.delete({ collection: AUTHORS, id: author });
      const [record] = await trashRecordsOf(t, author);

      // The book has no record of its own: it is kept inside its author's.
      expect(
        await restoreWrite(
          t,
          backedUp(
            book,
            { name: "Notes" },
            {
              slug: BOOKS,
              shared: { title: "Notes", slug: "notes", writtenBy: null },
            }
          ),
          run
        )
      ).toEqual({ restored: true, id: book });

      expect(await live(t, BOOKS, book)).toBeDefined();
      expect(await trashRecordsOf(t, author)).toHaveLength(1);
      // The author's restore would put the book back under an id taken, so
      // it is refused, writing nothing.
      expect(await trashRestoreOf(t, author)).toEqual({
        status: 409,
        reason: "restore-member-id-taken",
      });
      // Emptying the author leaves the book's life open: it is live again.
      await t.nextly.trash.empty({ ids: [record.id] });
      expect(
        (await storedEvents(t, book)).filter(event => event.endedBy !== null)
      ).toEqual([]);
      expect(await live(t, BOOKS, book)).toBeDefined();
    });
  }
);
