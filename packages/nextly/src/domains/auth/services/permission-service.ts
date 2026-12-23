import { randomUUID } from "crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { caseInsensitiveContains } from "@nextlyhq/adapter-drizzle/text-match";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type {
  PermissionInsertData,
  PermissionSelectResult,
  PermissionUpdateData,
  RBACDatabaseInstance,
} from "@nextly/types/rbac-operations";

// PR 4 migration: replaced legacy result-shape returns and
// mapDbErrorToServiceError calls with throw-based NextlyError. Methods now
// return their data directly; failures throw a NextlyError.
import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors/nextly-error";
import { isSystemResource, permissionSlug } from "../../../schemas/_zod/rbac";
import { BaseService } from "../../../services/base-service";
import { writingPermissions } from "../../../services/lib/permissions";
import type { Logger } from "../../../services/shared";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import { requireFilterValue } from "../../../shared/lib/require-filter-value";
import type { LockableRead } from "../../../shared/lib/row-lock";
import { sameStoredValue } from "../../../shared/lib/same-stored-value";
import { underSavepoint } from "../../../shared/lib/under-savepoint";
import { isUniqueViolation } from "../../../shared/lib/unique-violation";
import { rowLockServer } from "../../audit/audit-log-writer";

import { recordPeopleChange } from "./people-change-row";
import type { RoleChangeBy } from "./role-change-rows";
import { afterGrantsChanged } from "./role-grants-changed";
import { lockSecurityActor } from "./security-actor";

interface PermissionsTableLike {
  resource: unknown;
  action: unknown;
  orphanedAt: unknown;
}

function buildHiddenPermissionConditions(
  permissionsTable: PermissionsTableLike,
  options?: { includeOrphaned?: boolean }
) {
  const conditions = [
    // Hide the legacy `permissions` resource from assignable/admin permission lists.
    sql`${permissionsTable.resource} <> 'permissions'`,
  ];

  if (!options?.includeOrphaned) {
    // A permission nothing declares any more should not be offered as a choice
    // — it enforces nothing, so granting it does nothing. It stays in the table
    // and keeps its grants; this only takes it off the menu. Retiring it is a
    // separate, deliberate act, and the cleanup that does the retiring asks for
    // orphans explicitly.
    conditions.push(sql`${permissionsTable.orphanedAt} IS NULL`);
  }

  return conditions;
}

/**
 * Whether a permission is one of the hidden internal ones: the legacy
 * `permissions` resource, as {@link buildHiddenPermissionConditions} hides it
 * from lists. It is answered as if absent, so nothing confirms it exists.
 * Create and delete on `settings` are granted like any other permission, so
 * they are listed.
 */
function isHiddenPermission(permission: { resource: string }): boolean {
  return permission.resource === "permissions";
}

/**
 * Refuse deleting a permission on a system resource, whichever way the delete
 * names it. A built-in permission is never deleted, and the caller is told
 * so: a fact about the permission, not about their permissions, which §13.8
 * keeps generic. A hidden one is refused in the generic words, so the refusal
 * does not confirm it exists. The detail goes to the log.
 */
function refuseDeletingBuiltIn(permission: {
  id: unknown;
  action: string;
  resource: string;
}): void {
  if (!isSystemResource(permission.resource)) return;
  const logContext = {
    reason: "system-permission-undeletable",
    permissionId: String(permission.id),
    resource: permission.resource,
  };
  if (isHiddenPermission(permission)) {
    throw NextlyError.forbidden({ logContext });
  }
  throw NextlyError.builtIn({
    thing: "permission",
    change: "delete",
    logContext,
  });
}

/**
 * The line logged when a permission's orphan mark changes: what happened to
 * the permission, and the roles that hold it as the database has them once
 * the mark is written. A mark never adds or removes a grant, so those roles
 * are the ones that held it before the change too. One wording for both
 * places a mark changes: the sweep that marks and clears, and the ensure that
 * clears it when a declaration returns.
 */
function orphanMarkChangeLine(change: {
  permission: string;
  owner: string | null;
  orphaned: boolean;
  holders: readonly string[];
}): string {
  const by = change.owner ? ` by ${change.owner}` : "";
  const grants =
    change.holders.length === 0
      ? "no role holds it"
      : `${change.holders.length} ${change.holders.length === 1 ? "role" : "roles"}: ${change.holders.join(", ")}`;
  return change.orphaned
    ? `Permission "${change.permission}" is no longer declared${by}: marked orphaned. Its grants are kept (${grants}).`
    : `Permission "${change.permission}" is declared again${by}: orphan mark cleared. Its grants are as they were (${grants}).`;
}

/**
 * PermissionService handles all permission CRUD operations.
 *
 * Responsibilities:
 * - List permissions with pagination and filtering
 * - Create, read, update, delete permissions
 * - Validate permission uniqueness (action + resource)
 * - Ensure permissions exist idempotently
 *
 * @example
 * ```typescript
 * const permissionService = new PermissionService(adapter, logger);
 * const result = await permissionService.listPermissions({ action: 'read' });
 * ```
 */
/** One permission as a seeder declares it: its identity, its spelling and its provenance. */
export interface PermissionDeclaration {
  action: string;
  resource: string;
  name: string;
  slug: string;
  description?: string;
  meta?: { owner?: string; group?: string; danger?: boolean };
}

/** A stored permission, with what a declaration is compared against. */
export type PermissionRow = Record<
  | "id"
  | "action"
  | "resource"
  | "owner"
  | "slug"
  | "permissionGroup"
  | "danger"
  | "orphanedAt",
  unknown
>;

/**
 * The key a permission is matched on: its action and resource without regard to
 * case, as `findByActionResource` matches them with `LOWER()`.
 */
export function permissionKey(action: string, resource: string): string {
  // A space cannot occur in either: both are slugs.
  return `${action.toLowerCase()} ${resource.toLowerCase()}`;
}

/**
 * The permission fields an update may change, named ONCE.
 *
 * They were enumerated three times inside `updatePermission` -- in the no-op comparison, in the
 * payload construction, and in the parameter type -- and the three had to agree for the method to
 * be correct. A field added to the payload but forgotten in the comparison makes an update that
 * changes only that field return early as a no-op, which is a write that silently does nothing;
 * forgotten the other way, an unchanged request writes anyway. Neither shows up as an error.
 *
 * Deriving both behaviours from one list makes those two disagreements unrepresentable, and the
 * parameter type below is the one remaining copy, which the compiler ties to this list.
 */
