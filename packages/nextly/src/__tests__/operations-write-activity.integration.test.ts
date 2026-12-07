/**
 * Every operation that changes the site's state writes a row saying so.
 *
 * Two populations, each read from the structure that defines it, never from
 * a list kept here:
 *
 * - the one operation list (`CORE_OPERATIONS`): every operation whose level,
 *   or a level it raises to, is `draft` or above;
 * - the operations the REST dispatcher serves for people, roles and their
 *   access, and a plugin's settings, read from the method maps it dispatches
 *   on (`*_METHOD_NAMES`).
 *
 * Every member must be in {@link LEDGER}, and every ledger entry must be a
 * member: a new operation fails here until it says what it records, and an
 * entry for one that is gone fails too. An entry that records or reads is run
 * against a fixture site by the probe (`helpers/operation-records-probe`),
 * which compares every table before and after: one that changed a table must
 * have written a row of what it declares, and one declared to read must have
 * changed nothing. An entry exempt or pending says why, in words.
 *
 * The probe's own controls run first, on operations planted for it: one that
 * changes a table and writes nothing must be reported by name, one that
 * records must not, and one that changes nothing must be reported as inert
 * rather than pass.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { runWithRequestCaller } from "../auth/caller-scope";
import { appPasswordDigester } from "../di/password-digester";
import { ServiceDispatcher } from "../dispatcher";
import {
  AUTH_METHOD_NAMES,
  IDENTITY_METHOD_NAMES,
  RBAC_METHOD_NAMES,
} from "../dispatcher/handlers/auth-dispatcher";
import { dispatchPluginSettings } from "../dispatcher/handlers/plugin-settings-dispatcher";
import { USER_METHOD_NAMES } from "../dispatcher/handlers/user-dispatcher";
import { USER_FIELDS_METHOD_NAMES } from "../dispatcher/handlers/user-field-dispatcher";
import { recordSettingsActivity } from "../domains/audit/record-settings-activity";
import { CORE_OPERATIONS } from "../operations/core";
import type { OperationDefinition, RiskLevel } from "../operations/definition";
import { levelRank } from "../operations/levels";
import { definePlugin } from "../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";
import type { ServiceContainer } from "../services";
import type { ServiceType } from "../dispatcher/types";

import {
  probeOperations,
  type Declared,
  type ProbedOperation,
} from "./helpers/operation-records-probe";
import {
  makeRole,
  makeUser,
} from "../domains/audit/__tests__/security-rows-fixture";

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

const PASSWORD = "Str0ng-P@ssw0rd!";
const PLUGIN = "acme-settings";

/** The fixture site every runner acts on. */
interface Site {
  t: TestNextly;
  admin: string;
  person: string;
  /** An account a runner deletes. */
  doomed: string;
  role: string;
  otherRole: string;
  read: string;
  update: string;
}

/** What one operation does, as this check holds it to. */
type Entry =
  | (Declared & { readonly run: (site: Site) => Promise<void> })
  | { readonly exempt: string }
  | { readonly pending: string };

/** Dispatch one method as the admin's request, as REST dispatches it. */
async function dispatch(
  site: Site,
  service: ServiceType,
  method: string,
  params: Record<string, string> = {},
  body?: unknown
): Promise<void> {
  await runWithRequestCaller(
    { userId: site.admin, actor: { type: "user", id: site.admin } },
    async () => {
      const result = await new ServiceDispatcher().dispatch({
        service,
        operation: "update",
        method,
        params,
        body,
      });
      if (!result.success) {
        throw new Error(
          `${service}.${method} answered ${result.status}: ${String(result.error?.message ?? result.message)}`
        );
      }
    }
  );
}

const reads = (
  service: ServiceType,
  method: string,
  params: (site: Site) => Record<string, string> = () => ({}),
  body?: (site: Site) => unknown
): Entry => ({
  reads: true,
  run: site => dispatch(site, service, method, params(site), body?.(site)),
});

const records = (
  rows: readonly string[],
  service: ServiceType,
  method: string,
  params: (site: Site) => Record<string, string> = () => ({}),
  body?: (site: Site) => unknown
): Entry => ({
  records: rows,
  run: site => dispatch(site, service, method, params(site), body?.(site)),
});

/** No transport reaches the auth method map: no REST route, Direct API call or operation names its service. */
const NO_DOOR =
  "No door reaches it: the route parser maps no request to the `auth` service, so only server code calling the dispatcher itself does, as the site's own work. A person's sign-up, password change, reset and verification go through the auth router, whose handlers record them.";

/**
 * What each operation records, keyed `<service>.<method>`, or why it is
 * exempt or pending. Runners act on the fixture site in this order.
 */
