import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors";
import type { FieldGroupAdminOptions } from "../../../field-groups/config/types";
// Throws NextlyError so public messages stay generic and never echo a slug,
// while identifiers (slug, source, refs) travel in `logContext` and operators
// keep full diagnostic context.
import { bumpSchemaVersion } from "../../../route-handler/schema-version";
import type {
  DynamicFieldGroupInsert,
  DynamicFieldGroupRecord,
  FieldGroupMigrationStatus,
  FieldGroupSource,
} from "../../../schemas/dynamic-field-groups/types";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { BaseRegistryService } from "../../../shared/base-registry-service";
import type {
  BaseListOptions,
  BaseListResult,
} from "../../../shared/base-registry-service";
import type { Logger } from "../../../shared/types";
import {
  fieldSettingsChanged,
  withUnsaidKept,
  type RecordedWriteOptions,
} from "../../collections/services/collection-registry-service";
import type { TeardownAdapter } from "../../collections/services/teardown-adapter-in-transaction";
import {
  cachedRegistryRow,
  clearRegistryRowCache,
} from "../../dynamic-collections/services/collection-row-cache";
import { teardownEntityI18n } from "../../i18n/migration/teardown-entity-i18n";
import type { BuilderSaveSetup } from "../../schema/builder-save/collection-save";
import type { SettledSave } from "../../schema/builder-save/settle-left-save";
import { declarationTakesRow } from "../../schema/migrate/plugin/declared-owner";
import {
  sharedCompanionsOf,
  sharedTablesOf,
  type SharedTables,
} from "../../schema/ownership/shared-companions";
import {
  calculateSchemaHash,
  schemaHashesMatch,
} from "../../schema/services/schema-hash";
import { isConfigOwnedSource } from "../../webhooks/recording-provenance";
import { columnsNamedApart } from "../columns-named-apart";
import {
  lookingUpRegistry,
  notedRegistryName,
  noteRegistryName,
} from "../migration/moved-storage";
import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "../storage/field-group-field-type";
import { resolveFieldGroupRegistryName } from "../storage/resolve-storage-names";

import {
  fieldGroupTableNameFor,
  isDerivedTableName,
  resolveFieldGroupStorageNames,
} from "./field-group-storage-names";
import { teardownEntityComponentData } from "./teardown-entity-field-group-data";

/**
 * A reference to a Component from a Collection, Single, or another Component.
 */
export interface ComponentReference {
  entityType: "collection" | "single" | "component";
  entitySlug: string;
  fieldName: string;
  fieldPath: string;
}

export interface UpdateComponentOptions {
  source?: FieldGroupSource;
  /**
   * Advance `schema_version` even though this write carries no new shape.
   *
   * For the caller whose DDL already landed and whose row write then failed: the tables moved, so
   * every editor loaded before that moment is now describing a shape that no longer exists.
   * `assertSchemaVersionMatch` is the only thing standing between such an editor and an apply
   * against the moved tables, and it compares versions — so a divergence that leaves the version
   * untouched lets a stale preview pass the optimistic lock.
   *
   * The caller states the INTENT and the registry still owns the arithmetic; letting a caller
   * supply the number would let one regress it.
   */
  invalidateSchemaVersion?: boolean;
}

/**
 * Input for registering a code-first Component during sync.
 *
 * Carries no table name: the sync derives the physical name from the slug, so a
 * caller-supplied one could only disagree with the table the schema layer
 * creates.
 */
export interface CodeFirstComponentConfig {
  slug: string;
  /**
   * The row's origin: the app's own (`code`), or the plugin that contributed it
   * (`pluginEntitySources`). Required, so no road that syncs a field group leaves it out and
   * records a plugin's as the app's.
   */
  source: FieldGroupSource;
  label: string;
  fields: DynamicFieldGroupInsert["fields"];
  description?: string;
  admin?: FieldGroupAdminOptions;
  configPath?: string;
  /** i18n: whether the component is localized (translatable fields → companion table). */
  localized?: boolean;
}

/**
 * What {@link toCodeFirstComponentConfig} reads of a field group's config
 * entry, typed as the minimal shape rather than `FieldGroupConfig` so a caller
 * holding a recorded declaration (not a live config) can project it the same
 * way.
 */
export interface CodeFirstComponentSource {
  slug: string;
  label?: { singular?: string };
  fields: CodeFirstComponentConfig["fields"];
  description?: string;
  admin?: FieldGroupAdminOptions;
  localized?: boolean;
}

/**
 * The registry-sync payload for one code-first component.
 *
 * The one projection from a config entry to the sync payload, so the start's
 * sync and `nextly migrate` derive a component's row from its declaration the
 * same way and cannot rewrite each other's rows.
 */
export function toCodeFirstComponentConfig(
  fieldGroup: CodeFirstComponentSource,
  /** The field group's origin (`CodeFirstComponentConfig.source`). */
  source: FieldGroupSource
): CodeFirstComponentConfig {
  return {
    slug: fieldGroup.slug,
    source,
    // The declared label, else the slug with `-` and `_` as spaces and every
    // word capitalised.
    label:
      fieldGroup.label?.singular ??
      fieldGroup.slug
        .replace(/[-_]/g, " ")
        .replace(/\b\w/g, c => c.toUpperCase()),
    fields: fieldGroup.fields,
    description: fieldGroup.description,
    admin: fieldGroup.admin,
    // Derived from the slug rather than read from the entry: the conventional
    // file a code-first component is declared in.
    configPath: `${STORAGE_FORMAT.configPathDir}/${fieldGroup.slug}.ts`,
    // i18n: forward the localized flag from defineFieldGroup so the registry persists
    // it and the companion is provisioned for embedded per-language values.
    localized: fieldGroup.localized === true,
  };
}

/**
 * A component row's update: the insert's columns, with a description and admin
 * options that may be cleared (`null`) as well as set or left out.
 */
type ComponentUpdate = Partial<
  Omit<DynamicFieldGroupInsert, "description" | "admin">
> & {
  description?: string | null;
  admin?: FieldGroupAdminOptions | null;
};

/**
 * The columns a component's declaration gives a row it registers, before
 * where the row came from (source, lock, config path), which each caller adds.
 * One projection for the start's sync and `nextly migrate`'s writer.
 */
function declaredComponentRegistration(
  config: CodeFirstComponentConfig,
  schemaHash: string,
  tableName: string
): Omit<DynamicFieldGroupInsert, "source" | "locked" | "configPath"> {
  return {
    slug: config.slug,
    label: config.label,
    tableName,
    description: config.description,
    fields: config.fields,
    admin: config.admin,
    localized: config.localized === true,
    schemaHash,
  };
}

/**
 * The columns a component's declaration rewrites on a schema change: its
 * fields, its localization, its metadata, and its table pointer when that is
 * repaired (`codeFirstTablePointer`). Where the row came from is the caller's
 * to add, or to leave.
 */
function declaredComponentRow(
  config: CodeFirstComponentConfig,
  schemaHash: string,
  repairedTableName: string | undefined
): ComponentUpdate {
  return {
    ...declaredComponentMetadata(config),
    fields: config.fields,
    schemaHash,
    localized: config.localized === true,
    // Undefined unless repaired, which `updateComponent` reads as "leave".
    tableName: repairedTableName,
  };
}

/**
 * The columns a metadata-only change rewrites: label, description and admin
 * options. An absent description or admin block is written as `null`, so a
 * declaration that dropped one clears it instead of leaving the old value.
 */
function declaredComponentMetadata(
  config: CodeFirstComponentConfig
): ComponentUpdate {
  return {
    label: config.label,
    description: config.description ?? null,
    admin: config.admin ?? null,
  };
}

/**
 * Whether `config` changes the columns `existing` describes: its fields by
 * hash, or its localization. The code-first sync writes such a change through
 * and leaves the row pending; any other rewrite keeps the row's status, as a
 * collection's does.
 */
function codeFirstSchemaChanged(
  config: CodeFirstComponentConfig,
  existing: DynamicFieldGroupRecord,
  schemaHash: string
): boolean {
  return (
    !schemaHashesMatch(schemaHash, existing.schemaHash) ||
    (config.localized === true) !== (existing.localized === true)
  );
}

/**
 * Where a stored table pointer stands against the one a Builder record's own
 * row names: in agreement (or no row yet), or diverged, which no write
 * resolves.
 */
