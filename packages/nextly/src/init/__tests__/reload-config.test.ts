// Tests for reloadNextlyConfig: the helper that drains an HMR reload flag
// and reapplies code-first schema state.
//
// F4 Option E PR 4 rewrite: the F1 preview gate is gone. Per-collection
// safety is decided by introspect+diff+rename-detector (the same code the
// pipeline runs internally). The mocks below pin introspectLiveSnapshot
// (called once with all desired tables) and let real
// buildDesiredTableFromFields + diffSnapshots run, so the test asserts
// the gate behavior against actual diff output. Pipeline is still mocked
// so we don't hit drizzle-kit.

import { readFileSync } from "node:fs";

import { getColumns } from "drizzle-orm";

import {
  buildDesiredTableFromComponentFields,
  buildDesiredTableFromFields,
} from "../../domains/schema/pipeline/diff/build-from-fields";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createLockingAdapter } from "../../domains/field-groups/migration/__tests__/helpers/locking-adapter";
import {
  hashManifest,
  MIGRATION_TARGET,
  type ManifestEntry,
} from "../../domains/field-groups/migration/manifest";
import { recordedAITasks } from "../../domains/ai/ai-task-list";
import { CollectionRegistryService } from "../../domains/collections/services/collection-registry-service";
import { FieldGroupRegistryService } from "../../domains/field-groups/services/field-group-registry-service";
import { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import { MIGRATION_MARKER_VERSION } from "../../domains/field-groups/migration/state";
import { TTYRequiredError } from "../../domains/schema/pipeline/prompt-dispatcher/errors";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { judgeAddress } from "../../shared/address-rule";
import { ADDRESS_CASES } from "../../shared/__tests__/helpers/address-cases";

/** The registry rename every run performs, spelled from the catalog so it stays a valid plan. */
const IN_FLIGHT_PLAN: ManifestEntry[] = [
  {
    kind: "registry",
    from: STORAGE_FORMAT.registryTable,
    to: MIGRATION_TARGET.registryTable,
  },
];
import {
  HookRegistry,
  getHookRegistry,
  setActiveHookRegistry,
} from "../../hooks/hook-registry";
import {
  clearActiveExtensionSchema,
  getActiveConfiguredPlugins,
  getActiveExtensionSchema,
} from "../../domains/schema/extension/active-schema";
import { col, defineTable } from "../../domains/schema/extension/dsl";
import { compileAndPublishExtensionSchema } from "../../domains/schema/extension/publish";
import { SchemaOwnersRepository } from "../../domains/schema/ownership/schema-owners-repository";
import {
  closedMarkOf,
  declareClosedToSuperAdmin,
} from "../../auth/access/closed-to-super-admin";
import {
  collectionDbOptions,
  publishCollectionDbOptions,
} from "../../domains/collections/services/collection-id";
import {
  adminComponentPlugins,
  adminSiteDashboard,
  setAdminComponentPlugins,
} from "../../domains/widgets/declaration/component-map-store";
import {
  collectAITasks,
  forgetAITaskRegistry,
  recordStartedAITasks,
} from "../../plugins/ai-tasks/registry";
import { setInitializedPlugins } from "../../plugins/initialized-plugins";
import { createPluginContext } from "../../plugins/plugin-context";
import {
  collectPrincipalKinds,
  getPrincipalKind,
  publishPrincipalKinds,
} from "../../plugins/principals/registry";
import {
  publishedPluginAuditFilters,
  publishPluginAuditFilters,
} from "../../domains/audit/plugin-audit-filters";
import {
  publishedPluginAuditKinds,
  publishPluginAuditKinds,
} from "../../domains/audit/plugin-audit-kinds";
import {
  clearPluginDependencies,
  currentDependencies,
  publishPluginDependencies,
} from "../../plugins/plugin-dependencies";

import type { BuildDesiredTableOptions } from "../../domains/schema/pipeline/diff/build-from-fields";
import type {
  ColumnSpec,
  NextlySchemaSnapshot,
} from "../../domains/schema/pipeline/diff/types";
import type { PromptDispatcher } from "../../domains/schema/pipeline/pushschema-pipeline-interfaces";

// vi.hoisted lets mock factories see these spies.
const {
  loadConfigSpy,
  clearConfigCacheSpy,
  pipelineCtorSpy,
  pipelineApplySpy,
  introspectSpy,
  warnSpy,
  errorSpy,
} = vi.hoisted(() => ({
  loadConfigSpy: vi.fn(),
  clearConfigCacheSpy: vi.fn(),
  pipelineCtorSpy: vi.fn(),
  pipelineApplySpy: vi.fn(),
  introspectSpy: vi.fn(),
  warnSpy: vi.fn(),
  errorSpy: vi.fn(),
}));

const setDeferredEntitiesSpy = vi.fn();
// The reload PUBLISHES which entities it refused, per kind, and the widget
// source refresh is the consumer. Mocked here so this file can assert the
// call without pulling the DI container in through the widgets domain.
// The judgement of each entity's type changes reads the rows its columns hold, which these cases'
// stand-in database has none of: it holds nothing back unless a case says what it holds.
const { heldBackSpy } = vi.hoisted(() => ({
  heldBackSpy: vi.fn(async () => [] as unknown[]),
}));
vi.mock("../code-first-type-changes", () => ({
  typeChangesHeldBack: heldBackSpy,
}));

vi.mock("../../domains/widgets/deferred-entities", () => ({
  setDeferredEntities: (kind: string, slugs: readonly string[]) =>
    setDeferredEntitiesSpy(kind, slugs),
}));

vi.mock("../../cli/utils/config-loader", () => ({
  loadConfig: loadConfigSpy,
  clearConfigCache: clearConfigCacheSpy,
}));

// The dev watcher is told which files each load read, and to look again after
// a load fails. Mocked so this file can assert those calls; the watcher's own
// behaviour is tested in runtime/__tests__/hmr-listener.test.ts.
const { watchLoadedConfigSpy, watchScannedConfigSpy } = vi.hoisted(() => ({
  watchLoadedConfigSpy: vi.fn(),
  watchScannedConfigSpy: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../runtime/hmr-listener", () => ({
  watchLoadedConfig: watchLoadedConfigSpy,
  watchScannedConfig: watchScannedConfigSpy,
}));

// Mock PushSchemaPipeline. The constructor records the deps object so
// tests can assert wiring (e.g., that the injected dispatcher actually
// arrives). apply() routes to its own spy.
vi.mock("../../domains/schema/pipeline/pushschema-pipeline", () => ({
  PushSchemaPipeline: class {
    constructor(deps: unknown) {
      pipelineCtorSpy(deps);
    }
    apply(args: unknown) {
      return pipelineApplySpy(args);
    }
  },
}));

// Mock the executor — constructor only needed (no method calls in this
// test path, since the pipeline mock above swallows the apply call).
vi.mock("../../domains/schema/services/drizzle-statement-executor", () => ({
  DrizzleStatementExecutor: class {
    executeStatements() {
      return Promise.resolve();
    }
  },
}));

// Pin live-DB introspection. Real buildDesiredTableFromFields and
// diffSnapshots run on top of whatever snapshot the test sets here.
vi.mock("../../domains/schema/pipeline/diff/introspect-live", () => ({
  introspectLiveSnapshot: introspectSpy,
}));

describe("reloadNextlyConfig", () => {
  beforeEach(() => {
    loadConfigSpy.mockReset();
    clearConfigCacheSpy.mockReset();
    pipelineCtorSpy.mockReset();
    pipelineApplySpy.mockReset();
    introspectSpy.mockReset();
    warnSpy.mockReset();
    errorSpy.mockReset();
    // Its call history is what several assertions read, and it lives at module
    // scope: without this, one test's publish satisfies the next one's
    // expectation and a "not called" assertion can never hold.
    setDeferredEntitiesSpy.mockReset();
    pipelineApplySpy.mockResolvedValue({
      success: true,
      statementsExecuted: 1,
      renamesApplied: 0,
    });
  });

  // Build a service resolver fake. Returns the service or undefined per
  // service name. Tests pass this into reloadNextlyConfig via opts.resolver.
  function buildResolver(opts?: {
    /** Catalog listing the reload probes to tell absent from unreadable. */
    catalogTables?: string[];
    /** Rows the field-group registry returns for `slug` / `table_name`. */
    registryRows?: Array<{ slug: string; table_name: string }>;
    withAdapter?: boolean;
    allCollections?: Array<{
      slug: string;
      tableName: string;
      fields?: unknown[];
      status?: boolean;
      source?: string;
    }>;
    allSingles?: Array<{
      slug: string;
      tableName: string;
      fields?: unknown[];
      status?: boolean;
      source?: string;
    }>;
    allComponents?: Array<{
      slug: string;
      tableName: string;
      fields?: unknown[];
      source?: string;
    }>;
    /** Force the metadata-only collection sync to reject, so its scope is unsynced. */
    failCollectionMetaSync?: boolean;
    /** Force the single metadata sync to reject, so its scope is unsynced. */
    failSingleMetaSync?: boolean;
    /** Force the component field-tree sync to reject, so its scope is unsynced. */
    failComponentSync?: boolean;
    /** Seed a `nextly_meta` migration marker the storage guard will read. */
    migrationMarker?: unknown;
    /**
     * What the collection metadata sync REPORTS it rewrote.
     *
     * The real `syncCodeFirstCollections` answers a `SyncResult`, and the
     * reload reads its `updated` list to learn which existing rows it just
     * reset to `pending`. A fake resolving `{}` says "nothing was rewritten",
     * so a test about an EDITED collection has to state the report.
     */
    collectionSyncResult?: unknown;
    /** What the single metadata sync REPORTS it rewrote; same shape and reason. */
    singleSyncResult?: unknown;
  }) {
    const withAdapter = opts?.withAdapter ?? true;
    const lockDouble = createLockingAdapter({
      lockTableExists: false,
      marker: opts?.migrationMarker,
    });
    const syncCodeFirstComponentsSpy = opts?.failComponentSync
      ? vi.fn().mockRejectedValue(new Error("component sync failed"))
      : vi.fn().mockResolvedValue({});
    const registerDynamicSchemaSpy = vi.fn();
    const updateCollectionMigrationStatusSpy = vi
      .fn()
      .mockResolvedValue(undefined);
    const updateSingleMigrationStatusSpy = vi.fn().mockResolvedValue(undefined);
    const setCodeFirstSinglesSpy = vi.fn();
    const pruneCodeFirstSinglesSpy = vi.fn();
    const services: Record<string, unknown> = {
      logger: { warn: warnSpy, info: vi.fn(), error: errorSpy },
      // The DI key is "adapter" (renamed from "databaseAdapter" — see the
      // comment in reload-config.ts line ~205 for the history).
      // The reload holds the migration lock for its duration, so the fake has
      // to answer the whole exclusion rather than just the marker read. Shared
      // with the session's own suite so the two cannot drift into disagreeing
      // about what the lock does.
      adapter: withAdapter
        ? Object.assign(lockDouble.adapter, {
            dialect: "sqlite" as const,
            getCapabilities: () => ({ dialect: "sqlite" }),
            getDrizzle: lockDouble.adapter.getDrizzle.bind(lockDouble.adapter),
            // The reload resolves each field group's PHYSICAL table name from
            // the registry, and distinguishes "no registry" from "registry
            // unreadable" by listing the catalog. A double that cannot answer
            // that is indistinguishable from a database whose registry read
            // failed, which is the state the reload now refuses to guess past.
            listTables: vi.fn().mockResolvedValue(opts?.catalogTables ?? []),
            // The stored `slug → table_name` rows. Read through the adapter's
            // statement path so the three driver envelopes are normalised in
            // one place; the double answers the normalised shape.
            queryStatement: vi.fn().mockResolvedValue(opts?.registryRows ?? []),
          })
        : undefined,
      collectionRegistryService: {
        syncCodeFirstCollections: opts?.failCollectionMetaSync
          ? vi.fn().mockRejectedValue(new Error("meta sync failed"))
          : vi.fn().mockResolvedValue(opts?.collectionSyncResult ?? {}),
        // Mirrors CollectionRegistryService.getAllCollections — the DB-backed
        // list of every registered collection (code + UI). Defaults to empty.
        getAllCollections: vi
          .fn()
          .mockResolvedValue(opts?.allCollections ?? []),
        updateMigrationStatus: updateCollectionMigrationStatusSpy,
      },
      singleRegistryService: {
        syncCodeFirstSingles: opts?.failSingleMetaSync
          ? vi.fn().mockRejectedValue(new Error("single meta sync failed"))
          : vi.fn().mockResolvedValue(opts?.singleSyncResult ?? {}),
        getAllSingles: vi.fn().mockResolvedValue(opts?.allSingles ?? []),
        setCodeFirstSingles: setCodeFirstSinglesSpy,
        pruneCodeFirstSingles: pruneCodeFirstSinglesSpy,
        updateMigrationStatus: updateSingleMigrationStatusSpy,
      },
      fieldGroupRegistryService: {
        syncCodeFirstComponents: syncCodeFirstComponentsSpy,
        getAllComponents: vi.fn().mockResolvedValue(opts?.allComponents ?? []),
      },
      schemaRegistry: {
        registerDynamicSchema: registerDynamicSchemaSpy,
      },
      migrationJournal: undefined,
    };
    return Object.assign((name: string) => services[name], {
      syncCodeFirstComponentsSpy,
      registerDynamicSchemaSpy,
      updateCollectionMigrationStatusSpy,
      updateSingleMigrationStatusSpy,
      setCodeFirstSinglesSpy,
      pruneCodeFirstSinglesSpy,
    });
  }

  // The live-database state a diff in this file starts from: the system
  // columns the schema builder injects for a table carrying no user fields.
  // Asked of `buildDesiredTableFromFields` with an empty field list, so it is
  // produced by the same builder the reload feeds its desired side from and
  // the two agree on the system columns by construction. A diff then reports
  // only the delta a test deliberately set up.
  //
  // Derived rather than written out because a written-out list cannot track
  // the builder: a new system column, or a default added to an existing one,
  // makes every fixture in the file disagree with the desired side, and that
  // disagreement surfaces as spurious operations on unrelated tests rather
  // than as a failure naming its cause.
  //
  // The table name is load-bearing — singles (`single_` prefix) get no owner
  // column — so the fixture is asked per table rather than shared.
  function reservedColumns(
    tableName: string,
    options: BuildDesiredTableOptions = { builtBy: "codeFirst" }
  ): ColumnSpec[] {
    // A field group's table from the field-group builder, which the reload's judgement and the
    // apply both describe it with: its link columns and its own timestamps, not a document's.
    if (/^(comp_|fg_)/.test(tableName)) {
      return buildDesiredTableFromComponentFields(tableName, [], "sqlite", {
        builtBy: options.builtBy,
      }).columns;
    }
    return buildDesiredTableFromFields(tableName, [], "sqlite", options)
      .columns;
  }

  // Build a single-table NextlySchemaSnapshot for the introspect mock.
  // Multi-table snapshots use buildSnapshot() below.
  function liveSnapshot(
    table: string,
    columns: Array<{
      name: string;
      type: string;
      nullable?: boolean;
      default?: string;
    }>
  ): NextlySchemaSnapshot {
    return buildSnapshot([
      {
        name: table,
        columns,
      },
    ]);
  }

  function buildSnapshot(
    tables: Array<{
      name: string;
      columns: Array<{
        name: string;
        type: string;
        nullable?: boolean;
        default?: string;
      }>;
    }>
  ): NextlySchemaSnapshot {
    return {
      tables: tables.map(t => ({
        name: t.name,
        columns: t.columns.map(c => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable ?? true,
          default: c.default,
        })),
      })),
    };
  }

  /**
   * A configuration reload is a road that creates addresses, as a start is: a collection added to
   * `nextly.config.ts` while `next dev` runs arrives here. It gives each new address the rule's
   * verdict and reason (the same list every other road is given, `address-rule-roads.test.ts`),
   * and a refused reload keeps the previous configuration and runs no DDL.
   */
  describe("the addresses a reload adds", () => {
    it.each(ADDRESS_CASES)(
      "gives a new collection '%s' the rule's verdict",
      async address => {
        loadConfigSpy.mockResolvedValue({
          config: { collections: [{ slug: address, fields: [] }] },
        });
        introspectSpy.mockResolvedValue(buildSnapshot([]));
        const resolver = buildResolver();
        // The collection is new: no table of its own exists yet. Only the lock's does, which the
        // reload's exclusion reads.
        Object.assign(resolver("adapter") as object, {
          tableExists: async (name: string) =>
            name === "nextly_field_group_lock",
        });
        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver });

        const refusal = judgeAddress("collection", address);
        const logged = errorSpy.mock.calls.map(([line]) => String(line));
        if (refusal === null) {
          expect(logged.filter(line => line.includes("address"))).toEqual([]);
          return;
        }
        expect(logged).toEqual([expect.stringContaining(refusal.message)]);
        expect(pipelineApplySpy).not.toHaveBeenCalled();
      }
    );
  });

  it("keeps the previous config when the address check cannot read the database", async () => {
    // `cascade` is refused for a new address, so the check asks whether its table exists, and that
    // read fails after something was published mid-reload. The reload must give up the way every
    // other refused reload does: the undo puts the previous options back.
    publishCollectionDbOptions([
      { slug: "posts", db: { allowIdOnCreate: true } },
    ]);
    loadConfigSpy.mockResolvedValue({
      config: { collections: [{ slug: "cascade", fields: [] }] },
    });
    const resolver = buildResolver();
    const adapter = resolver("adapter") as {
      tableExists: (name: string) => Promise<boolean>;
    };
    const lockTableExists = adapter.tableExists.bind(adapter);
    // Only the address check's own probe fails; the lock's reads answer as before.
    adapter.tableExists = async (name: string) => {
      if (name !== "dc_cascade") return lockTableExists(name);
      publishCollectionDbOptions([{ slug: "posts", db: { idType: "uuidv7" } }]);
      throw new Error("connection lost");
    };
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(collectionDbOptions("posts")).toEqual({ allowIdOnCreate: true });
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("connection lost")
    );
    expect(pipelineApplySpy).not.toHaveBeenCalled();
  });

  it("re-reads the config from disk on every call (clears the loader cache first)", async () => {
    loadConfigSpy.mockResolvedValue({ config: { collections: [] } });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });
    expect(clearConfigCacheSpy).toHaveBeenCalledTimes(1);
    expect(loadConfigSpy).toHaveBeenCalledTimes(1);
  });

  // `next dev` routes config edits here rather than through the CLI watcher, so
  // this is the schema-applying path most users are on. Mid-migration the
  // database has some tables under pre-rename names and some under post-rename
  // ones, and the apply below runs DDL plus a pre-cleanup that issues UPDATE and
  // DELETE — work that cannot be reasoned about against half-renamed storage.
  it("tells the dev watcher which files a load read", async () => {
    const loaded = {
      config: { collections: [] },
      configPath: "/project/nextly.config.ts",
      dependencies: ["nextly.config.ts", "collections/posts.ts"],
    };
    loadConfigSpy.mockResolvedValue(loaded);
    watchLoadedConfigSpy.mockClear();

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(watchLoadedConfigSpy).toHaveBeenCalledWith(loaded);
  });

  it("asks the dev watcher to look again when the config cannot be loaded", async () => {
    // The fix may be saved to a file the last good load never imported.
    loadConfigSpy.mockRejectedValue(new Error("the config refused to load"));
    watchScannedConfigSpy.mockClear();
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });
    } finally {
      consoleWarn.mockRestore();
    }

    expect(watchScannedConfigSpy).toHaveBeenCalledTimes(1);
  });

  it("abandons the reload while a field-group migration is in flight", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    const resolver = buildResolver({
      // 🔴 `version` and `manifestHash` are DERIVED. Written out by hand, the marker is rejected as
      // unreadable before its status is read — and an unreadable marker abandons the reload too, so
      // this test passed while never reaching the in-flight check it is named for.
      migrationMarker: {
        version: MIGRATION_MARKER_VERSION,
        status: "migrating",
        direction: "up",
        migrationId: "run-1",
        step: 1,
        registryHash: "r",
        manifestHash: hashManifest(IN_FLIGHT_PLAN),
        appliedManifest: IN_FLIGHT_PLAN,
      },
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    // "refused" is what tells the dev watcher to try again once the migration
    // is over; a plain return would leave the save unapplied.
    await expect(reloadNextlyConfig({ resolver })).resolves.toBe("refused");

    expect(pipelineApplySpy).not.toHaveBeenCalled();
    // 🔴 The warning's REASON is matched, not just the fact that one was logged. A marker the
    // parser rejects abandons the reload and logs the same "schema reload skipped" prefix, so the
    // prefix alone cannot tell an in-flight migration from an unreadable marker — and for a while
    // this test was reporting the second while claiming the first.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("migration is in flight")
    );
  });

  it("introspects all desired tables in ONE batched call", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
          {
            slug: "users",
            tableName: "dc_users",
            fields: [{ name: "email", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_posts", columns: reservedColumns("dc_posts") },
        { name: "dc_users", columns: reservedColumns("dc_users") },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(introspectSpy).toHaveBeenCalledTimes(1);
    const args = introspectSpy.mock.calls[0] as [unknown, string, string[]];
    expect(args[2]).toEqual(["dc_posts", "dc_users"]);
  });

  it("batches additive deltas into ONE PushSchemaPipeline.apply call with source 'code'", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", reservedColumns("dc_posts"))
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    const call = pipelineApplySpy.mock.calls[0]?.[0] as {
      desired: { collections: Record<string, unknown> };
      source: string;
      promptChannel: string;
    };
    expect(call.source).toBe("code");
    expect(call.promptChannel).toBe("terminal");
    expect(Object.keys(call.desired.collections)).toEqual(["posts"]);
  });

  it("preserves UI-created collections (registry-only) in the desired schema so a code-first apply never drops them", async () => {
    // User's exact scenario: a `test_collection` exists (created via the admin
    // UI, so it lives in the DB/registry but NOT in nextly.config.ts). The user
    // then adds `code_collection` in code. The HMR apply must include
    // test_collection in the desired schema, otherwise drizzle-kit (which, on
    // SQLite, introspects the whole DB) flags dc_test_collection as a
    // data-losing orphan DROP and the apply fails.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "code_collection",
            tableName: "dc_code_collection",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    // Live DB has neither code table yet → dc_code_collection is a new table.
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const resolver = buildResolver({
      allCollections: [
        // The new code collection (already covered by the config loop).
        {
          slug: "code_collection",
          tableName: "dc_code_collection",
          fields: [{ name: "body", type: "text" }],
        },
        // The pre-existing UI collection — must be preserved.
        {
          slug: "test_collection",
          tableName: "dc_test_collection",
          fields: [{ name: "note", type: "text" }],
          source: "ui",
        },
      ],
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    const call = pipelineApplySpy.mock.calls[0]?.[0] as {
      desired: { collections: Record<string, { tableName: string }> };
    };
    const keys = Object.keys(call.desired.collections);
    expect(keys).toContain("code_collection"); // the code change itself
    expect(keys).toContain("test_collection"); // UI collection PRESERVED
    expect(call.desired.collections.test_collection?.tableName).toBe(
      "dc_test_collection"
    );
  });

  it("marks a newly-created code-first collection as 'applied' after a successful apply", async () => {
    // User's bug: a collection added in code AFTER initial DB setup gets its
    // table created by the HMR apply, but registerCollection defaults
    // migration_status to 'pending' and nothing flips it — so the builder
    // listing shows "pending" forever. Mirrors the singles branch.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "title", type: "text" }],
          },
        ],
      },
    });
    // dc_books absent from the live DB → it's a brand-new table.
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const resolver = buildResolver();
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateCollectionMigrationStatusSpy).toHaveBeenCalledWith(
      "books",
      "applied"
    );
  });

  it("PUBLISHES the collections it refused, so nothing queries an unapplied shape", async () => {
    // 🔴 A refused collection still gets its new field list written to the
    // registry -- the sync payload is the whole config and knows nothing about
    // what applied -- so its stored metadata describes a shape its table never
    // received. Anything deciding what a query may NAME has to be told, and
    // `migration_status` cannot say it: the same value is written by paths that
    // deferred nothing.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "active", type: "text", required: true }],
          },
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_books",
          columns: [
            ...reservedColumns("dc_books"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", [
      "books",
    ]);
  });

  it("does NOT clear refusals when the metadata sync reports per-slug errors", async () => {
    // 🔴 `syncCodeFirstCollections` reports a per-collection failure by
    // RESOLVING a SyncResult carrying `errors[]`, not by rejecting -- the
    // singles sync beside it already reads that. Awaiting and discarding the
    // answer read a partial failure as a clean pass, so a reverted
    // collection's refusal was lifted while its registry row could still hold
    // fields its table never received.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    // Every diff is zero-op, which is the no-DDL landing this branch guards.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_authors",
          columns: [
            ...reservedColumns("dc_authors"),
            { name: "name", type: "text", nullable: true },
          ],
        },
      ])
    );

    const resolver = buildResolver({
      collectionSyncResult: {
        created: [],
        updated: [],
        unchanged: [],
        errors: [{ slug: "authors", error: "write failed" }],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    // The control that this reload took the no-DDL landing at all.
    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(setDeferredEntitiesSpy).not.toHaveBeenCalledWith(
      "collection",
      expect.anything()
    );
  });

  it("DOES clear refusals when that same sync reports no errors", async () => {
    // The control the refusal above needs: without it, "do not clear on error"
    // is satisfied by a branch that stopped clearing at all, which would leave
    // every refusal standing for the life of the process.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_authors",
          columns: [
            ...reservedColumns("dc_authors"),
            { name: "name", type: "text", nullable: true },
          ],
        },
      ])
    );

    const resolver = buildResolver({
      collectionSyncResult: {
        created: [],
        updated: [],
        unchanged: ["authors"],
        errors: [],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", []);
  });

  it("keeps a single the metadata-only sync REFUSED deferred, while the rest of its kind clears", async () => {
    // 🔴 The scope flag cannot carry this. `syncCodeFirstSingles` reports a
    // per-slug refusal by RESOLVING with `errors[]`, so the scope stays
    // "synced" and only the failed slugs say otherwise. Reading the flag alone
    // emptied the set, and `refreshSingleSources` then republished fields the
    // registry had just refused to update.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: [
            ...reservedColumns("single_settings"),
            { name: "site_name", type: "text", nullable: true },
          ],
        },
        {
          name: "single_theme",
          columns: [
            ...reservedColumns("single_theme"),
            { name: "accent", type: "text", nullable: true },
          ],
        },
      ])
    );

    const resolver = buildResolver({
      singleSyncResult: { errors: [{ slug: "settings" }] },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    // No DDL: every diff was zero-op, which is the branch this guards.
    expect(pipelineApplySpy).not.toHaveBeenCalled();
    // `theme` synced and is absent; `settings` is the one that did not land.
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", ["settings"]);
  });

  it("publishes NOTHING when the reload carries only a refusal", async () => {
    // 🔴 A reload whose only change is refused never reaches the metadata sync:
    // `hasChanges` stays false, and the metadata-only landing is gated on
    // `!deferredSchemaChange` exactly so that refused `fields` are not
    // persisted. The registry therefore still describes the unchanged table, so
    // nothing is ahead of anything -- and announcing a deferral here would
    // withhold cards that work, for the rest of the session.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "active", type: "text", required: true }],
          },
        ],
      },
    });
    // The live `active` column allows no value; the config makes it required. That is
    // the NOT NULL addition the gate refuses, and it is the ONLY change in the batch.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_books",
          columns: [
            ...reservedColumns("dc_books"),
            { name: "active", type: "text", nullable: true },
          ],
        },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    // The control that this reload took the no-DDL path rather than applying.
    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(setDeferredEntitiesSpy).not.toHaveBeenCalledWith(
      "collection",
      expect.anything()
    );
  });

  it("publishes an EMPTY refusal set when everything applied", async () => {
    // The control: without it the assertion above is satisfied by a call that
    // always names every collection, which would withhold the whole dashboard.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", []);
  });

  it("marks an EDITED code-first collection as 'applied' after a successful apply", async () => {
    // The other half of the same bug. `updateCollection` resets an existing
    // row's migration_status to 'pending' whenever the fields change, and the
    // DDL for that change is what the apply just performed -- but the table was
    // present before the apply, so the pre-pipeline `liveByTable` snapshot
    // cannot tell that its migration is done. The row then reports an
    // outstanding migration for a table already at the new shape, and the
    // widget source refresh (which reads migration_status to decide whether a
    // collection can be queried) withdraws that collection's generated cards
    // for the rest of the dev session.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "title", type: "text" }],
          },
        ],
      },
    });
    // dc_books ALREADY EXISTS and is missing the new column -- an ALTER of a
    // live table, which is the case the snapshot branch cannot see.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_books", columns: reservedColumns("dc_books") },
      ])
    );

    const resolver = buildResolver({
      collectionSyncResult: { created: [], updated: ["books"], unchanged: [] },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateCollectionMigrationStatusSpy).toHaveBeenCalledWith(
      "books",
      "applied"
    );
  });

  it("does NOT mark a DEFERRED collection 'applied' in a mixed batch", async () => {
    // A batch can apply one collection's safe change while REFUSING another's.
    // The refused one goes into `deferredEntities` and its DDL never runs --
    // but the metadata sync is built from every configured collection, so a
    // deferred collection whose fields changed still comes back in `updated`.
    // Marking it 'applied' from that list would state the opposite of what the
    // reload just decided, and publish its cards against the shape the reload
    // declined to apply.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          // REFUSED: live `active` allows no value, the config makes it required --
          // a NOT NULL addition the gate defers rather than applies.
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "active", type: "text", required: true }],
          },
          // APPLIED: purely additive, so this reload reaches the post-DDL
          // commit at all. Without it the deferred branch bails earlier and
          // the marking under test is never reached.
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_books",
          columns: [
            ...reservedColumns("dc_books"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
      ])
    );

    // The sync reports BOTH as rewritten -- which is exactly the trap: its
    // payload is every configured collection, so it cannot know one was
    // deferred.
    const resolver = buildResolver({
      collectionSyncResult: {
        created: [],
        updated: ["books", "authors"],
        unchanged: [],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    // The control that this reload reached the post-DDL commit rather than
    // bailing on the deferred branch, which withholds for its own reason.
    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateCollectionMigrationStatusSpy).toHaveBeenCalledWith(
      "authors",
      "applied"
    );
    expect(
      resolver.updateCollectionMigrationStatusSpy
    ).not.toHaveBeenCalledWith("books", "applied");
  });

  it("leaves an UNCHANGED collection's migration status alone", async () => {
    // The control the assertion above needs: marking every target 'applied'
    // would pass that test too, and would overwrite a status that legitimately
    // says a migration is outstanding. Only the rows the sync REPORTS it
    // rewrote are re-marked.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "title", type: "text" }],
          },
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      },
    });
    // BOTH tables already exist, so neither is caught by the snapshot branch.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_books", columns: reservedColumns("dc_books") },
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
      ])
    );

    const resolver = buildResolver({
      collectionSyncResult: {
        created: [],
        updated: ["books"],
        unchanged: ["authors"],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(resolver.updateCollectionMigrationStatusSpy).toHaveBeenCalledWith(
      "books",
      "applied"
    );
    expect(
      resolver.updateCollectionMigrationStatusSpy
    ).not.toHaveBeenCalledWith("authors", "applied");
  });

  it("marks an EDITED code-first single as 'applied' after a successful apply", async () => {
    // The singles half of the edited-row bug. `updateSingle` resets an
    // existing row to 'pending' when its fields change, the apply performs
    // that change, and the table was present before the apply -- so the
    // snapshot half cannot see that the migration is done. Re-marked from the
    // absent-table snapshot alone, an edited single stayed 'pending', and the
    // source refresh (which reads that label) withdrew its source and its card
    // for the rest of the dev session.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
        ],
      },
    });
    // single_settings ALREADY EXISTS and is missing the new column.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: reservedColumns("single_settings"),
        },
      ])
    );

    const resolver = buildResolver({
      singleSyncResult: { created: [], updated: ["settings"], unchanged: [] },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateSingleMigrationStatusSpy).toHaveBeenCalledWith(
      "settings",
      "applied"
    );
  });

  it("does NOT mark a single 'applied' when its own metadata sync REFUSED it", async () => {
    // 🔴 The in-process deferral cannot stand in for this. `applied` is
    // PERSISTED, so it outlives the deferral set: after a restart the set is
    // gone, the row still reads `applied`, and the source refresh republishes
    // the field list the registry refused to update -- against the table the
    // apply just moved. `theme` synced and travels as the control, so a
    // marking step that had simply stopped running cannot pass this.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    // Both tables are NEW, so the absent-table half would mark both.
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const resolver = buildResolver({
      singleSyncResult: {
        // `theme` was written; `settings` was refused, so it is absent from
        // `created`. A slug in both lists means the row landed and something
        // after it failed, which the pair below covers.
        created: ["theme"],
        updated: [],
        unchanged: [],
        errors: [{ slug: "settings" }],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateSingleMigrationStatusSpy).toHaveBeenCalledWith(
      "theme",
      "applied"
    );
    expect(resolver.updateSingleMigrationStatusSpy).not.toHaveBeenCalledWith(
      "settings",
      "applied"
    );
  });

  it("DOES mark a single whose row landed and whose permission seeding then failed", async () => {
    // 🔴 The distinction `errors` alone cannot make, and the direction that
    // fails silently. Both registries push a slug onto `created`/`updated`
    // BEFORE awaiting the permission seeding that follows the write, and the
    // catch around that await appends to `errors` -- so a slug in BOTH lists
    // means the row IS current and something after it failed.
    //
    // Read as a refusal, such a single is withheld from the widget sources and
    // its migration is never marked applied, over metadata that is in fact
    // current, and no later pass corrects it because every later pass reads
    // the same report the same way.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const resolver = buildResolver({
      singleSyncResult: {
        created: ["settings"],
        updated: [],
        unchanged: [],
        // The SAME slug, in both lists.
        errors: [{ slug: "settings", error: "permission seeding failed" }],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateSingleMigrationStatusSpy).toHaveBeenCalledWith(
      "settings",
      "applied"
    );
    // Nor is its source withheld: the metadata the source is built from is the
    // metadata that landed.
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", []);
  });

  it("does NOT mark a DEFERRED single 'applied' in a mixed batch", async () => {
    // The sync payload is every configured single, so a refused one whose
    // fields changed still comes back in `updated`; marking it from that list
    // would publish its card against the shape the reload declined to apply.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          // REFUSED: live `active` allows no value, the config makes it required.
          {
            slug: "settings",
            fields: [{ name: "active", type: "text", required: true }],
          },
          // APPLIED: additive, so the reload reaches the post-DDL commit.
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: [
            ...reservedColumns("single_settings"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "single_theme", columns: reservedColumns("single_theme") },
      ])
    );

    const resolver = buildResolver({
      singleSyncResult: {
        created: [],
        updated: ["settings", "theme"],
        unchanged: [],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    // The control that this reload reached the post-DDL commit at all.
    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(resolver.updateSingleMigrationStatusSpy).toHaveBeenCalledWith(
      "theme",
      "applied"
    );
    expect(resolver.updateSingleMigrationStatusSpy).not.toHaveBeenCalledWith(
      "settings",
      "applied"
    );
  });

  it("leaves an UNCHANGED single's migration status alone", async () => {
    // The control the assertion above needs: marking every single 'applied'
    // would pass that test too, and would overwrite a status that legitimately
    // says a migration is outstanding. Only the rows the sync REPORTS it
    // rewrote are re-marked.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    // BOTH tables already exist, so neither is caught by the snapshot half.
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: reservedColumns("single_settings"),
        },
        { name: "single_theme", columns: reservedColumns("single_theme") },
      ])
    );

    const resolver = buildResolver({
      singleSyncResult: {
        created: [],
        updated: ["settings"],
        unchanged: ["theme"],
      },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(resolver.updateSingleMigrationStatusSpy).toHaveBeenCalledWith(
      "settings",
      "applied"
    );
    expect(resolver.updateSingleMigrationStatusSpy).not.toHaveBeenCalledWith(
      "theme",
      "applied"
    );
  });

  it("withholds a single whose metadata sync could not store its new fields", async () => {
    // 🔴 The other direction of disagreement. A per-single failure RESOLVES in
    // `errors[]`, so the DDL applied while the registry kept the OLD field
    // list -- and a source built from it names columns a confirmed rename has
    // already moved, so every card over it fails against the table.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    // Both tables are new, so nothing is DDL-deferred and the only reason to
    // withhold is the failed metadata write.
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver({
        singleSyncResult: {
          created: ["settings"],
          updated: [],
          unchanged: [],
          errors: [{ slug: "theme", error: "write failed" }],
        },
      }),
    });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", ["theme"]);
  });

  it("withholds a collection whose metadata sync could not store its new fields", async () => {
    // The same rule for the other kind, from the same sync report.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "books",
            tableName: "dc_books",
            fields: [{ name: "title", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(buildSnapshot([]));

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver({
        collectionSyncResult: {
          created: [],
          updated: [],
          unchanged: [],
          errors: [{ slug: "books", error: "write failed" }],
        },
      }),
    });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", [
      "books",
    ]);
  });

  it("withholds a single its DDL refused BESIDE one its metadata sync could not store", async () => {
    // The two reasons are one set: a consumer asks whether the registry and
    // the table agree, not why they do not.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          // REFUSED: live `active` allows no value, the config makes it required.
          {
            slug: "settings",
            fields: [{ name: "active", type: "text", required: true }],
          },
          // APPLIED, but its metadata write fails below.
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: [
            ...reservedColumns("single_settings"),
            { name: "active", type: "text", nullable: true },
          ],
        },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver({
        singleSyncResult: {
          // `errors` ALONE. A slug in `created` too would be a row that was
          // written and then failed something after the write, which is not a
          // refusal and must not be withheld -- see the pair below.
          created: [],
          updated: [],
          unchanged: [],
          errors: [{ slug: "theme", error: "write failed" }],
        },
      }),
    });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", [
      "settings",
      "theme",
    ]);
  });

  it("PUBLISHES the singles it refused even when the collection metadata sync throws", async () => {
    // 🔴 The two metadata syncs succeed or fail on their own. Published from
    // the collection sync's path, a refused single's deferral was skipped
    // whenever that sync threw -- while the singles sync beside it still wrote
    // the single's new field list, so its source went on advertising columns
    // its table never received.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          // APPLIED: additive, so the reload reaches the post-DDL commit.
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
        singles: [
          // REFUSED: live `active` allows no value, the config makes it required.
          {
            slug: "settings",
            fields: [{ name: "active", type: "text", required: true }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
        {
          name: "single_settings",
          columns: [
            ...reservedColumns("single_settings"),
            { name: "active", type: "text", nullable: true },
          ],
        },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver({ failCollectionMetaSync: true }),
    });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", ["settings"]);
    // The collection sync REJECTED, so it stored nothing while the apply had
    // already moved the tables: every configured collection is now described
    // by the field list it had before. Asserting the setter was not called
    // could not tell that from a set correctly left alone.
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", [
      "authors",
    ]);
  });

  it("defers its kind when the single metadata sync throws, and leaves the other kind alone", async () => {
    // The other direction of the same separation. The singles sync rejected
    // after the apply, so its own kind is withheld; the collection sync ran
    // and published its kind normally.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "authors",
            tableName: "dc_authors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        { name: "dc_authors", columns: reservedColumns("dc_authors") },
        {
          name: "single_settings",
          columns: reservedColumns("single_settings"),
        },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver({ failSingleMetaSync: true }),
    });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("collection", []);
    expect(setDeferredEntitiesSpy).toHaveBeenCalledWith("single", ["settings"]);
  });

  it("preserves UI-created singles (registry-only) in the desired schema", async () => {
    // A code change (new single) triggers the apply; a pre-existing UI single
    // must ride along in the desired schema so drizzle-kit doesn't drop it.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "site_name", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(buildSnapshot([])); // single_settings is new

    const resolver = buildResolver({
      allSingles: [
        {
          slug: "settings",
          tableName: "single_settings",
          fields: [{ name: "site_name", type: "text" }],
        },
        {
          slug: "ui_single",
          tableName: "single_ui_single",
          fields: [{ name: "x", type: "text" }],
          source: "ui",
        },
      ],
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    const call = pipelineApplySpy.mock.calls[0]?.[0] as {
      desired: { singles: Record<string, { tableName: string }> };
    };
    const keys = Object.keys(call.desired.singles);
    expect(keys).toContain("settings"); // code change
    expect(keys).toContain("ui_single"); // UI single PRESERVED
  });

  it("preserves UI-created components (registry-only) in the desired schema", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        fieldGroups: [
          { slug: "hero", fields: [{ name: "title", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(buildSnapshot([])); // comp_hero is new

    const resolver = buildResolver({
      allComponents: [
        {
          slug: "hero",
          tableName: "comp_hero",
          fields: [{ name: "title", type: "text" }],
        },
        {
          slug: "ui_comp",
          tableName: "comp_ui_comp",
          fields: [{ name: "y", type: "text" }],
          source: "ui",
        },
      ],
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    const call = pipelineApplySpy.mock.calls[0]?.[0] as {
      desired: { components: Record<string, { tableName: string }> };
    };
    const keys = Object.keys(call.desired.components);
    expect(keys).toContain("hero"); // code change
    expect(keys).toContain("ui_comp"); // UI component PRESERVED
  });

  it("lets a drop+add pair (rename candidate) flow through to the pipeline", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "summary", type: "text" }],
          },
        ],
      },
    });
    // Live has `body text`; desired has `summary text`. Same type family
    // -> rename candidate -> gate lets it through.
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("passes a standalone drop through to the pipeline (destructive_drop event handled by ClassifierEvent + dispatcher)", async () => {
    // The HMR gate used to block standalone drops because the pipeline
    // had no destructive-confirm event for them. Now drop_column
    // emits a destructive_drop ClassifierEvent that the dispatcher
    // prompts on, so the HMR layer just hands off.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "users",
            tableName: "dc_users",
            fields: [],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_users", [
        ...reservedColumns("dc_users"),
        { name: "phone", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    // No "needs review" warning — the pipeline's dispatcher owns the
    // confirmation UX now.
    const blockingWarning = warnSpy.mock.calls
      .map(c => c[0] as string)
      .find(s => s.includes("needs review"));
    expect(blockingWarning).toBeUndefined();
  });

  it("passes asymmetric drop+add (drops > adds) through to the pipeline", async () => {
    // Previously gated at the HMR layer. The pipeline's shrinking-pool
    // prompt now handles the rename ambiguity for the paired columns,
    // and surplus drops emit destructive_drop events.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "users",
            tableName: "dc_users",
            fields: [{ name: "mobile", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_users", [
        ...reservedColumns("dc_users"),
        { name: "phone", type: "text", nullable: true },
        { name: "fax", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
  });

  it("passes a column type change through to the pipeline, which judges it by its values", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            // `checkbox` is the field type that classifies as a boolean
            // column, which renders as the SQLite `integer` token and so
            // differs from the live `text` -> change_column_type op.
            fields: [{ name: "active", type: "checkbox" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "active", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    // The pipeline judges the change as db:sync does, refusing what would lose or cut a value; the
    // reload holds nothing back for review on its own.
    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(
      warnSpy.mock.calls
        .map(c => String(c[0]))
        .find(s => s.includes("needs review"))
    ).toBeUndefined();
  });

  it("applies nothing, and says why, where the type-change judgement cannot read the rows", async () => {
    heldBackSpy.mockRejectedValueOnce(new Error("connection lost"));
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "active", type: "checkbox" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "active", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await expect(
      reloadNextlyConfig({ resolver: buildResolver() })
    ).resolves.not.toThrow();

    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(
      errorSpy.mock.calls
        .map(c => String(c[0]))
        .find(line =>
          line.includes(
            "Could not judge the type changes against the stored values: connection lost"
          )
        )
    ).toBeDefined();
  });

  it("keeps a held collection's recording policy, giving it no curated event its new config names", async () => {
    const { resetWebhookRecordingPolicy, getWebhookEmitSpec } = await import(
      "../../domains/webhooks/recording-policy"
    );
    resetWebhookRecordingPolicy();
    heldBackSpy.mockResolvedValueOnce([
      { kind: "collection", slug: "posts", reasons: ["held."] },
    ]);
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "active", type: "checkbox" }],
            webhooks: {
              record: false,
              emit: { event: "form.submission.created", fields: ["active"] },
            },
          },
          // APPLIED: additive, so the reload reaches the post-DDL republish.
          {
            slug: "notes",
            tableName: "dc_notes",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_posts",
          columns: [
            ...reservedColumns("dc_posts"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "dc_notes", columns: reservedColumns("dc_notes") },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    expect(getWebhookEmitSpec("collection", "posts")).toBeUndefined();
    resetWebhookRecordingPolicy();
  });

  it("keeps a held single's prior default snapshot", async () => {
    heldBackSpy.mockResolvedValueOnce([
      { kind: "single", slug: "settings", reasons: ["held."] },
    ]);
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { slug: "settings", fields: [{ name: "active", type: "checkbox" }] },
          // APPLIED: additive, so the reload reaches the post-DDL commit.
          { slug: "theme", fields: [{ name: "accent", type: "text" }] },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_settings",
          columns: [
            ...reservedColumns("single_settings"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "single_theme", columns: reservedColumns("single_theme") },
      ])
    );

    const resolver = buildResolver({
      singleSyncResult: { created: [], updated: ["theme"], unchanged: [] },
    });
    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    const [, options] = resolver.setCodeFirstSinglesSpy.mock.calls.at(-1) as [
      unknown,
      { keepPriorFor?: ReadonlySet<string> },
    ];
    expect(options.keepPriorFor?.has("settings")).toBe(true);
  });

  it("refuses a start whose held collection's row it cannot write back, keeping what the start found", async () => {
    const { holdRecordedAtStart, takeRecordedAtStart } = await import(
      "../../domains/schema/pipeline/recorded-fields"
    );
    takeRecordedAtStart();
    // The rows the start read before its registry sync replaced them.
    const startRows = {
      collections: [
        { slug: "posts", fields: [{ name: "active", type: "text" }] },
      ],
      singles: [],
      components: [],
    };
    holdRecordedAtStart(startRows);
    heldBackSpy.mockResolvedValueOnce([
      { kind: "collection", slug: "posts", reasons: ["held."] },
    ]);
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "active", type: "checkbox" }],
          },
          // Another collection's change, which the apply would otherwise run.
          {
            slug: "notes",
            tableName: "dc_notes",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "dc_posts",
          columns: [
            ...reservedColumns("dc_posts"),
            { name: "active", type: "text", nullable: true },
          ],
        },
        { name: "dc_notes", columns: reservedColumns("dc_notes") },
      ])
    );
    // The write back of `posts`' row is reported as not written.
    const resolver = buildResolver({
      collectionSyncResult: {
        created: [],
        updated: [],
        unchanged: [],
        errors: [{ slug: "posts", error: "write failed" }],
      },
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver, atStart: true });

    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(
      errorSpy.mock.calls
        .map(c => String(c[0]))
        .find(line =>
          line.includes("Could not keep the registry row of collection 'posts'")
        )
    ).toBeDefined();
    // What the start found is held again, for the next reload to judge from.
    expect(takeRecordedAtStart()).toEqual(startRows);
  });

  it("holds back an entity whose type change the judgement holds back, saying why", async () => {
    heldBackSpy.mockResolvedValueOnce([
      {
        kind: "collection",
        slug: "posts",
        reasons: ["dc_posts.active: why it waits."],
      },
    ]);
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            // `checkbox` is the field type that classifies as a boolean
            // column, which renders as the SQLite `integer` token and so
            // differs from the live `text` -> change_column_type op.
            fields: [{ name: "active", type: "checkbox" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "active", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    // Its only change was held back, so nothing is applied, and the reload says why.
    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(
      warnSpy.mock.calls
        .map(c => String(c[0]))
        .find(s =>
          s.includes("'posts' was not applied: dc_posts.active: why it waits.")
        )
    ).toBeDefined();
  });

  it("passes a 3-drop / 1-add asymmetric change through to the pipeline", async () => {
    // The pipeline's rename detector pairs the 1 add against one of the
    // drops via the shrinking-pool prompt; the other 2 drops emit
    // destructive_drop ClassifierEvents that the dispatcher prompts on.
    // The HMR layer no longer pre-blocks asymmetric edits.
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "summary", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
        { name: "tagline", type: "text", nullable: true },
        { name: "byline", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
  });

  it("skips collections that have no changes (diff returns empty)", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    // Live state already matches desired -> no operations.
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
      ])
    );

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).not.toHaveBeenCalled();
  });

  describe("the plugins' audit kinds and Activity log filters", () => {
    const filter = (name: string) => ({
      parameter: `acme.${name}`,
      plugin: "acme",
      label: name,
      column: "credentialId" as const,
    });

    beforeEach(() => {
      publishPluginAuditKinds(new Map([["acme.kept", {}]]));
      publishPluginAuditFilters([filter("kept")]);
      // The real loader resolves the new config's plugins, which publishes
      // their kinds and filters as it reads them; the mock does the same.
      loadConfigSpy.mockImplementation(async () => {
        publishPluginAuditKinds(new Map([["acme.refused", {}]]));
        publishPluginAuditFilters([filter("refused")]);
        return {
          config: {
            collections: [
              {
                slug: "posts",
                tableName: "dc_posts",
                fields: [{ name: "body", type: "text" }],
              },
            ],
          },
        };
      });
    });

    afterEach(() => {
      publishPluginAuditKinds(new Map());
      publishPluginAuditFilters([]);
    });

    it("keeps the previous ones when the reload does not land", async () => {
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({
        resolver: buildResolver({ withAdapter: false }),
      });

      expect([...publishedPluginAuditKinds().keys()]).toEqual(["acme.kept"]);
      expect(publishedPluginAuditFilters().map(f => f.parameter)).toEqual([
        "acme.kept",
      ]);
    });
  });

  describe("plugin-defined kinds of signed-in person", () => {
    /** A plugin registering one kind under `name`. */
    const accounts = (name: string) =>
      ({
        name: "accounts",
        version: "1.0.0",
        nextly: "*",
        contributes: {
          principals: [{ name, attributes: {}, resolve: async () => null }],
        },
      }) as never;

    const postsUnchanged = () => {
      introspectSpy.mockResolvedValue(
        liveSnapshot("dc_posts", [
          ...reservedColumns("dc_posts"),
          { name: "body", type: "text", nullable: true },
        ])
      );
    };

    beforeEach(() => {
      publishPrincipalKinds(collectPrincipalKinds([accounts("account")]));
      // The real loader resolves the new config's plugins, which publishes
      // their kinds as it reads them; the mock does the same.
      loadConfigSpy.mockImplementation(async () => {
        publishPrincipalKinds(collectPrincipalKinds([accounts("member")]));
        return {
          config: {
            collections: [
              {
                slug: "posts",
                tableName: "dc_posts",
                fields: [{ name: "body", type: "text" }],
              },
            ],
          },
        };
      });
    });

    afterEach(() => {
      publishPrincipalKinds(new Map());
    });

    it("puts the previous kinds back when the reload does not land", async () => {
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({
        resolver: buildResolver({ withAdapter: false }),
      });

      expect(getPrincipalKind("accounts:account")).toBeDefined();
      expect(getPrincipalKind("accounts:member")).toBeUndefined();
    });

    it("keeps the previous kinds while the reload is still running", async () => {
      // Requests are served while a reload runs. Seen from inside it, after
      // the new config has been read, the kinds in force are still the old
      // ones: no route reaches a resolver the reload has not committed.
      let midReload: { account: boolean; member: boolean } | undefined;
      introspectSpy.mockImplementation(async () => {
        midReload = {
          account: getPrincipalKind("accounts:account") !== undefined,
          member: getPrincipalKind("accounts:member") !== undefined,
        };
        return liveSnapshot("dc_posts", [
          ...reservedColumns("dc_posts"),
          { name: "body", type: "text", nullable: true },
        ]);
      });
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(midReload).toEqual({ account: true, member: false });
      // The control: the same reload installs the new kinds once it lands.
      expect(getPrincipalKind("accounts:member")).toBeDefined();
    });

    it("keeps the new kinds when the reload lands", async () => {
      // The control: a restore that ran on every reload would pass the case
      // above as well.
      postsUnchanged();
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(getPrincipalKind("accounts:member")).toBeDefined();
      expect(getPrincipalKind("accounts:account")).toBeUndefined();
    });
  });

  /**
   * The extension schema is recompiled from the reloaded config. An edit that
   * only touches a plugin's tables (or `db.schema.extend`) changes no entity,
   * so without the recompile the reload found no diff, never reached the
   * pipeline, and kept serving the boot-time schema until a restart.
   */
  describe("the extension schema", () => {
    const unchangedPosts = () => {
      introspectSpy.mockResolvedValue(
        liveSnapshot("dc_posts", [
          ...reservedColumns("dc_posts"),
          { name: "body", type: "text", nullable: true },
        ])
      );
    };
    const withPluginTable = {
      collections: [
        {
          slug: "posts",
          tableName: "dc_posts",
          fields: [{ name: "body", type: "text" }],
        },
      ],
      plugins: [
        {
          name: "@acme/local",
          version: "1.0.0",
          contributes: {
            schema: { tables: [defineTable("notes", { id: col.id() })] },
          },
        },
      ],
    };

    beforeEach(() => {
      clearActiveExtensionSchema();
    });

    it("is recompiled on reload, and an extension-only edit reaches the pipeline", async () => {
      loadConfigSpy.mockResolvedValue({ config: withPluginTable });
      unchangedPosts();

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      const tables = (getActiveExtensionSchema("sqlite")?.specs ?? []).map(
        table => table.name
      );
      expect(tables.some(name => name.endsWith("notes"))).toBe(true);
      // The posts table is unchanged, so only the recompiled schema can have
      // sent this reload to the pipeline.
      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
    });

    describe("the plugins the admin component check reads", () => {
      // Taken at boot, and compared with the generated map on every admin
      // render in development: a plugin added by a reload must reach it.
      const added = {
        name: "@acme/widgets",
        version: "1.0.0",
        contributes: {
          dashboard: {
            widgets: [
              {
                id: "acme/new",
                view: { component: "@acme/widgets/admin#New" },
              },
            ],
          },
        },
      } as never;

      beforeEach(() => {
        setAdminComponentPlugins([]);
      });

      it("are republished when the reload lands, with the site dashboard the loader carries", async () => {
        const plugins = [...withPluginTable.plugins, added];
        // As the loader hands it over after every plugin's setup().
        const dashboard = {
          widgets: [
            { id: "site/notes", view: { component: "./dashboard/notes" } },
          ],
        };
        loadConfigSpy.mockResolvedValue({
          config: { ...withPluginTable, plugins, admin: { dashboard } },
        });
        unchangedPosts();

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect(adminComponentPlugins()).toEqual(plugins);
        expect(adminSiteDashboard()).toEqual(dashboard);
      });

      it("are left as they were when the reload does not land", async () => {
        loadConfigSpy.mockResolvedValue({
          config: {
            ...withPluginTable,
            plugins: [...withPluginTable.plugins, added],
          },
        });
        introspectSpy.mockRejectedValue(new Error("connection refused"));

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() }).catch(() => {});

        expect(adminComponentPlugins()).toEqual([]);
      });
    });

    describe("the plugins each plugin depends on", () => {
      // Built once, at `init`, a plugin's `ctx.db` reads the dependencies it
      // may reach through from what the config in force declares.
      const reader = (dependsOn?: Record<string, string>) =>
        ({
          name: "@acme/reader",
          version: "1.0.0",
          ...(dependsOn ? { dependsOn } : {}),
        }) as never;

      beforeEach(() => {
        // As the boot published them: the reader depends on the local plugin.
        publishPluginDependencies([reader({ "@acme/local": "*" })]);
        return () => clearPluginDependencies();
      });

      it("are republished when the reload lands", async () => {
        loadConfigSpy.mockResolvedValue({
          config: {
            ...withPluginTable,
            plugins: [...withPluginTable.plugins, reader()],
          },
        });
        unchangedPosts();

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect([
          ...currentDependencies(reader({ "@acme/local": "*" })),
        ]).toEqual([]);
      });

      it("are left as they were when the reload does not land", async () => {
        loadConfigSpy.mockResolvedValue({
          config: {
            ...withPluginTable,
            plugins: [...withPluginTable.plugins, reader()],
          },
        });
        introspectSpy.mockRejectedValue(new Error("connection refused"));

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect([...currentDependencies(reader())]).toEqual(["@acme/local"]);
      });
    });

    describe("a plugin's recorded prefix", () => {
      // The owner rows the plugin's install recorded, as the registry
      // returns them: its table under the prefix it was created with.
      const recordedUnder = (prefix: string) =>
        vi.spyOn(SchemaOwnersRepository.prototype, "read").mockResolvedValue([
          {
            tableName: `${prefix}__notes`,
            ownerKind: "plugin",
            ownerId: "@acme/local",
            migratedBy: "plugin:@acme/local",
            ownerVersion: "1.0.0",
            schemaVersion: 1,
            state: "active",
          },
        ]);

      it("refuses a reload that moves it, before the pipeline applies anything", async () => {
        const read = recordedUnder("old");
        loadConfigSpy.mockResolvedValue({ config: withPluginTable });
        unchangedPosts();

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect(read).toHaveBeenCalled();
        expect(pipelineApplySpy).not.toHaveBeenCalled();
        // The previous config stays, with the schema it compiled: none here.
        expect(getActiveExtensionSchema("sqlite")).toBeFalsy();
        read.mockRestore();
      });

      it("control: lets a reload keeping it through", async () => {
        // `@acme/local` declares no prefix, so its name gives `acme_local`.
        const read = recordedUnder("acme_local");
        loadConfigSpy.mockResolvedValue({ config: withPluginTable });
        unchangedPosts();

        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
        read.mockRestore();
      });
    });

    it("is put back when the reload does not land", async () => {
      // The schema a previous reload published, distinct from what this one
      // compiles, so "put back" is observable as the same object returning.
      const previous = await compileAndPublishExtensionSchema({
        dialect: "sqlite",
        plugins: [
          {
            name: "@acme/earlier",
            version: "1.0.0",
            contributes: {
              schema: { tables: [defineTable("legacy", { id: col.id() })] },
            },
          } as never,
        ],
        config: {},
        logger: { warn: () => undefined },
      });
      expect(previous).toBeDefined();

      loadConfigSpy.mockResolvedValue({ config: withPluginTable });
      introspectSpy.mockRejectedValue(new Error("connection refused"));

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).not.toHaveBeenCalled();
      // A refused reload keeps the previous config, and with it the schema the
      // previous config compiled — not the one this reload compiled.
      expect(getActiveExtensionSchema("sqlite")).toBe(previous);
    });

    it("puts back the configured plugins with the schema when the reload does not land", async () => {
      // A previous configuration listing two plugins, one of which declares no schema at all:
      // distinct from the one plugin this reload lists, so "put back" is observable.
      await compileAndPublishExtensionSchema({
        dialect: "sqlite",
        plugins: [
          {
            name: "@acme/earlier",
            version: "1.0.0",
            contributes: {
              schema: { tables: [defineTable("legacy", { id: col.id() })] },
            },
          } as never,
          { name: "@acme/quiet", version: "1.0.0" } as never,
        ],
        config: {},
        logger: { warn: () => undefined },
      });
      expect([...(getActiveConfiguredPlugins() ?? [])].sort()).toEqual([
        "@acme/earlier",
        "@acme/quiet",
      ]);

      loadConfigSpy.mockResolvedValue({ config: withPluginTable });
      introspectSpy.mockRejectedValue(new Error("connection refused"));

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).not.toHaveBeenCalled();
      // A refused reload keeps the previous configuration, and with it the plugins it lists: not
      // the one this reload's configuration lists.
      expect([...(getActiveConfiguredPlugins() ?? [])].sort()).toEqual([
        "@acme/earlier",
        "@acme/quiet",
      ]);
    });

    it("puts back the fields a scope held back when the reload does not land", async () => {
      const { currentWithheldScopeFields, publishWithheldScopeFields } =
        await import("../../domains/schema/pipeline/withheld-scope-fields");
      // What the running configuration's fold held back: a type switched off.
      const previous = new Map([
        ["collection:pages", [{ name: "seo", type: "text" }]],
      ]);
      publishWithheldScopeFields(previous as never);
      // The edited configuration switches it on again; its fold, run by the
      // load, publishes that nothing is held back.
      loadConfigSpy.mockImplementation(async () => {
        publishWithheldScopeFields(new Map());
        return { config: withPluginTable };
      });
      introspectSpy.mockRejectedValue(new Error("connection refused"));

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      // The previous configuration still runs, so its type stays off and its
      // column stays kept.
      expect(currentWithheldScopeFields()).toBe(previous);
      publishWithheldScopeFields(new Map());
    });
  });

  /**
   * A collection's declared compound indexes. The reload's change gate built
   * each table without them and so did the entry it handed the pipeline: an
   * edit that only added an index found nothing to do, and a database that a
   * migration had given the index reached the pipeline as a drop of it.
   *
   * The live tables carry their indexes (built by the table builder, as a
   * migration writes them), because the diff compares indexes only when both
   * sides list them.
   */
  describe("a collection's declared indexes", () => {
    const fields = [
      { name: "country", type: "text" },
      { name: "city", type: "text" },
    ];
    const declared = [{ fields: ["country", "city"], unique: true }];
    const config = {
      collections: [
        { slug: "places", tableName: "dc_places", fields, indexes: declared },
      ],
    };
    const liveWith = (indexes?: typeof declared) =>
      introspectSpy.mockResolvedValue({
        tables: [
          buildDesiredTableFromFields("dc_places", fields, "sqlite", {
            builtBy: "codeFirst",
            ...(indexes ? { indexes } : {}),
          }),
        ],
      });

    // An extension schema an earlier test published is process-wide, and a
    // reload that compiles none reads its loss as a change and calls the
    // pipeline for that reason alone.
    beforeEach(() => {
      clearActiveExtensionSchema();
    });

    it("sends an index-only edit to the pipeline, carrying the index", async () => {
      loadConfigSpy.mockResolvedValue({ config });
      liveWith(undefined);

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      // The columns are unchanged, so only the declared index can have sent
      // this reload to the pipeline.
      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
      const args = pipelineApplySpy.mock.calls[0][0] as {
        desired: { collections: Record<string, { indexes?: unknown }> };
      };
      expect(args.desired.collections.places.indexes).toEqual(declared);
    });

    it("leaves a database that already holds the index alone", async () => {
      loadConfigSpy.mockResolvedValue({ config });
      liveWith(declared);

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).not.toHaveBeenCalled();
    });
  });

  /**
   * Collection db options (`idType`, `allowIdOnCreate`) are published when a
   * reload lands, from the reloaded config, and the set in force when it
   * started is back in place when it does not.
   */
  describe("collection db options", () => {
    const postsWith = (db: Record<string, unknown>) => ({
      collections: [
        {
          slug: "posts",
          tableName: "dc_posts",
          fields: [{ name: "body", type: "text" }],
          db,
        },
      ],
    });

    beforeEach(() => {
      publishCollectionDbOptions([
        { slug: "posts", db: { allowIdOnCreate: true } },
      ]);
    });

    it("publishes the reloaded config's options when the reload lands", async () => {
      loadConfigSpy.mockResolvedValue({
        config: postsWith({ idType: "uuidv7" }),
      });
      introspectSpy.mockResolvedValue(
        liveSnapshot("dc_posts", [
          ...reservedColumns("dc_posts"),
          { name: "body", type: "text", nullable: true },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(collectionDbOptions("posts")).toEqual({ idType: "uuidv7" });
    });

    it("clears them when the reloaded config has no code-first collections", async () => {
      loadConfigSpy.mockResolvedValue({ config: { collections: [] } });

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(collectionDbOptions("posts")).toEqual({});
    });

    it("keeps the previous options when the reload does not land", async () => {
      loadConfigSpy.mockResolvedValue({
        config: postsWith({ idType: "uuidv7" }),
      });
      // Options published mid-reload, then the reload refused: whatever set
      // them, the undo is what puts the previous set back.
      introspectSpy.mockImplementation(async () => {
        publishCollectionDbOptions([
          { slug: "posts", db: { idType: "uuidv7" } },
        ]);
        throw new Error("connection refused");
      });

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(collectionDbOptions("posts")).toEqual({ allowIdOnCreate: true });
    });
  });

  /**
   * Which collections the code closes to super-admin is published when a
   * reload lands, so a mark saved under `next dev` holds without a restart,
   * and the marks in force when it started are back when it does not.
   */
  describe("collections closed to super-admin", () => {
    const postsClosed = (closedToSuperAdmin?: boolean) => ({
      collections: [
        {
          slug: "posts",
          tableName: "dc_posts",
          fields: [{ name: "body", type: "text" }],
          ...(closedToSuperAdmin === undefined ? {} : { closedToSuperAdmin }),
        },
      ],
    });
    const livePosts = () =>
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
      ]);

    beforeEach(() => {
      declareClosedToSuperAdmin([]);
    });

    it("closes a collection whose code is saved closed, without a restart", async () => {
      loadConfigSpy.mockResolvedValue({ config: postsClosed(true) });
      introspectSpy.mockResolvedValue(livePosts());

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(closedMarkOf("posts")).toEqual({ closed: true, setIn: "code" });
    });

    it("drops a mark the saved code no longer sets", async () => {
      declareClosedToSuperAdmin([{ slug: "posts", closedToSuperAdmin: true }]);
      loadConfigSpy.mockResolvedValue({ config: postsClosed() });
      introspectSpy.mockResolvedValue(livePosts());

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(closedMarkOf("posts")).toEqual({ closed: false, setIn: null });
    });

    it("keeps the marks in force when the reload does not land", async () => {
      declareClosedToSuperAdmin([{ slug: "posts", closedToSuperAdmin: true }]);
      loadConfigSpy.mockResolvedValue({ config: postsClosed(false) });
      introspectSpy.mockRejectedValue(new Error("connection refused"));

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(closedMarkOf("posts")).toEqual({ closed: true, setIn: "code" });
    });
  });

  it("does not crash when the database adapter is unavailable from DI", async () => {
    loadConfigSpy.mockResolvedValue({ config: { collections: [] } });
    const { reloadNextlyConfig } = await import("../reload-config");
    await expect(
      reloadNextlyConfig({
        resolver: buildResolver({ withAdapter: false }),
      })
    ).resolves.toBe("finished");
  });

  it("aborts (no pipeline call) and logs error when batched introspect fails", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockRejectedValue(new Error("connection refused"));

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(pipelineApplySpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
    const errorArg = errorSpy.mock.calls[0]?.[0] as string;
    expect(errorArg).toContain("introspect");
    expect(errorArg).toContain("connection refused");
  });

  it("logs an error if the batch pipeline call returns a non-TTY-related failure", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", reservedColumns("dc_posts"))
    );
    pipelineApplySpy.mockResolvedValue({
      success: false,
      statementsExecuted: 0,
      renamesApplied: 0,
      error: { code: "PUSHSCHEMA_FAILED", message: "drizzle-kit error" },
    });

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(errorSpy).toHaveBeenCalled();
    const errorArg = errorSpy.mock.calls[0]?.[0] as string;
    expect(errorArg).toContain("PUSHSCHEMA_FAILED");
    expect(errorArg).toContain("drizzle-kit error");
  });

  it("logs a WARN (not error) when the pipeline reports CONFIRMATION_REQUIRED_NO_TTY", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "summary", type: "text" }],
          },
        ],
      },
    });
    // drop body + add summary = rename candidate -> gate lets through ->
    // pipeline runs, dispatcher would prompt, but sim a non-TTY result.
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
      ])
    );
    pipelineApplySpy.mockResolvedValue({
      success: false,
      statementsExecuted: 0,
      renamesApplied: 0,
      error: {
        code: "CONFIRMATION_REQUIRED_NO_TTY",
        // The message the terminal dispatcher's refusal carries.
        message: new TTYRequiredError("Rename dc_posts.body to summary?")
          .message,
      },
    });

    // The CONFIRMATION_REQUIRED_NO_TTY path uses console.warn (not
    // logger.warn) to surface a top-level, scannable instruction in the
    // dev terminal without a logger prefix.
    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    expect(errorSpy).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalled();
    const warningArg = consoleSpy.mock.calls[0]?.[0] as string;
    expect(warningArg).toContain("confirmation");
    // The refusal's detail alone: its lead and its advice, written for a
    // command run, are replaced by the dev server's own.
    expect(warningArg).toContain("  Rename dc_posts.body to summary?\n");
    expect(warningArg).not.toContain("nobody can be asked");
    expect(warningArg).not.toContain("TTY required");
    expect(warningArg).not.toContain("migration files via");

    consoleSpy.mockRestore();
  });

  it("names a rename of a Single's column an earlier release named with a leading underscore", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "summary", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", [
        ...reservedColumns("dc_posts"),
        { name: "body", type: "text", nullable: true },
      ])
    );
    // The refusal as the terminal dispatcher throws it: its pairs ride on it, and the apply hands
    // the error back as the failure's details.
    const refusal = new TTYRequiredError(
      "Schema change needs confirmation.\n2 rename candidate(s): body -> summary on dc_posts, _site_title -> site_title on single_site_settings",
      [
        { tableName: "dc_posts", fromColumn: "body", toColumn: "summary" },
        {
          tableName: "single_site_settings",
          fromColumn: "_site_title",
          toColumn: "site_title",
        },
      ]
    );
    pipelineApplySpy.mockResolvedValue({
      success: false,
      statementsExecuted: 0,
      renamesApplied: 0,
      error: {
        code: "CONFIRMATION_REQUIRED_NO_TTY",
        message: refusal.message,
        details: refusal,
      },
    });
    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({ resolver: buildResolver() });

    const warningArg = consoleSpy.mock.calls[0]?.[0] as string;
    expect(warningArg).toContain("Schema change needs your confirmation");
    // One line, for the Single's pair only: `body -> summary` is an ordinary rename.
    const hints = warningArg
      .split("\n")
      .filter(line => line.includes("leading underscore"));
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain("single_site_settings._site_title");
    expect(hints[0]).not.toContain("dc_posts");

    consoleSpy.mockRestore();
  });

  it("passes the injected dispatcher straight into the pipeline", async () => {
    loadConfigSpy.mockResolvedValue({
      config: {
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields: [{ name: "body", type: "text" }],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      liveSnapshot("dc_posts", reservedColumns("dc_posts"))
    );

    const fakeDispatcher: PromptDispatcher = {
      dispatch: () =>
        Promise.resolve({
          confirmedRenames: [],
          resolutions: [],
          proceed: true,
        }),
    };

    const { reloadNextlyConfig } = await import("../reload-config");
    await reloadNextlyConfig({
      resolver: buildResolver(),
      dispatcher: fakeDispatcher,
    });

    expect(pipelineCtorSpy).toHaveBeenCalledTimes(1);
    const deps = pipelineCtorSpy.mock.calls[0]?.[0] as {
      promptDispatcher: PromptDispatcher;
    };
    expect(deps.promptDispatcher).toBe(fakeDispatcher);
  });

  it("hands the push a drop judgement that names a Single column an earlier release made under the wrong name", async () => {
    // A reload given no dispatcher builds one from the Singles it reloaded and constructs the push
    // with it, so the dispatcher asked here is the one the push holds: a reload that stopped
    // building it from those Singles, or stopped handing it over, fails. A translated Single, laid
    // out as every installation lays its Singles out: `HeroText` is read from the translations
    // table, and the main table's `_hero_text` is one the push plans to drop. A Single without a
    // slug rides along, as a config mid-edit can hold one, and names nothing. `views` stays on the
    // main table, which lacks it, so the reload has a change to push and constructs the push.
    loadConfigSpy.mockResolvedValue({
      config: {
        singles: [
          { fields: [{ name: "Other", type: "text" }] },
          {
            slug: "site-settings",
            localized: true,
            fields: [
              { name: "HeroText", type: "text" },
              { name: "views", type: "number" },
            ],
          },
        ],
      },
    });
    introspectSpy.mockResolvedValue(
      buildSnapshot([
        {
          name: "single_site_settings",
          columns: reservedColumns("single_site_settings"),
        },
      ])
    );
    // The registry records no translated entity yet, so nothing is leaving translation: a reload
    // with a translated entity reads it before the push, and this file's adapter answers no query.
    const recordedShapes = [
      CollectionRegistryService,
      SingleRegistryService,
      FieldGroupRegistryService,
    ].map(service =>
      vi
        .spyOn(service.prototype, "getAllTranslationShapes")
        .mockResolvedValue([])
    );
    const { reloadNextlyConfig } = await import("../reload-config");
    try {
      await reloadNextlyConfig({
        resolver: buildResolver({
          singleSyncResult: {
            created: [],
            updated: ["site-settings"],
            unchanged: [],
          },
        }),
      });
    } finally {
      for (const spy of recordedShapes) spy.mockRestore();
    }

    expect(pipelineCtorSpy).toHaveBeenCalledTimes(1);
    const deps = pipelineCtorSpy.mock.calls[0]?.[0] as {
      promptDispatcher: PromptDispatcher;
    };
    const dispatcher = deps.promptDispatcher;

    // Asked, with nobody to answer, about that drop.
    const refusal = await dispatcher
      .dispatch({
        candidates: [],
        events: [
          {
            id: "destructive_drop:single_site_settings._hero_text",
            kind: "destructive_drop",
            tableName: "single_site_settings",
            columnName: "_hero_text",
            columnType: "text",
            tableRowCount: 1,
            applicableResolutions: ["confirm_drop", "abort"],
          },
        ],
        classification: "interactive",
        channel: "terminal",
      })
      .then(
        () => null,
        (e: unknown) => e as Error
      );

    // Listed without a count, as the event carries none here.
    expect(refusal?.message).toContain(
      "column single_site_settings._hero_text: "
    );
    expect(refusal?.message).toContain("under the wrong name");
  });

  describe("component support", () => {
    it("includes component table names in the batched introspect call", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "hero", fields: [{ name: "title", type: "text" }] },
            {
              slug: "seo-meta",
              fields: [{ name: "description", type: "text" }],
            },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "comp_hero", columns: reservedColumns("comp_hero") },
          { name: "comp_seo_meta", columns: reservedColumns("comp_seo_meta") },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(introspectSpy).toHaveBeenCalledTimes(1);
      const tableNames = (
        introspectSpy.mock.calls[0] as [unknown, string, string[]]
      )[2];
      expect(tableNames).toContain("comp_hero");
      expect(tableNames).toContain("comp_seo_meta");
    });

    it("normalises slug to comp_<snake_case> table name (hyphens → underscores)", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "seo-meta", fields: [{ name: "title", type: "text" }] },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "comp_seo_meta", columns: reservedColumns("comp_seo_meta") },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      const tableNames = (
        introspectSpy.mock.calls[0] as [unknown, string, string[]]
      )[2];
      expect(tableNames).toContain("comp_seo_meta");
      expect(tableNames).not.toContain("comp_seo-meta");
    });

    it("flows an additive component field change through to the pipeline", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "hero", fields: [{ name: "subtitle", type: "text" }] },
          ],
        },
      });
      // Live table exists with only reserved columns — subtitle is a new add.
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "comp_hero", columns: reservedColumns("comp_hero") },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
      const call = pipelineApplySpy.mock.calls[0]?.[0] as {
        desired: { components: Record<string, unknown> };
      };
      expect(Object.keys(call.desired.components)).toContain("hero");
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("refreshes the comp_* runtime schema with component link columns, not document title/slug", async () => {
      // Regression: the HMR refresh rebuilt comp_* runtime descriptors with the
      // collection/single generator (id/title/slug, no _parent_id), clobbering
      // the correct boot-time registration. Component reads filter by _parent_id
      // and writes insert the _parent_* columns, so a descriptor missing them
      // makes every save of a document embedding the component fail with a 500.
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            {
              slug: "meta-data",
              fields: [{ name: "metaTitle", type: "text" }],
            },
          ],
        },
      });
      // metaTitle is absent from the live table, so the diff is an additive
      // change: hasChanges flips true and the refresh block re-registers the
      // runtime descriptor (the code path that used the wrong generator).
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          {
            name: "comp_meta_data",
            columns: reservedColumns("comp_meta_data"),
          },
        ])
      );

      const resolver = buildResolver();
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver });

      const registered = resolver.registerDynamicSchemaSpy.mock.calls.find(
        call => call[0] === "comp_meta_data"
      );
      expect(
        registered,
        "comp_meta_data must be re-registered after an HMR refresh"
      ).toBeTruthy();
      const columns = Object.keys(getColumns(registered![1] as never));
      // Component link columns the query/mutation services depend on.
      expect(columns).toContain("_parent_id");
      expect(columns).toContain("_parent_table");
      expect(columns).toContain("_parent_field");
      expect(columns).toContain("_order");
      // Document base columns must never leak onto a component table.
      expect(columns).not.toContain("title");
      expect(columns).not.toContain("slug");
    });

    it("passes a standalone drop on a component table through to the pipeline", async () => {
      // Same behavior as the collection/single equivalent: the
      // pipeline classifier emits a destructive_drop event and the
      // dispatcher prompts the user. HMR layer no longer pre-blocks.
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "hero", fields: [] }, // removed `headline` field
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          {
            name: "comp_hero",
            columns: [
              ...reservedColumns("comp_hero"),
              { name: "headline", type: "text", nullable: true },
            ],
          },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
      const blockingWarning = warnSpy.mock.calls
        .map(c => c[0] as string)
        .find(s => s.includes("needs review"));
      expect(blockingWarning).toBeUndefined();
    });

    it("calls syncCodeFirstComponents after a successful apply", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            {
              slug: "hero",
              label: { singular: "Hero" },
              fields: [{ name: "subtitle", type: "text" }],
            },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "comp_hero", columns: reservedColumns("comp_hero") },
        ])
      );

      const resolver = buildResolver();
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver });

      expect(resolver.syncCodeFirstComponentsSpy).toHaveBeenCalledTimes(1);
      const configs = resolver.syncCodeFirstComponentsSpy.mock
        .calls[0]?.[0] as Array<{ slug: string; label: string }>;
      expect(configs[0]?.slug).toBe("hero");
      expect(configs[0]?.label).toBe("Hero");
    });

    it("calls registerDynamicSchema for the component table after a successful apply", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "hero", fields: [{ name: "subtitle", type: "text" }] },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "comp_hero", columns: reservedColumns("comp_hero") },
        ])
      );

      const resolver = buildResolver();
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver });

      expect(resolver.registerDynamicSchemaSpy).toHaveBeenCalledWith(
        "comp_hero",
        expect.anything()
      );
    });

    it("does not call the pipeline when all component diffs are empty", async () => {
      loadConfigSpy.mockResolvedValue({
        config: {
          fieldGroups: [
            { slug: "hero", fields: [{ name: "title", type: "text" }] },
          ],
        },
      });
      // Live already matches desired.
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          {
            name: "comp_hero",
            columns: [
              ...reservedColumns("comp_hero"),
              { name: "title", type: "text", nullable: true },
            ],
          },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(pipelineApplySpy).not.toHaveBeenCalled();
    });
  });

  describe("webhook recording policy reconciliation", () => {
    it("prunes a removed code-first opt-out when the config empties out", async () => {
      const {
        setWebhookRecording,
        isWebhookRecordingEnabled,
        resetWebhookRecordingPolicy,
      } = await import("../../domains/webhooks/recording-policy");
      resetWebhookRecordingPolicy();
      // A code-first Single/collection previously opted OUT of recording. It is
      // then deleted from the config, so this reload sees zero managed targets
      // and takes the empty-target early return.
      setWebhookRecording("collection", "leads", false, "code");
      setWebhookRecording("single", "settings", false, "code");
      // A plugin opt-out must survive the code-first reconcile untouched.
      setWebhookRecording("collection", "form-submissions", false, "plugin");
      loadConfigSpy.mockResolvedValue({
        config: { collections: [], singles: [], components: [] },
      });

      const { reloadNextlyConfig } = await import("../reload-config");
      const resolver = buildResolver();
      await reloadNextlyConfig({ resolver });

      // The removed code-first entities revert to the default (record)...
      expect(isWebhookRecordingEnabled("collection", "leads")).toBe(true);
      expect(isWebhookRecordingEnabled("single", "settings")).toBe(true);
      // ...while the plugin opt-out is preserved.
      expect(isWebhookRecordingEnabled("collection", "form-submissions")).toBe(
        false
      );
      // The live default snapshot is pruned to the (now empty) present set so a
      // removed single's function defaults can't run from a stale snapshot.
      expect(resolver.pruneCodeFirstSinglesSpy).toHaveBeenCalledWith(new Set());
      resetWebhookRecordingPolicy();
    });

    it("applies a new opt-out even when the metadata sync fails, but gates opt-ins", async () => {
      const {
        setWebhookRecording,
        isWebhookRecordingEnabled,
        resetWebhookRecordingPolicy,
      } = await import("../../domains/webhooks/recording-policy");
      resetWebhookRecordingPolicy();
      // `posts` carries a stale opt-out from a previous decision; the reload now
      // wants it to record again (an opt-IN). `leads` is newly set to
      // `webhooks: false` (an opt-OUT). Both diffs are zero-op, so the reload
      // takes the metadata-only path — where the collection sync then FAILS,
      // leaving that scope unsynced.
      setWebhookRecording("collection", "posts", false, "code");
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            { slug: "posts", tableName: "dc_posts" },
            { slug: "leads", tableName: "dc_leads", webhooks: false },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "dc_posts", columns: reservedColumns("dc_posts") },
          { name: "dc_leads", columns: reservedColumns("dc_leads") },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({
        resolver: buildResolver({ failCollectionMetaSync: true }),
      });

      // The opt-OUT applies despite the failed sync — recording off builds no
      // payload, so the stale field tree is irrelevant, and holding it back would
      // keep leaking the newly private collection's events.
      expect(isWebhookRecordingEnabled("collection", "leads")).toBe(false);
      // The opt-IN is gated: `posts` keeps its stale opt-out until a clean sync,
      // so payload expansion never runs against a field tree that failed to sync.
      expect(isWebhookRecordingEnabled("collection", "posts")).toBe(false);
      resetWebhookRecordingPolicy();
    });

    it("keeps a plugin-contributed opt-out through a code-first reconcile, without admin.isPlugin", async () => {
      const { isWebhookRecordingEnabled, resetWebhookRecordingPolicy } =
        await import("../../domains/webhooks/recording-policy");
      resetWebhookRecordingPolicy();
      // A plugin contributes an opted-out collection via `contributes.collections`
      // and does NOT set the optional `admin.isPlugin` presentation flag. The
      // folded reload config lists it (loadConfig folds contributions) AND the
      // plugin list, so provenance is derived from the contribution — not the
      // flag — and the prune must never touch it.
      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "audit",
              contributes: { collections: [{ slug: "audit-log" }] },
            },
          ],
          collections: [
            { slug: "posts", tableName: "dc_posts" },
            { slug: "audit-log", tableName: "dc_audit_log", webhooks: false },
          ],
        },
      });
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          { name: "dc_posts", columns: reservedColumns("dc_posts") },
          { name: "dc_audit_log", columns: reservedColumns("dc_audit_log") },
        ])
      );

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      // The plugin's opt-out is honored and survives the reconcile...
      expect(isWebhookRecordingEnabled("collection", "audit-log")).toBe(false);
      // ...while the plain code collection records by default.
      expect(isWebhookRecordingEnabled("collection", "posts")).toBe(true);
      resetWebhookRecordingPolicy();
    });

    it("applies a new opt-out even when live introspection throws", async () => {
      const { isWebhookRecordingEnabled, resetWebhookRecordingPolicy } =
        await import("../../domains/webhooks/recording-policy");
      resetWebhookRecordingPolicy();
      // A live reload sets a nonempty collection to `webhooks: false`, but the
      // batched `introspectLiveSnapshot` throws (a transient DB blip). The reload
      // event is already consumed, so if the opt-out were published only after a
      // successful sync it would never take effect until a restart. Opt-outs are
      // published BEFORE introspection, so this one stops recording immediately.
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            { slug: "leads", tableName: "dc_leads", webhooks: false },
          ],
        },
      });
      introspectSpy.mockRejectedValue(new Error("connection reset"));

      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      // Introspection failed, so no schema was applied...
      expect(pipelineApplySpy).not.toHaveBeenCalled();
      // ...but the opt-out took effect anyway.
      expect(isWebhookRecordingEnabled("collection", "leads")).toBe(false);
      resetWebhookRecordingPolicy();
    });
  });

  /**
   * 🔴 The reload must address a field group's STORED table name.
   *
   * `resolveComponentTableName` answers what this release's creator WOULD name a
   * table; the registry records what it is actually called. They differ for an
   * author-chosen `dbName` and, after the storage migration, for every field
   * group. Deriving the name makes the diff miss the populated table, read the
   * component as new, and create an empty one beside it — silently, and looking
   * exactly like content loss.
   */

  // A config reload has to refresh the hooks the config declares. The registry
  // holds the function objects registered at boot, so without this an edited
  // hook keeps its old body and a deleted one keeps firing until restart.
  describe("declared hooks", () => {
    const SLUG = "hookposts";
    const TABLE = "dc_hookposts";
    const SINGLE_SLUG = "hooksettings";
    const SINGLE_KEY = `single:${SINGLE_SLUG}`;

    /**
     * The services a plugin context resolves at construction. None are reached
     * by the hook methods, but they are resolved eagerly.
     */
    const stubServices = ((name: string) => {
      switch (name) {
        case "logger":
          return {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
          };
        case "config":
          return { plugins: [] };
        default:
          return {};
      }
    }) as unknown as Parameters<typeof createPluginContext>[0];

    const PLUGIN = {
      name: "form-builder",
      version: "1.0.0",
      // Boot-checked core-compatibility range; required on every definition.
      nextly: "*",
    };

    /** A collection whose live table already matches, so the reload lands. */
    function settledCollection(hooks?: unknown) {
      return {
        slug: SLUG,
        tableName: TABLE,
        fields: [{ name: "body", type: "text" }],
        ...(hooks ? { hooks } : {}),
      };
    }

    function settleIntrospect() {
      introspectSpy.mockResolvedValue(
        liveSnapshot(TABLE, [
          ...reservedColumns(TABLE),
          { name: "body", type: "text", nullable: true },
        ])
      );
    }

    beforeEach(() => {
      const registry = getHookRegistry();
      registry.clearCollection(SLUG);
      registry.clearCollection(SINGLE_KEY);
      registry.clearCollection("posts");
      registry.clearCollection("notes");
      // Suspension is registry-wide, so it leaks between tests exactly as the
      // handler maps would.
      registry.setSuspendedOwners([]);
      // Boot state the reload reads; each test sets what it needs.
      setInitializedPlugins([
        "form-builder",
        "toggling-plugin",
        "enabled-plugin",
      ]);
      settleIntrospect();
    });

    it("replaces a collection hook the config changed", async () => {
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [original] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      // The control: the first reload registered, so what follows is about
      // replacement rather than about nothing ever arriving.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [edited] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      // One, not two: appending would leave the previous handler in place,
      // which is the shape of the bug -- the edited hook appears to work while
      // the handler the author deleted goes on running ahead of it.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(edited).toHaveBeenCalledTimes(1);
      expect(original).not.toHaveBeenCalled();
    });

    it("stops running a hook the config removed", async () => {
      const registry = getHookRegistry();
      const removed = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [removed] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection()] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);
    });

    it("keeps a plugin's handler on the same collection", async () => {
      // The hazard the selective clear exists for: the form builder registers
      // straight into a collection's namespace, its `init` belongs to service
      // registration rather than to the reload, and nothing else knows how to
      // put the handler back.
      const registry = getHookRegistry();
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      const fromPlugin = vi.fn(() => undefined);
      ctx.hooks.on("afterRead", SLUG, fromPlugin);

      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(2);
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(fromPlugin).toHaveBeenCalledTimes(1);
    });

    it("keeps a plugin's handler on a single too", async () => {
      // Two call sites: making the collection clear selective and leaving the
      // single one wholesale reads as done and still wipes.
      const registry = getHookRegistry();
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      const fromPlugin = vi.fn(() => undefined);
      ctx.hooks.on("afterRead", SINGLE_KEY, fromPlugin);

      loadConfigSpy.mockResolvedValue({
        config: {
          singles: [
            {
              slug: SINGLE_SLUG,
              fields: [{ name: "site_name", type: "text" }],
              hooks: { afterRead: [() => undefined] },
            },
          ],
        },
      });
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SINGLE_KEY)).toBe(2);
      await registry.execute("afterRead", {
        collection: SINGLE_KEY,
        operation: "read",
        data: {},
        context: {},
      });
      expect(fromPlugin).toHaveBeenCalledTimes(1);
    });

    it("does not register hooks for a disabled plugin's entities", async () => {
      // A disabled plugin's entities stay in the config so the schema stays
      // deterministic, but its runtime behaviour must not run.
      const registry = getHookRegistry();
      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "disabled-plugin",
              enabled: false,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);
    });

    it("still registers an ENABLED plugin's entities", async () => {
      // The mirror. Without it, a filter that excluded every plugin-contributed
      // entity would look correct, and so would registering nothing at all.
      const registry = getHookRegistry();
      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "enabled-plugin",
              enabled: true,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      const { reloadNextlyConfig } = await import("../reload-config");
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
    });

    it("clears the hooks of a plugin that has just been disabled", async () => {
      // The transition, which the steady state above does not cover: the
      // plugin's declarations registered under the config's own ownership while
      // it was enabled, so leaving its slug out of the re-registration would
      // stop new handlers being added and remove nothing -- the plugin would go
      // on running after being switched off.
      const registry = getHookRegistry();
      const whileEnabled = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "toggling-plugin",
              enabled: true,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [whileEnabled] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "toggling-plugin",
              enabled: false,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [whileEnabled] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);
    });

    it("stops running the hooks of a collection removed from the config", async () => {
      // A removed code-first entity is RETAINED rather than dropped -- only
      // `nextly prune` removes an orphan -- so it stays addressable and would
      // go on running a hook that no longer exists in nextly.config.ts. Merely
      // leaving it out of the re-registration removes nothing.
      const registry = getHookRegistry();
      const orphaned = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [orphaned] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({ config: { collections: [] } });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);
    });

    it("leaves a plugin's handler on a removed collection alone", async () => {
      // The sweep removes what the config can rebuild and nothing else. A
      // plugin's registration is not rebuildable by a reload, so removing the
      // collection from the config must not take it too.
      const registry = getHookRegistry();
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      const fromPlugin = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      ctx.hooks.on("afterRead", SLUG, fromPlugin);
      expect(registry.getHookCount("afterRead", SLUG)).toBe(2);

      loadConfigSpy.mockResolvedValue({ config: { collections: [] } });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(fromPlugin).toHaveBeenCalledTimes(1);
    });

    it("writes to the registry service registration bound, not the global one", async () => {
      // A caller may supply its own registry, and that is where the live
      // handlers went. Replacing them in the global singleton instead would
      // leave the active registry running the handler the edit removed while
      // the edited one sits where no service will reach it.
      const active = new HookRegistry();
      setActiveHookRegistry(active);
      try {
        const edited = vi.fn(() => undefined);
        loadConfigSpy.mockResolvedValue({
          config: { collections: [settledCollection({ afterRead: [edited] })] },
        });
        const { reloadNextlyConfig } = await import("../reload-config");
        await reloadNextlyConfig({ resolver: buildResolver() });

        expect(active.getHookCount("afterRead", SLUG)).toBe(1);
        // And it did not go to the singleton, which is the instance it would
        // have reached before.
        expect(getHookRegistry().getHookCount("afterRead", SLUG)).toBe(0);
      } finally {
        setActiveHookRegistry(undefined);
      }
    });

    it("commits on the no-DDL landing, which is the hook-only edit's path", async () => {
      // The path a save that changes ONLY a hook takes: the live table already
      // matches, so there is no diff, no apply, and the reload returns from the
      // no-changes branch. That branch published nothing, so the edit staged a
      // replacement and never applied it -- the central case of this change,
      // silently not working.
      //
      // Reaching it needs the collection to be KNOWN to the registry; a slug the
      // resolver has never seen reads as new and takes the apply path instead,
      // which is why the tests above did not cover this.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const fields = [{ name: "body", type: "text" }];
      const noDiff = (hook: () => undefined) => ({
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields,
            hooks: { afterRead: [hook] },
          },
        ],
      });
      // Built with the same builder the reload uses, rather than hand-listing
      // the system columns. A hand-written list drifts the moment a system
      // column is added -- which is exactly why the neighbouring no-change
      // fixtures are currently red -- and a stale one silently turns this into
      // an apply-path test again.
      introspectSpy.mockResolvedValue({
        tables: [
          buildDesiredTableFromFields("dc_posts", fields, "sqlite", {
            builtBy: "codeFirst" as const,
            hasStatus: false,
            localized: false,
          }),
        ],
      } as NextlySchemaSnapshot);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({ config: noDiff(original) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", "posts")).toBe(1);

      pipelineApplySpy.mockClear();
      loadConfigSpy.mockResolvedValue({ config: noDiff(edited) });
      await reloadNextlyConfig({ resolver: buildResolver() });

      // The control that this is the branch under test: no DDL was applied, so
      // a commit that only ran after an apply would not have run at all.
      expect(pipelineApplySpy).not.toHaveBeenCalled();

      expect(registry.getHookCount("afterRead", "posts")).toBe(1);
      await registry.execute("afterRead", {
        collection: "posts",
        operation: "read",
        data: {},
        context: {},
      });
      expect(edited).toHaveBeenCalledTimes(1);
      expect(original).not.toHaveBeenCalled();
    });

    it("stops a plugin deleted from the config, and does not resume a disabled one", async () => {
      // Deleting a plugin is not the same edit as disabling it, and the config
      // cannot describe what it no longer contains: a suspension set derived
      // from the new plugin list alone can never name a deleted plugin, so it
      // would keep running -- and deleting one that was already disabled would
      // actively bring it back.
      const registry = getHookRegistry();
      const fromPlugin = vi.fn(() => undefined);
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      ctx.hooks.on("afterRead", SLUG, fromPlugin);
      const { reloadNextlyConfig } = await import("../reload-config");

      const withPlugins = (plugins: unknown[]) => ({
        plugins,
        collections: [settledCollection()],
      });
      const read = async () =>
        registry.execute("afterRead", {
          collection: SLUG,
          operation: "read",
          data: {},
          context: {},
        });

      loadConfigSpy.mockResolvedValue({
        config: withPlugins([{ name: PLUGIN.name, enabled: true }]),
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      await read();
      // The control: it runs while the plugin is there.
      expect(fromPlugin).toHaveBeenCalledTimes(1);

      // Disabled, then deleted outright. The second edit must not undo the
      // first.
      loadConfigSpy.mockResolvedValue({
        config: withPlugins([{ name: PLUGIN.name, enabled: false }]),
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      loadConfigSpy.mockResolvedValue({ config: withPlugins([]) });
      await reloadNextlyConfig({ resolver: buildResolver() });

      fromPlugin.mockClear();
      await read();
      expect(fromPlugin).not.toHaveBeenCalled();
    });

    it("leaves plugin owners alone when the config declares no plugin list", async () => {
      // An absent `plugins` key is no information. Reading it as "every plugin
      // is gone" would suspend the lot on any config that simply does not
      // mention them, which is a far worse failure than the one above.
      const registry = getHookRegistry();
      const fromPlugin = vi.fn(() => undefined);
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      ctx.hooks.on("afterRead", SLUG, fromPlugin);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection()] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(fromPlugin).toHaveBeenCalledTimes(1);
    });

    it("puts a newly declared config hook ahead of a late app hook", async () => {
      // With no previous config entry there is no position to preserve, and
      // appending would order the same edit differently depending on whether
      // the process restarted: a restart registers the config during
      // registerServices, before an app module evaluates.
      const registry = getHookRegistry();
      const order: string[] = [];
      const { reloadNextlyConfig } = await import("../reload-config");

      // No config hook for this phase yet, then an app registers one.
      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection()] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      registry.register("afterRead", SLUG, () => void order.push("app"));
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      // The config declares one for the first time.
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            settledCollection({ afterRead: [() => void order.push("config")] }),
          ],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      order.length = 0;
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(order).toEqual(["config", "app"]);
    });

    it("holds hooks back when the metadata sync fails after the DDL", async () => {
      // The DDL lands but the field-tree metadata does not, and the surrounding
      // code deliberately leaves the mutation services reading their previous
      // serialized fields. A handler published against the new config would
      // then supply a field that serialization still ignores.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [original] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      // The control: a healthy reload installs it, so the assertion below is
      // about the sync failure rather than about nothing ever arriving.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [edited] })] },
      });
      await reloadNextlyConfig({
        resolver: buildResolver({ failCollectionMetaSync: true }),
      });

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(original).toHaveBeenCalledTimes(1);
      expect(edited).not.toHaveBeenCalled();
    });

    it("holds hooks back when the post-DDL sync REPORTS a failure rather than throwing", async () => {
      // 🔴 The same sync answers two ways. A rejection was already handled; a
      // per-collection failure RESOLVES with `errors[]`, and the post-DDL path
      // read only the rejection -- so a partial failure published handlers
      // against a field tree the registry had not accepted, which is exactly
      // what the test above exists to prevent for the other shape.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      // An additive second collection, so this reload reaches the POST-DDL
      // landing rather than the metadata-only one. Without it the sync under
      // test is not the one that runs.
      const withAdditive = (hook: () => undefined) => ({
        collections: [
          settledCollection({ afterRead: [hook] }),
          {
            slug: "hookauthors",
            tableName: "dc_hookauthors",
            fields: [{ name: "name", type: "text" }],
          },
        ],
      });
      const settleBoth = (): void => {
        introspectSpy.mockResolvedValue(
          buildSnapshot([
            {
              name: TABLE,
              columns: [
                ...reservedColumns(TABLE),
                { name: "body", type: "text", nullable: true },
              ],
            },
            {
              name: "dc_hookauthors",
              columns: reservedColumns("dc_hookauthors"),
            },
          ])
        );
      };

      settleBoth();
      loadConfigSpy.mockResolvedValue({ config: withAdditive(original) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      // The control: a healthy reload of the SAME shape installs the handler,
      // so the assertion below is about the reported failure rather than about
      // this path never publishing at all.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      settleBoth();
      loadConfigSpy.mockResolvedValue({ config: withAdditive(edited) });
      await reloadNextlyConfig({
        resolver: buildResolver({
          collectionSyncResult: {
            created: [],
            updated: [],
            unchanged: [],
            errors: [{ slug: SLUG, error: "write failed" }],
          },
        }),
      });

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(original).toHaveBeenCalledTimes(1);
      expect(edited).not.toHaveBeenCalled();
    });

    it("holds hooks back when a metadata-only sync fails", async () => {
      // The no-DDL path has its own sync, and it keeps the prior snapshot for
      // whatever it could not persist -- so those entities still validate and
      // serialize against the old field tree, exactly as on the post-DDL path.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const fields = [{ name: "body", type: "text" }];
      const noDiff = (hook: () => undefined) => ({
        collections: [
          {
            slug: "posts",
            tableName: "dc_posts",
            fields,
            hooks: { afterRead: [hook] },
          },
        ],
      });
      introspectSpy.mockResolvedValue({
        tables: [
          buildDesiredTableFromFields("dc_posts", fields, "sqlite", {
            builtBy: "codeFirst" as const,
            hasStatus: false,
            localized: false,
          }),
        ],
      } as NextlySchemaSnapshot);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({ config: noDiff(original) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", "posts")).toBe(1);

      pipelineApplySpy.mockClear();
      loadConfigSpy.mockResolvedValue({ config: noDiff(edited) });
      await reloadNextlyConfig({
        resolver: buildResolver({ failCollectionMetaSync: true }),
      });
      // The control that this is the no-DDL branch and not the apply one.
      expect(pipelineApplySpy).not.toHaveBeenCalled();

      await registry.execute("afterRead", {
        collection: "posts",
        operation: "read",
        data: {},
        context: {},
      });
      expect(original).toHaveBeenCalledTimes(1);
      expect(edited).not.toHaveBeenCalled();
    });

    it("holds hooks back when the component tree fails to sync", async () => {
      // A component's field tree is shared: the mutation services read it when
      // validating and serializing any entity that references the component, so
      // a failed component sync leaves every scope reading a stale tree, not
      // just the collections that declare one.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      // The component sync is skipped outright when the config declares no
      // field groups, so a config that declares one is what puts this
      // dimension in play at all.
      const withComponent = (hook: () => undefined) => ({
        collections: [settledCollection({ afterRead: [hook] })],
        fieldGroups: [
          { slug: "hero", fields: [{ name: "headline", type: "text" }] },
        ],
      });
      const settleBoth = (): void => {
        introspectSpy.mockResolvedValue(
          buildSnapshot([
            {
              name: TABLE,
              columns: [
                ...reservedColumns(TABLE),
                { name: "body", type: "text", nullable: true },
              ],
            },
            {
              name: "comp_hero",
              columns: [
                ...reservedColumns("comp_hero"),
                { name: "headline", type: "text", nullable: true },
              ],
            },
          ])
        );
      };

      settleBoth();
      loadConfigSpy.mockResolvedValue({ config: withComponent(original) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      // The control: the same config with a healthy component sync installs
      // the handler, so the assertion below is about the sync failure.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      settleBoth();
      loadConfigSpy.mockResolvedValue({ config: withComponent(edited) });
      await reloadNextlyConfig({
        resolver: buildResolver({ failComponentSync: true }),
      });

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(original).toHaveBeenCalledTimes(1);
      expect(edited).not.toHaveBeenCalled();
    });

    it("holds an APPLIED collection's hooks back when another's diff is refused", async () => {
      // The batch succeeds for one collection while another's diff is refused.
      // The applied collection reaches the post-DDL commit with a non-empty
      // deferred set, and its edited handler is still withheld: the reload
      // applied part of a boot, so the runtime it would run against is only
      // partly the one the config describes.
      const registry = getHookRegistry();
      const original = vi.fn(() => undefined);
      const edited = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      // `dc_refused` has a live column allowing no value that the config makes
      // required: a NOT NULL addition the gate refuses rather than applies.
      const refusedCollection = {
        slug: "refused",
        tableName: "dc_refused",
        fields: [{ name: "active", type: "text", required: true }],
      };
      // The edited collection gains a column, so its own diff is additive and
      // DOES apply -- without that this reload would never reach the post-DDL
      // commit and the deferred set would not be the thing under test.
      const appliedCollection = (hook: () => undefined) => ({
        slug: SLUG,
        tableName: TABLE,
        fields: [
          { name: "body", type: "text" },
          { name: "summary", type: "text" },
        ],
        hooks: { afterRead: [hook] },
      });
      const settleBothTables = (): void => {
        introspectSpy.mockResolvedValue(
          buildSnapshot([
            {
              name: TABLE,
              columns: [
                ...reservedColumns(TABLE),
                { name: "body", type: "text", nullable: true },
              ],
            },
            {
              name: "dc_refused",
              columns: [
                ...reservedColumns("dc_refused"),
                { name: "active", type: "text", nullable: true },
              ],
            },
          ])
        );
      };

      // The control installs the handler through the same applying reload,
      // without the refusal in the config, so the difference between the two
      // reloads is the deferred set and nothing else.
      settleBothTables();
      pipelineApplySpy.mockClear();
      loadConfigSpy.mockResolvedValue({
        config: { collections: [appliedCollection(original)] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      settleBothTables();
      pipelineApplySpy.mockClear();
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [appliedCollection(edited), refusedCollection],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      // The control that this reload reached the post-DDL commit rather than
      // bailing on the deferred branch, which withholds for its own reason.
      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(original).toHaveBeenCalledTimes(1);
      expect(edited).not.toHaveBeenCalled();
    });

    it("keeps the newly loaded field types when it withholds after a successful apply", async () => {
      // Withholding hooks and rolling back the plugin field-type registry are
      // separate decisions, and this branch is inside a successful apply: the
      // DDL and the runtime schema caches were generated FROM the field types
      // this reload loaded. Putting the previous ones back would leave
      // validation and storage transforms running definitions the landed
      // schema no longer matches.
      const registry = getHookRegistry();
      const edited = vi.fn(() => undefined);
      const { registerFieldType, clearFieldTypes, getFieldType } = await import(
        "../../domains/schema/field-types/field-type-registry"
      );
      const { reloadNextlyConfig } = await import("../reload-config");

      clearFieldTypes();
      registerFieldType({
        type: "legacy-rating",
        storage: "number",
        component: "plugin/legacy-rating",
      });

      const refusedCollection = {
        slug: "refused",
        tableName: "dc_refused",
        fields: [{ name: "active", type: "text", required: true }],
      };
      const appliedCollection = {
        slug: SLUG,
        tableName: TABLE,
        fields: [
          { name: "body", type: "text" },
          { name: "summary", type: "text" },
        ],
        hooks: { afterRead: [edited] },
      };
      introspectSpy.mockResolvedValue(
        buildSnapshot([
          {
            name: TABLE,
            columns: [
              ...reservedColumns(TABLE),
              { name: "body", type: "text", nullable: true },
            ],
          },
          {
            name: "dc_refused",
            columns: [
              ...reservedColumns("dc_refused"),
              { name: "active", type: "text", nullable: true },
            ],
          },
        ])
      );

      // The real `loadConfig` clears and repopulates the process-global
      // field-type registry as it reads the new config, so the mock has to do
      // the same or a rollback would have nothing observable to undo.
      loadConfigSpy.mockImplementation(async () => {
        clearFieldTypes();
        registerFieldType({
          type: "fresh-rating",
          storage: "number",
          component: "plugin/fresh-rating",
        });
        return {
          config: { collections: [appliedCollection, refusedCollection] },
        };
      });

      pipelineApplySpy.mockClear();
      await reloadNextlyConfig({ resolver: buildResolver() });

      // Controls: the apply ran (so this is the post-DDL branch) and the gate
      // withheld (so this is the withholding side of it).
      expect(pipelineApplySpy).toHaveBeenCalledTimes(1);
      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);

      expect(getFieldType("fresh-rating")).toBeDefined();
      expect(getFieldType("legacy-rating")).toBeUndefined();

      clearFieldTypes();
    });

    it("does not half-enable a plugin that never initialized", async () => {
      // `init` does not re-run on a config reload, so flipping `enabled: false`
      // to true produces a plugin the config calls enabled and the process
      // never started -- no services, no subscriptions. Installing the hooks
      // its collections declare would put handlers live that depend on both.
      const registry = getHookRegistry();
      const fromPlugin = vi.fn(() => undefined);
      setInitializedPlugins([]);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "late-plugin",
              enabled: true,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [fromPlugin] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(0);
    });

    it("registers a plugin's entities once it HAS initialized", async () => {
      // The mirror. Without it, a filter that excluded every plugin-contributed
      // entity would look correct.
      const registry = getHookRegistry();
      setInitializedPlugins(["late-plugin"]);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [
            {
              name: "late-plugin",
              enabled: true,
              contributes: { collections: [{ slug: SLUG }] },
            },
          ],
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
    });

    it("suspends a disabled plugin that has not registered anything yet", async () => {
      // A plugin can register lazily -- from a route, an event handler, a timer
      // -- so at reconciliation time it may hold no registrations at all. A
      // suspension set built only from what the registry currently holds cannot
      // name it, and its later handler would run despite `enabled: false`.
      const registry = getHookRegistry();
      setInitializedPlugins(["lazy-plugin"]);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          plugins: [{ name: "lazy-plugin", enabled: false }],
          collections: [settledCollection()],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      // Registered only AFTER the reload decided who was suspended.
      const late = vi.fn(() => undefined);
      const ctx = createPluginContext(stubServices, registry, {
        name: "lazy-plugin",
        version: "1.0.0",
        nextly: "*",
      });
      ctx.hooks.on("afterRead", SLUG, late);

      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(late).not.toHaveBeenCalled();
      // Registered, not deleted -- re-enabling brings it back.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
    });

    it("stops listing and running a turned-off plugin's AI tasks, and lists them again when it is on", async () => {
      // Its AI tasks follow its hooks: kept, not listed or run, while the
      // reloaded config has it off or deleted, and back once it is on again.
      setInitializedPlugins(["task-plugin"]);
      recordStartedAITasks(
        collectAITasks([
          {
            name: "task-plugin",
            version: "1.0.0",
            nextly: "*",
            contributes: {
              aiTasks: [
                {
                  name: "alt-text",
                  version: 1,
                  title: "Alt text",
                  description: "Describes an image.",
                  input: z.object({}),
                  output: z.object({ alt: z.string() }),
                  role: "vision",
                  instructions: "Describe it.",
                  resultGoesTo: "caller",
                },
              ],
            },
          },
        ]),
        ["task-plugin"]
      );
      const listed = () =>
        recordedAITasks().map(task => `${task.owner}/${task.name}`);
      const { reloadNextlyConfig } = await import("../reload-config");
      try {
        for (const [plugins, expected] of [
          [[{ name: "task-plugin", enabled: false }], []],
          [[{ name: "task-plugin", enabled: true }], ["task-plugin/alt-text"]],
          // Deleted from the config outright, not only switched off.
          [[], []],
        ] as const) {
          loadConfigSpy.mockResolvedValue({
            config: {
              plugins: [...plugins],
              collections: [settledCollection()],
            },
          });
          await reloadNextlyConfig({ resolver: buildResolver() });
          expect(listed()).toEqual(expected);
        }
      } finally {
        forgetAITaskRegistry();
      }
    });

    it("has exactly the landing points its paths need", () => {
      // A count rather than a proof. The scan this replaces looked for a
      // resolution in the lines before each early return, and passed while the
      // no-DDL landing had none -- it was reading an `undoOptimisticReloadWork()` that
      // belonged to the sibling branch. Line proximity cannot tell those apart,
      // so the paths are covered by the behaviour tests above instead and this
      // only stops a fourth landing appearing unnoticed.
      const source = readFileSync(
        new URL("../reload-config.ts", import.meta.url),
        "utf8"
      );
      // Awaited at each landing: it brings review state into line with the workflows it lands.
      const commits = source.match(/^\s*(?:await\s+)?commitReload\(/gm) ?? [];
      // A start's reload with every entity unchanged since the last start,
      // empty targets, the no-DDL branch, and after a successful apply. Two
      // branches deliberately publish nothing: the post-apply localization
      // failure returns before the runtime-schema refresh, and the no-DDL
      // deferred branch skips the metadata sync for every entity.
      expect(commits).toHaveLength(4);
    });

    it("keeps a late app hook behind the config's, across a reload", async () => {
      // Registration order is FIFO and the owners interleave: plugins during
      // init, the config right after, and an app whenever the module holding
      // its `registerHook` call is evaluated -- which can be later than both.
      // Clearing the config's entries and appending the replacements would put
      // the app's handler in front of them, so an unrelated config save would
      // silently reorder a transforming chain.
      const registry = getHookRegistry();
      const order: string[] = [];
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            settledCollection({ afterRead: [() => void order.push("config")] }),
          ],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      registry.register("afterRead", SLUG, () => void order.push("app"));
      expect(registry.getHookCount("afterRead", SLUG)).toBe(2);

      // A second save, editing the config hook but not the app one.
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            settledCollection({
              afterRead: [() => void order.push("config2")],
            }),
          ],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      order.length = 0;
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(order).toEqual(["config2", "app"]);
    });

    it("stops a disabled plugin's own registrations, and resumes them", async () => {
      // Its declarations are handled by leaving them out of the rebuild, but a
      // `ctx.hooks.on` registration cannot be: `init` does not re-run on a
      // config reload, so removing it would leave re-enabling the plugin short
      // of its handler until a restart. Suspended instead, and resumed by a
      // later config that no longer disables it.
      const registry = getHookRegistry();
      const fromPlugin = vi.fn(() => undefined);
      const ctx = createPluginContext(stubServices, registry, PLUGIN);
      ctx.hooks.on("afterRead", SLUG, fromPlugin);
      const { reloadNextlyConfig } = await import("../reload-config");

      const configWith = (enabled: boolean) => ({
        plugins: [{ name: PLUGIN.name, enabled, contributes: {} }],
        collections: [settledCollection()],
      });
      const read = async () =>
        registry.execute("afterRead", {
          collection: SLUG,
          operation: "read",
          data: {},
          context: {},
        });

      loadConfigSpy.mockResolvedValue({ config: configWith(true) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      await read();
      // The control: it runs while the plugin is enabled, so "not called"
      // below cannot be a handler that never worked.
      expect(fromPlugin).toHaveBeenCalledTimes(1);

      loadConfigSpy.mockResolvedValue({ config: configWith(false) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      fromPlugin.mockClear();
      await read();
      expect(fromPlugin).not.toHaveBeenCalled();
      // Still registered, not deleted -- which is what makes the next step
      // possible without a restart.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({ config: configWith(true) });
      await reloadNextlyConfig({ resolver: buildResolver() });
      await read();
      expect(fromPlugin).toHaveBeenCalledTimes(1);
    });

    it("does not publish the new hook before the schema lands", async () => {
      // Peer requests keep being served from the cached instance while a reload
      // is in flight, so a handler published ahead of the DDL can run against
      // the old table. The staged work is committed only once the apply has
      // reported success, so anything observing the registry mid-reload sees
      // the previous handler.
      const registry = getHookRegistry();
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [settledCollection({ afterRead: [() => undefined] })],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      // Observed from inside the apply, which is the window a peer request
      // would be served in.
      let duringApply = -1;
      pipelineApplySpy.mockImplementation(() => {
        duringApply = registry.getHookCount("afterRead", SLUG);
        return Promise.resolve({
          success: true,
          statementsExecuted: 1,
          renamesApplied: 0,
        });
      });
      introspectSpy.mockResolvedValue(
        liveSnapshot(TABLE, reservedColumns(TABLE))
      );
      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [
            settledCollection({
              afterRead: [() => undefined, () => undefined],
            }),
          ],
        },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });

      // One during the apply -- still the previous config's -- and two after.
      expect(duringApply).toBe(1);
      expect(registry.getHookCount("afterRead", SLUG)).toBe(2);
    });

    it("puts the previous hooks back when the reload is abandoned", async () => {
      // A save carrying BOTH a hook edit and a schema change that is then
      // refused must leave the previous handlers in place: the database still
      // has the previous schema, and a handler written against a field the
      // refused edit renamed would read something that is not there. The work
      // is staged rather than applied up front, so an abandoned reload simply
      // never commits it. Here DI hands back no adapter, one of those paths.
      const registry = getHookRegistry();
      const landed = vi.fn(() => undefined);
      const abandoned = vi.fn(() => undefined);
      const { reloadNextlyConfig } = await import("../reload-config");

      loadConfigSpy.mockResolvedValue({
        config: { collections: [settledCollection({ afterRead: [landed] })] },
      });
      await reloadNextlyConfig({ resolver: buildResolver() });
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);

      loadConfigSpy.mockResolvedValue({
        config: {
          collections: [settledCollection({ afterRead: [abandoned] })],
        },
      });
      await reloadNextlyConfig({
        resolver: buildResolver({ withAdapter: false }),
      });

      // Still one, and still the one from the reload that landed.
      expect(registry.getHookCount("afterRead", SLUG)).toBe(1);
      await registry.execute("afterRead", {
        collection: SLUG,
        operation: "read",
        data: {},
        context: {},
      });
      expect(landed).toHaveBeenCalledTimes(1);
      expect(abandoned).not.toHaveBeenCalled();
    });
  });
});
