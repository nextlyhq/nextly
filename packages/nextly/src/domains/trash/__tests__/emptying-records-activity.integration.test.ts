/**
 * Removing entries from the trash for good is recorded in the activity log.
 *
 * - An emptying records each entry it removed as a delete by whoever emptied
 *   it, as a bulk delete records each entry it deletes: a person through
 *   REST, an API key through REST as the key, and a person through the
 *   Direct API as `nextly trash empty` calls it. Each row names the entry's
 *   collection and id, is titled by the label the trash kept, says
 *   `trash: emptied`, and holds none of the entry's values.
 * - A refused emptying, and one that removed nothing, record nothing.
 * - The rows are written in the removal's transaction: a row that cannot be
 *   written leaves every entry in the trash.
 * - The daily clean-up records one System row per batch, with how many
 *   entries it removed from which collections, and none when nothing was
 *   due.
 *
 * @module domains/trash/__tests__/emptying-records-activity.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { buildUserContext } from "../../../auth/user-context";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { NextlyError } from "../../../errors/nextly-error";
import { LOCAL_SITE } from "../../../operations/run/local-site";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { TRASH_TABLE } from "../../../schemas/trash";
import type { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { purgeExpiredTrash } from "../trash-records";

const POSTS = "trashlog_posts";
const NOTES = "trashlog_notes";
const ADMIN = "trashlog-admin";
/** Written into every entry's body, a value no row may hold. */
const MARKER = "trashlog-marker-7f3a";
const DAY_MS = 24 * 60 * 60 * 1000;

let current: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      defineCollection({
        slug: NOTES,
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
    ],
  });
  await superAdminUser(current, ADMIN);
  return current;
}

/** An entry of `collection` titled `title`, moved to the trash; its id. */
async function trashedEntry(
  t: TestNextly,
  collection: string,
  title: string
): Promise<string> {
  const made = await t.nextly.create({
    collection,
    data: { title, body: `${MARKER} ${title}` },
  });
  const id = String(made.item.id);
  await t.nextly.delete({ collection, id });
  return id;
}

/** How many trash records the trash holds. */
async function inTrash(t: TestNextly): Promise<number> {
  return (await t.adapter.select(TRASH_TABLE)).length;
}

type Row = Record<string, unknown>;

/** Every activity row's id, to tell the rows a step writes from earlier ones. */
async function rowIds(t: TestNextly): Promise<Set<string>> {
  const rows = await t.adapter.select<Row>("activity_log");
  return new Set(rows.map(row => String(row.id)));
}

/** The activity rows written since `before` was read. */
async function rowsSince(t: TestNextly, before: Set<string>): Promise<Row[]> {
  const rows = await t.adapter.select<Row>("activity_log");
  return rows.filter(row => !before.has(String(row.id)));
}

/** A row's metadata, decoded: JSON on PostgreSQL and MySQL, text on SQLite. */
function factsOf(row: Row): Record<string, unknown> {
  const value = row.metadata;
  const decoded: unknown =
    typeof value === "string" ? JSON.parse(value) : value;
  return decoded !== null && typeof decoded === "object"
    ? (decoded as Record<string, unknown>)
    : {};
}

/** What a removal's row says, in the columns this suite holds it to. */
function said(row: Row) {
  return {
    actorType: row.actorType,
    userId: row.userId,
    action: row.action,
    collection: row.collection,
    entryId: row.entryId,
    entryTitle: row.entryTitle,
    trash: factsOf(row).trash,
  };
}

/** Rows sorted by entry id, for a comparison that does not hang on order. */
function byEntry<T extends { entryId: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    String(a.entryId).localeCompare(String(b.entryId))
  );
}

/** Whether any column of any of `rows` holds the marker. */
function holdsMarker(rows: Row[]): boolean {
  return rows.some(row =>
    Object.values(row).some(value =>
      JSON.stringify(value ?? null).includes(MARKER)
    )
  );
}

/** A signed-in session's cookie for `userId`. */
async function sessionOf(userId: string): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return `nextly_session=${token}`;
}

