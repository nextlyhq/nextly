/**
 * System Table Service
 *
 * Manages Nextly's internal system tables (`dynamic_collections` and the
 * field-group registry) across all database dialects. Provides automatic table creation in development mode
 * and migration template generation for production deployments.
 *
 * ## Behavior by Environment
 *
 * - **Development Mode**: Auto-creates system tables if they don't exist
 * - **Production Mode**: Requires explicit migration via CLI commands
 *
 * ## Supported Dialects
 *
 * - PostgreSQL: Uses native UUID, JSONB, TIMESTAMP types
 * - MySQL: Uses VARCHAR(36) for UUIDs, JSON, DATETIME types
 * - SQLite: Uses TEXT for UUIDs and JSON, INTEGER for timestamps
 *
 * @module services/system/system-table-service
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * import { SystemTableService } from '@nextly/services/system';
 * import { createAdapter } from '@nextlyhq/adapter-drizzle';
 *
 * const adapter = await createAdapter({ dialect: 'postgresql', url: '...' });
 * const systemTableService = new SystemTableService(adapter, console);
 *
 * // Development: Auto-create system tables
 * await systemTableService.ensureSystemTables();
 *
 * // Production: Generate migration SQL
 * const sql = systemTableService.generateMigrationSQL();
 * ```
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { readMigrationState } from "../../domains/field-groups/migration/state";
import { MIGRATION_TARGET } from "../../domains/field-groups/migration/target";
import {
  storageNamesFor,
  type FieldGroupNaming,
} from "../../domains/field-groups/services/field-group-storage-names";
import {
  forgetFieldGroupStorageNames,
  resolveFieldGroupRegistryName,
  resolveFieldGroupRegistryTable,
} from "../../domains/field-groups/storage/resolve-storage-names";
import { MetaService } from "../../domains/meta/services/meta-service";
import { readIdentifierCaseRules } from "../../domains/schema/utils/read-identifier-case";
import {
  indexCatalog,
  resolveCatalogName,
} from "../../domains/schema/utils/resolve-catalog-name";
import { NextlyError } from "../../errors/nextly-error";
import { redactCredentialsInText } from "../../observability/mask-emails";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { BaseService } from "../base-service";
import type { Logger } from "../shared";

/**
 * Result of system table check operation.
 */
export interface SystemTableStatus {
  /** Whether dynamic_collections table exists */
  dynamicCollectionsExists: boolean;
  /** Whether dynamic_components table exists */
  dynamicComponentsExists: boolean;
  /**
   * Whether `nextly_migrations` exists: the table an earlier release kept its
   * migration records in, which `nextly upgrade` moves into
   * `nextly_schema_events` and drops. Not a system table this release needs,
   * so it takes no part in `allReady`.
   */
  nextlyMigrationsExists: boolean;
  /** Whether all system tables are ready */
  allReady: boolean;
}

/**
 * Result of system table initialization.
 */
export interface SystemTableInitResult {
  /** Tables that were created */
  created: string[];
  /** Tables that already existed */
  existing: string[];
  /** Whether initialization was successful */
  success: boolean;
  /** Error message if initialization failed */
  error?: string;
}

/**
 * Migration SQL for system tables.
 */
export interface SystemMigrationSQL {
  /** SQL to create/update system tables (UP migration) */
  up: string;
  /** SQL to drop system tables (DOWN migration) */
  down: string;
  /** Database dialect this SQL is for */
  dialect: SupportedDialect;
}

