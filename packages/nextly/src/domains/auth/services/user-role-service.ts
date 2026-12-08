import { randomUUID } from "crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { and, eq, inArray, not } from "drizzle-orm";

import type {
  RBACDatabaseInstance,
  UserRoleInsertData,
} from "@nextly/types/rbac-operations";

import type { RequestActor } from "../../../auth/request-actor";
import { getDialectTables } from "../../../database";
import { toDbError } from "../../../database/errors";
import { getService } from "../../../di";
import { NextlyError } from "../../../errors";
import { BaseService } from "../../../services/base-service";
import { invalidatePermissionCache } from "../../../services/lib/permissions";
import {
  roleAssignmentInForce,
  userRoleAssignmentsInForce,
} from "../../../services/lib/role-assignments";
import type { Logger } from "../../../services/shared";
import { affectedRowCount } from "../../../shared/lib/affected-row-count";
import { requireFilterValue } from "../../../shared/lib/require-filter-value";
import { isUniqueViolation } from "../../../shared/lib/unique-violation";
import {
  buildAuditLogWriter,
  rowLockServer,
  type AuditEvent,
} from "../../audit/audit-log-writer";
import { stopReleasesHolding } from "../../releases/early-stop";
import {
  refuseRemovingLastSuperAdmin,
  type LastSuperAdminTx,
} from "../../users/services/last-super-admin";

import {
  invalidateApiKeyPermissionsCache,
  securityActorColumns,
  type SecurityActor,
} from "./api-key-service";
import { recordPeopleChange } from "./people-change-row";
import { refuseLinkingPublicRole } from "./public-role";
import { lockAccountsInOrder } from "./security-actor";
import { refuseGrantingSuperAdmin } from "./super-admin-grant";

/**
 * UserRoleService handles user-role assignment management.
 *
 * Responsibilities:
 * - Assign roles to users (with optional expiration)
 * - Remove role assignments from users
 * - List all roles assigned to a user
 * - List role names for a user
 *
 * @example
 * ```typescript
 * const service = new UserRoleService(adapter, logger);
 * await service.assignRoleToUser(userId, roleId, { expiresAt: new Date('2025-12-31') });
 * ```
 */
/** Lazily-resolved apiKeys table for the configured dialect. Matches the pattern in services/lib/permissions.ts. */
let _apiKeysTable: ReturnType<typeof getDialectTables>["apiKeys"] | null = null;
function getApiKeysTable() {
  if (!_apiKeysTable) {
    _apiKeysTable = getDialectTables().apiKeys;
  }
  return _apiKeysTable;
}

/** A role as its security rows name it: its id and its slug. */
interface RoleNamed {
  id: string;
  slug: string;
}

/**
 * The security row for a role given to or taken from `userId`, in the
 * change's transaction `tx`. Never fails the change: the writer absorbs its
 * own failures.
 *
 * Names the role by id and slug and the expiry where one is set. A key is
 * named by its maker, as the security log names every key's action, with the
 * key itself in the metadata.
 */
async function recordRoleChange(
  tx: unknown,
  kind: "role-assigned" | "role-revoked",
  by: SecurityActor | undefined,
  userId: string,
  role: RoleNamed,
  expiresAt?: Date | string | null
): Promise<void> {
  const metadata: Record<string, unknown> = {
    roleId: role.id,
    role: role.slug,
  };
  const ends = expiresAt == null ? undefined : new Date(expiresAt);
  // An expiry that is not a moment is not recorded as one.
  if (ends && !Number.isNaN(ends.getTime())) {
    metadata.expiresAt = ends.toISOString();
  }
  await recordPeopleChange(tx, kind, by, { targetUserId: userId, metadata });
}

/**
 * The security row for an account deleted, in the deletion's transaction
 * `tx`, written by the deletion once it has erased the person: it names who
 * deleted them and the deleted account's id, and nothing that identifies the
 * person. A key that deleted it is named by its maker, with the key's id in
 * the metadata; `by` is that actor, as {@link securityActorFor} read it. A row
 * that cannot be stored never fails the deletion.
 */