/** `POST /api/trash/empty` with `headers`; its status. */
async function restEmpty(
  headers: Record<string, string>,
  body: unknown
): Promise<number> {
  const path = ["trash", "empty"];
  const res = await createDynamicHandlers().POST(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  await res.text();
  return res.status;
}

/** A full-access API key made by `userId`: its id and its secret. */
async function apiKeyOf(
  t: TestNextly,
  userId: string
): Promise<{ id: string; key: string }> {
  const apiKeys = t.getService("apiKeyService") as unknown as {
    createApiKey: (
      userId: string,
      input: { name: string; tokenType: string; expiresIn: string }
    ) => Promise<{ meta: { id: string }; key: string }>;
  };
  const { meta, key } = await apiKeys.createApiKey(userId, {
    name: "trash emptier",
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return { id: meta.id, key };
}

/** The code and status a call was refused with, or "done". */
async function outcome(call: () => Promise<unknown>): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    if (NextlyError.is(error)) return error.statusCode;
    return "failed";
  }
  return "done";
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("a person's REST emptying records each entry it removed as a delete by them, from its collection, with no value", async () => {
    const t = await boot(dialect);
    const first = await trashedEntry(t, POSTS, "First post");
    const second = await trashedEntry(t, POSTS, "Second post");
    const note = await trashedEntry(t, NOTES, "A note");
    const before = await rowIds(t);

    expect(await restEmpty({ cookie: await sessionOf(ADMIN) }, {})).toBe(200);

    expect(await inTrash(t)).toBe(0);
    const rows = await rowsSince(t, before);
    // One row per entry removed: how many, and from which collections.
    expect(byEntry(rows.map(said))).toEqual(
      byEntry(
        [
          [first, POSTS, "First post"],
          [second, POSTS, "Second post"],
          [note, NOTES, "A note"],
        ].map(([entryId, collection, entryTitle]) => ({
          actorType: "user",
          userId: ADMIN,
          action: "delete",
          collection,
          entryId,
          entryTitle,
          trash: "emptied",
        }))
      )
    );
    expect(holdsMarker(rows)).toBe(false);
  });

  it("an API key's REST emptying records each entry as the key's", async () => {
    const t = await boot(dialect);
    const id = await trashedEntry(t, POSTS, "Keyed post");
    const { id: keyId, key } = await apiKeyOf(t, ADMIN);
    const before = await rowIds(t);

    expect(
      await restEmpty({ authorization: `Bearer ${key}` }, { collection: POSTS })
    ).toBe(200);

    expect(await inTrash(t)).toBe(0);
    expect((await rowsSince(t, before)).map(said)).toEqual([
      {
        actorType: "apiKey",
        userId: keyId,
        action: "delete",
        collection: POSTS,
        entryId: id,
        entryTitle: "Keyed post",
        trash: "emptied",
      },
    ]);
  });

  it("an emptying through the Direct API as `nextly trash empty` makes it records it as the person's", async () => {
    const t = await boot(dialect);
    const id = await trashedEntry(t, NOTES, "Local note");
    const before = await rowIds(t);
    // The handle and the caller the command builds for the person it acts as.
    const { nextly } = LOCAL_SITE.forAccess({
      kind: "person",
      person: { id: ADMIN, name: ADMIN },
    });

    const { item } = await nextly.trash.empty({
      user: buildUserContext({
        id: ADMIN,
        name: ADMIN,
        email: `${ADMIN}@example.test`,
        roles: [],
      }),
      collection: NOTES,
    });

    expect(item.removed.map(removed => removed.itemId)).toEqual([id]);
    const rows = await rowsSince(t, before);
    expect(rows.map(said)).toEqual([
      {
        actorType: "user",
        userId: ADMIN,
        action: "delete",
        collection: NOTES,
        entryId: id,
        entryTitle: "Local note",
        trash: "emptied",
      },
    ]);
    expect(holdsMarker(rows)).toBe(false);
  });

  it("a refused emptying, and one that removed nothing, record nothing", async () => {
    const t = await boot(dialect);
    await trashedEntry(t, POSTS, "Kept post");
    // Sees the posts' trash, and holds `empty` on the notes alone.
    const notesOnly = await userWhoMay(t, "trashlog-notes", "empty", [NOTES]);
    await grantTo(t, notesOnly, "read", [POSTS]);
    const before = await rowIds(t);

    // Refused: the person may not empty the posts.
    expect(
      await restEmpty(
        { cookie: await sessionOf(notesOnly) },
        { collection: POSTS }
      )
    ).toBe(403);
    // Nothing of the notes is in the trash.
    expect(
      await restEmpty({ cookie: await sessionOf(ADMIN) }, { collection: NOTES })
    ).toBe(200);

    expect(await inTrash(t)).toBe(1);
    expect(await rowsSince(t, before)).toEqual([]);
  });

  it("an emptying whose row cannot be written removes nothing", async () => {
    const t = await boot(dialect);
    await trashedEntry(t, POSTS, "Unrecorded post");
    await trashedEntry(t, NOTES, "Unrecorded note");
    const before = await rowIds(t);
    const service = container.get<ActivityLogService>("activityLogService");
    vi.spyOn(service, "logActivityInTx").mockRejectedValue(
      new Error("the activity log refused the row")
    );

    expect(
      await outcome(() =>
        t.nextly.trash.empty({ user: { id: ADMIN }, overrideAccess: false })
      )
    ).not.toBe("done");

    expect(await inTrash(t)).toBe(2);
    expect(await rowsSince(t, before)).toEqual([]);
  });

  it("the daily clean-up records one System row with how many entries it removed and from which collections, and none when nothing was due", async () => {
    const t = await boot(dialect);
    await trashedEntry(t, POSTS, "Old post");
    await trashedEntry(t, POSTS, "Older post");
    await trashedEntry(t, NOTES, "Old note");
    const now = Date.now();

    const early = await rowIds(t);
    expect(await purgeExpiredTrash(t.adapter, new Date(now + DAY_MS))).toEqual(
      []
    );
    expect(await rowsSince(t, early)).toEqual([]);

    const before = await rowIds(t);
    const purged = await purgeExpiredTrash(
      t.adapter,
      new Date(now + 31 * DAY_MS)
    );

    expect(purged).toHaveLength(3);
    expect(await inTrash(t)).toBe(0);
    const rows = await rowsSince(t, before);
    expect(
      rows.map(row => ({
        actorType: row.actorType,
        userId: row.userId,
        action: row.action,
        collection: row.collection,
        run: factsOf(row).run,
        outcome: factsOf(row).outcome,
        counts: factsOf(row).counts,
        collections: factsOf(row).collections,
      }))
    ).toEqual([
      {
        actorType: "system",
        userId: "system",
        action: "run",
        collection: "system-runs",
        run: "trash-purge",
        outcome: "finished",
        counts: { deleted: 3 },
        collections: { [POSTS]: { deleted: 2 }, [NOTES]: { deleted: 1 } },
      },
    ]);
    expect(holdsMarker(rows)).toBe(false);

    // A later pass finds nothing due and writes nothing.
    const after = await rowIds(t);
    expect(
      await purgeExpiredTrash(t.adapter, new Date(now + 32 * DAY_MS))
    ).toEqual([]);
    expect(await rowsSince(t, after)).toEqual([]);
  });
});
