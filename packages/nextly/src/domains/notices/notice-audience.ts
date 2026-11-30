/**
 * Who receives a kind with an audience: everyone holding its permission.
 *
 * An alert goes to every person who holds the permission its kind names, at
 * the moment it is recorded (one row each, so each has their own read state).
 * Someone given the permission later receives it the next time the area
 * reports the problem again; those who have it already are left alone.
 *
 * The holders are found the way review work finds them (`rolesHolding`): the
 * roles granted the permission, the super-admin role, and every role
 * inheriting one of those. Each person holding one of those roles is then
 * asked the one access question (`hasPermission`), so an expired role or any
 * rule the access decision applies counts here exactly as it counts
 * everywhere else; a deactivated account is passed over. The same question decides, at read
 * time, whether a person still sees the kind's items.
 *
 * Read on the pool, never on a transaction: a caller asks before it opens
 * the transaction its writes go in.
 *
 * @module domains/notices/notice-audience
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { hasPermission } from "../../services/lib/permissions";
import { rolesHolding } from "../workflows/holders";

import type { NoticeAudience } from "./notice-kinds";

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** Whether this person holds the audience's permission now. */
export function holdsAudience(
  userId: string,
  audience: NoticeAudience
): Promise<boolean> {
  return hasPermission(userId, audience.action, audience.resource);
}

/** Everyone who holds the audience's permission now, each once. */
export async function audienceHolders(
  adapter: DrizzleAdapter,
  audience: NoticeAudience
): Promise<string[]> {
  const roles = await rolesHolding(adapter, audience.action, audience.resource);
  const candidates = new Set<string>();
  for (let at = 0; at < roles.length; at += ID_CHUNK) {
    const rows = await adapter.select<{ userId: unknown }>("user_roles", {
      columns: ["userId"],
      where: {
        and: [
          {
            column: "roleId",
            op: "IN",
            value: roles.slice(at, at + ID_CHUNK),
          },
        ],
      },
    });
    for (const row of rows) candidates.add(String(row.userId));
  }
  const holders: string[] = [];
  for (const userId of await activePeople(adapter, [...candidates])) {
    if (await holdsAudience(userId, audience)) holders.push(userId);
  }
  return holders;
}

/**
 * Those of `ids` whose accounts exist and are active: a deactivated account
 * keeps its roles, but nobody signs in to read what it is sent.
 */
async function activePeople(
  adapter: DrizzleAdapter,
  ids: readonly string[]
): Promise<string[]> {
  const active: string[] = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const rows = await adapter.select<{ id: unknown; isActive: unknown }>(
      "users",
      {
        columns: ["id", "isActive"],
        where: {
          and: [
            { column: "id", op: "IN", value: ids.slice(at, at + ID_CHUNK) },
          ],
        },
      }
    );
    // SQLite stores a boolean as 0 or 1.
    for (const row of rows) if (row.isActive) active.push(String(row.id));
  }
  return active;
}
