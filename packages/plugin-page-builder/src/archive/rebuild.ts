/**
 * What the Page Builder makes again once an import or restore has ended.
 *
 * An import or restore writes entries without running any of the plugin's
 * hooks, so what they keep up to date as documents are saved is behind: the
 * usage indexes, the bindings report and the address claims. Each is worked
 * out from the documents by a walk the plugin already has, and each walk is
 * skipped while a record says it last finished:
 *
 * - the usage backfill, while a run says every scope was walked
 *   (`usage-backfill`);
 * - the bindings check, while a run says it finished for this schema, and
 *   the Singles panel trusts the uses it found while their marker stands
 *   (`bindings-report/job`, `bindings-report/uses-store`);
 * - the address claims' start passes, while their marker matches what the
 *   claims follow from (`address-claims/start-pass`).
 *
 * Kept, those records would make health checks, delete checks and the
 * panels trust indexes that describe the site as it was. So the rebuild
 * clears what is derived with the records of its walks, and the markers, in
 * one transaction: no reader sees a walk recorded finished beside indexes
 * already emptied, and a failure part-way clears nothing;
 * the usage backfill and the bindings check then walk every document afresh
 * on the next jobs pass, as their sweeps do on a site that just met the
 * plugin, and the start passes run here, now.
 *
 * A restore also clears the component deletions under way and the hosts
 * their walks recorded. A finished deletion is a tombstone that refuses a
 * component of that id; kept over an older restored backup, it would make
 * the restored component and the pages holding it unsaveable, and a run in
 * flight would freeze the component until the person who started it came
 * back to it. The Layout removals go the same way: a `removed` row stays to
 * fence an unpublished Layout or record a deleted one, and the default and
 * page assignment refuse any Layout that has one, so kept over a restored
 * backup it would leave the restored Layout unusable. An import from another
 * site leaves this site's own as they are. The breakpoint removals' hosts
 * stay: a backup carries them.
 *
 * @module archive/rebuild
 */
import type {
  PluginContext,
  PluginDataImported,
  PluginTransaction,
} from "@nextlyhq/plugin-sdk";
import { and, eq, inArray, isNotNull, not } from "@nextlyhq/plugin-sdk/db";

import {
  SETS_CARRY_OVER_OPTION,
  SETS_RETIRING,
} from "../default-layout/carry-over";
import type { DefinitionState } from "../plugin-definition/state";
import {
  bindingIssues,
  bindingReportRuns,
  bindingUses,
  breakpointRemovals,
  layoutRemovals,
  classUsageRows,
  componentDeletionHosts,
  componentDeletions,
  componentUsageRows,
  formUsageRows,
  siteOptions,
  tokenUsageRows,
  usageProgress,
  usageRuns,
} from "../schema/tables";

/**
 * The tables worked out from the documents, with the records of the walks
 * that fill them: never archived, cleared by the rebuild.
 */
const DERIVED = [
  classUsageRows,
  componentUsageRows,
  tokenUsageRows,
  formUsageRows,
  usageRuns,
  usageProgress,
  bindingIssues,
  bindingUses,
  bindingReportRuns,
] as const;

/** Their names, as the archive hook declares them derived. */
export const DERIVED_TABLE_NAMES: readonly string[] = DERIVED.map(
  table => table.name
);

/**
 * The options rows that say a walk settled: the bindings' uses filled
 * (`bindings-report/uses-store`) and the address claims settled
 * (`address-claims/start-pass`).
 */
const SETTLED_MARKERS = ["binding-uses-filled", "address-claims-settled"];

/** Delete every row of `table`; each of these is keyed by its `id`. */
async function clear(
  tx: PluginTransaction,
  table:
    | (typeof DERIVED)[number]
    | typeof componentDeletions
    | typeof layoutRemovals
): Promise<void> {
  await tx.delete(table).where(isNotNull(tx.table(table).id));
}

/** The component deletions under way or finished, and their walks' hosts. */
async function clearComponentDeletions(tx: PluginTransaction): Promise<void> {
  const removals = (await tx.select(breakpointRemovals).all()).map(
    row => row.id
  );
  const hosts = tx.table(componentDeletionHosts);
  const all = isNotNull(hosts.id);
  await tx
    .delete(componentDeletionHosts)
    .where(
      removals.length === 0
        ? all
        : (and(all, not(inArray(hosts.deletionId, removals))) ?? all)
    );
  await clear(tx, componentDeletions);
}

/** Make again what the plugin derives, as the docblock says. */
export async function rebuildPageBuilder(
  ctx: PluginContext,
  imported: PluginDataImported,
  state: Pick<DefinitionState, "beginAddressStart" | "defaultLayoutSetup">
): Promise<void> {
  await ctx.db.transaction(async tx => {
    for (const table of DERIVED) await clear(tx, table);
    await tx
      .delete(siteOptions)
      .where(inArray(tx.table(siteOptions).name, SETTLED_MARKERS));
    // An archive may bring header & footer sets back, and pages naming them:
    // the carry-over walks every page again on its next pass, by the same
    // rule, with the default set's repair still standing down.
    await tx
      .update(siteOptions, { value: SETS_RETIRING })
      .where(eq(tx.table(siteOptions).name, SETS_CARRY_OVER_OPTION));
    if (imported.kind === "restore") {
      await clearComponentDeletions(tx);
      await clear(tx, layoutRemovals);
    }
  });
  // Until that pass, the sets are offered again in this process, so a page
  // the archive put on a set draws by it.
  const carryOver = state.defaultLayoutSetup?.carryOver;
  if (carryOver !== undefined) carryOver.retirement.carried = false;
  // The start passes reconcile every page's and entry's claims with what it
  // holds now; their marker is gone, so they run whatever it said.
  const start = state.beginAddressStart?.();
  await start?.passes();
}