const POSTGRES_SQL = {
  // Resolved through `search_path`, as every statement on the connection is,
  // so a table in the installation's own schema is found wherever that is.
  checkTable: `
    SELECT to_regclass(quote_ident($1)) IS NOT NULL AS exists
  `,

  createDynamicCollections: `
    CREATE TABLE IF NOT EXISTS "dynamic_collections" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "slug" VARCHAR(255) NOT NULL UNIQUE,
      "labels" JSONB NOT NULL,
      "table_name" VARCHAR(255) NOT NULL UNIQUE,
      "description" TEXT,
      "fields" JSONB NOT NULL,
      "timestamps" BOOLEAN NOT NULL DEFAULT true,
      "admin" JSONB,
      -- Nullable content-versioning config (mirrors the canonical Drizzle
      -- schema's versions jsonb column) so the mutation read path's
      -- select-all does not fail on a table created via this fallback.
      "versions" JSONB,
      "source" VARCHAR(20) NOT NULL DEFAULT 'ui',
      "locked" BOOLEAN NOT NULL DEFAULT false,
      "config_path" VARCHAR(500),
      "schema_hash" VARCHAR(64) NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" VARCHAR(20) NOT NULL DEFAULT 'pending',
      "last_migration_id" UUID,
      "created_by" UUID,
      "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS "dynamic_collections_source_idx" ON "dynamic_collections" ("source");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_migration_status_idx" ON "dynamic_collections" ("migration_status");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_created_by_idx" ON "dynamic_collections" ("created_by");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_created_at_idx" ON "dynamic_collections" ("created_at");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_updated_at_idx" ON "dynamic_collections" ("updated_at");
  `,

  createDynamicComponents: `
    CREATE TABLE IF NOT EXISTS "${STORAGE_FORMAT.registryTable}" (
      "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      "slug" VARCHAR(255) NOT NULL UNIQUE,
      "label" VARCHAR(255) NOT NULL,
      "table_name" VARCHAR(255) NOT NULL UNIQUE,
      "description" TEXT,
      "fields" JSONB NOT NULL,
      "admin" JSONB,
      "source" VARCHAR(20) NOT NULL DEFAULT 'ui',
      "locked" BOOLEAN NOT NULL DEFAULT false,
      -- i18n: whether the component is localized (kept in lockstep with the
      -- registration insert, which always writes this column).
      "localized" BOOLEAN NOT NULL DEFAULT false,
      "config_path" VARCHAR(500),
      "schema_hash" VARCHAR(64) NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" VARCHAR(20) NOT NULL DEFAULT 'pending',
      "last_migration_id" UUID,
      "created_by" UUID,
      "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
      "updated_at" TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_source_idx" ON "${STORAGE_FORMAT.registryTable}" ("source");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_migration_status_idx" ON "${STORAGE_FORMAT.registryTable}" ("migration_status");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_by_idx" ON "${STORAGE_FORMAT.registryTable}" ("created_by");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_at_idx" ON "${STORAGE_FORMAT.registryTable}" ("created_at");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_updated_at_idx" ON "${STORAGE_FORMAT.registryTable}" ("updated_at");
  `,

  dropDynamicCollections: `
    DROP TABLE IF EXISTS "dynamic_collections" CASCADE;
  `,

  dropDynamicComponents: (registryTable: string) => `
    DROP TABLE IF EXISTS "${registryTable}" CASCADE;
  `,

  dropNextlyMigrations: `
    DROP TABLE IF EXISTS "nextly_migrations" CASCADE;
  `,
};

