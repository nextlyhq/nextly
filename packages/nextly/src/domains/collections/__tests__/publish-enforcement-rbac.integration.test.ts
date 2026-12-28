/**
 * The publish gate must enforce on the REST/dispatcher path.
 *
 * The dispatcher talks to the DI `CollectionsHandler`, which builds its own
 * `CollectionEntryService`. If that instance is constructed without the RBAC
 * service, `checkCollectionAccess` has no permission store and a missing stored
 * `publish` rule defaults to public — so an authenticated caller who cleared the
 * route's `update` check could publish without `publish-<slug>`. This pins the
 * wiring: a route-authorized update (the dispatcher attests `update`, never
 * `publish`) that moves the document into published is refused for a user who
 * holds no `publish` permission.
 */
import { afterEach, describe, expect, it } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
// Concrete entry-service type: the transactional overrideAccess test below casts
// the handler's entry service to it to call createEntryInTransaction directly.
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe("publish enforcement on the dispatcher path (RBAC wiring)", () => {
  it("refuses a route-authorized publish for a caller without publish permission", async () => {
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");

    // Set up a draft through a trusted write.
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    // The dispatcher route-authorizes the write as `update` (never `publish`),
    // so the update RBAC re-check is skipped but the publish transition must
    // still be checked at the service. This user holds no publish permission.
    const denied = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        userId: "user-no-publish",
        routeAuthorized: true,
      },
      { status: "published", _overwrite: true }
    );

    expect(denied.success).toBe(false);
    // Refused read as well, so answered as a missing entry is.
    expect(denied.statusCode).toBe(404);

    // The denial left nothing written: the persisted row is still draft, not a
    // published row that merely returned an error after the write.
    const [afterDenial] = await current.adapter.select<{ status: string }>(
      "dc_posts",
      { where: { and: [{ column: "id", op: "=", value: id }] } }
    );
    expect(afterDenial?.status).toBe("draft");

    // A trusted (overrideAccess) publish still succeeds — the gate is not
    // blanket-denying, it is enforcing the missing permission.
    const allowed = await handler.updateEntry(
      { collectionName: "posts", entryId: id, overrideAccess: true },
      { status: "published", _overwrite: true }
    );
    expect(allowed.success).toBe(true);
  });

  it("evaluates a code-defined publish rule from defineCollection access", async () => {
    // The `access.publish` rule is only expressible because CollectionAccessControl
    // now declares `publish`; the runtime resolves it through the same access
    // pipeline. A code-defined publish denial must block the transition.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          access: { publish: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    const denied = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        userId: "user-1",
        routeAuthorized: true,
      },
      { status: "published", _overwrite: true }
    );

    expect(denied.success).toBe(false);
    // Refused read as well, so answered as a missing entry is.
    expect(denied.statusCode).toBe(404);

    // The code-defined publish denial also left the row draft.
    const [afterDenial] = await current.adapter.select<{ status: string }>(
      "dc_posts",
      { where: { and: [{ column: "id", op: "=", value: id }] } }
    );
    expect(afterDenial?.status).toBe("draft");
  });

  it("does not demand publish for publish-all when the collection has no lifecycle", async () => {
    // publishAllLocales must return its "nothing to publish" no-op before the
    // publish permission check, so a caller with update but not publish is not
    // 403'd for a call that changes nothing.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          // No `status` lifecycle. Update is granted (so the base check passes)
          // but publish is not, so only the publish check could 403 here.
          access: { update: () => true },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    // A code rule only narrows the permission, so the caller holds update on
    // posts.
    await userWhoMay(current, "user-1", "update", ["posts"]);
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t" }
    );
    const id = (created.data as { id: string }).id;

    const result = await handler.publishAllLocales({
      collectionName: "posts",
      entryId: id,
      userId: "user-1",
      data: { _overwrite: true },
    });

    // The no-lifecycle publish-all is a genuine no-op success, not merely "not
    // 403" (which a 500 or a missing status would also satisfy).
    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(200);
  });

  it("does not gate publish-all for a user field named status without lifecycle", async () => {
    // A collection without the draft/published lifecycle can still declare an
    // ordinary field named `status`. Its presence puts a `status` column in the
    // schema, but there is nothing to publish, so publish-all must no-op rather
    // than demand the publish permission. Gating on the lifecycle flag
    // (collection.status === true), not the mere existence of a `status` column,
    // is what makes this pass.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          // No lifecycle. `status` here is an ordinary user field, so the schema
          // carries a `status` column even though nothing is publishable.
          access: { update: () => true },
          fields: [text({ name: "title" }), text({ name: "status" })],
        }),
      ],
    });
    // A code rule only narrows the permission, so the caller holds update on
    // posts.
    await userWhoMay(current, "user-1", "update", ["posts"]);
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "anything" }
    );
    const id = (created.data as { id: string }).id;

    const result = await handler.publishAllLocales({
      collectionName: "posts",
      entryId: id,
      userId: "user-1",
      data: { _overwrite: true },
    });

    // The no-lifecycle publish-all is a genuine no-op success, not merely "not
    // 403" (which a 500 or a missing status would also satisfy).
    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(200);
  });

  it("gates a default-locale companion publish when the main row is already published", async () => {
    // For a localized collection the default locale's status also lands on the
    // companion `_status`. When the main row is already published but the
    // default-locale companion `_status` diverged to draft (a state reachable
    // after a reconcile), a `?locale=<default>` publish moves the companion into
    // published and must still require the publish permission — the guard cannot
    // key on the main row alone (published -> published).
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "docs",
          localized: true,
          status: true,
          access: { publish: () => false },
          fields: [text({ name: "heading" })],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const adapter = current.adapter as unknown as {
      executeQuery: (sql: string) => Promise<unknown>;
    };

    // Trusted create publishes the default-locale entry: main row published,
    // companion `en` `_status` published.
    const created = await handler.createEntry(
      { collectionName: "docs", overrideAccess: true, locale: "en" },
      // A title too: the collection declares none, so the publish is refused
      // by the title's required rule since an untitled draft stays untitled
      // (#6010).
      { title: "H", heading: "H", status: "published" }
    );
    const id = (created.data as { id: string }).id;

    // Manufacture the divergence: main stays published, companion `en` drops to
    // draft (the post-reconcile state the guard has to defend).
    await adapter.executeQuery(
      `UPDATE "dc_docs_locales" SET "_status" = 'draft' WHERE "_parent" = '${id}' AND "_locale" = 'en'`
    );

    // A caller with update (route-attested) but not publish re-publishes the
    // default locale. The companion draft -> published transition must be denied.
    const denied = await handler.updateEntry(
      {
        collectionName: "docs",
        entryId: id,
        userId: "user-no-publish",
        routeAuthorized: true,
        locale: "en",
      },
      { heading: "H2", status: "published", _overwrite: true }
    );

    expect(denied.success).toBe(false);
    // Refused read as well, so answered as a missing entry is.
    expect(denied.statusCode).toBe(404);

    // The companion `_status` was not moved to published.
    const rows = (await adapter.executeQuery(
      `SELECT "_status" FROM "dc_docs_locales" WHERE "_parent" = '${id}' AND "_locale" = 'en'`
    )) as Array<{ _status: string }> | { rows?: Array<{ _status: string }> };
    const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
    expect(list[0]?._status).toBe("draft");
  });

  it("judges a scoped API-key publish on the key's own grant, not the owner's", async () => {
    // End-to-end threading: the dispatcher stamps the key's scoped permissions,
    // the handler forwards them, and the transition gate judges the key rather
    // than the key owner. A key scoped for update but not publish is refused; a
    // key scoped for publish is allowed — regardless of the owner's grants.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    // Key scoped for `update-posts` only → publish denied.
    const denied = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        userId: "key-owner",
        routeAuthorized: true,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["update-posts"],
          grants: grantsNamed(["update-posts"]),
        },
      },
      { status: "published", _overwrite: true }
    );
    expect(denied.success).toBe(false);
    // Refused read as well, so answered as a missing entry is.
    expect(denied.statusCode).toBe(404);

    // Same owner, key scoped WITH `publish-posts` → allowed.
    const allowed = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        userId: "key-owner",
        routeAuthorized: true,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["update-posts", "publish-posts"],
          grants: grantsNamed(["update-posts", "publish-posts"]),
        },
      },
      { status: "published", _overwrite: true }
    );
    expect(allowed.success).toBe(true);
  });

  it("judges a scoped API-key create-as-published on the key's own grant", async () => {
    // The create path also gates publish (creating directly as published). A key
    // scoped for `create-posts` but not `publish-posts` cannot create a published
    // entry; adding `publish-posts` allows it — regardless of the owner's grants.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");

    const denied = await handler.createEntry(
      {
        collectionName: "posts",
        userId: "key-owner",
        routeAuthorized: true,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["create-posts"],
          grants: grantsNamed(["create-posts"]),
        },
      },
      { title: "t", status: "published" }
    );
    expect(denied.success).toBe(false);
    expect(denied.statusCode).toBe(403);

    const allowed = await handler.createEntry(
      {
        collectionName: "posts",
        userId: "key-owner",
        routeAuthorized: true,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["create-posts", "publish-posts"],
          grants: grantsNamed(["create-posts", "publish-posts"]),
        },
      },
      { title: "t2", status: "published" }
    );
    expect(allowed.success).toBe(true);
  });

  it("does not let a code-defined access.publish be bypassed by a scoped key", async () => {
    // A scoped key holding `publish-posts` must still satisfy the collection's
    // code-defined `access.publish` rule — the grant is not a bypass.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          access: { publish: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    const denied = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        userId: "key-owner",
        routeAuthorized: true,
        authenticatedScope: {
          actorType: "apiKey",
          permissions: ["update-posts", "publish-posts"],
          grants: grantsNamed(["update-posts", "publish-posts"]),
        },
      },
      { status: "published", _overwrite: true }
    );
    expect(denied.success).toBe(false);
    // Refused read as well, so answered as a missing entry is.
    expect(denied.statusCode).toBe(404);
  });

  it("route-authorizes publish-all's update gate for a scoped key", async () => {
    // publish-all runs a preliminary `update` gate before the publish check. For
    // a REST API-key request the route already authorized `update` on the key's
    // scope, so that gate must honor route authorization + the key scope rather
    // than fall back to the owner's RBAC (which the key owner lacks here).
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    const result = await handler.publishAllLocales({
      collectionName: "posts",
      entryId: id,
      userId: "key-owner",
      routeAuthorized: true,
      authenticatedScope: {
        actorType: "apiKey",
        permissions: ["update-posts", "publish-posts"],
        grants: grantsNamed(["update-posts", "publish-posts"]),
      },
      data: { _overwrite: true },
    });
    expect(result.success).toBe(true);
  });

  it("judges a scoped API-key BULK publish on the key's own grant", async () => {
    // A bulk update must not become a way around the single-write publish gate:
    // the per-id `updateEntry` each row runs through has to see the key's scope,
    // or an update-only key owned by a publisher could bulk-publish. A key
    // scoped for `update-posts` only is refused; adding `publish-posts` allows.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    // The key's grant is under test, not versions.
    const denied = await handler.bulkUpdateEntries({
      collectionName: "posts",
      ids: [id],
      data: { status: "published", _overwrite: true },
      userId: "key-owner",
      routeAuthorized: true,
      authenticatedScope: {
        actorType: "apiKey",
        permissions: ["update-posts"],
        grants: grantsNamed(["update-posts"]),
      },
    });
    // Partial-success shape: the row lands in failures with a 403, not successes.
    expect(denied.successCount).toBe(0);
    expect(denied.failures).toHaveLength(1);

    const allowed = await handler.bulkUpdateEntries({
      collectionName: "posts",
      ids: [id],
      data: { status: "published", _overwrite: true },
      userId: "key-owner",
      routeAuthorized: true,
      authenticatedScope: {
        actorType: "apiKey",
        permissions: ["update-posts", "publish-posts"],
        grants: grantsNamed(["update-posts", "publish-posts"]),
      },
    });
    expect(allowed.successCount).toBe(1);
  });

  it("refuses an anonymous publish on a rule-less lifecycle collection", async () => {
    // TFl0l Option A (secure-by-default): with no explicit publish rule, an
    // unauthenticated caller who can update a publicly-writable collection must
    // NOT be able to move a document into published via the rule-less default.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "draft" }
    );
    const id = (created.data as { id: string }).id;

    // Anonymous (no user, no override): the update passes on the public default,
    // but the publish transition falls through to the rule-less default, which
    // must deny — publishing requires an authenticated caller.
    const denied = await handler.updateEntry(
      { collectionName: "posts", entryId: id },
      { status: "published", _overwrite: true }
    );
    expect(denied.success).toBe(false);
    // A visitor the Public role does not cover is asked to sign in.
    expect(denied.statusCode).toBe(401);

    // The denial left the row draft.
    const [afterDenial] = await current.adapter.select<{ status: string }>(
      "dc_posts",
      { where: { and: [{ column: "id", op: "=", value: id }] } }
    );
    expect(afterDenial?.status).toBe("draft");
  });

  it("does not unpublish on an explicit status: undefined write", async () => {
    // A Direct API / server caller (or a hook) can produce an own
    // `status: undefined` — `{ status: maybeStatus }`. It names no status change,
    // so the gate reads it as an ordinary update. A published row must stay
    // published: without stripping, the undefined key is sanitized to SQL NULL on
    // the raw-parameter path and the row silently leaves published without ever
    // passing the unpublish gate (which here would refuse it).
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          // Update allowed; unpublish refused. If the undefined status leaked to
          // NULL, the row would unpublish despite this rule.
          access: { update: () => true, unpublish: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    // A code rule only narrows the permission, so the caller holds update on
    // posts.
    await userWhoMay(current, "editor", "update", ["posts"]);
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "published" }
    );
    const id = (created.data as { id: string }).id;

    const res = await handler.updateEntry(
      { collectionName: "posts", entryId: id, userId: "editor" },
      { title: "changed", status: undefined, _overwrite: true }
    );
    expect(res.success).toBe(true);

    // The row stays published (status untouched) and the ordinary field wrote.
    const [row] = await current.adapter.select<{
      status: string;
      title: string;
    }>("dc_posts", {
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    expect(row?.status).toBe("published");
    expect(row?.title).toBe("changed");
  });

  it("does not unpublish when a field hook reintroduces status: undefined", async () => {
    // The undefined-status strip must run AFTER field-level hooks, not just on
    // the caller's payload. A field `beforeChange` hook receives the whole record
    // and can set an own `status: undefined` as a side effect — which names no
    // status change but, if it reaches the write, is sanitized to SQL NULL on the
    // raw-parameter path and silently unpublishes the row. Stripping only before
    // the hooks would miss it.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          access: { update: () => true, unpublish: () => false },
          fields: [
            text({
              name: "title",
              hooks: {
                beforeChange: [
                  context => {
                    // Reintroduce an explicit undefined status on UPDATE only, so
                    // the published seed still publishes on create.
                    if (context.operation === "update" && context.data) {
                      (context.data as Record<string, unknown>).status =
                        undefined;
                    }
                    return undefined;
                  },
                ],
              },
            }),
          ],
        }),
      ],
    });
    // A code rule only narrows the permission, so the caller holds update on
    // posts.
    await userWhoMay(current, "editor", "update", ["posts"]);
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "t", status: "published" }
    );
    const id = (created.data as { id: string }).id;

    // The caller sends NO status; only the field hook introduces the undefined,
    // after the point where the caller payload would have been stripped.
    const res = await handler.updateEntry(
      { collectionName: "posts", entryId: id, userId: "editor" },
      { title: "changed", _overwrite: true }
    );
    expect(res.success).toBe(true);

    const [row] = await current.adapter.select<{
      status: string;
      title: string;
    }>("dc_posts", {
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    expect(row?.status).toBe("published");
    expect(row?.title).toBe("changed");
  });

  it("honors overrideAccess on a trusted createEntryInTransaction", async () => {
    // A caller-owned-tx create with overrideAccess must bypass the collection
    // access gate, exactly as the non-transaction createEntry does. The coarse
    // create gate previously ignored the flag, so a trusted transactional write
    // was still evaluated against the (denying) code access rule and refused.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          // Code access denies create for any authenticated user; only a trusted
          // (overrideAccess) write may create.
          access: { create: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const entries = handler.getEntryService() as CollectionEntryService;

    const result = await current.adapter.transaction(tx =>
      entries.createEntryInTransaction(
        tx,
        { collectionName: "posts", user: { id: "u1" }, overrideAccess: true },
        { title: "trusted" }
      )
    );

    expect(result.success).toBe(true);
    const [row] = await current.adapter.select<{ title: string }>("dc_posts", {
      where: { and: [{ column: "title", op: "=", value: "trusted" }] },
    });
    expect(row?.title).toBe("trusted");
  });

  it("refuses an untrusted createEntryInTransaction the create gate denies", async () => {
    // The negative twin of the overrideAccess case above. That one proves the
    // bypass works, which an ABSENT gate satisfies just as well — so on its own
    // it cannot tell an enforced coarse `create` gate from no gate at all. This
    // one fails if the gate stops running, which is the property worth pinning:
    // the transaction API is reachable by plugins and importers, and it is the
    // only place the collection-level create rule is applied to them.
    current = await createTestNextly({
      collections: [
        defineCollection({
          slug: "posts",
          status: true,
          access: { create: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    const handler =
      current.getService<CollectionsHandler>("collectionsHandler");
    const entries = handler.getEntryService() as CollectionEntryService;

    // overrideAccess: false PLUS a user is what asks for the rule to be
    // enforced; the flag defaults to true for trusted server contexts.
    const result = await current.adapter.transaction(tx =>
      entries.createEntryInTransaction(
        tx,
        {
          collectionName: "posts",
          user: { id: "u1" },
          overrideAccess: false,
        },
        { title: "refused" }
      )
    );

    expect(result.success).toBe(false);
    const rows = await current.adapter.select<{ title: string }>("dc_posts", {
      where: { and: [{ column: "title", op: "=", value: "refused" }] },
    });
    expect(rows).toHaveLength(0);
  });
});
