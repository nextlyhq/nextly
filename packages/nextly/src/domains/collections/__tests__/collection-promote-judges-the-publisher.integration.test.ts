/**
 * What a collection publish owes an edit it is not allowed to publish.
 *
 * A publish folds the held working draft into the live row and then DELETES
 * that draft. The field rules ran when the caller's payload arrived, and for a
 * publish that payload is just the status, so the draft's own content reached
 * the row having been judged only when it was saved. The publisher may not be
 * the author, and a rule can deny them a value the author was allowed to write.
 *
 * Stripping the denied value, which is the right answer on an ordinary write
 * where the value is the caller's own input, is the wrong answer here: it
 * publishes everything else, consumes the pending change, and destroys the
 * author's edit while reporting success. The publish is refused instead and the
 * draft is kept.
 *
 * The same suite pins the authority the rules are judged with, because a rule
 * that reads `permissions` is answering about the caller: an API key carries
 * its own stamped grants and must not be judged on the database roles of
 * whoever owns it.
 *
 * @module domains/collections/__tests__/collection-promote-judges-the-publisher.integration.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  date,
  defineCollection,
  group,
  json,
  number,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

let current: TestNextly | undefined;
afterEach(async () => {
  // `heldStill` moves the clock; the next test starts on the real one.
  vi.useRealTimers();
  await current?.destroy();
  current = undefined;
});

const SLUG = "guardedpost";
const BOSS = { id: "boss", email: "boss@x.test", roles: [] };
const CLERK = { id: "clerk", email: "clerk@x.test", roles: [] };

function handlerOf(t: TestNextly): CollectionsHandler {
  return t.getService("collectionsHandler") as CollectionsHandler;
}

/**
 * Stores BOSS and CLERK as users. A code rule only narrows the permission, so
 * each holds publish and update on `slug`, which a publish needs.
 */
async function seatPublishers(t: TestNextly, slug: string): Promise<void> {
  for (const who of [BOSS, CLERK]) {
    await userWhoMay(t, who.id, "publish", [slug]);
    await grantTo(t, who.id, "update", [slug]);
  }
}

/** Published, with drafts on, and two fields only BOSS may write. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: SLUG,
        status: true,
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [
          text({ name: "body" }),
          text({
            name: "guarded",
            access: { update: ({ req }) => req.user?.email === BOSS.email },
          }),
          // A denied field NESTED in a group. The rules remove it from inside
          // the container, which leaves the container itself in place, so a
          // comparison that looks only at the top level reports nothing.
          group({
            name: "ops",
            fields: [
              text({
                name: "runbook",
                access: { update: ({ req }) => req.user?.email === BOSS.email },
              }),
            ],
          }),
        ],
      }),
    ],
  });
  await seatPublishers(current, SLUG);
  return current;
}

/**
 * Published, with drafts on, and a group holding a field anyone may write
 * beside one only BOSS may: what a publisher sends when they edit the group.
 */
async function bootGroupWithProtectedChild(
  dialect: TestDialect,
  slug: string
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug,
        status: true,
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [
          text({ name: "body" }),
          group({
            name: "ops",
            fields: [
              text({ name: "note" }),
              text({
                name: "runbook",
                access: {
                  update: ({ req }) => req.user?.email === BOSS.email,
                },
              }),
            ],
          }),
        ],
      }),
    ],
  });
  await seatPublishers(current, slug);
  return current;
}