const MYSQL_SQL = {
  checkTable: `
    SELECT COUNT(*) AS count
    FROM information_schema.tables
    WHERE table_schema = DATABASE()
    AND table_name = ?
  `,

  createDynamicCollections: `
    CREATE TABLE IF NOT EXISTS \`dynamic_collections\` (
      \`id\` VARCHAR(36) PRIMARY KEY,
      \`slug\` VARCHAR(255) NOT NULL UNIQUE,
      \`labels\` JSON NOT NULL,
      \`table_name\` VARCHAR(255) NOT NULL UNIQUE,
      \`description\` TEXT,
      \`fields\` JSON NOT NULL,
      \`timestamps\` BOOLEAN NOT NULL DEFAULT true,
      \`admin\` JSON,
      -- Nullable content-versioning config (mirrors the canonical Drizzle
      -- schema's \`versions\` json column) so a table created via this fallback
      -- carries the column the mutation read path's select-all expects.
      \`versions\` JSON,
      \`source\` VARCHAR(20) NOT NULL DEFAULT 'ui',
      \`locked\` BOOLEAN NOT NULL DEFAULT false,
      \`config_path\` VARCHAR(500),
      \`schema_hash\` VARCHAR(64) NOT NULL,
      \`schema_version\` INTEGER NOT NULL DEFAULT 1,
      \`migration_status\` VARCHAR(20) NOT NULL DEFAULT 'pending',
      \`last_migration_id\` VARCHAR(36),
      \`created_by\` VARCHAR(36),
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX \`dynamic_collections_source_idx\` (\`source\`),
      INDEX \`dynamic_collections_migration_status_idx\` (\`migration_status\`),
      INDEX \`dynamic_collections_created_by_idx\` (\`created_by\`),
      INDEX \`dynamic_collections_created_at_idx\` (\`created_at\`),
      INDEX \`dynamic_collections_updated_at_idx\` (\`updated_at\`)
    );
  `,

  createDynamicComponents: `
    CREATE TABLE IF NOT EXISTS \`${STORAGE_FORMAT.registryTable}\` (
      \`id\` VARCHAR(36) PRIMARY KEY,
      \`slug\` VARCHAR(255) NOT NULL UNIQUE,
      \`label\` VARCHAR(255) NOT NULL,
      \`table_name\` VARCHAR(255) NOT NULL UNIQUE,
      \`description\` TEXT,
      \`fields\` JSON NOT NULL,
      \`admin\` JSON,
      \`source\` VARCHAR(20) NOT NULL DEFAULT 'ui',
      \`locked\` BOOLEAN NOT NULL DEFAULT false,
      -- i18n: whether the component is localized (kept in lockstep with the
      -- registration insert, which always writes this column).
      \`localized\` BOOLEAN NOT NULL DEFAULT false,
      \`config_path\` VARCHAR(500),
      \`schema_hash\` VARCHAR(64) NOT NULL,
      \`schema_version\` INTEGER NOT NULL DEFAULT 1,
      \`migration_status\` VARCHAR(20) NOT NULL DEFAULT 'pending',
      \`last_migration_id\` VARCHAR(36),
      \`created_by\` VARCHAR(36),
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX \`${STORAGE_FORMAT.registryTable}_source_idx\` (\`source\`),
      INDEX \`${STORAGE_FORMAT.registryTable}_migration_status_idx\` (\`migration_status\`),
      INDEX \`${STORAGE_FORMAT.registryTable}_created_by_idx\` (\`created_by\`),
      INDEX \`${STORAGE_FORMAT.registryTable}_created_at_idx\` (\`created_at\`),
      INDEX \`${STORAGE_FORMAT.registryTable}_updated_at_idx\` (\`updated_at\`)
    );
  `,

  dropDynamicCollections: `
    DROP TABLE IF EXISTS \`dynamic_collections\`;
  `,

  dropDynamicComponents: (registryTable: string) => `
    DROP TABLE IF EXISTS \`${registryTable}\`;
  `,

  dropNextlyMigrations: `
    DROP TABLE IF EXISTS \`nextly_migrations\`;
  `,
};

const SQLITE_SQL = {
  checkTable: `
    SELECT COUNT(*) AS count
    FROM sqlite_master
    WHERE type = 'table'
    AND name = ?
  `,

  createDynamicCollections: `
    CREATE TABLE IF NOT EXISTS "dynamic_collections" (
      "id" TEXT PRIMARY KEY,
      "slug" TEXT NOT NULL UNIQUE,
      "labels" TEXT NOT NULL,
      "table_name" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "fields" TEXT NOT NULL,
      "timestamps" INTEGER NOT NULL DEFAULT 1,
      "admin" TEXT,
      -- Nullable content-versioning config (mirrors the canonical Drizzle
      -- schema's JSON-mode versions text column) so a table created via this
      -- fallback carries the column the mutation read path's select-all expects.
      "versions" TEXT,
      "source" TEXT NOT NULL DEFAULT 'ui',
      "locked" INTEGER NOT NULL DEFAULT 0,
      "config_path" TEXT,
      "schema_hash" TEXT NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" TEXT NOT NULL DEFAULT 'pending',
      "last_migration_id" TEXT,
      "hooks" TEXT,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
      "updated_at" INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
    );

    CREATE INDEX IF NOT EXISTS "dynamic_collections_source_idx" ON "dynamic_collections" ("source");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_migration_status_idx" ON "dynamic_collections" ("migration_status");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_created_by_idx" ON "dynamic_collections" ("created_by");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_created_at_idx" ON "dynamic_collections" ("created_at");
    CREATE INDEX IF NOT EXISTS "dynamic_collections_updated_at_idx" ON "dynamic_collections" ("updated_at");
  `,

  createDynamicComponents: `
    CREATE TABLE IF NOT EXISTS "${STORAGE_FORMAT.registryTable}" (
      "id" TEXT PRIMARY KEY,
      "slug" TEXT NOT NULL UNIQUE,
      "label" TEXT NOT NULL,
      "table_name" TEXT NOT NULL UNIQUE,
      "description" TEXT,
      "fields" TEXT NOT NULL,
      "admin" TEXT,
      "source" TEXT NOT NULL DEFAULT 'ui',
      "locked" INTEGER NOT NULL DEFAULT 0,
      -- i18n: whether the component is localized (kept in lockstep with the
      -- registration insert, which always writes this column).
      "localized" INTEGER NOT NULL DEFAULT 0,
      "config_path" TEXT,
      "schema_hash" TEXT NOT NULL,
      "schema_version" INTEGER NOT NULL DEFAULT 1,
      "migration_status" TEXT NOT NULL DEFAULT 'pending',
      "last_migration_id" TEXT,
      "created_by" TEXT,
      "created_at" INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
      "updated_at" INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
    );

    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_source_idx" ON "${STORAGE_FORMAT.registryTable}" ("source");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_migration_status_idx" ON "${STORAGE_FORMAT.registryTable}" ("migration_status");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_by_idx" ON "${STORAGE_FORMAT.registryTable}" ("created_by");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_created_at_idx" ON "${STORAGE_FORMAT.registryTable}" ("created_at");
    CREATE INDEX IF NOT EXISTS "${STORAGE_FORMAT.registryTable}_updated_at_idx" ON "${STORAGE_FORMAT.registryTable}" ("updated_at");
  `,

  dropDynamicCollections: `
    DROP TABLE IF EXISTS "dynamic_collections";
  `,

  dropDynamicComponents: (registryTable: string) => `
    DROP TABLE IF EXISTS "${registryTable}";
  `,

  dropNextlyMigrations: `
    DROP TABLE IF EXISTS "nextly_migrations";
  `,
};

