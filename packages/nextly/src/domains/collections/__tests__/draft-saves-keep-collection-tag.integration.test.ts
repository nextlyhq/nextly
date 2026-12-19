/**
 * A save of an entry no visitor can read, before it or after it, leaves the
 * collection's tag alone, since no public list changed; every save that could
 * change one expires it. Held on each database, as what an entry stores is read
 * under the save's own lock.
 *
 * The plausible broken rules: one that goes by the status the caller sent; one
 * that looks only at the language saved, though the others share its fields;
 * one that takes an unknown status for a draft; one that misses an entry a due
 * release already shows; and one whose lookup waits for a second connection
 * the save's pool does not have.
 *
 * @module domains/collections/__tests__/draft-saves-keep-collection-tag.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { registerHook, unregisterHook } from "../../../hooks";
import type { HookHandler } from "../../../hooks/types";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../revalidation/types";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { ReleasesRepository } from "../../releases/releases-repository";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";

const TAG = "nextly:posts";
const PAST = new Date("2020-01-01T00:00:00Z");
const FUTURE = new Date("2099-01-01T00:00:00Z");

let current: TestNextly | undefined;
let flushed: string[] = [];
/** The same tags, one list for each flush. */
let flushes: string[][] = [];
/**
 * Whether an expiry a release sends for itself fails, as a cache out of reach
 * at that moment would make it. Told apart from a write's by the entry's
 * address, which a release doesn't know.
 */
let releaseExpiryFails = false;

afterEach(async () => {
  releaseExpiryFails = false;
  delete process.env.DB_POOL_MAX;
  await current?.destroy();
  current = undefined;
});

const open = {
  create: () => true,
  read: () => true,
  update: () => true,
  delete: () => true,
  publish: () => true,
  unpublish: () => true,
};

async function boot(
  dialect: TestDialect,
  options: { localized?: boolean; lifecycle?: boolean } = {}
): Promise<TestNextly> {
  container.registerSingleton<CacheRevalidator>("cacheRevalidator", () => ({
    flush: (intents: RevalidationIntent[]) => {
      const addressed = intents.some(intent =>
        intent.tags.some(tag => tag.startsWith(`${TAG}:slug:`))
      );
      if (releaseExpiryFails && !addressed) throw new Error("unreachable");
      flushed.push(...intents.flatMap(intent => intent.tags));
      flushes.push(intents.flatMap(intent => intent.tags));
    },
  }));
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        status: options.lifecycle ?? true,
        localized: options.localized ?? false,
        access: open,
        revalidate: { tags: ["my-drafts"] },
        fields: [
          text({ name: "title" }),
          text({ name: "slug", localized: false }),
          // Kept once for every language.
          text({ name: "code", localized: false }),
        ],
      }),
    ],
    ...(options.localized === true
      ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
      : {}),
  });
  flushed = [];
  return current;
}

const entriesOf = (t: TestNextly) =>
  t.getService<CollectionsHandler>("collectionsHandler").getEntryService();

