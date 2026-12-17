/**
 * The reads the local owner rule needs, through the command's own connection: who the earliest
 * active administrator is, a person by id or email, and the role their name is shown with.
 *
 * "Administrator" is the set the last-super-admin guard keeps: an active account holding the
 * `super-admin` role, or a role inheriting it at any depth, with no expiry. One whose authority
 * lapses on a date is not an owner the command line falls back to, as it is not one the guard
 * keeps. The roles that confer the authority are the guard's own walk
 * (`rolesConferringSuperAdmin`), so the two never disagree about who counts.
 *
 * @module cli/local-owner/read-users
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { normalizeAccountEmail } from "../../auth/credentials/account-email";
import { getDialectTables } from "../../database/index";
import {
  rolesConferringSuperAdmin,
  type LastSuperAdminTx,
} from "../../domains/users/services/last-super-admin";

import type { LocalPersonRow } from "./resolve";

/** The role whose holders are administrators. */
const SUPER_ADMIN_ROLE_SLUG = "super-admin";

/** What the admin's Users screen shows for an account holding no role. */
const NO_ROLE_LABEL = "No role";

/** The tables a person is read from; a database that has not been migrated has none of them. */
const PEOPLE_TABLES = ["users", "roles", "user_roles", "role_inherits"];

type Rows = Array<Record<string, unknown>>;

/** A read that can be ordered, cut short, or awaited as it is. */
interface OrderedRead extends PromiseLike<Rows> {
  orderBy(...columns: unknown[]): OrderedRead;
  limit(count: number): PromiseLike<Rows>;
}

/** The slice of the query builder these reads use, on any dialect. */
interface PeopleDb {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): OrderedRead;
      innerJoin(
        table: unknown,
        on: unknown
      ): { where(condition: unknown): OrderedRead };
    };
  };
}

/** The reads, over one connection. */
export interface LocalPeople {
  /** Whether the database holds the tables people are kept in at all. */
  hasPeopleTables(): Promise<boolean>;
  /** The earliest-created active administrator; ties by id. */
  earliestActiveAdmin(): Promise<LocalPersonRow | undefined>;
  /** The account `id` names, active or not; undefined where there is none. */
  personById(id: string): Promise<LocalPersonRow | undefined>;
  /** The account with `email`, spelled as sign-in spells it, active or not. */
  personByEmail(email: string): Promise<LocalPersonRow | undefined>;
  /**
   * The role an account is shown with on the admin's Users screen: its first role by name, or
   * {@link NO_ROLE_LABEL}.
   */
  roleLabel(userId: string): Promise<string>;
}

/** A row read from `users` as the rule reads a person. */
function personOf(row: Record<string, unknown>): LocalPersonRow {
  const deactivatedAt = row.deactivatedAt;
  return {
    id: String(row.id),
    email: String(row.email),
    name: typeof row.name === "string" && row.name !== "" ? row.name : null,
    // SQLite and MySQL hand a boolean back as 0 or 1.
    isActive: Boolean(row.isActive),
    // A Date from most drivers; text or a number where a driver hands back the stored form.
    deactivatedAt:
      deactivatedAt instanceof Date
        ? deactivatedAt
        : typeof deactivatedAt === "string" || typeof deactivatedAt === "number"
          ? new Date(deactivatedAt)
          : null,
  };
}

/** The reads over `adapter`'s connection, with its dialect's tables. */
export function localPeopleOn(adapter: DrizzleAdapter): LocalPeople {
  const { dialect } = adapter.getCapabilities();
  const tables = getDialectTables(dialect);
  const db = adapter.getDrizzle<PeopleDb>();
  const { users, roles, userRoles } = tables;
  const personColumns = {
    id: users.id,
    email: users.email,
    name: users.name,
    isActive: users.isActive,
    deactivatedAt: users.deactivatedAt,
  };
  const first = async (read: PromiseLike<Rows>) => {
    const [row] = await read;
    return row === undefined ? undefined : personOf(row);
  };

  return {
    async hasPeopleTables() {
      for (const table of PEOPLE_TABLES) {
        if (!(await adapter.tableExists(table))) return false;
      }
      return true;
    },

    async earliestActiveAdmin() {
      const [role] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.slug, SUPER_ADMIN_ROLE_SLUG))
        .limit(1);
      if (role === undefined) return undefined;
      const conferring = await rolesConferringSuperAdmin(
        db as unknown as LastSuperAdminTx,
        tables,
        String(role.id)
      );
      return first(
        db
          .select(personColumns)
          .from(userRoles)
          .innerJoin(users, eq(users.id, userRoles.userId))
          .where(
            and(
              inArray(userRoles.roleId, conferring),
              isNull(userRoles.expiresAt),
              eq(users.isActive, true)
            )
          )
          .orderBy(asc(users.createdAt), asc(users.id))
          .limit(1)
      );
    },

    personById(id) {
      return first(
        db.select(personColumns).from(users).where(eq(users.id, id)).limit(1)
      );
    },

    personByEmail(email) {
      return first(
        db
          .select(personColumns)
          .from(users)
          .where(eq(users.email, normalizeAccountEmail(email)))
          .limit(1)
      );
    },

    async roleLabel(userId) {
      // The Users screen lists an account's roles by name and shows the first.
      const [row] = await db
        .select({ name: roles.name })
        .from(userRoles)
        .innerJoin(roles, eq(userRoles.roleId, roles.id))
        .where(eq(userRoles.userId, userId))
        .orderBy(asc(roles.name))
        .limit(1);
      return typeof row?.name === "string" && row.name !== ""
        ? row.name
        : NO_ROLE_LABEL;
    },
  };
}
