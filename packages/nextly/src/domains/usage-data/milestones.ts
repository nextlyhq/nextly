/**
 * The site's three first-time milestones, and the record that each passed:
 * its first administrator made, its first collection, and its first
 * published document.
 *
 * One `nextly_meta` row, `usage.milestones`, holds every milestone the site
 * has passed, with when and what became of it:
 *
 * - `sent`: claimed for sending by the server that saw it pass, which sends it
 *   once, after the response of the request it came with;
 * - `not-sent`: passed while the site was not sharing usage data (its switch
 *   off, a server variable set, or the site held), or before the release that
 *   sends milestones: never sent later;
 * - `waiting`: the first administrator made headless with the switch on; the
 *   site sends it from its own server after its next request, and settles it
 *   then as `sent`, or as `not-sent` if the site is not sharing by then.
 *
 * Every change is a compare-and-set from the exact row read, so of several
 * servers seeing one milestone pass at once, exactly one records it, and only
 * that one sends it. A milestone already in the row is never changed again,
 * except a `waiting` one, settled once. Nothing else is kept: the answer to
 * "How did you hear about Nextly?" travels in the event and is never stored.
 *
 * @module domains/usage-data/milestones
 * @experimental
 */

import { z } from "zod";

import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";

/** The milestones, by the event each is sent as. */
const SITE_MILESTONES = [
  "admin_first_opened",
  "first_collection_created",
  "first_page_published",
] as const;

/** One milestone. @experimental */
export type SiteMilestone = (typeof SITE_MILESTONES)[number];

/** Who made the first administrator headless: the command's own run. */
const RunBy = z.enum(["person", "agent"]);

const PassedMark = z.object({
  at: z.string(),
  outcome: z.enum(["sent", "not-sent"]),
});

const WaitingMark = z.object({
  at: z.string(),
  outcome: z.literal("waiting"),
  runBy: RunBy,
  // An agent's name from the usage-data catalog's fixed list, checked again
  // by the catalog when the event is sent.
  agent: z.string().max(40).optional(),
});

const Mark = z.union([PassedMark, WaitingMark]);

/** What became of one milestone. @experimental */
export type MilestoneMark = z.infer<typeof Mark>;

/** A milestone made headless and still to be sent by the site. @experimental */
export type WaitingMilestone = z.infer<typeof WaitingMark>;

const StoredMilestones = z.object({
  admin_first_opened: Mark.optional(),
  first_collection_created: Mark.optional(),
  first_page_published: Mark.optional(),
});

/** Every milestone the site has passed. @experimental */
export type MilestoneRecord = z.infer<typeof StoredMilestones>;

/** The record read with its row's exact value, for a compare-and-set from it. */
interface ReadRecord {
  record: MilestoneRecord;
  raw: unknown;
}

/**
 * How many times a change that lost to another server's is tried again from
 * a fresh read. Each server adds at most three milestones in its life, so a
 * change loses only to another milestone landing in the same instant.
 */
const TRIES = 4;

/** The meta reads and writes the record takes. */
type MilestoneMeta = Pick<
  MetaService,
  "getEntry" | "insertIfAbsent" | "compareAndSet"
>;

/**
 * Every milestone passed, as a record of `not-sent` marks: what a stored
 * value this release cannot read is taken as, so nothing it may have held is
 * ever sent.
 */
function allPassed(at: string): MilestoneRecord {
  return Object.fromEntries(
    SITE_MILESTONES.map(name => [name, { at, outcome: "not-sent" as const }])
  );
}

/** The row, or null where no record has been started yet. */
async function readRow(
  meta: Pick<MetaService, "getEntry">
): Promise<ReadRecord | null> {
  const entry = await meta.getEntry<unknown>(USAGE_META_KEYS.milestones);
  if (!entry.present) return null;
  const parsed = StoredMilestones.safeParse(entry.value);
  return {
    record: parsed.success ? parsed.data : allPassed(new Date(0).toISOString()),
    raw: entry.value,
  };
}

