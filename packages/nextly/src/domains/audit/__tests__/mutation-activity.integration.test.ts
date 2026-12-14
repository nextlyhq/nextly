/**
 * The activity trail is written by the mutation, not after it.
 *
 * The write this replaced ran from a post-commit hook, in its own transaction,
 * with its failure swallowed — so a change could commit and then fail to record,
 * leaving a content edit no entry describes and nothing to reconcile against.
 * These cases pin the two halves of the fix: an entry lands for a write, and a
 * write whose entry cannot be stored does not survive.
 *
 * Runs on whichever dialect the suite is pointed at. The failure that motivated
 * this was dialect-specific and invisible — the writer swallowed it — so nothing
 * here may depend on a single dialect's behaviour.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, relationship, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { forgetRecordedSystemWrites } from "../system-run";

let current: TestNextly | undefined;

afterEach(async () => {
  // A new start's places: each test's system write is recorded afresh.
  forgetRecordedSystemWrites();
  await current?.destroy();
  current = undefined;
});

/** An `activity_log` row as read back (Drizzle camelCases the columns). */
interface ActivityRow {
  id: string;
  /** What kind of caller `userId` names; NULL on a row that predates it. */
  actorType: string | null;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  metadata: string | null;
  identityErasedAt: unknown;
}

const ACTOR = {
  id: "activity-actor",
  name: "Ada Lovelace",
  email: "ada@example.test",
};

async function activity(handle: TestNextly): Promise<ActivityRow[]> {
  return handle.adapter.select<ActivityRow>("activity_log");
}

/** The site's own rows: the system writes recorded per place, never as a person. */
function siteOwnRows(rows: ActivityRow[]): ActivityRow[] {
  return rows.filter(
    row => row.actorType === "system" && row.collection === "system-runs"
  );
}

/** The stored metadata, which is written as a JSON string. */
function metadataOf(row: ActivityRow): Record<string, unknown> {
  return row.metadata === null
    ? {}
    : (JSON.parse(row.metadata) as Record<string, unknown>);
}

/**
 * A harness with one collection and a real account for the actor.
 *
 * The account has to exist: the write decides whether to store a name by asking
 * whether the actor still has one, so an entry written for an absent account is
 * correctly born with its identity erased and would not prove anything about
 * the ordinary path.
 */
async function withActor(
  dialect: TestDialect,
  collections = [
    defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
  ]
): Promise<TestNextly> {
  const handle = await createTestNextly({ dialect, collections });
  await handle.adapter.insert("users", {
    id: ACTOR.id,
    name: ACTOR.name,
    email: ACTOR.email,
    is_active: true,
  });
  return handle;
}

function asActor(collectionName: string): {
  collectionName: string;
  overrideAccess: true;
  user: { id: string; email: string };
  actor: { type: "user"; id: string };
} {
  return {
    collectionName,
    overrideAccess: true,
    user: { id: ACTOR.id, email: ACTOR.email },
    actor: { type: "user", id: ACTOR.id },
  };
}

