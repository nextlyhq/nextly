import { randomUUID } from "crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { eq, getColumns } from "drizzle-orm";

import type {
  RBACDatabaseInstance,
  RolePermissionInsertData,
} from "@nextly/types/rbac-operations";

import {
  batches,
  isRetiredManage,
  plainFourOnLocked,
  storedAsPlain,
  storedAsPlainLocked,
} from "../../../auth/access/retired-manage-permissions";
import { NextlyError } from "../../../errors/nextly-error";
import { permissionName, permissionSlug } from "../../../schemas/_zod/rbac";
import { BaseService } from "../../../services/base-service";
import { writingPermissions } from "../../../services/lib/permissions";
import type { Logger } from "../../../services/shared";
import { drizzleHandleOf } from "../../../shared/lib/drizzle-handle-of";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import { rowLockServer } from "../../audit/audit-log-writer";

import {
  grantsOf,
  recordRolePermissionsChanged,
  type RoleChangeBy,
  type RoleRowTables,
  roleRowTablesOf,
} from "./role-change-rows";
import {
  afterRoleGrantsChanged,
  changingRoleGrants,
} from "./role-grants-changed";
import { lockSecurityActor } from "./security-actor";

/**
 * The transaction methods this service calls.
 *
 * `withTransaction` hands back a dialect-specific instance typed `unknown`,
 * because naming all three would bind this file to all three driver packages.
 * Narrowing to what is actually used keeps the body typed without an `any`.
 *
 * `onConflictDoNothing` is optional because only some dialect builders expose
 * it; the call site tests for it before using it.
 */
interface TransactionLike {
  insert(table: unknown): {
    values(data: unknown): Promise<unknown> & {
      onConflictDoNothing?: () => Promise<unknown>;
    };
  };
}

/**
 * RolePermissionService handles role-permission relationship management.
 *
 * Responsibilities:
 * - Assign permissions to roles
 * - Remove permissions from roles
 * - List all permissions for a role
 * - Invalidate permission cache on changes
 *
 * @example
 * ```typescript
 * const service = new RolePermissionService(adapter, logger);
 * await service.addPermissionToRole(roleId, { action: 'read', resource: 'users' });
 * ```
 */
