/**
 * A write that runs inside a caller-owned transaction must perform EVERY read on
 * that transaction's own connection, never the pool. A pooled read tries to check
 * out a second connection the open transaction will not release until its callback
 * returns, so against a single-connection pool it blocks forever and the write
 * deadlocks. The transactional bulk and single-entry write paths do this for the
 * publish/unpublish RBAC check, the collection metadata and owner-constraint
 * reads, the DB-reading hooks (the built-in sanitization hook loads field
 * metadata), and the localized delete's companion-schema and default-locale
 * reads, all bound to the caller's transaction.
 *
 * These pin the fix on a REAL database with a single-connection pool
 * (`pool.max = 1`): the RBAC preflight and each full bulk / direct in-transaction
 * create-and-update COMPLETE instead of deadlocking. Break any binding (drop the
 * executor and a read falls back to the pool) and the affected case hangs on the
 * second checkout, caught by the timeout. SQLite has no connection pool, so the
 * suite self-skips without a Postgres URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { container } from "../../../di/container";
import { decide } from "../../../auth/access/decide";
import { actorForUser } from "../../../auth/access/resolve-actor";
import {
  refreshEndpointPresence,
  setWebhookAuditEnabled,
} from "../../../domains/webhooks/recording-activation";
import { NextlyError } from "../../../errors/nextly-error";
import {
  registerBeforeOperationHook,
  registerHook,
  unregisterBeforeOperationHook,
  unregisterHook,
} from "../../../hooks";
import type { BeforeOperationHandler, HookHandler } from "../../../hooks/types";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionRegistryService } from "../../../services/collections/collection-registry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";

const POSTGRES_URL = process.env.TEST_POSTGRES_URL ?? "";

// Distinct slugs so each test owns its table and the file's parallel-safe drop
// never races another case.
const RBAC_SLUG = "poolreentryrbac";
const BULK_CREATE_SLUG = "poolreentrybulkc";
const BULK_UPDATE_SLUG = "poolreentrybulku";
const DIRECT_CREATE_SLUG = "poolreentrydirc";
const DIRECT_UPDATE_SLUG = "poolreentrydiru";
const HOOK_SLUG = "poolreentryhook";
const AFTER_HOOK_SLUG = "poolreentryafter";
const DELETE_SLUG = "poolreentrydelete";
const DIRECT_DELETE_SLUG = "poolreentrydirdel";
const BEFOREOP_SLUG = "poolreentrybeforeop";
// A localized collection: its delete assembles the removed document from the
// companion `<table>_locales`, which loads the companion schema on the caller's
// transaction — the binding this fixture exercises. Its teardown also drops the
// companion table (see `drop`).
const LOCALIZED_DELETE_SLUG = "poolreentrylocdel";
// A delete limited by a rule's filter on a field-group value: matching the
// entry against it resolves the field group's table, which must be read on
// the caller's transaction too. Its field group is torn down with it.
const FILTERED_DELETE_SLUG = "poolreentryfiltdel";
const FILTERED_DELETE_GROUP = "poolreentryseo";
// A write whose outbox recording gate reads endpoint presence from a
// synchronous out-of-band flag, never the database, so it takes no connection
// inside the write transaction.
const GATE_SLUG = "poolreentrygate";
// An update by a person whose read a rule decides by a read of its own: inside
// the caller's transaction the answer waits for no connection to ask it.
const RULE_READS_SLUG = "poolreentryrule";
// A dry run by such a person, limited to some entries: the rule, and the read
// that is its answer, are asked inside the dry run's own transaction.
const DRY_RUN_SLUG = "poolreentrydry";
const SLUGS = [
  DRY_RUN_SLUG,
  RULE_READS_SLUG,
  RBAC_SLUG,
  BULK_CREATE_SLUG,
  BULK_UPDATE_SLUG,
  DIRECT_CREATE_SLUG,
  DIRECT_UPDATE_SLUG,
  HOOK_SLUG,
  AFTER_HOOK_SLUG,
  DELETE_SLUG,
  DIRECT_DELETE_SLUG,
  BEFOREOP_SLUG,
  LOCALIZED_DELETE_SLUG,
  GATE_SLUG,
  FILTERED_DELETE_SLUG,
];

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

// A single-connection pool is the whole point: with `max: 1` the caller's
// transaction holds the ONLY connection, so any read that re-enters the pool
// from inside the transaction can never acquire a second one and blocks forever.
async function connectSingleConnection(): Promise<TestAdapter> {
  // env.ts validates DATABASE_URL against DB_DIALECT on first read in this
  // worker, so both must be on process.env — not just passed to createAdapter.
  process.env.DB_DIALECT = "postgresql";
  process.env.DATABASE_URL = POSTGRES_URL;
  const adapter = await createAdapter({
    type: "postgresql",
    url: POSTGRES_URL,
    pool: { max: 1 },
  } as Parameters<typeof createAdapter>[0]);
  await adapter.executeQuery("SELECT 1");
  return adapter;
}

// Reject if the work does not settle in time: a re-entrant pooled read on a
// `max: 1` pool never resolves, so without a bound timeout the test would hang
// instead of failing. The timer is cleared once the work settles so a passing
// run does not keep the worker alive until `ms` elapses.
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          NextlyError.internal({
            logContext: { reason: "pool-reentry-timeout", timeoutMs: ms },
          })
        ),
      ms
    );
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Destroy `handle` within the bound the work had. A transaction the timeout
 * abandoned can still hold the pool's only connection, and destroying the
 * handle ends the pool, which waits for that connection: unbounded, the
 * teardown of a run that already failed would hang it.
 */
