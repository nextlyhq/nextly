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
// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { eq, isNotNull } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getDialectTables } from "../../../database/index";
import { ServiceContainer } from "../../../services/index";

import {
  makeRole,
  makeUser,
  rest,
  securityRows,
} from "./security-rows-fixture";

/**
 * Another request: a scope made outside the edit's transaction, so what runs
 * in it has that request's async context and not the edit's.
 */
function anotherRequest() {
  const scope = new AsyncResource("another-request");
  return <T>(work: () => T): T => scope.runInAsyncScope(work);
}

/**
 * Every row lock taken, by its use and the table it reads, passed through.
 * `beforeExclusive` runs once, just before the next exclusive lock is taken
 * on a read of its `table` (any table where it names none).
 */
const locks = vi.hoisted(() => ({
  uses: [] as string[],
  tables: [] as Array<{ use: string; table: string }>,
  beforeExclusive: undefined as
    | undefined
    | { table?: string; run: () => Promise<void> },
}));

/** The table a select reads, from the statement it compiles to. */
function tableOf(query: unknown): string {
  const sql = (query as { toSQL?: () => { sql: string } }).toSQL?.().sql ?? "";
  return /\bfrom\s+[`"]?([a-z_]+)[`"]?/i.exec(sql)?.[1] ?? "";
}

vi.mock("../../../shared/lib/row-lock", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../shared/lib/row-lock")>();
  return {
    ...actual,
    readUnderRowLock: async (
      ...args: Parameters<typeof actual.readUnderRowLock>
    ) => {
      const table = tableOf(args[0]);
      locks.uses.push(args[2]);
      locks.tables.push({ use: args[2], table });
      const before = locks.beforeExclusive;
      if (
        args[2] === "exclusive" &&
        before &&
        (before.table === undefined || before.table === table)
      ) {
        locks.beforeExclusive = undefined;
        await before.run();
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
  locks.tables = [];
  locks.beforeExclusive = undefined;
});

/** The test's Drizzle handle, for another request's write. */
type WriteDb = {
  update: (table: unknown) => {
    set: (data: unknown) => {
      where: (condition: unknown) => Promise<unknown>;
    };
  };
  insert: (table: unknown) => { values: (data: unknown) => Promise<unknown> };
  delete: (table: unknown) => {
    where: (condition: unknown) => Promise<unknown>;
  };
};

/**
 * Have another request run `write` and commit just before the change's
 * exclusive lock on `table` is taken: after any read a change could make
 * before it, and before the write the change then makes.
 */
function commitsBeforeLockOn(
  t: TestNextly,
  table: string,
  write: (db: WriteDb) => Promise<unknown>
): void {
  // Made here, outside the change's transaction, as a request arriving on
  // another connection is.
  const elsewhere = anotherRequest();
  locks.beforeExclusive = {
    table,
    run: () =>
      elsewhere(async () => {
        await write(t.adapter.getDrizzle() as unknown as WriteDb);
      }),
  };
}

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
                  const step: Step = {
                    call: key,
                    table: String(args[0]),
                    forUpdate:
                      (args[1] as { forUpdate?: boolean } | undefined)
                        ?.forUpdate === true,
                  };
                  steps.push(step);
                  // Beside the row locks, so the two can be ordered.
                  locks.tables.push({
                    use: step.forUpdate ? "for-update" : step.call,
                    table: step.table,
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
      locks.tables = [];
      await services.roles.updateRole(
        i.role,
        { description: "Edits", permissionIds: [i.update] },
        i.by
      );
      // The role's row locked exclusive, then what it granted read under an
      // exclusive lock of its own: a locking read, so on MySQL it reads what
      // is committed now, not the snapshot the save's earlier reads fixed.
      const at = (table: string) =>
        locks.tables.findIndex(
          lock => lock.use === "exclusive" && lock.table === table
        );
      expect(at("roles")).toBeGreaterThanOrEqual(0);
      expect(at("role_permissions")).toBeGreaterThan(at("roles"));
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
      locks.beforeExclusive = {
        run: () =>
          elsewhere(async () => {
            await (i.t.adapter.getDrizzle() as unknown as WriteDb)
              .update(users)
              .set({ name: "Changed" })
              .where(eq(users.id, i.person));
          }),
      };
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

      // The control: changing someone else's account shares the actor's,
      // first. The account changed is then locked exclusive, to read what it
      // held under the lock its write holds.
      locks.uses = [];
      await services.users.updateUser(i.person, { name: "Renamed" }, i.by);
      expect(locks.uses[0]).toBe("existence-check");
      expect(locks.uses.filter(use => use === "exclusive")).toHaveLength(1);
    });

    // Each case below: another request commits a change just before the
    // recorded change takes its lock, so after any read the change could
    // have made of the row before then. The change then sets the row back,
    // or makes the change the other request already made, and its row says
    // what the change moved on the row as the lock found it.

    it("records a role's detail set back, after another edit committed while the edit waited for the role", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { roles } = getDialectTables();
      await services.roles.updateRole(i.role, { description: "Edits" }, i.by);
      const before = await securityRows(i.t, ["role-updated"]);
      commitsBeforeLockOn(i.t, "roles", db =>
        db
          .update(roles)
          .set({ description: "Changed" })
          .where(eq(roles.id, i.role))
      );
      await services.roles.updateRole(i.role, { description: "Edits" }, i.by);
      const rows = (await securityRows(i.t, ["role-updated"])).filter(
        row => !before.some(seen => seen.raw.id === row.raw.id)
      );
      expect(rows.map(row => row.metadata?.changed)).toEqual([["description"]]);
    });

    it("records a role inherited again, after another request took it off while the change waited", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { roleInherits } = getDialectTables();
      const child = await makeRole(i.t, "desk-reviewer");
      await services.roleInheritance.addRoleInheritance(child, i.role, i.by);
      const before = await securityRows(i.t, ["role-updated"]);
      commitsBeforeLockOn(i.t, "roles", db =>
        db.delete(roleInherits).where(eq(roleInherits.parentRoleId, i.role))
      );
      await services.roleInheritance.addRoleInheritance(child, i.role, i.by);
      const rows = (await securityRows(i.t, ["role-updated"])).filter(
        row => !before.some(seen => seen.raw.id === row.raw.id)
      );
      expect(rows.map(row => row.metadata?.inheritsAdded)).toEqual([
        ["desk-reviewer"],
      ]);
    });

    it("names only the permission a save added, after another request granted the role one while the save waited", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { rolePermissions } = getDialectTables();
      const before = await securityRows(i.t, ["role-permissions-changed"]);
      commitsBeforeLockOn(i.t, "roles", db =>
        db.insert(rolePermissions).values({
          id: randomUUID(),
          roleId: i.role,
          permissionId: i.read,
          createdAt: new Date(),
        })
      );
      // A permission no role holds yet: the save makes it.
      await services.rolePermissions.addPermissionToRole(
        i.role,
        { action: "delete", resource: "widgets" },
        i.by
      );
      const rows = (
        await securityRows(i.t, ["role-permissions-changed"])
      ).filter(row => !before.some(seen => seen.raw.id === row.raw.id));
      expect(rows.map(row => row.metadata?.added)).toEqual([
        ["delete-widgets"],
      ]);
    });

    // MySQL's deletion holds the role's assignments from its first statement:
    // the super-admin check reads them under a lock that keeps an assignment
    // being made waiting, so another request cannot commit one before the
    // role's lock there. The order case below holds the count on MySQL.
    it.skipIf(dialect === "mysql")(
      "counts an assignment made while a deletion waited among the holders it removes",
      async () => {
        const i = await boot(dialect);
        const services = new ServiceContainer(i.t.adapter);
        const { userRoles } = getDialectTables();
        commitsBeforeLockOn(i.t, "roles", db =>
          db.insert(userRoles).values({
            id: randomUUID(),
            userId: i.person,
            roleId: i.role,
            expiresAt: null,
            createdAt: new Date(),
          })
        );
        await services.roles.deleteRole(i.role, i.by);
        const rows = await securityRows(i.t, ["role-deleted"]);
        expect(rows.map(row => row.metadata?.holders)).toEqual([1]);
      }
    );

    it("counts a deleted role's holders after the role's lock, as a locking read", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      locks.tables = [];
      await stepsDuring(i.t, () => services.roles.deleteRole(i.role, i.by));
      const roleLock = locks.tables.findIndex(
        lock => lock.use === "exclusive" && lock.table === "roles"
      );
      const holders = locks.tables.findIndex(
        lock => lock.use === "for-update" && lock.table === "user_roles"
      );
      expect(roleLock).toBeGreaterThanOrEqual(0);
      expect(holders).toBeGreaterThan(roleLock);
    });

    it("does not record an account switched off again, after another request switched it off while the edit waited", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { users } = getDialectTables();
      commitsBeforeLockOn(i.t, "users", db =>
        db
          .update(users)
          .set({ isActive: false, deactivatedAt: new Date() })
          .where(eq(users.id, i.person))
      );
      // Planned from the account as it was read before the edit's
      // transaction: on, so the edit writes the switch-off.
      await services.users.updateUser(i.person, { isActive: false }, i.by);
      expect(await securityRows(i.t, ["user-deactivated"])).toEqual([]);
    });

    it("records a site setting set back, after another save committed while the save waited for the row", async () => {
      const i = await boot(dialect);
      const { siteSettings } = getDialectTables();
      const save = (applicationName: string) =>
        rest({ session: i.admin }, "PATCH", ["general-settings"], {
          applicationName,
        });
      expect((await save("Acme")).status).toBe(200);
      commitsBeforeLockOn(i.t, "site_settings", db =>
        db
          .update(siteSettings)
          .set({ applicationName: "Changed" })
          .where(isNotNull(siteSettings.id))
      );
      expect((await save("Acme")).status).toBe(200);
      const rows = await i.t.adapter.select<Record<string, unknown>>(
        "activity_log",
        {
          where: {
            and: [{ column: "collection", op: "=", value: "settings" }],
          },
        }
      );
      const moved = rows
        .map(row =>
          typeof row.metadata === "string"
            ? (JSON.parse(row.metadata) as Record<string, unknown>)
            : (row.metadata as Record<string, unknown>)
        )
        .filter(metadata => metadata?.area === "general")
        .map(metadata => metadata.changedFields);
      // The first save, and the second setting the name back.
      expect(moved).toEqual([["applicationName"], ["applicationName"]]);
    });
  }
);
