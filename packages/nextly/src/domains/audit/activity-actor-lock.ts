/**
 * The lock a change recorded in the activity log takes first: the account of
 * the person making it.
 *
 * The change's activity row checks that account, under a shared lock, when
 * it is written, after the change (`insertErasureAware`). Taken only then, a
 * change would already hold the rows it wrote, an endpoint's, the settings
 * row, a plugin's settings, while waiting for the account; and a deletion of
 * the account holds the account while it clears that person from the same
 * rows, which its foreign keys and its own erasure reach. Each would wait on
 * the other. Taken first, every change locks the account before the rows it
 * owns, as a deletion does, and as every change to people and their access
 * does (`lockSecurityActor`).
 *
 * The rows a deletion of the account reaches: a webhook endpoint the person
 * made, whose creator key is `ON DELETE SET NULL`; a plugin's settings rows
 * naming them, which the deletion clears; the table a Schema Builder save's
 * migration file alters, where the deletion empties a relationship column
 * naming them (locked before the file's first statement, `lockSchemaSaver`);
 * and the rows any later recorder writes that point at the account.
 *
 * Only a person's account is checked by an activity row, so only a person's
 * is locked: an API key's change and the site's own work take no account
 * lock. SQLite takes no row lock.
 *
 * @module domains/audit/activity-actor-lock
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { getDialectTables } from "../../database/index";
import { drizzleHandleOf } from "../../shared/lib/drizzle-handle-of";
import { lockSecurityActor } from "../auth/services/security-actor";

import { rowLockServer } from "./audit-log-writer";

/**
 * Lock, in `tx`, the account of the person `actor` names, shared, before the
 * change takes any lock of its own. `adapter` and `dialect` say which lock
 * the server takes.
 */
export function lockActivityActor(
  tx: unknown,
  actor: RequestActor | null | undefined,
  adapter: unknown,
  dialect: SupportedDialect
): Promise<void> {
  if (actor?.type !== "user" || !actor.id) return Promise.resolve();
  return lockSecurityActor(
    drizzleHandleOf(tx),
    rowLockServer(adapter, dialect),
    getDialectTables(dialect).users,
    { userId: actor.id, actor }
  );
}
