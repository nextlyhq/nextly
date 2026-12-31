/**
 * The placements reads over one installed site: the form and component
 * usage indexes in the plugin's own tables, their health from the backfill
 * host, the header & footer sets read live as the system, and the entries a
 * provider's asker may read, through the Direct API with that asker's rights.
 *
 * @module forms/placement-reads
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import type { FormAccess } from "@nextlyhq/plugin-sdk/blocks";

import { singleLabelsOf } from "../bindings-report/route";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { componentUsageIndex } from "../component-usage";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import { readLayoutSettings, relationId } from "../default-layout/store";
import { titleFieldIn } from "../entries-route";
import { entryOf } from "../entry-reads";
import { formUsageIndex } from "../form-usage";
import { chunked } from "../id-batches";
import { layoutPageReader } from "../layout-component-guard";
import {
  componentsNamedBy,
  MAX_LAYOUTS_SCANNED,
  type LayoutRecord,
} from "../layout-component-usage";
import type { BackfillHost } from "../usage-backfill-wiring";
import { usageHealthService } from "../usage-health-service";
import { usageTableOf, usageTableRows } from "../usage-index-tables";

import type {
  LayoutSet,
  LayoutSets,
  PlacementReads,
  ReadableEntry,
} from "./placements";

/** How many entries one read names. */
const IDS_PER_READ = 100;

/**
 * The field `collection` names its entries by, as the admin reads it, or
 * `undefined` where it names none or cannot be read.
 */
async function titleFieldOf(
  ctx: Pick<PluginContext, "services">,
  collection: string
): Promise<string | undefined> {
  try {
    const record: unknown = await ctx.services.collections.getCollection(
      collection,
      {}
    );
    return typeof record === "object" && record !== null
      ? titleFieldIn(record)?.name
      : undefined;
  } catch (error) {
    if (NextlyError.isNotFound(error)) return undefined;
    throw error;
  }
}

/**
 * The Direct API options that read as `access`: the signed-in author with
 * their own rights (and an API key's own scope), drafts included; or a
 * visitor, who reads published entries only.
 */
function readingAs(access: FormAccess) {
  if (access.as === "public") {
    return { overrideAccess: false as const, status: "published" as const };
  }
  return {
    overrideAccess: false as const,
    // Spread, so the Direct API takes it as its open user shape.
    user: { ...access.user },
    ...(access.authenticatedScope === undefined
      ? {}
      : { actor: access.authenticatedScope }),
    // Drafts too: a page only in draft places the form as much as a
    // published one, and its author is the one to be told.
    status: "all" as const,
  };
}

/** The entries `ids` of `collection` `access` may read. */
async function readableEntries(
  ctx: Pick<PluginContext, "services">,
  collection: string,
  ids: readonly string[],
  access: FormAccess
): Promise<ReadableEntry[]> {
  // Imported at call time: this module is reached from the plugin's entry,
  // which must not load the server runtime until it reads.
  const { requireNextly } = await import("nextly/runtime");
  const nextly = requireNextly();
  const titleField = await titleFieldOf(ctx, collection);
  const entries: ReadableEntry[] = [];
  for (const batch of chunked(ids, IDS_PER_READ)) {
    let items: readonly unknown[];
    try {
      ({ items } = await nextly.find({
        collection,
        where: { id: { in: [...batch] } },
        limit: batch.length,
        depth: 0,
        // Only what labels a placement: never a page's whole document.
        select: {
          id: true,
          status: true,
          ...(titleField === undefined ? {} : { [titleField]: true }),
        },
        ...readingAs(access),
      }));
    } catch (error) {
      // Someone who may not read the collection reads none of its entries:
      // they are counted, never named.
      if (NextlyError.isForbidden(error)) return [];
      throw error;
    }
    for (const row of items as ReadonlyArray<Record<string, unknown>>) {
      // Named as every other admin surface names the entry.
      const entry = entryOf(row, titleField);
      if (entry === undefined) continue;
      entries.push({
        ...entry,
        // A collection with no status publishes every entry it holds.
        published: row.status === undefined || row.status === "published",
      });
    }
  }
  return entries;
}