/** Every pending working draft this entry holds. */
async function pendingDrafts(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown>[]> {
  const rows = await t.adapter.select<Record<string, unknown>>(
    "nextly_versions",
    {}
  );
  return rows.filter(r => String(r.entryId) === id && r.versionNo === null);
}

/**
 * Every value the store holds for one entry, as the database holds it.
 *
 * The entry's own row (its fields, status and timestamps) and every
 * `nextly_versions` row for it (the published snapshots it has had and the
 * pending working draft), read raw, so a refused write that touched any column
 * of any of them, even one no read surface returns, changes the result.
 */
async function storedState(
  t: TestNextly,
  slug: string,
  id: string
): Promise<{
  entry: Record<string, unknown>[];
  versions: Record<string, unknown>[];
}> {
  const entry = (
    await t.adapter.select<Record<string, unknown>>(`dc_${slug}`, {})
  ).filter(r => String(r.id) === id);
  const versions = (
    await t.adapter.select<Record<string, unknown>>("nextly_versions", {})
  )
    .filter(r => String(r.entryId) === id)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return { entry, versions };
}

/**
 * Reads what the store holds for an entry just before a write that is about
 * to be refused, and returns the check that the refusal changed none of it.
 *
 * POPULATION CONTROL: the state must hold every part the check compares, or
 * an equality between two empty reads would pass for any write: the live row,
 * published; the one pending working draft; and a published snapshot.
 *
 * The clock then moves an hour on, so a refused write that stamps a time
 * stores a different value even where the column keeps whole seconds and the
 * write lands in the same second as the read.
 */
async function heldStill(
  t: TestNextly,
  slug: string,
  id: string
): Promise<() => Promise<void>> {
  const before = await storedState(t, slug, id);
  expect(before.entry).toHaveLength(1);
  expect(before.entry[0]?.status).toBe("published");
  expect(before.versions.filter(v => v.versionNo === null)).toHaveLength(1);
  expect(
    before.versions.some(v => v.versionNo !== null && v.status === "published")
  ).toBe(true);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 60 * 1000 });
  return async () => {
    expect(await storedState(t, slug, id)).toEqual(before);
  };
}

async function liveDoc(
  t: TestNextly,
  id: string,
  slug: string = SLUG
): Promise<Record<string, unknown>> {
  const doc = (await t.nextly.findByID({
    collection: slug as never,
    id,
    overrideAccess: true,
    status: "all",
  } as never)) as Record<string, unknown> | null;
  return doc ?? {};
}

