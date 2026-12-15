/**
 * A new site starts its field groups on the current names, so it never needs the storage
 * migration.
 *
 * Before this, the first start on an empty database created the legacy `dynamic_components`
 * registry, and every group after it was born `comp_<slug>` with a `_component_type` column:
 * storage every new site would one day have to migrate. And a database born on the current names
 * with no record of it made `migrate:field-groups` refuse, finding migrated names that no recorded
 * run accounted for, instead of saying there was nothing to do.
 *
 * Each case starts on an empty database, as `next dev` does the first time: the first start sets
 * the database up, the code-first sync creates the declared groups, and a group is then made
 * in the Schema Builder (the dispatcher it posts to). Every dialect, each case on its own database.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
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
} from "../../../config";
import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import { SystemTableService } from "../../../services/system/system-table-service";
import { MetaService } from "../../meta/services/meta-service";
import { FIELD_GROUP_MIGRATION_KEY } from "../migration/state";
import { forgetFieldGroupStorageNames } from "../storage/resolve-storage-names";

import {
  MARKER_COLUMN,
  markerPluginOn,
} from "./helpers/used-field-group-fixtures";

import {
  columnsOf,
  hasTable,
  legacyObjects,
  openStorageGenerationSite,
  recordingLogger,
  registryRowIn,
  type Declared,
  type StorageGenerationSite,
} from "./helpers/storage-generation-site";

const LOCALIZATION = { locales: ["en", "de"], defaultLocale: "en" };

const card = defineFieldGroup({
  slug: "fgfi_card",
  localized: true,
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

afterEach(async () => {
  await site?.close();
  site = undefined;
  vi.unstubAllEnvs();
});

describe.each(getConfiguredTestDialects())("a new site (%s)", dialect => {
  it("creates its registry and groups under the current names", async () => {
    site = await openStorageGenerationSite({
      dialect,
      loaded,
      localization: LOCALIZATION,
    });
    const started = await site.developmentStart(DECLARED);

    expect(await hasTable(site.adapter, "dynamic_field_groups")).toBe(true);
    expect(
      (await registryRowIn(site.adapter, "dynamic_field_groups", "fgfi_card"))
        ?.table_name
    ).toBe("fg_fgfi_card");
    expect(await columnsOf(site.adapter, dialect, "fg_fgfi_card")).toContain(
      "_field_group_type"
    );
    expect(await hasTable(site.adapter, "fg_fgfi_card_locales")).toBe(true);

    await dispatchComponents(
      "createComponent",
      {},
      {
        slug: "fgfi_builder",
        label: "Builder",
        fields: [{ name: "heading", type: "text" }],
      }
    );
    expect(
      (
        await registryRowIn(
          site.adapter,
          "dynamic_field_groups",
          "fgfi_builder"
        )
      )?.table_name
    ).toBe("fg_fgfi_builder");

    // Content round-trips through the current-name storage.
    const created = await started.nextly.create({
      collection: "fgfi_posts" as never,
      data: { title: "P", card: { heading: "H" } } as never,
    });
    const read = (await started.nextly.findByID({
      collection: "fgfi_posts" as never,
      id: (created.item as { id: string }).id as never,
    })) as { card?: { heading?: unknown } };
    expect(read.card?.heading).toBe("H");

    expect(await legacyObjects(site.adapter, dialect)).toEqual([]);
  });

  it("records that its storage is on the current names, so the storage migration has nothing to do", async () => {
    site = await openStorageGenerationSite({
      dialect,
      loaded,
      localization: LOCALIZATION,
    });
    await site.developmentStart(DECLARED);

    expect(await site.marker()).toMatchObject({
      status: "settled",
      generation: "field-groups-v2",
      recorded: true,
    });
    expect(await site.migrateStorage({ dryRun: true })).toMatchObject({
      ran: false,
      reason: "already-migrated",
    });
    expect(await site.migrateStorage()).toMatchObject({
      ran: false,
      reason: "already-migrated",
    });
    expect(await legacyObjects(site.adapter, dialect)).toEqual([]);
  });

  // A registry lost from a site on the current names is put back under the names the storage
  // migration's marker records. A marker that cannot be read says nothing about which, so the
  // repair fails rather than guess the legacy registry: one created beside a marker that records
  // the current names leaves storage every later check refuses. A database with no meta table at
  // all holds no marker, which is the legacy names, as it reads with the table there and no row.
  for (const how of [
    "reads",
    "cannot be read",
    "is corrupt",
    "has no table to be in",
    "is in a table spelled in other case",
  ] as const) {
    // SQLite reads a table under any case of its name, so there the renamed table is the same one;
    // a server that keeps case apart has no table under the name Nextly reads.
    const caseFolds = dialect === "sqlite";
    if (how === "is in a table spelled in other case" && !caseFolds) continue;
    it(`puts a lost registry back only where its marker reads: one that ${how}`, async () => {
      site = await openStorageGenerationSite({
        dialect,
        loaded,
        localization: LOCALIZATION,
      });
      await site.developmentStart(DECLARED);
      expect(await site.marker()).toMatchObject({
        generation: "field-groups-v2",
      });
      await site.adapter.executeQuery(
        `DROP TABLE ${dialect === "mysql" ? "`dynamic_field_groups`" : '"dynamic_field_groups"'}`
      );
      // The process's resolution of the registry name predates the drop.
      forgetFieldGroupStorageNames(site.adapter);
      const { logger } = recordingLogger();
      if (how === "is corrupt") {
        await new MetaService(site.adapter, logger as never).set(
          FIELD_GROUP_MIGRATION_KEY,
          "not a marker"
        );
      } else if (how === "has no table to be in") {
        await site.adapter.executeQuery(
          `DROP TABLE ${dialect === "mysql" ? "`nextly_meta`" : '"nextly_meta"'}`
        );
      } else if (how === "is in a table spelled in other case") {
        // Through another name: SQLite refuses a rename to its own name in other case.
        await site.adapter.executeQuery(
          'ALTER TABLE "nextly_meta" RENAME TO "nextly_meta_renaming"'
        );
        await site.adapter.executeQuery(
          'ALTER TABLE "nextly_meta_renaming" RENAME TO "NEXTLY_META"'
        );
      } else if (how === "cannot be read") {
        // A read that fails on its way to the database, for the marker's key alone.
        const realGet = MetaService.prototype.getEntry;
        vi.spyOn(MetaService.prototype, "getEntry").mockImplementation(
          async function (this: MetaService, key: string, executor?: unknown) {
            if (key === FIELD_GROUP_MIGRATION_KEY) {
              throw new Error(
                "connection reset by postgres://nextly:hunter2@db.internal/site"
              );
            }
            return realGet.call(this, key, executor);
          }
        );
      }

      const result = await new SystemTableService(
        site.adapter,
        logger as never
      ).ensureSystemTables();
      vi.restoreAllMocks();

      // The control: a marker that reads has the registry put back under the names it records,
      // and no marker at all has it put back under the legacy ones.
      const absent = how === "has no table to be in";
      const current =
        how === "reads" || how === "is in a table spelled in other case";
      const readable = current || absent;
      expect(result.success, "whether the repair went ahead").toBe(readable);
      if (!readable) expect(result.error).toContain("marker");
      // The read's own reason reaches the caller, which reports nothing else, with a credential a
      // driver message quotes taken out.
      if (how === "cannot be read") {
        expect(result.error).toContain("connection reset");
        expect(result.error).not.toContain("hunter2");
      }
      if (how === "is corrupt") {
        expect(result.error).toContain("marker is not an object");
      }
      expect(await hasTable(site.adapter, "dynamic_components")).toBe(absent);
      expect(await hasTable(site.adapter, "dynamic_field_groups")).toBe(
        current
      );
    });
  }

  it("a later start keeps the current names", async () => {
    site = await openStorageGenerationSite({
      dialect,
      loaded,
      localization: LOCALIZATION,
    });
    await site.developmentStart(DECLARED);
    await site.developmentStart(DECLARED);

    expect(await hasTable(site.adapter, "dynamic_field_groups")).toBe(true);
    expect(await legacyObjects(site.adapter, dialect)).toEqual([]);
  });

  // Compiled before the first start creates the registry, a plugin's contribution to a group's
  // table is read on the names the new site starts on, not on legacy names an absent registry
  // would suggest.
  it("compiles a plugin's contribution to a group's table on the names it starts on", async () => {
    site = await openStorageGenerationSite({
      dialect,
      loaded,
      localization: LOCALIZATION,
      plugins: [markerPluginOn("fg_fgfi_card")],
    });
    await site.developmentStart(DECLARED);

    expect(await columnsOf(site.adapter, dialect, "fg_fgfi_card")).toContain(
      MARKER_COLUMN
    );
  });
});