// Every dialect the environment can reach, never just the default. The failure
// this suite exists to catch was dialect-specific AND silent: the writer
// swallowed it, so an activity write that failed on one dialect left a passing
// suite and an empty trail.
describe.each(getConfiguredTestDialects())(
  "activity recorded by the mutation (%s)",
  dialect => {
    it("records the entry for a create, naming the actor from the account", async () => {
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      const created = await handler.createEntry(asActor("posts"), {
        title: "hello",
      });
      const id = (created.data as { id: string }).id;

      const rows = await activity(current);
      expect(rows).toHaveLength(1);
      expect(rows[0].action).toBe("create");
      expect(rows[0].collection).toBe("posts");
      expect(rows[0].entryId).toBe(id);
      expect(rows[0].entryTitle).toBe("hello");
      expect(rows[0].userId).toBe(ACTOR.id);
      // Resolved from the account by the write itself, not carried in: the caller
      // above passes no name at all, so a stored one can only have come from the
      // row the write read under its lock.
      expect(rows[0].userName).toBe(ACTOR.name);
      expect(rows[0].userEmail).toBe(ACTOR.email);
      expect(rows[0].identityErasedAt).toBeFalsy();
    });

    it("records a working-draft save, which changes no live document", async () => {
      // A status-less edit to a PUBLISHED entry on a drafts collection is stored
      // as a working draft: the live row is untouched, so no public event is
      // recorded and nothing a subscriber sees has changed. A person still
      // edited content, and the trail records people — this is the one place
      // the outbox and the trail legitimately disagree, and the edit was
      // missing from the trail when activity was recorded only where an event
      // was.
      current = await withActor(dialect, [
        defineCollection({
          slug: "posts",
          status: true,
          versions: true,
          fields: [text({ name: "title" })],
        }),
      ]);
      const handler = current.getService("collectionsHandler");

      const created = await handler.createEntry(asActor("posts"), {
        title: "live",
        status: "published",
      });
      const id = (created.data as { id: string }).id;

      // No `status` key: that is what makes it accumulate onto the published
      // row as a draft rather than edit it in place.
      await handler.updateEntry(
        { ...asActor("posts"), entryId: id },
        { title: "draft edit", _overwrite: true }
      );

      const updated = (await activity(current)).find(
        row => row.action === "update"
      );
      expect(updated).toBeDefined();
      expect(updated!.entryId).toBe(id);
      expect(metadataOf(updated!).changedFields).toContain("title");
    });

    it("names a relationship-only draft edit, which leaves the live row alone", async () => {
      // A draft save deliberately does not rewrite the live document or its
      // relations, so diffing the live before and after reports every draft edit
      // as changing nothing. The entry has to be diffed against the DRAFT.
      current = await withActor(dialect, [
        defineCollection({ slug: "tags", fields: [text({ name: "title" })] }),
        defineCollection({
          slug: "posts",
          status: true,
          versions: true,
          fields: [
            text({ name: "title" }),
            relationship({ name: "tags", relationTo: "tags", hasMany: true }),
          ],
        }),
      ]);
      const handler = current.getService("collectionsHandler");

      const tag = await handler.createEntry(asActor("tags"), { title: "news" });
      const tagId = (tag.data as { id: string }).id;
      const created = await handler.createEntry(asActor("posts"), {
        title: "live",
        status: "published",
      });
      const id = (created.data as { id: string }).id;

      // Status-less, so it accumulates as a working draft.
      await handler.updateEntry(
        { ...asActor("posts"), entryId: id },
        { title: "first draft edit", _overwrite: true }
      );
      // A SECOND draft save, editing only the relationship. This is the case
      // that needs the prior DRAFT as its baseline: the live row is unchanged by
      // either save, so comparing against it reports nothing changed, and
      // comparing against the published row would re-report the first save's
      // title edit as changing again.
      await handler.updateEntry(
        { ...asActor("posts"), entryId: id },
        { tags: [tagId], _overwrite: true }
      );

      const rows = (await activity(current)).filter(
        row => row.action === "update" && row.entryId === id
      );
      expect(rows).toHaveLength(2);
      const second = rows
        .map(row => metadataOf(row).changedFields)
        .find(fields => Array.isArray(fields) && fields.includes("tags"));
      expect(second).toBeDefined();
      // The first save's field is not re-reported by the second.
      expect(second).not.toContain("title");
    });

    it("files a write carrying the system context as the site's own, never as a person", async () => {
      // `SYSTEM_CONTEXT` is a RequestContext whose user has the reserved id
      // `system`, so an internal caller passing it resolves to a USER actor
      // rather than a system one. No account owns that id, so it is never
      // filed as a person: it is the site's own write, one System row for the
      // place it is made from this start.
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      await handler.createEntry(
        {
          collectionName: "posts",
          overrideAccess: true,
          user: { id: "system", email: "system@nextly.local" },
        },
        { title: "seeded" }
      );

      expect(siteOwnRows(await activity(current))).toEqual([
        expect.objectContaining({
          actorType: "system",
          userId: "system",
          action: "run",
        }),
      ]);
    });

    it("records a bulk write, and attributes it to whoever performed it", async () => {
      // The in-transaction methods the bulk workers call resolved their actor
      // as `actorForWrite(undefined, params.user)` — discarding the transport
      // actor the bulk caller had already spread in, and reaching for a `user`
      // those methods are not given either. Every bulk and transaction write
      // therefore resolved to the SYSTEM actor, which the trail does not
      // record: the whole of bulk editing was missing from it.
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      const created = await handler.createEntry(asActor("posts"), {
        title: "before",
      });
      const id = (created.data as { id: string }).id;

      await handler.bulkUpdateEntries({
        collectionName: "posts",
        ids: [id],
        // The activity recorded is under test, not versions.
        data: { title: "edited in bulk", _overwrite: true },
        overrideAccess: true,
        user: { id: ACTOR.id, email: ACTOR.email },
        actor: { type: "user", id: ACTOR.id },
      });

      // Sorted: the read places no ORDER BY, and the dialects genuinely differ
      // on what order they hand back. Only the SET of actions is the claim.
      const rows = await activity(current);
      expect(rows.map(row => row.action).sort()).toEqual(["create", "update"]);
      const updated = rows.find(row => row.action === "update");
      expect(updated!.userId).toBe(ACTOR.id);
      expect(updated!.entryId).toBe(id);
    });

    it("attributes an API-key bulk write to the KEY, not the key's owner", async () => {
      // A key is not a person. The trail's actor column used to be read as an
      // account reference, so a key write was dropped rather than filed against
      // an account that never made it — and this asserted the drop, because
      // inventing the OWNER as the author was the one thing it must not do.
      //
      // The actor-kind column exists now, so the write is recorded as what it
      // is. The original claim survives and is the sharper half: the row must
      // name the KEY, never the person who owns it.
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      const created = await handler.createEntry(asActor("posts"), {
        title: "before",
      });
      const id = (created.data as { id: string }).id;

      await handler.bulkUpdateEntries({
        collectionName: "posts",
        ids: [id],
        // The activity recorded is under test, not versions.
        data: { title: "by the key", _overwrite: true },
        overrideAccess: true,
        user: { id: ACTOR.id, email: ACTOR.email },
        actor: { type: "apiKey", id: "key_bulk_probe" },
      });

      const rows = await activity(current);
      // Sorted: the read places no ORDER BY and the dialects genuinely differ
      // on what order they hand back.
      expect(rows.map(row => row.action).sort()).toEqual(["create", "update"]);

      const byKey = rows.find(row => row.action === "update");
      if (!byKey) expect.fail("the key's bulk write recorded no row");
      expect(byKey.actorType).toBe("apiKey");
      // The KEY's own id. This is the assertion the test was named for.
      expect(byKey.userId).toBe("key_bulk_probe");
      expect(byKey.userId).not.toBe(ACTOR.id);
      // No account backs a key, so no name is resolved and no erasure applies —
      // filing it as an erased person would be the other way of getting this
      // wrong.
      expect(byKey.userName).toBeNull();
      expect(byKey.identityErasedAt).toBeNull();
    });

    it("names a relationship-only change on a collection that records no events", async () => {
      // The batch paths skip reading component and many-to-many relations when
      // nothing was going to consume them — a decision made from webhook
      // recording alone. The trail consumes them too and is NOT gated on
      // webhooks, so an opted-out collection's relationship-only edit reached
      // the diff as two identical parent rows and was filed as an update that
      // changed nothing.
      current = await withActor(dialect, [
        defineCollection({ slug: "tags", fields: [text({ name: "title" })] }),
        defineCollection({
          slug: "posts",
          webhooks: false,
          fields: [
            text({ name: "title" }),
            relationship({ name: "tags", relationTo: "tags", hasMany: true }),
          ],
        }),
      ]);
      const handler = current.getService("collectionsHandler");

      const tag = await handler.createEntry(asActor("tags"), { title: "news" });
      const tagId = (tag.data as { id: string }).id;
      const created = await handler.createEntry(asActor("posts"), {
        title: "unchanged",
      });
      const id = (created.data as { id: string }).id;

      // Only the relationship moves; every parent column keeps its value.
      await handler.bulkUpdateEntries({
        collectionName: "posts",
        ids: [id],
        // The activity recorded is under test, not versions.
        data: { tags: [tagId], _overwrite: true },
        overrideAccess: true,
        user: { id: ACTOR.id, email: ACTOR.email },
        actor: { type: "user", id: ACTOR.id },
      });

      const updated = (await activity(current)).find(
        row => row.action === "update" && row.entryId === id
      );
      expect(updated).toBeDefined();
      expect(metadataOf(updated!).changedFields).toContain("tags");
    });

    it("stores which fields an update changed, as names and never values", async () => {
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      const created = await handler.createEntry(asActor("posts"), {
        title: "before",
      });
      const id = (created.data as { id: string }).id;
      await handler.updateEntry(
        { ...asActor("posts"), entryId: id },
        { title: "after", _overwrite: true }
      );

      const rows = await activity(current);
      const updated = rows.find(row => row.action === "update");
      expect(updated).toBeDefined();
      expect(metadataOf(updated!).changedFields).toContain("title");
      // The contract that makes the trail cheap to keep and safe to export: the
      // stored metadata names the field and carries neither of its values.
      expect(updated!.metadata).not.toContain("before");
      expect(updated!.metadata).not.toContain("after");
    });

    it("records nothing for the create's own keys, which say nothing an action does not", async () => {
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      await handler.createEntry(asActor("posts"), { title: "hello" });

      const rows = await activity(current);
      expect(metadataOf(rows[0]).changedFields).toBeUndefined();
    });

    it("takes the content change down with it when the entry cannot be stored", async () => {
      // The defect this closes: the previous writer ran after the commit and
      // swallowed its own failure, so this case committed the change and recorded
      // nothing, silently. Asserting the write REJECTS is not enough on its own —
      // the row must also be absent, which is what makes it one transaction
      // rather than two that happen to fail together.
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");
      const service = container.get<ActivityLogService>("activityLogService");
      const failure = new Error("activity trail unavailable");
      service.logActivityInTx = () => Promise.reject(failure);

      const result = await handler.createEntry(asActor("posts"), {
        title: "doomed",
      });
      expect(result.success).toBe(false);

      const entries = await current.nextly.find({ collection: "posts" });
      expect(entries.items).toHaveLength(0);
      expect(await activity(current)).toHaveLength(0);
    });

    it("files a write no account performed as the site's own, never as a person", async () => {
      // Seeds, migrations and internal maintenance carry no person to
      // attribute to. Outside a run, such a write is the one System row its
      // place gets this start; a second write from the place adds none.
      current = await withActor(dialect);
      const handler = current.getService("collectionsHandler");

      for (const title of ["by the system", "and again"]) {
        await handler.createEntry(
          { collectionName: "posts", overrideAccess: true },
          { title }
        );
      }

      const rows = await activity(current);
      expect(siteOwnRows(rows)).toHaveLength(1);
      expect(rows).toHaveLength(1);
    });

    it("leaves no entry for a collection hidden from the admin", async () => {
      current = await withActor(dialect, [
        defineCollection({
          slug: "posts",
          admin: { hidden: true },
          fields: [text({ name: "title" })],
        }),
      ]);
      const handler = current.getService("collectionsHandler");

      await handler.createEntry(asActor("posts"), { title: "internal" });

      expect(await activity(current)).toHaveLength(0);
    });
  }
);