const LEDGER: Record<string, Entry> = {
  // A person's account.
  "users.listUsers": reads("users", "listUsers"),
  "users.getUserById": reads("users", "getUserById", s => ({
    userId: s.person,
  })),
  "users.getCurrentUser": reads("users", "getCurrentUser", s => ({
    userId: s.admin,
  })),
  "users.findByEmail": reads("users", "findByEmail", () => ({
    email: "person@example.com",
  })),
  "users.hasPassword": reads("users", "hasPassword", s => ({
    userId: s.person,
  })),
  "users.getUserPasswordHashById": reads(
    "users",
    "getUserPasswordHashById",
    s => ({ userId: s.person })
  ),
  "users.getCurrentUserPermissions": reads(
    "users",
    "getCurrentUserPermissions",
    s => ({ userId: s.admin })
  ),
  "users.getCurrentUserCapabilities": reads(
    "users",
    "getCurrentUserCapabilities",
    s => ({ userId: s.admin })
  ),
  "users.createLocalUser": records(
    ["user-created"],
    "users",
    "createLocalUser",
    () => ({}),
    () => ({ email: "made@example.com", name: "Made", password: PASSWORD })
  ),
  "users.updateUser": records(
    ["user-updated"],
    "users",
    "updateUser",
    s => ({ userId: s.person }),
    () => ({ name: "Person Renamed" })
  ),
  "users.updateCurrentUser": records(
    ["user-updated"],
    "users",
    "updateCurrentUser",
    s => ({ userId: s.admin }),
    () => ({ name: "Admin Renamed" })
  ),
  "users.updatePasswordHash": {
    records: ["password-changed"],
    run: async site =>
      dispatch(
        site,
        "users",
        "updatePasswordHash",
        { userId: site.person },
        { passwordHash: await appPasswordDigester().hash(`${PASSWORD}-x`) }
      ),
  },
  "users.deleteUser": records(["user-deleted"], "users", "deleteUser", s => ({
    userId: s.doomed,
  })),

  // Roles and what they grant.
  "rbac.listRoles": reads("rbac", "listRoles"),
  "rbac.getRoleById": reads("rbac", "getRoleById", s => ({ roleId: s.role })),
  "rbac.getRoleByName": reads("rbac", "getRoleByName", () => ({
    name: "desk-editor",
  })),
  "rbac.listPermissions": reads("rbac", "listPermissions"),
  "rbac.getPermissionById": reads("rbac", "getPermissionById", s => ({
    permissionId: s.read,
  })),
  "rbac.listRolePermissions": reads("rbac", "listRolePermissions", s => ({
    roleId: s.role,
  })),
  "rbac.listUserRoles": reads("rbac", "listUserRoles", s => ({
    userId: s.person,
  })),
  "rbac.listUserRoleNames": reads("rbac", "listUserRoleNames", s => ({
    userId: s.person,
  })),
  "rbac.listAncestorRoles": reads("rbac", "listAncestorRoles", s => ({
    roleId: s.role,
  })),
  "rbac.listDescendantRoles": reads("rbac", "listDescendantRoles", s => ({
    roleId: s.role,
  })),
  "rbac.createRole": records(
    ["role-created"],
    "rbac",
    "createRole",
    () => ({}),
    s => ({ name: "Desk lead", slug: "desk-lead", permissionIds: [s.read] })
  ),
  "rbac.updateRole": records(
    ["role-updated"],
    "rbac",
    "updateRole",
    s => ({ roleId: s.otherRole }),
    () => ({ description: "Reviews the desk" })
  ),
  "rbac.setRolePermissions": records(
    ["role-permissions-changed"],
    "rbac",
    "setRolePermissions",
    s => ({ roleId: s.role }),
    s => ({ permissionIds: [s.read] })
  ),
  "rbac.addPermissionToRole": records(
    ["role-permissions-changed"],
    "rbac",
    "addPermissionToRole",
    s => ({ roleId: s.role }),
    () => ({ action: "update", resource: "widgets" })
  ),
  "rbac.removePermissionFromRole": records(
    ["role-permissions-changed"],
    "rbac",
    "removePermissionFromRole",
    s => ({ roleId: s.role, permissionId: s.update })
  ),
  "rbac.addRoleInheritance": records(
    ["role-updated"],
    "rbac",
    "addRoleInheritance",
    s => ({ parentRoleId: s.role }),
    s => ({ childRoleId: s.otherRole })
  ),
  "rbac.removeRoleInheritance": records(
    ["role-updated"],
    "rbac",
    "removeRoleInheritance",
    s => ({ parentRoleId: s.role, childRoleId: s.otherRole })
  ),
  "rbac.assignRoleToUser": records(
    ["role-assigned"],
    "rbac",
    "assignRoleToUser",
    s => ({ userId: s.person }),
    s => ({ roleId: s.role })
  ),
  "rbac.unassignRoleFromUser": records(
    ["role-revoked"],
    "rbac",
    "unassignRoleFromUser",
    s => ({ userId: s.person, roleId: s.role })
  ),
  "rbac.deleteRole": records(["role-deleted"], "rbac", "deleteRole", s => ({
    roleId: s.otherRole,
  })),
  "rbac.ensurePermission": {
    pending:
      "A permission's own definition made, edited or deleted through the API is not recorded yet; permissions are declared in code and seeded, and these doors follow in their own change with a kind of their own.",
  },
  "rbac.updatePermission": {
    pending: "As `rbac.ensurePermission`: a permission's definition edited.",
  },
  "rbac.deletePermission": {
    pending: "As `rbac.ensurePermission`: a permission's definition deleted.",
  },
  "rbac.deletePermissionById": {
    pending: "As `rbac.ensurePermission`: a permission's definition deleted.",
  },

  // A person's external identities.
  "identities.listUserIdentities": reads(
    "identities",
    "listUserIdentities",
    s => ({ userId: s.person })
  ),
  "identities.unlinkUserIdentity": {
    pending:
      "An external identity unlinked from an account is not recorded yet; it follows with the identity rows, in a change of its own.",
  },

  // The auth method map, which no door reaches.
  "auth.registerUser": { exempt: NO_DOOR },
  "auth.verifyCredentials": { exempt: NO_DOOR },
  "auth.changePassword": { exempt: NO_DOOR },
  "auth.generatePasswordResetToken": { exempt: NO_DOOR },
  "auth.resetPasswordWithToken": { exempt: NO_DOOR },
  "auth.generateEmailVerificationToken": { exempt: NO_DOOR },
  "auth.verifyEmail": { exempt: NO_DOOR },
  "auth.cleanupExpiredTokens": { exempt: NO_DOOR },

  // The user fields, a settings area of their own.
  "userFields.listUserFields": { exempt: "A read." },
  "userFields.getField": { exempt: "A read." },
  "userFields.createField": {
    pending:
      "User fields are a settings area whose rows follow in a change of their own, with the languages settings: the actor is not yet passed through their doors.",
  },
  "userFields.updateField": { pending: "As `userFields.createField`." },
  "userFields.deleteField": { pending: "As `userFields.createField`." },
  "userFields.reorderFields": { pending: "As `userFields.createField`." },

  // A plugin's settings, saved by a person through the plugin settings route.
  "pluginSettings.updatePluginSettings": {
    records: ["settings"],
    run: async site =>
      runWithRequestCaller(
        { userId: site.admin, actor: { type: "user", id: site.admin } },
        async () => {
          await dispatchPluginSettings(
            { adapter: site.t.adapter } as unknown as ServiceContainer,
            { plugins: [settingsPlugin] } as never,
            "updatePluginSettings",
            { plugin: PLUGIN },
            { apiKey: "changed" }
          );
        }
      ),
  },
  "pluginSettings.getPluginSettings": {
    reads: true,
    run: async site => {
      await dispatchPluginSettings(
        { adapter: site.t.adapter } as unknown as ServiceContainer,
        { plugins: [settingsPlugin] } as never,
        "getPluginSettings",
        { plugin: PLUGIN },
        undefined
      );
    },
  },
};