describe.each(getConfiguredTestDialects())(
  "a collection publish re-judges the draft it promotes (%s)",
  dialect => {
    it("refuses a publish that would change a field the PUBLISHER may not write, and keeps the draft", async () => {
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        // A title with each: the collection declares none, so publishing is
        // refused by the title's required rule since an untitled draft stays
        // untitled (#6010).
        {
          title: "live",
          body: "live",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // BOSS may write `guarded`, so the held draft carries their edit legitimately.
      const held = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { body: "edited", guarded: "boss-secret", _overwrite: true }
      );
      expect(held.success, JSON.stringify(held)).toBe(true);
      // POPULATION CONTROL: the edit really was held. Without this a later
      // "the draft is still here" could equally mean the save never became one.
      expect(JSON.stringify(await pendingDrafts(t, id))).toContain(
        "boss-secret"
      );
      const unchanged = await heldStill(t, SLUG, id);

      // Someone else publishes. The field rule denies THEM that field.
      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success).toBe(false);
      const issues = (
        published as {
          publicData?: { errors?: Array<{ path: string; code: string }> };
        }
      ).publicData?.errors;
      expect(issues?.map(i => i.path)).toEqual(["guarded"]);
      expect(issues?.[0]?.code).toBe("FORBIDDEN");

      // Nothing was published, and the pending change is still there for someone
      // who can write the field. This is the whole point: a successful publish
      // deletes the draft, so a strip would have taken BOSS's edit with it.
      const live = await liveDoc(t, id);
      expect(live.body).toBe("live");
      expect(live.guarded).toBe("live-value");
      expect(JSON.stringify(await pendingDrafts(t, id))).toContain(
        "boss-secret"
      );
      // Every stored value is as it was: the entry's columns, its status and
      // timestamps, its published snapshots and its pending draft.
      await unchanged();
    });

    it("catches a denied field NESTED inside a group", async () => {
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          ops: { runbook: "live-runbook" },
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { ops: { runbook: "boss-runbook" }, _overwrite: true }
      );
      const unchanged = await heldStill(t, SLUG, id);

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success).toBe(false);
      const issues = (
        published as {
          publicData?: { errors?: Array<{ path: string; code: string }> };
        }
      ).publicData?.errors;
      // Named at its own depth, so the author can see what to hand over.
      expect(issues?.map(i => i.path)).toEqual(["ops.runbook"]);
      // And nothing of the entry moved, the nested edit's draft included.
      await unchanged();
    });

    it("publishes normally when the draft changes nothing the publisher is denied", async () => {
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // `guarded` is in the promoted document, as it is in every one of them,
      // but at the value it already holds. Only a CHANGE is refused.
      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const live = await liveDoc(t, id);
      expect(live.body).toBe("edited");
      expect(live.guarded).toBe("live-value");
      expect(await pendingDrafts(t, id)).toHaveLength(0);
    });

    it("does not read an UNCHANGED denied field as an edit, whatever its type", async () => {
      // The pending change is JSON, so a timestamp arrives here as the ISO string
      // it was serialised to while the live row comes back from the driver as a
      // `Date`. Compared as they arrive, a date-bearing field the publisher may
      // not write reads as an edit and refuses a publish that touches nothing.
      // Every type is covered: only the date arrives in two representations, and
      // a suite that checked one type would not show which.
      const onlyBoss = {
        update: ({ req }: { req?: { user?: { email?: string } } }) =>
          req?.user?.email === BOSS.email,
      };
      const slug = "everytype";
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug,
            status: true,
            versions: { drafts: true },
            access: {
              read: () => true,
              update: () => true,
              publish: () => true,
              unpublish: () => true,
            },
            fields: [
              text({ name: "body" }),
              text({ name: "gtext", access: onlyBoss }),
              date({ name: "gdate", access: onlyBoss }),
              number({ name: "gnum", access: onlyBoss }),
              checkbox({ name: "gbool", access: onlyBoss }),
              json({ name: "gjson", access: onlyBoss }),
              group({
                name: "ggroup",
                access: onlyBoss,
                fields: [text({ name: "note" })],
              }),
            ],
          }),
        ],
      });
      await seatPublishers(current, slug);
      const h = handlerOf(current);

      const created = await h.createEntry(
        { collectionName: slug, overrideAccess: true },
        {
          title: "live",
          body: "live",
          gtext: "t",
          gdate: "2026-01-02T03:04:05.000Z",
          gnum: 42,
          gbool: true,
          gjson: { a: 1 },
          ggroup: { note: "i" },
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // CLERK edits ONLY the unrestricted field; every guarded one is untouched.
      await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const doc = (await current.nextly.findByID({
        collection: slug as never,
        id,
        overrideAccess: true,
        status: "all",
      } as never)) as Record<string, unknown> | null;
      expect(doc?.body).toBe("edited");
      // Every guarded value is still there. Asserting only `body` would pass
      // just as well if the publish had gone through and cleared all of them,
      // which is the other way this can be wrong.
      expect(doc?.gtext).toBe("t");
      expect(doc?.gnum).toBe(42);
      expect(doc?.gbool).toBe(true);
      expect(doc?.gjson).toEqual({ a: 1 });
      expect(doc?.ggroup).toEqual({ note: "i" });
      expect(new Date(doc?.gdate as string).toISOString()).toBe(
        "2026-01-02T03:04:05.000Z"
      );
    });

    it("keeps an UNCHANGED denied child when its group is written", async () => {
      // The rules delete a denied value, and the group is one JSON column: hand
      // the write what the rules returned and the partial group is serialised
      // over the whole column, clearing a protected value nobody touched. The
      // document the write gets holds the denied child at its LIVE value.
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          ops: { runbook: "live-runbook" },
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // CLERK, who may not write `ops.runbook`, edits only the unrestricted field.
      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const live = await liveDoc(t, id);
      expect(live.body).toBe("edited");
      // The protected value is still here. Nobody asked for it to go.
      expect(live.ops).toEqual({ runbook: "live-runbook" });
    });

    it("refuses a pending change that CLEARS a field it may not write", async () => {
      // A GUARD, not a demonstration. Clearing a field sends `null`, which is a
      // present key and so is judged like any other value. The case the live-side
      // pass exists for is a key ABSENT from the promoted document entirely, which
      // no known route through the public API produces, since a collection
      // snapshot is a full copy of the row, so that half is guarded defensively.
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // BOSS may write it, so clearing it is a legitimate pending change.
      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { body: "edited", guarded: null, _overwrite: true }
      );
      const unchanged = await heldStill(t, SLUG, id);

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success).toBe(false);
      const issues = (
        published as { publicData?: { errors?: Array<{ path: string }> } }
      ).publicData?.errors;
      expect(issues?.map(i => i.path)).toEqual(["guarded"]);
      // The value is untouched, and the deletion is still pending for someone
      // who may make it.
      const live = await liveDoc(t, id);
      expect(live.guarded).toBe("live-value");
      expect(await pendingDrafts(t, id)).toHaveLength(1);
      await unchanged();
    });

    it("publishes a date the CALLER supplies alongside the status", async () => {
      // The shaping pass coerces a caller's date to a `Date` before the resolver
      // sees it, and a `Date` is an object with no enumerable keys: a rebuild
      // that treats every object as a container returns `{}` and the driver then
      // refuses that write with "value.getTime is not a function", so nothing
      // goes live.
      const slug = "dated";
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug,
            status: true,
            versions: { drafts: true },
            access: {
              read: () => true,
              update: () => true,
              publish: () => true,
              unpublish: () => true,
            },
            fields: [
              text({ name: "body" }),
              date({ name: "goesLive" }),
              // One denied field, so the resolver runs at all.
              text({
                name: "guarded",
                access: { update: ({ req }) => req.user?.email === BOSS.email },
              }),
            ],
          }),
        ],
      });
      await seatPublishers(current, slug);
      const h = handlerOf(current);

      const created = await h.createEntry(
        { collectionName: slug, overrideAccess: true },
        {
          title: "live",
          body: "live",
          goesLive: "2026-01-02T03:04:05.000Z",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        {
          status: "published",
          goesLive: "2026-09-09T09:09:09.000Z",
          _overwrite: true,
        }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const doc = (await current.nextly.findByID({
        collection: slug as never,
        id,
        overrideAccess: true,
        status: "all",
      } as never)) as Record<string, unknown> | null;
      expect(new Date(doc?.goesLive as string).toISOString()).toBe(
        "2026-09-09T09:09:09.000Z"
      );
      expect(doc?.guarded).toBe("live-value");
    });

    it("publishes a group edit sent with the status while a change is pending", async () => {
      // No field rules at all, so nothing here is about access. The ordinary
      // write encodes a group to its column string before the promotion runs, so
      // the promoted document has to be validated in its logical shape: read as
      // the column string, any group, repeater or JSON field is refused as "ops
      // must be an object", and publishing alongside an edit to one is the
      // ordinary shape of an editor publishing their work.
      const slug = "grouppublish";
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug,
            status: true,
            versions: { drafts: true },
            access: {
              read: () => true,
              update: () => true,
              publish: () => true,
              unpublish: () => true,
            },
            fields: [
              text({ name: "body" }),
              group({ name: "ops", fields: [text({ name: "note" })] }),
            ],
          }),
        ],
      });
      await seatPublishers(current, slug);
      const h = handlerOf(current);

      const created = await h.createEntry(
        { collectionName: slug, overrideAccess: true },
        {
          title: "live",
          body: "live",
          ops: { note: "live-note" },
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        {
          status: "published",
          ops: { note: "published-note" },
          _overwrite: true,
        }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const doc = (await current.nextly.findByID({
        collection: slug as never,
        id,
        overrideAccess: true,
        status: "all",
      } as never)) as Record<string, unknown> | null;
      expect(doc?.body).toBe("edited");
      expect(doc?.ops).toEqual({ note: "published-note" });
    });

    it("publishes a group the caller sends with a protected child at its live value, when the pending change left that child alone", async () => {
      // A group the caller sends replaces the pending change's group whole, and
      // the field gate keeps the protected child the caller included at its
      // stored value. The pending change never touched that child, so the
      // publish changes nothing the publisher is denied, and it goes through
      // with the child as live holds it: a protected top-level field echoed back
      // unchanged is published the same way. Where the pending change DID edit
      // the child, the publish is refused instead (the cases below).
      const slug = "provenance";
      const t = await bootGroupWithProtectedChild(dialect, slug);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: slug, overrideAccess: true },
        {
          title: "live",
          body: "live",
          ops: { note: "live-note", runbook: "live-runbook" },
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      // A pending change exists, so the publish below promotes one.
      await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { body: "edited", _overwrite: true }
      );

      // CLERK sends the whole group: an allowed edit to `note`, and `runbook` at
      // the value it already holds, which they may not write.
      const published = await h.updateEntry(
        {
          collectionName: slug,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        {
          status: "published",
          ops: { note: "clerk-note", runbook: "live-runbook" },
          _overwrite: true,
        }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      // The pending change and the caller's own edit are live, and the
      // protected child is as it was.
      const doc = await liveDoc(t, id, slug);
      expect(doc.body).toBe("edited");
      expect(doc.ops).toEqual({ note: "clerk-note", runbook: "live-runbook" });
      expect(await pendingDrafts(t, id)).toHaveLength(0);
    });

    // The pending change edits a protected child of a group, and the publisher
    // sends that group with an edit of their own. Their group replaces the
    // pending change's whole, and the field gate puts the protected child back
    // at the value the LIVE row holds, so the promoted document no longer
    // differs from live there: judged on that alone, the publish succeeds,
    // consumes the draft, and the pending change's edit is gone. The child is
    // not the publisher's to send, so the pending change's value is what the
    // publish would make of it, and that is a change the publisher may not make.
    it.each([
      {
        how: "echoes the protected child at its live value",
        live: { note: "live-note", runbook: "live-runbook" },
        sent: { note: "clerk-note", runbook: "live-runbook" },
      },
      {
        how: "leaves the protected child out",
        live: { note: "live-note", runbook: "live-runbook" },
        sent: { note: "clerk-note" },
      },
      {
        how: "leaves out a protected child live does not hold yet",
        live: { note: "live-note" },
        sent: { note: "clerk-note" },
      },
    ])(
      "refuses, and keeps the draft, when the publisher's group $how and the pending change edited it",
      async ({ live, sent }) => {
        const slug = "provenance";
        const t = await bootGroupWithProtectedChild(dialect, slug);
        const h = handlerOf(t);

        const created = await h.createEntry(
          { collectionName: slug, overrideAccess: true },
          { title: "live", body: "live", ops: live, status: "published" }
        );
        const id = (created.data as { id?: string }).id as string;

        await h.updateEntry(
          {
            collectionName: slug,
            entryId: id,
            routeAuthorized: true,
            user: BOSS,
          },
          { ops: { ...live, runbook: "boss-runbook" }, _overwrite: true }
        );
        const unchanged = await heldStill(t, slug, id);

        const published = await h.updateEntry(
          {
            collectionName: slug,
            entryId: id,
            routeAuthorized: true,
            user: CLERK,
          },
          { status: "published", ops: sent, _overwrite: true }
        );

        expect(published.success, JSON.stringify(published)).toBe(false);
        const issues = (
          published as {
            publicData?: { errors?: Array<{ path: string; code: string }> };
          }
        ).publicData?.errors;
        expect(issues?.map(i => i.path)).toEqual(["ops.runbook"]);
        expect(issues?.[0]?.code).toBe("FORBIDDEN");
        // Live is as it was, and the pending change still holds BOSS's edit.
        expect((await liveDoc(t, id, slug)).ops).toEqual(live);
        expect(JSON.stringify(await pendingDrafts(t, id))).toContain(
          "boss-runbook"
        );
        await unchanged();
      }
    );

    it("refuses, and keeps the draft, when the publisher echoes a protected path the pending change edited", async () => {
      // A full form resubmits every field, so a publisher routinely sends a
      // protected value back unchanged. The field gate strips it, which leaves the
      // pending change's edit in the promoted document. Credited to the publisher
      // because the path appears in their request, that edit would be restored to
      // live while the successful publish deletes the draft, so the author's edit
      // would be gone with success reported.
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { guarded: "boss-secret", _overwrite: true }
      );
      expect(JSON.stringify(await pendingDrafts(t, id))).toContain(
        "boss-secret"
      );
      const unchanged = await heldStill(t, SLUG, id);

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: CLERK,
        },
        { status: "published", guarded: "live-value", _overwrite: true }
      );

      expect(published.success).toBe(false);
      const issues = (
        published as {
          publicData?: { errors?: Array<{ path: string; code: string }> };
        }
      ).publicData?.errors;
      expect(issues?.map(i => i.path)).toEqual(["guarded"]);
      expect(issues?.[0]?.code).toBe("FORBIDDEN");
      const live = await liveDoc(t, id);
      expect(live.guarded).toBe("live-value");
      expect(JSON.stringify(await pendingDrafts(t, id))).toContain(
        "boss-secret"
      );
      await unchanged();
    });

    it("still promotes the change for a publisher who MAY write it", async () => {
      const t = await boot(dialect);
      const h = handlerOf(t);

      const created = await h.createEntry(
        { collectionName: SLUG, overrideAccess: true },
        {
          title: "live",
          body: "live",
          guarded: "live-value",
          status: "published",
        }
      );
      const id = (created.data as { id?: string }).id as string;

      await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { body: "edited", guarded: "boss-secret", _overwrite: true }
      );

      const published = await h.updateEntry(
        {
          collectionName: SLUG,
          entryId: id,
          routeAuthorized: true,
          user: BOSS,
        },
        { status: "published", _overwrite: true }
      );

      expect(published.success, JSON.stringify(published)).toBe(true);
      const live = await liveDoc(t, id);
      expect(live.guarded).toBe("boss-secret");
      expect(await pendingDrafts(t, id)).toHaveLength(0);
    });
  }
);