export async function recordUserDeleted(
  tx: unknown,
  actor: RequestActor | undefined,
  by: SecurityActor | undefined,
  deletedUserId: string
): Promise<void> {
  const metadata: Record<string, unknown> = {};
  const event: AuditEvent = {
    kind: "user-deleted",
    targetUserId: deletedUserId,
    ...securityActorColumns(by, metadata),
  };
  // A key no row names any more is still recorded as a key, with neither a
  // maker nor an id: the id it carried may be its maker's own, which an
  // actor built without a key id falls back to.
  if (!by && actor?.type === "apiKey") event.actorKind = "apiKey";
  if (Object.keys(metadata).length > 0) event.metadata = metadata;
  await buildAuditLogWriter(getService as (name: string) => unknown).write(
    event,
    { tx }
  );
}

/**
 * Who made a change to people or their access, as its security row names
 * them: a person, or a key with its maker's account; none for trusted server
 * code. Read in `tx` before the change locks the rows it writes, so the
 * change can lock this account first, as every such change does.
 */
export async function securityActorFor(
  tx: unknown,
  actor: RequestActor | undefined
): Promise<SecurityActor | undefined> {
  if (actor?.id === undefined) return undefined;
  if (actor.type === "user") return { userId: actor.id, actor };
  if (actor.type !== "apiKey") return undefined;
  const apiKeys = getApiKeysTable();
  const [key] = (await (tx as LastSuperAdminTx)
    .select({ userId: apiKeys.userId })
    .from(apiKeys)
    .where(eq(apiKeys.id, actor.id))
    .limit(1)) as Array<{ userId: unknown }>;
  return key ? { userId: String(key.userId), actor } : undefined;
}

