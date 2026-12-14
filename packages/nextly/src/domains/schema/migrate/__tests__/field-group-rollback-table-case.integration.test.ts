/**
 * The move back of field-group storage tells the tables a recorded move holds from the ones
 * created on the current names by the server's own comparison of table names.
 *
 * A move keeps a table its author named, and records it. On a server that keeps case apart
 * (PostgreSQL, MySQL under `lower_case_table_names=0`), `FG_FGFI_CARD` and `fg_fgfi_card` are two
 * tables, so a group stored at `fg_fgfi_card` was not taken by a move that held `FG_FGFI_CARD`:
 * moving the registry back would leave that group on the current names under a legacy registry.
 * On a server that folds case (SQLite, MySQL otherwise) they are one table, and the move holds it.
 *
 * The plausible broken version: every name lower-cased before comparing, which reads the two as
 * one table on every server and lets the move back go ahead where they are two.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "/virtual/nextly.config.ts",
    dependencies: [],
  }),
}));

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../../config";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import {
  openStorageGenerationSite,
  recordingLogger,
  registryRowIn,
  type Declared,
  type StorageGenerationSite,
} from "../../../field-groups/__tests__/helpers/storage-generation-site";
import { settleMigration } from "../../../field-groups/migration/state";
import { MetaService } from "../../../meta/services/meta-service";
import { readIdentifierCaseRules } from "../../utils/read-identifier-case";
import { refuseRollbackUnderCurrentHistory } from "../field-group-rollback";

const card = defineFieldGroup({
  slug: "fgfi_card",
  fields: [text({ name: "heading" })],
});
const posts = defineCollection({
  slug: "fgfi_posts",
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "card", component: "fgfi_card" }),
  ],
});
const DECLARED: Declared = { collections: [posts], fieldGroups: [card] };

let site: StorageGenerationSite | undefined;
let migrationsDir: string | undefined;

afterEach(async () => {
  await site?.close();
  site = undefined;
  if (migrationsDir !== undefined) {
    rmSync(migrationsDir, { recursive: true, force: true });
  }
  migrationsDir = undefined;
  vi.unstubAllEnvs();
});

describe.each(getConfiguredTestDialects())(
  "the move back of field-group storage (%s)",
  dialect => {
    // The control: a move that held no group table refuses on every server, so the case above
    // reaches the comparison it is about.
    for (const held of ["FG_FGFI_CARD", undefined] as const) {
      it(
        held === undefined
          ? "refuses where the move held no group table"
          : "holds a group's table by the server's own comparison of table names",
        async () => {
          site = await openStorageGenerationSite({ dialect, loaded });
          await site.developmentStart(DECLARED);
          expect(
            (
              await registryRowIn(
                site.adapter,
                "dynamic_field_groups",
                "fgfi_card"
              )
            )?.table_name
          ).toBe("fg_fgfi_card");
          // The recorded move held a table its author named, differing from the group's only by case.
          const { logger } = recordingLogger();
          await settleMigration(
            new MetaService(site.adapter, logger as never),
            {
              generation: "field-groups-v2",
              appliedManifest: [
                {
                  kind: "registry",
                  from: "dynamic_components",
                  to: "dynamic_field_groups",
                },
                ...(held === undefined
                  ? []
                  : [
                      {
                        kind: "column" as const,
                        table: held,
                        from: "_component_type",
                        to: "_field_group_type",
                      },
                    ]),
              ],
            }
          );
          migrationsDir = mkdtempSync(
            join(tmpdir(), "nextly-fg-rollback-case-")
          );

          const caseKeptApart =
            (await readIdentifierCaseRules(site.adapter)).tables === "preserve";
          const refused = refuseRollbackUnderCurrentHistory({
            adapter: site.adapter,
            migrationsDir,
          });

          if (held === undefined || caseKeptApart) {
            await expect(refused).rejects.toThrow(
              "fgfi_card was created on the current ones"
            );
          } else {
            await expect(refused).resolves.toBeUndefined();
          }
        }
      );
    }
  }
);
