/**
 * The usage data notice: the people who may change a site's "Share anonymous
 * usage data" switch are told once, in the admin, when a release sends more.
 *
 * What each person has dismissed is the highest site notice version, kept in
 * a `nextly_meta` row of their own (`usage.noticeSeen.<user id>`), so two
 * people dismissing at once never write the same row, and a person is told
 * again only when a higher version is in force. A dismissal is a person's own
 * mark on what they have read, not a change to the site: it is not recorded
 * in the activity log. A deleted person's row is left in place.
 *
 * Nothing here sends anything, and nothing here decides who may ask: the
 * route asks for the permission to change general settings first.
 *
 * @module domains/usage-data/notice
 * @experimental
 */

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";
import { readUsageSwitch } from "./switch";

type Env = Readonly<Record<string, string | undefined>>;

/** A stored site notice version: a whole number, 1 or more. */
const StoredVersion = z.number().int().positive();

/**
 * The version owed to a person, or `null` when nothing is.
 *
 * @experimental
 */
export interface PendingUsageNotice {
  version: number;
}

/**
 * The `nextly_meta` key holding what `userId` has dismissed. Refuses an empty
 * id, which would make one key for every caller without one.
 *
 * @experimental
 */
export function noticeSeenKey(userId: string): string {
  if (userId === "") {
    throw NextlyError.internal({
      logContext: { reason: "usage notice mark asked for no person" },
    });
  }
  return `${USAGE_META_KEYS.noticeSeenPrefix}${userId}`;
}

/** A stored version, or 0 for no row or a value this never wrote. */
function versionOf(
  entry: Awaited<ReturnType<MetaService["getEntry"]>>
): number {
  if (!entry.present) return 0;
  const parsed = StoredVersion.safeParse(entry.value);
  return parsed.success ? parsed.data : 0;
}

/**
 * The highest site notice version `userId` has dismissed, 0 for none.
 *
 * @experimental
 */
export async function readNoticeSeen(
  meta: Pick<MetaService, "getEntry">,
  userId: string
): Promise<number> {
  return versionOf(await meta.getEntry(noticeSeenKey(userId)));
}

/**
 * The version owed to `userId` with `inForce` in force: `null` when none is
 * in force, while the switch is off or a server variable locks it (nothing
 * more is sent then), and for a version no higher than the one they
 * dismissed or the one the site was first started under.
 *
 * @experimental
 */
export async function pendingUsageNotice(input: {
  meta: Pick<MetaService, "getEntry">;
  env: Env;
  userId: string;
  inForce: number;
}): Promise<PendingUsageNotice | null> {
  const { meta, inForce } = input;
  if (inForce < 1) return null;
  const [state, seen, baseline] = await Promise.all([
    readUsageSwitch(meta, input.env),
    readNoticeSeen(meta, input.userId),
    meta.getEntry(USAGE_META_KEYS.noticeBaseline).then(versionOf),
  ]);
  if (!state.enabled || state.lockedBy !== null) return null;
  return inForce > Math.max(seen, baseline) ? { version: inForce } : null;
}

/**
 * How many times a dismissal that lost to another of the same person's is
 * tried again before it is told to reload.
 */
const DISMISS_TRIES = 3;

/**
 * Keep that `userId` dismissed `version`, with `inForce` in force.
 *
 * Refused for a version not in force: without that, a person could dismiss
 * versions not yet shipped and never be told of them. Only ever raises the
 * stored version, never lowers it, so a stale dismissal arriving late leaves
 * a later one in place. The first mark is a conditional insert and a raise a
 * compare-and-set from the exact value read, so two of one person's
 * dismissals at once settle to one row with the higher version.
 *
 * @experimental
 */
export async function markNoticeSeen(input: {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  userId: string;
  version: number;
  inForce: number;
}): Promise<void> {
  const { meta, version, inForce } = input;
  if (!Number.isInteger(version) || version < 1 || version > inForce) {
    throw NextlyError.validation({
      errors: [
        {
          path: "version",
          code: "NOT_IN_FORCE",
          message: "That version of the usage data notice is not in force.",
        },
      ],
      logContext: { version, inForce },
    });
  }
  const key = noticeSeenKey(input.userId);
  for (let attempt = 0; attempt < DISMISS_TRIES; attempt++) {
    const entry = await meta.getEntry(key);
    if (versionOf(entry) >= version) return;
    if (!entry.present) {
      await meta.insertIfAbsent(key, version);
      // Read back on the next pass: another dismissal may have landed first.
      continue;
    }
    if (await meta.compareAndSet(key, entry.value, version)) return;
  }
  // The last insert or raise may have landed, or a higher one beside it.
  if (versionOf(await meta.getEntry(key)) >= version) return;
  throw NextlyError.conflict({
    reason: "version",
    logContext: { key, version },
  });
}