/**
 * The milestones the site has passed, or null where its record has not been
 * started (`keepMilestoneBaseline`), when none may be decided yet.
 *
 * @experimental
 */
export async function readMilestones(
  meta: Pick<MetaService, "getEntry">
): Promise<MilestoneRecord | null> {
  return (await readRow(meta))?.record ?? null;
}

/**
 * Start the record, once in a site's life, with the milestones it has passed
 * already marked `not-sent`: on the first start of the release that sends
 * them, an existing site never reports what it did before. `passed` is asked
 * only where no record exists yet, and the record is a conditional insert, so
 * several servers starting together keep one.
 *
 * @experimental
 */
export async function keepMilestoneBaseline(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  passed: () => Promise<readonly SiteMilestone[]>,
  now: Date
): Promise<void> {
  if ((await meta.getEntry(USAGE_META_KEYS.milestones)).present) return;
  const at = now.toISOString();
  const record: MilestoneRecord = Object.fromEntries(
    (await passed()).map(name => [name, { at, outcome: "not-sent" as const }])
  );
  await meta.insertIfAbsent(USAGE_META_KEYS.milestones, record);
}

/**
 * Record that `name` passed, as `mark`, unless it is in the record already:
 * true when this call recorded it, so the caller alone may send it. Records
 * nothing, and answers false, where the record has not been started.
 *
 * @experimental
 */
export async function recordMilestone(
  meta: MilestoneMeta,
  name: SiteMilestone,
  mark: MilestoneMark
): Promise<boolean> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await readRow(meta);
    if (row === null || row.record[name] !== undefined) return false;
    const next: MilestoneRecord = { ...row.record, [name]: mark };
    if (await meta.compareAndSet(USAGE_META_KEYS.milestones, row.raw, next)) {
      return true;
    }
  }
  // Still losing to other changes: the next request tries again.
  return false;
}

/**
 * Settle a `waiting` milestone as `outcome`, answering the waiting mark when
 * this call settled it, so the caller alone may send it, and null when it was
 * not waiting or another server settled it first.
 *
 * @experimental
 */
export async function settleWaitingMilestone(
  meta: MilestoneMeta,
  name: SiteMilestone,
  outcome: "sent" | "not-sent"
): Promise<WaitingMilestone | null> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await readRow(meta);
    const mark = row?.record[name];
    if (row === null || mark?.outcome !== "waiting") return null;
    const next: MilestoneRecord = {
      ...row.record,
      [name]: { at: mark.at, outcome },
    };
    if (await meta.compareAndSet(USAGE_META_KEYS.milestones, row.raw, next)) {
      return mark;
    }
  }
  return null;
}

/**
 * Whether every milestone is settled: passed, and none still waiting. Once
 * it is, nothing about milestones is ever asked again.
 *
 * @experimental
 */
export function milestonesSettled(record: MilestoneRecord | null): boolean {
  return (
    record !== null &&
    SITE_MILESTONES.every(name => {
      const mark = record[name];
      return mark !== undefined && mark.outcome !== "waiting";
    })
  );
}

/**
 * The milestones a site has already passed, for its record's start: none for
 * a site with no administrator yet, which is a new site whose milestones are
 * all ahead of it; for one with an administrator, its first administrator,
 * and its first collection and first published document where it has any.
 * Where its counts cannot be read, every milestone, so a site never reports
 * one it may have passed before.
 *
 * @experimental
 */
export async function milestonesAlreadyPassed(
  hasAdministrator: () => Promise<boolean>,
  counts: () => Promise<{ collections: number; publishedDocuments: number }>
): Promise<SiteMilestone[]> {
  if (!(await hasAdministrator())) return [];
  try {
    const { collections, publishedDocuments } = await counts();
    return [
      "admin_first_opened",
      ...(collections > 0 ? (["first_collection_created"] as const) : []),
      ...(publishedDocuments > 0 ? (["first_page_published"] as const) : []),
    ];
  } catch {
    return [...SITE_MILESTONES];
  }
}
