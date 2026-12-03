/**
 * The placements reads over one installed site: the form and component
 * usage indexes in the plugin's own tables, their health from the backfill
 * host, and the entries a provider's asker may read, through the services
 * with that asker's rights.
 *
 * @module forms/placement-reads
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import type { FormAccess } from "@nextlyhq/plugin-sdk/blocks";

import { COMPONENTS_SLUG } from "../collections/components";
import { indexHostFinder } from "../component-hosts";
import { componentUsageIndex } from "../component-usage";
import { formUsageIndex } from "../form-usage";
import { chunked } from "../id-batches";
import type { BackfillHost } from "../usage-backfill-wiring";
import { usageHealthService } from "../usage-health-service";
import { usageTableOf, usageTableRows } from "../usage-index-tables";

import type { PlacementReads, ReadableEntry } from "./placements";

/** How many entries one read names. */
const IDS_PER_READ = 100;

/** What an entry is called: its title, else its name or slug, else its id. */
function titleOf(row: Record<string, unknown>, id: string): string {
  for (const key of ["title", "name", "slug"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return id;
}

/** The entries `ids` of `collection` `access` may read. */
async function readableEntries(
  ctx: Pick<PluginContext, "services">,
  collection: string,
  ids: readonly string[],
  access: FormAccess
): Promise<ReadableEntry[]> {
  const entries: ReadableEntry[] = [];
  for (const batch of chunked(ids, IDS_PER_READ)) {
    let data: unknown[];
    try {
      ({ data } = await ctx.services.collections.listEntries(
        collection,
        {
          where: { id: { in: [...batch] } },
          pagination: { limit: batch.length },
          depth: 0,
        },
        access
      ));
    } catch (error) {
      // Someone who may not read the collection reads none of its entries:
      // they are counted, never named.
      if (NextlyError.isForbidden(error)) return [];
      throw error;
    }
    for (const row of data as Array<Record<string, unknown>>) {
      const id = String(row.id);
      entries.push({
        id,
        title: titleOf(row, id),
        // A collection with no status publishes every entry it holds.
        published: row.status === undefined || row.status === "published",
      });
    }
  }
  return entries;
}

/** The placements reads over the site `ctx` was started for. */
export function placementReadsOf(
  ctx: Pick<PluginContext, "db" | "services" | "self">,
  requireInstalled: () => BackfillHost
): PlacementReads {
  return {
    rows: () => usageTableRows(ctx.db, usageTableOf(formUsageIndex)),
    health: () => usageHealthService(requireInstalled).read(formUsageIndex),
    hosts: () =>
      indexHostFinder({
        rows: () => usageTableRows(ctx.db, usageTableOf(componentUsageIndex)),
        health: () =>
          usageHealthService(requireInstalled).read(componentUsageIndex),
      }),
    componentsSlug: () =>
      ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG,
    readable: (collection, ids, access) =>
      readableEntries(ctx, collection, ids, access),
  };
}
