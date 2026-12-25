/**
 * The permission epoch bumped inside a core transaction: one core code opens,
 * whose reads are not routed to it as a plugin's are.
 *
 * The bump is written on that transaction, with the change it invalidates
 * for, so the two commit or roll back together. Another connection then sees
 * the new grants and the new epoch at once, never the grants without the
 * epoch that tells every instance its cached answers are stale; and a process
 * stopped right after the commit leaves no bump unmade. A bump that fails
 * there is undone alone: the change still commits, and the bump is made once
 * it commits, not before, and not at all if it rolls back. A store whose row
 * could not be written keeps the bump for after the commit, and a
 * retirement's emptying runs on the transaction too, so a pool of one
 * connection never waits. (A plugin's transaction keeps the bump for after
 * its commit; see
 * `plugins/__tests__/plugin-transaction-permissions.integration.test.ts`.)
 *
 * @module services/lib/rbac-epoch-in-a-core-transaction.integration.test
 */
import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { storedEpochRevision } from "../../__tests__/fixtures/epoch-row";
import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../config";
import { getDialectTables } from "../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { RBAC_EPOCH_ROW_ID, rbacEpochTables } from "../../schemas/rbac-epoch";
import { afterCommit } from "../../shared/lib/run-adapter-transaction";

import { invalidatePermissionCache } from "./permissions";
import { bumpEpoch, refreshEpoch } from "./rbac-epoch";

const NOTES = "rec_notes";

/**
 * The pool size the run was started with, put back after each case: a case
 * that sets its own must not leave it for the next file in this worker.
 */
const CALLERS_POOL_MAX = process.env.DB_POOL_MAX;

let current: TestNextly | undefined;
afterEach(async () => {
  if (CALLERS_POOL_MAX === undefined) delete process.env.DB_POOL_MAX;
  else process.env.DB_POOL_MAX = CALLERS_POOL_MAX;
  await current?.destroy();
  current = undefined;
});

/** A site; on a pool of ONE connection where asked, read at boot. */
async function boot(
  dialect: TestDialect,
  { poolOfOne = false }: { poolOfOne?: boolean } = {}
): Promise<TestNextly> {
  if (poolOfOne) process.env.DB_POOL_MAX = "1";
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: NOTES,
        access: { read: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  // The row exists, and this process has read it, before a case begins.
  await refreshEpoch({ force: true });
  return current;
}

/** A transaction's handle, as a core transaction hands it to its work. */
interface Handle {
  getDrizzle(): unknown;
}

interface RowLocker {
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): { for(strength: "update"): Promise<unknown> };
    };
  };
}

/**
 * The epoch module's state, which it keeps on `globalThis` so every copy of
 * the module shares one: read here to mark the store degraded, as a write the
 * row refused would.
 */
function epochState(): { degraded: boolean } {
  const held = (
    globalThis as unknown as { __nextly_rbacEpoch?: { degraded: boolean } }
  ).__nextly_rbacEpoch;
  if (held === undefined) throw new Error("the epoch module has no state");
  return held;
}

/** `work`, or a rejection once `ms` pass, so a case that waits fails rather than hangs. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`did not settle within ${ms} ms`)),
      ms
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

interface UserRolesWriter {
  insert(table: unknown): {
    values(row: Record<string, unknown>): Promise<unknown>;
  };
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): Promise<unknown[]>;
    };
  };
}

/** A role granting one seeded permission, made outside any transaction. */
async function seededRole(t: TestNextly): Promise<string> {
  const api = t.nextly as unknown as {
    permissions: {
      find(a: { limit: number }): Promise<{ items: { id: string }[] }>;
    };
    roles: {
      create(a: {
        data: Record<string, unknown>;
      }): Promise<{ item: { id: string } }>;
    };
  };
  const granted = (await api.permissions.find({ limit: 1 })).items[0]?.id;
  if (granted === undefined) throw new Error("no permission seeded");
  const made = await api.roles.create({
    data: {
      name: "Granted inside",
      slug: `granted-inside-${randomUUID().slice(0, 8)}`,
      permissionIds: [granted],
    },
  });
  return made.item.id;
}

/** The epoch's revision and whether `person` holds `role`, as `on` reads them. */
async function seen(
  t: TestNextly,
  on: Handle,
  person: string,
  role: string
): Promise<{ revision: number; granted: boolean }> {
  const { userRoles } = getDialectTables(t.adapter.getCapabilities().dialect);
  const rows = await (on.getDrizzle() as UserRolesWriter)
    .select({ id: userRoles.id })
    .from(userRoles)
    .where(and(eq(userRoles.userId, person), eq(userRoles.roleId, role)));
  return {
    revision: await storedEpochRevision(t.adapter, on),
    granted: rows.length > 0,
  };
}