export class UserRoleService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * Assign a role to a user.
   *
   * @param userId - User ID to assign role to
   * @param roleId - Role ID to assign
   * @param opts - Optional expiration date, and who is making the change,
   *   which the change's security row names
   * @returns Success/failure status
   */
  async assignRoleToUser(
    userId: string,
    roleId: string,
    opts?: { expiresAt?: Date | string; by?: SecurityActor }
  ): Promise<{ success: boolean; statusCode: number; message: string }> {
    try {
      const { roles } = this.tables;

      const user = await (
        this.db as RBACDatabaseInstance
      ).query.users.findFirst({
        columns: { id: true },
        where: { id: requireFilterValue(userId, "userId") },
      });

      if (!user) {
        return { success: false, statusCode: 404, message: "User not found" };
      }

      const roleRow = await this.db
        .select({ id: roles.id, slug: roles.slug })
        .from(roles)
        .where(eq(roles.id, roleId))
        .limit(1);

      if (!roleRow || roleRow.length === 0) {
        return { success: false, statusCode: 404, message: "Role not found" };
      }

      // Written as the rows spell them. MySQL matches ids case-insensitively,
      // so the request's spelling can differ from the row's own, and a stored
      // assignment is read back by comparing ids.
      const storedUserId = String(user.id);
      const storedRoleId = String(roleRow[0].id);
      // The Public role is what visitors hold, never anyone's role.
      await refuseLinkingPublicRole(
        this.db as LastSuperAdminTx,
        this.dialect,
        [storedRoleId],
        "assign",
        { userId: storedUserId }
      );
      const { userRoles } = this.tables;
      const userRoleData: UserRoleInsertData = {
        id: randomUUID(),
        userId: storedUserId,
        roleId: storedRoleId,
        expiresAt: opts?.expiresAt ?? null,
      };

      // One transaction for the decision and the write. Whether this role
      // confers super-admin is asked under the lock every change to that takes,
      // so a concurrent change to the role's inheritance can't land between the
      // answer and the insert. On SQLite it goes through the adapter: a plain
      // insert made while another request's transaction is open would run
      // inside it and be undone by its rollback.
      const alreadyHeld = await this.withTransaction(async tx => {
        const txDb = tx as RBACDatabaseInstance;
        await refuseGrantingSuperAdmin(
          tx as LastSuperAdminTx,
          this.dialect,
          [storedRoleId],
          { userId: storedUserId, roleId: storedRoleId }
        );
        // After the super-admin lock, before the assignment's own rows.
        await this.lockActor(tx, opts?.by, storedUserId);
        // One moment for the check and the replacement below, so the row this
        // request found lapsed is the row it replaces. Taken once the lock is
        // held: a role that lapsed while this request waited for it grants
        // nothing, and is given again rather than answered as held.
        const now = new Date();

        // "Already assigned" means held now. An assignment that has lapsed
        // grants nothing, so answering 409 for it left the role impossible to
        // give again while every check refused it.
        const held = await (tx as LastSuperAdminTx)
          .select({ id: userRoles.id })
          .from(userRoles)
          .where(
            and(
              userRoleAssignmentsInForce(userRoles, storedUserId, now),
              eq(userRoles.roleId, storedRoleId)
            )
          )
          .limit(1);
        if (held.length > 0) return true;

        // A lapsed assignment of this role is replaced rather than kept beside
        // the new one, since one pair holds one row. Only a lapsed one: on
        // PostgreSQL and MySQL another request can grant the role between the
        // read above and this delete. Deleting every row for the pair removed
        // that completed grant and put this request's expiry in its place; now
        // it stands, and the pair's unique index keeps the insert below from
        // adding a second row beside it.
        await txDb
          .delete(userRoles)
          .where(
            and(
              eq(userRoles.userId, storedUserId),
              eq(userRoles.roleId, storedRoleId),
              not(roleAssignmentInForce(userRoles, now))
            )
          );
        // A grant another request made since the read above is kept, and this
        // one then wrote nothing: the user holds the role already, answered
        // the same on every dialect. PostgreSQL and SQLite skip the row;
        // MySQL, which has no such clause, refuses it on the pair's index.
        let written: number;
        try {
          const insert = txDb
            .insert(this.tables.userRoles)
            .values(userRoleData);
          written = affectedRowCount(
            typeof insert.onConflictDoNothing === "function"
              ? await insert.onConflictDoNothing()
              : await insert,
            this.dialect
          );
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          written = 0;
        }
        if (written === 0) return true;
        // In the grant's transaction, so the row commits with it and a grant
        // rolled back leaves none.
        await recordRoleChange(
          tx,
          "role-assigned",
          opts?.by,
          storedUserId,
          { id: storedRoleId, slug: String(roleRow[0].slug) },
          opts?.expiresAt
        );
        return false;
      });

      if (alreadyHeld) {
        return {
          success: false,
          statusCode: 409,
          message: "Role already assigned to this user",
        };
      }

      // Once the grant commits: inside an enclosing transaction that is its
      // commit. Flushed before it, a check on another connection could cache
      // the user without the role, and keep that answer.
      await this.afterCommit(() => this.invalidateRoleCaches(storedUserId));

      return {
        success: true,
        statusCode: 201,
        message: "Role assigned successfully",
      };
    } catch (error) {
      // Thrown, not reported as a failed result: a refused grant, or a read
      // the decision needed that failed, must refuse the request. A database
      // failure gets the typed error every other write reports.
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Remove a role assignment from a user.
   *
   * @param userId - User ID to remove role from
   * @param roleId - Role ID to remove
   * @param by - Who is making the change, which its security row names
   * @returns Success/failure status
   */
  async unassignRoleFromUser(
    userId: string,
    roleId: string,
    by?: SecurityActor
  ): Promise<{ success: boolean; statusCode: number; message: string }> {
    try {
      // In a transaction of its own, which on SQLite goes through the adapter:
      // a plain delete made while another request's transaction is open runs
      // inside it, and that transaction's rollback would hand the user back
      // the role just taken away. The last active super-admin keeps the role,
      // asked under the lock every removal of one takes, before the delete,
      // and the assignment is looked for under it too, so what was found is
      // what is removed.
      const assigned = await this.withTransaction(async tx => {
        await refuseRemovingLastSuperAdmin(
          tx as LastSuperAdminTx,
          this.tables,
          this.dialect,
          { kind: "unassignRole", userId, roleId }
        );
        // After the super-admin lock, before the assignment's own rows.
        await this.lockActor(tx, by, userId);
        // The ids as the assignment row spells them, for its security row:
        // MySQL matches ids case-insensitively, so the request's spelling
        // can differ from the stored one.
        const existing = await (tx as LastSuperAdminTx)
          .select({
            id: this.tables.userRoles.id,
            userId: this.tables.userRoles.userId,
            roleId: this.tables.userRoles.roleId,
          })
          .from(this.tables.userRoles)
          .where(
            and(
              eq(this.tables.userRoles.userId, userId),
              eq(this.tables.userRoles.roleId, roleId)
            )
          )
          .limit(1);
        if (existing.length === 0) return false;
        const removed = existing[0] as { userId: unknown; roleId: unknown };
        const storedRoleId = String(removed.roleId);
        // Taken only from someone who held it: an assignment that had
        // lapsed granted nothing, so removing it takes nothing away, as a
        // replaced role set counts only the roles in force.
        const wasHeld = await this.heldInForce(
          tx,
          String(removed.userId),
          storedRoleId
        );
        await (tx as RBACDatabaseInstance)
          .delete(this.tables.userRoles)
          .where(
            and(
              eq(this.tables.userRoles.userId, userId),
              eq(this.tables.userRoles.roleId, roleId)
            )
          );
        if (!wasHeld) return true;
        await recordRoleChange(
          tx,
          "role-revoked",
          by,
          String(removed.userId),
          await this.roleNamed(tx, storedRoleId)
        );
        return true;
      });

      if (!assigned) {
        return {
          success: false,
          statusCode: 404,
          message: "Role is not assigned to this user",
        };
      }

      // Once the removal commits, for the same reason as a grant: flushed
      // before it, a check could cache the role as still held.
      await this.afterCommit(() => this.invalidateRoleCaches(userId));

      return {
        success: true,
        statusCode: 200,
        message: "Role unassigned successfully",
      };
    } catch (error) {
      // Thrown, not reported as a failed result: the dispatcher answers any
      // result as a success, so a refusal, or a failed read that rolled the
      // removal back, would tell the caller the role was taken when it was
      // not. A refusal keeps its own status and message; a database failure
      // gets the typed error every other write reports.
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Replace the roles a user holds with `roleIds`, inside the caller's
   * transaction `tx`, so the removal and the re-assignment commit or roll
   * back together. Ids that name no role are skipped. Leaves the caches to
   * the caller, which flushes them with {@link invalidateRoleCaches} once the
   * transaction has committed.
   *
   * Writes one security row in `tx` for each role the user gains
   * (`role-assigned`) and each role in force they lose (`role-revoked`),
   * naming `by` as who made the change. An unchanged set writes none.
   *
   * @returns Whether the user's roles changed.
   */
  async replaceUserRoles(
    userId: string,
    roleIds: readonly string[],
    tx: unknown,
    by?: SecurityActor
  ): Promise<boolean> {
    const db = tx as typeof this.db;
    const { roles, userRoles } = this.tables;
    // Before this method's own rows; the update calling it took the
    // super-admin lock first.
    await this.lockActor(tx, by, userId);
    // The Public role is what visitors hold, never anyone's role.
    await refuseLinkingPublicRole(
      tx as LastSuperAdminTx,
      this.dialect,
      roleIds,
      "assign",
      { userId }
    );
    // Compared against the roles held now. A lapsed assignment counted as
    // held made re-granting that role look like no change, so nothing was
    // written and the role stayed lapsed while the caller believed it given.
    const current = await db
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(userRoleAssignmentsInForce(userRoles, userId, new Date()));
    const requested = new Set(roleIds);
    const held = new Set(
      (current as Array<{ roleId: unknown }>).map(row => String(row.roleId))
    );
    if (
      held.size === requested.size &&
      [...held].every(id => requested.has(id))
    ) {
      return false;
    }
    const existing =
      requested.size > 0
        ? ((await db
            .select({ id: roles.id, slug: roles.slug })
            .from(roles)
            .where(inArray(roles.id, [...requested]))) as Array<{
            id: unknown;
            slug: unknown;
          }>)
        : [];
    await db.delete(userRoles).where(eq(userRoles.userId, userId));
    if (existing.length > 0) {
      const rows: UserRoleInsertData[] = existing.map(role => ({
        id: randomUUID(),
        userId,
        roleId: String(role.id),
        expiresAt: null,
      }));
      await (db as RBACDatabaseInstance).insert(userRoles).values(rows);
    }
    // Compared as the rows spell the ids, the roles held now against the
    // roles written: a role kept is neither given nor taken.
    const written = new Set(existing.map(role => String(role.id)));
    for (const role of existing) {
      const id = String(role.id);
      if (held.has(id)) continue;
      await recordRoleChange(tx, "role-assigned", by, userId, {
        id,
        slug: String(role.slug),
      });
    }
    for (const id of held) {
      if (written.has(id)) continue;
      await recordRoleChange(
        tx,
        "role-revoked",
        by,
        userId,
        await this.roleNamed(tx, id)
      );
    }
    return true;
  }

  /**
   * Lock the account of who is making a role change and the account whose
   * roles change, shared, in ascending id order (`lockAccountsInOrder`): the
   * change's security row checks both, and a change made the other way
   * round at the same moment takes them in the same order.
   */
  private lockActor(
    tx: unknown,
    by: SecurityActor | undefined,
    holderId: string
  ): Promise<void> {
    return lockAccountsInOrder(
      tx,
      rowLockServer(this.adapter, this.dialect),
      this.tables.users,
      [{ userId: by?.userId }, { userId: holderId }]
    );
  }

  /** Whether `userId` holds `roleId` in force now, read in `tx`. */
  private async heldInForce(
    tx: unknown,
    userId: string,
    roleId: string
  ): Promise<boolean> {
    const { userRoles } = this.tables;
    const rows = await (tx as LastSuperAdminTx)
      .select({ id: userRoles.id })
      .from(userRoles)
      .where(
        and(
          userRoleAssignmentsInForce(userRoles, userId, new Date()),
          eq(userRoles.roleId, roleId)
        )
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * The role `roleId` as its security rows name it, read in `tx`. A role
   * whose row cannot be found keeps its id, with an empty slug.
   */
  private async roleNamed(tx: unknown, roleId: string): Promise<RoleNamed> {
    const { roles } = this.tables;
    const [row] = (await (tx as LastSuperAdminTx)
      .select({ slug: roles.slug })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1)) as Array<{ slug: unknown }>;
    return { id: roleId, slug: row ? String(row.slug) : "" };
  }

  /**
   * What follows a committed change to a user's roles. Evict what is cached
   * from them: their permissions, and those of their read-only and
   * full-access API keys, which resolve from the creator's role set. Then
   * check the scheduled releases holding documents this user added, judged
   * on the roles they now hold, so one whose author may no longer publish or
   * unpublish a document stops now rather than at its instant.
   */
  async invalidateRoleCaches(userId: string): Promise<void> {
    await invalidatePermissionCache({ userId });
    await this.invalidateApiKeyCachesForUser(userId);
    await stopReleasesHolding({ authors: [userId] });
  }

  /**
   * List the role IDs a user holds now: assignments with no expiry, or one
   * still ahead. A lapsed assignment grants nothing, so listing it would say
   * the user holds a role that no check gives them.
   *
   * @param userId - User ID to list roles for
   * @returns Array of role IDs
   */
  async listUserRoles(userId: string): Promise<string[]> {
    const { userRoles } = this.tables;
    const rows = await this.db
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(userRoleAssignmentsInForce(userRoles, userId, new Date()));
    return (rows as Array<{ roleId: unknown }>).map(row => String(row.roleId));
  }

  /**
   * List the names of the roles a user holds now, on the same terms as
   * {@link listUserRoles}.
   *
   * @param userId - User ID to list role names for
   * @returns Array of role names
   */
  async listUserRoleNames(userId: string): Promise<string[]> {
    const { roles, userRoles } = this.tables;
    const rows = await this.db
      .select({ name: roles.name })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(userRoleAssignmentsInForce(userRoles, userId, new Date()));
    return (rows as Array<{ name: string | null }>).map(row => row.name ?? "");
  }

  /**
   * Invalidate API key permission caches for all active read-only and full-access
   * keys owned by a user.
   *
   * Called after `assignRoleToUser()` and `unassignRoleFromUser()` because those
   * token types resolve permissions from the creator's current role set. When the
   * role set changes, the cached permission slugs must be evicted so the next
   * request re-resolves them from the updated roles.
   *
   * Role-based keys are NOT invalidated here — their cache is keyed to the assigned
   * role, not to the creator, and is invalidated via RolePermissionService instead.
   *
   * @param userId - The user whose read-only and full-access API key caches to evict
   */
  private async invalidateApiKeyCachesForUser(userId: string): Promise<void> {
    try {
      const apiKeysTable = getApiKeysTable();
      const rows = await this.db
        .select({ id: apiKeysTable.id })
        .from(apiKeysTable)
        .where(
          and(
            eq(apiKeysTable.userId, userId),
            inArray(apiKeysTable.tokenType, ["read-only", "full-access"]),
            eq(apiKeysTable.isActive, true)
          )
        );

      for (const row of rows as Array<{ id: string }>) {
        invalidateApiKeyPermissionsCache(row.id);
      }
    } catch {
      // Cache invalidation failures must never break the mutation path.
      // The 5-minute TTL on the API key cache is the safety net.
    }
  }
}