/** A plugin with settings, for the plugin settings route to save. */
const settingsPlugin = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { settings: z.object({ apiKey: z.string().default("") }) },
});

/**
 * The methods of the plugin settings route, which branches on them rather
 * than dispatching from a map: named here as the route names them, so the
 * check holds the two it serves.
 */
const PLUGIN_SETTINGS_METHODS = ["getPluginSettings", "updatePluginSettings"];

/** The dispatched operations, read from the maps they are dispatched from. */
function dispatchedOperations(): string[] {
  const of = (service: string, names: readonly string[]) =>
    names.map(name => `${service}.${name}`);
  return [
    ...of("users", USER_METHOD_NAMES),
    ...of("rbac", RBAC_METHOD_NAMES),
    ...of("auth", AUTH_METHOD_NAMES),
    ...of("identities", IDENTITY_METHOD_NAMES),
    ...of("userFields", USER_FIELDS_METHOD_NAMES),
    ...of("pluginSettings", PLUGIN_SETTINGS_METHODS),
  ].sort();
}

/**
 * The operations on `list` that can change state: their own level, or one a
 * case raises them to, is `draft` or above. Read from the levels' order.
 */
function writingOperations(
  list: readonly Pick<OperationDefinition, "id" | "level" | "raise">[]
): string[] {
  const writes = (level: RiskLevel) => levelRank(level) >= levelRank("draft");
  return list
    .filter(
      op => writes(op.level) || (op.raise ?? []).some(r => writes(r.level))
    )
    .map(op => op.id)
    .sort();
}