const EDITABLE_PERMISSION_FIELDS = [
  "name",
  "slug",
  "action",
  "resource",
  "description",
] as const;

/**
 * The Drizzle surface a permission's row is read through under the lock a
 * change takes, in the change's transaction: a select whose rows are `R`.
 */
interface LockingSelect<R> {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: SQL | undefined): {
        limit(count: number): LockableRead<R[]>;
      };
    };
  };
}

/** What a permission is a permission of. */
type PermissionIdentity = Record<"action" | "resource", unknown>;

/** A permission's stored provenance, as an ensure compares a declaration with it. */
type PermissionProvenance = Record<
  "id" | "owner" | "slug" | "permissionGroup" | "danger" | "orphanedAt",
  unknown
>;

/**
 * How an ensure's writes take the cache gate (`writingPermissions`), which
 * retires the caches derived from permission rows, and expires every cached
 * content read, when it is let go.
 *
 * {@link PermissionCacheGate.around} takes the gate around a whole piece of
 * work, a transaction above all: the caches are retired after it commits,
 * never in the middle of it, where a read on another connection would refill
 * them from the rows being replaced. It is let go, and retires, whether the
 * work wrote or not.
 *
 * {@link PermissionCacheGate.eachWrite} takes it around each write alone, for
 * an ensure outside every transaction: one that finds its row already right
 * writes nothing and retires nothing, so a start whose permissions are all in
 * place expires no cached content.
 */
class PermissionCacheGate {
  private constructor(private readonly heldAround: boolean) {}

  /** Run `work` with the gate held around it, the gate handed to it. */
  static around<TTable, T>(
    permissions: TTable,
    work: (gate: PermissionCacheGate) => Promise<T>
  ): Promise<T> {
    return writingPermissions(permissions, () =>
      work(new PermissionCacheGate(true))
    );
  }

  /** A gate taken around each write it covers, for work in no transaction. */
  static eachWrite(): PermissionCacheGate {
    return new PermissionCacheGate(false);
  }

  /** Make `write` on the table, inside the gate. */
  covers<TTable, T>(
    permissions: TTable,
    write: (permissions: TTable) => Promise<T>
  ): Promise<T> {
    return this.heldAround
      ? write(permissions)
      : writingPermissions(permissions, write);
  }
}

