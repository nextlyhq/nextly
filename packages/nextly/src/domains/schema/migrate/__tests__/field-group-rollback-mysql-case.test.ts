/**
 * The move back of field-group storage on MySQL compares table names as the server's
 * `lower_case_table_names` says.
 *
 * The test containers run MySQL with `lower_case_table_names=0`, which keeps case apart; under 1
 * or 2 the server folds names, as macOS and Windows installations do. Asked here of a server that
 * answers each value, with the marker and the registry rows given: a move that held
 * `FG_FGFI_CARD` holds a group stored at `fg_fgfi_card` where the server folds, and does not where
 * it keeps case apart.
 */
import { describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  manifest: [] as unknown[],
  tables: new Map<string, string>(),
}));

vi.mock("../../../field-groups/migration/state", () => ({
  readMigrationState: async () => ({
    status: "settled",
    generation: "field-groups-v2",
    recorded: true,
    appliedManifest: reads.manifest,
  }),
}));
vi.mock("../../../field-groups/services/field-group-stored-tables", () => ({
  readStoredFieldGroupTables: async () => ({
    tables: reads.tables,
    usable: true,
    naming: "current",
  }),
  fieldGroupRegistryUnreadable: (reason: string) => new Error(reason),
}));
vi.mock("../../../meta/services/meta-service", () => ({
  MetaService: class {},
}));

import { refuseRollbackUnderCurrentHistory } from "../field-group-rollback";

/** A MySQL server answering `lower_case_table_names` with `value`, and holding no ledger. */
function mysqlServer(value: number) {
  return {
    dialect: "mysql",
    getCapabilities: () => ({ dialect: "mysql" }),
    tableExists: async () => false,
    getDrizzle: () => ({
      execute: async () => [[{ lower_case_table_names: value }], []],
    }),
  } as never;
}

describe("the move back of field-group storage on MySQL", () => {
  reads.manifest = [
    {
      kind: "registry",
      from: "dynamic_components",
      to: "dynamic_field_groups",
    },
    {
      kind: "column",
      table: "FG_FGFI_CARD",
      from: "_component_type",
      to: "_field_group_type",
    },
  ];
  reads.tables = new Map([["fgfi_card", "fg_fgfi_card"]]);

  for (const value of [1, 2]) {
    it(`holds a table differing only by case where lower_case_table_names is ${value}`, async () => {
      await expect(
        refuseRollbackUnderCurrentHistory({
          adapter: mysqlServer(value),
          migrationsDir: "/nowhere",
        })
      ).resolves.toBeUndefined();
    });
  }

  it("refuses where lower_case_table_names is 0, which keeps case apart", async () => {
    await expect(
      refuseRollbackUnderCurrentHistory({
        adapter: mysqlServer(0),
        migrationsDir: "/nowhere",
      })
    ).rejects.toThrow("fgfi_card was created on the current ones");
  });
});