function recordedTablePointer(
  tableName: string,
  existing: DynamicFieldGroupRecord | null
): CodeFirstTablePointer {
  return existing === null || existing.tableName === tableName
    ? {
        matches: true,
        desiredTableName: tableName,
        repairedTableName: undefined,
      }
    : {
        matches: false,
        desiredTableName: tableName,
        storedTableName: existing.tableName,
      };
}

/**
 * Where a code-first component's table pointer stands against the table its
 * slug derives (`codeFirstTablePointer`): in agreement, repairable (the stored
 * name addresses no table while the derived one exists), or diverged, which
 * neither the sync nor the recorded writer resolves.
 */
type CodeFirstTablePointer =
  | {
      matches: true;
      desiredTableName: string;
      /** Set when the stored pointer is to be corrected to the derived name. */
      repairedTableName: string | undefined;
    }
  | { matches: false; desiredTableName: string; storedTableName: string };

export interface SyncComponentResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  errors: Array<{ slug: string; error: string }>;
  /**
   * The table each component's registry row names after the sync, by slug, for every component
   * whose table pointer the sync settled (a component it reports as an error may be absent). What a caller that probes or creates the table addresses: deriving the name again
   * would name the legacy table on a site whose storage moved to the current names.
   */
  tableNames: Record<string, string>;
}

export interface ListComponentsOptions extends BaseListOptions {
  source?: FieldGroupSource;
  migrationStatus?: FieldGroupMigrationStatus;
}

/**
 * Result of listing components with pagination info.
 *
 * Declared as a `type` alias rather than an empty `interface` because the latter
 * triggers @typescript-eslint/no-empty-object-type. The named export is preserved
 * for clearer call-site semantics even though it adds no members today.
 */
export type ListComponentsResult = BaseListResult<DynamicFieldGroupRecord>;

export interface EnrichedComponentSchema {
  label: string;
  fields: Record<string, unknown>[];
  admin?: FieldGroupAdminOptions;
}

export interface EnrichedFieldConfig extends Record<string, unknown> {
  name?: string;
  type?: string;
  componentFields?: Record<string, unknown>[];
  componentSchemas?: Record<string, EnrichedComponentSchema>;
}

export class FieldGroupRegistryService extends BaseRegistryService<
  DynamicFieldGroupRecord,
  FieldGroupMigrationStatus
