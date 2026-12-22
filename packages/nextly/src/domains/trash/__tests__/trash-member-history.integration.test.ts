/**
 * The history of an entry a trashed entry's deletion took with it (a member of its group) ends
 * when the trash removes it for good, and not before.
 *
 * - An emptying ends each member's life as the person who emptied it: one `deleted` event that
 *   ends its subject, stamping every event of that life, so retention removes them once the
 *   activity log's window has passed, as it does a deleted entry's.
 * - The daily clean-up ends them as the system's, under the slug the member's collection has
 *   now, where a rename since the delete moved its history.
 * - While the member is in the trash its history stays open, so retention keeps it whatever the
 *   window; a restore brings it back with that history open, as before.
 * - A member whose id an entry holds again is left alone: that entry's life is its own.
 *
 * What would separate a sound removal from a broken one: a member's history left open forever
 * (never prunable), ended under a slug its events no longer carry (stamping nothing), ended at
 * the delete (left ended by a restore), or ended over an entry made again under its id.
 *
 * @module domains/trash/__tests__/trash-member-history.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import { TRASH_TABLE, type TrashedEntry } from "../../../schemas/trash";
import type { ServiceContainer } from "../../../services";
import type { Logger } from "../../../shared/types";
import { pruneContentEventsSafely } from "../../content-events/prune";
import { DynamicCollectionRegistryService } from "../../dynamic-collections/services/dynamic-collection-registry-service";
import { rowGivenBack } from "../kept-values";
import { purgeExpiredTrash } from "../trash-records";

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "trashhist_authors";
const BOOKS = "trashhist_books";
const RENAMED = "trashhist_volumes";
const ADMIN = "trashhist-admin";
const DAY_MS = 24 * 60 * 60 * 1000;
/** The activity log's window the prune is run with. */
const WINDOW_MS = 7 * DAY_MS;

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/**
 * Authors, and books deleted with their author: a Schema Builder relation, the only kind whose
 * key deletes the entries pointing at its target. In development the Builder's save applies the
 * table, with its foreign key, at once.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  // Books keep versions: a save records a history event only where it
  // records a version, so a book's second save gives its history the second
  // event every test here judges along with the first.
  for (const [name, fields, more] of [
    [AUTHORS, [{ name: "name", type: "text" }], {}],
    [
      BOOKS,
      [
        { name: "title", type: "text" },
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
  ] as const) {
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      { name, label: name, fields, ...more }
    );
  }
  await superAdminUser(current, ADMIN);
  return current;
}

/** An author and a book of theirs, saved twice so its history has more than one event. */
async function authorWithBook(
  t: TestNextly
): Promise<{ author: string; book: string }> {
  const author = String(
    (await t.nextly.create({ collection: AUTHORS, data: { name: "Ada" } })).item
      .id
  );
  const book = String(
    (
      await t.nextly.create({
        collection: BOOKS,
        data: { title: "Notes", writtenBy: author },
      })
    ).item.id
  );
  // An update names the version it changes, as a client sends back the
  // `_rev` of its last read.
  const { _rev } = (await t.nextly.findByID({
    collection: BOOKS,
    id: book,
    depth: 0,
  })) as { _rev?: unknown };
  await t.nextly.update({
    collection: BOOKS,
    id: book,
    data: { title: "Notes, revised", _rev },
  });
  return { author, book };
}

interface StoredEvent {
  id: string;
  kind: string;
  subjectSlug: string | null;
  endsSubject: boolean | number;
  endedBy: string | null;
  actorKind: string;
  actorId: string | null;
}

/** Every history event of the entry `id`, under any slug. */
async function eventsOf(t: TestNextly, id: string): Promise<StoredEvent[]> {
  return t.adapter.select<StoredEvent>(CONTENT_EVENTS_TABLE, {
    columns: [
      "id",
      "kind",
      "subjectSlug",
      "endsSubject",
      "endedBy",
      "actorKind",
      "actorId",
    ],
    where: { and: [{ column: "subjectId", op: "=", value: id }] },
    orderBy: [{ column: "id", direction: "asc" }],
  });
}

/** Whether every event of `events` is of a life no deletion has ended. */
function allOpen(events: readonly StoredEvent[]): boolean {
  return events.every(event => event.endedBy === null && !event.endsSubject);
}

/**
 * The one event that ended the life `events` belong to, held to have stamped every one of
 * them: what retention removes once it is older than the window.
 */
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

