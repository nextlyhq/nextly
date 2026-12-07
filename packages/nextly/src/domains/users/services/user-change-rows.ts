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

import type { RequestActor } from "../../../auth/request-actor";
import type { UserUpdateData } from "../../../types/database-operations";
import type { SecurityActor } from "../../auth/services/api-key-service";
import { recordPeopleChange } from "../../auth/services/people-change-row";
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

/**
 * Write the rows one update of an account records, in `tx`, after its
 * writes: `user-updated` naming the details and custom fields that moved,
 * `password-changed` when someone set its password, and `user-deactivated`
 * or `user-reactivated` when it was switched off or on. An update that moved
 * none of these writes none; a role it gave or took has rows of its own.
 */
export async function recordUserUpdate(
  tx: unknown,
  by: SecurityActor | undefined,
  userId: string,
  written: UserUpdateData,
  customFieldsMoved: readonly string[]
): Promise<void> {
  const changed: string[] = DETAIL_COLUMNS.filter(
    column => written[column] !== undefined
  );
  changed.push(...customFieldsMoved);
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
  if (written.isActive === false) {
    await recordPeopleChange(tx, "user-deactivated", by, target);
  } else if (written.isActive === true) {
    await recordPeopleChange(tx, "user-reactivated", by, target);
  }
}
