/**
 * The permission epoch bumped inside a core transaction: one core code opens,
 * whose reads are not routed to it as a plugin's are.
 *
 * The bump is written on that transaction, with the change it invalidates
 * for, so the two commit or roll back together. Another connection then sees
 * the new grants and the new epoch at once, never the grants without the
 * epoch that tells every instance its cached answers are stale; and a process
 * stopped right after the commit leaves no bump unmade. (A plugin's
 * transaction keeps the bump for after its commit; see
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
import { afterCommit } from "../../shared/lib/run-adapter-transaction";

import { bumpEpoch, refreshEpoch } from "./rbac-epoch";

const NOTES = "rec_notes";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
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
