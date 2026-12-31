/**
 * What `nextly migrate`'s data-loss consent says of an app migration file's removed columns: each
 * one that takes with it an index of a plugin no longer in the configuration names the index and
 * its plugin (`withIndexesGoingWith`), so the person agrees to what goes, not to the column alone.
 *
 * Asked before the lock and before the run's plugin modules have run, so it refuses nothing over
 * what the change would take (`indexesGoingWithRemoval`): a module may remove that first, and the
 * run's own check, once the modules have applied and before the first app file
 * (`refuseRunRemovingOthersElements`), decides. A record of other owners' elements that cannot be
 * read refuses here, as that check refuses: a consent asked without the index named would not
 * cover it, and a later reading that succeeds under the lock would take the index unnamed.
 *
 * @module domains/schema/ownership/going-index-consent
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { Deletion } from "../migrate/data-loss-consent";

import type { ExtensionSchemaRecord } from "./dependent-elements";
import { withIndexesGoingWith } from "./going-indexes";
import {
  indexesGoingWithRemoval,
  removedElementsSourcesOn,
} from "./removed-elements";

/** An app file's deletions, each removed column naming the departed plugins' indexes it takes. */
export async function fileDeletionsNamingGoingIndexes(args: {
  deletions: readonly Deletion[];
  /** The file, as the run names it: "20261224_remove_code.sql". */
  label: string;
  db: unknown;
  dialect: SupportedDialect;
  /** The compiled extension schema the run applies, or `null` where nothing declares one. */
  extensionSchema: ExtensionSchemaRecord | null;
  /** Every plugin the configuration lists, or none where the run was not told them. */
  configuredPlugins: ReadonlySet<string> | undefined;
}): Promise<readonly Deletion[]> {
  if (args.deletions.length === 0) return args.deletions;
  const going = await indexesGoingWithRemoval({
    deletions: args.deletions,
    dialect: args.dialect,
    entity: `Migration ${args.label}`,
    sources: removedElementsSourcesOn({
      db: args.db,
      dialect: args.dialect,
      extensions: args.extensionSchema,
      configuredPlugins: args.configuredPlugins,
      // Read now, through `db`, failing closed (`readRecordedElementsThrough`).
      rows: undefined,
    }),
    // A file has the fields' columns, not their definitions: each column names its field.
    fieldOf: (_table, column) => column,
  });
  return withIndexesGoingWith(args.deletions, going);
}