export class RolePermissionService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * Add a permission to a role.
   *
   * This method wraps both permission creation (if needed) and role-permission assignment
   * in a transaction to ensure atomicity. If any operation fails, all changes are rolled back.
   *
   * Note: This method requires PermissionService to ensure permission exists.
   * Currently calls ensurePermission directly - will be refactored for composition.
   *
   * @param roleId - Role ID to assign permission to
   * @param perm - Permission specification (action, resource, optional name/slug)
   * @param by - Who is making the change, named by its security row; see
   *   `role-change-rows` for `null` and an omitted one
   * @returns Whether the role gained a grant it did not hold: false where it
   *   already held the permission, so a caller counting what it changed (a
   *   seed, say) counts only what this call wrote
   */
  async addPermissionToRole(
    roleId: string,
    perm: { action: string; resource: string; name?: string; slug?: string },
    by?: RoleChangeBy
  ): Promise<boolean> {
    // The content expiry this change owes is queued before it is written.
    return changingRoleGrants(async () => {
      // A retired `manage-` permission is added as the plain four it stands
      // for, all four in one transaction under the lock on the role's row, so
      // the add lands whole and no other writer lands between its parts. Where
      // one of the four is missing, it is added as itself, as `storedAsPlain`
      // keeps it.
      if (isRetiredManage(perm.action, perm.resource)) {
        let added = false;
        let gainedPlain = false;
        await this.adapter.transaction(async tx => {
          gainedPlain = false;
          await this.lockActor(tx, by);
          await tx.lockRow("roles", roleId);
          const four = await plainFourOnLocked(tx, perm.resource);
          if (four.length === 0) return;
          const heldBefore = await this.heldIn(tx, roleId);
          const held = heldBefore.value;
          const missing = four.filter(id => !held.has(id));
          await this.insertAssignments(tx, roleId, missing);
          gainedPlain = missing.length > 0;
          // The role is left holding the plain four alone: a retired row it
          // still held, from before, goes with this add, as any writer stores it.
          const retired = (
            await tx.select<{ id: unknown }>("permissions", {
              columns: ["id"],
              forUpdate: true,
              where: {
                and: [
                  { column: "action", op: "=", value: "manage" },
                  { column: "resource", op: "=", value: perm.resource },
                ],
              },
            })
          )
            .map(row => String(row.id))
            .filter(id => held.has(id));
          if (retired.length > 0) {
            await tx.delete("role_permissions", {
              and: [
                { column: "roleId", op: "=", value: roleId },
                { column: "permissionId", op: "IN", value: retired },
              ],
            });
          }
          await recordRolePermissionsChanged(
            tx,
            this.roleRows(),
            by,
            roleId,
            heldBefore
          );
          added = true;
        });
        if (added) {
          await afterRoleGrantsChanged(roleId);
          return gainedPlain;
        }
      }
      // Whether this call gave the role a grant it did not hold.
      let gained = false;
      // Composed by the shared helpers rather than written out. This method
      // creates the permission row when the pair has none, and it is reached from
      // the REST surface with neither field supplied — so what these fallbacks
      // produce IS the identity every later authorization check looks up.
      const permName = perm.name || permissionName(perm.action, perm.resource);
      const permSlug = perm.slug || permissionSlug(perm.action, perm.resource);

      let permissionId: string;

      const existing = await (
        this.db as RBACDatabaseInstance
      ).query.permissions.findFirst({
        where: { action: perm.action, resource: perm.resource },
        columns: {
          id: true,
          slug: true,
        },
      });

      if (existing) {
        permissionId = String(existing.id);
        await this.healReversedSlug(permissionId, String(existing.slug), perm);

        // Under the lock on the role's row that every other writer of its
        // permissions takes, and only where the role does not hold it yet: a
        // plain insert of an assignment the role holds fails on MySQL, which
        // has no conflict clause to fall back on.
        const assigned = permissionId;
        await this.adapter.transaction(async tx => {
          // Judged afresh by each attempt: one tried again sees its own state.
          gained = false;
          await this.lockActor(tx, by);
          await tx.lockRow("roles", roleId);
          // The permission's row locked too, before the grant is written, as
          // every writer of a grant takes it: a deletion of the permission
          // then either commits first, and the grant finds it gone, or waits
          // for the grant and finds it in use. Nothing else stops a grant of
          // a deleted permission on MySQL, whose table declares no foreign key.
          const still = await this.stillAsWanted(tx, [
            { id: assigned, action: perm.action, resource: perm.resource },
          ]);
          if (still.length === 0) {
            throw NextlyError.notFound({
              logContext: {
                reason: "permission-gone-before-grant",
                permissionId: assigned,
              },
            });
          }
          const held = await this.heldIn(tx, roleId);
          if (!held.value.has(assigned)) {
            await this.insertAssignments(tx, roleId, [assigned]);
            await recordRolePermissionsChanged(
              tx,
              this.roleRows(),
              by,
              roleId,
              held
            );
            gained = true;
          }
        });
      } else {
        const newPermId = randomUUID();
        const rolePermId = randomUUID();

        // `withTransaction`, not Drizzle's `db.transaction`. better-sqlite3 is
        // synchronous and rejects any callback returning a promise, so calling
        // the driver directly threw `Transaction function cannot return a
        // promise` on SQLite — this whole branch, the one that CREATES the
        // permission, was unreachable there. The base-service helper runs it
        // through the adapter's transaction on that dialect and uses the
        // native transaction on Postgres and MySQL.
        // The gate wraps the TRANSACTION, not the statement inside it. Retiring
        // the caches before the commit would leave a window in which a check
        // refills them from the state this is replacing, and the refilled answer
        // then outlives the change that was supposed to retire it.
        await writingPermissions(this.tables.permissions, permissionsTable =>
          this.withTransaction(async txRaw => {
            const tx = txRaw as TransactionLike;
            await this.lockActor(txRaw, by);
            // What the role held before, read under the exclusive lock on
            // its row that every writer of its grants takes, before this
            // transaction writes: the permission does not exist yet, so the
            // role cannot hold it, and no other save of the role's grants
            // commits between this read and the row recorded below.
            const held = await grantsOf(txRaw, this.roleRows(), roleId);
            const permissionData = {
              id: newPermId,
              name: permName,
              slug: permSlug,
              action: perm.action,
              resource: perm.resource,
              description: null,
            };
            const permInsert = tx
              .insert(permissionsTable)
              .values(permissionData);
            if (typeof permInsert.onConflictDoNothing === "function") {
              await permInsert.onConflictDoNothing();
            } else {
              await permInsert;
            }

            const rolePermissionData: RolePermissionInsertData = {
              id: rolePermId,
              roleId,
              permissionId: newPermId,
            };
            const rpInsert = tx
              .insert(this.tables.rolePermissions)
              .values(rolePermissionData);
            if (typeof rpInsert.onConflictDoNothing === "function") {
              await rpInsert.onConflictDoNothing();
            } else {
              await rpInsert;
            }
            await recordRolePermissionsChanged(
              txRaw,
              this.roleRows(),
              by,
              roleId,
              held
            );
          })
        );

        permissionId = newPermId;
        // A permission created here is one no role held yet.
        gained = true;
      }

      await afterRoleGrantsChanged(roleId);
      return gained;
    });
  }

  /**
   * Bring a row written by the reversed composition back onto the convention.
   *
   * An install upgraded from a version that composed `resource-action` still
   * holds those rows, and creating-if-missing never reaches them: identity is
   * `(action, resource)`, so the lookup finds the row and the corrected
   * composition is simply not used. The permission stays one that no
   * authorization check can resolve — which is the original bug, surviving the
   * fix.
   *
   * Renaming is safe here for the reason `ensurePermission` gives for doing the
   * same thing: a slug is a label rather than a key, grants reference the row
   * by id, so bringing a stale one into line renames without revoking.
   *
   * Deliberately narrow. It repairs ONLY a slug that is exactly the reversed
   * composition, and only where the caller supplied none of its own — so a
   * deliberately custom slug (`manage-api-keys` on action `update`, say) is
   * left alone rather than renamed to something its declarer never chose.
   */
  private async healReversedSlug(
    permissionId: string,
    currentSlug: string,
    perm: { action: string; resource: string; slug?: string }
  ): Promise<void> {
    if (perm.slug !== undefined) return;
    const reversed = permissionSlug(perm.resource, perm.action);
    if (currentSlug !== reversed) return;

    const canonical = permissionSlug(perm.action, perm.resource);
    if (canonical === reversed) return;

    try {
      // The stored slug is what a coarse grant check and an API key's copied
      // grants compare against, so a repaired one makes every copy of the old
      // spelling wrong.
      await writingPermissions(this.tables.permissions, table =>
        (this.db as RBACDatabaseInstance)
          .update(table)
          .set({ slug: canonical })
          .where(eq(table.id, permissionId))
      );
    } catch {
      // `slug` is unique, so another row may already answer to the canonical
      // name — a swapped pair of `(action, resource)` produces exactly that.
      // The repair is opportunistic and the GRANT is what was asked for, so a
      // collision leaves the stale slug and the assignment goes ahead. Failing
      // here would turn a tidy-up into a refusal to do the requested work, and
      // the boot-time pass makes the same choice for the same reason.
    }
  }

  /**
   * Remove a permission from a role.
   *
   * @param roleId - Role ID to remove permission from
   * @param perm - Permission specification (action, resource)
   * @param by - Who is making the change, as for {@link addPermissionToRole}
   * @returns void
   */
  async removePermissionFromRole(
    roleId: string,
    perm: { action: string; resource: string },
    by?: RoleChangeBy
  ): Promise<void> {
    // The content expiry this change owes is queued before it is written.
    return changingRoleGrants(async () => {
      const retired = isRetiredManage(perm.action, perm.resource);

      // Under the lock on the role's row that every other writer of its
      // permissions takes, so a removal never lands between another writer's
      // read of what the role holds and its write. The permission named is
      // found here too, by a locking read: one edited into another permission
      // since is no longer it, and is left on the role.
      let removed = false;
      await this.adapter.transaction(async tx => {
        await this.lockActor(tx, by);
        await tx.lockRow("roles", roleId);
        const named = await tx.select<{ id: unknown }>("permissions", {
          columns: ["id"],
          forUpdate: true,
          where: {
            and: [
              { column: "action", op: "=", value: perm.action },
              { column: "resource", op: "=", value: perm.resource },
            ],
          },
        });
        const ids = [
          ...named.map(row => String(row.id)),
          // A retired `manage-` permission is stored as the plain four it
          // stands for, so taking it off takes them off too.
          ...(retired ? await plainFourOnLocked(tx, perm.resource) : []),
        ];
        if (ids.length === 0) return;
        const held = await this.heldIn(tx, roleId);
        await tx.delete("role_permissions", {
          and: [
            { column: "roleId", op: "=", value: roleId },
            { column: "permissionId", op: "IN", value: ids },
          ],
        });
        await recordRolePermissionsChanged(
          tx,
          this.roleRows(),
          by,
          roleId,
          held
        );
        removed = true;
      });
      if (!removed) return;

      await afterRoleGrantsChanged(roleId);
    });
  }

  /**
   * Bulk-set (replace) all permissions for a role.
   *
   * Writes only the difference — the assignments the role holds that are not in
   * `permissionIds` are removed, the ones it lacks are added — in ONE transaction,
   * under a lock on the role's row. An assignment that stays is never touched.
   *
   * Replacing the whole set as a delete and then an insert, outside a
   * transaction, left the role with no permissions whenever anything stopped
   * between the two: an insert that failed, or a serverless instance frozen after
   * its first response while boot seeding was still running. Every instance ran
   * that replacement on every cold start, so concurrent starts rewrote the same
   * rows against each other. Here, an unchanged set is answered by a read alone,
   * with no write and no lock, and a change either lands whole or not at all.
   *
   * With `leaveOrphanedGrants`, a permission marked orphaned is neither added
   * nor removed: the role keeps it if it holds it, and does not gain it if it
   * does not. Preset seeding sets its roles against the declared permissions
   * only, so without this a role set by difference lost its grant of any
   * permission a start had just marked orphaned, and an orphan mark is meant
   * to take nothing away.
   *
   * @param roleId - Role ID to set permissions for
   * @param permissionIds - The complete desired set of permission IDs
   * @param options.leaveOrphanedGrants - Leave grants of orphaned permissions as they are
   * @param options.keep - Permission keys (`action:resource`, lower case) a
   *   role that holds one keeps: it is added to the desired set from what
   *   the role holds when the replacement runs, under the role's lock, and
   *   never granted to a role that does not hold it
   * @param options.by - Who is making the change, named by its one security
   *   row, as for {@link addPermissionToRole}
   * @returns Updated array of permission objects with id, action, resource
   */
  async setRolePermissions(
    roleId: string,
    permissionIds: string[],
    options: {
      leaveOrphanedGrants?: boolean;
      keep?: ReadonlySet<string>;
      by?: RoleChangeBy;
    } = {}
  ): Promise<Array<{ id: string; action: string; resource: string }>> {
    const { settled, before } = await this.readSettled(
      roleId,
      permissionIds,
      options
    );
    if (settled) return named(before);

    // The content expiry this change owes is queued before it is written; the
    // reads above return before anything is queued when there is nothing to change.
    return changingRoleGrants(async () => {
      await this.adapter.transaction(async tx => {
        // Who is making the change, locked first. What the role held is the
        // replacement's own reading, taken under the role's lock: a reading
        // taken before it could predate a save that committed while this one
        // waited, and MySQL would keep answering from it.
        await this.lockActor(tx, options.by);
        const { held } = await this.replaceOn(
          tx,
          roleId,
          permissionIds,
          options
        );
        await recordRolePermissionsChanged(
          tx,
          this.roleRows(),
          options.by,
          roleId,
          held
        );
      });

      await afterRoleGrantsChanged(roleId);

      return this.listRolePermissions(roleId);
    });
  }

  /**
   * Whether `roleId` already holds exactly what
   * {@link setRolePermissions} would set it to, answered by one read outside
   * any transaction: a caller setting several roles together asks this first,
   * and opens no transaction where every role is settled.
   */
  async rolePermissionsSettled(
    roleId: string,
    permissionIds: string[],
    options: { leaveOrphanedGrants?: boolean; keep?: ReadonlySet<string> } = {}
  ): Promise<boolean> {
    return (await this.readSettled(roleId, permissionIds, options)).settled;
  }

  /**
   * {@link setRolePermissions}'s replacement on `tx`, a transaction the
   * caller holds, for a caller that sets several roles' grants in one
   * transaction with a write of its own, so all of them commit or roll back
   * together. Returns whether the role's grants changed.
   *
   * The caller runs inside `changingRoleGrants` and, once its transaction has
   * committed, calls `afterRoleGrantsChanged` for each role this changed, as
   * {@link setRolePermissions} does for its one.
   */
  replaceRolePermissionsOn(
    tx: TransactionContext,
    roleId: string,
    permissionIds: string[],
    options: { leaveOrphanedGrants?: boolean; keep?: ReadonlySet<string> } = {}
  ): Promise<boolean> {
    return this.replaceOn(tx, roleId, permissionIds, options).then(
      result => result.changed
    );
  }

  /**
   * The read {@link setRolePermissions} answers an unchanged set with: the
   * role's assignments, and whether they are already what `permissionIds`
   * sets them to.
   */
  private async readSettled(
    roleId: string,
    permissionIds: string[],
    options: { leaveOrphanedGrants?: boolean; keep?: ReadonlySet<string> }
  ): Promise<{ settled: boolean; before: Assignment[] }> {
    // A retired `manage-` permission is stored as the plain four it stands
    // for, so a role set with one, a preset's at each boot included, never
    // holds it again once converted. Read here only to see whether anything
    // changes; a change is stored as normalized again under the locks below.
    const unchangedIf = new Set(
      await storedAsPlain(
        this.adapter,
        permissionIds,
        this.adapter.getCapabilities().maxParamsPerQuery
      )
    );

    // Read first, outside any transaction: once a preset has settled, every
    // boot of every instance asks this with nothing to change, and the answer
    // costs one read rather than a lock and a rewrite. Compared by the rows'
    // own permission ids, so an assignment whose permission no longer exists
    // counts as held and is removed below. MySQL's table declares no foreign
    // key, so such a row can be there.
    const before = await this.readAssignments(roleId);
    const heldBefore = new Set(before.map(row => row.permissionId));
    // Only the held orphans are known from this read. A wanted id not held
    // counts as an addition here, so a set that would add an orphan goes on
    // to the transaction, which reads every id's mark and leaves it out.
    const wantedBefore = options.leaveOrphanedGrants
      ? leavingOrphans(
          unchangedIf,
          heldBefore,
          new Set(
            before
              .filter(row => row.permission?.orphanedAt != null)
              .map(row => row.permissionId)
          )
        )
      : unchangedIf;
    // A kept permission the role holds counts as wanted here, as the
    // replacement will keep it; the transaction re-derives the kept ones
    // under the role's lock, so an answer taken before a concurrent change
    // costs a rewrite and never a wrong one.
    const wanted =
      options.keep === undefined || options.keep.size === 0
        ? wantedBefore
        : new Set([
            ...wantedBefore,
            ...before
              .filter(
                row =>
                  row.permission !== null &&
                  row.permission !== undefined &&
                  options.keep !== undefined &&
                  options.keep.has(
                    `${row.permission.action.toLowerCase()}:${row.permission.resource.toLowerCase()}`
                  )
              )
              .map(row => row.permissionId),
          ]);
    return { settled: sameMembers(heldBefore, wanted), before };
  }

  /**
   * Replace `roleId`'s grants with `permissionIds` on `tx`, by difference,
   * under the lock on the role's row. Returns whether anything changed, and
   * what the role held when the lock was taken, read under it.
   */
  private async replaceOn(
    tx: TransactionContext,
    roleId: string,
    permissionIds: string[],
    options: { leaveOrphanedGrants?: boolean; keep?: ReadonlySet<string> }
  ): Promise<{
    changed: boolean;
    held: LockedBaseline<ReadonlySet<string>>;
  }> {
    // Each statement binds no more parameters than the adapter says one query
    // may: one per id plus the role's for a removal, and up to one per column
    // for each inserted row, defaults included (`insertAssignments`).
    const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;

    // Serialises writers to this role: a second writer waits, then reads what
    // the first committed and applies only what is still different. Columns
    // are named as the schema declares them, which is how the adapter reads a
    // where clause and returns a row.
    await tx.lockRow("roles", roleId);
    const stored = await storedAsPlainLocked(tx, permissionIds, maxParams);
    const heldBefore = await this.heldIn(tx, roleId);
    const held = heldBefore.value;
    // Read under the role's lock, so the grants of orphaned permissions
    // are left exactly as this transaction finds them.
    const desired = options.leaveOrphanedGrants
      ? leavingOrphans(
          stored,
          held,
          await this.orphanedIn(tx, [...new Set([...stored, ...held])])
        )
      : stored;
    // A kept permission a preset role holds stays held: read under the
    // role's lock, like the rest of this reading, so a removal that
    // committed while this writer waited is respected and only what is
    // still held is kept.
    if (options.keep !== undefined && options.keep.size > 0) {
      for (const id of await this.keptHeldIn(
        tx,
        [...held],
        options.keep,
        maxParams
      )) {
        desired.add(id);
      }
    }

    const extra = [...held].filter(id => !desired.has(id));
    for (const ids of batches(extra, maxParams - 1)) {
      await tx.delete("role_permissions", {
        and: [
          { column: "roleId", op: "=", value: roleId },
          { column: "permissionId", op: "IN", value: ids },
        ],
      });
    }

    const missing = [...desired].filter(id => !held.has(id));

    // Every id added has to name a permission. PostgreSQL and SQLite refuse
    // one that does not through the foreign key; MySQL's table declares
    // none, so it would keep an assignment that grants nothing, which the
    // list leaves out, and the replacement would report success. Thrown here,
    // inside the transaction, so the removal above is undone with it.
    const known = new Set<string>();
    for (const ids of batches(missing, maxParams)) {
      const rows = await tx.select<{ id: string }>("permissions", {
        columns: ["id"],
        where: { and: [{ column: "id", op: "IN", value: ids }] },
      });
      for (const row of rows) known.add(String(row.id));
    }
    const unknown = missing.filter(id => !known.has(id));
    if (unknown.length > 0) {
      throw NextlyError.notFound({
        logContext: { roleId, permissionIds: unknown },
      });
    }

    await this.insertAssignments(tx, roleId, missing);
    return {
      changed: extra.length > 0 || missing.length > 0,
      held: heldBefore,
    };
  }

  /**
   * Which of `permissionIds` name a permission marked orphaned, read on
   * transaction `tx` in statements that bind no more parameters than one
   * query may.
   */
  private async orphanedIn(
    tx: TransactionContext,
    permissionIds: readonly string[]
  ): Promise<Set<string>> {
    const orphaned = new Set<string>();
    const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;
    for (const ids of batches(permissionIds, maxParams)) {
      const rows = await tx.select<{ id: string; orphanedAt: unknown }>(
        "permissions",
        {
          columns: ["id", "orphanedAt"],
          where: { and: [{ column: "id", op: "IN", value: ids }] },
        }
      );
      for (const row of rows) {
        if (row.orphanedAt != null) orphaned.add(String(row.id));
      }
    }
    return orphaned;
  }

  /**
   * The ids of `permissionIds` whose permission's key (`action:resource`, in
   * lower case, as `auth/preset-reach` matches declarations by) is named in
   * `keep`, read on transaction `tx` in statements that bind no more
   * parameters than one query may: the flagged permissions a role holds,
   * read under the role's lock with the rest of a replacement's reading.
   */
  private async keptHeldIn(
    tx: TransactionContext,
    permissionIds: readonly string[],
    keep: ReadonlySet<string>,
    maxParams: number
  ): Promise<Set<string>> {
    const kept = new Set<string>();
    for (const ids of batches(permissionIds, maxParams)) {
      if (ids.length === 0) continue;
      const rows = await tx.select<{
        id: string;
        action: string;
        resource: string;
      }>("permissions", {
        columns: ["id", "action", "resource"],
        where: { and: [{ column: "id", op: "IN", value: ids }] },
      });
      for (const row of rows) {
        const key = `${String(row.action).toLowerCase()}:${String(
          row.resource
        ).toLowerCase()}`;
        if (keep.has(key)) kept.add(String(row.id));
      }
    }
    return kept;
  }

  /**
   * Lock the account of who is making a change to a role's permissions in
   * `tx`, before the role's row (see `lockSecurityActor`).
   */
  private lockActor(tx: unknown, by: RoleChangeBy): Promise<void> {
    return lockSecurityActor(
      drizzleHandleOf(tx),
      rowLockServer(this.adapter, this.dialect),
      this.tables.users,
      by ?? undefined
    );
  }

  /**
   * The tables role rows read names from, with this database's parameter
   * limit, so a read of many ids is split (`role-change-rows`).
   */
  private roleRows(): RoleRowTables {
    return roleRowTablesOf(this.tables, this.adapter, this.dialect);
  }

  /**
   * The permission ids `roleId` holds, read on transaction `tx` after its
   * writer took the lock on the role's row every writer of its grants takes
   * first. A locking read of the assignments too, so on MySQL it reads what
   * is committed now rather than a snapshot fixed before the lock was won:
   * what a role row says the save gave and took is compared with it.
   */
  private async heldIn(
    tx: TransactionContext,
    roleId: string
  ): Promise<LockedBaseline<Set<string>>> {
    const rows = await LockedBaseline.select<{ permissionId: string }>(
      tx,
      "role_permissions",
      {
        columns: ["permissionId"],
        where: this.whereEq("roleId", roleId),
      }
    );
    return LockedBaseline.derive(
      rows,
      read => new Set(read.map(row => String(row.permissionId)))
    );
  }

  /**
   * Assigns `permissionIds` to `roleId` on transaction `tx`, each statement
   * binding no more parameters than the adapter says one query may. Through
   * Drizzle, on the transaction's connection, so the schema's own defaults
   * apply: SQLite's `created_at` is filled by the table definition, which an
   * insert by table name leaves as NULL.
   */
  private async insertAssignments(
    tx: TransactionContext,
    roleId: string,
    permissionIds: readonly string[]
  ): Promise<void> {
    const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;
    const paramsPerRow = Object.keys(
      getColumns(this.tables.rolePermissions)
    ).length;
    const drizzle = tx.getDrizzle<RBACDatabaseInstance>();
    for (const ids of batches(permissionIds, maxParams / paramsPerRow)) {
      await drizzle.insert(this.tables.rolePermissions).values(
        ids.map(permissionId => ({
          id: randomUUID(),
          roleId,
          permissionId,
        }))
      );
    }
  }

  /**
   * Adds to the role the permissions `pick` chooses among `wanted`, in one
   * transaction under the lock on the role's row that every writer of its
   * permissions takes, so none lands between the choice and the add.
   *
   * Each wanted permission is named by its id and the action and resource it
   * is meant to grant. Its row is locked and read again here, and one whose
   * row is gone or now grants something else is left out: an id looked up
   * before the transaction may since have been edited into another
   * permission. `pick` is handed the ids still as wanted and the
   * transaction's executor, so what it records commits or rolls back with the
   * add; it returns the ids to add, and one the role holds already is left as
   * it is rather than added twice.
   *
   * @returns The permission ids added
   */
  async addRolePermissionsOnce(
    roleId: string,
    wanted: ReadonlyArray<{ id: string; action: string; resource: string }>,
    pick: (
      ids: readonly string[],
      executor: unknown
    ) => Promise<readonly string[]>
  ): Promise<string[]> {
    // The content expiry this change owes is queued before it is written.
    return changingRoleGrants(async () => {
      let added: string[] = [];
      await this.adapter.transaction(async tx => {
        await tx.lockRow("roles", roleId);
        const held = (await this.heldIn(tx, roleId)).value;
        const asWanted = await this.stillAsWanted(tx, wanted);
        const picked = new Set(await pick(asWanted, tx.getDrizzle()));
        added = asWanted.filter(id => picked.has(id) && !held.has(id));
        await this.insertAssignments(tx, roleId, added);
      });
      if (added.length > 0) await afterRoleGrantsChanged(roleId);
      return added;
    });
  }

  /**
   * Stores what the role holds as the plain permissions a retired `manage-`
   * one stands for, under the lock on the role's row every writer of its
   * permissions takes: each retired one held is replaced by the plain four on
   * its resource. Whether anything changed; a role with none changes nothing,
   * so a second conversion finds nothing to do.
   */
  async convertRetiredManage(
    roleId: string,
    options: { recheckReleases?: boolean } = {}
  ): Promise<boolean> {
    // The content expiry this change owes is queued before it is written.
    return changingRoleGrants(async () => {
      const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;
      let changed = false;
      await this.adapter.transaction(async tx => {
        await tx.lockRow("roles", roleId);
        const held = (await this.heldIn(tx, roleId)).value;
        const desired = await storedAsPlainLocked(tx, [...held], maxParams);
        const removed = [...held].filter(id => !desired.has(id));
        const added = [...desired].filter(id => !held.has(id));
        if (removed.length === 0 && added.length === 0) return;
        for (const ids of batches(removed, maxParams - 1)) {
          await tx.delete("role_permissions", {
            and: [
              { column: "roleId", op: "=", value: roleId },
              { column: "permissionId", op: "IN", value: ids },
            ],
          });
        }
        await this.insertAssignments(tx, roleId, added);
        changed = true;
      });
      if (changed) await afterRoleGrantsChanged(roleId, options);
      return changed;
    });
  }

  /**
   * Takes off the role the permissions `pick` chooses among `unwanted`, in one
   * transaction under the same lock on the role's row as
   * {@link addRolePermissionsOnce}, so no edit of its permissions lands
   * between the choice and the removal.
   *
   * Each permission is named by its id and the action and resource it is
   * taken back for, and its row is locked and read again here, as when adding:
   * one whose row now grants something else is left on the role, since the id
   * was looked up before the transaction. `pick` is handed the ids still as
   * named that the role holds, and the transaction's executor, so what it
   * records commits or rolls back with the removal; it returns the ids to
   * remove.
   *
   * @returns The permission ids removed
   */
  async withdrawRolePermissions(
    roleId: string,
    unwanted: ReadonlyArray<{ id: string; action: string; resource: string }>,
    pick: (
      held: readonly string[],
      executor: unknown
    ) => Promise<readonly string[]>
  ): Promise<string[]> {
    // The content expiry this change owes is queued before it is written.
    return changingRoleGrants(async () => {
      let removed: string[] = [];
      await this.adapter.transaction(async tx => {
        await tx.lockRow("roles", roleId);
        const held = (await this.heldIn(tx, roleId)).value;
        const holding = (await this.stillAsWanted(tx, unwanted)).filter(id =>
          held.has(id)
        );
        if (holding.length === 0) return;
        const picked = new Set(await pick(holding, tx.getDrizzle()));
        removed = holding.filter(id => picked.has(id));
        const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;
        for (const batch of batches(removed, maxParams - 1)) {
          await tx.delete("role_permissions", {
            and: [
              { column: "roleId", op: "=", value: roleId },
              { column: "permissionId", op: "IN", value: batch },
            ],
          });
        }
      });
      if (removed.length > 0) await afterRoleGrantsChanged(roleId);
      return removed;
    });
  }

  /**
   * The ids among `wanted` whose permission row, locked on transaction `tx`,
   * still grants the action and resource it is named for.
   */
  private async stillAsWanted(
    tx: TransactionContext,
    wanted: ReadonlyArray<{ id: string; action: string; resource: string }>
  ): Promise<string[]> {
    const ids = [...new Set(wanted.map(({ id }) => id))];
    for (const id of ids) await tx.lockRow("permissions", id);
    const maxParams = this.adapter.getCapabilities().maxParamsPerQuery;
    const rows = new Map<string, { action: string; resource: string }>();
    for (const batch of batches(ids, maxParams)) {
      for (const row of await tx.select<{
        id: string;
        action: string;
        resource: string;
      }>("permissions", {
        columns: ["id", "action", "resource"],
        where: { and: [{ column: "id", op: "IN", value: batch }] },
      })) {
        rows.set(String(row.id), row);
      }
    }
    return ids.filter(id => {
      const row = rows.get(id);
      return wanted.some(
        want =>
          want.id === id &&
          row?.action === want.action &&
          row?.resource === want.resource
      );
    });
  }

  /**
   * List all permissions assigned to a role.
   *
   * @param roleId - Role ID to list permissions for
   * @returns Array of permission objects with id, action, resource
   */
  async listRolePermissions(
    roleId: string
  ): Promise<Array<{ id: string; action: string; resource: string }>> {
    return named(await this.readAssignments(roleId));
  }

  /** The role's assignment rows, each with its permission where one exists. */
  private async readAssignments(roleId: string): Promise<Assignment[]> {
    return (this.db as RBACDatabaseInstance).query.rolePermissions.findMany({
      where: { roleId: roleId },
      with: {
        permission: {
          columns: {
            id: true,
            action: true,
            resource: true,
            // Read so a set that leaves orphaned grants alone can tell, from
            // this one read, that it has nothing to change.
            orphanedAt: true,
          },
        },
      },
    });
  }
}