async function created(
  t: TestNextly,
  data: Record<string, unknown>
): Promise<string> {
  const made = await entriesOf(t).createEntry(
    { collectionName: "posts", overrideAccess: true },
    data
  );
  const id = (made.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error(`not created: ${made.message}`);
  return id;
}

/** The tags `write` expired, once it is known to have gone through. */
async function expiredBy(write: () => Promise<unknown>): Promise<string[]> {
  flushed = [];
  const answer = (await write()) as { success?: boolean; message?: string };
  expect(answer?.success, answer?.message).not.toBe(false);
  // Each write expires something: "not the tag" of a write that expired
  // nothing would pass for the wrong reason.
  expect(flushed.length).toBeGreaterThan(0);
  return flushed;
}

/**
 * The tags the delete of `id` itself expired. A release that loses its entry is
 * stopped, which expires the release's own documents in a flush of its own:
 * told apart by the address tag, which only the write's flush carries.
 */
async function ownFlushOf(
  id: string,
  write: () => Promise<unknown>
): Promise<string[]> {
  flushes = [];
  const answer = (await write()) as { success?: boolean; message?: string };
  expect(answer?.success, answer?.message).not.toBe(false);
  const own = flushes.filter(
    tags =>
      tags.includes(`${TAG}:id:${id}`) &&
      tags.some(tag => tag.startsWith(`${TAG}:slug:`))
  );
  expect(own).toHaveLength(1);
  return own[0] ?? [];
}

const update = (
  t: TestNextly,
  id: string,
  data: Record<string, unknown>,
  locale?: string
) =>
  entriesOf(t).updateEntry(
    {
      collectionName: "posts",
      entryId: id,
      overrideAccess: true,
      ...(locale === undefined ? {} : { locale }),
    },
    { ...data, _overwrite: true }
  );

const remove = (t: TestNextly, id: string) =>
  entriesOf(t).deleteEntry({
    collectionName: "posts",
    entryId: id,
    overrideAccess: true,
  });

/**
 * The release's author, who may publish the posts: a release whose author may
 * not is stopped by the next save of its entries, which expires them itself.
 */
async function releaseAuthor(t: TestNextly): Promise<void> {
  await userWhoMay(t, "author-1", "read", ["posts"]);
  await grantTo(t, "author-1", "update", ["posts"]);
  await grantTo(t, "author-1", "publish", ["posts"]);
}

/** Puts the entry in a release that publishes it at `at`. */
async function inRelease(t: TestNextly, id: string, at: Date): Promise<void> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title: "Go live" });
  await repo.addMember(
    {
      releaseId: release.id,
      scopeKind: "collection",
      scopeSlug: "posts",
      entryId: id,
      locale: null,
      action: "publish",
      createdBy: "author-1",
    },
    ANY_EDITABLE_STATE
  );
  await scheduleAsItStands(repo, release.id, at, "UTC");
}

/** One pass of the job that performs due releases. */
const runDueReleases = (t: TestNextly) =>
  applyDueReleases({
    repository: new ReleasesRepository(t.adapter),
    mutations: createReleaseMutations({
      contentApi: t.nextly,
      lockServer: lockServerOf(t),
    }),
    runAs: {
      findUser: async id => ({ id, isActive: true }),
      listRoleSlugs: async () => [],
    },
  });

