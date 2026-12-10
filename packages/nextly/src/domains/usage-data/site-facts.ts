/**
 * What the site's usage data is made from: how many collections, Singles and
 * published documents it holds, the plugins it runs and its database. Only
 * numbers and package names leave here, and the summary sends the numbers as
 * ranges and only Nextly's own plugins by name.
 *
 * The collections and Singles are counted as the diagnostics report counts
 * them (`readContentCounts`), so the two never give a site different numbers.
 *
 * A published document is one a visitor can read live: an entry of a
 * collection with the Draft/Published lifecycle whose status is `published`,
 * every entry of a collection without it (saving one puts it live), and a
 * Single with the lifecycle whose document is `published`. A Single without
 * the lifecycle is not counted: its document is made by the first read of it,
 * from its defaults, which publishes nothing anyone wrote. Each table is
 * counted in the database, one count per collection or Single; a table that
 * cannot be counted (not migrated yet) counts as none.
 *
 * Core reads the configured plugins generically, by package name: it knows
 * nothing of any plugin, and which collection belongs to which plugin plays
 * no part.
 *
 * @module domains/usage-data/site-facts
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import { NextlyError } from "../../errors/nextly-error";
import { readContentCounts } from "../health/content-counts";

/** The counts a site's usage data reads. @experimental */
export interface SiteCounts {
  collections: number;
  singles: number;
  publishedDocuments: number;
}

/** A registry row, as far as counting its published documents reads it. */
interface CountedTable {
  tableName: string;
  /** Whether it has the Draft/Published lifecycle. */
  status: boolean;
}

/** The adapter's count, which is all counting asks of it. */
type CountingAdapter = Pick<DrizzleAdapter, "count" | "dialect">;

/** Only rows whose status is `published`. */
const PUBLISHED = {
  where: { and: [{ column: "status", op: "=" as const, value: "published" }] },
};

/** A registry's list, through the container, as diagnostics reads it. */
async function registryRows(
  service: "collectionRegistryService" | "singleRegistryService",
  list: "getAllCollections" | "getAllSingles"
): Promise<CountedTable[]> {
  const registry =
    container.get<Partial<Record<typeof list, () => Promise<CountedTable[]>>>>(
      service
    );
  const read = registry[list];
  if (read === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "registry-cannot-list", service },
    });
  }
  return read.call(registry);
}

/** A table's count, or 0 where it cannot be counted. */
async function countOr0(
  adapter: CountingAdapter,
  table: string,
  options?: typeof PUBLISHED
): Promise<number> {
  try {
    return await adapter.count(table, options);
  } catch {
    return 0;
  }
}

/** How many published documents the site holds, as above. */
async function countPublishedDocuments(
  adapter: CountingAdapter
): Promise<number> {
  const [collections, singles] = await Promise.all([
    registryRows("collectionRegistryService", "getAllCollections"),
    registryRows("singleRegistryService", "getAllSingles"),
  ]);
  let total = 0;
  // One at a time: a site with many collections must not take that many of
  // the pool's connections after a response.
  for (const collection of collections) {
    total += await countOr0(
      adapter,
      collection.tableName,
      collection.status ? PUBLISHED : undefined
    );
  }
  for (const single of singles) {
    if (!single.status) continue;
    total += Math.min(1, await countOr0(adapter, single.tableName, PUBLISHED));
  }
  return total;
}

/**
 * How many collections, Singles and published documents the site holds.
 * Throws where the collections or Singles cannot be counted: a summary built
 * on a number it could not read would be wrong.
 *
 * @experimental
 */
export async function readSiteCounts(
  adapter: CountingAdapter & Pick<DrizzleAdapter, "getDrizzle">
): Promise<SiteCounts> {
  const [content, publishedDocuments] = await Promise.all([
    readContentCounts(adapter.getDrizzle(), adapter.dialect),
    countPublishedDocuments(adapter),
  ]);
  if (content.collections === null || content.singles === null) {
    throw NextlyError.internal({
      logContext: { reason: "site-counts-unreadable" },
    });
  }
  return {
    collections: content.collections,
    singles: content.singles,
    publishedDocuments,
  };
}

/**
 * The package names of the plugins the site's configuration runs.
 *
 * @experimental
 */
export function configuredPluginNames(
  plugins: readonly { name: string }[] | undefined
): string[] {
  return (plugins ?? []).map(plugin => plugin.name);
}
