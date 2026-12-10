/**
 * What the site's usage data is made from: how many collections, Singles and
 * published documents it holds, the plugins it runs and its database. Only
 * numbers and package names leave here, and the summary sends the numbers as
 * ranges and only Nextly's own plugins by name.
 *
 * The collections and Singles are counted as the diagnostics report counts
 * them: the length of each registry's own list, the same list the published
 * documents are counted over, so the numbers never describe different sets.
 *
 * A published document is one a visitor can read live: an entry of a
 * collection with the Draft/Published lifecycle whose status is `published`,
 * every entry of a collection without it (saving one puts it live), and a
 * Single with the lifecycle whose document is `published`. A Single without
 * the lifecycle is not counted: its document is made by the first read of it,
 * from its defaults, which publishes nothing anyone wrote. Each table is
 * counted in the database, one count per collection or Single. A count that
 * fails fails the whole reading rather than reading as none: a summary then
 * waits for a reading that worked, and an existing site's milestone record
 * takes every milestone as passed rather than one it could not see.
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
type CountingAdapter = Pick<DrizzleAdapter, "count">;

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

/** How many published documents the registries' rows hold, as above. */
async function countPublishedDocuments(
  adapter: CountingAdapter,
  collections: readonly CountedTable[],
  singles: readonly CountedTable[]
): Promise<number> {
  let total = 0;
  // One at a time: a site with many collections must not take that many of
  // the pool's connections after a response.
  for (const collection of collections) {
    total += await adapter.count(
      collection.tableName,
      collection.status ? PUBLISHED : undefined
    );
  }
  for (const single of singles) {
    if (!single.status) continue;
    total += Math.min(1, await adapter.count(single.tableName, PUBLISHED));
  }
  return total;
}

/**
 * How many collections, Singles and published documents the site holds.
 * Throws where a registry cannot be listed: a summary built on a number it
 * could not read would be wrong.
 *
 * @experimental
 */
export async function readSiteCounts(
  adapter: CountingAdapter
): Promise<SiteCounts> {
  const [collections, singles] = await Promise.all([
    registryRows("collectionRegistryService", "getAllCollections"),
    registryRows("singleRegistryService", "getAllSingles"),
  ]);
  return {
    collections: collections.length,
    singles: singles.length,
    publishedDocuments: await countPublishedDocuments(
      adapter,
      collections,
      singles
    ),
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
