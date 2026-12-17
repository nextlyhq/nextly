import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { and, eq } from "drizzle-orm";

import type {
  DatabaseError,
  RBACDatabaseInstance,
  RoleInheritanceInsertData,
} from "@nextly/types/rbac-operations";

import { NextlyError } from "../../../errors";
import { BaseService } from "../../../services/base-service";
import type { Logger } from "../../../services/shared";
import { rowLockServer } from "../../audit/audit-log-writer";
import {
  refuseRemovingLastSuperAdmin,
  type LastSuperAdminTx,
} from "../../users/services/last-super-admin";

import { refuseLinkingPublicRole } from "./public-role";
import {
  inheritsOf,
  recordRoleUpdated,
  type RoleChangeBy,
  type RoleRowTables,
  roleRowTablesOf,
} from "./role-change-rows";
import { listDescendantRoleIds } from "./role-descendants";
import {
  afterRoleGrantsChanged,
  changingRoleGrants,
} from "./role-grants-changed";
import { MAX_ROLE_HIERARCHY_DEPTH, walkRoleGraph } from "./role-graph";
import { lockSecurityActor } from "./security-actor";
import { refuseGrantingSuperAdmin } from "./super-admin-grant";

/**
 * RoleInheritanceService handles role hierarchy management.
 *
 * Responsibilities:
 * - Add parent-child role relationships
 * - Remove role inheritance relationships
 * - List ancestor roles (parents, grandparents, etc.)
 * - List descendant roles (children, grandchildren, etc.)
 * - Prevent circular inheritance (cycle detection)
 *
 * Role hierarchy enables permission inheritance:
 * - Child roles inherit permissions from parent roles
 * - Multi-level inheritance is supported (child → parent → grandparent)
 * - Cycles are forbidden to maintain consistency
 *
 * @example
 * ```typescript
 * const service = new RoleInheritanceService(adapter, logger);
 * await service.addRoleInheritance(childRoleId, parentRoleId);
 * const ancestors = await service.listAncestorRoles(roleId);
 * ```
 */
