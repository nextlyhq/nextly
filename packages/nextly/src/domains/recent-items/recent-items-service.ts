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
  MAX_RECENT_PER_PERSON,
  type RecentItem,
  RecentItems,
  type RecentTarget,
} from "./recent-items";

/**
 * One record as the person is shown it: the item it names, and its heading
 * as they read it now (its title, and its icon, status and update time where
 * it has them).
 */
export interface ShownRecentItem extends DocumentHeading {
  targetType: "entry" | "single";
  targetSlug: string;
  /** The opened entry's id; "" for a Single. */
  entryId: string;
  openedAt: string;
}

/** The document a record names, as the headings are keyed. */
function refOf(
  item: Pick<RecentItem, "targetType" | "targetSlug" | "entryId">
): DocumentRef {
  return item.targetType === "single"
    ? { kind: "single", slug: item.targetSlug, entryId: "" }
    : { kind: "collection", slug: item.targetSlug, entryId: item.entryId };
}

export class RecentItemsService {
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
    const headings = await readableHeadings(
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
    const ref = refOf({
      targetType: target.targetType,
      targetSlug: target.targetSlug,
      entryId: target.targetType === "entry" ? target.entryId : "",
    });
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
