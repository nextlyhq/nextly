/**
 * A role given to or taken from a person is recorded in the security log, in
 * the same transaction as the change.
 *
 * Each door that changes a person's roles is tried: one role at a time through
 * REST (`POST` and `DELETE /api/users/:id/roles`), as a person and as an API
 * key; the dispatcher called by server code with no request; the user form's
 * `PATCH /api/users/:id` with `roles`; and the Direct API's `users.update`.
 * Each row names who did it, the person, the role, and the expiry where one is
 * set. A change rolled back leaves no row, whoever made it, and a change that
 * changes nothing writes none.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import { Nextly } from "../../../direct-api/nextly";
import { ServiceDispatcher } from "../../../dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";

import {
  makeRole,
  makeUser,
  rest,
  rolledBack,
  securityRows,
  type SecurityRow,
} from "./security-rows-fixture";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

const ROLE_KINDS = ["role-assigned", "role-revoked"] as const;

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

interface RawDb {
  select: (fields: unknown) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Array<Record<string, unknown>>>;
    };
  };
}

interface Direct {
  users: {
    update: (a: {
      id: string;
      data: Record<string, unknown>;
      user?: { id: string } | undefined;
      actor?: { actorType: "apiKey"; permissions: string[] };
      overrideAccess: boolean;
    }) => Promise<unknown>;
  };
}

function raw(): RawDb {
  return handle!.adapter.getDrizzle() as unknown as RawDb;
}

function direct(): Direct {
  return handle!.nextly as unknown as Direct;
}

/** Who exists in each case. */
interface Install {
  /** The install's first account, a super-admin. */
  admin: string;
  /** The person whose roles change. */
  person: string;
  /** A plain role, held by nobody. */
  role: string;
  /** A second plain role, held by nobody. */
  otherRole: string;
}

async function boot(dialect: TestDialect): Promise<Install> {
  handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  // The install's first account is made super-admin by its creation.
  const admin = await makeUser(handle, "admin@example.com");
  const person = await makeUser(handle, "person@example.com");
  return {
    admin,
    person,
    role: await makeRole(handle, "desk-editor"),
    otherRole: await makeRole(handle, "desk-reviewer"),
  };
}

/** Whether `userId` has an assignment row for `roleId`. */
async function holds(userId: string, roleId: string): Promise<boolean> {
  const { userRoles } = getDialectTables();
  const rows = await raw()
    .select({ id: userRoles.id })
    .from(userRoles)
    .where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, roleId)));
  return rows.length > 0;
}

function roleRows(): Promise<SecurityRow[]> {
  return securityRows(handle!, ROLE_KINDS);
}

/** The parts of a row the criteria name, for one comparison. */
function named(row: SecurityRow) {
  return {
    kind: row.kind,
    actorKind: row.actorKind,
    actorUserId: row.actorUserId,
    targetUserId: row.targetUserId,
    metadata: row.metadata,
  };
}

