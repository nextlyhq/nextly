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

import { eq, getTableName, isNotNull, type Table } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getDialectTables } from "../../../database/index";
import { ServiceContainer } from "../../../services/index";
import { runWithRequestCaller } from "../../../auth/caller-scope";
import { dispatchPluginSettings } from "../../../dispatcher/handlers/plugin-settings-dispatcher";
import { definePlugin } from "../../../plugins/plugin-context";
import { recordFailureForGood } from "../../webhooks/failure-run";
import { WebhookEndpointService } from "../../webhooks/services/webhook-endpoint-service";

import {
  makeRole,
  makeUser,
  rest,
  securityRows,
} from "./security-rows-fixture";

/** An origin to read a path-only invite link against: the site has no address set. */
const SITE = "http://site.invalid";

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
  tables: [] as Array<{ use: string; table: string; params?: unknown[] }>,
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
      const params =
        (args[0] as { toSQL?: () => { params: unknown[] } }).toSQL?.().params ??
        [];
      locks.uses.push(args[2]);
      locks.tables.push({ use: args[2], table, params });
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

/**
 * A Drizzle handle whose inserts are logged beside the row locks, its
 * transactions' handles too, so where a write falls among the locks can be
 * read.
 */
function watched<T extends object>(db: T): T {
  return new Proxy(db, {
    get(target, key) {
      const value = (target as Record<string | symbol, unknown>)[key];
      if (typeof value !== "function") return value;
      if (key === "insert") {
        return (table: Table) => {
          locks.tables.push({ use: "insert", table: getTableName(table) });
          return (value as (t: Table) => unknown).call(target, table);
        };
      }
      if (key === "transaction") {
        return (run: (tx: object) => unknown, ...rest: unknown[]) =>
          (value as (...a: unknown[]) => unknown).call(
            target,
            (tx: object) => run(watched(tx)),
            ...rest
          );
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

vi.mock("../../plugins/settings-store", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../plugins/settings-store")>();
  return {
    ...actual,
    createPluginSettingsStore: (
      db: object,
      ...rest: Parameters<typeof actual.createPluginSettingsStore> extends [
        unknown,
        ...infer R,
      ]
        ? R
        : never
    ) => actual.createPluginSettingsStore(watched(db), ...rest),
  };
});

/** A plugin with settings, for its settings route to save. */
const settingsPlugin = definePlugin({
  name: "lock-order-settings",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { settings: z.object({ apiKey: z.string().default("") }) },
});

/** Where the first lock or write of `use` on `table` falls, or -1. */
function at(use: string, table: string): number {
  return locks.tables.findIndex(
    lock => lock.use === use && lock.table === table
  );
}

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
  handle = await createTestNextly(
    dialect === "sqlite"
      ? { plugins: [settingsPlugin] }
      : { dialect, plugins: [settingsPlugin] }
  );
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
      // and locks the account changed exclusive.
      locks.tables = [];
      await services.users.updateUser(i.person, { name: "Renamed" }, i.by);
      const usesOn = (id: string) =>
        locks.tables
          .filter(lock => lock.table === "users" && lock.params?.[0] === id)
          .map(lock => lock.use);
      expect(new Set(usesOn(i.admin))).toEqual(new Set(["existence-check"]));
      expect(new Set(usesOn(i.person))).toEqual(new Set(["exclusive"]));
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

    it("records a role's deletion once, when another deletion removed it while this one waited", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const { roles } = getDialectTables();
      commitsBeforeLockOn(i.t, "roles", db =>
        db.delete(roles).where(eq(roles.id, i.role))
      );
      await services.roles.deleteRole(i.role, i.by);
      expect(await securityRows(i.t, ["role-deleted"])).toEqual([]);
    });

    it("records a webhook's deletion once, when two deletions overlap", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const person = { type: "user" as const, id: i.admin };
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        i.admin,
        person
      );
      // The first deletion is held after it has retired the endpoint and
      // before it commits; the second starts then, and finds the endpoint
      // live unless it waits for the first's lock.
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      let reached!: () => void;
      const holding = new Promise<void>(resolve => (reached = resolve));
      const owner = WebhookEndpointService.prototype as unknown as {
        cancelQueuedDeliveries: (...args: unknown[]) => Promise<unknown>;
      };
      const cancel = owner.cancelQueuedDeliveries;
      let first = true;
      const spy = vi
        .spyOn(owner, "cancelQueuedDeliveries")
        .mockImplementation(async function (this: unknown, ...args) {
          if (first) {
            first = false;
            reached();
            await released;
          }
          return cancel.apply(this, args);
        });
      try {
        const firstDeletion = endpoints.deleteEndpoint(endpoint.id, person);
        await holding;
        const secondDeletion = endpoints
          .deleteEndpoint(endpoint.id, person)
          .catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 1500));
        release();
        await Promise.all([firstDeletion, secondDeletion]);
      } finally {
        release();
        spy.mockRestore();
      }
      const rows = await i.t.adapter.select<Record<string, unknown>>(
        "activity_log",
        {
          where: {
            and: [
              { column: "collection", op: "=", value: "webhooks" },
              { column: "action", op: "=", value: "delete" },
            ],
          },
        }
      );
      expect(rows).toHaveLength(1);
    });

    it("locks the invited account before it claims the invite", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const invited = await services.users.createLocalUser({
        email: "taker@example.com",
        name: "Taker",
      });
      const token = String(
        new URL(String(invited.invite?.link), SITE).searchParams.get("token")
      );
      const { userInviteTokens } = getDialectTables();
      // Another request uses the invite just before the account's lock.
      // Claimed after that lock, the invite is found used and refused;
      // claimed before it, the other request would wait on the claim, or on
      // SQLite land inside it, and the acceptance would go through.
      commitsBeforeLockOn(i.t, "users", db =>
        db
          .update(userInviteTokens)
          .set({ usedAt: new Date() })
          .where(eq(userInviteTokens.userId, String(invited.id)))
      );
      await expect(
        services.auth.acceptInvite(token, "Str0ng-P@ssw0rd!")
      ).rejects.toThrow();
    }, 15_000);

    it("locks the person saving before the rows each settings save writes", async () => {
      const i = await boot(dialect);
      const caller = {
        userId: i.admin,
        actor: { type: "user" as const, id: i.admin },
      };

      // A plugin's settings: the person, then the owner row the store claims.
      locks.tables = [];
      await runWithRequestCaller(caller, () =>
        dispatchPluginSettings(
          { adapter: i.t.adapter } as unknown as ServiceContainer,
          { plugins: [settingsPlugin] } as never,
          "updatePluginSettings",
          { plugin: settingsPlugin.name },
          { apiKey: "changed" }
        )
      );
      expect(at("existence-check", "users")).toBeGreaterThanOrEqual(0);
      expect(at("insert", "nextly_plugin_settings")).toBeGreaterThan(
        at("existence-check", "users")
      );

      // The site's settings: the person, then the settings row.
      locks.tables = [];
      expect(
        (
          await rest({ session: i.admin }, "PATCH", ["general-settings"], {
            applicationName: "Acme",
          })
        ).status
      ).toBe(200);
      expect(at("existence-check", "users")).toBeGreaterThanOrEqual(0);
      expect(at("exclusive", "site_settings")).toBeGreaterThan(
        at("existence-check", "users")
      );

      // A webhook's update and deletion: the person, then the endpoint's row.
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const person = { type: "user" as const, id: i.admin };
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        i.admin,
        person
      );
      for (const change of [
        () => endpoints.updateEndpoint(endpoint.id, { name: "Sales" }, person),
        () => endpoints.deleteEndpoint(endpoint.id, person),
      ]) {
        locks.tables = [];
        await stepsDuring(i.t, change);
        expect(at("existence-check", "users")).toBeGreaterThanOrEqual(0);
        expect(at("for-update", "nextly_webhooks")).toBeGreaterThan(
          at("existence-check", "users")
        );
      }
    });

    it("takes no account lock when the site switches a webhook off, only the endpoint's row", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        null
      );
      // Failing for a day, five times in a row: the next failure for good
      // switches it off.
      const since = new Date(Date.now() - 25 * 60 * 60 * 1000);
      since.setMilliseconds(0);
      await i.t.adapter.update(
        "nextly_webhooks",
        { failure_count: 5, failing_since: since },
        { and: [{ column: "id", op: "=", value: endpoint.id }] }
      );
      locks.tables = [];
      await stepsDuring(i.t, () =>
        i.t.adapter.transaction(async tx => {
          await recordFailureForGood(tx as never, endpoint.id, new Date(), {
            problem: "exhausted",
            status: 503,
          });
        })
      );
      // The switch-off happened, and was recorded as the System.
      const rows = await i.t.adapter.select<Record<string, unknown>>(
        "activity_log",
        {
          where: {
            and: [
              { column: "collection", op: "=", value: "webhooks" },
              { column: "actorType", op: "=", value: "system" },
            ],
          },
        }
      );
      expect(rows).toHaveLength(1);
      // Under the endpoint's lock alone: no person's account was locked.
      expect(at("for-update", "nextly_webhooks")).toBeGreaterThanOrEqual(0);
      expect(locks.tables.filter(lock => lock.table === "users")).toEqual([]);
    });

    it("locks the two accounts of an edit in one order, whichever edits which", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const asPerson = {
        userId: i.person,
        actor: { type: "user" as const, id: i.person },
      };
      /** The accounts an edit locked, in the order it locked them. */
      const accountsLocked = () =>
        locks.tables
          .filter(lock => lock.table === "users")
          .map(lock => String(lock.params?.[0]))
          .filter((id, at, all) => all.indexOf(id) === at);

      // The admin renames the person, and the person renames the admin.
      locks.tables = [];
      await services.users.updateUser(i.person, { name: "By Admin" }, i.by);
      const adminEditing = accountsLocked();
      locks.tables = [];
      await services.users.updateUser(i.admin, { name: "By Person" }, asPerson);
      const personEditing = accountsLocked();

      // Each locks both, and in the same order: ascending id.
      const ascending = [i.admin, i.person].sort();
      expect(adminEditing).toEqual(ascending);
      expect(personEditing).toEqual(ascending);
    });
  }
);
