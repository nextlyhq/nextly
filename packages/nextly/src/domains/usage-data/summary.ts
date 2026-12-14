/**
 * The site's daily summary: which day is owed one, and the claim that lets
 * one server alone send it.
 *
 * A summary is owed on a day the site is asked something, once that day,
 * never for a day gone by: a site nobody used on a day sends nothing for it,
 * and a held site's days are never made up later. The day is the UTC date,
 * the same on every server whatever its time zone.
 *
 * The claim is one `nextly_meta` row, `usage.lastSummary`, holding the day of
 * the last summary and the properties it carried. A server moves it to today
 * by a compare-and-set from the exact row it read (or a conditional insert
 * where there is none), and only the server whose write landed sends. The
 * claim is made before the send: a summary whose send then fails is not tried
 * again that day, so the next try is the next day's summary.
 *
 * @module domains/usage-data/summary
 * @experimental
 */

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";

/** A day as `YYYY-MM-DD`, in UTC. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const StoredSummary = z.object({
  day: z.string().regex(DAY),
  sentAt: z.string(),
  claim: z.string(),
  properties: z.record(z.string(), z.unknown()),
});

/** The last summary, as kept. @experimental */
export type LastSummary = z.infer<typeof StoredSummary>;

/**
 * The UTC day `now` falls on, as `YYYY-MM-DD`.
 *
 * @experimental
 */
export function summaryDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Whether a summary is owed today, given the day of the last one (null for
 * none, or a row this release cannot read). A day after the last is owed; the
 * last day itself is not; nor is a day before it, which only a server whose
 * clock runs behind another's would see.
 *
 * @experimental
 */
export function summaryOwed(lastDay: string | null, today: string): boolean {
  return lastDay === null || lastDay < today;
}

/**
 * The last summary kept, or null for none. A row this release cannot read is
 * answered as its raw value with no day, so it is claimed over rather than
 * kept forever.
 *
 * @experimental
 */
export async function readLastSummary(
  meta: Pick<MetaService, "getEntry">
): Promise<{ summary: LastSummary | null; raw: unknown; present: boolean }> {
  const entry = await meta.getEntry<unknown>(USAGE_META_KEYS.lastSummary);
  if (!entry.present) return { summary: null, raw: undefined, present: false };
  const parsed = StoredSummary.safeParse(entry.value);
  return {
    summary: parsed.success ? parsed.data : null,
    raw: entry.value,
    present: true,
  };
}

/**
 * Claim today's summary, keeping `properties` as what it says: true when this
 * server's claim landed, so it alone sends today's summary. False when the
 * summary is not owed (another server claimed today first) or the claim lost
 * to one made at the same moment.
 *
 * @experimental
 */
export async function claimSummary(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">,
  now: Date,
  properties: Record<string, unknown>
): Promise<boolean> {
  const today = summaryDay(now);
  const last = await readLastSummary(meta);
  if (!summaryOwed(last.summary?.day ?? null, today)) return false;
  const next: LastSummary = {
    day: today,
    sentAt: now.toISOString(),
    claim: randomUUID(),
    properties,
  };
  if (last.present) {
    return meta.compareAndSet(USAGE_META_KEYS.lastSummary, last.raw, next);
  }
  await meta.insertIfAbsent(USAGE_META_KEYS.lastSummary, next);
  // Another server's first claim may have landed instead: its own claim id
  // tells this one's write from another's carrying the same day.
  const landed = await readLastSummary(meta);
  return landed.summary?.claim === next.claim;
}