export class PermissionService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  private async validateResource(resource: string): Promise<void> {
    await this.validateResources([resource], { bySlug: true });
  }

  /**
   * Check each of `resources` against the registries, as a permission's
   * resource is checked before it is ensured: a system resource, a registered
   * collection or a registered Single is recognised, and any other is warned
   * about, since it may be one pre-seeded for an entity not created yet. One
   * read per registry, and only for what the one before did not find, however
   * many resources are asked about: a single permission's resource is looked
   * up by its slug (`bySlug`), and a batch's against every slug the registry
   * holds, so its statement stays the same whatever the number of entities.
   */
  private async validateResources(
    resources: Iterable<string>,
    { bySlug }: { bySlug: boolean }
  ): Promise<void> {
    let unrecognised = [...new Set(resources)].filter(
      resource => !isSystemResource(resource)
    );
    for (const registry of [
      this.tables?.dynamicCollections,
      this.tables?.dynamicSingles,
    ]) {
      if (!registry || unrecognised.length === 0) continue;
      try {
        const slugs = this.db.select({ slug: registry.slug }).from(registry);
        const found = new Set(
          (bySlug
            ? await slugs.where(inArray(registry.slug, unrecognised))
            : await slugs
          ).map((row: { slug: unknown }) => String(row.slug))
        );
        unrecognised = unrecognised.filter(resource => !found.has(resource));
      } catch {
        // Table may not exist yet (fresh DB). Silently continue.
      }
    }
    for (const resource of unrecognised) {
      this.logger.warn(
        `Permission resource "${resource}" is not a recognized system resource or existing collection. ` +
          `This may be intentional (e.g., pre-seeding for a collection not yet created).`
      );
    }
  }

  /**
   * List all permissions with pagination, search, and filtering.
   *
   * @param options - Pagination, search, filter, and sort options
   * @returns Paginated list of permissions with metadata
   */
  async listPermissions(options?: {
    // Pagination
    page?: number;
    limit?: number;
    // Search
    search?: string;
    // Filters
    action?: string;
    resource?: string;
    // Sorting
    sortBy?: "action" | "resource" | "name";
    sortOrder?: "asc" | "desc";
    /**
     * Include permissions nothing declares any more. Off by default: they are
     * not a choice anyone should be offered. The cleanup that retires them
     * needs to see them, and asks.
     */
    includeOrphaned?: boolean;
  }): Promise<{
    data: Array<{
      id: string;
      name: string;
      slug: string;
      action: string;
      resource: string;
      description: string | null;
      category?: string;
      /** Package that declared this permission; null for the built-in seeds. */
      owner: string | null;
      /** True once the declaring package stopped declaring it. */
      orphaned: boolean;
      /** Heading within the owner's section; null when the owner set none. */
      group: string | null;
      /** True for a permission the admin should warn before granting. */
      danger: boolean;
    }>;
    meta: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    };
  }> {
    try {
      const {
        page = 1,
        limit = 10,
        search,
        action,
        resource,
        sortBy = "resource",
        sortOrder = "asc",
        includeOrphaned = false,
      } = options || {};

      const { permissions } = this.tables;

      const conditions = [
        ...buildHiddenPermissionConditions(permissions, { includeOrphaned }),
      ];

      // Each text as typed, ignoring case on every dialect, through the one rule for it.
      if (search) {
        const searchCondition = or(
          caseInsensitiveContains(this.dialect, permissions.name, search),
          caseInsensitiveContains(this.dialect, permissions.action, search),
          caseInsensitiveContains(this.dialect, permissions.resource, search),
          caseInsensitiveContains(this.dialect, permissions.description, search)
        );

        if (searchCondition) {
          conditions.push(searchCondition);
        }
      }

      if (action) {
        conditions.push(
          caseInsensitiveContains(this.dialect, permissions.action, action)
        );
      }

      if (resource) {
        conditions.push(
          caseInsensitiveContains(this.dialect, permissions.resource, resource)
        );
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      let sortColumn;
      const orderFn = sortOrder === "asc" ? asc : desc;

      switch (sortBy) {
        case "name":
          sortColumn = permissions.name;
          break;
        case "action":
          sortColumn = permissions.action;
          break;
        case "resource":
          sortColumn = permissions.resource;
          break;
        default:
          sortColumn = permissions.resource;
      }

      // `id` breaks ties, and it is what makes OFFSET paging sound rather than
      // tidy. None of the sortable columns is unique, so rows sharing a value
      // have no defined order between pages: the engine may place a tied row
      // after the boundary on one request and before it on the next, which
      // DUPLICATES that row on one page and DROPS a different one from the
      // other. A caller walking every page then sees neither the total it was
      // promised nor a stable set, and the loss is silent because each page is
      // individually well formed.
      const orderByClause = [orderFn(sortColumn), asc(permissions.id)];

      const offset = (page - 1) * limit;

      const countResult = await this.db
        .select({ value: count() })
        .from(permissions)
        .where(whereClause);

      const total = Number(countResult[0]?.value ?? 0);

      const rows = await this.db
        .select({
          id: permissions.id,
          name: permissions.name,
          slug: permissions.slug,
          action: permissions.action,
          resource: permissions.resource,
          description: permissions.description,
          owner: permissions.owner,
          orphanedAt: permissions.orphanedAt,
          permissionGroup: permissions.permissionGroup,
          danger: permissions.danger,
        })
        .from(permissions)
        .where(whereClause)
        .orderBy(...orderByClause)
        .limit(limit)
        .offset(offset);

      const totalPages = Math.ceil(total / limit);

      const resourcesInRows = [
        ...new Set(rows.map((row: PermissionSelectResult) => row.resource)),
      ];

      const collectionsMap = new Set<string>();
      const singlesMap = new Set<string>();

      if (this.tables?.dynamicCollections && resourcesInRows.length > 0) {
        const collections = await this.db
          .select({ slug: this.tables.dynamicCollections.slug })
          .from(this.tables.dynamicCollections);
        collections.forEach((c: { slug: string }) =>
          collectionsMap.add(c.slug)
        );
      }

      if (this.tables?.dynamicSingles && resourcesInRows.length > 0) {
        const singles = await this.db
          .select({ slug: this.tables.dynamicSingles.slug })
          .from(this.tables.dynamicSingles);
        singles.forEach((s: { slug: string }) => singlesMap.add(s.slug));
      }

      this.logger.debug("[PermissionService] Categorizing permissions", {
        totalPermissions: rows.length,
        collectionsCount: collectionsMap.size,
        singlesCount: singlesMap.size,
        collections: Array.from(collectionsMap),
        singles: Array.from(singlesMap),
      });

      return {
        data: rows.map((row: PermissionSelectResult) => {
          let category = "collection-types";

          if (isSystemResource(row.resource)) {
            category = "settings";
          } else if (singlesMap.has(row.resource)) {
            category = "single-types";
          } else if (collectionsMap.has(row.resource)) {
            category = "collection-types";
          }

          this.logger.debug("[PermissionService] Permission categorized", {
            resource: row.resource,
            category,
            isSystem: isSystemResource(row.resource),
            isInSingles: singlesMap.has(row.resource),
            isInCollections: collectionsMap.has(row.resource),
          });

          return {
            id: String(row.id),
            name: String(row.name),
            slug: String(row.slug),
            action: String(row.action),
            resource: String(row.resource),
            description: row.description ? String(row.description) : null,
            category,
            owner: row.owner ? String(row.owner) : null,
            orphaned: row.orphanedAt !== null && row.orphanedAt !== undefined,
            group: row.permissionGroup ? String(row.permissionGroup) : null,
            danger: Boolean(row.danger),
          };
        }),
        meta: {
          total,
          page,
          limit,
          totalPages,
        },
      };
    } catch (err) {
      // Any DB error during the list query -> NextlyError. fromDatabaseError
      // gives us a generic public message and rich operator logContext.
      // Normalise raw driver errors via toDbError(dialect) first so the
      // correct kind is preserved (otherwise everything would collapse to
      // INTERNAL_ERROR / 500).
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Get a permission by ID.
   *
   * @param permissionId - Permission ID
   * @returns Permission details
   * @throws NextlyError(NOT_FOUND) when no permission has this id, or it is
   *   one of the hidden internal permissions (resource = 'permissions', or
   *   create/delete on 'settings'). The hidden case maps to NOT_FOUND
   *   intentionally — exposing it as FORBIDDEN would leak the policy.
   * @throws NextlyError(INTERNAL_ERROR) when the id is nullish or empty. That
   *   is not a miss, it is a caller bug: Drizzle drops an `undefined` filter
   *   key entirely, so the lookup would run WITHOUT a where clause and return
   *   an arbitrary permission — including the hidden ones the NOT_FOUND
   *   mapping above exists to conceal. Refused rather than answered.
   */
  async getPermissionById(permissionId: string): Promise<{
    id: string;
    name: string;
    slug: string;
    action: string;
    resource: string;
    description: string | null;
    category?: string;
  }> {
    const permission = await this.requirePermissionById(permissionId);

    if (isHiddenPermission(permission)) {
      // Hidden internal permission — surface as NOT_FOUND to avoid leaking
      // the existence of the hidden surface area.
      throw NextlyError.notFound({
        logContext: {
          permissionId,
          reason: "hidden-permission",
          resource: permission.resource,
          action: permission.action,
        },
      });
    }

    let category = "collection-types";

    if (isSystemResource(permission.resource)) {
      category = "settings";
    } else {
      if (this.tables?.dynamicSingles) {
        const single = await this.db
          .select({ slug: this.tables.dynamicSingles.slug })
          .from(this.tables.dynamicSingles)
          .where(eq(this.tables.dynamicSingles.slug, permission.resource))
          .limit(1);

        if (single.length > 0) {
          category = "single-types";
        }
      }
    }

    return {
      id: String(permission.id),
      name: String(permission.name),
      slug: String(permission.slug),
      action: String(permission.action),
      resource: String(permission.resource),
      description: permission.description
        ? String(permission.description)
        : null,
      category,
    };
  }

  /**
   * Ensure a permission exists (idempotent create).
   *
   * Creates a permission if it doesn't exist. If a permission with the same
   * action and resource already exists, returns the existing permission ID.
   *
   * @param action - Permission action (e.g., 'read', 'write', 'delete')
   * @param resource - Permission resource (e.g., 'users', 'posts', 'settings')
   * @param name - Human-readable permission name
   * @param slug - URL-friendly permission slug
   * @param description - Optional permission description
   * @returns Permission ID (existing or newly created)
   */
  async ensurePermission(
    action: string,
    resource: string,
    name: string,
    slug: string,
    description?: string,
    /**
     * What the declaration says about the permission beyond its identity.
     *
     * An object rather than three more positional arguments: the signature was
     * already six deep, and `(…, undefined, undefined, true)` is not something
     * anyone should have to read.
     */
    meta?: {
      /**
       * Who declared it — a plugin name, or omitted for the framework's own
       * seeds — so the admin tells a plugin's permission from a content type's.
       * Its resource is the owner's own, which only this declaration registers:
       * not looked up among system resources and entities, nor warned of.
       */
      owner?: string;
      /** Heading within the owner's section of the matrix. */
      group?: string;
      /** True for a permission the admin should warn before granting. */
      danger?: boolean;
    },
    /**
     * Who asked for it through the API, named by the permission's security
     * row; `null` for trusted server code, recorded as core. Omitted, the
     * site is declaring its own permissions (a seed), which writes no row.
     */
    by?: RoleChangeBy
  ): Promise<{
    /** ID of the existing or newly created permission row. */
    id: string;
    /** True if this call inserted a new row, false if a matching row already existed. */
    created: boolean;
  }> {
    if (meta?.owner === undefined) await this.validateResource(resource);
    const declared = { action, resource, name, slug, description, meta };
    if (by === undefined) {
      const existing = await this.findByActionResource(action, resource);
      const { id, created } = await this.ensureAgainst(
        declared,
        existing,
        PermissionCacheGate.eachWrite()
      );
      return { id, created };
    }
    // Asked for through the API: the write and its row in one transaction.
    // Who asked is locked first, then the permission's row, by its primary
    // key once found, under the lock this ensure holds until it commits, so
    // what it records is what it moved. The caches are retired once it
    // commits. The adapter's transaction context, whose own savepoints let a
    // duplicate insert undo itself alone (`ensureAgainst`).
    const ensured = await PermissionCacheGate.around(
      this.tables.permissions,
      gate =>
        this.adapter.transaction(async tx => {
          await this.lockActor(tx.getDrizzle(), by);
          const existing = await this.permissionUnderLock(
            tx.getDrizzle(),
            action,
            resource
          );
          const outcome = await this.ensureAgainst(
            declared,
            existing,
            gate,
            tx
          );
          const facts = { permissionId: outcome.id, permission: slug };
          if (outcome.created) {
            await recordPeopleChange(
              tx,
              "permission-created",
              by ?? undefined,
              { metadata: facts }
            );
          } else if (outcome.changed.length > 0) {
            await recordPeopleChange(
              tx,
              "permission-updated",
              by ?? undefined,
              { metadata: { ...facts, changed: outcome.changed } }
            );
          }
          return outcome;
        })
    );
    return { id: ensured.id, created: ensured.created };
  }

  /**
   * The permission for `action` on `resource`, read in `db`, the change's
   * transaction, under the exclusive lock on its row; null for none.
   *
   * Found first with a plain read, which matches without regard to case as
   * every lookup here does, then locked by its primary key alone: a locking
   * read through `LOWER()` uses no index, and on MySQL locks every row of
   * the table. A row whose action or resource moved meanwhile is no longer
   * this permission, and reads as none.
   */
  private async permissionUnderLock(
    db: unknown,
    action: string,
    resource: string
  ): Promise<PermissionProvenance | null> {
    const found = (await this.byActionResource(db, action, resource))[0];
    if (found === undefined) return null;
    return this.lockedPermission(
      db,
      eq(this.tables.permissions.id, String(found.id)),
      action,
      resource
    );
  }

  /**
   * The permission stored for exactly `action` on `resource`, read in `db`,
   * the change's transaction, under the exclusive lock on its row; null for
   * none.
   *
   * For an ensure whose insert met another's at the unique index: a locking
   * read, and nothing before it, so it reads the row as committed now. On
   * MySQL a plain read would answer from the snapshot the transaction's first
   * read took, from before the other's row committed, and find none. Matched
   * as the unique index matches, by the action and resource as they are, so
   * the lock is taken through that index and on that row alone.
   */
  private winnerUnderLock(
    db: unknown,
    action: string,
    resource: string
  ): Promise<PermissionProvenance | null> {
    const { permissions } = this.tables;
    return this.lockedPermission(
      db,
      and(eq(permissions.action, action), eq(permissions.resource, resource)),
      action,
      resource
    );
  }

  /**
   * The permission row `where` names, read in `db` under the exclusive lock
   * on it, when it is the permission for `action` on `resource`; null for
   * none, or for a row whose action or resource moved meanwhile.
   */
  private async lockedPermission(
    db: unknown,
    where: SQL | undefined,
    action: string,
    resource: string
  ): Promise<PermissionProvenance | null> {
    const { permissions } = this.tables;
    const locked = await LockedBaseline.read(
      (db as LockingSelect<PermissionProvenance & PermissionIdentity>)
        .select({
          id: permissions.id,
          owner: permissions.owner,
          slug: permissions.slug,
          permissionGroup: permissions.permissionGroup,
          danger: permissions.danger,
          orphanedAt: permissions.orphanedAt,
          action: permissions.action,
          resource: permissions.resource,
        })
        .from(permissions)
        .where(where)
        .limit(1),
      rowLockServer(this.adapter, this.dialect)
    );
    const row = locked.value[0];
    if (row === undefined) return null;
    return permissionKey(String(row.action), String(row.resource)) ===
      permissionKey(action, resource)
      ? row
      : null;
  }

  /**
   * Lock, in `tx`, the account of who is changing a permission's definition,
   * before the permission's own row (see `lockSecurityActor`).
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
   * Ensure each of `declared` exists, as `ensurePermission` does, against one
   * read of the whole table (`rows`, read here when not handed in) rather than
   * a read per permission, so ensuring every entity's permissions costs the
   * same number of reads for five entities as for fifty. Each declaration's
   * outcome is returned in order, a failure as its error rather than thrown,
   * so one refused row does not stop the rest.
   *
   * Each resource is checked against the registries, as `ensurePermission`
   * checks it, in one read per registry for all of them (`validateResources`).
   */
  // Reached through the seed service's `permissionService` property.
  // fallow-ignore-next-line unused-class-member
  async ensurePermissions(
    declared: readonly PermissionDeclaration[],
    rows?: readonly PermissionRow[]
  ): Promise<Array<{ id: string; created: boolean } | { error: unknown }>> {
    await this.validateResources(
      declared.map(({ resource }) => resource),
      { bySlug: false }
    );
    const byKey = new Map<string, PermissionRow>();
    for (const row of rows ?? (await this.permissionRows())) {
      byKey.set(permissionKey(String(row.action), String(row.resource)), row);
    }
    const outcomes: Array<
      { id: string; created: boolean } | { error: unknown }
    > = [];
    for (const declaration of declared) {
      const key = permissionKey(declaration.action, declaration.resource);
      try {
        const existing = byKey.get(key) ?? null;
        const { id, created } = await this.ensureAgainst(
          declaration,
          existing,
          PermissionCacheGate.eachWrite()
        );
        const ensured = { id, created };
        // A second declaration of the same permission finds the row just written.
        if (ensured.created) {
          byKey.set(key, {
            id: ensured.id,
            action: declaration.action,
            resource: declaration.resource,
            owner: declaration.meta?.owner ?? null,
            slug: declaration.slug,
            permissionGroup: declaration.meta?.group ?? null,
            danger: declaration.meta?.danger === true,
            orphanedAt: null,
          });
        }
        outcomes.push(ensured);
      } catch (error) {
        outcomes.push({ error });
      }
    }
    return outcomes;
  }

  /**
   * Every permission row, or those of `resources`, with what
   * `ensurePermission` compares a declaration against, in one read.
   */
  async permissionRows(
    resources?: readonly string[]
  ): Promise<PermissionRow[]> {
    const { permissions } = this.tables;
    const query = this.db
      .select({
        id: permissions.id,
        action: permissions.action,
        resource: permissions.resource,
        owner: permissions.owner,
        slug: permissions.slug,
        permissionGroup: permissions.permissionGroup,
        danger: permissions.danger,
        orphanedAt: permissions.orphanedAt,
      })
      .from(permissions);
    // Matched without regard to case, as `findByActionResource` matches.
    return (await (resources === undefined
      ? query
      : query.where(
          inArray(
            sql`LOWER(${permissions.resource})`,
            resources.map(resource => resource.toLowerCase())
          )
        ))) as PermissionRow[];
  }

  /**
   * Bring the permission `declared` names in line with the declaration, given
   * the row stored for its action and resource (`existing`, null for none):
   * the one rule `ensurePermission` and `ensurePermissions` both apply.
   */
  private async ensureAgainst(
    declared: PermissionDeclaration,
    existing: Record<
      "id" | "owner" | "slug" | "permissionGroup" | "danger" | "orphanedAt",
      unknown
    > | null,
    /** The cache gate its writes take: held around `tx` by the caller, where it is in one. */
    gate: PermissionCacheGate,
    /** The transaction it writes in, where it is in one. */
    tx?: TransactionContext
  ): Promise<{
    id: string;
    created: boolean;
    /** The names of the existing row's details it brought into line. */
    changed: string[];
  }> {
    const { action, resource, name, slug, description, meta } = declared;
    const { permissions } = this.tables;
    const db: unknown = tx === undefined ? this.db : tx.getDrizzle();
    if (existing) {
      // Adopt the row's provenance and slug if either is out of step with the
      // declaration. Create-if-missing alone would leave every permission
      // seeded before provenance existed permanently unattributed, which is
      // most of them on any database that has already run — and the
      // declaration is the truth about a permission, not whatever was true
      // when it was first written.
      //
      // The slug is a label, not a key: identity is (action, resource) and
      // grants reference the row by id, so bringing a stale slug into line
      // renames without revoking. Without this, a corrected slug would reach
      // new installs only, and existing databases would keep answering to a
      // name no caller asks for.
      const patch: {
        owner?: string | null;
        slug?: string;
        permissionGroup?: string | null;
        danger?: boolean;
        orphanedAt?: Date | null;
      } = {};

      // Ensuring a permission IS the declaration, so a row that was retired
      // rejoins the menu. Without this, a permission whose declaration went
      // away and later came back stays marked: `listPermissions` filters
      // orphans out by default, so preset-role syncing and the permission
      // matrix would both skip a permission that exists and is declared.
      const currentlyOrphaned =
        (existing as { orphanedAt?: unknown }).orphanedAt != null;
      if (currentlyOrphaned) {
        patch.orphanedAt = null;
      }

      const currentOwner =
        (existing as { owner?: string | null }).owner ?? null;
      const declaredOwner = meta?.owner ?? null;
      if (currentOwner !== declaredOwner) {
        patch.owner = declaredOwner;
      }

      const currentGroup =
        (existing as { permissionGroup?: string | null }).permissionGroup ??
        null;
      const declaredGroup = meta?.group ?? null;
      if (currentGroup !== declaredGroup) {
        patch.permissionGroup = declaredGroup;
      }

      const currentDanger = Boolean((existing as { danger?: unknown }).danger);
      const declaredDanger = meta?.danger === true;
      if (currentDanger !== declaredDanger) {
        patch.danger = declaredDanger;
      }

      const currentSlug = (existing as { slug?: string | null }).slug ?? null;
      if (currentSlug !== slug) {
        patch.slug = slug;
      }

      // Entered only when something is actually being patched: an ensure that
      // found the row already correct has written nothing, and the gate retires
      // the caches for whatever it wraps.
      if (Object.keys(patch).length > 0) {
        await gate.covers(permissions, async table => {
          try {
            await (db as RBACDatabaseInstance)
              .update(table)
              .set(patch)
              .where(eq(table.id, String(existing.id)));
          } catch (err) {
            // Same contract as the insert below: a raw driver error never
            // leaves this service. The reachable case is the slug — it carries
            // a unique index, so adopting a declared slug already taken by
            // another row fails here rather than at insert.
            throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
          }
        });
      }
      // A cleared mark is said in the log, with the grants the permission
      // has, as the sweep says a mark it sets or clears.
      if (currentlyOrphaned) {
        await this.logOrphanMarkChange({
          id: String(existing.id),
          action,
          resource,
          owner: declaredOwner,
          orphaned: false,
        });
      }
      return {
        id: String(existing.id),
        created: false,
        changed: Object.keys(patch),
      };
    }
    const id = randomUUID();
    const permissionData: PermissionInsertData = {
      id,
      name,
      slug,
      action,
      resource,
      description: description ?? null,
      owner: meta?.owner ?? null,
      permissionGroup: meta?.group ?? null,
      danger: meta?.danger === true,
    };
    // A row the catalogue did not have before. Stale in the widening direction
    // rather than the dangerous one, but a super-admin's key copies the
    // catalogue and would not see it for the rest of its TTL.
    //
    // A plain insert, on every dialect. Skipping a conflicting row in silence
    // reported this call's id as created when the row stored was another
    // process's, so a caller then granted an id that was never written.
    let duplicate: unknown;
    await gate.covers(this.tables.permissions, async table => {
      try {
        const insert = async (): Promise<void> => {
          await (db as RBACDatabaseInstance)
            .insert(table)
            .values(permissionData);
        };
        // In a transaction of the caller's, under a savepoint of it, where it
        // takes them: a duplicate rolls back to the savepoint alone, where on
        // PostgreSQL it would abort the whole transaction.
        await (tx === undefined
          ? insert()
          : underSavepoint(tx, insert, "nextly_permission_insert"));
      } catch (err) {
        if (isUniqueViolation(err)) {
          duplicate = err;
          return;
        }
        // Normalise raw driver errors first so the kind is mapped correctly.
        throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
      }
    });
    if (duplicate === undefined) return { id, created: true, changed: [] };

    // Several processes starting at once each find the permission missing and
    // insert it; one wins. Its row is the permission, so this call reports
    // that row as found. A duplicate with no row for this action and resource
    // collided on something else (the slug is unique too), and is a failure.
    // In a transaction, the winner is read in it with a locking read alone
    // (`winnerUnderLock`), which sees the row the winner committed, on MySQL
    // too. A transaction the duplicate left unable to read on is answered as
    // the duplicate it is.
    const winner =
      tx === undefined
        ? await this.findByActionResource(action, resource)
        : await this.winnerUnderLock(db, action, resource).catch(() => null);
    if (winner) return { id: String(winner.id), created: false, changed: [] };
    throw NextlyError.fromDatabaseError(toDbError(this.dialect, duplicate));
  }

  /**
   * Who declared the permission for `action` on `resource`: a plugin's or app's name, `null` for
   * the framework's own seed, or `undefined` when there is no such permission.
   */
  // Published with the service (`nextly`'s services entry).
  // fallow-ignore-next-line unused-class-member
  async ownerOf(
    action: string,
    resource: string
  ): Promise<string | null | undefined> {
    const row = await this.findByActionResource(action, resource);
    return row ? ((row as { owner?: string | null }).owner ?? null) : undefined;
  }

  /**
   * Log that a permission's orphan mark was just set or cleared, naming the
   * roles that hold it, read from the database after the mark is written.
   *
   * A failure to read the grants does not fail the change it reports: the
   * mark is already written, so the line is logged as a warning that says the
   * grants could not be read, rather than claiming any.
   */
  async logOrphanMarkChange(change: {
    id: string;
    action: string;
    resource: string;
    owner: string | null;
    orphaned: boolean;
  }): Promise<void> {
    const permission = permissionSlug(change.action, change.resource);
    let holders: string[];
    try {
      holders = await this.rolesHolding(change.id);
    } catch (error) {
      this.logger.warn(
        `Permission "${permission}" ${
          change.orphaned
            ? "was marked orphaned"
            : "had its orphan mark cleared"
        }, and its grants could not be read: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return;
    }
    this.logger.info?.(
      orphanMarkChangeLine({
        permission,
        owner: change.owner,
        orphaned: change.orphaned,
        holders,
      })
    );
  }

  /** The slugs of the roles holding a permission, sorted. */
  private async rolesHolding(permissionId: string): Promise<string[]> {
    const { roles, rolePermissions } = this.tables;
    const rows = (await this.db
      .select({ slug: roles.slug })
      .from(rolePermissions)
      .innerJoin(roles, eq(rolePermissions.roleId, roles.id))
      .where(eq(rolePermissions.permissionId, permissionId))) as Array<{
      slug: string | null;
    }>;
    return rows.map(row => String(row.slug)).sort();
  }

  /**
   * The permission row for an action and resource, or null. Matched without
   * regard to case, as `listPermissions` matches.
   */
  private findByActionResource(
    action: string,
    resource: string
  ): Promise<Record<
    "id" | "owner" | "slug" | "permissionGroup" | "danger" | "orphanedAt",
    unknown
  > | null> {
    return this.byActionResource(this.db, action, resource).then(
      rows => rows[0] ?? null
    );
  }

  /**
   * The id of the permission row for an action and resource, read in `db`
   * (a transaction's, or the pool), matched without regard to case as every
   * ensure matches it; null where there is none. The one identity a caller
   * outside this service asks a permission by.
   */
  // Reached through the seed service's lazily built instance, which the
  // dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async permissionIdIn(
    db: unknown,
    action: string,
    resource: string
  ): Promise<string | null> {
    const [row] = await this.byActionResource(db, action, resource);
    return row === undefined ? null : String(row.id);
  }

  /**
   * The read {@link findByActionResource} makes, in `db`: lockable, so an
   * ensure asked for through the API reads it under its lock.
   */
  private byActionResource(
    db: unknown,
    action: string,
    resource: string
  ): LockableRead<PermissionProvenance[]> {
    const { permissions } = this.tables;
    return (db as LockingSelect<PermissionProvenance>)
      .select({
        id: permissions.id,
        owner: permissions.owner,
        slug: permissions.slug,
        permissionGroup: permissions.permissionGroup,
        danger: permissions.danger,
        orphanedAt: permissions.orphanedAt,
      })
      .from(permissions)
      .where(
        and(
          sql`LOWER(${permissions.action}) = LOWER(${action})`,
          sql`LOWER(${permissions.resource}) = LOWER(${resource})`
        )
      )
      .limit(1);
  }

  /**
   * Update a permission's name, action, resource, or description.
   *
   * Note: Changing action/resource may affect existing role-permission assignments.
   *
   * @param permissionId - Permission ID
   * @param changes - Fields to update
   * @returns Success/failure status
   */
  /**
   * Load one permission's editable shape, or refuse.
   *
   * The two readers of this — the detail read and the update — had byte-identical lookups, and
   * the pair became a genuine hazard rather than mere repetition once the unfiltered-lookup guard
   * arrived: `requireFilterValue` has to wrap the id at BOTH, because Drizzle drops an object
   * filter key whose value is `undefined` and compiles the query with no WHERE clause at all. One
   * copy guarded and one not returns an arbitrary row from the second, which is the failure the
   * guard exists to remove, reintroduced by the copy nobody looked at.
   *
   * @throws NextlyError(NOT_FOUND) when no permission carries this id.
   * @throws NextlyError(INTERNAL_ERROR) when the id is empty — a caller bug, not a missing row.
   */
  private async requirePermissionById(permissionId: string): Promise<{
    id: string;
    name: string;
    slug: string;
    action: string;
    resource: string;
    description: string | null;
  }> {
    const permission = await (
      this.db as RBACDatabaseInstance
    ).query.permissions.findFirst({
      where: { id: requireFilterValue(permissionId, "permissionId") },
      columns: {
        id: true,
        name: true,
        slug: true,
        action: true,
        resource: true,
        description: true,
      },
    });

    // Identifier moves to logContext per §13.8.
    if (!permission) {
      throw NextlyError.notFound({ logContext: { permissionId } });
    }
    return permission;
  }

  async updatePermission(
    permissionId: string,
    changes: Partial<
      Record<(typeof EDITABLE_PERMISSION_FIELDS)[number], string>
    >,
    /**
     * Who changed it through the API, named by its security row; `null` for
     * trusted server code, recorded as core. Omitted, no row is written.
     */
    by?: RoleChangeBy
  ): Promise<void> {
    try {
      const permission = await this.requirePermissionById(permissionId);

      if (
        changes.resource !== undefined &&
        changes.resource !== permission.resource
      ) {
        await this.validateResource(changes.resource);
      }

      // No-op: nothing to update. Returning before the gate is idempotent and semantically
      // correct here (the resource is already in the requested state), and retires no cache
      // and takes no lock for a save that moves nothing. Each detail is a text column, compared
      // as the text it holds.
      const movesSomething = EDITABLE_PERMISSION_FIELDS.some(
        field =>
          changes[field] !== undefined &&
          !sameStoredValue(permission[field], changes[field], "text")
      );
      if (!movesSomething) return;

      // Every SUPPLIED field, not only the changed ones -- which is what the enumerated version
      // did, and the difference is observable: re-sending a field at its current value still
      // writes it, and a trigger or an updated_at stamp can depend on that.
      const updateData: PermissionUpdateData = {};
      for (const field of EDITABLE_PERMISSION_FIELDS) {
        const value = changes[field];
        if (value !== undefined) updateData[field] = value;
      }

      // What this slug means has changed, so every answer resolved from it is
      // stale — including an API key's grants, which are copied from these very
      // rows and cached for five minutes under the key's id. A role-based key
      // would otherwise keep the old spelling and a super-admin's key the old
      // catalogue until they aged out. No id scopes this: a permission belongs
      // to no user and no role. Retired once the transaction commits.
      const moved = await writingPermissions(this.tables.permissions, table =>
        this.withTransaction(async tx => {
          // Who is changing it, then the permission's row as it stands, read
          // under the lock this change holds until it commits: what moved is
          // compared with that, so a value set back by another change that
          // committed meanwhile is still a move.
          await this.lockActor(tx, by);
          const before = await LockedBaseline.read(
            (
              tx as LockingSelect<
                Record<(typeof EDITABLE_PERMISSION_FIELDS)[number], unknown>
              >
            )
              .select({
                name: table.name,
                slug: table.slug,
                action: table.action,
                resource: table.resource,
                description: table.description,
              })
              .from(table)
              .where(eq(table.id, permissionId))
              .limit(1),
            rowLockServer(this.adapter, this.dialect)
          );
          const stored = before.value[0];
          if (stored === undefined) {
            throw NextlyError.notFound({ logContext: { permissionId } });
          }
          // Every one is a text column: compared as the text it holds.
          const changed = EDITABLE_PERMISSION_FIELDS.filter(
            field =>
              changes[field] !== undefined &&
              !sameStoredValue(stored[field], changes[field], "text")
          );
          // No-op: nothing to update. Returning is idempotent and semantically correct here
          // (the resource is already in the requested state).
          if (changed.length === 0) return changed;
          await (tx as RBACDatabaseInstance)
            .update(table)
            .set(updateData)
            .where(eq(table.id, permissionId));
          if (by !== undefined) {
            await recordPeopleChange(
              tx,
              "permission-updated",
              by ?? undefined,
              {
                metadata: {
                  permissionId,
                  permission: changes.slug ?? String(stored.slug),
                  changed,
                },
              }
            );
          }
          return changed;
        })
      );
      // A new action, resource or slug changes what every role holding this
      // permission grants, so scheduled releases are checked again against
      // it, once the write has landed and the cached answers are retired.
      if (
        (["action", "resource", "slug"] as const).some(field =>
          moved.includes(field)
        )
      ) {
        await afterGrantsChanged();
      }
    } catch (err) {
      // Re-throw NextlyError instances unchanged (e.g. our notFound above);
      // map raw DB errors via fromDatabaseError. The legacy override message
      // ("Permission with this slug or name already exists") is dropped:
      // §13.8 favours generic "Resource already exists." which is what the
      // unique-violation path already produces.
      if (NextlyError.is(err)) throw err;
      // Normalise raw driver errors first so unique-violation etc. are
      // preserved (would collapse to INTERNAL_ERROR otherwise).
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Remove the permission `id`, in one transaction: who is deleting it locked
   * first, then the permission's row under the lock the deletion holds, then
   * the grants of it, which must be none. Its security row is written in the
   * same transaction when `by` names who asked; omitted, none is. The answers
   * copied from the row are retired once it commits.
   *
   * The permission's row is locked before the transaction reads anything
   * plainly. On MySQL a transaction's plain reads all answer from the
   * snapshot its first one takes; taken before the lock, it would predate a
   * grant that held the lock and committed while the deletion waited, and the
   * grants read would miss it. Taken after, by the grants read itself, it
   * holds every grant committed before the lock was given. Every writer of a
   * grant locks the permission's row first (`RolePermissionService`), so a
   * grant either commits before the lock is given or waits for the deletion
   * and finds the permission gone.
   *
   * `named`, for a deletion asked for by action and resource, is what the
   * locked row must still be: the id is looked up before the transaction
   * opens, and a row renamed meanwhile is no longer the permission asked for.
   *
   * Both public deletes reach this by different routes — one is given the
   * id, the other an action and a resource — so the removal itself is written
   * once. Two copies drift, and the invalidation is exactly the kind of
   * trailing step one copy loses: a permission row belongs to no user and no
   * role, so nothing scoped can stand in for it, and a key that copied the
   * row keeps a grant the install no longer declares.
   */
  private async removePermission(
    id: string | undefined,
    named: { action: string; resource: string } | undefined,
    notFoundContext: Record<string, string>,
    by: RoleChangeBy
  ): Promise<void> {
    try {
      await writingPermissions(this.tables.permissions, table =>
        this.withTransaction(async tx => {
          // Who is deleting it, by locking reads alone.
          await this.lockActor(tx, by);
          // The permission's row, locked by its primary key before any plain
          // read. Still there under that lock, so of two deletions at once
          // only the one that removed it records it.
          const locked =
            id === undefined
              ? undefined
              : (
                  await LockedBaseline.read(
                    (
                      tx as LockingSelect<{
                        id: unknown;
                        slug: unknown;
                        action: string;
                        resource: string;
                      }>
                    )
                      .select({
                        id: table.id,
                        slug: table.slug,
                        action: table.action,
                        resource: table.resource,
                      })
                      .from(table)
                      .where(eq(table.id, id))
                      .limit(1),
                    rowLockServer(this.adapter, this.dialect)
                  )
                ).value[0];
          const permission =
            locked !== undefined &&
            (named === undefined ||
              permissionKey(locked.action, locked.resource) ===
                permissionKey(named.action, named.resource))
              ? locked
              : undefined;
          if (permission === undefined) {
            // Operator context only; never echoed into the public message.
            throw NextlyError.notFound({ logContext: notFoundContext });
          }
          refuseDeletingBuiltIn(permission);
          const permissionId = String(permission.id);
          const { rolePermissions } = this.tables;
          // Whether a role grants it, read without a lock, and the first plain
          // read of the transaction, so its snapshot follows the lock above:
          // no index of the grants starts with the permission, so a locking
          // read would lock them all on MySQL, against the order the role
          // writers take. A grant made meanwhile waits on this permission's
          // lock, which its writer takes before inserting, and then finds the
          // permission gone.
          const usage = await (tx as LockingSelect<{ id: unknown }>)
            .select({ id: rolePermissions.id })
            .from(rolePermissions)
            .where(eq(rolePermissions.permissionId, permissionId))
            .limit(1);
          if (usage.length > 0) {
            // Business rule, not a validation issue: the data was correct, but the
            // operation can't be completed in the current state. The status comes
            // from the code, which `NEXTLY_ERROR_STATUS` already maps to 422.
            throw new NextlyError({
              code: "BUSINESS_RULE_VIOLATION",
              publicMessage:
                "This permission is currently assigned to one or more roles and cannot be deleted.",
              logContext: { reason: "permission-in-use", permissionId },
            });
          }
          await (tx as RBACDatabaseInstance)
            .delete(table)
            .where(eq(table.id, permissionId));
          if (by !== undefined) {
            await recordPeopleChange(
              tx,
              "permission-deleted",
              by ?? undefined,
              {
                metadata: { permissionId, permission: String(permission.slug) },
              }
            );
          }
        })
      );
    } catch (err) {
      if (NextlyError.is(err)) throw err;
      // Normalise raw driver errors so fk-violation / etc. produce the right
      // NextlyError instead of collapsing to INTERNAL_ERROR.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Delete a permission by ID if it's not assigned to any roles.
   *
   * @param permissionId - Permission ID
   * @param by - Who asked through the API, named by the deletion's security
   *   row; `null` for trusted server code, recorded as core. Omitted, no row.
   * @throws NextlyError(NOT_FOUND) when no permission has this id.
   * @throws NextlyError(FORBIDDEN) when the permission belongs to a system
   *   resource (system permissions are immutable).
   * @throws NextlyError(BUSINESS_RULE_VIOLATION) when the permission is
   *   currently assigned to one or more roles.
   */
  async deletePermissionById(
    permissionId: string,
    by?: RoleChangeBy
  ): Promise<void> {
    await this.removePermission(
      requireFilterValue(permissionId, "permissionId"),
      undefined,
      { permissionId },
      by
    );
  }

  /**
   * Delete a permission by action and resource if it's not assigned to any roles.
   *
   * @param action - Permission action
   * @param resource - Permission resource
   * @param by - As {@link deletePermissionById}'s.
   * @throws NextlyError(NOT_FOUND) when no permission matches.
   * @throws NextlyError(FORBIDDEN) when the permission is built in.
   * @throws NextlyError(BUSINESS_RULE_VIOLATION) when the permission is in use.
   */
  async deletePermission(
    action: string,
    resource: string,
    by?: RoleChangeBy
  ): Promise<void> {
    // Found before the deletion's transaction opens, matched without regard
    // to case as `listPermissions` matches: a plain read inside it would take
    // its snapshot before the permission's lock (`removePermission`), and a
    // locking read through `LOWER()` uses no index, which on MySQL locks every
    // row of the table.
    const found = await this.findByActionResource(action, resource);
    await this.removePermission(
      found === null ? undefined : String(found.id),
      { action, resource },
      { action, resource },
      by
    );
  }
}
