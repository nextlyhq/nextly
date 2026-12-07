/**
 * A role row's permission names are read in statements of no more ids than
 * the adapter says one statement may bind: a save of more permissions than
 * that would otherwise fail, and take the change it records down with it.
 */
import { describe, expect, it, vi } from "vitest";

const written = vi.hoisted(() => ({ rows: [] as unknown[] }));
/** The ids each `inArray` condition binds, in the order they were built. */
const bound = vi.hoisted(() => ({ ids: [] as string[][] }));

vi.mock("drizzle-orm", async importOriginal => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    inArray: (column: unknown, values: unknown) => {
      bound.ids.push([...(values as string[])]);
      return actual.inArray(column as never, values as never);
    },
  };
});

vi.mock("../people-change-row", () => ({
  recordPeopleChange: async (...args: unknown[]) => {
    written.rows.push(args);
  },
}));

import {
  recordRolePermissionsChanged,
  type RoleRowTables,
} from "../role-change-rows";

/** A column a fake table carries. */
const column = (name: string) => ({ name }) as never;

const tables = {
  roles: { id: column("roles.id"), slug: column("roles.slug") },
  permissions: { id: column("p.id"), slug: column("p.slug") },
  rolePermissions: {
    roleId: column("rp.roleId"),
    permissionId: column("rp.permissionId"),
  },
  roleInherits: {
    parentRoleId: column("ri.parent"),
    childRoleId: column("ri.child"),
  },
  maxParams: 2,
} as unknown as RoleRowTables;

describe("a role row's names, read in batches", () => {
  it("reads no more ids in one statement than the adapter allows", async () => {
    const held = ["a", "b", "c", "d", "e"];
    const db = {
      select: (fields: Record<string, unknown>) => ({
        from: (table: unknown) => ({
          where: async () => {
            // What the role holds now: every id, so all five were added.
            if ("id" in fields) return held.map(id => ({ id }));
            // The ids the condition just built for this statement.
            const ids = bound.ids.at(-1) ?? [];
            return ids.map(id => ({
              slug: table === tables.roles ? "desk" : `read-${id}`,
            }));
          },
        }),
      }),
    };
    await recordRolePermissionsChanged(db, tables, null, "role-1", new Set());
    const permissionReads = bound.ids.filter(ids => !ids.includes("role-1"));
    // Every id was read, and none in a statement of more than two.
    expect(permissionReads.flat().sort()).toEqual(held);
    expect(Math.max(...permissionReads.map(ids => ids.length))).toBe(2);
    // The row names every one.
    expect(written.rows).toHaveLength(1);
    expect(
      (written.rows[0] as [unknown, unknown, unknown, { metadata: unknown }])[3]
        .metadata
    ).toMatchObject({
      added: ["read-a", "read-b", "read-c", "read-d", "read-e"],
    });
  });
});
