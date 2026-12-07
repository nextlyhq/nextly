/**
 * "View activity log" (`read-activity-log`), on every configured dialect.
 *
 * Seeded by the boot's own seeding: held by super admins and the Admin preset,
 * by no other preset (Viewer included), and grantable to any role. A person
 * without it is refused by the gate the Activity log's read, its export and
 * `nextly activity` run first, with the same answer as any other missing
 * permission; and no row is judged for them.
 *
 * @module domains/audit/__tests__/activity-permission.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  authorizeListRead,
  LIST_READ_GATES,
} from "../../../auth/list-read-gates";
import { isErrorResponse } from "../../../auth/middleware";
import { toNextlyAuthError } from "../../../auth/middleware/to-nextly-error";
import { defineCollection, text } from "../../../config";
import { getDialectTables } from "../../../database/index";
import { NextlyError } from "../../../errors/nextly-error";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import {
  requireActivityLogReader,
  resolveActivityViewer,
} from "../activity-log-access";

import { presetHolder, readerOf, session } from "./activity-log-viewers";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const PRESETS = ["admin", "editor", "author", "viewer"] as const;

/**
 * A booted site. With `seed`, the boot's own seeding has run: every
 * permission, the presets and the Public role.
 */
async function boot(dialect: TestDialect, seed = true): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    seedPublic: seed,
    collections: [
      defineCollection({
        slug: "ap_posts",
        grants: { presets: [...PRESETS] },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

/** Whether the gate lets `userId` in: true, or the error it refused with. */
async function gate(userId: string): Promise<true | NextlyError> {
  try {
    await requireActivityLogReader(session(userId));
    return true;
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
}

/** The slugs the role `slug` holds, as its stored grants. */
async function holdings(t: TestNextly, slug: string): Promise<string[]> {
  const services = new ServiceContainer(t.adapter);
  const role = await services.roles.findRoleIdBySlug(slug);
  if (!role) return [];
  return (await services.rolePermissions.listRolePermissions(String(role.id)))
    .map(p => `${p.action}-${p.resource}`)
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the View activity log permission (%s)",
  dialect => {
    it("is seeded once, as View activity log, on the activity-log resource", async () => {
      const t = await boot(dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        select(fields: Record<string, unknown>): {
          from(
            table: unknown
          ): Promise<
            Array<{ slug: unknown; name: unknown; resource: unknown }>
          >;
        };
      };
      const { permissions } = getDialectTables(t.adapter.dialect);
      const rows = (
        await db
          .select({
            slug: permissions.slug,
            name: permissions.name,
            resource: permissions.resource,
          })
          .from(permissions)
      ).filter(row => row.slug === "read-activity-log");
      expect(rows).toEqual([
        {
          slug: "read-activity-log",
          name: "View activity log",
          resource: "activity-log",
        },
      ]);
    });

    it("is held by the super-admin role and the Admin preset, and by no other preset", async () => {
      // A site whose super admin exists before the permission does, as on
      // an upgrade: the boot's seeding creates it and hands it to them.
      const t = await boot(dialect, false);
      await superAdminUser(t, "ap-owner");
      await seedPermissionsAndRolePresets();

      const holders: string[] = [];
      for (const slug of ["super-admin", ...PRESETS]) {
        if ((await holdings(t, slug)).includes("read-activity-log")) {
          holders.push(slug);
        }
      }
      // The control: every preset holds the collection's read, so each one
      // was seeded and judged, and only this read is withheld.
      for (const slug of PRESETS) {
        expect(await holdings(t, slug)).toContain("read-ap_posts");
      }
      expect(holders).toEqual(["super-admin", "admin"]);
    });

    it("reaches an existing Admin role when an upgrade's seeding first creates it", async () => {
      // A site seeded before the permission existed: its Admin role is there,
      // and the permission and its grants are not.
      const t = await boot(dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        delete(table: unknown): { where(condition: unknown): Promise<unknown> };
        select(fields: Record<string, unknown>): {
          from(table: unknown): {
            where(condition: unknown): Promise<Array<{ id: unknown }>>;
          };
        };
      };
      const { permissions, rolePermissions } = getDialectTables(
        t.adapter.dialect
      );
      const [row] = await db
        .select({ id: permissions.id })
        .from(permissions)
        .where(eq(permissions.slug, "read-activity-log"));
      expect(row, "the first boot seeded it").toBeDefined();
      const permissionId = String(row?.id);
      await db
        .delete(rolePermissions)
        .where(eq(rolePermissions.permissionId, permissionId));
      await db.delete(permissions).where(eq(permissions.id, permissionId));
      const admin = await presetHolder(t, "admin");
      expect(await holdings(t, "admin")).not.toContain("read-activity-log");
      expect(await gate(admin)).toBeInstanceOf(NextlyError);

      // The upgrade's start: the same seeding, over the existing roles.
      await seedPermissionsAndRolePresets();

      expect(await holdings(t, "admin")).toContain("read-activity-log");
      expect(await holdings(t, "viewer")).not.toContain("read-activity-log");
      expect(await gate(admin)).toBe(true);
    });

    it("lets an owner and an Admin through the gate, and refuses every other preset", async () => {
      const t = await boot(dialect);
      const owner = await superAdminUser(t, "ap-owner");
      const admitted: string[] = [];
      if ((await gate(owner)) === true) admitted.push("owner");
      for (const slug of PRESETS) {
        if ((await gate(await presetHolder(t, slug))) === true) {
          admitted.push(slug);
        }
      }
      expect(admitted).toEqual(["owner", "admin"]);
    });

    it("can be given to any role: a custom role, and an Editor given it too", async () => {
      const t = await boot(dialect);
      const custom = await userWhoMay(t, "ap-custom", "read", ["activity-log"]);
      const editor = await presetHolder(t, "editor");
      // Refused as an Editor alone: the grant below is what lets them in.
      expect(await gate(editor)).toBeInstanceOf(NextlyError);
      await grantTo(t, editor, "read", ["activity-log"]);

      expect(await gate(custom)).toBe(true);
      expect(await gate(editor)).toBe(true);
    });

    it("refuses a person without it with the answer any missing permission gets", async () => {
      const t = await boot(dialect);
      // A person who may read users but not the log: refused here, admitted
      // there, so the refusal is of this permission and not of the person.
      const reader = await userWhoMay(t, "ap-reader", "read", ["users"]);
      const nobody = await userWhoMay(t, "ap-nobody", "read", ["ap_posts"]);

      const refused = await gate(reader);
      expect(refused).toBeInstanceOf(NextlyError);
      const error = refused as NextlyError;

      const users = await authorizeListRead(
        session(reader),
        LIST_READ_GATES.users
      );
      expect(isErrorResponse(users)).toBe(false);
      const roles = await authorizeListRead(
        session(reader),
        LIST_READ_GATES.roles
      );
      if (!isErrorResponse(roles)) throw new Error("roles should be refused");
      const other = toNextlyAuthError(roles);

      expect(error.statusCode).toBe(other.statusCode);
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe(other.code);
      expect(error.publicMessage).toBe("You can't see the activity log.");
      expect(other.publicMessage).toBe("You can't see roles.");

      // No row is judged for them either: the reader is refused before it is
      // resolved.
      await expect(
        resolveActivityViewer(session(nobody), readerOf(nobody))
      ).rejects.toMatchObject({ statusCode: 403, code: error.code });
    });
  }
);