/** What the ledger lacks of `population`, and what it holds beyond it. */
function membership(population: readonly string[], ledger: readonly string[]) {
  return {
    missing: population.filter(name => !ledger.includes(name)),
    extra: ledger.filter(name => !population.includes(name)),
  };
}

async function boot(dialect: TestDialect): Promise<Site> {
  const t = await createTestNextly(
    dialect === "sqlite"
      ? { plugins: [settingsPlugin] }
      : { dialect, plugins: [settingsPlugin] }
  );
  handle = t;
  const admin = await makeUser(t, "admin@example.com");
  const person = await makeUser(t, "person@example.com");
  const doomed = await makeUser(t, "doomed@example.com");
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
    doomed,
    role: await makeRole(t, "desk-editor"),
    otherRole: await makeRole(t, "desk-reviewer"),
    read: await permission("read"),
    update: await permission("update"),
  };
}

describe("the populations the check reads", () => {
  it("holds every dispatched operation in the ledger, and nothing else", () => {
    const population = dispatchedOperations();
    // The population was read: each map gave its methods.
    expect(population).toContain("rbac.setRolePermissions");
    expect(population).toContain("users.updateUser");
    expect(membership(population, Object.keys(LEDGER))).toEqual({
      missing: [],
      extra: [],
    });
  });

  it("finds a method added to a map that the ledger does not name", () => {
    const planted = [...dispatchedOperations(), "rbac.renameEveryRole"].sort();
    expect(membership(planted, Object.keys(LEDGER)).missing).toEqual([
      "rbac.renameEveryRole",
    ]);
  });

  it("holds every operation on the one list that can change state in the ledger", () => {
    const writing = writingOperations(CORE_OPERATIONS);
    expect(membership(writing, Object.keys(LEDGER)).missing).toEqual([]);
  });

  it("selects the list's operations by level, a raised one included", () => {
    const raise = (level: RiskLevel) =>
      [{ when: "w", level, applies: () => true }] as never;
    expect(
      writingOperations([
        { id: "fixture.read", level: "read" },
        { id: "fixture.raised", level: "read", raise: raise("change") },
        { id: "fixture.draft", level: "draft" },
        { id: "fixture.critical", level: "critical" },
      ])
    ).toEqual(["fixture.critical", "fixture.draft", "fixture.raised"]);
  });
});

describe.each(getConfiguredTestDialects())(
  "every operation that changes state records it (%s)",
  dialect => {
    it("reports an operation planted to change a table without a row, and passes one that records", async () => {
      const site = await boot(dialect);
      const rename = (name: string) => () =>
        site.t.adapter
          .update(
            "roles",
            { name },
            { and: [{ column: "id", op: "=", value: site.role }] }
          )
          .then(() => undefined);
      const { observations, findings } = await probeOperations(site.t, [
        {
          name: "planted.silent",
          declared: { records: ["role-updated"] },
          run: rename("Silent"),
        },
        {
          name: "planted.recorded",
          declared: { records: ["settings"] },
          run: async () => {
            await rename("Recorded")();
            await recordSettingsActivity({
              action: "update",
              collection: "settings",
              entityId: "planted",
              entityTitle: "Planted",
              changedFields: ["name"],
              actor: { type: "user", id: site.admin },
              required: true,
            });
          },
        },
        {
          name: "planted.nothing",
          declared: { records: ["role-updated"] },
          run: async () => {},
        },
        {
          name: "planted.read-that-writes",
          declared: { reads: true },
          run: rename("Written"),
        },
      ]);
      // Each planted operation was run and read.
      expect(observations.map(o => o.name)).toEqual([
        "planted.silent",
        "planted.recorded",
        "planted.nothing",
        "planted.read-that-writes",
      ]);
      expect(findings.map(f => [f.name, f.verdict, f.changedTables])).toEqual([
        ["planted.silent", "unrecorded", ["roles"]],
        ["planted.nothing", "inert", []],
        ["planted.read-that-writes", "wrote", ["roles"]],
      ]);
    });

    it("finds a row for every operation that changed state, and no change from any read", async () => {
      const site = await boot(dialect);
      const ran: ProbedOperation[] = Object.entries(LEDGER).flatMap(
        ([name, entry]) =>
          "run" in entry
            ? [{ name, declared: entry, run: () => entry.run(site) }]
            : []
      );
      const { observations, findings } = await probeOperations(site.t, ran);
      // Every runnable entry was run and read, in full.
      expect(observations.map(o => o.name)).toEqual(ran.map(op => op.name));
      expect(findings).toEqual([]);
      // Every exemption and every pending entry says why.
      for (const entry of Object.values(LEDGER)) {
        if ("exempt" in entry) expect(entry.exempt.length).toBeGreaterThan(0);
        if ("pending" in entry) expect(entry.pending.length).toBeGreaterThan(0);
      }
    });
  }
);
