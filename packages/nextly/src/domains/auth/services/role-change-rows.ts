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

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { eq, inArray, type Column, type Table } from "drizzle-orm";

import { batches } from "../../../auth/access/retired-manage-permissions";
import { drizzleHandleOf } from "../../../shared/lib/drizzle-handle-of";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import type { LockableRead, RowLockServer } from "../../../shared/lib/row-lock";
import { rowLockServer } from "../../audit/audit-log-writer";
import { safeValueChanges } from "../../audit/safe-values";

import { recordPeopleChange } from "./people-change-row";
import type { SecurityActor } from "./security-actor";

/** Who made a role change, as its transport hands it over. */
export type RoleChangeBy = SecurityActor | null | undefined;

/**
 * The tables a role row's names are read from, how many parameters one
 * statement may bind on this database, so a read of many ids is split, and
 * the server facts a baseline's lock is taken in.
 */
export interface RoleRowTables {
  roles: Table & {
    id: Column;
    slug: Column;
    name: Column;
    description: Column;
    level: Column;
  };
  permissions: Table & { id: Column; slug: Column };
  rolePermissions: Table & { roleId: Column; permissionId: Column };
  roleInherits: Table & { parentRoleId: Column; childRoleId: Column };
  /** The adapter's `maxParamsPerQuery`: SQLite's is 999. */
  maxParams: number;
  /** The server a baseline is read under its lock on. */
  server: RowLockServer;
}

/**
 * The tables role rows read names from, as `tables` holds them, with the
 * adapter's parameter limit, so a read of many ids is split, and the server
 * a baseline is locked on.
 */
export function roleRowTablesOf(
  tables: Omit<RoleRowTables, "maxParams" | "server">,
  adapter: { getCapabilities(): { maxParamsPerQuery: number } },
  dialect: SupportedDialect
): RoleRowTables {
  return {
    ...tables,
    maxParams: adapter.getCapabilities().maxParamsPerQuery,
    server: rowLockServer(adapter, dialect),
  };
}

/** A row read by `select().from().where()`, lockable where the server locks rows. */
interface SlugReader {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): LockableRead<
        Array<Record<string, unknown>>
      > & {
        limit(count: number): LockableRead<Array<Record<string, unknown>>>;
      };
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

/** A role's own details, as a role row compares them before and after. */
export interface RoleDetails {
  name: unknown;
  slug: unknown;
  description: unknown;
  level: unknown;
}

/**
 * `roleId`'s own details, read in `db`, the change's transaction, under the
 * exclusive lock on the role's row: every writer of the role, its grants and
 * what it inherits takes that lock first, so none commits between this read
 * and the change's write. Null when no role has the id.
 */
