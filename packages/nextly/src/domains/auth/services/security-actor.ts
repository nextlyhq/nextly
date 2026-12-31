/**
 * Who made a change to people or their access, as the security rows of the
 * change name them, and the lock a change takes on that account first.
 *
 * Kept apart from the services that write those rows, and importing nothing
 * of theirs, so the account, key and role services can all name their actor
 * alike without importing one another.
 *
 * @module domains/auth/services/security-actor
 */
import { eq, type Column } from "drizzle-orm";

import type { RequestActor } from "../../../auth/request-actor";
import {
  readUnderRowLock,
  type LockableRead,
  type RowLockServer,
} from "../../../shared/lib/row-lock";
import {
  auditActorKindOf,
  type AuditEvent,
} from "../../audit/audit-log-writer";

/**
 * Who made a change to people or their access, as its security row names
 * them: the account that made it, which for an API key is the key's maker,
 * and the actor the request resolved, which is the key itself when one was
 * used. Absent for trusted server code (a seed, the CLI, the Direct API with
 * no user), whose rows are recorded as core's.
 */
export interface SecurityActor {
  readonly userId: string;
  readonly actor: RequestActor;
}

/**
 * The actor columns of a security row about people and their access: a
 * person, a key by its maker with the key's id added to `metadata`, or core
 * for trusted server code. Shared by the role, key and deletion rows, so they
 * name an actor alike. The key's id is added only when the actor carries one
 * that is not its maker's own id, which an actor built without a key id
 * falls back to.
 */
export function securityActorColumns(
  by: SecurityActor | undefined,
  metadata: Record<string, unknown>
): Pick<AuditEvent, "actorKind" | "actorUserId" | "attribution"> {
  if (!by || !by.userId || by.actor.type === "system") {
    return { actorKind: "core" };
  }
  const keyId = by.actor.type === "apiKey" ? by.actor.id : undefined;
  if (keyId !== undefined && keyId !== by.userId) metadata.apiKeyId = keyId;
  return {
    actorKind: auditActorKindOf(by.actor),
    actorUserId: by.userId,
    ...(by.actor.attribution ? { attribution: by.actor.attribution } : {}),
  };
}

/** The Drizzle surface a row is read through under its lock. */
export interface ActorLockDb {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): LockableRead<unknown[]>;
      };
    };
  };
}

/**
 * Take the existence-check lock on the actor's account in `tx`, before the
 * change takes any lock of its own.
 *
 * The change's security row reads the actor's account under this lock when
 * it is written, after the change. Taken only then, a change would hold its
 * key or assignment row while waiting for the account, and a deletion of
 * that account holds the account while waiting for the same key or
 * assignment row, which its foreign keys reach: each would wait on the
 * other. Taken first, every one of them locks the account before the rows
 * that belong to it, as a deletion does. SQLite takes no row lock.
 *
 * `writesOwnRow` is for a change that then writes the actor's own account
 * row: a person editing their own details or password. The lock is taken
 * exclusive from the start there. A shared lock the change then upgraded to
 * write the row would deadlock against the same change made at the same
 * moment, each holding the share the other's write waits on.
 */
export async function lockSecurityActor(
  tx: unknown,
  server: RowLockServer,
  users: { id: Column },
  by: SecurityActor | undefined,
  options: { writesOwnRow?: boolean } = {}
): Promise<void> {
  await lockAccountsInOrder(tx, server, users, [
    { userId: by?.userId, exclusive: options.writesOwnRow === true },
  ]);
}

/** An account a change locks, and whether it locks it exclusive. */
export interface AccountLock {
  /** The account's id; none (trusted server code) locks nothing. */
  readonly userId: string | undefined;
  /** Exclusive where the change writes the account's row; shared else. */
  readonly exclusive?: boolean;
}

/**
 * Lock every account a change names in `tx`, before any other row it takes,
 * in one order: ascending id. Two changes that each name the same two
 * accounts, a person editing another while that other edits them, then take
 * them in the same order and one waits for the other; locked as each change
 * met them, the actor's first, each would hold one and wait for the other.
 * An account named twice (the person changing their own account) is locked
 * once, exclusive if either asks for it. SQLite takes no row lock.
 *
 * The order is by id as stored, letters folded, so two spellings of one id
 * that MySQL matches alike sort as one.
 */
export async function lockAccountsInOrder(
  tx: unknown,
  server: RowLockServer,
  users: { id: Column },
  accounts: readonly AccountLock[]
): Promise<void> {
  const exclusiveById = new Map<string, boolean>();
  for (const { userId, exclusive } of accounts) {
    if (!userId) continue;
    const key = [...exclusiveById.keys()].find(
      id => id.toLowerCase() === userId.toLowerCase()
    );
    const id = key ?? userId;
    exclusiveById.set(id, exclusiveById.get(id) === true || exclusive === true);
  }
  const ordered = [...exclusiveById.keys()].sort((a, b) =>
    a.toLowerCase() < b.toLowerCase()
      ? -1
      : a.toLowerCase() > b.toLowerCase()
        ? 1
        : 0
  );
  for (const id of ordered) {
    await readUnderRowLock(
      (tx as ActorLockDb)
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, id))
        .limit(1),
      server,
      exclusiveById.get(id) === true ? "exclusive" : "existence-check"
    );
  }
}