/** A retention pass on the window, as if run at `at`. */
async function pruneAt(t: TestNextly, at: number): Promise<void> {
  await pruneContentEventsSafely(
    { db: t.adapter, now: () => new Date(at) },
    WINDOW_MS,
    10
  );
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("an emptying ends the history of an entry the delete took, as the person who emptied it, and retention then removes it", async () => {
    const t = await boot(dialect);
    const { author, book } = await authorWithBook(t);
    await t.nextly.delete({ collection: AUTHORS, id: author });
    const held = await eventsOf(t, book);
    expect(held.length).toBeGreaterThan(1);
    expect(allOpen(held)).toBe(true);

    // Past the window, in the trash: kept, whatever the window.
    await pruneAt(t, Date.now() + WINDOW_MS + DAY_MS);
    expect(await eventsOf(t, book)).toEqual(held);

    await t.nextly.trash.empty({ user: { id: ADMIN }, overrideAccess: false });

    const ended = await eventsOf(t, book);
    expect(ended).toHaveLength(held.length + 1);
    expect(endingOf(ended)).toMatchObject({
      subjectSlug: BOOKS,
      actorKind: "person",
      actorId: ADMIN,
    });
    // Within the window of its end it is kept; past it, it goes.
    await pruneAt(t, Date.now() + WINDOW_MS - DAY_MS);
    expect(await eventsOf(t, book)).toHaveLength(ended.length);
    await pruneAt(t, Date.now() + WINDOW_MS + DAY_MS);
    expect(await eventsOf(t, book)).toEqual([]);
  });

  it("the daily clean-up ends it as the system's, under the slug its collection has now", async () => {
    const t = await boot(dialect);
    const { author, book } = await authorWithBook(t);
    await t.nextly.delete({ collection: AUTHORS, id: author });
    // Renamed as the Schema Builder renames it; the rename moves the
    // collection's history to the new slug.
    await new DynamicCollectionRegistryService(
      t.adapter,
      SILENT
    ).updateCollectionMetadata(BOOKS, { slug: RENAMED });
    const held = await eventsOf(t, book);
    expect(held.map(event => event.subjectSlug)).toEqual(
      held.map(() => RENAMED)
    );
    expect(allOpen(held)).toBe(true);

    const purged = await purgeExpiredTrash(
      t.adapter,
      new Date(Date.now() + 31 * DAY_MS)
    );

    expect(purged.map(item => item.itemId)).toEqual([author]);
    const ended = await eventsOf(t, book);
    expect(ended).toHaveLength(held.length + 1);
    expect(endingOf(ended)).toMatchObject({
      subjectSlug: RENAMED,
      actorKind: "system",
      actorId: null,
    });
    await pruneAt(t, Date.now() + WINDOW_MS + DAY_MS);
    expect(await eventsOf(t, book)).toEqual([]);
  });

  it("a restore brings the entry the delete took back with its history open", async () => {
    const t = await boot(dialect);
    const { author, book } = await authorWithBook(t);
    const before = await eventsOf(t, book);
    await t.nextly.delete({ collection: AUTHORS, id: author });

    await t.nextly.trash.restore({ id: author });

    const after = await eventsOf(t, book);
    expect(after).toEqual(before);
    expect(allOpen(after)).toBe(true);
    // A live entry's history: no window removes it.
    await pruneAt(t, Date.now() + WINDOW_MS + DAY_MS);
    expect(await eventsOf(t, book)).toEqual(before);
  });

  it("an emptying leaves the history of an id an entry holds again as it is", async () => {
    const t = await boot(dialect);
    const { author, book } = await authorWithBook(t);
    await t.nextly.delete({ collection: AUTHORS, id: author });
    const [record] = await t.adapter.select<{ stored: unknown }>(TRASH_TABLE, {
      columns: ["stored"],
      where: { and: [{ column: "itemId", op: "=", value: author }] },
    });
    const stored = (
      typeof record.stored === "string"
        ? JSON.parse(record.stored)
        : record.stored
    ) as TrashedEntry;
    const [member] = stored.deletedWith ?? [];
    expect(member?.entryId).toBe(book);
    // The book's own row, as the trash kept it, written again under its id
    // with no author: an entry living under that id now.
    const own = member.stored.tables.find(
      kept => kept.table === member.tableName
    );
    expect(own?.rows).toHaveLength(1);
    const again = Object.fromEntries(
      Object.entries(rowGivenBack(own?.rows[0] ?? {})).map(
        ([column, value]) => [column, /written/i.test(column) ? null : value]
      )
    );
    await t.adapter.insert(member.tableName, again);
    const held = await eventsOf(t, book);

    await t.nextly.trash.empty({ user: { id: ADMIN }, overrideAccess: false });

    expect(await t.adapter.select(TRASH_TABLE)).toEqual([]);
    expect(await eventsOf(t, book)).toEqual(held);
    expect(allOpen(held)).toBe(true);
  });
});