export class RoleInheritanceService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * Add a parent-child role inheritance relationship.
   *
   * The child role will inherit all permissions from the parent role.
   * Multi-level inheritance is supported.
   *
   * @param childRoleId - Child role ID (inherits from parent)
   * @param parentRoleId - Parent role ID (provides permissions)
   * @param by - Who is making the change, named by the parent role's
   *   `role-updated` row; see `role-change-rows` for `null` and none
   * @throws Error if self-inheritance or cycle would be created
   */
  async addRoleInheritance(
    requestedChildRoleId: string,
    requestedParentRoleId: string,
    by?: RoleChangeBy
  ): Promise<void> {
    // Judged and written as the roles' rows spell their ids. MySQL matches
    // ids case-insensitively, so a request can name a role in another case:
    // compared as given, a role named twice in two spellings would pass as
    // two roles, and the row written would carry an id other than the role's.
    const childRoleId = await this.storedRoleId(requestedChildRoleId);
    const parentRoleId = await this.storedRoleId(requestedParentRoleId);
    if (childRoleId === parentRoleId) throw new Error("INHERIT_SELF_FORBIDDEN");
    // The Public role is never joined to inheritance, on either side: it
    // would pass visitors' grants to another role, or another role's to
    // visitors.
    await refuseLinkingPublicRole(
      this.db as LastSuperAdminTx,
      this.dialect,
      [childRoleId, parentRoleId],
      "inherit",
      { childRoleId, parentRoleId }
    );
    await this.refuseEditingSystemRole(parentRoleId);
    if (await this.willCreateCycle(childRoleId, parentRoleId))
      throw new Error("INHERIT_CYCLE_FORBIDDEN");

    // The content expiry this change owes is queued before it is written; the
    // checks above refuse a request before anything is queued.
    return changingRoleGrants(async () => {
      // One transaction for the decision and the write. The parent comes to
      // confer whatever the child does, so inheriting a role that confers
      // super-admin is giving it: asked first, under the lock every change to
      // who is a super-admin takes, so no concurrent change lands in between.
      await this.withTransaction(async tx => {
        await refuseGrantingSuperAdmin(
          tx as LastSuperAdminTx,
          this.dialect,
          [childRoleId],
          { parentRoleId, childRoleId }
        );
        // After the super-admin lock, before the role's own rows. What the
        // role inherited is read under the exclusive lock on its row, which
        // every edit of what it inherits takes, so none commits between this
        // read and the write below.
        await this.lockActor(tx, by);
        const inheritsBefore = await inheritsOf(
          tx,
          this.roleRows(),
          parentRoleId
        );
        const txDb = tx as RBACDatabaseInstance;
        const { roleInherits } = this.tables;

        // Already inherited: nothing to add, and no duplicate to fail on.
        // Answered from the reading taken under the role's lock, not a plain
        // read: on MySQL a plain read answers from the snapshot the checks
        // above fixed, which can predate the inheritance being taken off
        // while this waited, and the add would then be dropped. Ids compared
        // as the database matches them (case-insensitively on MySQL).
        const sameId =
          this.dialect === "mysql"
            ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
            : (a: string, b: string) => a === b;
        if ([...inheritsBefore.value].some(id => sameId(id, childRoleId))) {
          return;
        }

        const id = `${parentRoleId}::${childRoleId}`;
        try {
          const inheritanceData: RoleInheritanceInsertData = {
            id,
            childRoleId,
            parentRoleId,
          };
          const insert = txDb.insert(roleInherits).values(inheritanceData);
          if (typeof insert.onConflictDoNothing === "function") {
            await insert.onConflictDoNothing();
          } else {
            await insert;
          }
        } catch (e: unknown) {
          const error = e as DatabaseError;
          const code = String(error?.code || "");
          const msg = String(error?.message || "").toLowerCase();
          if (!(code === "ER_DUP_ENTRY" || msg.includes("duplicate"))) throw e;
        }
        // Read back rather than assumed: a duplicate another request wrote
        // first leaves nothing this one added, and no row.
        await recordRoleUpdated(tx, this.roleRows(), by, parentRoleId, {
          inheritsBefore,
        });
      });

      await afterRoleGrantsChanged(childRoleId);
    });
  }

  /**
   * Remove a parent-child role inheritance relationship.
   *
   * @param childRoleId - Child role ID
   * @param parentRoleId - Parent role ID
   * @param by - Who is making the change, as for {@link addRoleInheritance}
   */
  async removeRoleInheritance(
    childRoleId: string,
    parentRoleId: string,
    by?: RoleChangeBy
  ): Promise<void> {
    await this.refuseEditingSystemRole(parentRoleId);
    // The content expiry this change owes is queued before it is written; the
    // checks above refuse a request before anything is queued.
    return changingRoleGrants(async () => {
      // In a transaction of its own, under the lock every change to who is a
      // super-admin takes: the role's holders may be super-admins only through
      // this inheritance, and the last of them is kept.
      await this.withTransaction(async tx => {
        await refuseRemovingLastSuperAdmin(
          tx as LastSuperAdminTx,
          this.tables,
          this.dialect,
          { kind: "removeInheritance", parentRoleId, childRoleId }
        );
        // What the role inherited, under the exclusive lock on its row (as
        // when adding).
        await this.lockActor(tx, by);
        const inheritsBefore = await inheritsOf(
          tx,
          this.roleRows(),
          parentRoleId
        );
        await (tx as RBACDatabaseInstance)
          .delete(this.tables.roleInherits)
          .where(
            and(
              eq(this.tables.roleInherits.childRoleId, childRoleId),
              eq(this.tables.roleInherits.parentRoleId, parentRoleId)
            )
          );
        await recordRoleUpdated(tx, this.roleRows(), by, parentRoleId, {
          inheritsBefore,
        });
      });

      await afterRoleGrantsChanged(childRoleId);
    });
  }

  /**
   * Refuse a change to what a system role inherits.
   *
   * A role's inheritance is part of the role, and a system role is one core
   * seeds and keeps as it is: role update refuses to change one, and this is
   * the same refusal for the inheritance routes.
   *
   * @throws {NextlyError} `forbidden` when `roleId` is a system role.
   */
  /**
   * Lock the account of who is making an inheritance change in `tx`, before
   * the role's own rows (see `lockSecurityActor`).
   */
  private lockActor(tx: unknown, by: RoleChangeBy): Promise<void> {
    return lockSecurityActor(
      tx,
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

  /** `id` as its role's row spells it, or as given when no role has it. */
  private async storedRoleId(id: string): Promise<string> {
    const { roles } = this.tables;
    const [role] = (await (this.db as LastSuperAdminTx)
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.id, id))
      .limit(1)) as Array<{ id: unknown }>;
    return role ? String(role.id) : id;
  }

  private async refuseEditingSystemRole(roleId: string): Promise<void> {
    const { roles } = this.tables;
    const [role] = (await (this.db as LastSuperAdminTx)
      .select({ isSystem: roles.isSystem })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1)) as Array<{ isSystem: unknown }>;
    if (role && Boolean(role.isSystem)) {
      throw NextlyError.builtIn({
        thing: "role",
        change: "change",
        logContext: { reason: "system-role-immutable", roleId },
      });
    }
  }

  /**
   * List all ancestor roles (parents, grandparents, etc.) for a given role.
   *
   * Uses breadth-first traversal to find all roles in the hierarchy above this role.
   * Note: The starting roleId is NOT included in the results - only its ancestors.
   *
   * Safety limit: Stops after visiting MAX_ROLE_HIERARCHY_DEPTH roles to prevent infinite loops.
   *
   * @param roleId - Role ID to find ancestors for
   * @returns Array of ancestor role IDs (excluding the starting roleId)
   */
  async listAncestorRoles(roleId: string): Promise<string[]> {
    return this.listAncestorRolesOfAll([roleId]);
  }

  /**
   * Every ancestor of any of `roleIds`, in one breadth-first walk up from all
   * of them together: a read per level of the hierarchy (per 50 roles), not a
   * walk per role. A starting role is included only where it is an ancestor
   * of another. {@link listAncestorRoles} is this asked of one role.
   *
   * Safety limit: MAX_ROLE_HIERARCHY_DEPTH roles visited per starting role,
   * the bound a walk from each alone would have.
   */
  async listAncestorRolesOfAll(roleIds: readonly string[]): Promise<string[]> {
    if (roleIds.length === 0) return [];
    // Up the inheritance, as far as the limit reaches: a list, so a walk cut
    // short is the part it reached.
    const { ids } = await walkRoleGraph(
      roleIds,
      async batch =>
        (
          await (this.db as RBACDatabaseInstance).query.roleInherits.findMany({
            where: { childRoleId: { in: [...batch] } },
            columns: { parentRoleId: true },
          })
        ).map(r => r.parentRoleId),
      {
        seedsVisited: false,
        limit: MAX_ROLE_HIERARCHY_DEPTH * new Set(roleIds).size,
      }
    );
    return ids;
  }

  /**
   * List all descendant roles (children, grandchildren, etc.) for a given role.
   *
   * Uses breadth-first traversal to find all roles in the hierarchy below this role.
   * Note: The starting roleId is NOT included in the results - only its descendants.
   *
   * Safety limit: Stops after visiting MAX_ROLE_HIERARCHY_DEPTH roles to prevent infinite loops.
   *
   * @param roleId - Role ID to find descendants for
   * @returns Array of descendant role IDs (excluding the starting roleId)
   */
  async listDescendantRoles(roleId: string): Promise<string[]> {
    return listDescendantRoleIds(
      this.db as LastSuperAdminTx,
      this.dialect,
      roleId
    );
  }

  private async willCreateCycle(
    childRoleId: string,
    parentRoleId: string
  ): Promise<boolean> {
    // Adding edge child<-parent would create a cycle if child is an ancestor of parent
    const ancestorsOfParent = await this.listAncestorRoles(parentRoleId);
    return ancestorsOfParent.includes(childRoleId);
  }
}