describe.each(getConfiguredTestDialects())(
  "role changes are recorded in the security log (%s)",
  dialect => {
    it("records a role given and taken through REST by a person, with the expiry", async () => {
      const i = await boot(dialect);
      const expiresAt = "2031-01-02T03:04:05.000Z";

      const given = await rest(
        { session: i.admin },
        "POST",
        ["users", i.person, "roles"],
        { roleId: i.role, expiresAt }
      );
      expect(given.status, await given.clone().text()).toBe(200);
      const taken = await rest({ session: i.admin }, "DELETE", [
        "users",
        i.person,
        "roles",
        i.role,
      ]);
      expect(taken.status, await taken.clone().text()).toBe(200);

      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor", expiresAt },
        },
        {
          kind: "role-revoked",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
      ]);
    });

    it("names an API key by its maker, with the key's id", async () => {
      const i = await boot(dialect);
      const apiKeys = handle!.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string; meta: { id: string } }>;
      };
      const { key, meta } = await apiKeys.createApiKey(i.admin, {
        name: "automation",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });

      const given = await rest({ key }, "POST", ["users", i.person, "roles"], {
        roleId: i.role,
      });
      expect(given.status, await given.clone().text()).toBe(200);

      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          actorKind: "apiKey",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor", apiKeyId: meta.id },
        },
      ]);
    });

    it("records a change server code dispatches with no request as core's", async () => {
      const i = await boot(dialect);

      const result = await new ServiceDispatcher().dispatch({
        service: "rbac",
        operation: "update",
        method: "assignRoleToUser",
        params: { userId: i.person },
        body: { roleId: i.role },
      });
      expect(result.success, JSON.stringify(result.error)).toBe(true);

      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          actorKind: "core",
          actorUserId: null,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
      ]);
    });

    it("records each role the user form gives or takes, and nothing for an unchanged set", async () => {
      const i = await boot(dialect);
      const send = async (roles: string[], status: number) => {
        const res = await rest(
          { session: i.admin },
          "PATCH",
          ["users", i.person],
          { roles }
        );
        expect(res.status, await res.clone().text()).toBe(status);
      };

      await send([i.role], 200);
      // The same set again is no change, which the update refuses as one.
      await send([i.role], 400);
      await send([i.otherRole], 200);

      const by = { actorKind: "staff", actorUserId: i.admin };
      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          ...by,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
        {
          kind: "role-assigned",
          ...by,
          targetUserId: i.person,
          metadata: { roleId: i.otherRole, role: "desk-reviewer" },
        },
        {
          kind: "role-revoked",
          ...by,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
      ]);
    });

    it("records the roles the Direct API's users.update gives and takes, naming its user", async () => {
      const i = await boot(dialect);

      await direct().users.update({
        id: i.person,
        data: { roles: [i.role] },
        user: { id: i.admin },
        overrideAccess: true,
      });
      await direct().users.update({
        id: i.person,
        data: { roles: [i.otherRole] },
        overrideAccess: true,
      });

      // No user given the second time: trusted server code.
      const core = { actorKind: "core", actorUserId: null };
      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
        {
          kind: "role-assigned",
          ...core,
          targetUserId: i.person,
          metadata: { roleId: i.otherRole, role: "desk-reviewer" },
        },
        {
          kind: "role-revoked",
          ...core,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
      ]);
    });

    // Who a Direct API call is recorded as made by is who it is authorized
    // as: the call's user over the instance's, read as a checked call reads
    // them.
    it("names the instance's default user on a Direct API users.update that names none", async () => {
      const i = await boot(dialect);
      const asAdmin = new Nextly({
        user: { id: i.admin },
      }) as unknown as Direct;

      // Checked: judged as the instance's user, and named as them.
      await asAdmin.users.update({
        id: i.person,
        data: { roles: [i.role] },
        overrideAccess: false,
      });

      expect(
        (await roleRows()).map(row => [
          row.kind,
          row.actorKind,
          row.actorUserId,
        ])
      ).toEqual([["role-assigned", "staff", i.admin]]);
    });

    it("names the instance's key scope on a Direct API users.update that names neither user nor key", async () => {
      const i = await boot(dialect);
      const asAdminKey = new Nextly({
        user: { id: i.admin },
        actor: {
          actorType: "apiKey",
          permissions: ["read-users", "update-users"],
          grants: grantsNamed(["read-users", "update-users"]),
        },
      }) as unknown as Direct;

      // Checked, judged on the instance's key scope; then trusted.
      await asAdminKey.users.update({
        id: i.person,
        data: { roles: [i.role] },
        overrideAccess: false,
      });
      await asAdminKey.users.update({
        id: i.person,
        data: { roles: [i.role, i.otherRole] },
        overrideAccess: true,
      });

      // The key, by the instance's user as its maker, with no key id.
      expect(
        (await roleRows()).map(row => [
          row.kind,
          row.actorKind,
          row.actorUserId,
        ])
      ).toEqual([
        ["role-assigned", "apiKey", i.admin],
        ["role-assigned", "apiKey", i.admin],
      ]);
    });

    it("names a Direct API users.update's own user over the instance's key, as a person", async () => {
      const i = await boot(dialect);
      const other = await makeUser(handle!, "other@example.com");
      const asAdminKey = new Nextly({
        user: { id: i.admin },
        actor: {
          actorType: "apiKey",
          permissions: ["update-users"],
          grants: grantsNamed(["update-users"]),
        },
      }) as unknown as Direct;

      // A user named without a key drops the instance's key scope.
      await asAdminKey.users.update({
        id: i.person,
        data: { roles: [i.role] },
        user: { id: other },
        overrideAccess: true,
      });

      expect(
        (await roleRows()).map(row => [
          row.kind,
          row.actorKind,
          row.actorUserId,
        ])
      ).toEqual([["role-assigned", "staff", other]]);
    });

    it("records a Direct API users.update that clears the instance's user as core", async () => {
      const i = await boot(dialect);
      const asAdmin = new Nextly({
        user: { id: i.admin },
      }) as unknown as Direct;

      await asAdmin.users.update({
        id: i.person,
        data: { roles: [i.role] },
        user: undefined,
        overrideAccess: true,
      });

      expect(
        (await roleRows()).map(row => [
          row.kind,
          row.actorKind,
          row.actorUserId,
        ])
      ).toEqual([["role-assigned", "core", null]]);
    });

    it("names a key scope on the Direct API's users.update as the key, checked or trusted", async () => {
      const i = await boot(dialect);
      const keyScope = {
        actorType: "apiKey" as const,
        permissions: ["read-users", "update-users"],
        grants: grantsNamed(["read-users", "update-users"]),
      };

      // Checked: judged on the key's scope.
      await direct().users.update({
        id: i.person,
        data: { roles: [i.role] },
        user: { id: i.admin },
        actor: keyScope,
        overrideAccess: false,
      });
      // Trusted, as server code acting for the key.
      await direct().users.update({
        id: i.person,
        data: { roles: [i.otherRole] },
        user: { id: i.admin },
        actor: keyScope,
        overrideAccess: true,
      });

      // The scope carries no key id, so the rows name none.
      const asKey = { actorKind: "apiKey", actorUserId: i.admin };
      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          ...asKey,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
        {
          kind: "role-assigned",
          ...asKey,
          targetUserId: i.person,
          metadata: { roleId: i.otherRole, role: "desk-reviewer" },
        },
        {
          kind: "role-revoked",
          ...asKey,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor" },
        },
      ]);
    });

    it("leaves no row for a change rolled back, whoever made it", async () => {
      const i = await boot(dialect);
      const userRoles = new ServiceContainer(handle!.adapter).userRoles;
      const person = {
        userId: i.admin,
        actor: { type: "user" as const, id: i.admin },
      };

      await rolledBack(handle!, () =>
        userRoles.assignRoleToUser(i.person, i.role, { by: person })
      );
      // Trusted server code names no account, the case whose row would
      // otherwise be written on a connection of its own.
      await rolledBack(handle!, () =>
        userRoles.assignRoleToUser(i.person, i.role)
      );

      expect(await holds(i.person, i.role)).toBe(false);
      expect(await roleRows()).toEqual([]);

      // The control: the same change, committed, is recorded.
      await userRoles.assignRoleToUser(i.person, i.role);
      expect(await holds(i.person, i.role)).toBe(true);
      expect((await roleRows()).map(row => row.kind)).toEqual([
        "role-assigned",
      ]);
    });

    it("leaves no row for a removal rolled back", async () => {
      const i = await boot(dialect);
      const userRoles = new ServiceContainer(handle!.adapter).userRoles;
      await userRoles.assignRoleToUser(i.person, i.role);

      await rolledBack(handle!, () =>
        userRoles.unassignRoleFromUser(i.person, i.role)
      );

      expect(await holds(i.person, i.role)).toBe(true);
      expect((await roleRows()).map(row => row.kind)).toEqual([
        "role-assigned",
      ]);
    });

    it("records no revocation for an assignment that had already lapsed", async () => {
      const i = await boot(dialect);
      const { userRoles: table } = getDialectTables();
      await (
        handle!.adapter.getDrizzle() as unknown as {
          insert: (t: unknown) => { values: (r: unknown) => Promise<unknown> };
        }
      )
        .insert(table)
        .values({
          id: "lapsed-assignment",
          userId: i.person,
          roleId: i.role,
          expiresAt: new Date("2001-01-01T00:00:00Z"),
          createdAt: new Date("2000-01-01T00:00:00Z"),
        });
      const userRoles = new ServiceContainer(handle!.adapter).userRoles;

      const removed = await userRoles.unassignRoleFromUser(i.person, i.role);

      expect(removed.success).toBe(true);
      expect(await holds(i.person, i.role)).toBe(false);
      expect(await roleRows()).toEqual([]);
    });

    it("names an API key by its maker on the user form's role changes", async () => {
      const i = await boot(dialect);
      const apiKeys = handle!.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string; meta: { id: string } }>;
      };
      const { key, meta } = await apiKeys.createApiKey(i.admin, {
        name: "automation",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });

      const res = await rest({ key }, "PATCH", ["users", i.person], {
        roles: [i.role],
      });
      expect(res.status, await res.clone().text()).toBe(200);

      expect((await roleRows()).map(named)).toEqual([
        {
          kind: "role-assigned",
          actorKind: "apiKey",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { roleId: i.role, role: "desk-editor", apiKeyId: meta.id },
        },
      ]);
    });

    it("writes no row for a role already held", async () => {
      const i = await boot(dialect);
      const userRoles = new ServiceContainer(handle!.adapter).userRoles;
      await userRoles.assignRoleToUser(i.person, i.role);

      const again = await userRoles.assignRoleToUser(i.person, i.role);

      expect(again.statusCode).toBe(409);
      expect(await roleRows()).toHaveLength(1);
    });
  }
);
