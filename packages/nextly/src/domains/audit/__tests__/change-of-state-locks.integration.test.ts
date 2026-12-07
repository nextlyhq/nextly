/**
 * The reads and locks a recorded change takes, in the order its row depends
 * on.
 *
 * What a role granted before a save is read under the role's lock, after
 * it: a reading taken before the lock could predate a save that committed
 * while this one waited, and MySQL would keep answering from that snapshot,
 * so two overlapping saves would each record against the grants the other
 * replaced. A true race is not deterministic here, so the order is held
 * instead, observed on the transaction the save runs in.
 *
 * A person changing their own account row takes their account's lock
 * exclusive from the start: a shared lock upgraded to write the row
 * deadlocks against the same change made at the same moment.
 */
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getDialectTables } from "../../../database/index";
import { ServiceContainer } from "../../../services/index";

import { makeRole, makeUser, securityRows } from "./security-rows-fixture";

/**
 * Another request: a scope made outside the edit's transaction, so what runs
 * in it has that request's async context and not the edit's.
 */
function anotherRequest() {
  const scope = new AsyncResource("another-request");
  return <T>(work: () => T): T => scope.runInAsyncScope(work);
}

/**
 * Every row lock taken, by its use, passed through; `beforeExclusive` runs
 * once, just before the next exclusive lock is taken.
 */
const locks = vi.hoisted(() => ({
  uses: [] as string[],
  beforeExclusive: undefined as undefined | (() => Promise<void>),
}));

vi.mock("../../../shared/lib/row-lock", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../shared/lib/row-lock")>();
  return {
    ...actual,
    readUnderRowLock: async (
      ...args: Parameters<typeof actual.readUnderRowLock>
    ) => {
      locks.uses.push(args[2]);
      const before =
        args[2] === "exclusive" ? locks.beforeExclusive : undefined;
      if (before) {
        locks.beforeExclusive = undefined;
        await before();
      }
      return actual.readUnderRowLock(...args);
    },
  };
});

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
  locks.uses = [];
  locks.beforeExclusive = undefined;
});

/** What a transaction context was asked, in order. */
type Step = { call: "lockRow" | "select"; table: string; forUpdate: boolean };

/**
 * Run `work` with every transaction the adapter opens recording its role
 * locks and table reads, and hand back what they recorded.
 */
async function stepsDuring(
  t: TestNextly,
  work: () => Promise<unknown>
): Promise<Step[]> {
  const steps: Step[] = [];
  const adapter = t.adapter as unknown as {
    transaction: (
      fn: (tx: Record<string, unknown>) => Promise<unknown>,
      options?: unknown
    ) => Promise<unknown>;
  };
  const original = adapter.transaction;
  adapter.transaction = (fn, options) =>
    original.call(
      adapter,
      tx =>
        fn(
          new Proxy(tx, {
            get(target, key) {
              const value = target[key as string];
              if (typeof value !== "function") return value;
              if (key === "lockRow" || key === "select") {
                return (...args: unknown[]) => {
                  steps.push({
                    call: key,
                    table: String(args[0]),
                    forUpdate:
                      (args[1] as { forUpdate?: boolean } | undefined)
                        ?.forUpdate === true,
                  });
                  return (value as (...a: unknown[]) => unknown).apply(
                    target,
                    args
                  );
                };
              }
              return (value as (...a: unknown[]) => unknown).bind(target);
            },
          })
        ),
      options
    );
  try {
    await work();
  } finally {
    adapter.transaction = original;
  }
  return steps;
}

/** Where the role's lock and the first read of its grants fall. */
function lockThenGrants(steps: readonly Step[]) {
  const lock = steps.findIndex(
    step => step.call === "lockRow" && step.table === "roles"
  );
  const grants = steps.findIndex(
    step => step.call === "select" && step.table === "role_permissions"
  );
  return { lock, grants, read: steps[grants] };
}

async function boot(dialect: TestDialect) {
  handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  const t = handle;
  const admin = await makeUser(t, "admin@example.com");
  const person = await makeUser(t, "person@example.com");
  const permission = async (action: string) => {
    const id = randomUUID();
    await t.adapter.insert("permissions", {
      id,
      name: `${action} widgets`,
      slug: `${action}-widgets`,
      action,
      resource: "widgets",
    });
    return id;
  };
  return {
    t,
    admin,
    person,
    role: await makeRole(t, "desk-editor"),
    read: await permission("read"),
    update: await permission("update"),
    by: { userId: admin, actor: { type: "user" as const, id: admin } },
  };
}

describe.each(getConfiguredTestDialects())(
  "a recorded change's reads and locks (%s)",
  dialect => {
    it("reads what a role granted under the role's lock, on a save of its permissions", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const steps = await stepsDuring(i.t, () =>
        services.rolePermissions.setRolePermissions(i.role, [i.read], {
          by: i.by,
        })
      );
      const { lock, grants } = lockThenGrants(steps);
      // Both were seen, and the grants were read after the lock.
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(grants).toBeGreaterThan(lock);
    });

    it("reads what a role granted under the role's lock, holding it, on the role's own save", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const steps = await stepsDuring(i.t, () =>
        services.roles.updateRole(
          i.role,
          { description: "Edits", permissionIds: [i.update] },
          i.by
        )
      );
      const { lock, grants, read } = lockThenGrants(steps);
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(grants).toBeGreaterThan(lock);
      // A locking read: on MySQL it reads what is committed now, not the
      // snapshot the save's earlier reads fixed.
      expect(read?.forUpdate).toBe(true);
    });

    it("reads a person's own details under their account's lock, so an edit made while they waited is seen", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { users } = getDialectTables();
      // The account named "Person" when the edit begins; another request
      // renames it to "Changed" and commits just before this one takes the
      // lock. This one then sets it back to "Person": a real change.
      await services.users.updateCurrentUser(i.person, { name: "Person" });
      const before = await securityRows(i.t, ["user-updated"]);
      // The other request runs in a context of its own, made here outside
      // this edit's transaction, as one arriving on another connection does.
      const elsewhere = anotherRequest();
      locks.beforeExclusive = () =>
        elsewhere(async () => {
          await (
            i.t.adapter.getDrizzle() as unknown as {
              update: (table: unknown) => {
                set: (data: unknown) => {
                  where: (condition: unknown) => Promise<unknown>;
                };
              };
            }
          )
            .update(users)
            .set({ name: "Changed" })
            .where(eq(users.id, i.person));
        });
      await services.users.updateCurrentUser(i.person, { name: "Person" });
      const rows = (await securityRows(i.t, ["user-updated"])).filter(
        row => !before.some(seen => seen.raw.id === row.raw.id)
      );
      expect(rows.map(row => row.metadata)).toEqual([{ changed: ["name"] }]);
    });

    it("locks a person's own account exclusive when they change it, and shares it when changing another's", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);

      locks.uses = [];
      await services.users.updateCurrentUser(i.person, { name: "Me Renamed" });
      expect(locks.uses[0]).toBe("exclusive");

      locks.uses = [];
      await services.users.updatePasswordHash(
        i.admin,
        "$2b$10$abcdefghijklmnopqrstuuJ6YJzR4Ae0cQd1C6uEf3sB3YyHr1x2m",
        i.by
      );
      expect(locks.uses[0]).toBe("exclusive");

      // The control: changing someone else's account shares the actor's.
      locks.uses = [];
      await services.users.updateUser(i.person, { name: "Renamed" }, i.by);
      expect(locks.uses).toContain("existence-check");
      expect(locks.uses).not.toContain("exclusive");
    });
  }
);