export async function roleDetailsUnderLock(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<LockedBaseline<RoleDetails | null>> {
  const read = await LockedBaseline.read(
    (db as SlugReader)
      .select({
        name: tables.roles.name,
        slug: tables.roles.slug,
        description: tables.roles.description,
        level: tables.roles.level,
      })
      .from(tables.roles)
      .where(eq(tables.roles.id, roleId))
      .limit(1),
    tables.server
  );
  return LockedBaseline.derive(read, ([row]) =>
    row === undefined
      ? null
      : {
          name: row.name,
          slug: row.slug,
          description: row.description,
          level: row.level,
        }
  );
}

/**
 * The ids in `column` of the rows of `table` whose `owner` is `roleId`, read
 * in `db` under the role's lock (`roleDetailsUnderLock`) and as a locking
 * read of the rows themselves: on MySQL a plain read answers from the
 * snapshot the transaction's first read fixed, which can predate a change
 * that committed while this one waited for the lock.
 */
async function idsUnderRoleLock(
  db: unknown,
  tables: RoleRowTables,
  roleId: string,
  table: Table,
  owner: Column,
  column: Column
): Promise<LockedBaseline<Set<string>>> {
  await roleDetailsUnderLock(db, tables, roleId);
  const read = await LockedBaseline.read(
    (db as SlugReader)
      .select({ id: column })
      .from(table)
      .where(eq(owner, roleId)),
    tables.server
  );
  return LockedBaseline.derive(
    read,
    rows => new Set(rows.map(row => String(row.id)))
  );
}

/** The permission ids `roleId` holds, read in `db` under the role's lock. */
export function grantsOf(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<LockedBaseline<Set<string>>> {
  return idsUnderRoleLock(
    db,
    tables,
    roleId,
    tables.rolePermissions,
    tables.rolePermissions.roleId,
    tables.rolePermissions.permissionId
  );
}

/** The role ids `roleId` inherits, read in `db` under the role's lock. */
export function inheritsOf(
  db: unknown,
  tables: RoleRowTables,
  roleId: string
): Promise<LockedBaseline<Set<string>>> {
  return idsUnderRoleLock(
    db,
    tables,
    roleId,
    tables.roleInherits,
    tables.roleInherits.parentRoleId,
    tables.roleInherits.childRoleId
  );
}

/**
 * The details a role edit moves, by name: a field sent as it stands is no
 * change to it, as an editor sends the whole form. An empty value and none
 * are the same, and a level is compared as a number.
 */
function roleDetailsMoved(
  before: RoleDetails,
  written: Partial<RoleDetails>
): string[] {
  const unchanged = (sent: unknown, stored: unknown) =>
    sent === undefined || (sent || null) === (stored || null);
  return [
    ...(unchanged(written.name, before.name) ? [] : ["name"]),
    ...(unchanged(written.slug, before.slug) ? [] : ["slug"]),
    ...(unchanged(written.description, before.description)
      ? []
      : ["description"]),
    ...(written.level === undefined ||
    Number(written.level) === Number(before.level)
      ? []
      : ["level"]),
  ];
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
 * A role's own details or inherited roles changed, in `tx`. The details the
 * edit wrote are compared with `details.before`, and what the role inherits
 * now with `inheritsBefore`: both read under the role's lock in this
 * transaction, so no other edit of the role sits between them and the
 * write. Nothing moved writes nothing. A new name keeps its before and
 * after (`values.name`), as the short list of safe settings allows; every
 * other detail keeps its name only.
 */
export async function recordRoleUpdated(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  change: {
    details?: {
      before: LockedBaseline<RoleDetails | null>;
      written: Partial<RoleDetails>;
    };
    inheritsBefore?: LockedBaseline<ReadonlySet<string>>;
  }
): Promise<void> {
  if (by === undefined) return;
  const detailsBefore = change.details?.before.value;
  const changed =
    change.details && detailsBefore
      ? roleDetailsMoved(detailsBefore, change.details.written)
      : [];
  const db = drizzleHandleOf(tx);
  const before = change.inheritsBefore?.value ?? new Set<string>();
  const after = change.inheritsBefore
    ? (await inheritsOf(db, tables, roleId)).value
    : before;
  const added = gained(before, after);
  const removed = gained(after, before);
  if (changed.length === 0 && added.length === 0 && removed.length === 0)
    return;
  // The name before, read under the role's lock with the other details.
  const values =
    change.details && changed.includes("name")
      ? safeValueChanges({ trail: "audit", kind: "role-updated" }, [
          {
            field: "name",
            before: LockedBaseline.derive(
              change.details.before,
              details => details?.name ?? null
            ),
            after: change.details.written.name,
          },
        ])
      : undefined;
  await recordPeopleChange(tx, "role-updated", by ?? undefined, {
    metadata: {
      ...(await roleNamed(db, tables, roleId)),
      ...(changed.length > 0 ? { changed } : {}),
      ...(values ? { values: values.pairs } : {}),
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
 * `before`, what the role held when the save began, read under the role's
 * lock in this transaction. A save that moved nothing writes nothing.
 */
export async function recordRolePermissionsChanged(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  held: LockedBaseline<ReadonlySet<string>>
): Promise<void> {
  if (by === undefined) return;
  const db = drizzleHandleOf(tx);
  const before = held.value;
  const after = (await grantsOf(db, tables, roleId)).value;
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
 * read: `holders` is how many assignments of it the deletion removes, counted
 * under the role's lock in this transaction.
 */
export async function recordRoleDeleted(
  tx: unknown,
  tables: RoleRowTables,
  by: RoleChangeBy,
  roleId: string,
  holders: LockedBaseline<number>
): Promise<void> {
  if (by === undefined) return;
  const db = drizzleHandleOf(tx);
  await recordPeopleChange(tx, "role-deleted", by ?? undefined, {
    metadata: {
      ...(await roleNamed(db, tables, roleId)),
      holders: holders.value,
    },
  });
}