describe.each(getConfiguredTestDialects())(
  "the permission epoch bumped inside a core transaction (integration, %s)",
  dialect => {
    it("writes the bump on the transaction, and takes it back with a rollback", async () => {
      const t = await boot(dialect);
      const before = await storedEpochRevision(t.adapter, t.adapter);

      let inside: number | undefined;
      await t.adapter
        .transaction(async (tx: Handle) => {
          await bumpEpoch();
          inside = await storedEpochRevision(t.adapter, tx);
          throw new Error("the change gives up");
        })
        .catch(() => undefined);

      expect(inside).toBe(before + 1);
      expect(await storedEpochRevision(t.adapter, t.adapter)).toBe(before);
    }, 60_000);

    // A store whose epoch row could not be written: the bump is not tried on the
    // core transaction, where its failure would be the change's, and is made
    // once the transaction commits.
    it("leaves a degraded store's bump for after the commit", async () => {
      const t = await boot(dialect);
      const before = await storedEpochRevision(t.adapter, t.adapter);
      const state = epochState();
      state.degraded = true;
      let inside: number | undefined;
      try {
        await t.adapter.transaction(async (tx: Handle) => {
          await bumpEpoch();
          inside = await storedEpochRevision(t.adapter, tx);
        });
      } finally {
        state.degraded = false;
      }

      expect(inside).toBe(before);
      expect(await storedEpochRevision(t.adapter, t.adapter)).toBe(before + 1);
    }, 60_000);

    // A permission change's retirement inside a core transaction on a pool of
    // one: the retired answers are emptied on the transaction, so nothing waits
    // for a second connection, and the version reaches other instances once
    // the transaction commits.
    it("publishes a retirement made inside a core transaction on a pool of one connection", async () => {
      const t = await boot(dialect, { poolOfOne: true });
      const person = await userWhoMay(t, "rec-retired", "read", [NOTES]);
      const before = await storedEpochRevision(t.adapter, t.adapter);

      await within(
        t.adapter.transaction(() =>
          invalidatePermissionCache({ userId: person })
        ),
        10_000
      );

      expect(await storedEpochRevision(t.adapter, t.adapter)).toBe(before + 1);
    }, 60_000);

    // A bump that fails inside a core transaction (here the row's lock, held by
    // another connection past the transaction's bound) neither fails the change
    // nor goes unannounced: it is made once the transaction commits.
    it.skipIf(dialect === "sqlite")(
      "commits a change whose bump failed, and announces it after the commit",
      async () => {
        const t = await boot(dialect);
        const role = await seededRole(t);
        const person = await userWhoMay(t, "rec-unbumped", "read", [NOTES]);
        const before = await storedEpochRevision(t.adapter, t.adapter);
        const dialectName = t.adapter.getCapabilities().dialect;
        const { userRoles } = getDialectTables(dialectName);
        const epoch = rbacEpochTables(
          dialectName as Parameters<typeof rbacEpochTables>[0]
        ).nextlyRbacEpoch;
        let locked!: () => void;
        const isLocked = new Promise<void>(resolve => (locked = resolve));
        let unlock!: () => void;
        const unlocked = new Promise<void>(resolve => (unlock = resolve));

        // Another connection holds the epoch row's lock.
        const holding = t.adapter.transaction(async (other: Handle) => {
          await (other.getDrizzle() as RowLocker)
            .select({ id: epoch.id })
            .from(epoch)
            .where(eq(epoch.id, RBAC_EPOCH_ROW_ID))
            .for("update");
          locked();
          await unlocked;
        });
        await isLocked;
        const writing = t.adapter.transaction(
          async (tx: Handle) => {
            await (tx.getDrizzle() as UserRolesWriter)
              .insert(userRoles)
              .values({ id: randomUUID(), userId: person, roleId: role });
            // Waits on the row's lock past the bound, and fails. The other
            // connection lets go either way, so a case that fails ends.
            try {
              await bumpEpoch();
            } finally {
              unlock();
            }
          },
          { timeoutMs: 1_000 }
        );
        await Promise.allSettled([writing, holding]);
        await writing;

        expect((await seen(t, t.adapter, person, role)).granted).toBe(true);
        expect(await storedEpochRevision(t.adapter, t.adapter)).toBe(
          before + 1
        );
      },
      60_000
    );

    // A second connection: SQLite's one is held by the transaction.
    it.skipIf(dialect === "sqlite")(
      "shows another connection a grant and its bump together, never the grant alone",
      async () => {
        const t = await boot(dialect);
        const role = await seededRole(t);
        const person = await userWhoMay(t, "rec-reader", "read", [NOTES]);
        const before = await storedEpochRevision(t.adapter, t.adapter);
        const { userRoles } = getDialectTables(
          t.adapter.getCapabilities().dialect
        );
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        let atCommit: { revision: number; granted: boolean } | undefined;
        const writing = t.adapter.transaction(async (tx: Handle) => {
          // Registered first, so it runs right after the commit, ahead of
          // anything the change itself left for after it.
          void afterCommit(t.adapter, async () => {
            atCommit = await seen(t, t.adapter, person, role);
          });
          // The grant and its bump, in the one transaction, as a core write
          // that invalidates inside its transaction makes them.
          await (tx.getDrizzle() as UserRolesWriter).insert(userRoles).values({
            id: randomUUID(),
            userId: person,
            roleId: role,
          });
          await bumpEpoch();
          opened();
          await gate;
        });
        await isOpen;
        // Outside the transaction, on another connection, while it is open.
        const meanwhile = await seen(t, t.adapter, person, role);
        release();
        await writing;

        expect(meanwhile).toEqual({ revision: before, granted: false });
        expect(atCommit?.granted).toBe(true);
        expect(atCommit?.revision).toBe(before + 1);
      },
      60_000
    );
  }
);
