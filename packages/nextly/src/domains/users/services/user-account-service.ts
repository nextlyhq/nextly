/**
 * UserAccountService - Profile, Account, and Password operations
 *
 * Handles current user profile updates and password-related operations.
 * Linked external accounts are not managed here: their listing and
 * unlinking endpoints are retired.
 *
 * @example
 * ```typescript
 * const accountService = new UserAccountService(adapter, logger);
 *
 * const profile = await accountService.getCurrentUser(userId);
 * await accountService.updateCurrentUser(userId, { name: 'New Name' });
 * ```
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq, inArray } from "drizzle-orm";

import type { MinimalUser } from "@nextly/types/auth";

// PR 4 of unified-error-system migration: ServiceError result-shapes →
// NextlyError throws. Methods now return data directly or throw.
import { toDbError } from "../../../database/errors";
import { appPasswordDigester } from "../../../di/password-digester";
import { NextlyError } from "../../../errors";
import { BaseService } from "../../../services/base-service";
import type { Logger } from "../../../services/shared";
import { requireFilterValue } from "../../../shared/lib/require-filter-value";
import { rowLockServer } from "../../audit/audit-log-writer";
import { recordPeopleChange } from "../../auth/services/people-change-row";
import {
  lockAccountsInOrder,
  type SecurityActor,
} from "../../auth/services/security-actor";
import { parseInterfaceLanguage } from "../interface-language";

import { isPasswordSet } from "./password-presence";
import {
  passwordColumns,
  storeRehashedPassword,
  updateUserEndingSessions,
  type PasswordWriteTx,
} from "./password-write";
import { accountUnderLock, recordUserUpdate } from "./user-change-rows";
import { UserQueryService } from "./user-query-service";

/**
 * Response type for single user operations.
 * Post-migration: data is returned directly (callers no longer destructure
 * `.success`/`.data`); failures throw NextlyError.
 */
export type GetUserResponse = MinimalUser;

/**
 * The signed-in person's own profile: their user, their roles' names, and
 * whether the account has a password, never the password's hash.
 */
export type CurrentUserResponse = GetUserResponse & {
  roleNames: string[];
  /**
   * Whether the account has a password to sign in with. False for an account
   * with none set (one that signs in through single sign-on, or one created
   * without a password): the admin then offers no password change it could
   * not make.
   */
  hasPassword: boolean;
};

/**
 * The width of `users.name` and `users.image` on MySQL, the narrowest of the
 * dialects (both are text on PostgreSQL and SQLite): the longest value every
 * installation can store.
 */
const PROFILE_TEXT_MAX = 255;

/**
 * Refuse a profile change whose name or image address is longer than every
 * dialect stores, naming the field, before anything is read or written. MySQL
 * would otherwise refuse the write with a database error, or cut the value
 * short, while PostgreSQL and SQLite kept it whole.
 */
function assertProfileTextFits(changes: {
  name?: string;
  image?: string;
}): void {
  const tooLong = (["name", "image"] as const).filter(
    field =>
      typeof changes[field] === "string" &&
      // Characters, as the column counts them, not UTF-16 units: an emoji
      // is one character and two units.
      [...changes[field]].length > PROFILE_TEXT_MAX
  );
  if (tooLong.length === 0) return;
  throw NextlyError.validation({
    errors: tooLong.map(field => ({
      path: field,
      code: "TOO_LONG",
      message:
        field === "name"
          ? `A name can be at most ${PROFILE_TEXT_MAX} characters.`
          : `A picture's address can be at most ${PROFILE_TEXT_MAX} characters. Choose another picture.`,
    })),
  });
}

export class UserAccountService extends BaseService {
  private queryService: UserQueryService;