describe("a collection field rule is judged on the CALLER's own authority", () => {
  it("gives an API key the permissions stamped on the key", async () => {
    const slug = "keyscoped";
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug,
          access: { read: () => true, update: () => true, create: () => true },
          fields: [
            text({ name: "body" }),
            text({
              name: "secret",
              access: {
                update: ({ permissions }) =>
                  (permissions as string[]).includes("write-secret"),
              },
            }),
          ],
        }),
      ],
    });
    const h = handlerOf(current);

    const created = await h.createEntry(
      { collectionName: slug, overrideAccess: true },
      { title: "b", body: "b", secret: "before" }
    );
    const id = (created.data as { id?: string }).id as string;

    const updated = await h.updateEntry(
      {
        collectionName: slug,
        entryId: id,
        routeAuthorized: true,
        user: { id: "key-owner" },
        authenticatedScope: {
          actorType: "apiKey",
          permissions: [`update-${slug}`, "write-secret"],
          grants: grantsNamed([`update-${slug}`, "write-secret"]),
        },
      } as never,
      { body: "b2", secret: "after", _overwrite: true }
    );

    expect(updated.success, JSON.stringify(updated)).toBe(true);
    const doc = (await current.nextly.findByID({
      collection: slug as never,
      id,
      overrideAccess: true,
    } as never)) as Record<string, unknown> | null;
    expect(doc?.body).toBe("b2");
    // The key holds the grant the rule asks for. Judged on the key owner's
    // database roles instead, the rule sees no permissions at all and the write
    // is stripped in silence: a correctly scoped key cannot write its own field
    // and the call still reports success.
    expect(doc?.secret).toBe("after");
  });
});
