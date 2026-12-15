/**
 * Every change of state to people, roles, webhooks and settings is recorded,
 * in the same transaction as the change.
 *
 * One case per kind, each through the door a person uses (REST, as the admin
 * sends it) or the service that door reaches where the harness has no door
 * (a provider's first sign-in, an invitation taken up, the site switching a
 * webhook off). Each row names who did it and what, by id, slug and field
 * NAME, never a value; reads as the Type its kind declares; and is absent
 * where the change was rolled back or moved nothing.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { recordFailureForGood } from "../../webhooks/failure-run";
import type { WebhookEndpointService } from "../../webhooks/services/webhook-endpoint-service";
import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import {
  resolveActivityViewer,
  visibleActivityRows,
  type ActivityLogRow,
} from "../activity-log-access";
import { activityRowKindReading, auditKindReading } from "../kind-readings";

import { readerOf, session } from "./activity-log-viewers";
import {
  makeRole,
  makeUser,
  rest,
  rolledBack,
  securityRows,
  type SecurityRow,
} from "./security-rows-fixture";

/** An origin to read a path-only invite link against: the site has no address set. */
const SITE = "http://site.invalid";

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

const PASSWORD = "Str0ng-P@ssw0rd!";

/** Who and what each case acts on. */
interface Install {
  t: TestNextly;
  /** The install's first account, a super-admin. */
  admin: string;
  /** A second account, changed by the admin. */
  person: string;
  /** Two plain roles, held by nobody. */
  role: string;
  otherRole: string;
  /** Two permissions, by id, with the slugs the rows name them by. */
  read: string;
  update: string;
}

async function boot(dialect: TestDialect): Promise<Install> {
  const t = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  handle = t;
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
    otherRole: await makeRole(t, "desk-reviewer"),
    read: await permission("read"),
    update: await permission("update"),
  };
}

/** The rows of `kinds`, written since `before` was read. */
async function rowsSince(
  t: TestNextly,
  kinds: readonly string[],
  before: readonly SecurityRow[] = []
): Promise<SecurityRow[]> {
  const seen = new Set(before.map(row => String(row.raw.id)));
  return (await securityRows(t, kinds)).filter(
    row => !seen.has(String(row.raw.id))
  );
}

/** The parts of a security row the criteria name. */
function named(row: SecurityRow) {
  return {
    kind: row.kind,
    actorKind: row.actorKind,
    actorUserId: row.actorUserId,
    targetUserId: row.targetUserId,
    metadata: row.metadata,
  };
}

/** An activity row, decoded. */
interface ActivityRow {
  action: string;
  actorType: string;
  userId: string;
  collection: string;
  entryId: string;
  entryTitle: string;
  subjectKind: string | null;
  metadata: Record<string, unknown> | null;
}

/** The activity rows filed under `collection`, in no set order. */
async function activityRows(
  t: TestNextly,
  collection: string
): Promise<ActivityRow[]> {
  const rows = await t.adapter.select<Record<string, unknown>>("activity_log", {
    where: { and: [{ column: "collection", op: "=", value: collection }] },
  });
  return rows.map(row => ({
    action: String(row.action),
    actorType: String(row.actorType),
    userId: String(row.userId),
    collection: String(row.collection),
    entryId: String(row.entryId),
    entryTitle: String(row.entryTitle),
    subjectKind: row.subjectKind == null ? null : String(row.subjectKind),
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as Record<string, unknown>)
        : ((row.metadata as Record<string, unknown> | null) ?? null),
  }));
}

/**
 * `list` in a fixed order of its own. Rows written within one second tie on
 * MySQL and SQLite, and MySQL returns uuid-keyed rows in no set order, so rows
 * are compared by what they record, never by position.
 */
function unordered<T>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => canonical(a).localeCompare(canonical(b)));
}

