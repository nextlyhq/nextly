/**
 * How the Page Builder's data goes into an archive (an export, a backup) and
 * comes back out of one (an import, a restore): `contributes.archive`.
 *
 * Every table the plugin keeps is in exactly one place:
 *
 * - the options table travels row by row, as each row's name labels it
 *   (`archive/site-options`);
 * - the breakpoint removals, their fragments and their walks' hosts travel
 *   only in this site's backup (`archive/kept-tables`);
 * - the component deletions and Layout removals under way stay with the
 *   site;
 * - the usage indexes, the bindings report and the records of the walks
 *   that fill them are derived: never archived, cleared and walked afresh
 *   once a run ends (`archive/rebuild`).
 *
 * Its collections and Singles go into archives as every collection does,
 * but for the address claims, derived and settled again by the start passes,
 * and the three collections earlier versions kept indexes and progress in,
 * which are retired and stay home. A `blocks` value's components and media
 * are references an import moves (`archive/blocks-references`).
 *
 * Tables are listed in the order an import writes them: a removal before the
 * fragments and hosts that name it.
 *
 * @module archive
 */
import type { PluginArchiveDeclaration } from "@nextlyhq/plugin-sdk";

import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { CLASS_USAGE_INDEX_SLUG } from "../collections/class-usage-index";
import { COMPONENT_USAGE_INDEX_SLUG } from "../collections/component-usage-index";
import { USAGE_BACKFILL_STATE_SLUG } from "../collections/usage-backfill-state";
import type { Definition } from "../plugin-definition/state";
import {
  breakpointRemovalFragments,
  breakpointRemovals,
  componentDeletionHosts,
  componentDeletions,
  layoutRemovals,
  siteOptions,
} from "../schema/tables";

import { blocksReferences } from "./blocks-references";
import {
  breakpointFragmentsTable,
  breakpointRemovalsTable,
  removalHostsTable,
  runtimeTable,
} from "./kept-tables";
import { DERIVED_TABLE_NAMES, rebuildPageBuilder } from "./rebuild";
import { siteOptionsTable } from "./site-options";

/** The Page Builder's archive hook, over its definition's registry and state. */
export function pageBuilderArchive(
  def: Pick<Definition, "blocks" | "state">
): PluginArchiveDeclaration {
  return {
    tables: {
      [siteOptions.name]: siteOptionsTable,
      [breakpointRemovals.name]: breakpointRemovalsTable,
      [breakpointRemovalFragments.name]: breakpointFragmentsTable,
      [componentDeletionHosts.name]: removalHostsTable,
      [componentDeletions.name]: runtimeTable(componentDeletions),
      [layoutRemovals.name]: runtimeTable(layoutRemovals),
    },
    derived: {
      tables: [...DERIVED_TABLE_NAMES],
      collections: [ADDRESS_CLAIMS_SLUG],
    },
    collections: {
      [CLASS_USAGE_INDEX_SLUG]: { label: "runtime" },
      [COMPONENT_USAGE_INDEX_SLUG]: { label: "runtime" },
      [USAGE_BACKFILL_STATE_SLUG]: { label: "runtime" },
    },
    references: { blocks: blocksReferences(def.blocks) },
    rebuild: (ctx, imported) => rebuildPageBuilder(ctx, imported, def.state),
  };
}