async function destroyWithin(
  handle: TestNextly | undefined,
  ms = 15_000
): Promise<void> {
  if (handle) await withTimeout(handle.destroy(), ms);
}

// A collection whose create/read/update/publish are all allowed for a session
// editor. Judging each of those still reads the RBAC and metadata tables — the
// reads that must run on the transaction's own connection.
function openCollection(slug: string) {
  return defineCollection({
    slug,
    status: true,
    access: {
      create: () => true,
      read: () => true,
      update: () => true,
      delete: () => true,
      publish: () => true,
    },
    fields: [text({ name: "title" })],
  });
}

/**
 * The editor of one case. Named after its collection, so cases on this shared
 * database never insert the same user twice; `drop` removes it.
 */
function editorOf(slug: string): string {
  return `editor-${slug}`;
}

/**
 * Stores the case's editor. A code rule only narrows the permission, so the
 * editor holds every action `openCollection` allows on `slug`.
 */
async function seatEditor(t: TestNextly, slug: string): Promise<string> {
  const editor = editorOf(slug);
  await userWhoMay(t, editor, "create", [slug]);
  for (const action of ["read", "update", "delete", "publish"]) {
    await grantTo(t, editor, action, [slug]);
  }
  return editor;
}

const describePg = describe.skipIf(!POSTGRES_URL);

