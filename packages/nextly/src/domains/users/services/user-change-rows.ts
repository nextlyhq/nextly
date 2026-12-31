/**
 * The security rows a change to an account records: it was added or invited,
 * its details changed, it was switched off or on, its password set by
 * someone, its invitation taken up.
 *
 * Each is written in the change's transaction through the one writer of
 * people-and-access rows (`recordPeopleChange`), naming who acted and the
 * account, never its address or any value: `changed` lists field names.
 *
 * @module domains/users/services/user-change-rows
 */

import { eq, type Column } from "drizzle-orm";

import type { RequestActor } from "../../../auth/request-actor";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import type { LockableRead, RowLockServer } from "../../../shared/lib/row-lock";
import {
  sameStoredValue,
  type StoredAs,
} from "../../../shared/lib/same-stored-value";
import type { UserUpdateData } from "../../../types/database-operations";
import { recordPeopleChange } from "../../auth/services/people-change-row";
import type { SecurityActor } from "../../auth/services/security-actor";
import { securityActorFor } from "../../auth/services/user-role-service";

/** How an account came to be, as its `user-created` row says. */
export type CreationVia =
  | "admin"
  | "signup"
  | "setup"
  | "external"
  | "plugin"
  | "server";

/** Who an account is created for, as `createLocalUser` is told. */
type CreationCaller = "app" | "plugin" | "self-registration" | "setup";

/**
 * How an account made by `caller` came to be. The app's own creation is a
 * person's or a key's when the request named one, and the site's own code's
 * when nobody did.
 */
export function creationVia(
  caller: CreationCaller,
  actor: RequestActor | undefined
): CreationVia {
  switch (caller) {
    case "self-registration":
      return "signup";
    case "setup":
      return "setup";
    case "plugin":
      return "plugin";
    case "app":
      return actor?.id === undefined ? "server" : "admin";
  }
}

/**
 * Who a creation is recorded as made by, read in `tx`: the request's person
 * or key when it named one. Someone registering themselves, setting up the
 * install or arriving through a login provider made their own account, so
 * they are named as who made it. Anything else is the site's own code,
 * recorded as core.
 */
export async function creatorOf(
  tx: unknown,
  via: CreationVia,
  actor: RequestActor | undefined,
  newUserId: string
): Promise<{ by: SecurityActor | undefined; madeThemselves: boolean }> {
  const named = await securityActorFor(tx, actor);
  if (named) return { by: named, madeThemselves: false };
  if (via === "signup" || via === "setup" || via === "external") {
    return {
      by: { userId: newUserId, actor: { type: "user", id: newUserId } },
      madeThemselves: true,
    };
  }
  return { by: undefined, madeThemselves: false };
}

/**
 * The row for an account made, in `tx`: invited when it was made without a
 * password, otherwise added, with how it came to be.
 */
export function recordUserCreated(
  tx: unknown,
  by: SecurityActor | undefined,
  userId: string,
  created: { invited: boolean; via: CreationVia }
): Promise<void> {
  return created.invited
    ? recordPeopleChange(tx, "user-invited", by, { targetUserId: userId })
    : recordPeopleChange(tx, "user-created", by, {
        targetUserId: userId,
        metadata: { via: created.via },
      });
}

/**
 * The account's own columns an update can move, by the name a request sets
 * them with. The password, activation and roles have rows of their own, and
 * the bookkeeping columns beside them (`updatedAt`, `emailVerifiedVia`,
 * `passwordUpdatedAt`, `mustChangePassword`, `deactivatedAt`) move only with
 * one of these.
 */
const DETAIL_COLUMNS = ["email", "name", "image", "emailVerified"] as const;

/** How each detail's column holds its value (`sameStoredValue`). */
const DETAIL_STORED_AS: Record<(typeof DETAIL_COLUMNS)[number], StoredAs> = {
  email: "text",
  name: "text",
  image: "text",
  emailVerified: "date",
};

/** What an account held before an update, as its rows compare it. */
export interface AccountBefore {
  /** The account's id as its row spells it. */
  id: unknown;
  email: unknown;
  name: unknown;
  image: unknown;
  emailVerified: unknown;
  isActive: unknown;
  deactivatedAt: unknown;
}

/** The account columns `accountUnderLock` reads. */
type AccountColumns = { [K in keyof AccountBefore]: Column };

/** A one-row select that can take a row lock. */
interface AccountReader {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): LockableRead<unknown[]>;
      };
    };
  };
}

/**
 * What account `userId` holds, read in `tx`, the update's transaction, under
 * the exclusive lock on its row that the update's write then holds until it
 * commits: no other change to the account commits between this read and the
 * write, so the update's rows name only what it moved. Null when no account
 * has the id.
 */
export async function accountUnderLock(
  tx: unknown,
  users: AccountColumns,
  server: RowLockServer,
  userId: string
): Promise<LockedBaseline<AccountBefore | null>> {
  const read = await LockedBaseline.read(
    (tx as AccountReader)
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        image: users.image,
        emailVerified: users.emailVerified,
        isActive: users.isActive,
        deactivatedAt: users.deactivatedAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
    server
  );
  return LockedBaseline.derive(
    read,
    rows => (rows[0] as AccountBefore | undefined) ?? null
  );
}

/**
 * Write the rows one update of an account records, in `tx`, after its
 * writes: `user-updated` naming the details and custom fields that moved,
 * `password-changed` when someone set its password, and `user-deactivated`
 * or `user-reactivated` when it was switched off or on. An update that moved
 * none of these writes none; a role it gave or took has rows of its own.
 *
 * What moved is what `written` holds that `before` did not: the account read
 * under its lock in this transaction, before the write (`accountUnderLock`).
 * A detail written as the row already held it did not move, and neither did
 * an account switched off that was off already. `customFieldsMoved` names the
 * custom fields that moved, compared with their row read under the same lock.
 */
export async function recordUserUpdate(
  tx: unknown,
  by: SecurityActor | undefined,
  userId: string,
  update: {
    before: LockedBaseline<AccountBefore | null>;
    written: UserUpdateData;
    customFieldsMoved?: LockedBaseline<readonly string[]>;
  }
): Promise<void> {
  const before = update.before.value;
  if (before === null) return;
  const { written } = update;
  const changed: string[] = DETAIL_COLUMNS.filter(
    column =>
      written[column] !== undefined &&
      !sameStoredValue(
        before[column],
        written[column],
        DETAIL_STORED_AS[column]
      )
  );
  changed.push(...(update.customFieldsMoved?.value ?? []));
  const target = { targetUserId: userId };
  if (changed.length > 0) {
    await recordPeopleChange(tx, "user-updated", by, {
      ...target,
      metadata: { changed },
    });
  }
  if (written.passwordHash !== undefined) {
    await recordPeopleChange(tx, "password-changed", by, target);
  }
  const wasActive = sameStoredValue(before.isActive, true, "flag");
  // Switched off: an account that was on, or one never deactivated, such as
  // a self-registration still waiting on its link, which this stops.
  if (
    written.isActive === false &&
    (wasActive || before.deactivatedAt == null)
  ) {
    await recordPeopleChange(tx, "user-deactivated", by, target);
  } else if (written.isActive === true && !wasActive) {
    await recordPeopleChange(tx, "user-reactivated", by, target);
  }
}