  /**
   * Creates a new UserAccountService instance.
   *
   * @param adapter - Database adapter for multi-database support
   * @param logger - Logger instance
   */
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);

    this.queryService = new UserQueryService(adapter, logger);
  }

  // ========================================
  // Profile Operations
  // ========================================

  /**
   * Get the current user's profile: the user as `getUserById` reads them,
   * plus the names of the roles they hold now, which the admin shows beside
   * their email, and whether the account has a password, which decides
   * whether the admin offers a password change. `roles` keeps its ids, so a
   * reader of it sees no change.
   *
   * @throws NextlyError(NOT_FOUND) when the user does not exist.
   */
  async getCurrentUser(userId: number | string): Promise<CurrentUserResponse> {
    // One read of the user answers both the profile and whether the account
    // has a password, so the profile costs no query more than it did.
    const user = await this.queryService.getOwnUserById(userId);
    return { ...user, roleNames: await this.roleNamesOf(user.roles ?? []) };
  }

  /**
   * The names of the roles with these ids: the ids the profile itself
   * carries, so its ids and names always describe the same roles, however the
   * person's assignments change between reads. In alphabetical order, so they
   * read the same on every request and database, and without an unnamed one.
   * Empty when they cannot be read: the profile is still answered, only the
   * role is missing beside the email, and the failure is logged.
   */
  private async roleNamesOf(roleIds: readonly string[]): Promise<string[]> {
    if (roleIds.length === 0) return [];
    try {
      const { roles } = this.tables;
      const rows = (await this.db
        .select({ name: roles.name })
        .from(roles)
        .where(inArray(roles.id, [...roleIds]))) as Array<{
        name: string | null;
      }>;
      return rows
        .map(row => row.name ?? "")
        .filter(name => name !== "")
        .sort();
    } catch (error) {
      this.logger.warn("The current user's role names could not be read.", {
        roleIds: [...roleIds],
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Update the current user's own profile: name, image and interface
   * language. The interface language is checked before anything is read or
   * written, and only this path sets it.
   *
   * @throws NextlyError(NOT_FOUND) when the user does not exist
   *   (propagated from queryService.getUserById).
   * @throws NextlyError(DUPLICATE) on unique-violation collisions (e.g.
   *   email already belongs to another user).
   * @throws NextlyError on other DB errors via fromDatabaseError.
   *
   * @param by - Who the request authenticated as, named by the edit's
   *   security row: an API key acting for the person is recorded as the key.
   *   Absent, as for trusted server code acting for the person, the person
   *   is named.
   */
  async updateCurrentUser(
    userId: number | string,
    changes: {
      name?: string;
      image?: string;
      interfaceLanguage?: string | null;
    },
    by?: SecurityActor
  ): Promise<GetUserResponse> {
    assertProfileTextFits(changes);
    const interfaceLanguage = parseInterfaceLanguage(changes);
    // Validate that user exists first. getUserById throws NOT_FOUND when
    // missing; we let that propagate unchanged.
    await this.queryService.getUserById(userId);

    const { users } = this.tables;

    // Only allow updating name and image for current user
    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (changes.name !== undefined) {
      updateData.name = changes.name;
    }

    if (changes.image !== undefined) {
      updateData.image = changes.image;
    }

    if (interfaceLanguage !== undefined) {
      updateData.interfaceLanguage = interfaceLanguage;
    }

    try {
      // The edit and its row in one transaction, the person named as who
      // made it: the row commits with the edit, or neither does.
      await this.withTransaction(async tx => {
        // The account's details as they stand, read under its lock, taken
        // exclusive from the start since the edit writes this same row
        // next. Read before the lock, an edit committed while this one
        // waited would be missed: this one changing it back would then
        // compare equal to the old reading and record nothing.
        const before = await accountUnderLock(
          tx,
          users,
          rowLockServer(this.adapter, this.dialect),
          String(userId)
        );
        if (before.value === null) {
          throw NextlyError.notFound({
            logContext: { entity: "user", userId },
          });
        }
        // The person, as the account the row reads it from, by its stored id.
        const self = String(before.value.id);
        await (tx as typeof this.db)
          .update(users)
          .set(updateData)
          .where(eq(users.id, userId));
        // The person's own details that moved, as an administrator's edit
        // records them. Their interface language is a preference of their
        // own, which changes nothing anyone else sees, so it is not among
        // them.
        await recordUserUpdate(
          tx,
          by ?? { userId: self, actor: { type: "user", id: self } },
          self,
          {
            before,
            written: {
              ...(changes.name !== undefined ? { name: changes.name } : {}),
              ...(changes.image !== undefined ? { image: changes.image } : {}),
            },
          }
        );
      });
    } catch (error) {
      // An account gone by the time its lock was taken is answered as gone.
      if (NextlyError.is(error)) throw error;
      // Pattern B: unique-violation on (email) → DUPLICATE; everything else
      // routes through fromDatabaseError. §13.8: no identifiers in the
      // public message; the user id + a routing reason go to logContext.
      // Normalise raw driver errors to DbError so the unique-violation
      // branch and fromDatabaseError both see the right kind. Without this
      // a real PG 23505 collapses to INTERNAL_ERROR.
      const dbErr = toDbError(this.dialect, error);
      if (dbErr.kind === "unique-violation") {
        throw NextlyError.duplicate({
          logContext: { reason: "email-conflict", userId },
        });
      }
      throw NextlyError.fromDatabaseError(dbErr);
    }

    // Fetch and return updated user
    return this.queryService.getUserById(userId);
  }

  // ========================================
  // Password Operations
  // ========================================

  /**
   * Set a user's password hash, as an administrator does, ending every
   * session the account holds.
   *
   * The same write `updateUser` makes when it sets a password, so the
   * raw-hash route cannot set one and leave the old sessions renewing.
   *
   * @throws NextlyError(NOT_FOUND) when the user does not exist.
   * @throws NextlyError on DB errors via fromDatabaseError.
   */
  async updatePasswordHash(
    userId: number | string,
    passwordHash: string,
    by?: SecurityActor
  ): Promise<void> {
    // Before any read: the one password write whose hash comes from outside,
    // so it must be one. A raw password sent here was stored as given; it is
    // refused now as invalid input, never echoed or logged, and before the
    // catch around the write could report it as a database failure. A hash
    // the app's sign-in verifies: core's bcrypt, or one the app's own hasher
    // recognises.
    if (!appPasswordDigester().isHash(passwordHash)) {
      throw NextlyError.validation({
        errors: [
          {
            path: "passwordHash",
            code: "INVALID",
            message: "Not a password hash.",
          },
        ],
        logContext: { reason: "password-hash-route-not-a-hash", userId },
      });
    }
    const set = passwordColumns(passwordHash);

    // Check if user exists. §13.8 + spec note: user existence is sensitive,
    // so the public message stays generic; the id flows through logContext.
    let user;
    try {
      user = await this.db.query.users.findFirst({
        where: { id: requireFilterValue(userId, "userId") },
        columns: { id: true },
      });
    } catch (err) {
      // Normalise raw driver errors so the DB kind is preserved.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }

    if (!user) {
      throw NextlyError.notFound({
        logContext: { entity: "user", id: userId },
      });
    }

    try {
      await this.withTransaction(async tx => {
        // Who sets it and the account it is set on, in ascending id order
        // (`lockAccountsInOrder`): the account exclusive, as its row is
        // written next; who sets it shared, unless it is the same account.
        await lockAccountsInOrder(
          tx,
          rowLockServer(this.adapter, this.dialect),
          this.tables.users,
          [{ userId: by?.userId }, { userId: String(user.id), exclusive: true }]
        );
        await updateUserEndingSessions(
          tx as PasswordWriteTx,
          this.tables,
          this.dialect,
          { userId, set, adapter: this.adapter }
        );
        // Who set it and for whom, in the same transaction.
        await recordPeopleChange(tx, "password-changed", by, {
          targetUserId: String(user.id),
        });
      });
    } catch (err) {
      // Normalise raw driver errors so the kind is preserved.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Store a proven password again with the app's hasher, in place of the
   * bcrypt value core stored before the app configured it: only while the
   * stored value is still `from`, and only the hash.
   *
   * @throws NextlyError on DB errors via fromDatabaseError.
   */
  async storeRehashedPassword(
    userId: string,
    from: string,
    to: string
  ): Promise<void> {
    try {
      await this.withTransaction(async tx => {
        await storeRehashedPassword(tx as PasswordWriteTx, this.tables, {
          userId,
          from,
          to,
        });
      });
    } catch (err) {
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Set the password a user chose for their own account, ending every
   * session it holds.
   *
   * Conditional on the account not being deactivated, in the same statement:
   * an access token still inside its lifetime must not set a password for a
   * later reactivation to switch on.
   *
   * @returns Whether the password was set; `false` when the account is
   *   deactivated or gone.
   * @throws NextlyError on DB errors via fromDatabaseError.
   */
  async changeOwnPasswordHash(
    userId: number | string,
    passwordHash: string
  ): Promise<boolean> {
    const set = passwordColumns(passwordHash);
    let changed = 0;
    try {
      await this.withTransaction(async tx => {
        changed = await updateUserEndingSessions(
          tx as PasswordWriteTx,
          this.tables,
          this.dialect,
          {
            userId,
            set,
            unlessDeactivated: true,
            adapter: this.adapter,
          }
        );
      });
    } catch (err) {
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
    return changed === 1;
  }

  /**
   * Check if a user has a password set
   */
  async hasPassword(userId: number | string): Promise<boolean> {
    const user = await this.db.query.users.findFirst({
      where: { id: requireFilterValue(userId, "userId") },
      columns: {
        passwordHash: true,
      },
    });
    // The same rule the profile's read answers with (`isPasswordSet`).
    return isPasswordSet(user?.passwordHash);
  }

  /**
   * Get a user's password hash by ID
   */
  async getUserPasswordHashById(
    userId: number | string
  ): Promise<string | null> {
    const user = await this.db.query.users.findFirst({
      where: { id: requireFilterValue(userId, "userId") },
      columns: {
        passwordHash: true,
      },
    });
    return user?.passwordHash ?? null;
  }

  // ========================================
  // OAuth Account Operations
  // ========================================
}