describePg(
  "publish enforcement — caller-owned-tx pool reentry (postgres)",
  () => {
    let boot: TestAdapter | undefined;

    beforeAll(async () => {
      if (!POSTGRES_URL) return;
      boot = await connectSingleConnection();
      await drop();
    });

    afterAll(async () => {
      await drop();
      if (boot) await boot.disconnect();
    });

    async function drop(): Promise<void> {
      if (!boot) return;
      for (const slug of SLUGS) {
        for (const stmt of [
          // Drop the localized companion (`<table>_locales`) before the main
          // table so a companion-to-main foreign key never blocks the drop.
          `DROP TABLE IF EXISTS dc_${slug}_locales`,
          `DROP TABLE IF EXISTS dc_${slug}`,
          `DELETE FROM dynamic_collections WHERE slug = '${slug}'`,
          // The case's editor and its roles; their grants go with them.
          `DELETE FROM roles WHERE id IN (SELECT role_id FROM user_roles WHERE user_id = '${editorOf(slug)}')`,
          `DELETE FROM users WHERE id = '${editorOf(slug)}'`,
        ]) {
          try {
            await boot.executeQuery(stmt);
          } catch {
            // Best-effort on a fresh database.
          }
        }
      }
    }

    it("completes a gated write without any endpoint read inside the transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(GATE_SLUG)],
        });
        const editor = await seatEditor(handle, GATE_SLUG);
        // Turn the harness's audit default off so the recording gate consults
        // endpoint presence. It reads a synchronous, out-of-band-refreshed flag —
        // NOT the database — so the write never checks out a second connection.
        // A regression that made the gate read endpoints inside the write
        // transaction would deadlock forever on this `max: 1` pool.
        setWebhookAuditEnabled(false);
        // Prime the presence flag to its real (empty) value so the gate reads a
        // deterministic `false` rather than the fail-open default while the boot
        // prime is still in flight.
        await refreshEndpointPresence();
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        // The shared system table persists rows from earlier cases, so measure
        // the delta this write adds rather than asserting a global empty count.
        const before = (
          await handle.adapter.select<{ id: string }>("nextly_events")
        ).length;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntriesInTransaction(
              tx,
              { collectionName: GATE_SLUG, user: { id: editor } },
              [{ title: "t" }]
            )
          ),
          15_000
        );

        // The write reached completion instead of deadlocking on a second
        // connection; with no endpoint and audit off, no event is recorded.
        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
        // Prove the gate actually closed: a regression that recorded despite no
        // endpoint would still complete, so assert the outbox gained no row.
        const after = (
          await handle.adapter.select<{ id: string }>("nextly_events")
        ).length;
        expect(after).toBe(before);
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("resolves a publish RBAC check on the transaction's own connection", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [
            defineCollection({
              slug: RBAC_SLUG,
              status: true,
              fields: [text({ name: "title" })],
            }),
          ],
        });
        // Judge a publish transition from INSIDE a caller-owned transaction,
        // reading the user with the transaction's executor, as a gate inside
        // one does. The role and grant reads run on that connection; a pooled
        // read would block forever on the second checkout.
        const allowed = await withTimeout(
          handle.adapter.transaction(async tx => {
            const actor = await actorForUser("editor", {
              executor: tx.getDrizzle(),
            });
            const decision = await decide(actor, "publish", {
              kind: "collection",
              slug: RBAC_SLUG,
            });
            return decision.allowed;
          }),
          15_000
        );

        // The editor holds no roles and the collection defines no publish rule,
        // so publish is denied — the point is the decision was REACHED on the tx.
        expect(allowed).toBe(false);
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a bulk create-as-published inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(BULK_CREATE_SLUG)],
        });
        const editor = await seatEditor(handle, BULK_CREATE_SLUG);
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntriesInTransaction(
              tx,
              { collectionName: BULK_CREATE_SLUG, user: { id: editor } },
              [{ title: "t", status: "published" }]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
        const [row] = await handle.adapter.select<{ status: string }>(
          `dc_${BULK_CREATE_SLUG}`,
          {}
        );
        expect(row?.status).toBe("published");
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a bulk update-to-published inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(BULK_UPDATE_SLUG)],
        });
        const editor = await seatEditor(handle, BULK_UPDATE_SLUG);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: BULK_UPDATE_SLUG, overrideAccess: true },
          { title: "t", status: "draft" }
        );
        const id = (created.data as { id: string }).id;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.updateEntriesInTransaction(
              tx,
              { collectionName: BULK_UPDATE_SLUG, user: { id: editor } },
              // Over whatever is stored: what this pins is where the write's
              // reads run, not the version it was made from.
              [
                {
                  id,
                  data: {
                    title: "changed",
                    status: "published",
                    _overwrite: true,
                  },
                },
              ]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
        const [row] = await handle.adapter.select<{ status: string }>(
          `dc_${BULK_UPDATE_SLUG}`,
          {}
        );
        expect(row?.status).toBe("published");
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a direct create-as-published inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(DIRECT_CREATE_SLUG)],
        });
        const editor = await seatEditor(handle, DIRECT_CREATE_SLUG);
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntryInTransaction(
              tx,
              { collectionName: DIRECT_CREATE_SLUG, user: { id: editor } },
              { title: "t", status: "published" }
            )
          ),
          15_000
        );

        expect(result.success).toBe(true);
        const [row] = await handle.adapter.select<{ status: string }>(
          `dc_${DIRECT_CREATE_SLUG}`,
          {}
        );
        expect(row?.status).toBe("published");
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a direct update-to-published inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(DIRECT_UPDATE_SLUG)],
        });
        const editor = await seatEditor(handle, DIRECT_UPDATE_SLUG);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: DIRECT_UPDATE_SLUG, overrideAccess: true },
          { title: "t", status: "draft" }
        );
        const id = (created.data as { id: string }).id;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.updateEntryInTransaction(
              tx,
              {
                collectionName: DIRECT_UPDATE_SLUG,
                entryId: id,
                user: { id: editor },
              },
              // Over whatever is stored, as in the bulk case above.
              { title: "changed", status: "published", _overwrite: true }
            )
          ),
          15_000
        );

        expect(result.success).toBe(true);
        const [row] = await handle.adapter.select<{ status: string }>(
          `dc_${DIRECT_UPDATE_SLUG}`,
          {}
        );
        expect(row?.status).toBe("published");
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a create with a stored uniqueness hook inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(HOOK_SLUG)],
        });
        const editor = await seatEditor(handle, HOOK_SLUG);
        // Configure the built-in `unique-validation` stored hook on `title`. It
        // runs on `beforeChange` and calls `context.queryDatabase`, which reads
        // the collection to check for a duplicate — the read that must run on
        // the caller's transaction connection, not the pool.
        await handle.adapter.update(
          "dynamic_collections",
          {
            hooks: [
              {
                hookId: "unique-validation",
                hookType: "beforeChange",
                enabled: true,
                config: { field: "title", errorMessage: "duplicate title" },
              },
            ],
          },
          { and: [{ column: "slug", op: "=", value: HOOK_SLUG }] }
        );

        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        // Seed one row (trusted, on the pool) so the collection is non-empty.
        await h.createEntry(
          { collectionName: HOOK_SLUG, overrideAccess: true },
          { title: "seed", status: "draft" }
        );

        // Create a second row with a fresh title inside a caller-owned
        // transaction: the stored uniqueness hook's `queryDatabase` read runs
        // on the transaction's connection and COMPLETES; a pooled read blocks.
        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntriesInTransaction(
              tx,
              { collectionName: HOOK_SLUG, user: { id: editor } },
              [{ title: "fresh", status: "draft" }]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes when a code afterCreate hook reads via context.executor in a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      // A code-registered afterCreate hook that reads the collection registry
      // through the hook context's transaction executor. If the after-hook
      // context omits the executor, this read falls back to the pool and, on a
      // single-connection pool, deadlocks while the caller's transaction holds
      // the only connection.
      const afterHook: HookHandler = async context => {
        const registry = container.get<CollectionRegistryService>(
          "collectionRegistryService"
        );
        await registry.getCollectionBySlug(
          context.collection,
          context.executor
        );
      };
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(AFTER_HOOK_SLUG)],
        });
        const editor = await seatEditor(handle, AFTER_HOOK_SLUG);
        // Registered AFTER boot: createTestNextly resets the hook registry on
        // startup, and the running services share that same singleton registry.
        registerHook("afterCreate", AFTER_HOOK_SLUG, afterHook);
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntriesInTransaction(
              tx,
              { collectionName: AFTER_HOOK_SLUG, user: { id: editor } },
              [{ title: "t", status: "draft" }]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
      } finally {
        unregisterHook("afterCreate", AFTER_HOOK_SLUG, afterHook);
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a bulk delete with a beforeDelete hook in a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      // A code beforeDelete hook reading the registry via context.executor.
      // Exercises both bindings of the delete worker: the metadata read
      // (getCollection) and the beforeDelete hook context.
      const beforeDeleteHook: HookHandler = async context => {
        const registry = container.get<CollectionRegistryService>(
          "collectionRegistryService"
        );
        await registry.getCollectionBySlug(
          context.collection,
          context.executor
        );
      };
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(DELETE_SLUG)],
        });
        const editor = await seatEditor(handle, DELETE_SLUG);
        registerHook("beforeDelete", DELETE_SLUG, beforeDeleteHook);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: DELETE_SLUG, overrideAccess: true },
          { title: "doomed", status: "draft" }
        );
        const id = (created.data as { id: string }).id;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.deleteEntriesInTransaction(
              tx,
              { collectionName: DELETE_SLUG, user: { id: editor } },
              [id]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
      } finally {
        unregisterHook("beforeDelete", DELETE_SLUG, beforeDeleteHook);
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes, refused, a delete its rule's filter limits by a field-group value, inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        // The rule's filter names a field-group path, so preparing the match
        // resolves that group's table: on a pooled read it would wait here for
        // the one connection the transaction holds. Such a filter is then
        // refused as one that is not well formed, so the delete answers, and
        // refuses, rather than hanging.
        const metaTitleIsMine = () =>
          ({
            "seo.metaTitle": { equals: "mine" },
          }) as unknown as boolean;
        handle = await createTestNextly({
          adapter,
          fieldGroups: [
            defineFieldGroup({
              slug: FILTERED_DELETE_GROUP,
              fields: [text({ name: "metaTitle" })],
            }),
          ],
          collections: [
            defineCollection({
              slug: FILTERED_DELETE_SLUG,
              access: {
                read: () => true,
                delete: metaTitleIsMine,
              },
              fields: [
                text({ name: "title" }),
                fieldGroup({ name: "seo", component: FILTERED_DELETE_GROUP }),
              ],
            }),
          ],
        });
        const editor = await seatEditor(handle, FILTERED_DELETE_SLUG);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: FILTERED_DELETE_SLUG, overrideAccess: true },
          { title: "doomed", seo: { metaTitle: "mine" } }
        );
        const id = (created.data as { id: string }).id;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.deleteEntryInTransaction(tx, {
              collectionName: FILTERED_DELETE_SLUG,
              entryId: id,
              user: { id: editor },
            })
          ),
          15_000
        );

        // Refused in words: the caller may read the entry, and the filter
        // matches nothing.
        expect(result.success).toBe(false);
        expect(result.statusCode).toBe(403);
      } finally {
        await destroyWithin(handle);
        for (const stmt of [
          `DROP TABLE IF EXISTS comp_${FILTERED_DELETE_GROUP}`,
          `DELETE FROM dynamic_components WHERE slug = '${FILTERED_DELETE_GROUP}'`,
          `DELETE FROM dynamic_field_groups WHERE slug = '${FILTERED_DELETE_GROUP}'`,
        ]) {
          try {
            await boot?.executeQuery(stmt);
          } catch {
            // Best-effort: a registry this database does not carry.
          }
        }
      }
    }, 30_000);

    it("completes a direct delete inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(DIRECT_DELETE_SLUG)],
        });
        const editor = await seatEditor(handle, DIRECT_DELETE_SLUG);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: DIRECT_DELETE_SLUG, overrideAccess: true },
          { title: "doomed", status: "draft" }
        );
        const id = (created.data as { id: string }).id;

        // The direct delete worker's access check + metadata reads must run on
        // the transaction connection; a pooled read would deadlock here.
        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.deleteEntryInTransaction(tx, {
              collectionName: DIRECT_DELETE_SLUG,
              entryId: id,
              user: { id: editor },
            })
          ),
          15_000
        );

        expect((result.data as { deleted?: boolean } | null)?.deleted).toBe(
          true
        );
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes when a code beforeOperation hook reads via context.executor", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      // A beforeOperation hook that reads the registry via context.executor.
      const beforeOpHook: BeforeOperationHandler = async context => {
        const registry = container.get<CollectionRegistryService>(
          "collectionRegistryService"
        );
        await registry.getCollectionBySlug(
          context.collection,
          context.executor
        );
      };
      try {
        handle = await createTestNextly({
          adapter,
          collections: [openCollection(BEFOREOP_SLUG)],
        });
        const editor = await seatEditor(handle, BEFOREOP_SLUG);
        registerBeforeOperationHook(BEFOREOP_SLUG, beforeOpHook);
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.createEntriesInTransaction(
              tx,
              { collectionName: BEFOREOP_SLUG, user: { id: editor } },
              [{ title: "t", status: "draft" }]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
      } finally {
        unregisterBeforeOperationHook(BEFOREOP_SLUG, beforeOpHook);
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes an update by a person whose read rule reads, inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [
            defineCollection({
              slug: RULE_READS_SLUG,
              access: {
                read: async () => {
                  const { items } = await handle!.nextly.users.find({
                    limit: 1,
                  });
                  return items.length > 0;
                },
              },
              fields: [text({ name: "title" })],
            }),
          ],
        });
        const editor = await seatEditor(handle, RULE_READS_SLUG);
        const made = (await handle.nextly.create({
          collection: RULE_READS_SLUG,
          data: { title: "before" },
        } as never)) as unknown as { item: { id: string } };
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.updateEntryInTransaction(
              tx,
              {
                collectionName: RULE_READS_SLUG,
                entryId: made.item.id,
                user: { id: editor },
              },
              { title: "after", _overwrite: true }
            )
          ),
          15_000
        );

        // The save's own answer: the whole entry is there.
        expect(result.data).toMatchObject({
          id: made.item.id,
          title: "after",
        });
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a dry run by a person limited by a read rule that reads, answered with their read inside it", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          collections: [
            defineCollection({
              slug: DRY_RUN_SLUG,
              access: {
                read: async () => {
                  const { items } = await handle!.nextly.users.find({
                    limit: 1,
                  });
                  return items.length > 0 && { desk: { equals: "ours" } };
                },
              },
              fields: [text({ name: "title" }), text({ name: "desk" })],
            }),
          ],
        });
        const editor = await seatEditor(handle, DRY_RUN_SLUG);
        const made = (await handle.nextly.create({
          collection: DRY_RUN_SLUG,
          data: { title: "before", desk: "ours" },
        } as never)) as unknown as { item: { id: string } };
        const entries = handle
          .getService<CollectionsHandler>("collectionsHandler")
          .getEntryService() as CollectionEntryService;

        const tried = await withTimeout(
          entries.updateEntry(
            {
              collectionName: DRY_RUN_SLUG,
              entryId: made.item.id,
              user: { id: editor },
              dryRun: true,
            },
            { title: "after", _overwrite: true }
          ),
          15_000
        );

        // The rule had its answer, and the read what the dry run wrote: without
        // either, the id alone would be here.
        expect(tried.data).toMatchObject({
          id: made.item.id,
          title: "after",
          desk: "ours",
        });
        const kept = await handle.nextly.findByID({
          collection: DRY_RUN_SLUG,
          id: made.item.id,
        } as never);
        expect(kept).toMatchObject({ title: "before" });
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);

    it("completes a localized bulk delete inside a caller-owned transaction", async () => {
      const adapter = await connectSingleConnection();
      let handle: TestNextly | undefined;
      try {
        handle = await createTestNextly({
          adapter,
          // A localized collection keeps translatable values in a companion
          // `<table>_locales`. Deleting a row assembles the removed document,
          // which loads the companion schema and reads its default-locale
          // values — both metadata/companion reads that must run on the
          // caller's transaction, not a second pooled connection.
          collections: [
            defineCollection({
              slug: LOCALIZED_DELETE_SLUG,
              status: true,
              localized: true,
              access: {
                create: () => true,
                read: () => true,
                update: () => true,
                delete: () => true,
                publish: () => true,
              },
              fields: [text({ name: "title", localized: true })],
            }),
          ],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
        });
        const editor = await seatEditor(handle, LOCALIZED_DELETE_SLUG);
        const h = handle.getService<CollectionsHandler>("collectionsHandler");
        const entries = h.getEntryService() as CollectionEntryService;
        const created = await h.createEntry(
          { collectionName: LOCALIZED_DELETE_SLUG, overrideAccess: true },
          { title: "doomed", status: "draft" }
        );
        const id = (created.data as { id: string }).id;

        // The delete builds the removed document via loadCompanionSchema +
        // readCompanionLocalizedValues; both run on the transaction connection
        // and COMPLETE. Drop either binding and this deadlocks on the second
        // checkout against the single-connection pool.
        const result = await withTimeout(
          handle.adapter.transaction(tx =>
            entries.deleteEntriesInTransaction(
              tx,
              { collectionName: LOCALIZED_DELETE_SLUG, user: { id: editor } },
              [id]
            )
          ),
          15_000
        );

        expect(result.successful).toBe(1);
        expect(result.failed).toBe(0);
      } finally {
        await destroyWithin(handle);
      }
    }, 30_000);
  }
);