/**
 * Service for managing Nextly's internal system tables.
 *
 * Handles automatic creation in development mode and provides
 * migration SQL generation for production deployments.
 *
 * @example
 * ```typescript
 * const service = new SystemTableService(adapter, logger);
 *
 * // Check if system tables exist
 * const status = await service.checkSystemTables();
 * if (!status.allReady) {
 *   await service.ensureSystemTables();
 * }
 * ```
 */
export class SystemTableService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  /**
   * Check if system tables exist in the database.
   *
   * @returns Status of each system table
   *
   * @example
   * ```typescript
   * const status = await service.checkSystemTables();
   * console.log('Dynamic Collections:', status.dynamicCollectionsExists);
   * console.log('Nextly Migrations:', status.nextlyMigrationsExists);
   * console.log('All Ready:', status.allReady);
   * ```
   */
  async checkSystemTables(): Promise<SystemTableStatus> {
    const dynamicCollectionsExists = await this.tableExists(
      "dynamic_collections"
    );
    // Asked about the registry this database actually holds. Checking the
    // legacy spelling alone reports a migrated database as missing a system
    // table, so `allReady` is false and callers conclude the install is broken.
    const dynamicComponentsExists = await this.tableExists(
      await resolveFieldGroupRegistryName(this.adapter)
    );
    const nextlyMigrationsExists = await this.tableExists("nextly_migrations");

    return {
      dynamicCollectionsExists,
      dynamicComponentsExists,
      nextlyMigrationsExists,
      allReady: dynamicCollectionsExists && dynamicComponentsExists,
    };
  }

  /**
   * Ensure system tables exist, creating them if necessary.
   *
   * This method is designed for **development mode** where we want
   * zero-friction setup. For production, use `generateMigrationSQL()`
   * and apply via CLI.
   *
   * @returns Result of initialization
   *
   * @example
   * ```typescript
   * const result = await service.ensureSystemTables();
   * if (result.success) {
   *   console.log('Created tables:', result.created);
   *   console.log('Existing tables:', result.existing);
   * } else {
   *   console.error('Failed:', result.error);
   * }
   * ```
   */
  async ensureSystemTables(
    options: {
      /**
       * The names the field-group registry is created under where the database has none: given by
       * a setup of a new site. Otherwise the ones the storage migration's marker records, so a
       * registry dropped from a site on the current names is not put back under the legacy one.
       */
      fieldGroupNaming?: FieldGroupNaming;
    } = {}
  ): Promise<SystemTableInitResult> {
    const created: string[] = [];
    const existing: string[] = [];

    try {
      const dcExists = await this.tableExists("dynamic_collections");
      if (dcExists) {
        existing.push("dynamic_collections");
        this.logger.info("System table 'dynamic_collections' already exists");
      } else {
        await this.createDynamicCollectionsTable();
        created.push("dynamic_collections");
        this.logger.info("Created system table 'dynamic_collections'");
      }

      // 🔴 Resolved, not assumed. `createDynamicComponentsTable` writes the
      // legacy spelling, so a database whose registry has been renamed would be
      // found "missing" and given a second, empty one — which every reader then
      // prefers, because the rule is legacy-if-present. Resolving first makes
      // that impossible: the migrated name is only ever returned when the table
      // is really there, so the create below runs on a database that has none.
      const registry = await resolveFieldGroupRegistryTable(this.adapter);
      const registryTable = registry.name;
      // `migrated` is the resolver's own answer and already means the table is
      // there. The probe below cannot be asked on its own: it matches
      // `sqlite_master.name` exactly while the resolver applies SQLite's
      // case-folding rules, so a database holding `DYNAMIC_FIELD_GROUPS` reads
      // as absent and the fixed-name legacy CREATE below would run — restoring
      // the empty table every reader then prefers.
      const dcompExists =
        registry.migrated || (await this.tableExists(registryTable));
      if (dcompExists) {
        existing.push(registryTable);
        this.logger.info(`System table '${registryTable}' already exists`);
      } else {
        const { registryTable: name } = storageNamesFor(
          options.fieldGroupNaming ?? (await this.recordedFieldGroupNaming())
        );
        await this.createDynamicComponentsTable(name);
        created.push(name);
        this.logger.info(`Created system table '${name}'`);
      }

      // `nextly_migrations` is not created. It is where an earlier release kept
      // its migration records, and `nextly migrate` refuses a database holding
      // it until `nextly upgrade` has moved them into `nextly_schema_events`:
      // created here, every `nextly db:sync` would put back the table the
      // upgrade removed, and the next `nextly migrate` would refuse again.

      return { created, existing, success: true };
    } catch (error) {
      // A NextlyError's message is its generic public text; its log message says what failed.
      const errorMessage =
        error instanceof NextlyError && error.logMessage !== undefined
          ? error.logMessage
          : error instanceof Error
            ? error.message
            : String(error);
      this.logger.error("Failed to ensure system tables", {
        error: errorMessage,
      });
      return {
        created,
        existing,
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Generate migration SQL for system tables.
   *
   * Returns UP and DOWN migration SQL for the current dialect.
   * This is used by CLI commands to generate migration files
   * for production deployments.
   *
   * @returns Migration SQL with UP and DOWN statements
   *
   * @example
   * ```typescript
   * const migration = service.generateMigrationSQL();
   * console.log('Dialect:', migration.dialect);
   * console.log('UP SQL:\n', migration.up);
   * console.log('DOWN SQL:\n', migration.down);
   * ```
   */
  generateMigrationSQL(): SystemMigrationSQL {
    const sql = this.getSQLTemplates();

    const up = [
      "-- Create dynamic_collections table",
      sql.createDynamicCollections.trim(),
      "",
      `-- Create ${STORAGE_FORMAT.registryTable} table`,
      sql.createDynamicComponents.trim(),
    ].join("\n");

    const down = [
      `-- Drop ${STORAGE_FORMAT.registryTable} table`,
      sql.dropDynamicComponents(STORAGE_FORMAT.registryTable).trim(),
      "",
      "-- Drop dynamic_collections table",
      sql.dropDynamicCollections.trim(),
    ].join("\n");

    return {
      up,
      down,
      dialect: this.dialect,
    };
  }

  /**
   * Drop all system tables.
   *
   * **WARNING**: This is a destructive operation that removes all
   * collection metadata and migration history. Use with extreme caution.
   *
   * @returns Result of drop operation
   *
   * @example
   * ```typescript
   * // Only use in development or testing!
   * if (process.env.NODE_ENV === 'development') {
   *   await service.dropSystemTables();
   * }
   * ```
   */
  async dropSystemTables(): Promise<SystemTableInitResult> {
    const dropped: string[] = [];

    try {
      const sql = this.getSQLTemplates();

      // Drop nextly_migrations first (may have FK references)
      const nmExists = await this.tableExists("nextly_migrations");
      if (nmExists) {
        await this.executeSQL(sql.dropNextlyMigrations);
        dropped.push("nextly_migrations");
        this.logger.info("Dropped system table 'nextly_migrations'");
      }

      // The field-group registry under each name it can have. On a site whose storage moved to the
      // current names it is `dynamic_field_groups`, and dropping only the legacy name would leave
      // it behind; a stopped or hand-repaired storage migration can leave both, and readers prefer
      // the legacy one, so resolving one name would leave the other. Each is dropped only where it
      // exists, so a migrated site's reset names no legacy table.
      for (const fieldGroupRegistry of [
        STORAGE_FORMAT.registryTable,
        MIGRATION_TARGET.registryTable,
      ]) {
        if (!(await this.tableExists(fieldGroupRegistry))) continue;
        await this.executeSQL(sql.dropDynamicComponents(fieldGroupRegistry));
        dropped.push(fieldGroupRegistry);
        this.logger.info(`Dropped system table '${fieldGroupRegistry}'`);
      }
      // The name this process resolved names a table that is gone now.
      forgetFieldGroupStorageNames(this.adapter);

      const dcExists = await this.tableExists("dynamic_collections");
      if (dcExists) {
        await this.executeSQL(sql.dropDynamicCollections);
        dropped.push("dynamic_collections");
        this.logger.info("Dropped system table 'dynamic_collections'");
      }

      return { created: dropped, existing: [], success: true };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.error("Failed to drop system tables", {
        error: errorMessage,
      });
      return {
        created: dropped,
        existing: [],
        success: false,
        error: errorMessage,
      };
    }
  }

  private async tableExists(tableName: string): Promise<boolean> {
    const sql = this.getSQLTemplates();
    const results = await this.adapter.executeQuery<{
      exists?: boolean;
      count?: number;
    }>(sql.checkTable.trim(), [tableName]);

    if (results.length === 0) {
      return false;
    }

    const result = results[0];

    // PostgreSQL returns { exists: true/false }
    if (typeof result.exists === "boolean") {
      return result.exists;
    }

    // MySQL/SQLite return { count: number }
    if (typeof result.count === "number") {
      return result.count > 0;
    }

    return false;
  }

  private async createDynamicCollectionsTable(): Promise<void> {
    const sql = this.getSQLTemplates();
    await this.executeSQL(sql.createDynamicCollections);
  }

  private async createDynamicComponentsTable(
    registryTable: string
  ): Promise<void> {
    const sql = this.getSQLTemplates();
    // The table alone is named: its indexes keep one spelling under either name, as the table
    // builder names them (`buildDynamicFieldGroups`).
    const legacy = STORAGE_FORMAT.registryTable;
    await this.executeSQL(
      sql.createDynamicComponents
        .replaceAll(`"${legacy}"`, `"${registryTable}"`)
        .replaceAll(`\`${legacy}\``, `\`${registryTable}\``)
    );
  }

  /**
   * The names this database's field groups are on as the storage migration's marker records them,
   * legacy where it records nothing.
   *
   * 🔴 Refused where the marker cannot be read, whether the read fails or the marker is corrupt:
   * it may record the current names, and a legacy registry created beside such a marker is
   * storage every later check refuses. The repair fails instead, and is tried again once the
   * marker reads.
   */
  private async recordedFieldGroupNaming(): Promise<FieldGroupNaming> {
    let state: Awaited<ReturnType<typeof readMigrationState>>;
    try {
      // A database with no meta table has never recorded a marker: it is on the legacy names, as
      // one whose table holds no marker row is. Asked first, since reading the table would fail,
      // and matched as the server matches names: SQLite reads `NEXTLY_META` as the same table.
      const rules = await readIdentifierCaseRules(this.adapter);
      const catalog = indexCatalog(
        await this.adapter.listTables(),
        rules.tables
      );
      if (resolveCatalogName(catalog, "nextly_meta") === undefined) {
        return "legacy";
      }
      state = await readMigrationState(
        new MetaService(this.adapter, this.logger)
      );
    } catch (error) {
      // The read's own reason goes into the text, since the text is all the caller reports: a
      // dropped connection and a corrupt marker need different repairs. Credentials a driver
      // message may quote are taken out.
      const why =
        error instanceof NextlyError && error.logMessage !== undefined
          ? error.logMessage
          : error instanceof Error
            ? error.message
            : String(error);
      throw NextlyError.serviceUnavailable({
        logMessage: `cannot put the field-group registry back: the storage migration's marker, which says which names it goes under, cannot be read (${redactCredentialsInText(why)})`,
        logContext: { reason: "field-group-registry-repair-marker-unreadable" },
        cause: error instanceof Error ? error : undefined,
      });
    }
    return state.status === "settled" && state.generation !== "legacy"
      ? "current"
      : "legacy";
  }

  private async executeSQL(sql: string): Promise<void> {
    const statements = sql
      .split(";")
      .map(s => s.trim())
      .filter(s => s.length > 0 && !s.startsWith("--"));

    for (const statement of statements) {
      await this.adapter.executeQuery(statement + ";");
    }
  }

  private getSQLTemplates() {
    switch (this.dialect) {
      case "postgresql":
        return POSTGRES_SQL;
      case "mysql":
        return MYSQL_SQL;
      case "sqlite":
        return SQLITE_SQL;
      default:
        throw new Error(`Unsupported dialect: ${String(this.dialect)}`);
    }
  }
}
