/**
 * A person's recent items, as that person may see them now, and the record
 * of an item they opened.
 *
 * The person is always the signed-in one: their records are theirs alone,
 * and nothing here takes another person's id.
 *
 * What they are shown is decided by the read rules at the moment of reading,
 * never when the item was opened: a record of something they may not read now
 * is left out, with no title and no placeholder, and kept stored, so it comes
 * back if their access does; a deleted item's records go with it. Recording
 * needs read access to the item, so nobody learns that an entry exists by
 * recording it.
 *
 * @module domains/recent-items/recent-items-service
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import {
  bootedHeadingRegistries,
  type DocumentHeading,
  type DocumentRef,
  headingKey,
  type HeadingRegistries,
  readableHeadings,
} from "../../services/dashboard/readable-headings";
import type { ReadCaller } from "../../services/dashboard/readable-resources";

import {
  type ListedRecentItem,
  MAX_RECENT_PER_PERSON,
  RecentItems,
  type RecentTarget,
  targetColumns,
} from "./recent-items";

/**
 * One record as the person is shown it: the item it names, and its heading
 * as they read it now (its title, and its icon, status and update time where
 * it has them).
 */
interface ShownRecentItem extends DocumentHeading {
  targetType: "entry" | "single";
  targetSlug: string;
  /** The opened entry's id; "" for a Single. */
  entryId: string;
  openedAt: string;
}

/** The document a record names, as the headings are keyed. */
function refOf(
  item: Pick<ListedRecentItem, "targetType" | "targetSlug" | "entryId">
): DocumentRef {
  return item.targetType === "single"
    ? { kind: "single", slug: item.targetSlug, entryId: "" }
    : { kind: "collection", slug: item.targetSlug, entryId: item.entryId };
}

/**
 * The headings of `refs` the person may read now: in one go, and where that
 * fails (a collection whose table cannot be read, say), one collection or
 * Single at a time, leaving out those whose read fails, so one broken item
 * never hides the rest of the person's list. Each left out is logged.
 */
async function headingsOf(
  refs: readonly DocumentRef[],
  caller: ReadCaller,
  registries: HeadingRegistries
): Promise<Map<string, DocumentHeading>> {
  try {
    return await readableHeadings(refs, caller, registries);
  } catch {
    return headingsOneByOne(refs, caller, registries);
  }
}

/** `refs` grouped by the collection or Single they name. */
function byEntity(refs: readonly DocumentRef[]): Map<string, DocumentRef[]> {
  const groups = new Map<string, DocumentRef[]>();
  for (const ref of refs) {
    const key = `${ref.kind}:${ref.slug}`;
    groups.set(key, [...(groups.get(key) ?? []), ref]);
  }
  return groups;
}

/**
 * The headings of `refs` read one collection or Single at a time, leaving
 * out, and logging, each whose read fails.
 */
async function headingsOneByOne(
  refs: readonly DocumentRef[],
  caller: ReadCaller,
  registries: HeadingRegistries
): Promise<Map<string, DocumentHeading>> {
  const headings = new Map<string, DocumentHeading>();
  for (const [key, group] of byEntity(refs)) {
    try {
      const found = await readableHeadings(group, caller, registries);
      for (const [headingOf, heading] of found)
        headings.set(headingOf, heading);
    } catch (error) {
      getNextlyLogger().warn({
        op: "recent-items-heading-read-failed",
        message:
          "A recent item's collection or Single could not be read; its items are left out of Recent.",
        item: key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return headings;
}

class RecentItemsService {
  constructor(
    private readonly items: RecentItems,
    private readonly registries: HeadingRegistries
  ) {}

  /**
   * The person's newest `limit` items they may read now, newest first, each
   * with its heading. Their records are read whole and then filtered, so a
   * record they may not read does not take the place of one they may; one
   * read per collection, as the person.
   */
  async list(caller: ReadCaller, limit: number): Promise<ShownRecentItem[]> {
    const records = await this.items.list(
      caller.user.id,
      MAX_RECENT_PER_PERSON
    );
    if (records.length === 0) return [];
    const headings = await headingsOf(
      records.map(refOf),
      caller,
      this.registries
    );
    const shown: ShownRecentItem[] = [];
    for (const record of records) {
      const heading = headings.get(headingKey(refOf(record)));
      if (heading === undefined) continue;
      shown.push({
        targetType: record.targetType,
        targetSlug: record.targetSlug,
        entryId: record.entryId,
        ...heading,
        openedAt: new Date(record.openedAt).toISOString(),
      });
      if (shown.length === limit) break;
    }
    return shown;
  }

  /**
   * Record that the person opened `target`. Refused, as not found, when they
   * may not read it or it does not exist, before anything is written, so a
   * record tells nobody what they could not open.
   */
  async record(caller: ReadCaller, target: RecentTarget): Promise<void> {
    const ref = refOf(targetColumns(target));
    const headings = await readableHeadings([ref], caller, this.registries);
    if (!headings.has(headingKey(ref))) {
      throw NextlyError.notFound({
        logContext: { target, reason: "not readable or not found" },
      });
    }
    await this.items.record(caller.user.id, target);
  }
}

/**
 * The service over the booted instance's database and registries: what the
 * route answers with, and what a test boots, so the two cannot be assembled
 * differently.
 */
export function recentItemsService(): RecentItemsService {
  return new RecentItemsService(
    new RecentItems(container.get<DrizzleAdapter>("adapter")),
    bootedHeadingRegistries()
  );
}
