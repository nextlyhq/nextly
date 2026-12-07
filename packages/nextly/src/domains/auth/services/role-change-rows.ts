/**
 * The security rows a change to a role records: made, its own details or the
 * roles it inherits changed, what it grants changed, deleted.
 *
 * Each is written in the change's transaction through the one writer of
 * people-and-access rows (`recordPeopleChange`). A role and its permissions
 * are named by slug, which says what they are without any value; one save
 * that changes what a role grants is one row naming every permission it gave
 * and took.
 *
 * Who made the change is `by`, as the transports hand it over. A change made
 * with no `by` at all (`undefined`) is the site's own work, seeding a role at
 * start or bringing one up to date, and writes no row here: what the site does
 * by itself is recorded by its run, not as a change somebody made. `null` is
 * trusted server code that asked for one, recorded as core.
 *
 * @module domains/auth/services/role-change-rows
 */

import { eq, inArray, type Column, type Table } from "drizzle-orm";

import { batches } from "../../../auth/access/retired-manage-permissions";
import { drizzleHandleOf } from "../../../shared/lib/drizzle-handle-of";

import { recordPeopleChange } from "./people-change-row";
import type { SecurityActor } from "./security-actor";

/** Who made a role change, as its transport hands it over. */
export type RoleChangeBy = SecurityActor | null | undefined;

/**
 * The tables a role row's names are read from, and how many parameters one
 * statement may bind on this database, so a read of many ids is split.
 */
export interface RoleRowTables {
  roles: Table & { id: Column; slug: Column };
  permissions: Table & { id: Column; slug: Column };
  rolePermissions: Table & { roleId: Column; permissionId: Column };
  roleInherits: Table & { parentRoleId: Column; childRoleId: Column };
  /** The adapter's `maxParamsPerQuery`: SQLite's is 999. */
  maxParams: number;
}

interface SlugReader {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<Record<string, unknown>>>;
    };
  };
}

/**
 * The slugs of `ids` in `table`, sorted; an id that names no row is left out.
 * Read in statements of at most `maxParams` ids: a save of more permissions
 * than one statement may bind would otherwise fail, and take the change it
 * records down with it.
 */
async function slugsOf(
  db: unknown,
  table: Table & { id: Column; slug: Column },
  ids: readonly string[],
  maxParams: number
): Promise<string[]> {
  const slugs: string[] = [];
  for (const run of batches(ids, maxParams)) {
    const rows = await (db as SlugReader)
      .select({ slug: table.slug })
      .from(table)
      .where(inArray(table.id, run));
    for (const row of rows) slugs.push(String(row.slug));
  }
  return slugs.sort();
}

/** The permission ids `roleId` holds, read in `db`. */
export async function grantsOf(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<Set<string>> {
  const rows = await (db as SlugReader)
    .select({ id: tables.rolePermissions.permissionId })
    .from(tables.rolePermissions)
    .where(eq(tables.rolePermissions.roleId, roleId));
  return new Set(rows.map(row => String(row.id)));
}

/** The role ids `roleId` inherits, read in `db`. */
export async function inheritsOf(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<Set<string>> {
  const rows = await (db as SlugReader)
    .select({ id: tables.roleInherits.childRoleId })
    .from(tables.roleInherits)
    .where(eq(tables.roleInherits.parentRoleId, roleId));
  return new Set(rows.map(row => String(row.id)));
}

/** The role as its rows name it: its id and its slug, read in `db`. */
async function roleNamed(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<{ roleId: string; role: string }> {
  const [slug] = await slugsOf(db, tables.roles, [roleId], tables.maxParams);
  return { roleId, role: slug ?? roleId };
}

/** What is in `after` and not in `before`. */
function gained(before: ReadonlySet<string>, after: ReadonlySet<string>) {
  return [...after].filter(id => !before.has(id));
}

/** A role made, in `tx`, with what it was made granting and inheriting. */
export async function recordRoleCreated(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  role: {
    id: string;
    permissionIds: readonly string[];
    inherits: readonly string[];
  }
): Promise<void> {
  if (by === undefined) return;
  const db = drizzleHandleOf(tx);
  await recordPeopleChange(tx, "role-created", by ?? undefined, {
    metadata: {
      ...(await roleNamed(db, tables, role.id)),
      permissions: await slugsOf(
        db,
        tables.permissions,
        role.permissionIds,
        tables.maxParams
      ),
      inherits: await slugsOf(
        db,
        tables.roles,
        role.inherits,
        tables.maxParams
      ),
    },
  });
}

/**
 * A role's own details or inherited roles changed, in `tx`: `changed` names
 * the details that moved, and the inherited roles are compared before and
 * after. Nothing moved writes nothing.
 */
export async function recordRoleUpdated(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  change: {
    changed: readonly string[];
    inheritsBefore?: ReadonlySet<string>;
    inheritsAfter?: ReadonlySet<string>;
  }
): Promise<void> {
  if (by === undefined) return;
  const before = change.inheritsBefore ?? new Set<string>();
  const after = change.inheritsAfter ?? before;
  const added = gained(before, after);
  const removed = gained(after, before);
  if (change.changed.length === 0 && added.length === 0 && removed.length === 0)
    return;
  const db = drizzleHandleOf(tx);
  await recordPeopleChange(tx, "role-updated", by ?? undefined, {
    metadata: {
      ...(await roleNamed(db, tables, roleId)),
      ...(change.changed.length > 0 ? { changed: [...change.changed] } : {}),
      ...(added.length > 0
        ? {
            inheritsAdded: await slugsOf(
              db,
              tables.roles,
              added,
              tables.maxParams
            ),
          }
        : {}),
      ...(removed.length > 0
        ? {
            inheritsRemoved: await slugsOf(
              db,
              tables.roles,
              removed,
              tables.maxParams
            ),
          }
        : {}),
    },
  });
}

/**
 * What a role grants changed, in `tx`, after the save's writes: one row
 * naming every permission the save gave and took, compared against
 * `before`, what the role held when the save began. A save that moved
 * nothing writes nothing.
 */
export async function recordRolePermissionsChanged(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  before: ReadonlySet<string>
): Promise<void> {
  if (by === undefined) return;
  const db = drizzleHandleOf(tx);
  const after = await grantsOf(db, tables, roleId);
  const added = gained(before, after);
  const removed = gained(after, before);
  if (added.length === 0 && removed.length === 0) return;
  await recordPeopleChange(tx, "role-permissions-changed", by ?? undefined, {
    metadata: {
      ...(await roleNamed(db, tables, roleId)),
      added: await slugsOf(db, tables.permissions, added, tables.maxParams),
      removed: await slugsOf(db, tables.permissions, removed, tables.maxParams),
    },
  });
}

/**
 * A role deleted, in `tx`, before its row goes, so its slug can still be
 * read: `holders` is how many assignments of it the deletion removes.
 */
export async function recordRoleDeleted(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  holders: number
): Promise<void> {
  if (by === undefined) return;
  const db = drizzleHandleOf(tx);
  await recordPeopleChange(tx, "role-deleted", by ?? undefined, {
    metadata: { ...(await roleNamed(db, tables, roleId)), holders },
  });
}
