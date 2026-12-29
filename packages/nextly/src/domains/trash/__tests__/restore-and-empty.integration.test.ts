/**
 * A trashed entry comes back as it was, and leaves the trash for good when it
 * is emptied or its thirty days pass.
 *
 * - A restore puts it back under its id, in every language, with its history
 *   read as one life, and a published entry comes back as a draft.
 * - Where another entry has taken its unique slug since, the restore writes
 *   nothing and names the slug; asked again with a new one, it restores.
 * - The site's created event is recorded, marked as a restore; a plain
 *   create's is not marked.
 * - Emptying removes it for good and ends its history; the daily clean-up
 *   removes what is past its purge date, and nothing younger.
 * - The preset Editor restores; the preset Author is refused, as deleting is
 *   refused to it.
 *
 * @module domains/trash/__tests__/restore-and-empty.integration.test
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
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { getDialectTables } from "../../../database/index";
import { NextlyError } from "../../../errors/nextly-error";
import { getEventBus } from "../../../events/event-bus";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import { TRASH_TABLE } from "../../../schemas/trash";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { pruneContentEventsSafely } from "../../content-events/prune";
import { scheduleAsItStands } from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";
import { RELEASES_RESOURCE } from "../../releases/releases-resource";
import type { WebhookEvent } from "../../webhooks/types";
import type { CacheRevalidator } from "../../../revalidation/types";
import { createDynamicHandlers } from "../../../routeHandler";
import { purgeExpiredTrash } from "../trash-records";

perLanguageStorageSuite();

/** A restore's result, unwrapped from its mutation envelope. */
const restoreOf = async (
  t: TestNextly,
  args: Parameters<TestNextly["nextly"]["trash"]["restore"]>[0]
) => (await t.nextly.trash.restore(args)).item;

/** An emptying's result, unwrapped from its mutation envelope. */
const emptyOf = async (
  t: TestNextly,
  args?: Parameters<TestNextly["nextly"]["trash"]["empty"]>[0]
) => (await t.nextly.trash.empty(args)).item;

const POSTS = "trashback_posts";
const LANGUAGES = { locales: ["en", "de"], defaultLocale: "en" };
const DAY_MS = 24 * 60 * 60 * 1000;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: LANGUAGES,
    // The preset roles, as a real boot seeds them.
    seedPublic: true,
    collections: [
      defineCollection({
        slug: POSTS,
        localized: true,
        status: true,
        grants: { presets: ["editor", "author"] },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "slug", unique: true }),
          // A unique field no one but trusted code may write.
          text({
            name: "code",
            unique: true,
            localized: false,
            access: { create: () => false, update: () => false },
          }),
        ],
      }),
    ],
  });
  return current;
}

/** A post in English and German; its id. */
async function post(
  t: TestNextly,
  slug: string,
  status: "draft" | "published" = "draft"
): Promise<string> {
  const made = await t.nextly.create({
    collection: POSTS,
    data: { title: "Hello", slug, status },
  });
  const id = String(made.item.id);
  await t.nextly.update({
    collection: POSTS,
    id,
    locale: "de",
    data: { title: "Hallo", _overwrite: true },
  } as never);
  return id;
}

async function stored(t: TestNextly, id: string, locale = "en") {
  return t.nextly
    .findByID({ collection: POSTS, id, locale, draft: true } as never)
    .then(found => found as unknown as Record<string, unknown>)
    .catch(() => undefined);
}

async function trashed(t: TestNextly, id: string): Promise<number> {
  const rows = await t.adapter.select(TRASH_TABLE, {
    where: { and: [{ column: "itemId", op: "=", value: id }] },
  });
  return rows.length;
}

/** The kinds of the entry's history events, oldest first, as history reads it. */
async function historyKinds(t: TestNextly, id: string): Promise<string[]> {
  const page = await t.nextly.contentEvents.list({
    subject: { kind: "collection", slug: POSTS, id },
    limit: 100,
  });
  return page.items.map(event => event.kind).reverse();
}

interface EventRow {
  type: string;
  payload: unknown;
}

/** The recorded `entry.created` events of `id`. */
async function createdEvents(
  t: TestNextly,
  id: string
): Promise<WebhookEvent[]> {
  const rows = await t.adapter.select<EventRow>("nextly_events");
  return rows
    .map(
      row =>
        (typeof row.payload === "string"
          ? JSON.parse(row.payload)
          : row.payload) as WebhookEvent
    )
    .filter(
      event => event.type === "entry.created" && event.resource.id === id
    );
}

interface StoredEvent {
  endedBy: string | null;
  endsSubject: boolean | number;
}

/** The entry's history events that a deletion's stamp ends. */
async function endedEvents(t: TestNextly, id: string): Promise<StoredEvent[]> {
  const rows = await t.adapter.select<StoredEvent>(CONTENT_EVENTS_TABLE, {
    columns: ["endedBy", "endsSubject"],
    where: { and: [{ column: "subjectId", op: "=", value: id }] },
  });
  return rows.filter(row => row.endedBy !== null);
}

