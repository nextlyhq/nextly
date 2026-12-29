/**
 * Single Registry Service
 *
 * Unified registry for managing both code-first and UI-created Singles.
 * Central point for registering, updating, syncing, and inspecting
 * Single metadata (not data — data lives in `single_{slug}` tables).
 *
 * Extends {@link BaseRegistryService} for shared CRUD, migration
 * tracking, and utility patterns. Single-specific responsibilities:
 *
 * - Code-first sync with schema hash change detection
 * - Source locking (code-first Singles are read-only from the UI)
 * - Force-required delete (Singles are meant to persist)
 * - Permission seeding via PermissionSeedService
 * - Transaction-scoped registration for atomic multi-step flows
 *
 * Key differences from CollectionRegistryService and FieldGroupRegistryService:
 * - Singles use a singular `label` string (no plural form)
 * - Singles use `single_` table prefix instead of `dc_` or `comp_`
 * - Delete requires `force: true` (Singles should persist)
 * - Access rules only support `read` and `update` (no `create`/`delete`)
 * - Source includes `"built-in"` alongside `"code"` and `"ui"`
 *
 * @module domains/singles/services/single-registry-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { ownIdentityFieldNames } from "../../../collections/config/declared-config";
import { toDbError } from "../../../database/errors";
// PR 4 migration: ServiceError throws replaced with NextlyError per spec
// §13.8 — public messages stay generic ("Resource already exists.", etc.)
// while identifiers (slug, source, conflicting names) move into logContext.
import type { PermissionSeedService } from "../../../domains/auth/services/permission-seed-service";
import { NextlyError } from "../../../errors";
import type {
  DynamicSingleInsert,
  DynamicSingleRecord,
  SingleMigrationStatus,
  SingleSource,
} from "../../../schemas/dynamic-singles/types";
import { assertGlobalResourceSlugAvailable } from "../../../services/lib/resource-slug-guard";
import {
  BaseRegistryService,
  type BaseListOptions,
  type BaseListResult,
} from "../../../shared/base-registry-service";
import { isDuplicate } from "../../../shared/lib/unique-violation";
import type { Logger } from "../../../shared/types";
import type { SingleConfig } from "../../../singles/config/types";
import {
  fieldSettingsChanged,
  withUnsaidKept,
  type RecordedWriteOptions,
} from "../../collections/services/collection-registry-service";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { judgedByRun } from "../../dynamic-collections/services/judged-by-run";
import {
  moveWebhookRecording,
  renameEntity,
} from "../../entity-rename/rename-entity";
import { flushContentChange } from "../../flush-content-change";
import { stopReleasesHolding } from "../../releases/early-stop";
import { declarationTakesRow } from "../../schema/migrate/plugin/declared-owner";
import {
  calculateSchemaHash,
  schemaHashesMatch,
} from "../../schema/services/schema-hash";
import { assertNoNewSiblingClashes } from "../../schema/sibling-fields";
import {
  type DeletedEntity,
  deleteEntityRegistryRow,
  entityTablesOn,
} from "../../versions/entity-teardown";
import { resolveVersionsConfig } from "../../versions/resolve-config";
import { storedWebhookRecording } from "../../webhooks/builder-webhooks";
import {
  clearWebhookRecording,
  setWebhookRecording,
} from "../../webhooks/recording-policy";
import { isConfigOwnedSource } from "../../webhooks/recording-provenance";

import { resolveSingleTableName } from "./resolve-single-table-name";

// ============================================================
// Types
// ============================================================

/**
 * Options for updating a Single from the registry.
 */
export interface UpdateSingleOptions {
  /**
   * Source making the update.
   * Used to enforce locking rules (code-first Singles can't be updated from UI).
   */
  source?: SingleSource;
}

/**
 * Options for deleting a Single.
 */
export interface DeleteSingleOptions {
  /**
   * Force deletion even for locked Singles.
   * Required because Singles should normally persist.
   * Use only for admin/CLI operations to clean up orphaned Singles.
   */
  force?: boolean;
}

/**
 * Input for registering a code-first Single during sync.
 */
export interface CodeFirstSingleConfig {
  /** Unique slug identifier */
  slug: string;

  /**
   * The row's origin: the app's own (`code`), or the plugin that contributed
   * it (`pluginEntitySources`). Required, so no road that syncs a Single
   * leaves it out and records a plugin's as the app's.
   */
  source: SingleSource;

  /** Display label */
  label: string;

  /** Field configurations */
  fields: DynamicSingleInsert["fields"];

  /** Optional description */
  description?: string;

  /** Optional table name (defaults to single_${slug}) */
  tableName?: string;

  /** Whether the Single has the Draft/Published status feature enabled. */
  status?: boolean;
  /** Whether single-level i18n is enabled (mirrors `status`). */
  localized?: boolean;

  /** Resolved content-versioning config (or null when unversioned). */
  versions?: DynamicSingleInsert["versions"];

  /** Cache-revalidation config (or null when the single sets none). */
  revalidate?: DynamicSingleInsert["revalidate"];

  /** Webhook recording policy (or null when the single records, the default). */
  webhooks?: DynamicSingleInsert["webhooks"];

  /** Admin UI configuration */
  admin?: DynamicSingleInsert["admin"];

  /** Path to the config file */
  configPath?: string;
}

/**
 * What {@link toCodeFirstSingleConfig} reads of a Single's config entry, typed
 * as the minimal shape rather than `SingleConfig` so a caller holding a
 * recorded declaration (not a live config) can project it the same way.
 */
export interface CodeFirstSingleSource {
  slug: string;
  label?: { singular?: string };
  fields: CodeFirstSingleConfig["fields"];
  description?: string;
  dbName?: string;
  admin?: CodeFirstSingleConfig["admin"];
  status?: boolean;
  localized?: boolean;
  versions?: Parameters<typeof resolveVersionsConfig>[0];
  revalidate?: CodeFirstSingleConfig["revalidate"];
  webhooks?: Parameters<typeof storedWebhookRecording>[0];
}

/**
 * The registry-sync payload for one code-first Single.
 *
 * The one projection from a config entry to the sync payload, so the start's
 * sync and `nextly migrate` derive a Single's row from its declaration the same
 * way and cannot rewrite each other's rows. Carries no config path: that is
 * where a row came from, which each caller states for itself.
 */
export function toCodeFirstSingleConfig(
  single: CodeFirstSingleSource,
  /** The Single's origin (`CodeFirstSingleConfig.source`). */
  source: SingleSource
): CodeFirstSingleConfig {
  return {
    slug: single.slug,
    source,
    // The declared label, else the slug title-cased word by word on `-`.
    label:
      single.label?.singular ??
      single.slug
        .split("-")
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" "),
    fields: single.fields,
    description: single.description,
    // The authored name as written: the registry resolves it to the physical
    // table through `resolveSingleTableName`.
    tableName: single.dbName,
    admin: single.admin,
    // Forward Draft/Published flag from code-first config so the sync
    // persists it to dynamic_singles.status.
    status: single.status === true,
    // Forward the i18n flag so a code-first single with localized:true
    // persists it to dynamic_singles.localized.
    localized: single.localized === true,
    // Resolve + forward the versioning config so it persists to
    // dynamic_singles.versions (status:true aliases to a versioned config).
    versions: resolveVersionsConfig(single.versions, single.status),
    // Forward the cache-revalidation config verbatim so it persists to
    // dynamic_singles.revalidate; the write path reads it to honor `disable`
    // and merge extra `tags`.
    revalidate: single.revalidate,
    // Mirror the recording opt-out onto the registry row (same reason as
    // collections).
    webhooks: storedWebhookRecording(single.webhooks),
  };
}

/**
 * The columns a Single's declaration gives a row it registers, before where
 * the row came from (source, lock, config path), which each caller adds. One
 * projection for the start's sync and `nextly migrate`'s writer.
 */
