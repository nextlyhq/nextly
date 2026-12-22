/**
 * The registry row of an entity whose left Builder save landed whole, brought to the saved shape
 * by a settle (`settleLeftSave`): written as a Builder apply writes it
 * (`writeAppliedFieldsRow`), or, where the save deleted the entity, removed as the migrations
 * remove a dropped entity's row (`removeRegistryRow`).
 *
 * @module domains/schema/builder-save/settle-registry
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldConfig } from "../../../collections/fields/types";
import { writeAppliedFieldsRow } from "../../../dispatcher/helpers/applied-fields-row";
import type { AddressKind } from "../../../shared/address-rule";
import { canonicalJson } from "../../../shared/lib/canonical-json";
import { adapterForReads } from "../../../shared/lib/read-transaction-scope";
import { dashboardPinsPresent } from "../../dashboard/dashboard-pins";
import {
  mediaUsageTablePresent,
  recentItemsPresent,
} from "../../versions/entity-teardown";
import { removeRegistryRow } from "../migrate/registry-row-removal";
import { inRegistryStep, writeRegistryRows } from "../schema-version";

import {
  registryTableOf,
  type SavedEntity,
  type SettleDeps,
} from "./settle-left-save";

/** The registry writer a settle is handed, over `adapter`. */
export function settleRegistryWriter(
  adapter: DrizzleAdapter
): SettleDeps["writeRegistry"] {
  return async ({ kind, slug, saved }) => {
    // A collection's row is written as a Single's is: the same columns, in its own table.
    const table = await registryTableOf(adapter, kind);
    if (saved === null) {
      await removeRow(adapter, kind, slug);
      return true;
    }
    const row = await registryRow(adapter, table, slug, saved);
    // No row: a create stopped before its row was written, or one gone since. There is nothing to
    // bring up, and the settle does not make a row: answered so, the record stays.
    if (row === undefined) return false;
    // Already the saved shape (the save's own write committed, or an earlier settle's did before it
    // stopped): written again, it would move the schema version on for nothing.
    if (holds(row, saved)) return true;
    const current = Number(row.schema_version);
    await writeAppliedFieldsRow(adapter, {
      table,
      slug,
      fields: saved.fields as FieldConfig[],
      localized: saved.localized === true,
      ...(saved.status === undefined ? {} : { status: saved.status }),
      // Moved on, as a save's own write moves it, so a Builder holding the old version re-reads.
      schemaVersion: Number.isFinite(current) ? current + 1 : 1,
    });
    return true;
  };
}

/** Remove the entity's registry row, with what goes with it, where it still stands. */
async function removeRow(
  adapter: DrizzleAdapter,
  kind: AddressKind,
  slug: string
): Promise<void> {
  await writeRegistryRows(
    adapter,
    async tx => {
      const view = adapterForReads(adapter);
      // Asked on the transaction the row is removed in, each as a step of its own, as the
      // migrations ask them.
      const tables = {
        dashboardPinsPresent: await inRegistryStep(adapter, () =>
          dashboardPinsPresent(adapter, undefined, view)
        ),
        mediaUsagePresent: await inRegistryStep(adapter, () =>
          mediaUsageTablePresent(adapter, undefined, view)
        ),
        recentItemsPresent: await inRegistryStep(adapter, () =>
          recentItemsPresent(adapter, undefined, view)
        ),
      };
      await removeRegistryRow({ tx, view, tables }, kind, slug);
      return 1;
    },
    { wrote: removed => removed > 0 }
  );
}

interface RegistryRow {
  schema_version: unknown;
  fields: unknown;
  localized: unknown;
  status?: unknown;
}

async function registryRow(
  adapter: DrizzleAdapter,
  table: string,
  slug: string,
  saved: SavedEntity
): Promise<RegistryRow | undefined> {
  const [row] = await adapter.select<RegistryRow>(table, {
    // Draft/Published only where the saved entity says it: a field group's table has no such column.
    columns: [
      "schema_version",
      "fields",
      "localized",
      ...(saved.status === undefined ? [] : ["status"]),
    ],
    where: { and: [{ column: "slug", op: "=", value: slug }] },
  });
  return row;
}

/**
 * Whether `row` holds `saved`'s fields and switches. Compared by content
 * (`canonicalJson`): the registry and the definition file write a field's keys in their own
 * order, which says nothing of what the field is.
 */
function holds(row: RegistryRow, saved: SavedEntity): boolean {
  let stored: unknown = row.fields;
  if (typeof stored === "string") {
    try {
      stored = JSON.parse(stored);
    } catch {
      // A row whose fields cannot be read holds nothing that can be told the same.
      return false;
    }
  }
  return (
    canonicalJson(stored) === canonicalJson(saved.fields) &&
    Boolean(row.localized) === (saved.localized === true) &&
    (saved.status === undefined || Boolean(row.status) === saved.status)
  );
}