> {
  // Every read of one looks its registry row up, so it comes from the registry row cache.
  protected override readonly readsRowsFromCache = true;

  protected readonly registryTableName = STORAGE_FORMAT.registryTable;
  protected readonly resourceType = "Component";
  protected readonly tableNamePrefix = STORAGE_FORMAT.tablePrefix;

  /**
   * Where a Builder save writes a field group's delete as its migration
   * (`writeEntityDelete`). Set by the service registration; absent, a delete
   * drops the table alone, as before the writer.
   */
  private builderSave?: BuilderSaveSetup;

  /** The Builder save writer's setup, set by the service registration. */
  setBuilderSave(setup: BuilderSaveSetup): void {
    this.builderSave = setup;
  }

  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * The registry table this database actually holds.
   *
   * Unlike the collection and single registries, this one is renamed by the
   * field-group storage migration, so the declared name above is what a
   * database has *before* that runs and not a fact about the database in front
   * of us. Resolved from the catalog and memoized per adapter, so the answer
   * costs one catalog read per process rather than one per query.
   *
   * Never on a transaction: resolving reads the catalog on another
   * connection, which a pool of one has not got while the transaction holds
   * it. A lookup there uses the name this process last found, and one that
   * name fails for finds the other on its own connection (`lookingUp`).
   */
  protected override async resolveRegistryTableName(): Promise<string> {
    const noted = notedRegistryName(this.adapter);
    if (noted !== undefined && this.adapter.transactionOpenInFlow()) {
      return noted;
    }
    const name = await resolveFieldGroupRegistryName(this.adapter);
    noteRegistryName(this.adapter, name);
    return name;
  }

  /**
   * One lookup of the registry, following it when the storage migration moved it
   * (`lookingUpRegistry`). Here rather than at each caller, since every one of them meets it: a
   * write asks for definitions long before it reaches the field group's own rows.
   */
  private lookingUp<T>(
    executor: unknown,
    lookup: () => Promise<T>
  ): Promise<T> {
    return lookingUpRegistry({ adapter: this.adapter, executor, lookup });
  }

  protected override getRecordBySlug(
    slug: string,
    executor?: unknown,
    forRead = false
  ): Promise<DynamicFieldGroupRecord | null> {
    return this.lookingUp(executor, () =>
      super.getRecordBySlug(slug, executor, forRead)
    );
  }

  protected override listStored<T>(
    view: (rows: readonly Readonly<Record<string, unknown>>[]) => T,
    options: { forWrite?: boolean } = {}
  ): Promise<T> {
    return this.lookingUp(undefined, () => super.listStored(view, options));
  }

  protected getSearchColumns(): string[] {
    return ["slug", "label"];
  }

  async getComponentBySlug(
    slug: string,
    executor?: unknown
  ): Promise<DynamicFieldGroupRecord | null> {
    return this.getRecordBySlug(slug, executor);
  }

  async getComponent(
    slug: string,
    executor?: unknown
  ): Promise<DynamicFieldGroupRecord> {
    return this.getRecordOrThrow(slug, executor);
  }

  /**
   * The component's registry row as stored, past the registry row cache: for a schema save, which
   * decides from the stored row and re-reads it to learn whether its own write landed.
   */
  async getComponentForWrite(slug: string): Promise<DynamicFieldGroupRecord> {
    return this.lookingUp(undefined, () => this.getRecordForWrite(slug));
  }

  /**
   * The component's registry row as stored, or null if missing, past the registry row cache: for a
   * schema save of something that uses the component, which plans its DDL from the component's
   * stored table.
   */
  async findComponentForWrite(
    slug: string
  ): Promise<DynamicFieldGroupRecord | null> {
    return this.lookingUp(undefined, () => this.findRecordForWrite(slug));
  }

  async getAllComponents(
    options?: ListComponentsOptions
  ): Promise<DynamicFieldGroupRecord[]> {
    return this.lookingUp(undefined, () => this.getAllRecords(options));
  }

  /**
   * Every stored field group with only its slug and fields read, as stored rather than cached:
   * what a save's cycle check judges the saved definition against.
   */
  async getAllFieldLists(): Promise<DynamicFieldGroupRecord[]> {
    return this.lookingUp(undefined, () =>
      this.getAllRecordsWithColumns(["fields"], { forWrite: true })
    );
  }

  /**
   * The columns of every stored field group's table whose names are not their fields' declared
   * ones: what a save asks before it reads a definition to find a value sent under one.
   * Kept as the registry's rows are, and read again once any registry write is made; undefined
   * while a transaction is open, where nothing kept may be served.
   */
  async getColumnsNamedApart(): Promise<readonly string[] | undefined> {
    if (this.adapter.transactionOpenInFlow()) return undefined;
    const { columns } = await cachedRegistryRow(
      this.adapter,
      "field-group-columns-named-apart",
      "",
      async () => ({
        columns: [
          ...new Set(
            (await this.getAllFieldLists()).flatMap(({ fields }) =>
              columnsNamedApart(fields ?? [])
            )
          ),
        ],
      })
    );
    return columns;
  }

  /**
   * Every stored field group's table: where a row placed under a field-group instance can be,
   * whatever the definitions place now. Read on `executor` when a write's transaction supplies
   * one, so the read waits on no second connection, and as stored rather than cached.
   */
  async getAllTableNames(executor?: unknown): Promise<string[]> {
    return this.lookingUp(executor, () => this.storedTableNames(executor));
  }

  /**
   * Every stored field group's slug, table and fields, read on `executor` as
   * {@link getAllTableNames} reads the tables, through the same lookup and the
   * same deserializing: for work inside a write's transaction that needs each
   * group's definition beside its table, such as finding the rows of other
   * entries' field groups that point at an entry being deleted.
   */
  async getAllDefinitionsOn(
    executor?: unknown
  ): Promise<{ slug: string; tableName: string; fields: unknown[] }[]> {
    return this.lookingUp(executor, () => this.storedDefinitions(executor));
  }

  private async storedDefinitions(
    executor?: unknown
  ): Promise<{ slug: string; tableName: string; fields: unknown[] }[]> {
    try {
      const rows = await this.adapter.select<Record<string, unknown>>(
        await this.resolveRegistryTableName(),
        { columns: ["slug", "table_name", "fields"] },
        executor
      );
      return rows.flatMap(row => {
        const record = this.deserializeRecord(row);
        return typeof record.tableName === "string" && record.tableName !== ""
          ? [
              {
                slug: record.slug,
                tableName: record.tableName,
                fields: Array.isArray(record.fields) ? [...record.fields] : [],
              },
            ]
          : [];
      });
    } catch (error) {
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  private async storedTableNames(executor?: unknown): Promise<string[]> {
    try {
      const rows = await this.adapter.select<Record<string, unknown>>(
        await this.resolveRegistryTableName(),
        { columns: ["slug", "table_name"] },
        executor
      );
      return rows
        .map(row => this.deserializeRecord(row).tableName)
        .filter(
          (name): name is string => typeof name === "string" && name !== ""
        );
    } catch (error) {
      if (NextlyError.is(error)) throw error;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  async listComponents(
    options?: ListComponentsOptions
  ): Promise<ListComponentsResult> {
    return this.listRecords(options);
  }

  async isLocked(slug: string): Promise<boolean> {
    return this.checkIsLocked(slug);
  }

  async updateMigrationStatus(
    slug: string,
    status: FieldGroupMigrationStatus,
    migrationId?: string
  ): Promise<void> {
    return this.updateRecordMigrationStatus(slug, status, migrationId);
  }

  async updateMigrationStatusWithVerification(
    slug: string,
    tableName: string
  ): Promise<{ verified: boolean; status: FieldGroupMigrationStatus }> {
    return this.updateMigrationStatusWithTableVerification(slug, tableName);
  }

  async getPendingMigrations(): Promise<DynamicFieldGroupRecord[]> {
    return this.getRecordsWithPendingMigrations();
  }

  /**
   * Register a new Component in the registry.
   *
   * @throws NextlyError(DUPLICATE) if a Component with the same slug already exists.
   * @throws NextlyError(DATABASE_ERROR) on insert failure.
   */
  async registerComponent(
    data: DynamicFieldGroupInsert
  ): Promise<DynamicFieldGroupRecord> {
    this.logger.debug("Registering Component", { slug: data.slug });

    const existing = await this.findRecordForWrite(data.slug);
    if (existing) {
      // Names only the slug the caller asked for, which tells it nothing it did not send; what else
      // the conflict involves stays in logContext for operator visibility.
      throw NextlyError.duplicate({
        message: `The field group "${data.slug}" could not be created: its name is already taken.`,
        logContext: { reason: "component-slug-conflict", slug: data.slug },
      });
    }

    const now = this.formatDateForDb();
    // Store the caller-resolved physical name verbatim. Callers derive it under
    // the site's naming (`field-group-storage-names`); re-prefixing here would desync the registry
    // from the table the schema layer creates.
    const tableName = data.tableName;
    const record: Record<string, unknown> = {
      id: this.generateId(),
      slug: data.slug,
      label: data.label,
      table_name: tableName,
      description: data.description,
      fields: JSON.stringify(data.fields),
      admin: data.admin ? JSON.stringify(data.admin) : null,
      source: data.source,
      locked: (data.locked ?? isConfigOwnedSource(data.source)) ? 1 : 0,
      // i18n: persist the localized flag so embedded instances route translatable
      // fields to the companion `comp_<slug>_locales` table.
      localized: data.localized === true ? 1 : 0,
      config_path: data.configPath,
      schema_hash: data.schemaHash,
      schema_version: data.schemaVersion ?? 1,
      migration_status: data.migrationStatus ?? "pending",
      last_migration_id: data.lastMigrationId,
      created_by: data.createdBy,
      created_at: now,
      updated_at: now,
    };

    try {
      const table = await this.resolveRegistryTableName();
      // With the stored schema version's count (`writeRegistry`).
      const result = await this.writeRegistry(() =>
        this.adapter.insert<DynamicFieldGroupRecord>(table, record, {
          returning: "*",
        })
      );
      // The cached registry row is now out of date.
      clearRegistryRowCache();

      this.logger.info("Component registered", {
        slug: data.slug,
        source: data.source,
      });

      return this.deserializeRecord(result);
    } catch (error) {
      // Spec §8.2 — DB errors map to NextlyError via fromDatabaseError, which
      // produces generic public messages and rich logContext (dbKind, dbCode).
      // Normalise raw driver errors via toDbError(dialect) first so the kind
      // is preserved instead of collapsing to INTERNAL_ERROR.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  async registerComponentInTransaction(
    tx: TransactionContext,
    data: DynamicFieldGroupInsert
  ): Promise<DynamicFieldGroupRecord> {
    const existing = await tx.selectOne<DynamicFieldGroupRecord>(
      await this.resolveRegistryTableName(),
      {
        where: this.whereEq("slug", data.slug),
      }
    );

    if (existing) {
      // As in registerComponent: generic public message, slug in logContext.
      throw NextlyError.duplicate({
        logContext: { reason: "component-slug-conflict", slug: data.slug },
      });
    }

    const now = this.formatDateForDb();
    // Same contract as registerComponent: the caller resolves the physical name.
    const tableName = data.tableName;
    const record: Record<string, unknown> = {
      id: this.generateId(),
      slug: data.slug,
      label: data.label,
      table_name: tableName,
      description: data.description,
      fields: JSON.stringify(data.fields),
      admin: data.admin ? JSON.stringify(data.admin) : null,
      source: data.source,
      locked: (data.locked ?? isConfigOwnedSource(data.source)) ? 1 : 0,
      // i18n: persist the localized flag so embedded instances route translatable
      // fields to the companion `comp_<slug>_locales` table.
      localized: data.localized === true ? 1 : 0,
      config_path: data.configPath,
      schema_hash: data.schemaHash,
      schema_version: data.schemaVersion ?? 1,
      migration_status: data.migrationStatus ?? "pending",
      last_migration_id: data.lastMigrationId,
      created_by: data.createdBy,
      created_at: now,
      updated_at: now,
    };

    const result = await tx.insert<DynamicFieldGroupRecord>(
      await this.resolveRegistryTableName(),
      record,
      { returning: "*" }
    );
    // The stored schema version's count moves in the caller's transaction.
    await this.countWriteOn(tx);
    // The cached registry row is now out of date.
    clearRegistryRowCache();

    return this.deserializeRecord(result);
  }

  /**
   * Update a Component's metadata.
   *
   * @throws NextlyError(NOT_FOUND) when no Component matches the slug.
   * @throws NextlyError(FORBIDDEN) when the Component is locked and the source is neither "code" nor a plugin's.
   */
  async updateComponent(
    slug: string,
    data: ComponentUpdate,
    options?: UpdateComponentOptions
  ): Promise<DynamicFieldGroupRecord> {
    this.logger.debug("Updating Component", { slug });

    const existing = await this.getRecordForWrite(slug);

    refuseChangeOutsideCode(existing, slug, options?.source);

    const updateData = this.buildComponentUpdateColumns(data);

    // 🔴 The version advances when the PHYSICAL SHAPE changes, not when `fields` happens to be
    // present. `schema_version` is an optimistic lock: `assertSchemaVersionMatch` rejects a save
    // whose editor was loaded before someone else changed the schema, so anything that moves
    // storage has to invalidate an in-flight editor.
    //
    // Toggling `localized` moves every translatable column between the main table and
    // `comp_<slug>_locales`. Tying the bump to `fields` alone left that transition invisible to the
    // guard: a preview taken beforehand still matched, and applying it wrote a stale field set over
    // a shape that had already moved. `applyComponentSchemaChanges` bumps after the same physical
    // transition, so this is two paths performing one move and only one of them advancing the lock.
    //
    // Compared against the STORED value rather than merely being present, so a request that resends
    // the current setting does not invalidate every open editor for no reason.
    const localizationChanged =
      data.localized !== undefined &&
      (data.localized === true) !== (existing.localized === true);

    if (
      data.fields ||
      localizationChanged ||
      options?.invalidateSchemaVersion
    ) {
      // One increment however many reasons applied: the row moved to the next version, once.
      updateData.schema_version = existing.schemaVersion + 1;
    }

    try {
      // With the stored schema version's count (`updateRowBySlug`).
      const results = await this.updateRowBySlug<DynamicFieldGroupRecord>(
        await this.resolveRegistryTableName(),
        slug,
        updateData
      );

      if (results.length === 0) {
        // Generic "Not found."; slug in logContext.
        throw NextlyError.notFound({ logContext: { slug } });
      }

      this.logger.info("Component updated", { slug });

      return this.deserializeRecord(results[0]);
    } catch (error) {
      // Preserve already-mapped NextlyErrors (the notFound above, or a
      // forbidden from the locked-check). Anything else is a raw DB error.
      // Normalise raw driver errors first so unique/fk/etc. produce the right kind.
      if (NextlyError.is(error)) {
        throw error;
      }
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * The column writes an update carries, shared by the unconditional and the conditional update.
   *
   * Everything EXCEPT `schema_version`: the two callers derive the version differently — one from
   * the row it just read, one from the version its caller's decision was computed against — and
   * that arithmetic is the whole difference between them, so it stays at the call sites while the
   * column mapping lives once here.
   */
  private buildComponentUpdateColumns(
    data: ComponentUpdate
  ): Record<string, unknown> {
    const updateData: Record<string, unknown> = {
      updated_at: this.formatDateForDb(),
    };

    if (data.label !== undefined) {
      updateData.label = data.label;
    }

    if (data.description !== undefined) {
      updateData.description = data.description;
    }

    if (data.fields) {
      updateData.fields = JSON.stringify(data.fields);
      updateData.migration_status = data.migrationStatus || "pending";
    } else if (data.migrationStatus !== undefined) {
      // How far a schema change GOT is not a property of the field list, and coupling the two made
      // it unwritable on its own. That left the one caller who has an outcome and nothing else to
      // say — a write that failed after its DDL committed — unable to record it, so a row went on
      // describing a shape the tables no longer have with nothing marking the divergence.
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

    // i18n: persist the Internationalization flag on update. Previously omitted, so a component
    // toggled localized in the UI (or a code-first sync flag flip) could never update the column
    // — only registerComponent (create) ever wrote it. Mirrors the collection/single registries.
    if (data.localized !== undefined) {
      updateData.localized = data.localized === true ? 1 : 0;
    }

    if (data.configPath !== undefined) {
      updateData.config_path = data.configPath;
    }

    // Only ever supplied by the legacy-pointer repair, which has verified the
    // derived table exists and the stored one does not.
    if (data.tableName !== undefined) {
      updateData.table_name = data.tableName;
    }

    return updateData;
  }

  /**
   * Update a Component only if its `schema_version` is still the one the caller decided from.
   *
   * A compare-and-set: the WHERE clause carries the expected version, so the DATABASE decides in
   * one statement whether the row still is what the caller believed — there is no read between the
   * decision and the write for another writer, or a transient failure, to slip through. The two
   * callers this exists for both hold a decision computed against a version they read earlier: a
   * divergence marker that must not stamp a row the original write reached after all, and a
   * reconcile whose repair must not overwrite an edit that landed while it was planning.
   *
   * `{ matched: false }` is a THIRD outcome, not an error: the row at that version no longer
   * exists, because it advanced or because it was deleted. The two are indistinguishable without
   * another read — which is exactly the dependency this method removes — and every caller treats
   * them the same way: the decision is stale, do not write, re-derive. It is not squeezed into the
   * NOT_FOUND throw, whose meaning here would be false for the commoner (advanced) case.
   *
   * The version ALWAYS advances, to `expectedSchemaVersion + 1`, computed against the value the
   * WHERE pins rather than a fresh read.
   *
   * 🔴 That advance is also what keeps the matched count trustworthy on MySQL, which counts CHANGED
   * rows rather than matched ones: a matching write always moves `schema_version`, so matched
   * implies changed — see `DrizzleAdapter.updateCount`. `updated_at` moves on every write too and
   * masks the distinction in ordinary use, which is why the version is the one to rely on: it is
   * strictly monotonic, while two writes inside a single timestamp tick carry the SAME `updated_at`
   * and would leave an all-identical payload counting zero. Do not remove either without the other.
   *
   * No returned row, deliberately. On a dialect without RETURNING a returning read re-runs the
   * WHERE — whose version this write just moved past — so a landed write would read back as
   * missing. The caller already knows the whole write it requested; there is nothing a read-back
   * could add except a second query able to fail after the first committed.
   */
  async updateComponentIfVersion(
    slug: string,
    data: Partial<DynamicFieldGroupInsert>,
    expectedSchemaVersion: number,
    options?: UpdateComponentOptions
  ): Promise<{ matched: true; newSchemaVersion: number } | { matched: false }> {
    this.logger.debug("Conditionally updating Component", {
      slug,
      expectedSchemaVersion,
    });

    const existing = await this.getRecordForWrite(slug);

    refuseChangeOutsideCode(existing, slug, options?.source);

    const updateData = this.buildComponentUpdateColumns(data);
    const newSchemaVersion = expectedSchemaVersion + 1;
    updateData.schema_version = newSchemaVersion;

    try {
      const table = await this.resolveRegistryTableName();
      // With the stored schema version's count (`writeRegistry`), moved only
      // where the row matched.
      const matched = await this.writeRegistry(
        () =>
          this.adapter.updateCount(table, updateData, {
            and: [
              { column: "slug", op: "=", value: slug },
              // 🔴 The Drizzle PROPERTY name, not the database column name. A WHERE clause is
              // resolved against the table object's properties, while the SET payload above is
              // mapped from snake_case by `mapDataToColumnNames` — so the two halves of this one
              // statement legitimately spell the same column differently, and `schema_version` here
              // raises "Column not found" rather than matching nothing.
              {
                column: "schemaVersion",
                op: "=",
                value: expectedSchemaVersion,
              },
              // 🔴 The lock state belongs IN the predicate, not only in the read above. Ownership can
              // change without the version moving — a code sync claiming an existing UI group sets
              // `locked` through the admin-only branch — so a caller that read the row unlocked still
              // satisfies a version-only predicate and overwrites a definition that is now owned by a
              // config file. Pinning it here makes the check and the write one statement, which is
              // the whole reason this method exists rather than a read followed by an update.
              //
              // Only for a caller that is neither code nor a plugin: either IS the owner, and the
              // read above already permits it, so requiring `locked = false` there would refuse
              // every code sync.
              // Safe as an equality because the column is NOT NULL with a default, so there is no
              // third state for it to miss.
              ...(!isConfigOwnedSource(options?.source)
                ? [{ column: "locked", op: "=" as const, value: false }]
                : []),
            ],
          }),
        count => count > 0
      );
      // The cached registry row is now out of date.
      clearRegistryRowCache();

      if (matched === 0) {
        this.logger.info("Component conditional update did not match", {
          slug,
          expectedSchemaVersion,
        });
        return { matched: false };
      }

      this.logger.info("Component updated", { slug });
      return { matched: true, newSchemaVersion };
    } catch (error) {
      // Preserve already-mapped NextlyErrors; anything else is a raw DB error.
      if (NextlyError.is(error)) {
        throw error;
      }
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * Delete a Component: its nested instances, its translations, its table and
   * its registry row.
   *
   * Every way a field group is deleted reaches this method (the Builder and
   * the schema route), so the check that nothing depends on it
   * lives here. It holds the schema lock from the check to the last drop: a
   * Builder save that places the field group, or a migration that keys its
   * table, cannot land between the two and be dropped with it.
   */
  async deleteComponent(slug: string): Promise<SharedTables | undefined> {
    const { withSchemaChangeExcluded } = await import(
      "../../schema/services/schema-change-exclusion"
    );
    return withSchemaChangeExcluded(
      {
        adapter: this.adapter,
        logger: this.logger,
        label: `delete field group "${slug}"`,
        migrationsDir: this.builderSave?.migrationsDir,
        issuesDdl: true,
      },
      settledBefore => this.deleteComponentExcluded(slug, settledBefore)
    );
  }

  private async deleteComponentExcluded(
    slug: string,
    settledBefore: readonly SettledSave[] = []
  ): Promise<SharedTables | undefined> {
    this.logger.debug("Deleting Component", { slug });

    const existing = await this.findRecordForWrite(slug);
    if (existing === null) {
      // A delete asked again after one stopped part-way on MySQL: the settle before this one found
      // its drops applied and finished it, removing the registry row. What was asked is done, so it
      // is answered as deleted; a field group that was never there is still not found.
      if (
        settledBefore.some(
          save =>
            save.kind === "fieldGroup" &&
            save.slug === slug &&
            save.removed === true
        )
      ) {
        this.logger.info("Component deleted", { slug });
        return undefined;
      }
      throw NextlyError.notFound({
        logContext: { entity: this.resourceType, slug },
      });
    }

    if (existing.locked) {
      // Defined in code, as the caller is told; the slug goes to the log.
      throw NextlyError.definedInCode({
        thing: "component",
        change: "delete",
        logContext: { reason: "component-locked-for-delete", slug },
      });
    }

    // Before anything is torn down: a field that places it, a declared key
    // into its tables, or another owner's element on them refuses the delete
    // by name, and so does any of those that cannot be read.
    await this.assertNothingDependsOn(slug, existing.tableName);
    // Its translations table stays where something else uses it, whichever step would drop it.
    const shared = await sharedCompanionsOf({
      adapter: this.adapter,
      logger: this.logger,
      going: [
        {
          entityType: "fieldGroup",
          entitySlug: slug,
          table: existing.tableName,
          fields: [],
        },
      ],
    });
    const keeps = new Set(shared.stays.keys());

    // Where a Builder save writer is set up, the delete is written as the field group's migration,
    // inside this same exclusion, so every entry point that deletes one (the Builder, the REST
    // route) leaves no snapshot still recording its tables. Loaded on demand: the
    // writer reaches much of the schema machinery, and this registry is imported early.
    const { checkEntitySaveHistory, entitySaveDeps, writeEntityDelete } =
      await import("../../schema/builder-save/entity-save");
    const { fieldGroupEntity } = await import(
      "../../schema/builder-save/stored-entity"
    );
    const deps = entitySaveDeps(this.builderSave, this.adapter, this.logger);
    // The history checks a save makes, before anything is torn down.
    await checkEntitySaveHistory(deps);

    try {
      await writeEntityDelete(
        deps,
        {
          kind: "fieldGroup",
          slug,
          stored: fieldGroupEntity(existing),
          keepsTables: keeps,
        },
        committed =>
          this.removeComponent(slug, existing.tableName, keeps, committed),
        // A failure undone whole changed nothing, so the delete's files are withdrawn with it.
        { rollsBackWhole: this.dialect !== "mysql" }
      );

      this.logger.info("Component deleted", { slug });
      return sharedTablesOf(shared);
    } catch (error) {
      // Preserve mapped NextlyErrors thrown from the locked / has-references
      // checks above and the writer; raw DB errors map via fromDatabaseError. Normalise raw
      // driver errors via toDbError(dialect) first so the kind is preserved.
      if (NextlyError.is(error)) {
        throw error;
      }
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
  }

  /**
   * The field group's data, translations, table and registry row, removed in that order.
   *
   * On PostgreSQL and SQLite all of it runs in one transaction, as a collection's delete does:
   * those databases undo a table drop with the rest, so a failure at any step leaves the whole
   * field group, its translations and its row. MySQL commits each drop as it runs, and what ran
   * before it, so there the steps run one by one; a failure part way leaves the row, and retrying
   * the delete (every step is existence-guarded) finishes it.
   */
  private async removeComponent(
    slug: string,
    tableName: string,
    keeps: ReadonlySet<string>,
    // Called once the delete's one transaction has committed: where it runs in one.
    committed: () => void = () => undefined
  ): Promise<void> {
    const table = await this.resolveRegistryTableName();
    if (this.dialect === "mysql") {
      await this.tearDownAndDrop(this.adapter, slug, tableName, keeps);
      // PG RETURNING-less DELETE always returns 0 rows, so no post-delete count check.
      // With the stored schema version's count (`writeRegistry`).
      await this.writeRegistry(() =>
        this.adapter.delete(table, this.whereEq("slug", slug))
      );
    } else {
      const [
        { teardownAdapterIn },
        { forgetCompanionReadiness },
        { deleteTransactionInTries },
      ] = await Promise.all([
        import("../../collections/services/teardown-adapter-in-transaction"),
        import("../../i18n/runtime/companion-readiness"),
        import("../../collections/services/delete-transaction-tries"),
      ]);
      // In tries for a busy table: a try whose wait for a held table ended rolled back whole.
      await deleteTransactionInTries(
        this.adapter,
        `delete field group "${slug}"`,
        line => this.logger.warn(line),
        async tx => {
          await this.tearDownAndDrop(
            teardownAdapterIn(this.adapter, tx),
            slug,
            tableName,
            keeps
          );
          const removed = await tx.delete(table, this.whereEq("slug", slug));
          // The row this delete read, not removed (a row-level rule or a trigger keeping it), would
          // describe storage this transaction dropped: refused here, so the drops roll back with it
          // and the field group stays whole. The transaction's own delete counts its rows on every
          // dialect.
          if (removed === 0) {
            throw NextlyError.conflict({
              reason: "state",
              message:
                "The field group's registry entry could not be removed, so nothing was deleted. Check " +
                "what keeps the entry (a row-level rule or a trigger on the registry), then delete again.",
              logContext: {
                reason: "field-group-registry-row-not-removed",
                slug,
              },
            });
          }
          // The stored schema version's count, on the same transaction.
          await this.countWriteOn(tx);
        }
      );
      // The delete is the database's from here: a failure of what follows it no longer undoes it.
      committed();
      // Committed: this process serves the new version at once rather than after its read
      // interval, as a registry write's commit does (`writeRegistryRows`).
      bumpSchemaVersion();
      // What the teardown recorded about the translations table it dropped was recorded against
      // the transaction's adapter, so it is forgotten here against this one, once the drop is
      // durable: a field group made again under the name starts from nothing remembered.
      forgetCompanionReadiness(this.adapter, `${tableName}_locales`);
    }
    // The cached registry row is now out of date: cleared once the removal has committed.
    clearRegistryRowCache();
  }

  /**
   * Remove the field group's nested data and translations, then drop its table, through
   * `adapter`: the adapter itself, or one bound to the delete's transaction.
   */
  private async tearDownAndDrop(
    adapter: TeardownAdapter,
    slug: string,
    tableName: string,
    keeps: ReadonlySet<string>
  ): Promise<void> {
    // Tear down the localization artifacts BEFORE the main table: the companion
    // `_locales` table holds an FK to this table's `id`, so dropping the main table
    // first would orphan it (Postgres CASCADE) or fail outright (MySQL). This also
    // purges the component's rows from the shared `nextly_i18n_archive`.
    // A component can host other components. Those nested instances point at THIS
    // table via `_parent_table`, so dropping it below would strand them. Deletion is
    // blocked while anything references this component, but nothing blocks the reverse
    // direction, so the nested rows are this delete's responsibility.
    await teardownEntityComponentData({ adapter, parentTable: tableName });

    await teardownEntityI18n({
      kind: "fieldGroup",
      adapter,
      slug,
      tableName,
      keepsTable: keeps.has(`${tableName}_locales`),
    });

    // Drop the data table after its dependents, since both hold references into it.
    // IF EXISTS so the delete is safe where the table was never created; CASCADE on
    // PostgreSQL for any dependent objects.
    this.logger.debug("Dropping component table", { tableName });
    await adapter.dropTable(tableName, {
      ifExists: true,
      cascade: this.dialect === "postgresql",
    });
    this.logger.info("Component table dropped", { tableName });
  }

  /**
   * Sync code-first Components with the registry.
   */
  async syncCodeFirstComponents(
    configs: CodeFirstComponentConfig[]
  ): Promise<SyncComponentResult> {
    this.logger.info("Syncing code-first Components", {
      count: configs.length,
    });

    const result: SyncComponentResult = {
      created: [],
      updated: [],
      unchanged: [],
      errors: [],
      tableNames: {},
    };

    for (const config of configs) {
      try {
        const recorded = await this.findRecordForWrite(config.slug);
        // Whose the row is, before anything below can leave the rest of it as it is.
        const existing = recorded && (await this.claimedBy(config, recorded));
        const claimed = existing !== recorded;
        const schemaHash = calculateSchemaHash(config.fields);
        // The pointer decision `writeRecordedComponent` shares: a stored name
        // that differs from the derived one is repaired or reported, never
        // repointed at storage that holds data.
        const pointer = await this.codeFirstTablePointer(config.slug, existing);
        if (!pointer.matches) {
          // Recording it as a sync error surfaces it on every boot until a
          // migration resolves it.
          result.errors.push({
            slug: config.slug,
            error:
              `Registry table '${pointer.storedTableName}' does not match the derived ` +
              `'${pointer.desiredTableName}'. Storage is not repointed automatically; run a ` +
              `migration to move the data.`,
          });
          continue;
        }
        const { desiredTableName, repairedTableName } = pointer;
        // The name the row holds once this sync writes it: the stored one, the repaired one, or
        // the one a new group is created under.
        result.tableNames[config.slug] = desiredTableName;
        if (!existing) {
          await this.registerComponent({
            ...declaredComponentRegistration(
              config,
              schemaHash,
              desiredTableName
            ),
            source: config.source,
            locked: true,
            configPath: config.configPath,
          });
          result.created.push(config.slug);
        } else {
          // 🔴 Clear a `diverged` mark BEFORE deciding what this sync writes, because that state
          // is otherwise a dead end for a code-managed group: the admin refuses it for being
          // locked and this path is refused for being diverged, so neither direction can reach it.
          // The sync is the right caller — it holds the config file, which IS the definition for a
          // locked group — and `fromCode` is what lets the repair past the lock check.
          //
          // Best effort, and deliberately so: the repair describes the row against its tables,
          // while the write below describes it against the config file. If the repair cannot
          // decide (it refuses on genuinely ambiguous tables) the error is RECORDED and the sync
          // continues to the next component, leaving the mark in place rather than failing every
          // remaining component behind one unrepairable row.
          if (existing.migrationStatus === "diverged") {
            try {
              const { reconcileFieldGroup } = await import(
                "./field-group-reconcile-service"
              );
              await reconcileFieldGroup({
                registry: this,
                adapter: this.adapter,
                logger: this.logger,
                slug: config.slug,
                fromCode: true,
              });
              this.logger.info(
                "[FieldGroups] Cleared a diverged mark on a code-managed field group",
                { slug: config.slug }
              );
            } catch (reconcileError) {
              const detail =
                reconcileError instanceof Error
                  ? reconcileError.message
                  : String(reconcileError);
              this.logger.error(
                "[FieldGroups] Could not clear the diverged mark on a code-managed field group",
                { slug: config.slug, error: detail }
              );
              result.errors.push({ slug: config.slug, error: detail });
              continue;
            }
          }
          // 🔴 The row is RE-READ when the repair above rewrote it, because the decision below
          // compares the config against the record and the record is no longer the one in hand.
          // The repair writes fields, hash, localization and version from the LIVE TABLES; the
          // stale copy still describes what the config happens to say, so the comparison reports
          // "unchanged" and no table work is queued — leaving the mark cleared over a registry that
          // describes the tables and a config that describes something else, which is the exact
          // divergence this sync exists to close.
          const settled =
            existing.migrationStatus === "diverged"
              ? await this.getRecordForWrite(config.slug)
              : existing;

          await this.syncExistingCodeFirstComponent({
            config,
            existing: settled,
            schemaHash,
            repairedTableName,
            claimed,
            result,
          });
        }
      } catch (error) {
        result.errors.push({
          slug: config.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.logger.info("Code-first Component sync complete", {
      created: result.created.length,
      updated: result.updated.length,
      unchanged: result.unchanged.length,
      errors: result.errors.length,
    });

    return result;
  }

  /**
   * Write the config file's definition onto a component the registry already holds.
   *
   * Extracted so the divergence repair above reads as one step rather than being buried in the
   * branch it guards; WHAT to write is `codeFirstSyncStep`'s decision, shared with
   * `writeRecordedComponent`.
   */
  private async syncExistingCodeFirstComponent(args: {
    config: CodeFirstComponentConfig;
    existing: DynamicFieldGroupRecord;
    schemaHash: string;
    repairedTableName: string | undefined;
    /** Whether the sync gave the row to this declaration (`claimedBy`). */
    claimed: boolean;
    result: SyncComponentResult;
  }): Promise<void> {
    const { config, existing, schemaHash, repairedTableName, result } = args;
    const step = this.codeFirstSyncStep(
      config,
      existing,
      schemaHash,
      repairedTableName
    );
    if (step === "update") {
      // Judged as a collection's row is: only a schema change (hash or localization) leaves the
      // row pending. Help text or a repaired table pointer changes no column, so the row keeps
      // the status it had; writing the field list alone would otherwise mark it pending.
      const schemaChanged = codeFirstSchemaChanged(
        config,
        existing,
        schemaHash
      );
      await this.updateComponent(
        config.slug,
        {
          ...declaredComponentRow(config, schemaHash, repairedTableName),
          configPath: config.configPath,
          locked: true,
          ...(schemaChanged
            ? {}
            : { migrationStatus: existing.migrationStatus }),
        },
        { source: config.source }
      );
      result.updated.push(config.slug);
    } else if (step === "metadata") {
      await this.updateComponent(
        config.slug,
        { ...declaredComponentMetadata(config), locked: true },
        { source: config.source }
      );
      result.updated.push(config.slug);
    } else if (args.claimed) {
      result.updated.push(config.slug);
    } else {
      result.unchanged.push(config.slug);
    }
  }

  /**
   * Gives each row of `declared` to its declaration, where that takes it from another owner
   * (`declarationTakesRow`). `nextly db:sync` asks it before its push, so a push that is refused
   * leaves no row recorded as another's.
   */
  async claimDeclared(
    declared: readonly Pick<CodeFirstComponentConfig, "slug" | "source">[]
  ): Promise<void> {
    const recorded = new Map(
      (await this.getAllComponents()).map(row => [row.slug, row])
    );
    for (const config of declared) {
      const row = recorded.get(config.slug);
      if (row !== undefined) await this.claimedBy(config, row);
    }
  }

  /**
   * `recorded`, given to `config`'s declaration where that takes it from another owner
   * (`declarationTakesRow`). Asked before anything that can leave the row as it is, so a field
   * group whose table cannot be brought in line is still recorded as whose it is.
   */
  private async claimedBy(
    config: Pick<CodeFirstComponentConfig, "slug" | "source">,
    recorded: DynamicFieldGroupRecord
  ): Promise<DynamicFieldGroupRecord> {
    if (!declarationTakesRow(config.source, recorded)) return recorded;
    await this.claimRow(
      await this.resolveRegistryTableName(),
      config.slug,
      recorded.source,
      config.source
    );
    return { ...recorded, source: config.source, locked: true };
  }

  /**
   * What a code-first sync does with `config` on a component the registry
   * already holds: write a schema change through (`update`: the table pointer is
   * repaired, the fields changed by hash, or localization flipped), write only
   * its label, description and admin options (`metadata`), as a collection's
   * and a Single's are written, or leave it (`unchanged`).
   *
   * The one decision of it: `syncCodeFirstComponents` and
   * `writeRecordedComponent` both act on it, so a start and `nextly migrate`
   * agree on what matching means.
   */
  private codeFirstSyncStep(
    config: CodeFirstComponentConfig,
    existing: DynamicFieldGroupRecord,
    schemaHash: string,
    repairedTableName: string | undefined
  ): "update" | "metadata" | "unchanged" {
    if (
      repairedTableName !== undefined ||
      codeFirstSchemaChanged(config, existing, schemaHash) ||
      // Field settings the hash omits (help text, placeholder, hidden): the
      // stored field list carries them, so a change to one alone rewrites it.
      fieldSettingsChanged(config.fields, existing.fields)
    ) {
      return "update";
    }
    // Label, description and admin options, as a collection's and a
    // Single's are compared: a change to one alone is still written.
    if (
      config.label !== existing.label ||
      (config.description ?? null) !== (existing.description ?? null) ||
      this.adminConfigChanged(config.admin, existing.admin)
    ) {
      return "metadata";
    }
    return "unchanged";
  }

  /**
   * Where a code-first component's stored table pointer stands against the
   * table its slug derives.
   *
   * A stored name the slug derives under either naming is used as stored. A
   * new component takes the name its slug derives under the naming this site's
   * storage is on (`field-group-storage-names`): `comp_` + normalized slug on a
   * site that has not migrated, `fg_` + normalized slug on one that has and on
   * a new site. Resolved before the existence check so a stored name that drifted from it is
   * reconciled rather than left addressing a table the schema layer never
   * created.
   *
   * A component's stored table name is never changed to address other
   * storage. Repointing an existing component at different storage moves no
   * data, and the paths that generate DDL do not all have the registry
   * available — the offline migration generator has no database connection at
   * all — so a divergence between the configured name and the stored one
   * cannot be honoured consistently. Moving a registered component to
   * different storage is a migration, not a config edit. Reported rather than
   * passed over (`matches: false`): registry-backed reads, filters and teardown
   * all follow the stored name, so a mismatch means they address a table the
   * schema layer is not maintaining.
   *
   * Any difference is treated the same way, casing included. Derived names are
   * always lowercase, so a stored pointer differing only in case is a legacy or
   * hand-edited row rather than a supported state, and whether two spellings
   * are one table is server configuration that cannot be inferred from the
   * catalog: a single listed spelling means the other does not exist, not that
   * the server folded them.
   */
  private async codeFirstTablePointer(
    slug: string,
    existing: DynamicFieldGroupRecord | null
  ): Promise<CodeFirstTablePointer> {
    // A stored name the slug derives under either naming is the group's own storage: a group
    // created before the storage migration and moved by it carries the current name, one created
    // by an earlier release the legacy name. It is used as stored, never derived again — deriving
    // the legacy name for a migrated group is what made every sync on a migrated site skip it.
    if (existing !== null && isDerivedTableName(slug, existing.tableName)) {
      return {
        matches: true,
        desiredTableName: existing.tableName,
        repairedTableName: undefined,
      };
    }
    // A new group, or a stored name the slug does not derive: the name a new group takes on this
    // site, under the naming its storage is on.
    const { naming } = await resolveFieldGroupStorageNames(this.adapter);
    const desiredTableName = fieldGroupTableNameFor(naming, slug);
    if (existing === null) {
      return { matches: true, desiredTableName, repairedTableName: undefined };
    }
    // One mismatch is repairable without moving anything: the stored name
    // addresses no table while the configured one does. That is a row written
    // before names resolved canonically — the data has always been in the
    // configured table — so correcting the pointer converges the registry onto
    // the config rather than leaving them divergent.
    const [storedExists, desiredExists] = await Promise.all([
      this.adapter.tableExists(existing.tableName),
      this.adapter.tableExists(desiredTableName),
    ]);
    if (!storedExists && desiredExists) {
      this.logger.warn("Component registry table name repaired", {
        slug,
        from: existing.tableName,
        to: desiredTableName,
      });
      return {
        matches: true,
        desiredTableName,
        repairedTableName: desiredTableName,
      };
    }
    return {
      matches: false,
      desiredTableName,
      storedTableName: existing.tableName,
    };
  }

  /**
   * Brings the registry row of a component the registry source records to that
   * record, as `nextly migrate` does after its migrations apply, and writes
   * nothing where the row already matches. The decision is the code-first
   * sync's (`codeFirstTablePointer`, `codeFirstSyncStep`) and the columns are
   * the ones it writes (`declaredComponentRow`, `declaredComponentMetadata`),
   * so migrate and a start agree on what matching means.
   *
   * Unlike the sync it changes only what the declaration says: never where the
   * row came from (its source, lock, config path or creator), and it runs no
   * repair of a `diverged` mark, which is the sync's own step. `origin` is used
   * only for a row it creates.
   *
   * @throws NextlyError(CONFLICT) when the stored table pointer differs from
   *   the derived one in a way the sync reports rather than repairs; nothing is
   *   written.
   */
  async writeRecordedComponent(
    recorded: CodeFirstComponentConfig,
    origin: { source: FieldGroupSource; locked: boolean },
    options: RecordedWriteOptions<DynamicFieldGroupRecord> & {
      /**
       * The table a Builder record's own row names (`componentRowValues`),
       * which a slug can spell differently from the code-first derivation:
       * the row is held to that one, never to the derived name.
       */
      tableName?: string;
    } = {}
  ): Promise<"created" | "updated" | "unchanged"> {
    const existing =
      options.existing === undefined
        ? await this.findRecordForWrite(recorded.slug)
        : options.existing;
    const config =
      options.leavesUnsaid === true
        ? withUnsaidKept(recorded, existing, options.cleared)
        : recorded;
    const schemaHash = calculateSchemaHash(config.fields);
    const pointer =
      options.tableName === undefined
        ? await this.codeFirstTablePointer(config.slug, existing)
        : recordedTablePointer(options.tableName, existing);
    if (!pointer.matches) {
      // The table names stay in the log: the public message says what to do.
      throw NextlyError.conflict({
        reason: "state",
        message:
          "A component's registry row points at a table other than the one its slug derives. Storage is not repointed automatically; run a migration to move the data.",
        logContext: {
          slug: config.slug,
          storedTableName: pointer.storedTableName,
          derivedTableName: pointer.desiredTableName,
        },
      });
    }
    // Judged, not written (`RecordedWriteOptions.judgeOnly`).
    if (!existing && options.judgeOnly === true) return "created";
    if (!existing) {
      await this.registerComponent({
        ...declaredComponentRegistration(
          config,
          schemaHash,
          pointer.desiredTableName
        ),
        // The config path a start gives the row it creates, from the same
        // projection; a Builder record has none.
        ...(config.configPath === undefined
          ? {}
          : { configPath: config.configPath }),
        ...origin,
      });
      return "created";
    }
    const step = this.codeFirstSyncStep(
      config,
      existing,
      schemaHash,
      pointer.repairedTableName
    );
    if (step === "unchanged") return "unchanged";
    if (options.judgeOnly === true) return "updated";
    await this.updateComponent(
      config.slug,
      step === "update"
        ? declaredComponentRow(config, schemaHash, pointer.repairedTableName)
        : declaredComponentMetadata(config),
      // The row's own source, so a row defined in code is written as the
      // pipeline writes it, past its lock, and its source is left as it is.
      { source: existing.source }
    );
    return "updated";
  }

  /**
   * Refuse, before anything is removed, to delete the field group `slug` while
   * something depends on it: a field of a collection, a Single or another
   * field group that places it, a foreign key a plugin or the app declares
   * into its tables, or another owner's element on them. Refused too when any
   * of those cannot be read (`collection-dependents`, the one check every
   * entity delete asks).
   *
   * @param slug the field group being deleted
   * @param tableName its table, as its registry row records it
   */
  private async assertNothingDependsOn(
    slug: string,
    tableName: string
  ): Promise<void> {
    // Loaded when a delete asks, not with the registry: every caller of the
    // registry would otherwise load the dependents readers it never uses.
    const [
      { assertNothingDependsOn, databaseDependentsSources },
      { collectionOwnTables },
      { getActiveExtensionSchema },
    ] = await Promise.all([
      import("../../collections/services/collection-dependents"),
      import("../../schema/services/field-column-descriptor"),
      import("../../schema/extension/active-schema"),
    ]);
    await assertNothingDependsOn(
      [
        {
          kind: "fieldGroup",
          slug,
          // Its table and its translation table: a field group keeps a
          // many-to-many as a list on its own row, so it has no junction table.
          tables: collectionOwnTables(tableName, []),
        },
      ],
      databaseDependentsSources(
        this.adapter,
        // The extension schema this process published at boot or on its last
        // reload, read when the delete asks, so a failure to read it refuses.
        () =>
          Promise.resolve().then(() => getActiveExtensionSchema(this.dialect)),
        { fieldGroupRegistryName: () => this.resolveRegistryTableName() }
      )
    );
  }

  /**
   * The collections and Singles that place the field group `componentSlug` INLINE: inside a named
   * repeater or group, where its instances are held in the container's own value rather than in
   * the field group's table (`fieldGroupPlacements`, the one walk of where a field list places
   * field groups). A placement at an entity's own level, even inside a nameless group, is direct
   * and not listed. Reads every stored field list as the delete's check does, and fails as it does.
   */
  async findInlinePlacements(componentSlug: string): Promise<
    {
      entityType: "collection" | "single";
      entitySlug: string;
      fieldPath: string;
    }[]
  > {
    const { readFieldOwners } = await import(
      "../../collections/services/collection-dependents"
    );
    const { fieldGroupPlacements } = await import(
      "../storage/field-group-placements"
    );
    const owners = await readFieldOwners(this.adapter, {
      fieldGroupRegistryName: () => this.resolveRegistryTableName(),
    });
    return owners.flatMap(owner => {
      const { entityType, entitySlug } = owner;
      if (entityType === "fieldGroup") return [];
      return fieldGroupPlacements(owner.fields)
        .filter(
          placement =>
            !placement.direct && placement.slugs.includes(componentSlug)
        )
        .map(placement => ({
          entityType,
          entitySlug,
          fieldPath: placement.path,
        }));
    });
  }

  /**
   * Find every field of a Collection, Single or other Component that places
   * the Component `componentSlug`, at any depth inside repeaters and groups.
   *
   * Reads the registries as the delete's check does, and fails as it does: a
   * registry that does not exist yet has nothing in it, but any other failure
   * to read one, or a stored field list that does not parse, is thrown rather
   * than taken for no references.
   *
   * @deprecated A delete now refuses by itself, naming every field that
   * places the field group along with the foreign keys and other owners'
   * elements that depend on it; call `deleteComponent` and read its refusal.
   * Kept because the registry is reachable through `getService`.
   */
  async findComponentReferences(
    componentSlug: string
  ): Promise<ComponentReference[]> {
    const { fieldsPlacing, readFieldOwners } = await import(
      "../../collections/services/collection-dependents"
    );
    const owners = await readFieldOwners(this.adapter, {
      fieldGroupRegistryName: () => this.resolveRegistryTableName(),
    });
    return owners
      .filter(
        owner =>
          !(
            owner.entityType === "fieldGroup" &&
            owner.entitySlug === componentSlug
          )
      )
      .flatMap(owner =>
        fieldsPlacing(owner.fields, componentSlug).map(fieldPath => ({
          entityType:
            owner.entityType === "fieldGroup"
              ? ("component" as const)
              : owner.entityType,
          entitySlug: owner.entitySlug,
          fieldName: fieldPath.slice(fieldPath.lastIndexOf(".") + 1),
          fieldPath,
        }))
      );
  }

  /**
   * Enrich field configurations with inline component schemas.
   */
  async enrichFieldsWithComponentSchemas(
    fields: Record<string, unknown>[]
  ): Promise<EnrichedFieldConfig[]> {
    const slugs = this.collectComponentSlugs(fields);

    if (slugs.size === 0) {
      return fields;
    }

    const componentMap = await this.fetchComponentsBySlugsBatch([...slugs]);

    return this.enrichFieldsRecursive(fields, componentMap, new Set());
  }

  private collectComponentSlugs(
    fields: Record<string, unknown>[],
    slugs = new Set<string>()
  ): Set<string> {
    for (const field of fields) {
      const fieldType = field.type as string;

      // The slugs come from the shared reader so a definition referencing its
      // field group through either key spelling is collected the same way.
      if (isFieldGroupFieldType(fieldType)) {
        const { single, many } = extractFieldGroupReferences(field);
        if (single) {
          slugs.add(single);
        }
        if (many) {
          for (const slug of many) {
            slugs.add(slug);
          }
        }
      }

      const nestedFields = field.fields as
        | Record<string, unknown>[]
        | undefined;
      if (Array.isArray(nestedFields)) {
        this.collectComponentSlugs(nestedFields, slugs);
      }
    }

    return slugs;
  }

  private async fetchComponentsBySlugsBatch(
    slugs: string[]
  ): Promise<Map<string, DynamicFieldGroupRecord>> {
    const componentMap = new Map<string, DynamicFieldGroupRecord>();

    if (slugs.length === 0) {
      return componentMap;
    }

    try {
      // Derived from the registry's listing (`listStored`), which outside a
      // transaction is read again only once the registry has changed: a form
      // and a schema read draw the same field groups on every request.
      const wanted = new Set(slugs);
      const results = await this.listStored(rows =>
        rows
          .filter(row => wanted.has(String(row.slug)))
          .map(row =>
            this.deserializeRecord(
              structuredClone(row) as Record<string, unknown>
            )
          )
      );

      for (const deserialized of results) {
        componentMap.set(deserialized.slug, deserialized);
      }
    } catch (error) {
      this.logger.error(
        "[ComponentRegistry.fetchComponentsBySlugsBatch] Database error",
        {
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }

    return componentMap;
  }

  private async enrichFieldsRecursive(
    fields: Record<string, unknown>[],
    componentMap: Map<string, DynamicFieldGroupRecord>,
    /** The field groups being drawn on the way down to these fields; see `drawnComponentFields`. */
    drawing: ReadonlySet<string>
  ): Promise<EnrichedFieldConfig[]> {
    const enrichedFields: EnrichedFieldConfig[] = [];

    for (const field of fields) {
      const fieldType = field.type as string;
      const enrichedField: EnrichedFieldConfig = { ...field };

      if (isFieldGroupFieldType(fieldType)) {
        const { single: componentSlug, many: componentsArray } =
          extractFieldGroupReferences(field);
        if (componentSlug) {
          const component = componentMap.get(componentSlug);
          if (component) {
            enrichedField.componentFields = await this.drawnComponentFields(
              component,
              componentMap,
              drawing
            );
          }
        }

        if (componentsArray && componentsArray.length > 0) {
          const componentSchemas: Record<string, EnrichedComponentSchema> = {};

          for (const slug of componentsArray) {
            const component = componentMap.get(slug);
            if (component) {
              componentSchemas[slug] = {
                label: component.label,
                fields: await this.drawnComponentFields(
                  component,
                  componentMap,
                  drawing
                ),
                admin: component.admin,
              };
            }
          }

          if (Object.keys(componentSchemas).length > 0) {
            enrichedField.componentSchemas = componentSchemas;
          }
        }
      }

      const nestedFields = field.fields as
        | Record<string, unknown>[]
        | undefined;
      if (Array.isArray(nestedFields)) {
        enrichedField.fields = await this.enrichFieldsRecursive(
          nestedFields,
          componentMap,
          drawing
        );
      }

      enrichedFields.push(enrichedField);
    }

    return enrichedFields;
  }

  /**
   * The fields a form draws for one component, with the components nested in it enriched in turn.
   * Every field is drawn wherever the component sits: a component placed directly among its fields
   * is stored as a row of its own, and one held in a group or repeater in that container's value.
   */
  private async drawnComponentFields(
    component: DynamicFieldGroupRecord,
    componentMap: Map<string, DynamicFieldGroupRecord>,
    drawing: ReadonlySet<string>
  ): Promise<Record<string, unknown>[]> {
    const fields = component.fields as unknown as Record<string, unknown>[];
    if (!Array.isArray(fields)) return fields;
    // Field groups nest to any depth, so the form is drawn as deep as they reach. Only a field
    // group already being drawn on the way down stops it: a definition placing one inside itself,
    // saved before such a cycle was refused, would otherwise be drawn forever.
    if (drawing.has(component.slug)) return fields;
    const nestedSlugs = this.collectComponentSlugs(fields);
    if (nestedSlugs.size === 0) return fields;
    const missing = [...nestedSlugs].filter(slug => !componentMap.has(slug));
    if (missing.length > 0) {
      for (const [slug, record] of await this.fetchComponentsBySlugsBatch(
        missing
      )) {
        componentMap.set(slug, record);
      }
    }
    return this.enrichFieldsRecursive(
      fields,
      componentMap,
      new Set([...drawing, component.slug])
    );
  }

  protected deserializeRecord(
    record: DynamicFieldGroupRecord | Record<string, unknown>
  ): DynamicFieldGroupRecord {
    const r = record as Record<string, unknown>;
    const fields = r.fields as string | object;
    const admin = r.admin as string | object | null;
    const tableName = (r.table_name || r.tableName) as string;
    const configPath = (r.config_path || r.configPath) as string | undefined;
    const schemaHash = (r.schema_hash || r.schemaHash) as string;
    const schemaVersion = (r.schema_version || r.schemaVersion) as number;
    const migrationStatus = (r.migration_status || r.migrationStatus) as string;
    const lastMigrationId = (r.last_migration_id || r.lastMigrationId) as
      | string
      | undefined;
    const createdBy = (r.created_by || r.createdBy) as string | undefined;
    const createdAt = (r.created_at || r.createdAt) as Date | string | number;
    const updatedAt = (r.updated_at || r.updatedAt) as Date | string | number;

    return {
      id: r.id as string,
      slug: r.slug as string,
      label: r.label as string,
      tableName,
      description: r.description as string | undefined,
      fields:
        typeof fields === "string"
          ? (JSON.parse(fields) as DynamicFieldGroupRecord["fields"])
          : (fields as DynamicFieldGroupRecord["fields"]),
      admin: admin
        ? typeof admin === "string"
          ? (JSON.parse(admin) as FieldGroupAdminOptions)
          : admin
        : undefined,
      source: r.source as FieldGroupSource,
      locked: Boolean(r.locked),
      localized: Boolean(r.localized),
      configPath,
      schemaHash,
      schemaVersion,
      migrationStatus: migrationStatus as FieldGroupMigrationStatus,
      lastMigrationId,
      createdBy,
      createdAt: this.normalizeDbTimestamp(createdAt) as unknown as Date,
      updatedAt: this.normalizeDbTimestamp(updatedAt) as unknown as Date,
    };
  }
}

/**
 * Refuse a change to a component defined in code, made from anywhere but its
 * code. The caller is told so, which is a fact about the component and not
 * about their permissions; the slug and source go to the log.
 */
function refuseChangeOutsideCode(
  existing: { locked?: boolean },
  slug: string,
  source: string | undefined
): void {
  if (!existing.locked || isConfigOwnedSource(source)) return;
  throw NextlyError.definedInCode({
    thing: "component",
    change: "change",
    logContext: { reason: "component-locked", slug, source: source ?? "UI" },
  });
}
