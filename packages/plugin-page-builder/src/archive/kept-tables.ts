/**
 * The plugin's tables that only this site's own backup carries, and those
 * no archive carries.
 *
 * A breakpoint removal and the fragments it took out of pages are the only
 * copy of those style values, kept for the removal's Undo: a backup carries
 * them, with the progress of each removal's walk (its rows of
 * `component_deletion_hosts`), and restores them onto the site they came
 * from. An export never carries them: they name this site's pages and the
 * person who removed the breakpoint. Every column is labelled `runtime` and
 * the table kept in backups.
 *
 * A component deletion's run and a Layout removal are work in flight on this
 * site: no archive carries them, and none is written back. What a restore
 * does to a component deletion is the rebuild's (`archive/rebuild`).
 *
 * @module archive/kept-tables
 */
import type {
  PluginArchiveLabel,
  PluginArchiveTable,
} from "@nextlyhq/plugin-sdk";
import { and, asc, eq, gt, inArray } from "@nextlyhq/plugin-sdk/db";
import type { TableDefinition } from "@nextlyhq/plugin-sdk/schema";
import { z } from "nextly/zod";

import {
  breakpointRemovalFragments,
  breakpointRemovals,
  componentDeletionHosts,
} from "../schema/tables";

import { pageById, pageOf } from "./paging";

/** Every column of `table` labelled `runtime`. */
function runtimeLabels(
  table: TableDefinition
): Record<string, PluginArchiveLabel> {
  const labels: Record<string, PluginArchiveLabel> = {};
  for (const column of table.columns) labels[column.key] = "runtime";
  return labels;
}

/**
 * A table no archive carries: every column `runtime`, and nothing read or
 * written, so an archive made by hand cannot write over what this site keeps
 * for itself.
 */
export function runtimeTable(table: TableDefinition): PluginArchiveTable {
  return {
    labels: runtimeLabels(table),
    export: () => Promise.resolve({ rows: [], cursor: null }),
    import: () => Promise.resolve(),
  };
}

/** A row's dates as an archive hands them back: ISO text, or a `Date`. */
const date = z.coerce.date();

const removalRow = z.object({
  id: z.string(),
  removedIds: z.string(),
  before: z.string(),
  startedBy: z.string(),
  phase: z.string(),
  cursor: z.string().nullable(),
  openKey: z.string().nullable(),
  undoes: z.string().nullable(),
});

const fragmentRow = z.object({
  id: z.string(),
  runId: z.string(),
  documentKey: z.string(),
  host: z.unknown(),
  form: z.string(),
  fragment: z.unknown(),
  createdAt: date,
  updatedAt: date,
});

const hostRow = z.object({
  id: z.string(),
  deletionId: z.string(),
  hostKey: z.string(),
  state: z.string(),
  reason: z.string().nullable(),
});

/** The ids of every breakpoint removal on this site. */
async function removalIds(
  ctx: Parameters<PluginArchiveTable["export"]>[0]
): Promise<string[]> {
  const rows = await ctx.db.select(breakpointRemovals).all();
  return rows.map(row => row.id);
}

/** What every backup-only table shares: its labels and its matching. */
function backupOnly(table: TableDefinition) {
  return {
    labels: runtimeLabels(table),
    keptInBackups: true as const,
    sameSiteOnly: true as const,
  };
}

/** The breakpoint removals: a backup reads them by id; an export none. */
export const breakpointRemovalsTable: PluginArchiveTable = {
  ...backupOnly(breakpointRemovals),
  export: (ctx, { cursor, limit, profile }) =>
    profile.kind === "backup"
      ? pageById(ctx, breakpointRemovals, cursor, limit)
      : Promise.resolve({ rows: [], cursor: null }),
  async import(ctx, { rows }) {
    const columns = ctx.db.table(breakpointRemovals);
    for (const raw of rows) {
      const { id, ...values } = removalRow.parse(raw);
      const changed = await ctx.db
        .update(breakpointRemovals, values)
        .where(eq(columns.id, id));
      if (changed === 0) {
        await ctx.db.insert(breakpointRemovals, { id, ...values });
      }
    }
  },
};

/** The fragments each removal took: a backup reads them by id; an export none. */
export const breakpointFragmentsTable: PluginArchiveTable = {
  ...backupOnly(breakpointRemovalFragments),
  export: (ctx, { cursor, limit, profile }) =>
    profile.kind === "backup"
      ? pageById(ctx, breakpointRemovalFragments, cursor, limit)
      : Promise.resolve({ rows: [], cursor: null }),
  async import(ctx, { rows }) {
    const columns = ctx.db.table(breakpointRemovalFragments);
    for (const raw of rows) {
      const { id, ...values } = fragmentRow.parse(raw);
      const changed = await ctx.db
        .update(breakpointRemovalFragments, values)
        .where(eq(columns.id, id));
      if (changed === 0) {
        await ctx.db.insert(breakpointRemovalFragments, { id, ...values });
      }
    }
  },
};

/**
 * The hosts each run walked: a backup reads the rows of breakpoint removals'
 * runs, by id, and leaves out those of component deletions, which a restore
 * clears with their runs; an export reads none.
 */
export const removalHostsTable: PluginArchiveTable = {
  ...backupOnly(componentDeletionHosts),
  async export(ctx, { cursor, limit, profile }) {
    if (profile.kind !== "backup") return { rows: [], cursor: null };
    const runs = await removalIds(ctx);
    if (runs.length === 0) return { rows: [], cursor: null };
    const columns = ctx.db.table(componentDeletionHosts);
    const ofRuns = inArray(columns.deletionId, runs);
    const rows = await ctx.db
      .select(componentDeletionHosts)
      .where(
        typeof cursor === "string"
          ? (and(ofRuns, gt(columns.id, cursor)) ?? ofRuns)
          : ofRuns
      )
      .orderBy(asc(columns.id))
      .limit(limit)
      .all();
    return pageOf(rows, limit);
  },
  async import(ctx, { rows }) {
    const columns = ctx.db.table(componentDeletionHosts);
    for (const raw of rows) {
      const { id, ...values } = hostRow.parse(raw);
      const changed = await ctx.db
        .update(componentDeletionHosts, values)
        .where(eq(columns.id, id));
      if (changed === 0) {
        await ctx.db.insert(componentDeletionHosts, { id, ...values });
      }
    }
  },
};
