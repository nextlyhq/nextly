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
 * inheriting one of those. The people holding one of those roles are then
 * answered all at once as review work answers them (`holderAnswers`): the
 * roles in force each holds, read a statement per 500, so an expired role
 * counts for nothing and a deactivated account is passed over, without a
 * round trip per person. At read time, whether a person still sees the
 * kind's items is the one access question (`hasPermission`).
 *
 * Read on the pool, never on a transaction: a caller asks before it opens
 * the transaction its writes go in.
 *
 * @module domains/notices/notice-audience
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { hasPermission } from "../../services/lib/permissions";
import { holderAnswers, holderKey, rolesHolding } from "../workflows/holders";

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
  // The roles just walked are the ones each person is answered against, so
  // they are handed in rather than walked a second time.
  const answers = await holderAnswers(
    adapter,
    [...candidates].map(id => ({ kind: "user" as const, id })),
    audience.action,
    audience.resource,
    new Map([[audience.action, roles]])
  );
  return [...candidates].filter(
    id => answers.get(holderKey({ kind: "user", id })) === "holds"
  );
}
