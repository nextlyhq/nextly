/**
 * A delete on a database the trash table has not reached yet (before
 * `nextly migrate`) stays permanent, and still treats the entries its
 * database deletes with the entry as the trash path does: the walk that
 * finds them runs only to ask, with nothing kept.
 *
 * - A person who may not delete a collection the delete would take entries
 *   of is refused, and nothing is deleted; trusted code is not asked.
 * - What a taken entry leaves behind is swept (here its recovery points).
 * - Its public address is let go.
 * - Its history ends in the delete's own transaction, as the deleting
 *   caller's, or the system's where no one is named: one `deleted` event,
 *   so retention can remove it once the window passes.
 * - A delete that fails after that point leaves the history as it was.
 * - A delete that takes nothing goes on as before.
 *
 * What would separate a sound delete from a broken one:
 * - a taken entry deleted for a person who may not delete its collection;
 * - its recovery points, address or open history left behind for good;
 * - its history ended outside the delete's transaction, so a failed delete
 *   still ends it;
 * - its history ended as no one.
 *
 * @module domains/trash/__tests__/no-trash-table-delete.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { resetFilterRegistry } from "../../../filters";
import { definePlugin } from "../../../plugins/plugin-context";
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
import { CollectionMutationService } from "../../collections/services/collection-mutation-service";
import { memoryParticipant } from "../../public-addresses/__tests__/memory-participant";
import {
  addParticipant,
  removeParticipant,
  type ParticipantRunner,
} from "../../public-addresses/participants";

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "notrash_authors";
const BOOKS = "notrash_books";
const NOTES = "notrash_notes";
const ADMIN = "notrash-admin";

let current: TestNextly | undefined;
const joined: ParticipantRunner[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const runner of joined.splice(0)) removeParticipant(runner);
  await current?.destroy();
  current = undefined;
  resetFilterRegistry();
  vi.unstubAllEnvs();
});

/** Books live at /books/{handle}, as a plugin's address settings say. */
const addresses = definePlugin({
  name: "@test/no-trash-address-source",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.filters.add(
      "publicAddress.template",
      (value: string | undefined, context: { slug: string }) =>
        context.slug === BOOKS ? "/books/{handle}" : value
    );
  },
});

/**
 * Authors; books deleted with their author, keeping versions, so a save
 * records a history event; notes on their own. Made in the Schema Builder,
 * whose save applies each table, with its foreign key, at once in
 * development. Then the trash table is dropped, as on a database
 * `nextly migrate` has not brought it to yet.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect, plugins: [addresses] });
  const text = (name: string) => ({ name, type: "text" });
  for (const [name, fields, more] of [
    [AUTHORS, [text("name")], {}],
    [
      BOOKS,
      [
        text("title"),
        text("handle"),
        {
          name: "writtenBy",
          type: "relationship",
          options: {
            target: AUTHORS,
            relationType: "manyToOne",
            onDelete: "cascade",
          },
        },
      ],
      { versions: true },
    ],
    [NOTES, [text("title")], {}],
  ] as const) {
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      { name, label: name, fields, ...more }
    );
  }
  await superAdminUser(current, ADMIN);
  await current.adapter.dropTable(TRASH_TABLE);
  expect(await current.adapter.tableExists(TRASH_TABLE)).toBe(false);
  return current;
}

/** An author and a book of theirs at /books/`handle`. */
async function authorWithBook(
  t: TestNextly,
  handle = "notes"
): Promise<{ author: string; book: string }> {
  const author = String(
    (await t.nextly.create({ collection: AUTHORS, data: { name: "Ada" } })).item
      .id
  );
  const book = String(
    (
      await t.nextly.create({
        collection: BOOKS,
        data: { title: "Notes", handle, writtenBy: author },
      })
    ).item.id
  );
  return { author, book };
}

/** Whether `id` of `collection` is there to read. */
async function exists(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  try {
    await t.nextly.findByID({ collection, id, depth: 0 });
    return true;
  } catch (error) {
    if (NextlyError.is(error) && error.statusCode === 404) return false;
    throw error;
  }
}

interface StoredEvent {
  id: string;
  kind: string;
  endsSubject: boolean | number;
  endedBy: string | null;
  actorKind: string;
  actorId: string | null;
}

/** Every history event of the entry `id`. */
async function eventsOf(t: TestNextly, id: string): Promise<StoredEvent[]> {
  return t.adapter.select<StoredEvent>(CONTENT_EVENTS_TABLE, {
    columns: ["id", "kind", "endsSubject", "endedBy", "actorKind", "actorId"],
    where: { and: [{ column: "subjectId", op: "=", value: id }] },
    orderBy: [{ column: "id", direction: "asc" }],
  });
}

/** The one event that ended `events`' life, held to have stamped every one of them. */
function endingOf(events: readonly StoredEvent[]): StoredEvent {
  const endings = events.filter(event => Boolean(event.endsSubject));
  expect(endings).toHaveLength(1);
  const [ending] = endings;
  expect(ending.kind).toBe("deleted");
  expect(events.map(event => event.endedBy)).toEqual(
    events.map(() => ending.id)
  );
  return ending;
}

/** A refusal as its caller is told it. */
function refusalOf(error: unknown): unknown {
  return NextlyError.is(error)
    ? { code: error.code, message: error.publicMessage }
    : error;
}