/** A user holding the preset role `slug`; their id. */
async function withPreset(t: TestNextly, slug: string): Promise<string> {
  const tables = getDialectTables(t.adapter.dialect);
  const id = `trashback-${slug}-${randomUUID().slice(0, 8)}`;
  const db = t.adapter.getDrizzle() as unknown as {
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  };
  const now = new Date();
  await db.insert(tables.users).values({
    id,
    email: `${id}@example.test`,
    name: id,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const [role] = await t.adapter.select<{ id: string }>("roles", {
    where: { and: [{ column: "slug", op: "=", value: slug }] },
  });
  await db.insert(tables.userRoles).values({
    id: randomUUID(),
    userId: id,
    roleId: role.id,
    createdAt: now,
  });
  return id;
}

/** The status a refused call answered with, or "done". */
async function outcome(call: () => Promise<unknown>): Promise<number | string> {
  try {
    await call();
  } catch (error) {
    if (NextlyError.is(error)) return error.statusCode;
    throw error;
  }
  return "done";
}

/** The row of `restore-<POSTS>`, matched as the unique index matches it. */
const restoreOfPosts = {
  and: [
    { column: "action", op: "=" as const, value: "restore" },
    { column: "resource", op: "=" as const, value: POSTS },
  ],
};

/** The stored `restore-<POSTS>` rows: one, or none. */
function permissionRows(t: TestNextly) {
  return t.adapter.select<{ id: string; permissionGroup: string | null }>(
    "permissions",
    { columns: ["id", "permissionGroup"], where: restoreOfPosts }
  );
}

/** The roles that hold the permission `permissionId`, by id. */
async function rolesHolding(
  t: TestNextly,
  permissionId: string
): Promise<string[]> {
  const rows = await t.adapter.select<{ roleId: string }>("role_permissions", {
    columns: ["roleId"],
    where: {
      and: [{ column: "permissionId", op: "=", value: permissionId }],
    },
  });
  return rows.map(row => row.roleId);
}

/** The roles the user `userId` has, by id. */
async function rolesOfUser(t: TestNextly, userId: string): Promise<string[]> {
  const rows = await t.adapter.select<{ roleId: string }>("user_roles", {
    columns: ["roleId"],
    where: { and: [{ column: "userId", op: "=", value: userId }] },
  });
  return rows.map(row => row.roleId);
}

/**
 * The site as it stood before the trash: no `restore-<POSTS>` of its own,
 * nor any grant of it.
 */
async function withoutTrashRestore(t: TestNextly): Promise<void> {
  for (const { id } of await permissionRows(t)) {
    await t.adapter.delete("role_permissions", {
      and: [{ column: "permissionId", op: "=", value: id }],
    });
    await t.adapter.delete("permissions", {
      and: [{ column: "id", op: "=", value: id }],
    });
  }
}

/** A REST call as the signed-in user `userId`; its status and JSON body. */
async function restAs(
  userId: string,
  method: "PATCH" | "DELETE",
  path: string[],
  body?: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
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
  const request = new Request(`http://localhost/api/${path.join("/")}`, {
    method,
    headers: {
      origin: "http://localhost",
      cookie: `nextly_session=${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const res = await createDynamicHandlers()[method](request, {
    params: Promise.resolve({ params: path }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

/** What a start's seeding does for POSTS's permissions. */
async function seedPosts(t: TestNextly): Promise<void> {
  await (
    t.getService("permissionSeedService" as never) as {
      seedCollectionPermissions(slug: string): Promise<unknown>;
    }
  ).seedCollectionPermissions(POSTS);
}

/** The code and status a call was refused with. */
function refusal(call: Promise<unknown>) {
  return call.then(
    () => undefined,
    (error: unknown) =>
      NextlyError.is(error)
        ? { code: error.code, status: error.statusCode }
        : error
  );
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("a restore brings the entry back under its id, in every language, with its history whole", async () => {
    const t = await boot(dialect);
    const id = await post(t, "hello");
    await t.nextly.delete({ collection: POSTS, id });
    expect(await stored(t, id)).toBeUndefined();

    const result = await restoreOf(t, { id });

    expect(result).toEqual({ restored: true, collection: POSTS, id });
    expect(await stored(t, id)).toMatchObject({
      id,
      title: "Hello",
      slug: "hello",
    });
    expect(await stored(t, id, "de")).toMatchObject({ title: "Hallo" });
    expect(await trashed(t, id)).toBe(0);
    // One life: the events before the delete, the delete, and the restore.
    const kinds = await historyKinds(t, id);
    expect(kinds[0]).toBe("created");
    expect(kinds.slice(-2)).toEqual(["deleted", "restored-from-trash"]);
  });

  it("a restore re-opens only its own entry's life; another deleted entry's stays ended", async () => {
    const t = await boot(dialect);
    const restored = await post(t, "one-life");
    const other = await post(t, "stays-gone");
    await t.nextly.delete({ collection: POSTS, id: restored });
    await t.nextly.delete({ collection: POSTS, id: other });

    await restoreOf(t, { id: restored });

    // Every event of the restored entry is in its current life again.
    expect(await endedEvents(t, restored)).toEqual([]);
    // The other's events are all still stamped by its deletion.
    const stillEnded = await endedEvents(t, other);
    expect(stillEnded.length).toBeGreaterThan(1);
    expect(new Set(stillEnded.map(e => e.endedBy)).size).toBe(1);
    expect(stillEnded.some(e => e.endsSubject)).toBe(true);
  });

  it("announces in process the document the restore wrote, not what a later read gives", async () => {
    const t = await boot(dialect);
    const id = await post(t, "announced", "published");
    await t.nextly.delete({ collection: POSTS, id });
    // A read after the restore answers something else, as a save since or a
    // read hook would: the announcement is not to be taken from it.
    const handler = t.getService("collectionsHandler" as never) as unknown as {
      getEntry(args: unknown): Promise<unknown>;
    };
    const later = vi.spyOn(handler, "getEntry").mockResolvedValue({
      success: true,
      data: { id, title: "Read later", slug: "read-later" },
    });
    const announced: { data?: Record<string, unknown> }[] = [];
    const listen = (event: { payload: unknown }) => {
      announced.push(event.payload as { data?: Record<string, unknown> });
    };
    getEventBus().on(`collection.${POSTS}.created`, listen);

    try {
      await restoreOf(t, { id });
    } finally {
      getEventBus().off(`collection.${POSTS}.created`, listen);
      later.mockRestore();
    }

    expect(announced).toHaveLength(1);
    expect(announced[0].data).toMatchObject({
      title: "Hello",
      slug: "announced",
      status: "draft",
    });
  });

  it("a restore whose created event can't be sent still restores, and the log names the entry and none of its values", async () => {
    const t = await boot(dialect);
    const id = await post(t, "kept-quiet");
    await t.nextly.delete({ collection: POSTS, id });
    const warned: unknown[] = [];
    const before = getNextlyLogger();
    setNextlyLogger({ ...before, warn: entry => void warned.push(entry) });
    const emit = vi.spyOn(getEventBus(), "emit").mockImplementation(() => {
      throw new TypeError("Hello");
    });
    try {
      expect(await restoreOf(t, { id })).toMatchObject({ restored: true });
    } finally {
      emit.mockRestore();
      setNextlyLogger(before);
    }

    const said = warned.filter(
      entry => (entry as { kind?: unknown }).kind === "restore-event-not-sent"
    );
    expect(said).toEqual([
      expect.objectContaining({ collection: POSTS, id, error: "TypeError" }),
    ]);
    expect(JSON.stringify(said)).not.toContain("Hello");
  });

  it("a published entry comes back as a draft, announced in process as created", async () => {
    const t = await boot(dialect);
    const id = await post(t, "live", "published");
    expect(await stored(t, id)).toMatchObject({ status: "published" });
    await t.nextly.delete({ collection: POSTS, id });
    const announced: unknown[] = [];
    const listen = (event: { payload: unknown }) => {
      announced.push(event.payload);
    };
    getEventBus().on(`collection.${POSTS}.created`, listen);

    try {
      await restoreOf(t, { id });
    } finally {
      getEventBus().off(`collection.${POSTS}.created`, listen);
    }

    expect(await stored(t, id)).toMatchObject({ status: "draft" });
    expect(announced).toEqual([
      expect.objectContaining({
        id,
        data: expect.objectContaining({ id, slug: "live" }),
      }),
    ]);
  });

  it("a published entry with unpublished edits is refused, and stays in the trash as it was", async () => {
    const t = await boot(dialect);
    const id = await post(t, "pending", "published");
    // Its pending edits: a working draft beside the published row.
    await t.adapter.insert(VERSIONS_TABLE, {
      id: randomUUID(),
      scopeKind: "collection",
      scopeSlug: POSTS,
      entryId: id,
      versionNo: null,
      status: "draft",
      isAutosave: false,
      snapshot: JSON.stringify({ title: "Pending" }),
      label: null,
      locale: "en",
      sourceVersionNo: null,
      createdBy: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
    await t.nextly.delete({ collection: POSTS, id });
    const [before] = await t.adapter.select(TRASH_TABLE, {
      where: { and: [{ column: "itemId", op: "=", value: id }] },
    });

    // What a restore would do (a dry run) is refused as the restore is.
    const described = await t.nextly.trash.restore({ id, describe: true }).then(
      () => undefined,
      (error: unknown) => error
    );
    const refused = await restoreOf(t, { id }).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(NextlyError.is(refused) && refused.statusCode).toBe(409);
    expect(NextlyError.is(refused) && refused.publicMessage).toContain(
      "unpublished edits"
    );
    const refusalOf = (error: unknown) =>
      NextlyError.is(error)
        ? {
            code: error.code,
            status: error.statusCode,
            message: error.publicMessage,
            reason: error.logContext?.reason,
          }
        : error;
    expect(refusalOf(described)).toEqual(refusalOf(refused));
    expect(await stored(t, id)).toBeUndefined();
    const [after] = await t.adapter.select(TRASH_TABLE, {
      where: { and: [{ column: "itemId", op: "=", value: id }] },
    });
    expect(after).toEqual(before);
  });

  it("answers a committed restore as restored, and offers the drain, though invalidating its cache fails", async () => {
    const t = await boot(dialect);
    const id = await post(t, "after-commit");
    await t.nextly.delete({ collection: POSTS, id });
    const entries = (
      t.getService("collectionsHandler" as never) as {
        getEntryService(): {
          flushRevalidationIntents(...args: unknown[]): Promise<unknown>;
          offerPostCommitTxMaintenance(...args: unknown[]): Promise<unknown>;
        };
      }
    ).getEntryService();
    const flush = vi
      .spyOn(entries, "flushRevalidationIntents")
      .mockRejectedValue(new Error("the cache is away"));
    const offer = vi.spyOn(entries, "offerPostCommitTxMaintenance");

    try {
      expect(await restoreOf(t, { id })).toMatchObject({ restored: true, id });
      expect(flush).toHaveBeenCalled();
      expect(offer).toHaveBeenCalled();
    } finally {
      flush.mockRestore();
      offer.mockRestore();
    }
    expect(await stored(t, id)).toMatchObject({ slug: "after-commit" });
  });

  it("answers a committed restore as restored, and announces it, though the entry service cannot be had once it has committed", async () => {
    const t = await boot(dialect);
    const id = await post(t, "lookup-fails");
    await t.nextly.delete({ collection: POSTS, id });
    const handler = t.getService("collectionsHandler" as never) as {
      getEntryService(): unknown;
    };
    const original = handler.getEntryService.bind(handler);
    let lookups = 0;
    // The restore's own lookup, before its transaction, which reads the
    // entry back for its events; every lookup after the commit fails.
    const lookup = vi
      .spyOn(handler, "getEntryService")
      .mockImplementation(() => {
        lookups += 1;
        if (lookups === 1) return original();
        throw new Error("the entry service is away");
      });
    const announced: unknown[] = [];
    const listen = (event: { payload: unknown }) => {
      announced.push(event.payload);
    };
    getEventBus().on(`collection.${POSTS}.created`, listen);

    try {
      expect(await restoreOf(t, { id })).toMatchObject({ restored: true, id });
    } finally {
      lookup.mockRestore();
      getEventBus().off(`collection.${POSTS}.created`, listen);
    }
    // A lookup after the commit failed, and the steps after it still ran.
    expect(lookups).toBeGreaterThan(1);
    expect(announced).toEqual([expect.objectContaining({ id })]);
    expect(await stored(t, id)).toMatchObject({ slug: "lookup-fails" });
  });

  it("answers a committed restore as restored, though offering the drain fails", async () => {
    const t = await boot(dialect);
    const id = await post(t, "offer-fails");
    await t.nextly.delete({ collection: POSTS, id });
    const entries = (
      t.getService("collectionsHandler" as never) as {
        getEntryService(): {
          offerPostCommitTxMaintenance(...args: unknown[]): Promise<unknown>;
        };
      }
    ).getEntryService();
    const offer = vi
      .spyOn(entries, "offerPostCommitTxMaintenance")
      .mockRejectedValue(new Error("the maintenance is away"));

    try {
      expect(await restoreOf(t, { id })).toMatchObject({ restored: true, id });
    } finally {
      offer.mockRestore();
    }
  });

  it("invalidates the pages cached under the restored entry's slug", async () => {
    const t = await boot(dialect);
    const id = await post(t, "cached");
    await t.nextly.delete({ collection: POSTS, id });
    const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
    const flush = vi.spyOn(revalidator, "flush");

    try {
      await restoreOf(t, { id });
      const tags = flush.mock.calls.flatMap(call =>
        (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
      );
      expect(tags).toContain(`nextly:${POSTS}:id:${id}`);
      expect(tags).toContain(`nextly:${POSTS}:slug:cached`);
    } finally {
      flush.mockRestore();
    }
  });

  it("restores a member of a scheduled release as a draft, taking it out of the release", async () => {
    const t = await boot(dialect);
    const admin = await superAdminUser(
      t,
      `trashback-admin-${randomUUID().slice(0, 8)}`
    );
    const id = await post(t, "in-release");
    const other = await post(t, "goes-live");
    const release = await t.nextly.releases.create({ title: "Launch" });
    for (const entryId of [id, other]) {
      await t.nextly.releases.addMember({
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId,
        locale: null,
        action: "publish",
        // Whom its publish acts as.
        userId: admin,
      });
    }
    const repository = new ReleasesRepository(t.adapter);
    const tomorrow = new Date(Date.now() + 86_400_000);
    expect(
      await scheduleAsItStands(repository, release.id, tomorrow, "UTC")
    ).toBe(true);
    await t.nextly.delete({ collection: POSTS, id });
    // The delete stops the release: a document it publishes is gone.
    expect((await t.nextly.releases.findByID({ id: release.id }))?.state).toBe(
      "blocked"
    );

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      id,
      notPutBack: {
        releases: [
          { releaseId: release.id, title: "Launch", cancelled: false },
        ],
      },
    });
    expect(await stored(t, id)).toMatchObject({ status: "draft" });
    // Out of the release, as the release's own change.
    const members = await t.nextly.releases.listMembers({
      releaseId: release.id,
    });
    expect(members.map(member => member.entryId)).toEqual([other]);
    const events = await t.adapter.select<{ kind: string }>(
      CONTENT_EVENTS_TABLE,
      {
        columns: ["kind"],
        where: { and: [{ column: "subjectId", op: "=", value: release.id }] },
      }
    );
    expect(
      events.filter(event => event.kind === "release-document-removed")
    ).toHaveLength(1);

    // Scheduled again, as a person would, the release goes out and leaves
    // the restored entry a draft.
    expect(
      await scheduleAsItStands(repository, release.id, tomorrow, "UTC")
    ).toBe(true);
    await t.nextly.releases.publishNow({ id: release.id });
    expect(await stored(t, other)).toMatchObject({ status: "published" });
    expect(await stored(t, id)).toMatchObject({ status: "draft" });
  });

  it("names the releases a restore took the entry out of only to a person who may read releases", async () => {
    const t = await boot(dialect);
    const admin = await superAdminUser(
      t,
      `trashback-admin-${randomUUID().slice(0, 8)}`
    );
    const id = await post(t, "in-release-hidden");
    const other = await post(t, "goes-live-hidden");
    const release = await t.nextly.releases.create({ title: "Secret launch" });
    for (const entryId of [id, other]) {
      await t.nextly.releases.addMember({
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId,
        locale: null,
        action: "publish",
        userId: admin,
      });
    }
    const repository = new ReleasesRepository(t.adapter);
    const tomorrow = new Date(Date.now() + 86_400_000);
    expect(
      await scheduleAsItStands(repository, release.id, tomorrow, "UTC")
    ).toBe(true);
    await t.nextly.delete({ collection: POSTS, id });
    // May read and restore posts, and nothing about releases.
    const restorer = await userWhoMay(t, "trashback-no-releases", "read", [
      POSTS,
    ]);
    await grantTo(t, restorer, "restore", [POSTS]);

    const answer = await restoreOf(t, {
      id,
      user: { id: restorer },
      overrideAccess: false,
    });
    expect(answer).toMatchObject({ restored: true, id });
    expect(answer).not.toHaveProperty("notPutBack");
    // Taken out of the release all the same.
    const members = await t.nextly.releases.listMembers({
      releaseId: release.id,
    });
    expect(members.map(member => member.entryId)).toEqual([other]);
  });

  it("names the releases a restore took the entry out of to a person who may only create releases", async () => {
    const t = await boot(dialect);
    const admin = await superAdminUser(
      t,
      `trashback-admin-${randomUUID().slice(0, 8)}`
    );
    const id = await post(t, "in-release-creator");
    const other = await post(t, "goes-live-creator");
    const release = await t.nextly.releases.create({ title: "Their launch" });
    for (const entryId of [id, other]) {
      await t.nextly.releases.addMember({
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId,
        locale: null,
        action: "publish",
        userId: admin,
      });
    }
    const repository = new ReleasesRepository(t.adapter);
    const tomorrow = new Date(Date.now() + 86_400_000);
    expect(
      await scheduleAsItStands(repository, release.id, tomorrow, "UTC")
    ).toBe(true);
    await t.nextly.delete({ collection: POSTS, id });
    // May read and restore posts, and create releases, which lets a person
    // read them too: the releases service's own rule.
    const restorer = await userWhoMay(t, "trashback-creates-releases", "read", [
      POSTS,
    ]);
    await grantTo(t, restorer, "restore", [POSTS]);
    await grantTo(t, restorer, "create", [RELEASES_RESOURCE]);

    expect(
      await restoreOf(t, { id, user: { id: restorer }, overrideAccess: false })
    ).toMatchObject({
      restored: true,
      id,
      notPutBack: {
        releases: [
          { releaseId: release.id, title: "Their launch", cancelled: false },
        ],
      },
    });
  });

  it("cancels a single-document release of a restored entry, which keeps it", async () => {
    const t = await boot(dialect);
    const admin = await superAdminUser(
      t,
      `trashback-admin-${randomUUID().slice(0, 8)}`
    );
    const id = await post(t, "on-its-own");
    const release = await t.nextly.releases.create({
      title: "Just this",
      kind: "single",
    });
    await t.nextly.releases.addMember({
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: POSTS,
      entryId: id,
      locale: null,
      action: "publish",
      userId: admin,
    });
    await t.nextly.delete({ collection: POSTS, id });

    expect(await restoreOf(t, { id })).toMatchObject({
      restored: true,
      notPutBack: {
        releases: [
          { releaseId: release.id, title: "Just this", cancelled: true },
        ],
      },
    });
    const after = await t.nextly.releases.findByID({ id: release.id });
    expect(after).toMatchObject({ state: "cancelled" });
    // Kept, as the record of what it was for.
    const members = await t.nextly.releases.listMembers({
      releaseId: release.id,
    });
    expect(members.map(member => member.entryId)).toEqual([id]);
    expect(await stored(t, id)).toMatchObject({ status: "draft" });
  });

  it("restores an entry whose translated unique value is blank in a language another entry leaves blank too", async () => {
    const t = await boot(dialect);
    const first = await post(t, "blank-one");
    const second = await post(t, "blank-two");
    // Each blank in German, kept as '' (a write through the API stores a
    // blank as null; '' is what values brought into the language table keep,
    // and what its unique index and the check adding it leave out).
    await t.adapter.update(
      `dc_${POSTS}_locales`,
      { slug: "" },
      { and: [{ column: "_locale", op: "=", value: "de" }] }
    );
    const blanks = await t.adapter.select<{ slug: unknown }>(
      `dc_${POSTS}_locales`,
      { where: { and: [{ column: "_locale", op: "=", value: "de" }] } }
    );
    // What the restore meets: a blank kept as '' on both rows.
    expect(blanks.map(row => row.slug)).toEqual(["", ""]);
    await t.nextly.delete({ collection: POSTS, id: first });

    expect(await restoreOf(t, { id: first })).toMatchObject({
      restored: true,
      id: first,
    });
    expect(await stored(t, first)).toMatchObject({ slug: "blank-one" });
  });

  it("a slug taken since is asked for again, writing nothing, and restores once it is free", async () => {
    const t = await boot(dialect);
    const first = await post(t, "taken");
    await t.nextly.delete({ collection: POSTS, id: first });
    const second = await post(t, "taken");

    const answer = await t.nextly.trash.restore({ id: first });
    const refused = answer.item;

    // A restore takes no new value, so the answer never asks for one.
    expect(answer.message).toContain(
      "free it on the entry that holds it now, then restore again"
    );
    expect(answer.message.toLowerCase()).not.toMatch(/choose a new|give a new/);
    expect(refused).toEqual({
      restored: false,
      // The collection keeps its fields per language, the slug included.
      conflicts: [{ field: "slug", value: "taken", locale: "en" }],
    });
    expect(await stored(t, first)).toBeUndefined();
    expect(await trashed(t, first)).toBe(1);

    // The slug is freed on the entry that took it.
    await t.nextly.update({
      collection: POSTS,
      id: second,
      data: { slug: "taken-later", _overwrite: true },
    } as never);
    const again = await restoreOf(t, { id: first });

    expect(again).toMatchObject({ restored: true, id: first });
    expect(await stored(t, first)).toMatchObject({ slug: "taken" });
    // The site's created event names the slug the entry holds.
    const restored = (await createdEvents(t, first)).find(
      e => e.restoredFrom === "trash"
    );
    expect(restored?.data).toMatchObject({ slug: "taken" });
  });

  it("records the created event marked as a restore, and a plain create's unmarked", async () => {
    const t = await boot(dialect);
    const id = await post(t, "events");
    const [plain] = await createdEvents(t, id);
    expect(plain).toBeDefined();
    expect(plain).not.toHaveProperty("restoredFrom");
    await t.nextly.delete({ collection: POSTS, id });

    await restoreOf(t, { id });

    const events = await createdEvents(t, id);
    expect(events).toHaveLength(2);
    expect(events.filter(e => e.restoredFrom === "trash")).toHaveLength(1);
    const restored = events.find(e => e.restoredFrom === "trash");
    expect(restored?.data).toMatchObject({ id, title: "Hello" });
    // Every language and the shared fields came back.
    expect(restored?.shared).toBe(true);
    // Its document is one language's translation, named as a create's is.
    expect(plain.resource.locale).toBe("en");
    expect(restored?.resource.locale).toBe("en");
  });

  it("emptying removes the entry for good and ends its history", async () => {
    const t = await boot(dialect);
    const id = await post(t, "gone");
    await t.nextly.delete({ collection: POSTS, id });

    const { removed } = await emptyOf(t, { collection: POSTS });

    expect(removed.map(item => item.itemId)).toEqual([id]);
    expect(await trashed(t, id)).toBe(0);
    expect(await outcome(() => restoreOf(t, { id }))).toBe(404);
    // Its history ended with its deletion, and nothing re-opened it.
    expect((await historyKinds(t, id)).slice(-1)).toEqual(["deleted"]);
  });

  it("the daily clean-up removes what is past its thirty days, and nothing younger", async () => {
    const t = await boot(dialect);
    const id = await post(t, "aging");
    await t.nextly.delete({ collection: POSTS, id });
    const now = Date.now();

    expect(
      await purgeExpiredTrash(t.adapter, new Date(now + 29 * DAY_MS))
    ).toEqual([]);
    expect(await trashed(t, id)).toBe(1);

    const purged = await purgeExpiredTrash(
      t.adapter,
      new Date(now + 31 * DAY_MS)
    );

    expect(purged.map(item => item.itemId)).toEqual([id]);
    expect(await trashed(t, id)).toBe(0);
  });

  it("a trashed entry's history outlives a shorter activity window while it is in the trash, and not after", async () => {
    const t = await boot(dialect);
    const id = await post(t, "window");
    await t.nextly.delete({ collection: POSTS, id });
    const now = Date.now();
    const prune = (at: number) =>
      pruneContentEventsSafely(
        { db: t.adapter, now: () => new Date(at) },
        7 * DAY_MS,
        10
      );

    // Day 8 on a 7-day window: in the trash, so kept.
    await prune(now + 8 * DAY_MS);
    expect((await endedEvents(t, id)).length).toBeGreaterThan(0);

    // Purged at day 31; the next run removes its history.
    await purgeExpiredTrash(t.adapter, new Date(now + 31 * DAY_MS));
    await prune(now + 31 * DAY_MS);
    expect(await endedEvents(t, id)).toEqual([]);
  });

  it("refuses new values given to a restore, writing nothing", async () => {
    const t = await boot(dialect);
    const id = await post(t, "no-values");
    await t.nextly.delete({ collection: POSTS, id });

    const refused = await restoreOf(t, {
      id,
      values: { slug: "something-else" },
    } as never).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(NextlyError.is(refused) && refused.statusCode).toBe(400);
    expect(
      JSON.stringify(NextlyError.is(refused) && refused.publicData)
    ).toContain("not_supported");
    // The field given is named.
    expect(
      JSON.stringify(NextlyError.is(refused) && refused.publicData)
    ).toContain("values.slug");
    expect(await trashed(t, id)).toBe(1);
  });

  it("shows, restores and empties none of a collection made again under its slug to its new readers", async () => {
    const t = await boot(dialect);
    const editor = await withPreset(t, "editor");
    const id = await post(t, "before");
    await t.nextly.delete({ collection: POSTS, id });
    // What a collection deleted and made again under the slug leaves: its
    // trashed entries name another registry id than the collection has now.
    const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
      TRASH_TABLE,
      { where: { and: [{ column: "itemId", op: "=", value: id }] } }
    );
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as Record<string, unknown>;
    await t.adapter.update(
      TRASH_TABLE,
      {
        collectionId: "the-earlier-collection",
        stored: { ...stored, collectionId: "the-earlier-collection" },
      },
      { and: [{ column: "id", op: "=", value: row.id }] }
    );
    const asEditor = { user: { id: editor }, overrideAccess: false };

    const listed = await t.nextly.trash.list({
      ...asEditor,
      collection: POSTS,
    });
    expect(listed.items).toEqual([]);
    expect(await outcome(() => restoreOf(t, { id, ...asEditor }))).toBe(404);
    expect(
      await outcome(() => restoreOf(t, { trashId: row.id, ...asEditor }))
    ).toBe(404);
    const { removed } = await emptyOf(t, { collection: POSTS, ...asEditor });
    expect(removed).toEqual([]);
    expect(await trashed(t, id)).toBe(1);
    // Trusted code still sees it.
    const all = await t.nextly.trash.list({ collection: POSTS });
    expect(all.items.map(item => item.itemId)).toEqual([id]);
  });

  // A `restore-<collection>` the trash's own seeding did not make, there
  // before the trash: one made by hand (no owner, no group), or one a review
  // workflow's step made (the workflow group). Each is resolved the way the
  // refusal says, through the REST permissions API as a super admin (no
  // other role can hold a permission on permissions): renamed
  // (`PATCH /api/permissions/{id}`), keeping its grants, or deleted
  // (`DELETE /api/permissions/{id}`) once no role holds it.
  it.each([
    { made: "by hand", group: null, resolve: "rename" },
    { made: "by a workflow's step", group: "workflow", resolve: "delete" },
  ] as const)(
    "a restore permission made $made before the trash keeps its grants, the trash refusing until it is resolved through REST ($resolve)",
    async ({ group, resolve }) => {
      const t = await boot(dialect);
      // Before the trash: none of its own, and one made the other way.
      await withoutTrashRestore(t);
      await t.nextly.permissions.create({
        data: {
          action: "restore",
          resource: POSTS,
          name: "Restore posts",
          slug: `restore-${POSTS}`,
        },
      });
      await t.adapter.update(
        "permissions",
        { permissionGroup: group },
        restoreOfPosts
      );
      const [before] = await permissionRows(t);
      const reviewer = await userWhoMay(t, "trashback-reviewer", "read", [
        POSTS,
      ]);
      await grantTo(t, reviewer, "restore", [POSTS]);
      const asReviewer = { user: { id: reviewer }, overrideAccess: false };
      const holders = await rolesHolding(t, before.id);
      expect(holders).toHaveLength(1);

      // The upgrade's seeding meets it: it is not adopted, and keeps its
      // grant.
      await seedPosts(t);
      const [kept, ...others] = await permissionRows(t);
      expect(others).toEqual([]);
      expect(kept).toMatchObject({ id: before.id, permissionGroup: group });
      expect(await rolesHolding(t, before.id)).toEqual(holders);

      // Its grantee is refused the trash's restore, naming the collision,
      // and the entry stays in the trash.
      const id = await post(t, "collided");
      await t.nextly.delete({ collection: POSTS, id });
      expect(await refusal(restoreOf(t, { id, ...asReviewer }))).toEqual({
        code: "TRASH_PERMISSION_HELD_BY_ANOTHER",
        status: 409,
      });
      expect(await trashed(t, id)).toBe(1);

      // Resolved through REST as a super admin, then the next seeding.
      const admin = await superAdminUser(t, "trashback-admin");
      if (resolve === "rename") {
        const renamed = await restAs(
          admin,
          "PATCH",
          ["permissions", before.id],
          { action: "approve", slug: `approve-${POSTS}` }
        );
        expect(renamed.status).toBe(200);
        // Its grant goes with it, under the new name.
        expect(await rolesHolding(t, before.id)).toEqual(holders);
      } else {
        // Refused while a role holds it.
        expect(
          (await restAs(admin, "DELETE", ["permissions", before.id])).status
        ).toBe(422);
        for (const roleId of holders) {
          const revoked = await restAs(admin, "DELETE", [
            "roles",
            roleId,
            "permissions",
            before.id,
          ]);
          expect(revoked.status).toBe(200);
        }
        expect(
          (await restAs(admin, "DELETE", ["permissions", before.id])).status
        ).toBe(200);
      }
      await seedPosts(t);

      // The trash's own row is made, and the reviewer does not hold it: their
      // grant was for the other permission.
      const [own] = await permissionRows(t);
      expect(own.id).not.toBe(before.id);
      expect(own.permissionGroup).toBe("trash");
      expect(await outcome(() => restoreOf(t, { id, ...asReviewer }))).toBe(
        403
      );

      // A fresh grant of the trash's own, to the reviewer's role, restores.
      const [role] = (await rolesOfUser(t, reviewer)).filter(each =>
        holders.includes(each)
      );
      const held = await t.nextly.roles.getPermissions({ id: role });
      await t.nextly.roles.setPermissions({
        roleId: role,
        permissionIds: [...held.map(each => String(each.id)), own.id],
      });
      expect(await restoreOf(t, { id, ...asReviewer })).toMatchObject({
        restored: true,
        id,
      });
    }
  );

  it("the preset Editor restores and empties; the preset Author is refused both", async () => {
    const t = await boot(dialect);
    const editor = await withPreset(t, "editor");
    const author = await withPreset(t, "author");
    const id = await post(t, "people");
    await t.nextly.delete({ collection: POSTS, id });

    expect(
      await outcome(() =>
        restoreOf(t, {
          id,
          user: { id: author },
          overrideAccess: false,
        })
      )
    ).toBe(403);
    expect(
      await outcome(() =>
        emptyOf(t, {
          collection: POSTS,
          user: { id: author },
          overrideAccess: false,
        })
      )
    ).toBe(403);
    expect(await trashed(t, id)).toBe(1);

    expect(
      await restoreOf(t, {
        id,
        user: { id: editor },
        overrideAccess: false,
      })
    ).toMatchObject({ restored: true, id });

    // Deleted again: the Editor empties it, by the permission the presets
    // grant, as `empty-<collection>`.
    await t.nextly.delete({ collection: POSTS, id });
    const { removed } = await emptyOf(t, {
      collection: POSTS,
      user: { id: editor },
      overrideAccess: false,
    });
    expect(removed.map(item => item.itemId)).toEqual([id]);
    expect(await trashed(t, id)).toBe(0);
  });
});