/** Single `slug`'s status as `access` reads it, or `null` where they may not. */
async function singleStatusAs(
  slug: string,
  access: FormAccess
): Promise<{ status?: unknown } | null> {
  const { requireNextly } = await import("nextly/runtime");
  try {
    const row: unknown = await requireNextly().findSingle({
      slug,
      ...readingAs(access),
      // A Single never saved reads as its default, which is still placed.
      createIfMissing: false,
      whenAbsent: "default",
      select: { id: true, status: true },
      depth: 0,
    });
    return row !== null && typeof row === "object" ? row : null;
  } catch (error) {
    if (NextlyError.isForbidden(error) || NextlyError.isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * The Singles `slugs` the asker may read, each by its label: one read each,
 * as the asker, of no field but its status. One they may not read is left
 * out, to be counted.
 */
async function readableSingles(
  ctx: Pick<PluginContext, "services">,
  slugs: readonly string[],
  access: FormAccess
): Promise<ReadableEntry[]> {
  if (slugs.length === 0 || access.as === "public") return [];
  const labels = await singleLabelsOf(ctx, new Set(slugs));
  const entries: ReadableEntry[] = [];
  for (const slug of slugs) {
    const row = await singleStatusAs(slug, access);
    if (row === null) continue;
    entries.push({
      id: slug,
      title: labels.get(slug) ?? slug,
      published: row.status === undefined || row.status === "published",
    });
  }
  return entries;
}

/** The components a set's stored forms name: published, and any at all. */
function layoutSetOf(record: LayoutRecord): LayoutSet | null {
  const id = relationId(record.stored);
  if (id === null) return null;
  const stored = componentsNamedBy(record.stored);
  const pending =
    record.pending === null ? [] : componentsNamedBy(record.pending);
  return {
    id,
    published: new Set(record.variant === "published" ? stored : []),
    named: new Set([...stored, ...pending]),
  };
}

/** Every header & footer set, read as the system, under the scan's bound. */
async function readLayoutSets(collection: string): Promise<LayoutSets> {
  const { requireNextly } = await import("nextly/runtime");
  const read = layoutPageReader(requireNextly(), collection);
  const sets: LayoutSet[] = [];
  let scanned = 0;
  for (let page = 1; ; page += 1) {
    const answered = await read({ page });
    for (const record of answered.items) {
      scanned += 1;
      if (scanned > MAX_LAYOUTS_SCANNED) return { sets, complete: false };
      const set = layoutSetOf(record);
      if (set !== null) sets.push(set);
    }
    if (!answered.hasNext) return { sets, complete: true };
  }
}

/** The placements reads over the site `ctx` was started for. */
export function placementReadsOf(
  ctx: Pick<PluginContext, "db" | "services" | "self">,
  requireInstalled: () => BackfillHost
): PlacementReads {
  const layoutsSlug = () => ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG;
  const formRows = () => usageTableRows(ctx.db, usageTableOf(formUsageIndex));
  const componentRows = () =>
    usageTableRows(ctx.db, usageTableOf(componentUsageIndex));
  const componentHealth = () =>
    usageHealthService(requireInstalled).read(componentUsageIndex);
  return {
    rows: formRows,
    componentRows,
    health: () => usageHealthService(requireInstalled).read(formUsageIndex),
    componentHealth,
    componentsSlug: () =>
      ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG,
    layoutSets: () => readLayoutSets(layoutsSlug()),
    siteDefault: async () => {
      const { requireNextly } = await import("nextly/runtime");
      const settings = await readLayoutSettings(requireNextly(), {
        layouts: layoutsSlug(),
        settings:
          ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
          PAGE_BUILDER_SETTINGS_SLUG,
      });
      return settings.defaultLayout;
    },
    layoutsSlug,
    // The set's own form: the builder no longer opens a set, and a set
    // exists only until the carry-over to each page's own parts finishes.
    layoutEditHref: id =>
      `/admin/collections/${encodeURIComponent(layoutsSlug())}/${encodeURIComponent(id)}`,
    readable: (collection, ids, access) =>
      readableEntries(ctx, collection, ids, access),
    readableSingles: (slugs, access) => readableSingles(ctx, slugs, access),
  };
}