describe.each(getConfiguredTestDialects())(
  "a save no visitor can see keeps the collection's tag (%s)",
  dialect => {
    it("keeps it for an entry never published, and still expires the entry's own tags and the configured ones", async () => {
      const t = await boot(dialect);
      let id = "";
      const onCreate = await expiredBy(async () => {
        id = await created(t, { title: "One", slug: "one" });
      });
      expect(onCreate).not.toContain(TAG);
      expect(onCreate).toEqual(
        expect.arrayContaining([
          `${TAG}:id:${id}`,
          `${TAG}:slug:one`,
          "my-drafts",
        ])
      );

      const onRename = await expiredBy(() =>
        update(t, id, { slug: "two", status: "draft" })
      );
      expect(onRename).not.toContain(TAG);
      expect(onRename).toEqual(
        expect.arrayContaining([`${TAG}:slug:one`, `${TAG}:slug:two`])
      );

      expect(await expiredBy(() => remove(t, id))).not.toContain(TAG);
    });

    it("expires it for a publish, a save of a published entry, an unpublish and a delete of one", async () => {
      const t = await boot(dialect);
      const id = await created(t, { title: "One", slug: "one" });
      expect(
        await expiredBy(() => update(t, id, { status: "published" })),
        "published"
      ).toContain(TAG);
      expect(
        await expiredBy(() => update(t, id, { title: "Two" })),
        "saved while published"
      ).toContain(TAG);
      expect(
        await expiredBy(() => update(t, id, { status: "draft" })),
        "unpublished"
      ).toContain(TAG);
      const live = await created(t, {
        title: "L",
        slug: "l",
        status: "published",
      });
      expect(await expiredBy(() => remove(t, live)), "deleted").toContain(TAG);
    });

    it("goes by what is stored, not by the status sent", async () => {
      const t = await boot(dialect);
      const id = await created(t, { title: "One", slug: "one" });
      // A status written past the save, as a migration or another tool would.
      await t.adapter.update(
        "dc_posts",
        { status: "published" },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      expect(
        await expiredBy(() => update(t, id, { title: "Two", status: "draft" }))
      ).toContain(TAG);
    });

    it("expires it for a status it doesn't know, and in a collection without drafts", async () => {
      const t = await boot(dialect);
      const id = await created(t, { title: "One", slug: "one" });
      await t.adapter.update(
        "dc_posts",
        { status: "in-review" },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      expect(await expiredBy(() => update(t, id, { title: "Two" }))).toContain(
        TAG
      );
      await t.destroy();

      const plain = await boot(dialect, { lifecycle: false });
      expect(
        await expiredBy(() => created(plain, { title: "One", slug: "one" }))
      ).toContain(TAG);
    });

    it("follows the same rule for many entries at once", async () => {
      const t = await boot(dialect);
      const access = { collectionName: "posts", overrideAccess: true };
      expect(
        await expiredBy(() =>
          entriesOf(t).createEntries(access, [
            { title: "A", slug: "a" },
            { title: "B", slug: "b" },
          ])
        ),
        "drafts created"
      ).not.toContain(TAG);
      expect(
        await expiredBy(() =>
          entriesOf(t).createEntries(access, [
            { title: "C", slug: "c" },
            { title: "D", slug: "d", status: "published" },
          ])
        ),
        "one of them published"
      ).toContain(TAG);

      const draft = await created(t, { title: "E", slug: "e" });
      const live = await created(t, {
        title: "F",
        slug: "f",
        status: "published",
      });
      const change = (id: string) =>
        expiredBy(() =>
          entriesOf(t).updateEntries(access, [
            { id, data: { title: "Changed", _overwrite: true } },
          ])
        );
      expect(await change(draft), "a draft changed").not.toContain(TAG);
      expect(await change(live), "a live one changed").toContain(TAG);

      const gone = (id: string) =>
        expiredBy(() =>
          entriesOf(t).bulkDeleteEntries({ ...access, ids: [id] })
        );
      expect(await gone(draft), "a draft deleted").not.toContain(TAG);
      expect(await gone(live), "a live one deleted").toContain(TAG);
    });

    it("expires it where a hook of the write itself publishes the entry", async () => {
      const t = await boot(dialect);
      const access = { collectionName: "posts", overrideAccess: true };
      const id = await created(t, { title: "One", slug: "one" });
      // On the write's own transaction, as a hook given its connection may.
      const publish: HookHandler = async context => {
        const row = context.data as { id: string };
        const statement = sql`UPDATE ${sql.identifier("dc_posts")} SET ${sql.identifier("status")} = ${"published"} WHERE ${sql.identifier("id")} = ${row.id}`;
        const connection = context.executor as Record<
          "run" | "execute",
          ((statement: SQL) => unknown) | undefined
        >;
        // SQLite's handle runs a statement; the other two execute one.
        await (dialect === "sqlite"
          ? connection.run?.(statement)
          : connection.execute?.(statement));
        return undefined;
      };
      registerHook("afterUpdate", "posts", publish);
      registerHook("afterCreate", "posts", publish);
      try {
        expect(
          await expiredBy(() =>
            entriesOf(t).updateEntries(access, [
              { id, data: { title: "Two", _overwrite: true } },
            ])
          ),
          "updated"
        ).toContain(TAG);
        expect(
          await expiredBy(() =>
            entriesOf(t).createEntries(access, [{ title: "B", slug: "b" }])
          ),
          "created"
        ).toContain(TAG);
      } finally {
        unregisterHook("afterUpdate", "posts", publish);
        unregisterHook("afterCreate", "posts", publish);
      }
    });

    it("expires it for a save in a language not yet published, of an entry published in another", async () => {
      const t = await boot(dialect, { localized: true });
      const id = await created(t, { title: "One", slug: "one", code: "a" });
      expect(
        await expiredBy(() =>
          update(t, id, { title: "Eins", status: "draft" }, "de")
        ),
        "no language published"
      ).not.toContain(TAG);

      await update(t, id, { status: "published" }, "en");
      expect(
        // The languages share this field, so the published one changes too.
        await expiredBy(() =>
          update(t, id, { code: "b", status: "draft" }, "de")
        ),
        "the other language is published"
      ).toContain(TAG);

      await update(t, id, { status: "draft" }, "en");
      expect(
        await expiredBy(() => update(t, id, { status: "published" }, "de")),
        "the second language goes live"
      ).toContain(TAG);
    });

    it("expires it for a draft a due release already shows, and not for one still to come", async () => {
      const t = await boot(dialect);
      await releaseAuthor(t);
      const later = await created(t, { title: "Later", slug: "later" });
      await inRelease(t, later, FUTURE);
      expect(
        await expiredBy(() => update(t, later, { title: "Later two" }))
      ).not.toContain(TAG);

      const due = await created(t, { title: "Due", slug: "due" });
      await inRelease(t, due, PAST);
      expect(
        await expiredBy(() => update(t, due, { title: "Due two" }))
      ).toContain(TAG);
    });

    it("expires it for deleting a draft a due release already shows, one by one and in a batch, and not for one still to come", async () => {
      const t = await boot(dialect);
      await releaseAuthor(t);
      const inOne = (at: Date) => async (slug: string) => {
        const id = await created(t, { title: slug, slug });
        await inRelease(t, id, at);
        return id;
      };
      const due = inOne(PAST);
      // Visitors see it in the lists, so its going changes them.
      const single = await due("due-single");
      expect(
        await ownFlushOf(single, () => remove(t, single)),
        "one"
      ).toContain(TAG);
      const batched = await due("due-batched");
      expect(
        await ownFlushOf(batched, () =>
          entriesOf(t).bulkDeleteEntries({
            collectionName: "posts",
            overrideAccess: true,
            ids: [batched],
          })
        ),
        "a batch"
      ).toContain(TAG);

      const later = await inOne(FUTURE)("later");
      expect(
        await ownFlushOf(later, () => remove(t, later)),
        "still to come"
      ).not.toContain(TAG);
    });

    it("expires it by itself for every write that stops a due release, whose own expiry fails", async () => {
      const t = await boot(dialect);
      await releaseAuthor(t);
      const access = { collectionName: "posts", overrideAccess: true };
      const due = async (slug: string) => {
        const id = await created(t, { title: slug, slug });
        await inRelease(t, id, PAST);
        return id;
      };
      const [saved, savedMany, gone, goneMany] = [
        await due("saved"),
        await due("saved-many"),
        await due("gone"),
        await due("gone-many"),
      ];
      // Turned off in the table, past what would stop the releases at once:
      // the next write of each entry finds its release can't run and stops
      // it, before that write's own expiry is sent.
      await t.adapter.update(
        "users",
        { isActive: false },
        { and: [{ column: "id", op: "=", value: "author-1" }] }
      );
      releaseExpiryFails = true;
      const change = { title: "Changed", _overwrite: true };
      expect(
        await expiredBy(() => update(t, saved, change)),
        "a save"
      ).toContain(TAG);
      expect(
        await expiredBy(() =>
          entriesOf(t).updateEntries(access, [{ id: savedMany, data: change }])
        ),
        "a batch save"
      ).toContain(TAG);
      expect(await expiredBy(() => remove(t, gone)), "a delete").toContain(TAG);
      expect(
        await expiredBy(() =>
          entriesOf(t).bulkDeleteEntries({ ...access, ids: [goneMany] })
        ),
        "a batch delete"
      ).toContain(TAG);
      // Each write did stop its release: without that this shows nothing.
      const releases = await t.adapter.select<{ state: string }>(
        "nextly_releases",
        { columns: ["state"] }
      );
      expect(releases.map(release => release.state)).toEqual(
        Array.from({ length: 4 }, () => "blocked")
      );
    });

    it("expires it when a draft's save and the job publishing it run at once", async () => {
      const t = await boot(dialect);
      await releaseAuthor(t);
      const id = await created(t, { title: "Due", slug: "due" });
      await inRelease(t, id, PAST);
      flushed = [];

      const [ran] = await Promise.all([
        runDueReleases(t),
        update(t, id, { title: "Saved meanwhile" }),
      ]);

      expect(ran).toMatchObject({ failed: 0 });
      // Whichever came first, the list now shows the entry.
      expect(flushed).toContain(TAG);
    });

    it("saves with a pool of one connection", async () => {
      process.env.DB_POOL_MAX = "1";
      const t = await boot(dialect, { localized: true });
      const id = await created(t, { title: "One", slug: "one" });
      expect(
        await expiredBy(() => update(t, id, { title: "Two" }, "de"))
      ).not.toContain(TAG);
      expect(await expiredBy(() => remove(t, id))).not.toContain(TAG);
    }, 60_000);
  }
);