describe.each(getConfiguredTestDialects())(
  "a delete with no trash table yet (%s)",
  dialect => {
    it.each(["direct", "bulk"] as const)(
      "refuses a %s delete, deleting nothing, to a person who may not delete a collection it would take entries of",
      async via => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        // May read and delete authors, and not books.
        const deleter = await userWhoMay(t, "notrash-deleter", "read", [
          AUTHORS,
        ]);
        await grantTo(t, deleter, "delete", [AUTHORS]);
        const as = { user: { id: deleter }, overrideAccess: false };

        const refused =
          via === "bulk"
            ? (
                await t.nextly.bulkDelete({
                  collection: AUTHORS,
                  ids: [author],
                  ...as,
                })
              ).failures.map(failure => ({
                code: failure.code,
                message: failure.message,
              }))[0]
            : await t.nextly
                .delete({ collection: AUTHORS, id: author, ...as })
                .then(() => undefined, refusalOf);

        expect(refused).toMatchObject({ code: "FORBIDDEN" });
        expect(JSON.stringify(refused)).not.toContain(BOOKS);
        expect(await exists(t, AUTHORS, author)).toBe(true);
        expect(await exists(t, BOOKS, book)).toBe(true);
      }
    );

    it("deletes the group for trusted code, which is not asked", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);

      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect(await exists(t, AUTHORS, author)).toBe(false);
      expect(await exists(t, BOOKS, book)).toBe(false);
    });

    it("sweeps the recovery points of an entry it takes", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      await t.adapter.insert(VERSIONS_TABLE, {
        id: randomUUID(),
        scopeKind: "collection",
        scopeSlug: BOOKS,
        entryId: book,
        versionNo: null,
        status: "draft",
        isAutosave: true,
        snapshot: JSON.stringify({ title: "Unsaved" }),
        label: null,
        locale: "en",
        sourceVersionNo: null,
        createdBy: ADMIN,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
      const points = async () =>
        (
          await t.adapter.select(VERSIONS_TABLE, {
            where: {
              and: [
                { column: "entryId", op: "=", value: book },
                { column: "isAutosave", op: "=", value: true },
              ],
            },
          })
        ).length;
      expect(await points()).toBe(1);

      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect(await points()).toBe(0);
    });

    it.each(["direct", "bulk"] as const)(
      "lets go of the public address of an entry a %s delete takes",
      async via => {
        const t = await boot(dialect);
        const participant = memoryParticipant();
        addParticipant(participant.runner, "plugin:test");
        joined.push(participant.runner);
        const { author, book } = await authorWithBook(t, "kept");
        expect(participant.held()).toEqual({ "en|/books/kept": `${BOOKS}:${book}` });

        if (via === "bulk") {
          const { failures } = await t.nextly.bulkDelete({
            collection: AUTHORS,
            ids: [author],
          });
          expect(failures).toEqual([]);
        } else {
          await t.nextly.delete({ collection: AUTHORS, id: author });
        }

        expect(participant.held()).toEqual({});
      }
    );

    it("ends the history of an entry it takes as the person who deleted it, in one deleted event", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const held = await eventsOf(t, book);
      expect(held.length).toBeGreaterThan(0);

      await t.nextly.delete({
        collection: AUTHORS,
        id: author,
        user: { id: ADMIN },
        overrideAccess: false,
      });

      const ended = await eventsOf(t, book);
      expect(ended).toHaveLength(held.length + 1);
      expect(endingOf(ended)).toMatchObject({
        actorKind: "person",
        actorId: ADMIN,
      });
    });

    it("ends it as the system's where trusted code deletes with no one named", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);

      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect(endingOf(await eventsOf(t, book))).toMatchObject({
        actorKind: "system",
        actorId: null,
      });
    });

    it("leaves everything, the taken entry's history included, where the delete fails after ending it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const held = await eventsOf(t, book);
      // The deleted entry's own history event is the delete's last write
      // before it commits: it fails, so the delete rolls back.
      const service = CollectionMutationService.prototype as unknown as {
        recordHistoryEvent: (...args: unknown[]) => Promise<{ id: string }>;
      };
      const original = service.recordHistoryEvent;
      vi.spyOn(service, "recordHistoryEvent").mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        const [, collection, , event] = args as [
          unknown,
          string,
          string,
          { kind: string },
        ];
        if (collection === AUTHORS && event.kind === "deleted") {
          return Promise.reject(new Error("the event store refused"));
        }
        return original.apply(this, args);
      });

      await expect(
        t.nextly.delete({ collection: AUTHORS, id: author })
      ).rejects.toThrow();

      expect(await exists(t, AUTHORS, author)).toBe(true);
      expect(await exists(t, BOOKS, book)).toBe(true);
      expect(await eventsOf(t, book)).toEqual(held);
    });

    it("deletes an entry that takes nothing as before", async () => {
      const t = await boot(dialect);
      const note = String(
        (await t.nextly.create({ collection: NOTES, data: { title: "Hi" } }))
          .item.id
      );
      const { author, book } = await authorWithBook(t);
      const before = await eventsOf(t, book);

      await t.nextly.delete({ collection: NOTES, id: note });

      expect(await exists(t, NOTES, note)).toBe(false);
      expect(endingOf(await eventsOf(t, note)).kind).toBe("deleted");
      expect(await exists(t, AUTHORS, author)).toBe(true);
      expect(await eventsOf(t, book)).toEqual(before);
    });
  }
);