/** An assignment row, and the permission it names when that still exists. */
type Assignment = {
  permissionId: string;
  permission?: {
    action: string;
    resource: string;
    orphanedAt?: unknown;
  } | null;
};

/**
 * The permissions the assignments name. An assignment whose permission is gone
 * names nothing a caller could act on, so it is left out rather than read
 * through a missing row.
 */
function named(
  assignments: readonly Assignment[]
): Array<{ id: string; action: string; resource: string }> {
  return assignments.flatMap(({ permissionId, permission }) =>
    permission
      ? [
          {
            id: permissionId,
            action: permission.action,
            resource: permission.resource,
          },
        ]
      : []
  );
}

/**
 * The set a role is brought to when grants of orphaned permissions are left
 * as they are: `wanted`, less any orphan the role does not hold, plus every
 * orphan it does. The one statement of that rule, so the read that decides
 * whether anything changes and the write that changes it cannot disagree.
 */
function leavingOrphans(
  wanted: ReadonlySet<string>,
  held: ReadonlySet<string>,
  orphaned: ReadonlySet<string>
): Set<string> {
  const result = new Set<string>();
  for (const id of wanted)
    if (!orphaned.has(id) || held.has(id)) result.add(id);
  for (const id of orphaned) if (held.has(id)) result.add(id);
  return result;
}

/** Whether two sets hold the same members. */
function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const member of a) if (!b.has(member)) return false;
  return true;
}
