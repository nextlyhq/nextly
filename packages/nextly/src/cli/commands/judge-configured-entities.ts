/**
 * The check a sync makes of the configuration before it reads or writes any
 * schema, shared by `nextly db:sync` and each re-sync of its watch.
 *
 * @module cli/commands/judge-configured-entities
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { loadBuilderEntities } from "../../di/load-dynamic-tables";
import { configTheCodeOwns } from "../../domains/schema/pipeline/registered-collections";
import { assertConfiguredSiblingFields } from "../../domains/schema/sibling-fields";
import { assertConfiguredAddresses } from "../../shared/address-rule";

/**
 * Refuse the configuration's new addresses by the one address rule, as a start
 * judges them, and its sibling fields: a pair the registry row does not hold is
 * new and refused. A collection a demote handed to the Schema Builder is judged
 * by its record, not by the code entry still in the configuration, which a
 * sync ignores (`configTheCodeOwns`).
 *
 * @param config - The configuration the sync is about to apply
 * @param adapter - The database the sync runs against
 */
export async function judgeConfiguredEntities<
  C extends Parameters<typeof configTheCodeOwns>[0] &
    Parameters<typeof assertConfiguredAddresses>[0] &
    Parameters<typeof assertConfiguredSiblingFields>[0],
>(config: C, adapter: DrizzleAdapter): Promise<void> {
  const registered = await loadBuilderEntities(adapter);
  const owned = configTheCodeOwns(config, registered.collections);
  await assertConfiguredAddresses(owned, registered, table =>
    adapter.tableExists(table)
  );
  await assertConfiguredSiblingFields(owned, registered, table =>
    adapter.tableExists(table)
  );
}