function declaredSingleRegistration(
  config: CodeFirstSingleConfig,
  schemaHash: string
): Omit<DynamicSingleInsert, "source" | "locked" | "configPath"> {
  return {
    slug: config.slug,
    label: config.label,
    // Route through the canonical resolver so registry and DDL paths
    // never disagree on the single's physical table name, even when
    // an explicit dbName/tableName is provided without the prefix.
    tableName: declaredSingleTable(config),
    description: config.description,
    fields: config.fields,
    admin: config.admin,
    // Forward Draft/Published flag so code-first Singles that opt
    // in actually write the column on first sync.
    status: config.status === true,
    // Forward the resolved versioning config on first sync.
    versions: config.versions,
    // Forward the cache-revalidation config on first sync.
    revalidate: config.revalidate,
    // Forward the webhook recording policy on first sync.
    webhooks: config.webhooks,
    localized: config.localized === true,
    schemaHash,
  };
}

/**
 * The columns a Single's declaration rewrites on a schema change: its fields,
 * the switches that change how its document is read, and its metadata. Where
 * the row came from is the caller's to add, or to leave.
 */
function declaredSingleRow(
  config: CodeFirstSingleConfig,
  schemaHash: string
): Partial<DynamicSingleInsert> {
  return {
    // Explicit null where the config no longer declares a description or an
    // admin block (see `declaredSingleMetadata`): `updateSingle` reads
    // `undefined` as "leave unchanged", so a config that dropped either while
    // ALSO changing a field selects this write and would strand the old value.
    ...declaredSingleMetadata(config),
    fields: config.fields,
    schemaHash,
    status: config.status === true,
    versions: config.versions,
    // Send explicit null (not undefined) when the config removed
    // `revalidate`, so updateSingle actually clears the column instead
    // of leaving the stale config persisted.
    revalidate: config.revalidate ?? null,
    // Send explicit null (not undefined) when the config removed
    // `webhooks`, so updateSingle actually clears the column instead
    // of leaving a stale opt-out suppressing the outbox.
    webhooks: config.webhooks ?? null,
    localized: config.localized === true,
    tableName: declaredSingleTable(config),
  };
}

/**
 * The physical table a Single's declaration names, through the canonical
 * resolver, so the registry and the DDL never disagree on it, even where an
 * explicit `dbName` is given without its prefix.
 */
function declaredSingleTable(config: CodeFirstSingleConfig): string {
  return resolveSingleTableName({
    slug: config.slug,
    dbName: config.tableName,
  });
}

/** The columns a metadata-only change rewrites: label, description and admin options. */
function declaredSingleMetadata(
  config: CodeFirstSingleConfig
): Partial<DynamicSingleInsert> {
  return {
    label: config.label,
    // Explicit null where the config no longer declares one, so
    // `updateSingle` clears the column instead of reading `undefined`
    // as "leave unchanged" and stranding a value the config has dropped.
    description: config.description ?? null,
    admin: config.admin ?? null,
  };
}

/**
 * What a code-first sync does with one Single (`codeFirstSyncStep`), with the
 * record it acts on when the registry holds one and the schema hash it records.
 */
type CodeFirstSingleStep = { schemaHash: string } & (
  | { step: "create" }
  | {
      step: "update" | "metadata" | "unchanged";
      existing: DynamicSingleRecord;
    }
);

/**
 * Result of syncing code-first Singles.
 */
export interface SyncSingleResult {
  /** Slugs of newly created Singles */
  created: string[];

  /** Slugs of Singles that were updated (schema changed) */
  updated: string[];

  /** Slugs of Singles that were unchanged */
  unchanged: string[];

  /** Errors encountered during sync */
  errors: Array<{ slug: string; error: string }>;
}

/**
 * Options for listing Singles.
 */
export interface ListSinglesOptions extends BaseListOptions {
  source?: SingleSource;
  migrationStatus?: SingleMigrationStatus;
}

/**
 * Result of listing Singles with pagination info.
 */
export type ListSinglesResult = BaseListResult<DynamicSingleRecord>;

// ============================================================
// Change Detection
// ============================================================

/**
 * Whether the Single's own naming differs from the stored row.
 *
 * The admin block is asked about separately, by the inherited
 * `adminConfigChanged`, so that one comparison stays shared with the collection
 * registry rather than being written a second time here.
 *
 * `?? null` on both sides because a column with no value arrives as `null`
 * while a config that declares none has `undefined`, and the two mean the same
 * thing: comparing them directly would report a change on every boot.
 */
function metadataSyncNeeded(
  config: CodeFirstSingleConfig,
  existing: DynamicSingleRecord
): boolean {
  return (
    config.label !== existing.label ||
    (config.description ?? null) !== (existing.description ?? null)
  );
}

/**
 * What removing a Single's registry row found: how many rows went (none where
 * it was already gone), and the cached reads to expire once that commits, by
 * the setting the row held.
 */
export interface UnregisteredSingleRow {
  removed: number;
  expire: DeletedEntity["expire"];
}

// ============================================================
// Service Implementation
// ============================================================

/**
 * Single Registry Service
 *
 * Manages the `dynamic_singles` metadata table for both code-first
 * and UI-created Singles. Provides schema hash-based change detection
 * for code-first Single syncing.
 */
export class SingleRegistryService extends BaseRegistryService<
  DynamicSingleRecord,
  SingleMigrationStatus