/** `value` as JSON with every object's keys sorted, as MySQL may reorder them. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a.localeCompare(b)
          )
        )
      : inner
  );
}

async function ok(res: Response, status = 200): Promise<Response> {
  expect(res.status, await res.clone().text()).toBe(status);
  return res;
}

const USER_KINDS = [
  "user-created",
  "user-invited",
  "user-invite-accepted",
  "user-updated",
  "user-deactivated",
  "user-reactivated",
  "password-changed",
] as const;

const ROLE_KINDS = [
  "role-created",
  "role-updated",
  "role-permissions-changed",
  "role-deleted",
] as const;

describe.each(getConfiguredTestDialects())(
  "every change of state is recorded (%s)",
  dialect => {
    it("records a user added by a person, and one invited, never with the address", async () => {
      const i = await boot(dialect);
      const created = (await (
        await ok(
          await rest({ session: i.admin }, "POST", ["users"], {
            email: "added@example.com",
            name: "Added",
            password: PASSWORD,
          }),
          201
        )
      ).json()) as { item: { id: string } };
      const invited = (await (
        await ok(
          await rest({ session: i.admin }, "POST", ["users"], {
            email: "invited@example.com",
            name: "Invited",
          }),
          201
        )
      ).json()) as { item: { id: string } };

      const rows = await securityRows(i.t, ["user-created", "user-invited"]);
      const mine = rows.filter(
        row =>
          row.targetUserId === created.item.id ||
          row.targetUserId === invited.item.id
      );
      expect(mine.map(named)).toEqual([
        {
          kind: "user-created",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: created.item.id,
          metadata: { via: "admin" },
        },
        {
          kind: "user-invited",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: invited.item.id,
          metadata: null,
        },
      ]);
      for (const row of mine) {
        expect(JSON.stringify(row.raw)).not.toMatch(/added@|invited@/);
        expect(auditKindReading(row.kind).type).toBe("people");
      }
    });

    it("names someone who registered themselves, or arrived through a provider, as who made their account", async () => {
      const i = await boot(dialect);
      const users = new ServiceContainer(i.t.adapter).users;
      const signedUp = await users.createLocalUser(
        {
          email: "signup@example.com",
          name: "Signup",
          password: PASSWORD,
          emailVerification: "pending",
        },
        undefined,
        "self-registration"
      );
      const external = await users.createExternalUser({
        email: "sso@example.com",
        name: "Sso",
        roleIds: [i.role],
        emailVerifiedAt: new Date(),
      });
      const rows = (await securityRows(i.t, ["user-created"])).filter(
        row =>
          row.targetUserId === String(signedUp.id) ||
          row.targetUserId === String(external.id)
      );
      expect(
        rows.map(row => [row.actorUserId, row.targetUserId, row.metadata])
      ).toEqual(
        expect.arrayContaining([
          [String(signedUp.id), String(signedUp.id), { via: "signup" }],
          [String(external.id), String(external.id), { via: "external" }],
        ])
      );
      expect(rows).toHaveLength(2);
    });

    it("records the site's own code making an account as core, and nothing for one rolled back", async () => {
      const i = await boot(dialect);
      const users = new ServiceContainer(i.t.adapter).users;
      const before = await securityRows(i.t, ["user-created"]);
      await rolledBack(i.t, () =>
        users.createLocalUser({
          email: "gone@example.com",
          name: "Gone",
          password: PASSWORD,
        })
      );
      expect(await rowsSince(i.t, ["user-created"], before)).toEqual([]);

      // Positive control: the same creation, committed, writes its row.
      const made = await users.createLocalUser({
        email: "kept@example.com",
        name: "Kept",
        password: PASSWORD,
      });
      expect(
        (await rowsSince(i.t, ["user-created"], before)).map(named)
      ).toEqual([
        {
          kind: "user-created",
          actorKind: "core",
          actorUserId: null,
          targetUserId: String(made.id),
          metadata: { via: "server" },
        },
      ]);
    });

    it("records the fields a person's edit moved by name, a password set and a deactivation apart, and nothing for a field resent as it stands", async () => {
      const i = await boot(dialect);
      const before = await securityRows(i.t, USER_KINDS);
      await ok(
        await rest({ session: i.admin }, "PATCH", ["users", i.person], {
          // Resent as it stands, as the edit form sends every field.
          email: "person@example.com",
          name: "Person Renamed",
          password: `${PASSWORD}-new`,
          isActive: false,
        })
      );
      await ok(
        await rest({ session: i.admin }, "PATCH", ["users", i.person], {
          isActive: true,
        })
      );
      const rows = await rowsSince(i.t, USER_KINDS, before);
      expect(rows.map(named)).toEqual(
        expect.arrayContaining([
          {
            kind: "user-updated",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: i.person,
            metadata: { changed: ["name"] },
          },
          {
            kind: "password-changed",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: i.person,
            metadata: null,
          },
          {
            kind: "user-deactivated",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: i.person,
            metadata: null,
          },
          {
            kind: "user-reactivated",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: i.person,
            metadata: null,
          },
        ])
      );
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(JSON.stringify(row.raw)).not.toContain("Person Renamed");
      }
    });

    it("names the key and its maker when a key sets someone's password", async () => {
      const i = await boot(dialect);
      const apiKeys = i.t.getService("apiKeyService") as unknown as {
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
      const before = await securityRows(i.t, ["password-changed"]);
      await ok(
        await rest({ key }, "PATCH", ["users", i.person], {
          password: `${PASSWORD}-by-key`,
        })
      );
      expect(
        (await rowsSince(i.t, ["password-changed"], before)).map(named)
      ).toEqual([
        {
          kind: "password-changed",
          actorKind: "apiKey",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { apiKeyId: meta.id },
        },
      ]);
    });

    it("records a person's own edit made through their API key as the key's", async () => {
      const i = await boot(dialect);
      const apiKeys = i.t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: { name: string; tokenType: string; expiresIn: string }
        ) => Promise<{ key: string; meta: { id: string } }>;
      };
      const { key, meta } = await apiKeys.createApiKey(i.person, {
        name: "profile sync",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const before = await securityRows(i.t, ["user-updated"]);
      await ok(await rest({ key }, "PATCH", ["me"], { name: "Synced Name" }));
      expect(
        (await rowsSince(i.t, ["user-updated"], before)).map(named)
      ).toEqual([
        {
          kind: "user-updated",
          actorKind: "apiKey",
          actorUserId: i.person,
          targetUserId: i.person,
          metadata: { changed: ["name"], apiKeyId: meta.id },
        },
      ]);
    });

    it("records a person's own edit as theirs, and not their interface language", async () => {
      const i = await boot(dialect);
      const before = await securityRows(i.t, ["user-updated"]);
      await ok(
        await rest({ session: i.person }, "PATCH", ["me"], {
          name: "Me Renamed",
        })
      );
      await ok(
        await rest({ session: i.person }, "PATCH", ["me"], {
          // Resent as it stands, beside a preference of their own.
          name: "Me Renamed",
          interfaceLanguage: null,
        })
      );
      expect(
        (await rowsSince(i.t, ["user-updated"], before)).map(named)
      ).toEqual([
        {
          kind: "user-updated",
          actorKind: "staff",
          actorUserId: i.person,
          targetUserId: i.person,
          metadata: { changed: ["name"] },
        },
      ]);
    });

    it("records an invitation taken up, naming the invited person", async () => {
      const i = await boot(dialect);
      const services = new ServiceContainer(i.t.adapter);
      const invited = await services.users.createLocalUser({
        email: "taker@example.com",
        name: "Taker",
      });
      const token = new URL(
        String(invited.invite?.link),
        SITE
      ).searchParams.get("token");
      await services.auth.acceptInvite(String(token), PASSWORD);
      const id = String(invited.id);
      expect(
        (await securityRows(i.t, ["user-invite-accepted"])).map(named)
      ).toEqual([
        {
          kind: "user-invite-accepted",
          actorKind: "staff",
          actorUserId: id,
          targetUserId: id,
          metadata: null,
        },
      ]);
    });

    it("records a role made, changed and deleted, naming its permissions and inherited roles by slug", async () => {
      const i = await boot(dialect);
      const made = (await (
        await ok(
          await rest({ session: i.admin }, "POST", ["roles"], {
            name: "Desk lead",
            slug: "desk-lead",
            permissionIds: [i.read],
          }),
          201
        )
      ).json()) as { item: { id: string } };
      const lead = made.item.id;
      // One save: a new description, a role it now inherits, and its
      // permissions swapped, with the name resent as it stands.
      await ok(
        await rest({ session: i.admin }, "PATCH", ["roles", lead], {
          name: "Desk lead",
          description: "Leads the desk",
          childRoleIds: [i.role],
          permissionIds: [i.update],
        })
      );
      // The role held by the person, so its deletion counts them.
      await ok(
        await rest({ session: i.admin }, "POST", ["users", i.person, "roles"], {
          roleId: lead,
        })
      );
      await ok(await rest({ session: i.admin }, "DELETE", ["roles", lead]));

      const rows = await securityRows(i.t, ROLE_KINDS);
      expect(rows.map(named)).toEqual([
        {
          kind: "role-created",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: {
            roleId: lead,
            role: "desk-lead",
            permissions: ["read-widgets"],
            inherits: [],
          },
        },
        {
          kind: "role-updated",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: {
            roleId: lead,
            role: "desk-lead",
            changed: ["description"],
            inheritsAdded: ["desk-editor"],
          },
        },
        {
          kind: "role-permissions-changed",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: {
            roleId: lead,
            role: "desk-lead",
            added: ["update-widgets"],
            removed: ["read-widgets"],
          },
        },
        {
          kind: "role-deleted",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: { roleId: lead, role: "desk-lead", holders: 1 },
        },
      ]);
      for (const row of rows) {
        expect(auditKindReading(row.kind).type).toBe("people");
      }
    });

    it("records a rename from the role form as the name alone, its empty description resent as stored", async () => {
      const i = await boot(dialect);
      const made = (await (
        await ok(
          await rest({ session: i.admin }, "POST", ["roles"], {
            name: "Desk lead",
            slug: "desk-lead",
            description: "",
            permissionIds: [i.read],
          }),
          201
        )
      ).json()) as { item: { id: string } };
      // What the admin's role form sends for a rename: every detail it shows,
      // each as stored, the empty description included.
      await ok(
        await rest({ session: i.admin }, "PATCH", ["roles", made.item.id], {
          name: "Desk chiefs",
          description: "",
          slug: "desk-lead",
          childRoleIds: [],
        })
      );

      expect(
        (await securityRows(i.t, ["role-updated"])).map(row => row.metadata)
      ).toEqual([
        // A role's name is on the safe list, so its row also keeps the name's
        // before and after; the resent empty description is neither named as
        // changed nor given a pair.
        {
          roleId: made.item.id,
          role: "desk-lead",
          changed: ["name"],
          values: { name: { before: "Desk lead", after: "Desk chiefs" } },
        },
      ]);
    });

    it("records one row per save of a role's permissions, and none for a save that changes nothing", async () => {
      const i = await boot(dialect);
      const path = ["roles", i.role, "permissions"];
      await ok(
        await rest({ session: i.admin }, "PATCH", path, {
          permissionIds: [i.read, i.update],
        })
      );
      // The same set again: nothing moves.
      await ok(
        await rest({ session: i.admin }, "PATCH", path, {
          permissionIds: [i.read, i.update],
        })
      );
      // The role's own form resending the permissions it holds: the save
      // replaces them with the same set, and nothing moves.
      await ok(
        await rest({ session: i.admin }, "PATCH", ["roles", i.role], {
          description: "Edits the desk",
          permissionIds: [i.update, i.read],
        })
      );
      await ok(await rest({ session: i.admin }, "DELETE", [...path, i.update]));
      await ok(
        await rest({ session: i.admin }, "POST", path, {
          action: "update",
          resource: "widgets",
        })
      );
      expect(
        unordered(
          (await securityRows(i.t, ["role-permissions-changed"])).map(
            row => row.metadata
          )
        )
      ).toEqual(
        unordered([
          {
            roleId: i.role,
            role: "desk-editor",
            added: ["read-widgets", "update-widgets"],
            removed: [],
          },
          {
            roleId: i.role,
            role: "desk-editor",
            added: [],
            removed: ["update-widgets"],
          },
          {
            roleId: i.role,
            role: "desk-editor",
            added: ["update-widgets"],
            removed: [],
          },
        ])
      );
    });

    it("records a save of more permissions than one statement may bind, naming every one", async () => {
      const i = await boot(dialect);
      // More than SQLite's 999 parameters: the save and its row's names are
      // each read in batches.
      const ids = Array.from({ length: 1100 }, () => randomUUID());
      const { permissions } = getDialectTables();
      const db = i.t.adapter.getDrizzle() as unknown as {
        insert: (table: unknown) => {
          values: (rows: unknown[]) => Promise<unknown>;
        };
      };
      for (let start = 0; start < ids.length; start += 100) {
        await db.insert(permissions).values(
          ids.slice(start, start + 100).map((id, n) => ({
            id,
            name: `Bulk ${start + n}`,
            slug: `read-bulk-${String(start + n).padStart(4, "0")}`,
            action: "read",
            resource: `bulk-${String(start + n).padStart(4, "0")}`,
          }))
        );
      }
      await new ServiceContainer(
        i.t.adapter
      ).rolePermissions.setRolePermissions(i.role, ids, {
        by: { userId: i.admin, actor: { type: "user", id: i.admin } },
      });
      const [row] = await securityRows(i.t, ["role-permissions-changed"]);
      expect((row?.metadata?.added as string[] | undefined)?.length).toBe(1100);
      expect(row?.metadata?.added).toContain("read-bulk-1099");
    });

    it("records a role inherited and let go, and writes no row for the site's own seeding", async () => {
      const i = await boot(dialect);
      await ok(
        await rest(
          { session: i.admin },
          "POST",
          ["roles", i.role, "children"],
          {
            childRoleId: i.otherRole,
          }
        ),
        200
      );
      await ok(
        await rest({ session: i.admin }, "DELETE", [
          "roles",
          i.role,
          "children",
          i.otherRole,
        ])
      );
      // The site's own work names no one and writes no row here: a start
      // setting a preset role's grants is recorded by its run.
      await new ServiceContainer(
        i.t.adapter
      ).rolePermissions.setRolePermissions(i.otherRole, [i.read]);
      expect(
        unordered(
          (await securityRows(i.t, ROLE_KINDS)).map(row => [
            row.kind,
            row.metadata,
          ])
        )
      ).toEqual(
        unordered([
          [
            "role-updated",
            {
              roleId: i.role,
              role: "desk-editor",
              inheritsAdded: ["desk-reviewer"],
            },
          ],
          [
            "role-updated",
            {
              roleId: i.role,
              role: "desk-editor",
              inheritsRemoved: ["desk-reviewer"],
            },
          ],
        ])
      );
    });

    it("leaves no row for a role change rolled back", async () => {
      const i = await boot(dialect);
      const roles = new ServiceContainer(i.t.adapter).roles;
      const by = {
        userId: i.admin,
        actor: { type: "user" as const, id: i.admin },
      };
      await rolledBack(i.t, () =>
        roles.updateRole(i.role, { description: "Never" }, by)
      );
      expect(await securityRows(i.t, ROLE_KINDS)).toEqual([]);
      // Positive control: the same change, committed, writes its row.
      await roles.updateRole(i.role, { description: "Kept" }, by);
      expect(
        (await securityRows(i.t, ROLE_KINDS)).map(row => row.kind)
      ).toEqual(["role-updated"]);
    });

    it("records a webhook made, changed, switched off and on, its secret turned over and its deletion, by name", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const person = { type: "user" as const, id: i.admin };
      const url = "https://93.184.216.34/hooks/s3cret-path?token=abc123";
      const { endpoint } = await endpoints.createEndpoint(
        { name: "Orders", url, eventTypes: ["entry.updated"] } as never,
        i.admin,
        person
      );
      const id = endpoint.id;
      await endpoints.updateEndpoint(
        id,
        {
          name: "Orders",
          headers: { authorization: "Bearer s3cret" },
        } as never,
        person
      );
      await endpoints.updateEndpoint(id, { enabled: false }, person);
      await endpoints.updateEndpoint(id, { enabled: true }, person);
      // Sent as it stands: nothing moves.
      await endpoints.updateEndpoint(id, { enabled: true }, person);
      await endpoints.rotateSecret(id, { overlapSeconds: 60 }, person);
      await endpoints.expireOldSecrets(id, person);
      // Nothing left to expire: nothing moves.
      await endpoints.expireOldSecrets(id, person);
      await endpoints.deleteEndpoint(id, person);

      const rows = await activityRows(i.t, "webhooks");
      expect(
        unordered(rows.map(row => [row.action, row.userId, row.metadata]))
      ).toEqual(
        unordered([
          ["create", i.admin, {}],
          ["update", i.admin, { changedFields: ["headers"] }],
          // A switch off or on keeps its before and after, the one value
          // a webhook's row may hold (the short list of safe settings).
          [
            "update",
            i.admin,
            {
              operation: "switched-off",
              changedFields: ["enabled"],
              values: { enabled: { before: true, after: false } },
            },
          ],
          [
            "update",
            i.admin,
            {
              operation: "switched-on",
              changedFields: ["enabled"],
              values: { enabled: { before: false, after: true } },
            },
          ],
          ["update", i.admin, { operation: "secret-rotated" }],
          ["update", i.admin, { operation: "old-secrets-expired" }],
          ["delete", i.admin, {}],
        ])
      );
      for (const row of rows) {
        expect(row.entryId).toBe(id);
        expect(row.entryTitle).toBe("Orders");
        expect(JSON.stringify(row)).not.toMatch(/s3cret|93\.184|token=/);
        // A person's change, read by its namespace: no agent made it.
        expect(
          activityRowKindReading({
            ...row,
            agentName: null,
            agentSessionId: null,
          }).type
        ).toBe("settings");
      }
    });

    it("records nothing for a webhook update that moves nothing, and names the key that made one", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const keyId = randomUUID();
      const { endpoint } = await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        i.admin,
        { type: "apiKey", id: keyId }
      );
      // Every field resent as it stands, as an edit form sends it.
      await endpoints.updateEndpoint(
        endpoint.id,
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
          enabled: true,
        } as never,
        { type: "user", id: i.admin }
      );
      const rows = await activityRows(i.t, "webhooks");
      expect(rows.map(row => [row.action, row.actorType, row.userId])).toEqual([
        ["create", "apiKey", keyId],
      ]);
    });

    it("shows a webhook's rows to a reader of webhooks, and not to a reader of the log alone", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      await endpoints.createEndpoint(
        {
          name: "Orders",
          url: "https://93.184.216.34/hooks",
          eventTypes: ["entry.updated"],
        } as never,
        i.admin,
        { type: "user", id: i.admin }
      );
      const reader = await userWhoMay(i.t, "webhooks-reader", "read", [
        "activity-log",
        "webhooks",
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      const rows: ActivityLogRow[] = (
        await i.t.adapter.select<Record<string, unknown>>("activity_log")
      ).map(row => ({ source: "activity", row }));
      const webhookRows = (shown: readonly ActivityLogRow[]) =>
        shown.filter(entry => entry.row.collection === "webhooks");
      const seen = async (userId: string) =>
        webhookRows(
          (
            await visibleActivityRows(
              rows,
              await resolveActivityViewer(session(userId), readerOf(userId))
            )
          ).rows
        );
      // The row is there to be shown.
      expect(webhookRows(rows)).toHaveLength(1);
      expect(await seen(reader)).toHaveLength(1);
      expect(await seen(logOnly)).toEqual([]);
    });

    it("does not record headers resent with their keys in another order, and records ones that changed", async () => {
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
          headers: { "x-beta": "two", "x-alpha": "one" },
        } as never,
        i.admin,
        person
      );
      // The same headers, keys in another order, as a form may resend them.
      // The order is one no dialect reads back: SQLite keeps the keys as
      // created, and PostgreSQL's and MySQL's JSON columns put the shorter
      // key first, so the stored value and the one sent differ in key order
      // on every dialect.
      await endpoints.updateEndpoint(
        endpoint.id,
        { headers: { "x-alpha": "one", "x-beta": "two" } },
        person
      );
      // The control: a header's value changed.
      await endpoints.updateEndpoint(
        endpoint.id,
        { headers: { "x-alpha": "one", "x-beta": "three" } },
        person
      );
      const updates = (await activityRows(i.t, "webhooks")).filter(
        row => row.action === "update"
      );
      expect(updates.map(row => row.metadata?.changedFields)).toEqual([
        ["headers"],
      ]);
    });

    it("records a webhook renamed to text that reads as JSON, compared as the text it is", async () => {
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
      // Each a new name, though each reads as the last one as JSON.
      for (const name of ['"Orders"', "[1]", "[ 1 ]"]) {
        await endpoints.updateEndpoint(endpoint.id, { name }, person);
      }
      // Resent as it stands: nothing moves.
      await endpoints.updateEndpoint(endpoint.id, { name: "[ 1 ]" }, person);
      const updates = (await activityRows(i.t, "webhooks")).filter(
        row => row.action === "update"
      );
      expect(updates.map(row => row.metadata?.changedFields)).toEqual([
        ["name"],
        ["name"],
        ["name"],
      ]);
    });

    it("records the site switching a webhook off as the System, with its failures, and nothing when the switch-off rolls back", async () => {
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
      const failure = { problem: "exhausted" as const, status: 503 };
      await expect(
        i.t.adapter.transaction(async tx => {
          await recordFailureForGood(
            tx as never,
            endpoint.id,
            new Date(),
            failure
          );
          throw new Error("rolled back on purpose");
        })
      ).rejects.toThrow("rolled back on purpose");
      expect(
        (await activityRows(i.t, "webhooks")).filter(
          row => row.actorType === "system"
        )
      ).toEqual([]);

      // Positive control: the same switch-off, committed, writes its row.
      await i.t.adapter.transaction(async tx => {
        await recordFailureForGood(
          tx as never,
          endpoint.id,
          new Date(),
          failure
        );
      });
      const system = (await activityRows(i.t, "webhooks")).filter(
        row => row.actorType === "system"
      );
      expect(system.map(row => [row.action, row.metadata])).toEqual([
        [
          "update",
          {
            operation: "switched-off",
            failures: 6,
            status: 503,
            changedFields: ["enabled"],
          },
        ],
      ]);
      expect(JSON.stringify(system)).not.toMatch(/93\.184|refused|timed out/);
    });

    it("records a person's answer to the missed events, resent or declined", async () => {
      const i = await boot(dialect);
      const endpoints = i.t.getService(
        "webhookEndpointService"
      ) as unknown as WebhookEndpointService;
      const person = { type: "user" as const, id: i.admin };
      const offer = async () => {
        const { endpoint } = await endpoints.createEndpoint(
          {
            name: "Orders",
            url: "https://93.184.216.34/hooks",
            eventTypes: ["entry.updated"],
          } as never,
          null
        );
        const off = new Date(Date.now() - 60 * 60 * 1000);
        off.setMilliseconds(0);
        await i.t.adapter.update(
          "nextly_webhooks",
          {
            switched_off_at: off,
            switched_off_reason: "Failing",
            switched_off_until: new Date(),
          },
          { and: [{ column: "id", op: "=", value: endpoint.id }] }
        );
        return endpoint.id;
      };
      const resent = await offer();
      await endpoints.resendMissedEvents(resent, person);
      const declined = await offer();
      await endpoints.declineMissedEvents(declined, person);
      const rows = (await activityRows(i.t, "webhooks")).filter(
        row => row.action === "update"
      );
      expect(rows.map(row => [row.entryId, row.userId, row.metadata])).toEqual(
        expect.arrayContaining([
          [resent, i.admin, { operation: "missed-resent", resent: 0 }],
          [declined, i.admin, { operation: "missed-declined" }],
        ])
      );
      expect(rows).toHaveLength(2);
    });

    // Pending until the jobs change that adds Retry and Cancel lands: the row
    // is written in the transaction of the attempt that succeeds, beside the
    // job's own record of the person's action, and a refused one writes none.
    it.todo(
      "records a person's Retry or Cancel of a background job, as well as on the job"
    );

    it("records the site's settings saved, naming the settings that moved", async () => {
      const i = await boot(dialect);
      await ok(
        await rest({ session: i.admin }, "PATCH", ["general-settings"], {
          applicationName: "Acme",
          timezone: "UTC",
        })
      );
      // Resent as they stand, beside one that moves.
      await ok(
        await rest({ session: i.admin }, "PATCH", ["general-settings"], {
          applicationName: "Acme",
          timezone: "UTC",
          siteUrl: "https://acme.test",
        })
      );
      const rows = (await activityRows(i.t, "settings")).filter(
        row => row.metadata?.area === "general"
      );
      expect(unordered(rows.map(row => [row.userId, row.metadata]))).toEqual(
        unordered([
          // The site's name keeps its before and after (the short list of
          // safe settings); every other setting its name only.
          [
            i.admin,
            {
              area: "general",
              changedFields: ["applicationName", "timezone"],
              values: { applicationName: { before: null, after: "Acme" } },
            },
          ],
          [i.admin, { area: "general", changedFields: ["siteUrl"] }],
        ])
      );
      expect(JSON.stringify(rows)).not.toMatch(/acme\.test|UTC/);
    });
  }
);