> {
  // Every read of one looks its registry row up, so it comes from the registry row cache.
  protected override readonly readsRowsFromCache = true;

  protected readonly registryTableName = "dynamic_singles";
  protected readonly resourceType = "Single";
  protected readonly tableNamePrefix = "single_";

  /** Optional PermissionSeedService for auto-permission management. */
  private permissionSeedService?: PermissionSeedService;

  /**
   * Live code-first Single configs, kept for their field `defaultValue`s. A
   * `defaultValue` is a function, which is dropped when field metadata is
   * JSON-serialized to `dynamic_singles.fields`, so the default resolution on a
   * first-read auto-create reads defaults from here instead of the serialized
   * (function-less) registry row. Undefined for UI-created Singles. Set only
   * AFTER a successful metadata sync (boot and HMR reload) via
   * {@link setCodeFirstSingles}, never eagerly — otherwise new live fields could
   * pair with stale serialized metadata for a single whose sync failed.
   */
  private codeFirstSingles?: SingleConfig[];

  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * Update the live code-first config snapshot after a metadata sync. Pass
   * `keepPriorFor` (the slugs whose sync FAILED) to retain their previous
   * snapshot entry instead of the new config: a failed single's serialized
   * metadata did not advance, so exposing its new fields would mis-encode a
   * default against the old type. A failed single with no prior entry is
   * dropped (it falls back to the serialized fields).
   */
  setCodeFirstSingles(
    singles: SingleConfig[],
    options?: { keepPriorFor?: ReadonlySet<string> }
  ): void {
    const keepPrior = options?.keepPriorFor;
    if (!keepPrior || keepPrior.size === 0) {
      this.codeFirstSingles = singles;
      return;
    }
    const priorBySlug = new Map(
      (this.codeFirstSingles ?? []).map(single => [single.slug, single])
    );
    this.codeFirstSingles = singles
      .map(single =>
        keepPrior.has(single.slug) ? priorBySlug.get(single.slug) : single
      )
      .filter((single): single is SingleConfig => single !== undefined);
  }

  /**
   * Drop snapshot entries whose slug is not in `presentSlugs`, leaving the
   * surviving entries untouched. Used on a config reload to evict a removed
   * Single's live defaults BEFORE any later `setCodeFirstSingles` call — so a
   * reload that aborts (introspection failure, deferred schema, apply failure)
   * after a Single was removed cannot leave its stale function defaults runnable
   * against the removed-but-still-readable registry row. Remove-only: it never
   * updates a surviving entry, so it cannot pair new live fields with stale
   * serialized metadata the way an eager replace could.
   */
  pruneCodeFirstSingles(presentSlugs: ReadonlySet<string>): void {
    if (!this.codeFirstSingles) return;
    this.codeFirstSingles = this.codeFirstSingles.filter(single =>
      presentSlugs.has(single.slug)
    );
  }

  /**
   * The live code-first field definitions for a Single (with `defaultValue`
   * functions intact), or undefined for a UI-created Single. Callers resolving
   * declared defaults use these instead of the serialized `dynamic_singles.fields`.
   */
  getCodeFirstFields(slug: string): SingleConfig["fields"] | undefined {
    return this.codeFirstSingles?.find(single => single.slug === slug)?.fields;
  }

  /**
   * Which of `title` and `slug` the Single's author declared as fields of their own
   * (`ownIdentityFieldNames`), from its live code-first definition. None for a Schema Builder
   * Single, whose identity is always Nextly's. The schema reads hand it to the admin, which pins
   * only the others to the Single's label and slug.
   */
  getOwnIdentityFields(slug: string): Array<"title" | "slug"> {
    return ownIdentityFieldNames(this.getCodeFirstFields(slug));
  }

  protected getSearchColumns(): string[] {
    return ["slug", "label"];
  }

  /**
   * Set the PermissionSeedService for auto-seeding permissions on single changes.
   * Called from DI registration after both services are constructed.
   */
  setPermissionSeedService(service: PermissionSeedService): void {
    this.permissionSeedService = service;
  }

  // ============================================================
  // Public API — Delegates to BaseRegistryService
  // ============================================================

  async getSingleBySlug(
    slug: string,
    // Optional transaction-bound executor so the lookup runs on the caller's
    // transaction connection instead of taking a second pooled one.
    executor?: unknown
  ): Promise<DynamicSingleRecord | null> {
    return this.getRecordBySlug(slug, executor);
  }

  async getSingle(slug: string): Promise<DynamicSingleRecord> {
    return this.getRecordOrThrow(slug);
  }

  /**
   * The Single's registry row as stored, past the registry row cache; null if it is missing. For
   * a schema save, which checks the stored schema version and advances it.
   */
  async getSingleForWrite(slug: string): Promise<DynamicSingleRecord | null> {
    return this.findRecordForWrite(slug);
  }

  /**
   * Every Single's slug and label, read without the rest of its record: what
   * a screen naming every Single needs.
   */
  async getAllLabels(
    options: { forWrite?: boolean } = {}
  ): Promise<Array<Pick<DynamicSingleRecord, "slug" | "label">>> {
    const records = await this.getAllRecordsWithColumns(["label"], options);
    return records.map(({ slug, label }) => ({ slug, label }));
  }

  /**
   * Every Single's slug and `revalidate` setting, read without the rest of its record: what a
   * change that busts every Single's cached reads at once needs.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getAllRevalidateConfigs(): Promise<
    Array<Pick<DynamicSingleRecord, "slug" | "revalidate">>
  > {
    const records = await this.getAllRecordsWithColumns(["revalidate"]);
    return records.map(({ slug, revalidate }) => ({ slug, revalidate }));
  }

  async getAllSingles(
    options?: ListSinglesOptions
  ): Promise<DynamicSingleRecord[]> {
    return this.getAllRecords(options);
  }

  /**
   * Every Single, oldest first, from the registry cache outside a transaction
   * (`getAllRecordsForRead`): for a read that decides no write, such as a
   * screen or a widget listing the Singles. A write decides from
   * `getAllSingles`, which reads them as stored.
   */
  // Reached only through the DI container, which the dead-code gate cannot trace.
  // fallow-ignore-next-line unused-class-member
  async getAllSinglesForRead(): Promise<DynamicSingleRecord[]> {
    return this.getAllRecordsForRead();
  }

  async listSingles(options?: ListSinglesOptions): Promise<ListSinglesResult> {
    return this.listRecords(options);
  }

  async isLocked(slug: string): Promise<boolean> {
    return this.checkIsLocked(slug);
  }

  async updateMigrationStatus(
    slug: string,
    status: SingleMigrationStatus,
    migrationId?: string
  ): Promise<void> {
    return this.updateRecordMigrationStatus(slug, status, migrationId);
  }

  async updateMigrationStatusWithVerification(
    slug: string,
    tableName: string
  ): Promise<{ verified: boolean; status: SingleMigrationStatus }> {
    return this.updateMigrationStatusWithTableVerification(slug, tableName);
  }

  async getPendingMigrations(): Promise<DynamicSingleRecord[]> {
    return this.getRecordsWithPendingMigrations();
  }

  // ============================================================
  // Single-Specific: Registration
  // ============================================================

  /**
   * Register a new Single in the registry.
   *
   * @throws NextlyError(DUPLICATE) if a Single with the same slug already exists.
   * @throws NextlyError(DATABASE_ERROR) on insert failure.
   */
  async registerSingle(
    data: DynamicSingleInsert,
    options: {
      /**
       * `false` leaves the Single's permissions to a seeding the caller knows
       * follows, as a start's does (`syncCodeFirstSingles`).
       */
      seedPermissions?: boolean;
      /**
       * Runs the row's write, for a caller that writes it in a transaction of
       * its own (a Builder save, with the stored schema version beside it).
       * The permissions are seeded after it returns, outside that
       * transaction: their writes take connections of their own.
       */
      writeRow?: (
        write: () => Promise<DynamicSingleRecord>
      ) => Promise<DynamicSingleRecord>;
    } = {}
  ): Promise<DynamicSingleRecord> {
    const write = () => this.insertSingle(data);
    const record = await (options.writeRow ? options.writeRow(write) : write());
    // Seeded after the row is written; `seedPermissionsForSingle` logs and
    // swallows its own failures, so a seeding error never fails registration.
    if (options.seedPermissions !== false) {
      await this.seedPermissionsForSingle(data.slug);
    }
    return record;
  }

  /**
   * Write a new Single's registry row, and nothing else: `registerSingle`
   * without its permission seeding, for a writer whose job is the row alone
   * (`writeRecordedSingle`), permissions being another writer's.
   */
  private async insertSingle(
    data: DynamicSingleInsert
  ): Promise<DynamicSingleRecord> {
    this.logger.debug("Registering Single", { slug: data.slug });

    await assertGlobalResourceSlugAvailable(this.adapter, data.slug);

    const existing = await this.findRecordForWrite(data.slug);
    if (existing) {
      // §13.8: generic "Resource already exists." — slug stays in logContext
      // for operator visibility but never on the wire.
      throw NextlyError.duplicate({
        logContext: { reason: "single-slug-conflict", slug: data.slug },
      });
    }

    const fieldsJson = JSON.stringify(data.fields);
    const schemaHash = data.schemaHash ?? this.computeSimpleHash(fieldsJson);
    const record = this.buildInsertRecord(data, fieldsJson, schemaHash);

    try {
      // With the stored schema version's count (`writeRegistry`).
      const result = await this.writeRegistry(() =>
        this.adapter.insert<DynamicSingleRecord>(
          this.registryTableName,
          record,
          { returning: "*" }
        )
      );
      // The cached registry row is now out of date.
      clearRegistryRowCache();

      this.publishRegisteredRecording(data);

      this.logger.info("Single registered", {
        slug: data.slug,
        source: data.source,
      });

      return this.deserializeRecord(result);
    } catch (error) {
      // Spec §8.2 — DB errors map to NextlyError via fromDatabaseError; this
      // produces a generic public message and rich logContext (dbKind/dbCode).
      // Normalise raw driver errors first so the kind is preserved.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Register a Single within a transaction.
   */
  async registerSingleInTransaction(
    tx: TransactionContext,
    data: DynamicSingleInsert
  ): Promise<DynamicSingleRecord> {
    await assertGlobalResourceSlugAvailable(this.adapter, data.slug);

    const existing = await tx.selectOne<DynamicSingleRecord>(
      this.registryTableName,
      {
        where: this.whereEq("slug", data.slug),
      }
    );

    if (existing) {
      // §13.8: same as registerSingle — slug only in logContext.
      throw NextlyError.duplicate({
        logContext: { reason: "single-slug-conflict", slug: data.slug },
      });
    }

    const fieldsJson = JSON.stringify(data.fields);
    const record = this.buildInsertRecord(
      data,
      fieldsJson,
      data.schemaHash ?? this.computeSimpleHash(fieldsJson)
    );

    const result = await tx.insert<DynamicSingleRecord>(
      this.registryTableName,
      record,
      { returning: "*" }
    );
    // The stored schema version's count moves in the caller's transaction.
    await this.countWriteOn(tx);
    // The cached registry row is now out of date.
    clearRegistryRowCache();

    this.publishRegisteredRecording(data);

    return this.deserializeRecord(result);
  }

  /**
   * Publish a newly registered Single's recording decision into the live
   * policy. Shared by both registration paths so a Single created inside a
   * caller's transaction is not left recording until the next restart.
   *
   * Code-first Singles are skipped: their config is the source of truth and the
   * config publisher has already applied it. On the transactional path this runs
   * before the caller's transaction commits, which is safe in both directions —
   * a rolled-back Single has no rows to record, and the next boot republishes
   * from whatever the registry actually contains.
   */
  private publishRegisteredRecording(data: DynamicSingleInsert): void {
    if (isConfigOwnedSource(data.source)) return;
    setWebhookRecording(
      "single",
      data.slug,
      data.webhooks?.record !== false,
      "db"
    );
  }

  // ============================================================
  // Single-Specific: Update
  // ============================================================

  /**
   * Update a Single's metadata.
   *
   * A `slug` in `data` that differs from the current one renames the Single:
   * the row and everything keyed by its slug move together (see
   * `moveEntitySlug`). Its table keeps its name.
   *
   * @throws NextlyError(NOT_FOUND) when no Single matches the slug.
   * @throws NextlyError(CONFLICT) when a rename's new slug still holds the
   *   history of an earlier Single.
   * @throws NextlyError(FORBIDDEN) when the Single is locked and the source is neither "code" nor a plugin's.
   */
  async updateSingle(
    slug: string,
    data: Partial<DynamicSingleInsert>,
    options?: UpdateSingleOptions
  ): Promise<DynamicSingleRecord> {
    this.logger.debug("Updating Single", { slug });

    const existing = await this.getRecordForWrite(slug);
    // Every road that rewrites a Single's fields reaches this write, the schema endpoint's among
    // them, so the sibling rule is asked here too, before the row changes: only a pair of sibling
    // fields this update creates is refused, and one the Single already holds keeps working.
    if (data.fields !== undefined) {
      assertNoNewSiblingClashes(
        { kind: "single", slug },
        data.fields,
        existing.fields ?? [],
        // The configuration's and plugins' sync writes `define*` output, with its added system fields;
        // every other caller writes fields as it was sent.
        isConfigOwnedSource(options?.source) ? { definedInCode: "single" } : {}
      );
    }

    const targetSlug = data.slug ?? slug;
    await assertGlobalResourceSlugAvailable(this.adapter, targetSlug, {
      currentResourceType: "single",
      currentResourceId: existing.id,
    });

    if (existing.locked && !isConfigOwnedSource(options?.source)) {
      // Defined in code: the caller is told so, which is a fact about the
      // thing and not about their permissions; slug and source go to the log.
      throw NextlyError.definedInCode({
        thing: "Single",
        change: "change",
        logContext: {
          reason: "single-locked",
          slug,
          source: options?.source ?? "UI",
        },
      });
    }

    const updateData: Record<string, unknown> = {
      updated_at: new Date(),
    };

    // Whether this update changes what the Single's document is judged
    // against: its fields (by hash), or its draft/published or localization
    // switch. Asked of the update itself, so a pure-metadata sync that
    // re-sends unchanged fields is not one.
    const fieldsActuallyChanged =
      data.fields !== undefined &&
      (data.schemaHash === undefined ||
        !schemaHashesMatch(data.schemaHash, existing.schemaHash));
    const statusToggled =
      data.status !== undefined &&
      (data.status === true) !== (existing.status === true);
    const judgedDifferently =
      fieldsActuallyChanged ||
      statusToggled ||
      (data.localized !== undefined &&
        (data.localized === true) !== (existing.localized === true));

    if (data.label !== undefined) {
      updateData.label = data.label;
    }

    if (data.description !== undefined) {
      updateData.description = data.description;
    }

    if (data.fields) {
      updateData.fields = JSON.stringify(data.fields);
      // Bump schema_version + re-flag pending migration only on a PHYSICAL
      // schema change: fields (by hash) or a status toggle (adds/removes the
      // status column). A pure-metadata sync (versions/localized/label/
      // description) re-sends unchanged fields and must not force a spurious
      // pending-migration cycle. Note `localized` is intentionally NOT included:
      // Single localization is deferred (no companion/table DDL is generated for
      // Singles), so a localized-only toggle has nothing to migrate and would
      // otherwise leave the Single falsely pending forever. Without a hash we
      // cannot compare fields, so fall back to the prior always-bump.
      if (fieldsActuallyChanged || statusToggled) {
        updateData.schema_version = existing.schemaVersion + 1;
        updateData.migration_status = data.migrationStatus || "pending";
      }
    }

    // An outcome the caller OBSERVED is recorded whatever else the save changed, and that is a
    // different question from the gate above.
    //
    // That gate exists to stop a metadata-only sync flagging a migration nobody asked for, so what
    // it is really guarding is the DEFAULT — `"pending"` is a guess about work still to do. A
    // status the caller passes explicitly is not a guess: `SingleMetadataService` has just run the
    // statements and confirmed the table, and this is the only place that answer can be kept.
    //
    // Suppressing it left two saves unable to record what they had already done. A flag-only save
    // carries no `fields`, so it never reached the gate at all and its companion provisioning went
    // unrecorded. And a re-save of UNCHANGED fields against a single whose create failed is exactly
    // the rebuild path — same schema hash, so `fieldsActuallyChanged` is false — which meant the
    // one save able to repair a `failed` single could never record that it had.
    if (data.migrationStatus !== undefined) {
      updateData.migration_status = data.migrationStatus;
    }

    if (data.admin !== undefined) {
      updateData.admin = data.admin ? JSON.stringify(data.admin) : null;
    }

    if (data.schemaHash) {
      updateData.schema_hash = data.schemaHash;
    }

    if (data.locked !== undefined) {
      updateData.locked = data.locked ? 1 : 0;
    }

    if (data.configPath !== undefined) {
      updateData.config_path = data.configPath;
    }

    // Status toggle: only persist when the caller explicitly sent it,
    // so admin updates that don't touch the flag don't reset it.
    if (data.status !== undefined) {
      updateData.status = data.status === true ? 1 : 0;
    }
    // The pointer to the Single's table, resolved as a registration resolves
    // it; written when a changed `dbName` moved the table.
    if (data.tableName !== undefined) {
      updateData.table_name = resolveSingleTableName({
        slug,
        dbName: data.tableName,
      });
    }
    if (data.localized !== undefined) {
      updateData.localized = data.localized === true ? 1 : 0;
    }

    // Versioning config: when explicitly provided (including null to disable),
    // write the resolved JSON; when undefined, leave the column unchanged.
    if (data.versions !== undefined) {
      updateData.versions = data.versions
        ? JSON.stringify(data.versions)
        : null;
    }
    // Cache-revalidation config: same explicit-provide semantics as `versions`.
    if (data.revalidate !== undefined) {
      updateData.revalidate = data.revalidate
        ? JSON.stringify(data.revalidate)
        : null;
    }
    // Webhook recording policy: same explicit-provide semantics as `revalidate`.
    if (data.webhooks !== undefined) {
      updateData.webhooks = data.webhooks
        ? JSON.stringify(data.webhooks)
        : null;
    }
    // The workflow a Builder Single names: written when sent, its slug or null to remove it.
    Object.assign(
      updateData,
      data.workflow === undefined ? {} : { workflow: data.workflow }
    );

    try {
      // A slug different from the stored one is a rename, written with
      // everything keyed by the old slug in one transaction. Either moves the
      // stored schema version's count with it (`writeSingleRow`, and
      // `renameEntity`'s own).
      const results =
        targetSlug === slug
          ? await this.writeSingleRow({ ...existing, slug }, updateData, data)
          : await this.renameSingleRow(
              { id: existing.id, slug, tableName: existing.tableName },
              targetSlug,
              updateData,
              data
            );
      // The cached registry row is now out of date.
      clearRegistryRowCache();

      if (results.length === 0) {
        // §13.8: generic "Not found." — slug in logContext only.
        throw NextlyError.notFound({ logContext: { slug } });
      }

      // A rename carries the live recording decision to the new slug and
      // drops the old slug's entry, so a Single created there later starts
      // from the default rather than inheriting this one's choice.
      if (targetSlug !== slug && !isConfigOwnedSource(existing.source)) {
        // The decision the rename committed, read back from the row it wrote.
        moveWebhookRecording(
          { kind: "single", from: slug, to: targetSlug },
          this.deserializeRecord(results[0]).webhooks?.record !== false
        );
      }

      // Mirror the stored change into the live policy so turning the switch
      // off takes effect on the next write rather than the next restart. Keyed
      // on the slug the row is stored under, the new one after a rename, and
      // skipped for code-first sync so the entry keeps its `code` provenance —
      // a `db` entry survives the reconcile that prunes removed code-first
      // slugs, which would strand a stale opt-out.
      if (
        data.webhooks !== undefined &&
        !isConfigOwnedSource(options?.source)
      ) {
        setWebhookRecording(
          "single",
          targetSlug,
          data.webhooks?.record !== false,
          "db"
        );
      }

      this.logger.info("Single updated", { slug, storedAs: targetSlug });

      // A stricter schema (a required field added, a rule tightened, the
      // lifecycle switched off) can leave a scheduled release holding this
      // Single with a hard problem: it is checked again once this is durable,
      // and such a release stops now rather than at its instant. Asked under
      // the stored slug, which the release's members now name.
      if (judgedDifferently) await this.recheckReleasesHolding(targetSlug);

      return this.deserializeRecord(results[0]);
    } catch (error) {
      // Preserve already-mapped NextlyErrors (notFound above, forbidden above).
      // Anything else is treated as a raw DB error. Normalise raw driver
      // errors first so unique/fk/etc. produce the right kind.
      if (NextlyError.is(error)) {
        throw error;
      }
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Write `updateData` to the row of the Single `stored` describes, under the slug it keeps, with
   * the stored schema version's count (`writeRegistry`), so that a change to the workflow it names,
   * or to the drafts, fields or localized flag of a Single the judgement records a fallback for,
   * takes effect in this process, as a rename's does: the workflows are judged again once it
   * commits, only where the update (`sent`) bears on them. An update that would take another
   * entity's workflow is refused before the row is written (`workflowsFollowRowWrite`). `sent` is
   * the update itself, which `isJudgedByRun` knows one of Nextly's own start or upgrade by. Loaded
   * when an update is made, as a rename loads the refresh, so this module pulls no workflow
   * machinery into the boot graph.
   */
  private async writeSingleRow(
    stored: {
      id: string;
      slug: string;
      workflow?: string | null;
      status?: boolean;
      versions?: unknown;
      localized?: boolean;
      fields?: unknown;
    },
    updateData: Record<string, unknown>,
    sent: Partial<DynamicSingleInsert>
  ): Promise<DynamicSingleRecord[]> {
    const write = () =>
      this.writeRegistry(() =>
        this.adapter.update<DynamicSingleRecord>(
          this.registryTableName,
          updateData,
          // By the id read before as well: a Single deleted and another registered under the slug
          // since then is not the one asked for, and is left alone, as a row that is gone is.
          {
            and: [
              { column: "slug", op: "=", value: stored.slug },
              { column: "id", op: "=", value: stored.id },
            ],
          },
          { returning: "*" }
        )
      );
    const { workflowsFollowRowWrite } = await import(
      "../../dynamic-collections/services/builder-workflow-refresh"
    );
    return workflowsFollowRowWrite(
      this.adapter,
      this.logger,
      {
        kind: "single",
        slug: stored.slug,
        stored,
        sent,
        readStored: async tx => {
          if (tx === undefined) return this.findRecordForWrite(stored.slug);
          // The latest committed row, held until the transaction ends.
          const row = await tx.selectOne<DynamicSingleRecord>(
            this.registryTableName,
            { where: this.whereEq("slug", stored.slug), forUpdate: true }
          );
          return row === null ? null : this.deserializeRecord(row);
        },
      },
      write
    );
  }

  /**
   * Write a Single's row under its new slug and move what is keyed by the old
   * one (history, markers, events, release members), in one transaction, so
   * the registry and those tables commit together or neither does. Its
   * permissions and webhook filters move with them (see `renameEntity`).
   *
   * Read back by the new slug inside the transaction: MySQL has no RETURNING,
   * and re-reading by the old slug would find nothing once the row has moved.
   * An empty result means no row held the old slug, and nothing was moved.
   * The row is matched by the id read before the rename as well as the slug:
   * a Single deleted and another registered under the slug since then is not
   * the one asked for, and is treated as gone.
   *
   * The Single's document carries its slug too, in the system `slug` column
   * every Single's table is created with, and a read returns it as stored. It
   * moves in the same transaction while it still holds the old slug; a value
   * set to anything else was chosen for the document, and stays.
   */
  private async renameSingleRow(
    fetched: { id: string; slug: string; tableName: string },
    to: string,
    updateData: Record<string, unknown>,
    sent: Partial<DynamicSingleInsert>
  ): Promise<DynamicSingleRecord[]> {
    const from = fetched.slug;
    // Asked before the transaction: on PostgreSQL a statement against a
    // missing table aborts the whole transaction. A Single whose table is not
    // created yet holds no document to move.
    const documentTable = (await this.adapter.listTables()).includes(
      fetched.tableName
    );
    // The new address is judged again inside the schema lock `renameEntity` holds for the rename.
    // `updateSingle` judged it before, which refuses early without work but cannot see a collection
    // or Single that takes the same snake_case form in between; judged here, it does, and one that
    // tries while the rename holds the lock is refused. So is what the new address, and anything else
    // the update sends, does to the other entities' workflows (`assertRowWriteTakesNoWorkflow`).
    const row = await renameEntity(this.adapter, {
      dialect: this.dialect,
      move: { kind: "single", from, to },
      judgeTarget: async () => {
        await assertGlobalResourceSlugAvailable(this.adapter, to, {
          currentResourceType: "single",
          currentResourceId: fetched.id,
        });
        const { assertRowWriteTakesNoWorkflow } = await import(
          "../../dynamic-collections/services/builder-workflow-refresh"
        );
        await assertRowWriteTakesNoWorkflow(this.adapter, {
          kind: "single",
          slug: from,
          renamedTo: to,
          sent,
        });
      },
      writeRegistry: async tx => {
        const written = await tx.updateCount(
          this.registryTableName,
          { ...updateData, slug: to },
          {
            and: [
              { column: "slug", op: "=", value: from },
              { column: "id", op: "=", value: fetched.id },
            ],
          }
        );
        if (written === 0) return null;
        if (documentTable) {
          await tx.update(
            fetched.tableName,
            { slug: to },
            this.whereEq("slug", from)
          );
        }
        return tx.selectOne<DynamicSingleRecord>(this.registryTableName, {
          where: this.whereEq("slug", to),
        });
      },
      logger: this.logger,
    });
    return row ? [row] : [];
  }

  /**
   * Hand the scheduled releases holding this Single to the early stop, once
   * the change is durable.
   */
  private recheckReleasesHolding(slug: string): Promise<void> {
    return this.afterCommit(() =>
      stopReleasesHolding({
        scopes: [{ scopeKind: "single", scopeSlug: slug }],
      })
    );
  }

  // ============================================================
  // Single-Specific: Delete
  // ============================================================

  /**
   * Refuse, before anything is removed, to delete a Single another owner
   * depends on: a foreign key a plugin or the app declares into one of its
   * tables, or another owner's column, index, foreign key or check on one of
   * them. Also refused when either cannot be read (`collection-dependents`,
   * the one check every entity delete asks). No field names a Single, so no
   * field is asked about.
   *
   * Asked by both ways a Single is deleted, before the first thing either
   * removes: the Builder's, which drops its storage and then this row, and
   * the schema route's, which removes the row.
   *
   * @param single the Single, as its registry row records it: its table and
   *   its fields, whose many-to-many fields name its junction tables
   */
  async assertNothingDependsOn(single: {
    slug: string;
    tableName: string;
    /** As stored: a damaged row may hold something that is not a list. */
    fields?: unknown;
  }): Promise<void> {
    // Loaded when a delete asks, not with the registry: every caller of the
    // registry would otherwise load the dependents readers it never uses.
    const [
      {
        assertNothingDependsOn,
        databaseDependentsSources,
        unreadableFieldsRefusal,
      },
      { collectionOwnTables },
      { getActiveExtensionSchema },
    ] = await Promise.all([
      import("../../collections/services/collection-dependents"),
      import("../../schema/services/field-column-descriptor"),
      import("../../schema/extension/active-schema"),
    ]);
    // A stored field list that is not a list names no junction tables, so
    // what depends on them would go unasked: refused as unreadable fields,
    // as a collection's delete refuses it, before anything else is read.
    const fields = single.fields ?? [];
    if (!Array.isArray(fields)) {
      throw unreadableFieldsRefusal([single.slug], single.slug, "single");
    }
    await assertNothingDependsOn(
      [
        {
          kind: "single",
          slug: single.slug,
          tables: collectionOwnTables(
            single.tableName,
            fields as readonly {
              name?: string;
              type?: unknown;
              options?: unknown;
            }[]
          ),
        },
      ],
      databaseDependentsSources(
        this.adapter,
        // The extension schema this process published at boot or on its last
        // reload, read when the delete asks, so a failure to read it refuses.
        () =>
          Promise.resolve().then(() => getActiveExtensionSchema(this.dialect))
      )
    );
  }

  /**
   * Delete a Single from the registry.
   *
   * Singles represent persistent site-wide config, so deletion requires
   * `force: true`. Use only for admin/CLI operations to clean up orphans.
   */
  async deleteSingle(
    slug: string,
    options?: DeleteSingleOptions
  ): Promise<void> {
    this.logger.debug("Deleting Single", { slug, force: options?.force });

    const existing = await this.getRecordForWrite(slug);

    if (!options?.force) {
      // Refused in words that say a Single is not deleted from here, a fact
      // about Singles and not about the caller's permissions (which §13.8
      // keeps generic). The `force` hint stays operator-only, in logContext.
      throw NextlyError.singleNotDeletable({
        logContext: {
          reason: "single-requires-force-delete",
          slug,
          hint: "Singles represent persistent site-wide configuration. Pass { force: true } for admin/CLI cleanup.",
        },
      });
    }

    if (existing.locked) {
      this.logger.warn("Force deleting locked Single", {
        slug,
        source: existing.source,
      });
    }

    try {
      // Recovery points and version pins go with the Single, in the SAME
      // transaction as the registry row. Ordering alone cannot get this right:
      // sweeping first and then failing to delete destroys unsaved work
      // belonging to a Single that still exists, while sweeping afterwards can
      // leave rows nothing else collects. Atomicity avoids both, and it is
      // available here because this service talks to the adapter directly.
      //
      // Swept HERE because this is the method every deletion path reaches,
      // the schema route's DELETE as well as the metadata service.
      //
      // What is swept, and what is deliberately kept, is for
      // `deleteEntityRegistryRow` to say.
      // The row, its sweep and the stored schema version's count in one
      // transaction (`deleteEntityRow`).
      const { deleted: count, expire } = await this.deleteEntityRow(
        "single",
        slug
      );

      if (count === 0) {
        // §13.8: generic "Not found." — slug in logContext only.
        throw NextlyError.notFound({ logContext: { slug } });
      }

      await this.forgetUnregisteredSingle(slug, { removed: count, expire });
    } catch (error) {
      // Preserve already-mapped NextlyErrors (the notFound above, forbidden
      // above). Raw DB errors map via fromDatabaseError per spec §8.2.
      // Normalise raw driver errors first so the kind is preserved.
      if (NextlyError.is(error)) {
        throw error;
      }
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Remove Single `slug`'s registry row and what goes with it
   * (`deleteEntityRegistryRow`) inside `tx`, a transaction the caller opened
   * and commits: a Single's delete removes its storage and its row in one
   * transaction where the database can undo a table drop. Answers what the
   * removal found; a row already gone finds nothing and is not an error. What
   * the process remembers about the Single is the caller's to forget once
   * `tx` has committed (`forgetUnregisteredSingle`, given what this returns):
   * forgotten earlier, a rollback would leave the row and lose what was known
   * about it.
   */
  async unregisterSingleIn(
    tx: TransactionContext,
    slug: string
  ): Promise<UnregisteredSingleRow> {
    // Whether the dashboard's and the media library's tables exist, asked on
    // `tx`'s own connection (`entityTablesOn`).
    const tables = await entityTablesOn(this.adapter, this.logger, tx);
    const { deleted, expire } = await deleteEntityRegistryRow(
      tx,
      "single",
      slug,
      tables,
      this.dialect
    );
    return { removed: deleted, expire };
  }

  /**
   * Forget, in this process, a Single whose registry row this delete removed,
   * once the removal has committed: its cached rows, its recording decision,
   * the releases holding its document, its cached reads and its permissions.
   * Every way a Single's row is removed ends here (`deleteSingle`, and a
   * delete that removed it inside its own transaction, `unregisterSingleIn`).
   */
  async forgetUnregisteredSingle(
    slug: string,
    unregistered: UnregisteredSingleRow
  ): Promise<void> {
    clearRegistryRowCache();
    // A delete that found the row already gone forgets nothing: a retry never
    // flushes a Single that opted out, or takes permissions a new one holds.
    if (unregistered.removed === 0) return;

    // Drop the in-process recording decision with the row, for the same
    // reason as collections: a slug reused later must start from the
    // recording default.
    clearWebhookRecording("single", slug);

    this.logger.info("Single deleted", { slug, force: true });

    // Its document is gone with it, so a scheduled release holding it
    // cannot run: stopped now rather than at its instant.
    await this.recheckReleasesHolding(slug);

    // Every cached read of it now describes content that is gone: expired
    // here, with the setting the deleted row held. Once the delete is
    // durable, as for collections: after an enclosing transaction commits,
    // and never for one that rolls back.
    await this.afterCommit(() =>
      flushContentChange(
        unregistered.expire,
        this.logger,
        "a Single was deleted"
      )
    );

    // Loaded when a delete runs, not with the registry.
    const { deleteResourcePermissions } = await import(
      "../../collections/services/delete-resource-permissions"
    );
    await deleteResourcePermissions({
      service: this.permissionSeedService,
      slug,
      kind: "single",
      logger: this.logger,
    });
  }

  // ============================================================
  // Single-Specific: Code-First Sync
  // ============================================================

  /**
   * What a code-first sync does with `config`, given the record the registry
   * holds for its slug (null for none): register it (`create`), write a schema
   * change through (`update`: fields by hash, or a switch `schemaSyncNeeded`
   * compares), write only its metadata (`metadata`: admin options, label or
   * description changed), or leave it (`unchanged`).
   *
   * The one decision of it: `syncCodeFirstSingles` and `writeRecordedSingle`
   * both act on it, so a start and `nextly migrate` agree on what matching
   * means.
   */
  private codeFirstSyncStep(
    config: CodeFirstSingleConfig,
    existing: DynamicSingleRecord | null
  ): CodeFirstSingleStep {
    const schemaHash = calculateSchemaHash(config.fields);
    if (!existing) return { step: "create", schemaHash };
    const decided = (
      step: "update" | "metadata" | "unchanged"
    ): CodeFirstSingleStep => ({ step, existing, schemaHash });
    if (
      this.schemaSyncNeeded(
        config,
        existing,
        !schemaHashesMatch(schemaHash, existing.schemaHash)
      ) ||
      // Field settings the hash omits (help text, placeholder, hidden): the
      // stored field list carries them, so a change to one alone rewrites it.
      fieldSettingsChanged(config.fields, existing.fields) ||
      // A Single's physical table, which a changed `dbName` moves: the row
      // follows it, or reads address a table that is gone.
      declaredSingleTable(config) !== existing.tableName
    ) {
      return decided("update");
    }
    if (
      this.adminConfigChanged(config.admin, existing.admin) ||
      metadataSyncNeeded(config, existing)
    ) {
      return decided("metadata");
    }
    return decided("unchanged");
  }

  /**
   * Brings the registry row of a Single the registry source records to that
   * record, as `nextly migrate` does after its migrations apply, and writes
   * nothing where the row already matches. The decision is the code-first
   * sync's (`codeFirstSyncStep`) and the columns are the ones it writes
   * (`declaredSingleRow`, `declaredSingleMetadata`), so migrate and a start
   * agree on what matching means.
   *
   * Unlike the sync it changes only what the declaration says: never where the
   * row came from (its source, lock, config path or creator), and no
   * permission, which is another writer's. `origin` is used only for a row it
   * creates.
   */
  async writeRecordedSingle(
    recorded: CodeFirstSingleConfig,
    origin: { source: SingleSource; locked: boolean },
    options: RecordedWriteOptions<DynamicSingleRecord> = {}
  ): Promise<"created" | "updated" | "unchanged"> {
    const existing =
      options.existing === undefined
        ? await this.findRecordForWrite(recorded.slug)
        : options.existing;
    const config =
      options.leavesUnsaid === true
        ? withUnsaidKept(recorded, existing, options.cleared)
        : recorded;
    const decision = this.codeFirstSyncStep(config, existing);
    const { schemaHash } = decision;
    if (decision.step === "unchanged") return "unchanged";
    // Judged, not written (`RecordedWriteOptions.judgeOnly`).
    if (options.judgeOnly === true) {
      return decision.step === "create" ? "created" : "updated";
    }
    if (decision.step === "create") {
      // The row alone: `insertSingle` is `registerSingle` without its
      // permission seeding.
      await this.insertSingle({
        ...declaredSingleRegistration(config, schemaHash),
        ...origin,
      });
      return "created";
    }
    await this.updateSingle(
      config.slug,
      // The run this write belongs to settles the workflows, or leaves them to the next start.
      judgedByRun(
        decision.step === "update"
          ? declaredSingleRow(config, schemaHash)
          : declaredSingleMetadata(config)
      ),
      // The row's own source, so a row defined in code is written as the
      // pipeline writes it, past its lock, and its source is left as it is.
      { source: decision.existing.source }
    );
    return "updated";
  }

  /**
   * Sync code-first Singles with the registry.
   *
   * Compares schema hashes to detect changes and creates/updates
   * Singles as needed. Typically called during application startup.
   */
  async syncCodeFirstSingles(
    configs: CodeFirstSingleConfig[],
    /**
     * `seedPermissions: false` when a seeding of every entity's permissions
     * follows, as at a start: the sync then leaves them to it, so each is
     * ensured once. Every other caller has its Singles' permissions seeded
     * here, as before.
     */
    options: { seedPermissions?: boolean } = {}
  ): Promise<SyncSingleResult> {
    this.logger.info("Syncing code-first Singles", {
      count: configs.length,
    });
    const seedPermissions = options.seedPermissions !== false;
    const recordOf = await this.storedRecordsBySlug();

    const result: SyncSingleResult = {
      created: [],
      updated: [],
      unchanged: [],
      errors: [],
    };

    for (const config of configs) {
      try {
        // The decision `writeRecordedSingle` shares; the columns come from the
        // same helpers, with the code origin added on top. The stored record
        // comes from one read of the registry (`storedRecordsBySlug`).
        const recorded = await recordOf(config.slug);
        // Whose the row is, before anything below can be refused and leave the
        // rest of it as it is.
        const stored = recorded && (await this.claimedBy(config, recorded));
        const claimed = stored !== recorded;
        const decision = this.codeFirstSyncStep(config, stored);
        const { schemaHash, step } = decision;

        if (step === "create") {
          await this.registerSingle(
            {
              ...declaredSingleRegistration(config, schemaHash),
              source: config.source,
              locked: true,
              configPath: config.configPath,
            },
            // Registering seeds the Single's permissions, unless a later
            // seeding of every entity's is left to.
            { seedPermissions }
          );
          result.created.push(config.slug);
        } else if (step === "update") {
          // Either fields changed or the status toggle flipped — both warrant
          // a write so dynamic_singles.status stays in sync with the
          // code-first config.
          // The start judges the workflows itself, beside this sync.
          await this.updateSingle(
            config.slug,
            judgedByRun({
              ...declaredSingleRow(config, schemaHash),
              configPath: config.configPath,
              locked: true,
            }),
            { source: config.source }
          );
          result.updated.push(config.slug);
          if (seedPermissions) await this.seedPermissionsForSingle(config.slug);
        } else if (step === "metadata") {
          /*
           * Metadata only: no field changed, so nothing physical has to move.
           *
           * A separate branch rather than another clause on the one above,
           * because that branch also carries `schemaHash` and drives the
           * migration bookkeeping — routing a renamed preview through it would
           * flag a migration for an edit that touches no column. These three
           * are written INSIDE that branch and were not among the things that
           * opened it, so until now they reached storage only when some
           * unrelated schema change happened to trigger a write.
           *
           * The admin block is where a Single names its preview and declares
           * the viewports it offers, and the admin app reads both from the
           * stored row: a config function cannot travel over HTTP, so the row
           * is the only copy the browser ever sees.
           *
           * This mirrors `CollectionRegistryService.syncCodeFirstCollections`,
           * which already has the same branch for the same reason.
           */
          await this.updateSingle(
            config.slug,
            judgedByRun({ ...declaredSingleMetadata(config), locked: true }),
            { source: config.source }
          );
          result.updated.push(config.slug);
          if (seedPermissions) await this.seedPermissionsForSingle(config.slug);
        } else {
          // No changes — still ensure permissions exist (idempotent), unless a
          // seeding of every entity's follows.
          if (seedPermissions) await this.seedPermissionsForSingle(config.slug);
          (claimed ? result.updated : result.unchanged).push(config.slug);
        }
      } catch (error) {
        const handled = await this.handleSyncError(config, error);
        if (handled.status === "unchanged") {
          result.unchanged.push(config.slug);
        } else if (handled.status === "created") {
          result.created.push(config.slug);
        } else {
          result.errors.push({ slug: config.slug, error: handled.error });
        }
      }
    }

    this.logger.info("Code-first Single sync completed", {
      created: result.created.length,
      updated: result.updated.length,
      unchanged: result.unchanged.length,
      errors: result.errors.length,
    });

    return result;
  }

  /**
   * Gives each row of `declared` to its declaration, where that takes it from
   * another owner (`declarationTakesRow`). `nextly db:sync` asks it before its
   * push, so a push that is refused leaves no row recorded as another's.
   */
  async claimDeclared(
    declared: readonly Pick<CodeFirstSingleConfig, "slug" | "source">[]
  ): Promise<void> {
    const recorded = new Map(
      (await this.getAllSingles()).map(row => [row.slug, row])
    );
    for (const config of declared) {
      const row = recorded.get(config.slug);
      if (row !== undefined) await this.claimedBy(config, row);
    }
  }

  /** `recorded`, given to `config`'s declaration where that takes it from another owner. */
  private async claimedBy(
    config: Pick<CodeFirstSingleConfig, "slug" | "source">,
    recorded: DynamicSingleRecord
  ): Promise<DynamicSingleRecord> {
    if (!declarationTakesRow(config.source, recorded)) return recorded;
    await this.claimRow(
      this.registryTableName,
      config.slug,
      recorded.source,
      config.source
    );
    return { ...recorded, source: config.source, locked: true };
  }

  // ============================================================
  // Abstract Implementation
  // ============================================================

  /**
   * Deserialize a raw DB row into a typed {@link DynamicSingleRecord}.
   *
   * Handles snake_case-to-camelCase normalization and JSON column parsing
   * so callers always receive the canonical record shape regardless of
   * which adapter returned it.
   */
  protected deserializeRecord(
    record: DynamicSingleRecord | Record<string, unknown>
  ): DynamicSingleRecord {
    const r = record as Record<string, unknown>;

    const fields = r.fields as string | object;
    const admin = r.admin as string | object | null;
    const versions = r.versions as string | object | null;
    const revalidate = r.revalidate as string | object | null;
    const webhooks = r.webhooks as string | object | null;
    const tableName = (r.table_name ?? r.tableName) as string;
    const configPath = (r.config_path ?? r.configPath) as string | undefined;
    const schemaHash = (r.schema_hash ?? r.schemaHash) as string;
    const schemaVersion = (r.schema_version ?? r.schemaVersion) as number;
    const migrationStatus = (r.migration_status ?? r.migrationStatus) as string;
    const lastMigrationId = (r.last_migration_id ?? r.lastMigrationId) as
      | string
      | undefined;
    const createdBy = (r.created_by ?? r.createdBy) as string | undefined;
    const createdAt = (r.created_at ?? r.createdAt) as Date | string | number;
    const updatedAt = (r.updated_at ?? r.updatedAt) as Date | string | number;

    return {
      id: r.id as string,
      slug: r.slug as string,
      label: r.label as string,
      tableName,
      description: r.description as string | undefined,
      fields: typeof fields === "string" ? JSON.parse(fields) : fields,
      admin: admin
        ? typeof admin === "string"
          ? JSON.parse(admin)
          : admin
        : undefined,
      source: r.source as SingleSource,
      locked: Boolean(r.locked),
      // Why: read the new status meta-column, defaulting to false for legacy
      // rows written before the column existed.
      status: Boolean(r.status),
      // Parse the resolved versioning config (JSON string on SQLite / raw
      // inserts; already an object on pg/mysql). null when unversioned or on
      // rows written before this column existed.
      versions: versions
        ? typeof versions === "string"
          ? JSON.parse(versions)
          : versions
        : null,
      // Parse the cache-revalidation config (JSON string on SQLite / raw
      // inserts; already an object on pg/mysql). null when unset or on rows
      // written before this column existed.
      revalidate: revalidate
        ? typeof revalidate === "string"
          ? JSON.parse(revalidate)
          : revalidate
        : null,
      // Parse the webhook recording policy (JSON string on SQLite / raw
      // inserts; already an object on pg/mysql). null when unset or on rows
      // written before this column existed, which reads as recording.
      webhooks: webhooks
        ? typeof webhooks === "string"
          ? JSON.parse(webhooks)
          : webhooks
        : null,
      localized: Boolean(r.localized),
      // The workflow a Builder Single names; null when none, or on a row written before the
      // column existed.
      workflow: typeof r.workflow === "string" ? r.workflow : null,
      configPath,
      schemaHash,
      schemaVersion,
      migrationStatus: migrationStatus as SingleMigrationStatus,
      lastMigrationId,
      createdBy,
      createdAt: this.normalizeDbTimestamp(createdAt) as unknown as Date,
      updatedAt: this.normalizeDbTimestamp(updatedAt) as unknown as Date,
    };
  }

  // ============================================================
  // Private Helpers
  // ============================================================

  /**
   * The record as stored for a slug, from one read of every record rather than
   * a read per slug, so a sync costs the same number of reads for five Singles
   * as for fifty. Read past the registry row cache, as `findRecordForWrite`
   * reads, since a sync decides from it. Where that read fails (a registry a
   * migration has not created yet), each slug is read on its own, as before, so
   * each failure lands on the Single it belongs to.
   */
  private async storedRecordsBySlug(): Promise<
    (slug: string) => Promise<DynamicSingleRecord | null>
  > {
    try {
      const records = new Map(
        (await this.getAllSingles()).map(record => [record.slug, record])
      );
      return slug => Promise.resolve(records.get(slug) ?? null);
    } catch {
      return slug => this.findRecordForWrite(slug);
    }
  }

  /**
   * Seed read/update permissions for a single and assign to super_admin.
   * Non-blocking — errors are logged but do not fail the parent operation.
   */
  private async seedPermissionsForSingle(slug: string): Promise<void> {
    if (!this.permissionSeedService) return;

    try {
      const result =
        await this.permissionSeedService.seedSinglePermissions(slug);

      if (result.newPermissionIds.length > 0) {
        await this.permissionSeedService.assignNewPermissionsToSuperAdmin(
          result.newPermissionIds
        );
      }

      if (result.created > 0) {
        this.logger.info(
          `Permissions seeded for single "${slug}": ${result.created} created, ${result.skipped} already existed`
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to seed permissions for single "${slug}": ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Build the common insert record shape for registerSingle and
   * registerSingleInTransaction. Extracted so both flows stay in sync.
   */
  private buildInsertRecord(
    data: DynamicSingleInsert,
    fieldsJson: string,
    schemaHash: string
  ): Record<string, unknown> {
    const now = new Date();
    // Resolve through the canonical helper so a stale or legacy tableName
    // (e.g. missing the "single_" prefix) is corrected at the last write
    // barrier, keeping the registry rows and the physical DDL in sync.
    const tableName = resolveSingleTableName({
      slug: data.slug,
      dbName: data.tableName,
    });
    return {
      id: this.generateId(),
      slug: data.slug,
      label: data.label,
      table_name: tableName,
      description: data.description,
      fields: fieldsJson,
      admin: data.admin ? JSON.stringify(data.admin) : null,
      source: data.source,
      locked: (data.locked ?? isConfigOwnedSource(data.source)) ? 1 : 0,
      // Persist Draft/Published flag so the Singles edit form shows the
      // Save Draft / Publish split when the schema opts in.
      status: data.status === true ? 1 : 0,
      // Persist the resolved versioning config (JSON-serialized like admin) so
      // the mutation service can read it back and capture version snapshots.
      versions: data.versions ? JSON.stringify(data.versions) : null,
      // Persist the cache-revalidation config (JSON-serialized like `versions`).
      revalidate: data.revalidate ? JSON.stringify(data.revalidate) : null,
      // Persist the webhook recording policy (JSON-serialized like `revalidate`).
      webhooks: data.webhooks ? JSON.stringify(data.webhooks) : null,
      // The workflow a Builder Single names, only where it names one: a row
      // without one leaves the column out, as a database not yet migrated to it
      // has none.
      ...(typeof data.workflow === "string" ? { workflow: data.workflow } : {}),
      localized: data.localized === true ? 1 : 0,
      config_path: data.configPath,
      schema_hash: schemaHash,
      schema_version: data.schemaVersion ?? 1,
      migration_status: data.migrationStatus ?? "pending",
      last_migration_id: data.lastMigrationId,
      created_by: data.createdBy,
      created_at: now,
      updated_at: now,
    };
  }

  /**
   * Handle an error thrown during code-first sync. Disambiguates
   * duplicate-key errors (which are recoverable) from hard failures.
   */
  private async handleSyncError(
    config: CodeFirstSingleConfig,
    error: unknown
  ): Promise<
    | { status: "unchanged" }
    | { status: "created" }
    | { status: "error"; error: string }
  > {
    const message = error instanceof Error ? error.message : String(error);

    if (!isDuplicate(error)) {
      return { status: "error", error: message };
    }

    const refetched = await this.findRecordForWrite(config.slug).catch(
      () => null
    );
    if (refetched) {
      this.logger.warn(
        `Code-first sync: "${config.slug}" already in DB — treating as unchanged`,
        { slug: config.slug }
      );
      return { status: "unchanged" };
    }

    // Historically this branch fell back to registering the single under
    // a disambiguated "ds_<slug>_cf" table name. That produced a third
    // naming scheme on top of the registry/DDL drift we are fixing, and
    // masked genuine conflicts behind a silent rename. We now surface the
    // error so the operator can resolve the conflict upstream (typically
    // by running reconcile on startup, which is the correct mitigation).
    return {
      status: "error",
      error: `Single "${config.slug}" has a table_name conflict in the registry and the expected row could not be refetched: ${message}`,
    };
  }
}
